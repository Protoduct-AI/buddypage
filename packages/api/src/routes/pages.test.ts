// TP-3: ページの中身を読む・直す・作る HTTP の経路（routes/pages.ts）。MCP の page_* と同じ中身（mcp/tools/page-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts。
import { describe, expect, mock, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { artifacts } from '../db/schema'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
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
import { PAGES_BODY_MAX_BYTES, createPagesRoutes } from './pages'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

async function setup(o: { freeze?: boolean } = {}) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const page = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page', title: 'P' })
  await seedShare(d1.db, { artifactId: page, userId: cast.viewer, role: 'viewer', createdBy: cast.owner })
  await seedShare(d1.db, { artifactId: page, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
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
  app.route('/api', createPagesRoutes())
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
    const r = (await readRoom({ ROOM: rooms.binding }, page, { userId: cast.owner, kind: 'page' })) as any
    return r as { rev: number; source: string; format: string }
  }
  return { d1, cast, page, rooms, call, session, key, rev }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function seeded(s: Setup) {
  const k = await s.key(s.cast.owner)
  const r = await s.call('POST', `/pages/${s.page}/edit`, k, {
    base_version: 0,
    ops: [{ op: 'rewrite', source: '<h1>Plan</h1>\n<p>Hello</p>\n' }],
  })
  expect(r.status).toBe(200)
  return { version: r.body.version as number }
}

describe('HTTP routes for pages (same core as the MCP tools)', () => {
  test('create, read and edit with an API key; the same Idempotency-Key twice creates one page', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const body = { title: 'Chart', format: 'mermaid', source: 'graph TD; A-->B' }
    const a = await s.call('POST', '/pages', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(a.status).toBe(201)
    expect(a.body.url).toBe(`${ORIGIN}/p/${a.body.id}`)
    const b = await s.call('POST', '/pages', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(b.body.id).toBe(a.body.id)
    expect(b.headers.get('Idempotent-Replayed')).toBe('true')
    expect((await s.d1.db.select().from(artifacts).where(eq(artifacts.title, 'Chart'))).length).toBe(1)
    const read = await s.call('GET', `/pages/${a.body.id}`, k)
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ format: 'mermaid', source: 'graph TD; A-->B' })
    const { version } = await seeded(s)
    const e = await s.call('POST', `/pages/${s.page}/edit`, k, {
      base_version: version,
      ops: [{ op: 'replace', find: 'Hello', replace: 'Hi' }],
    })
    expect(e.status).toBe(200)
    expect((await s.rev()).source).toBe('<h1>Plan</h1>\n<p>Hi</p>\n')
    // Idempotency-Key の送り直し: 2回は当てない。
    const once = {
      base_version: version,
      ops: [{ op: 'replace', find: '<h1>Plan</h1>', replace: '<h1>Plan</h1><hr>' }],
    }
    const x = await s.call('POST', `/pages/${s.page}/edit`, { ...k, 'Idempotency-Key': 'edit-1' }, once)
    const y = await s.call('POST', `/pages/${s.page}/edit`, { ...k, 'Idempotency-Key': 'edit-1' }, once)
    expect(x.status).toBe(200)
    expect(y.status).toBe(200)
    expect(y.headers.get('Idempotent-Replayed')).toBe('true')
    expect((await s.rev()).source.match(/<hr>/g)).toHaveLength(1)
  })

  test('a read-only key, a viewer and a commenter cannot write; nothing changes', async () => {
    const s = await setup()
    const { version } = await seeded(s)
    const body = { base_version: version, ops: [{ op: 'rewrite', source: 'gone' }] }
    const ro = await s.call('POST', `/pages/${s.page}/edit`, await s.key(s.cast.owner, ['artifacts:read']), body)
    expect(ro.status).toBe(403)
    expect(ro.body.error).toBe('scope_missing')
    expect((await s.call('POST', '/pages', await s.key(s.cast.owner, ['artifacts:read']), { title: 'x' })).status).toBe(
      403,
    )
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      expect((await s.call('POST', `/pages/${s.page}/edit`, s.session(who), body)).status).toBe(403)
    }
    expect((await s.rev()).source).toContain('Hello')
  })

  test('a publicly shared page: an API key gets 202 and an approval; a person in the app writes at once', async () => {
    const s = await setup()
    const { version } = await seeded(s)
    await seedLinkShare(s.d1.db, { artifactId: s.page, createdBy: s.cast.owner })
    const body = { base_version: version, ops: [{ op: 'replace', find: 'Hello', replace: 'Public' }] }
    const viaKey = await s.call('POST', `/pages/${s.page}/edit`, await s.key(s.cast.owner), body)
    expect(viaKey.status).toBe(202)
    expect(viaKey.body.status).toBe('approval_required')
    expect((await s.rev()).rev).toBe(version)
    const viaSession = await s.call('POST', `/pages/${s.page}/edit`, s.session(s.cast.owner), body)
    expect(viaSession.status).toBe(200)
    expect((await s.rev()).source).toContain('Public')
  })

  test('a body larger than the limit is refused before it is read in full; a bad body is 422; unknown fields are refused; the write freeze is 503', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const big = await s.call('POST', `/pages/${s.page}/edit`, k, `{"x":"${'a'.repeat(PAGES_BODY_MAX_BYTES + 10)}"}`)
    expect(big.status).toBe(413)
    const bad = await s.call('POST', `/pages/${s.page}/edit`, k, { base_version: 0, ops: [{ op: 'nope' }] })
    expect(bad.status).toBe(422)
    const extra = await s.call('POST', `/pages/${s.page}/edit`, k, {
      base_version: 0,
      ops: [{ op: 'rewrite', source: 'x', preview: true }],
    })
    expect(extra.body.error).toBe('unknown_field')
    expect((await s.rev()).source).toBe('')
    const f = await setup({ freeze: true })
    const frozen = await f.call('POST', '/pages', await f.key(f.cast.owner), { title: 'x' })
    expect(frozen.status).toBe(503)
  })
})
