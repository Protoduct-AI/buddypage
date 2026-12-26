// TL-3: スライドの中身を読む・直す・作る HTTP の経路（routes/slides.ts）。MCP の slides_* と同じ中身（mcp/tools/slides-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts。
import { afterEach, describe, expect, mock, test } from 'bun:test'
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
import {
  CLOSED_TUNING,
  closeHtmlGate,
  HTML_ONLY_TUNING,
  HTML_TUNING,
  htmlOnlyGate,
  openHtmlGate,
  shutHtmlGate,
} from '../test/html-gate'
import { makeR2 } from '../test/harness'
import type { AppEnv, PersonResult } from '../types'
import { SLIDES_BODY_MAX_BYTES, createSlidesRoutes, slidesBodyMaxBytes } from './slides'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

// M2: HTML のスライド・テーマ・CSS を見るテストだけ `html: true` で、部屋（版 4）と本体の門を開ける。
afterEach(closeHtmlGate)

// `closed: true` は門が閉じた版 3（M3 より前、前のコードへ戻した時）。M3 から本番の設定は開いている。
async function setup(o: { freeze?: boolean; html?: boolean; closed?: boolean } = {}) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const deck = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: 'S' })
  await seedShare(d1.db, { artifactId: deck, userId: cast.viewer, role: 'viewer', createdBy: cast.owner })
  await seedShare(d1.db, { artifactId: deck, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
  if (o.html) openHtmlGate()
  else if (o.closed) shutHtmlGate()
  // 写しを渡す（TJ-11 のテストが版 5 へ書き換えるので、共有の定数を汚さない）。
  const rooms = makeRoomNamespace(Room, d1.db, { ...(o.html ? HTML_TUNING : o.closed ? CLOSED_TUNING : {}) })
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
    const big = await s.call('POST', `/slides/${s.deck}/edit`, k, `{"x":"${'a'.repeat(slidesBodyMaxBytes() + 10)}"}`)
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

describe('HTTP routes take the same HTML slide, theme and CSS shapes as the tools (TG-3)', () => {
  test('create with an HTML slide, a theme and CSS; edit with set_html; read returns html, theme and css', async () => {
    const s = await setup({ html: true })
    const k = await s.key(s.cast.owner)
    const made = await s.call('POST', '/slides', k, {
      title: 'H',
      // ノートを付ける（無いと TJ-6 の no_notes が知らせに加わる）。
      slides: [{ layout: 'html', html: '<h1>A</h1>', notes: 'n' }],
      theme: { space: 'roomy' },
      css: 'h1 { margin: 0; }',
    })
    expect(made.status).toBe(201)
    const id = made.body.id as string
    const read = await s.call('GET', `/slides/${id}`, k)
    expect(read.body.slides[0]).toMatchObject({ layout: 'html', html: '<h1>A</h1>', title: 'A' })
    expect(read.body.theme).toEqual({ space: 'roomy' })
    expect(read.body.css).toBe('h1 { margin: 0; }')
    const edit = await s.call('POST', `/slides/${id}/edit`, k, {
      base_version: read.body.version,
      ops: [{ op: 'set_html', slide: read.body.slides[0].id, html: '<h1>B</h1><script>x()</script>' }],
    })
    expect(edit.status).toBe(200)
    expect(edit.body.notices).toEqual([{ slide: read.body.slides[0].id, notice: 'scripts_ignored', count: 1 }])
    const bad = await s.call('POST', `/slides/${id}/edit`, k, {
      base_version: edit.body.version,
      ops: [{ op: 'set_layout', slide: read.body.slides[0].id, layout: 'content' }],
    })
    expect(bad.status).toBe(422)
    expect(bad.body.problems[0].reason).toBe('layout_kind_change')
  })
})

describe('M2: with the gate closed (rules version 3: before M3, or after rolling back) the HTTP routes refuse HTML slides, the theme and CSS', () => {
  test('create with an HTML slide, a theme or CSS: 422 html_not_enabled and no deck is made', async () => {
    const s = await setup({ closed: true })
    const k = await s.key(s.cast.owner)
    const count = async () => (await s.d1.db.select().from(artifacts).where(eq(artifacts.kind, 'slides'))).length
    const before = await count()
    for (const extra of [
      { slides: [{ layout: 'html', html: '<h1>A</h1>' }] },
      { slides: [], theme: { space: 'roomy' } },
      { slides: [], css: 'h1 { margin: 0; }' },
    ]) {
      const made = await s.call('POST', '/slides', k, { title: 'H', ...extra })
      expect(made.status).toBe(422)
      expect(made.body.error).toBe('html_not_enabled')
    }
    expect(await count()).toBe(before)
  })

  test('the body limit stays 1 MiB while the gate is closed and is 8 MiB when it opens', async () => {
    const { SLIDES_HTML_BODY_MAX_BYTES } = await import('./slides')
    shutHtmlGate()
    expect(slidesBodyMaxBytes()).toBe(SLIDES_BODY_MAX_BYTES)
    expect(SLIDES_BODY_MAX_BYTES).toBe(1024 * 1024)
    openHtmlGate()
    expect(slidesBodyMaxBytes()).toBe(SLIDES_HTML_BODY_MAX_BYTES)
  })

  test('edit with each HTML op: 422 html_not_enabled and the room is unchanged; layout edits still work', async () => {
    const s = await setup({ closed: true })
    const k = await s.key(s.cast.owner)
    const { version, ids } = await seeded(s)
    const before = await s.rev()
    const slide = ids[0]!
    for (const op of [
      { op: 'add_slide', layout: 'html', html: '<h1>A</h1>' },
      { op: 'set_html', slide, html: '<h1>A</h1>' },
      { op: 'replace_html', slide, find: 'A', replace: 'B' },
      { op: 'set_theme', theme: { space: 'roomy' } },
      { op: 'set_css', css: 'h1{}' },
      { op: 'set_layout', slide, layout: 'html' },
    ]) {
      const r = await s.call('POST', `/slides/${s.deck}/edit`, k, { base_version: version, ops: [op] })
      expect(r.status).toBe(422)
      expect(r.body.error).toBe('html_not_enabled')
    }
    expect((await s.rev()).rev).toBe(before.rev)
    const ok = await s.call('POST', `/slides/${s.deck}/edit`, k, {
      base_version: version,
      ops: [{ op: 'set_notes', slide, markdown: 'Say hi' }],
    })
    expect(ok.status).toBe(200)
  })
})

describe('TJ-11: at rules version 5 the HTTP routes refuse layout slides like the MCP tools', () => {
  test('create and edit with layout slides: 422 layout_removed before other checks; no deck is made and the room is unchanged; HTML passes', async () => {
    const s = await setup()
    const { version, ids } = await seeded(s)
    htmlOnlyGate()
    Object.assign(s.rooms.tuning, HTML_ONLY_TUNING)
    const k = await s.key(s.cast.owner)
    const decks = () =>
      s.d1.sqlite.query("SELECT COUNT(*) AS n FROM artifacts WHERE kind = 'slides'").get() as { n: number }
    const before = decks().n
    const made = await s.call('POST', '/slides', k, { title: 'D', template: 'x', slides: [{ layout: 'title' }] })
    expect(made.status).toBe(422)
    expect(made.body).toMatchObject({ error: 'layout_removed' })
    expect(made.body.fix).toContain('"html"')
    expect(decks().n).toBe(before)
    for (const op of [
      { op: 'add_slide', layout: 'content', slots: { title: 'x' } },
      { op: 'set_slot', slide: ids[0], slot: 'title', markdown: 'y' },
      { op: 'set_layout', slide: ids[0], layout: 'section' },
    ]) {
      const e = await s.call('POST', `/slides/${s.deck}/edit`, k, { base_version: version, ops: [op], extra: 1 })
      expect(e.status).toBe(422)
      expect(e.body).toMatchObject({ error: 'layout_removed' })
    }
    const ok = await s.call('POST', '/slides', k, {
      title: 'H',
      slides: [{ layout: 'html', html: '<div class="slide"><h2>Hi</h2></div>' }],
    })
    expect(ok.status).toBe(201)
  })
})
