// TL-3: スライドの中身を読む・直す・作る HTTP の経路（routes/slides.ts）。MCP の slides_* と同じ中身（mcp/tools/slides-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts。
import { describe, expect, mock, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { artifacts } from '../db/schema'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { seedArtifact, seedAttachment, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { ORIGIN, asKey, makeD1, makeEnv, makeExecutionContext, mintKey } from '../test/api-key-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import type { AppEnv, PersonResult } from '../types'
import { SLIDES_BODY_MAX_BYTES, createSlidesRoutes } from './slides'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

async function setup(o: { freeze?: boolean } = {}) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const deck = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: 'S' })
  await seedShare(d1.db, { artifactId: deck, userId: cast.viewer, role: 'viewer', createdBy: cast.owner })
  await seedShare(d1.db, { artifactId: deck, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
  const rooms = makeRoomNamespace(Room, d1.db)
  const r2 = makeR2()
  snapshotIo.db = () => d1.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = makeEnv(d1, {
    ROOM: rooms.binding,
    FILES: r2,
    WRITE_FREEZE: o.freeze ? '1' : '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  })
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', writeFreeze)
  app.use('/api/*', requireSameOrigin)
  app.use('/api/*', withDb)
  app.use(
    '/api/*',
    createLoginGate({
      looksLikeApiKey,
      verifyApiKey,
      currentPerson: async (c): Promise<PersonResult> => {
        const userId = c.req.header(SESSION)
        return userId
          ? { ok: true, person: { via: 'session', userId, loginProvider: 'access' } }
          : { ok: false, reason: 'anonymous' }
      },
    }),
  )
  app.route('/api', createSlidesRoutes())
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const execution = makeExecutionContext()
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers,
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      },
      env,
      execution.ctx,
    )
    await execution.settle()
    return {
      status: res.status,
      headers: res.headers,
      // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をテストの中で読む
      body: (await res.json().catch(() => null)) as any,
    }
  }
  const session = (userId: string) => ({ [SESSION]: userId, Origin: ORIGIN, 'Content-Type': 'application/json' })
  const key = async (
    userId: string,
    scopes: Parameters<typeof mintKey>[1]['scopes'] = ['artifacts:read', 'artifacts:write'],
  ) => ({ ...asKey((await mintKey(d1.db, { userId, scopes })).secret), 'Content-Type': 'application/json' })
  const rev = async () => {
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const r = (await readRoom({ ROOM: rooms.binding }, deck, { userId: cast.owner, kind: 'slides' })) as any
    return r as { rev: number; slides: { id: string }[] }
  }
  return { d1, cast, deck, rooms, call, session, key, rev }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function seeded(s: Setup) {
  const k = await s.key(s.cast.owner)
  const r = await s.call('POST', `/slides/${s.deck}/edit`, k, {
    base_version: 0,
    ops: [
      { op: 'add_slide', layout: 'title', slots: { title: 'Plan' } },
      { op: 'add_slide', layout: 'content', slots: { title: 'Goals', body: '- a' } },
    ],
  })
  expect(r.status).toBe(200)
  return { version: r.body.version as number, ids: r.body.results.map((x: { slide: string }) => x.slide) as string[] }
}

describe('HTTP routes for slides (same core as the MCP tools)', () => {
  test('create, read and edit with an API key; the same Idempotency-Key twice creates one deck', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const body = { title: 'Deck', slides: [{ layout: 'section', slots: { title: '# Part 1' } }] }
    const a = await s.call('POST', '/slides', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(a.status).toBe(201)
    const b = await s.call('POST', '/slides', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(b.body.id).toBe(a.body.id)
    expect(b.headers.get('Idempotent-Replayed')).toBe('true')
    const read = await s.call('GET', `/slides/${a.body.id}`, k)
    expect(read.status).toBe(200)
    expect(read.body.slides[0].slots[0].markdown).toBe('Part 1')
    const { version, ids } = await seeded(s)
    const e = await s.call('POST', `/slides/${s.deck}/edit`, k, {
      base_version: version,
      ops: [{ op: 'set_slot', slide: ids[1], slot: 'body', markdown: '- a\n- b' }],
    })
    expect(e.status).toBe(200)
    const one = await s.call('GET', `/slides/${s.deck}?slide=${ids[1]}`, k)
    expect(one.body.slides[0].slots[1].markdown).toBe('- a\n- b')
  })

  test('a read-only key, a viewer and a commenter cannot write; nothing changes', async () => {
    const s = await setup()
    const { version, ids } = await seeded(s)
    const body = { base_version: version, ops: [{ op: 'delete_slide', slide: ids[0] }] }
    const ro = await s.call('POST', `/slides/${s.deck}/edit`, await s.key(s.cast.owner, ['artifacts:read']), body)
    expect(ro.status).toBe(403)
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      expect((await s.call('POST', `/slides/${s.deck}/edit`, s.session(who), body)).status).toBe(403)
    }
    expect((await s.rev()).slides).toHaveLength(2)
  })

  test('a publicly shared deck: an API key gets 202 and an approval; a person in the app writes at once', async () => {
    const s = await setup()
    const { version, ids } = await seeded(s)
    await seedLinkShare(s.d1.db, { artifactId: s.deck, createdBy: s.cast.owner })
    const body = { base_version: version, ops: [{ op: 'set_slot', slide: ids[0], slot: 'title', markdown: 'Public' }] }
    const viaKey = await s.call('POST', `/slides/${s.deck}/edit`, await s.key(s.cast.owner), body)
    expect(viaKey.status).toBe(202)
    expect(viaKey.body.status).toBe('approval_required')
    expect((await s.rev()).rev).toBe(version)
    const viaSession = await s.call('POST', `/slides/${s.deck}/edit`, s.session(s.cast.owner), body)
    expect(viaSession.status).toBe(200)
  })

  test('a body larger than the limit is refused before it is read in full; a bad body is 422; the write freeze is 503', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const big = await s.call('POST', `/slides/${s.deck}/edit`, k, `{"x":"${'a'.repeat(SLIDES_BODY_MAX_BYTES + 10)}"}`)
    expect(big.status).toBe(413)
    const bad = await s.call('POST', `/slides/${s.deck}/edit`, k, { base_version: 0, ops: [{ op: 'nope' }] })
    expect(bad.status).toBe(422)
    const f = await setup({ freeze: true })
    const frozen = await f.call('POST', '/slides', await f.key(f.cast.owner), { title: 'x' })
    expect(frozen.status).toBe(503)
  })

  // TL-4a（SPEC v07 5.5 L10）: 画像の欄に書けるのは、このデッキに上げた添付の ID だけ。
  test('an image slot takes only an image uploaded to this deck; another deck’s or document’s ID is refused and nothing is written', async () => {
    const s = await setup()
    const { version, ids } = await seeded(s)
    const own = await seedAttachment(s.d1.db, { artifactId: s.deck, versionNo: null })
    const other = await seedArtifact(s.d1.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'slides' })
    const foreign = await seedAttachment(s.d1.db, { artifactId: other, versionNo: null })
    const docImage = await seedAttachment(s.d1.db, { artifactId: s.cast.doc, versionNo: null })
    const k = await s.key(s.cast.owner)
    const ref = (hash: string) => hash.slice(0, 32)
    for (const bad of [ref(foreign.contentHash), ref(docImage.contentHash)]) {
      const r = await s.call('POST', `/slides/${s.deck}/edit`, k, {
        base_version: version,
        ops: [
          { op: 'set_slot', slide: ids[1], slot: 'title', markdown: 'Changed' },
          { op: 'add_slide', layout: 'image_left', slots: { image: `![x](attachment:${bad})` } },
        ],
      })
      expect(r.status).toBe(422)
      expect(r.body.error).toBe('attachment_not_found')
      expect(r.body.attachments).toEqual([bad])
      const now = await s.rev()
      expect(now.rev).toBe(version)
      expect(now.slides).toHaveLength(2)
    }
    // L11 (a): ほかのデッキの ID と、どこにも無い ID は、同じ答え（ID のほかは同じ文字）。
    const answerFor = async (r: string) => {
      const x = await s.call('POST', `/slides/${s.deck}/edit`, k, {
        base_version: version,
        ops: [
          { op: 'set_slot', slide: ids[1], slot: 'title', markdown: `![x](attachment:${r})` },
          { op: 'add_slide', layout: 'image_left', slots: { image: `![x](attachment:${r})` } },
        ],
      })
      return { status: x.status, body: JSON.stringify(x.body).replaceAll(r, 'ID') }
    }
    expect(await answerFor(ref(foreign.contentHash))).toEqual(await answerFor('0123456789abcdef0123456789abcdef'))
    // 大文字で書いても、同じ ID として確かめる。
    const upper = await s.call('POST', `/slides/${s.deck}/edit`, k, {
      base_version: version,
      ops: [
        { op: 'set_layout', slide: ids[1], layout: 'image_left' },
        {
          op: 'set_slot',
          slide: ids[1],
          slot: 'image',
          markdown: `![x](attachment:${ref(foreign.contentHash).toUpperCase()})`,
        },
      ],
    })
    expect(upper.status).toBe(422)
    // 人がアプリから（セッションで）送っても同じ。公開共有中で承認を頼む前にも断る（承認は作られない）。
    await seedLinkShare(s.d1.db, { artifactId: s.deck, createdBy: s.cast.owner })
    const asked = await s.call('POST', `/slides/${s.deck}/edit`, k, {
      base_version: version,
      ops: [
        { op: 'add_slide', layout: 'image_left', slots: { image: `![x](attachment:${ref(foreign.contentHash)})` } },
      ],
    })
    expect(asked.status).toBe(422)
    expect(asked.body.error).toBe('attachment_not_found')
    // 自分のデッキの画像は通る（人のセッションなので、公開共有中でもすぐ書く）。
    const good = await s.call('POST', `/slides/${s.deck}/edit`, s.session(s.cast.owner), {
      base_version: version,
      ops: [{ op: 'add_slide', layout: 'image_left', slots: { image: `![ok](attachment:${ref(own.contentHash)})` } }],
    })
    expect(good.status).toBe(200)
    const read = await s.call('GET', `/slides/${s.deck}`, k)
    expect(read.body.slides[2].slots.find((x: { name: string }) => x.name === 'image').markdown).toBe(
      `![ok](attachment:${ref(own.contentHash)})`,
    )
  })

  test('slides_create with an image is refused before the deck is made (a new deck has no uploads yet)', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const r = await s.call('POST', '/slides', k, {
      title: 'With image',
      slides: [{ layout: 'image_left', slots: { title: 'T', image: `![x](attachment:${'a'.repeat(32)})` } }],
    })
    expect(r.status).toBe(422)
    expect(r.body.error).toBe('attachment_not_found')
    const decks = await s.d1.db.select().from(artifacts).where(eq(artifacts.title, 'With image'))
    expect(decks).toEqual([])
  })
})
