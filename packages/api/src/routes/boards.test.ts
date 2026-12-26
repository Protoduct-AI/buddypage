// T3a-4: ボードの中身を読む・直す・作る HTTP の経路（routes/boards.ts）。MCP の board_* と同じ中身（mcp/tools/board-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts。
// あわせて、R2（API キーからのボードの復元の経路）と、T3b-1（ボードのコメントの経路。v06 R9 を外した）も、同じ門の後ろで確かめる。
import { describe, expect, mock, test } from 'bun:test'
import { checkLayout } from '@app/board'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { actorOf } from '../db/actor'
import { createThread } from '../db/comments'
import { onError, withDb } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { ORIGIN, asKey, makeD1, makeEnv, makeExecutionContext, mintKey } from '../test/api-key-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import type { AppEnv, PersonResult } from '../types'
import { BOARD_BODY_MAX_BYTES, createBoardRoutes } from './boards'
import { comments } from './comments'
import { createVersionRoutes } from './versions'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

async function setup(o: { freeze?: boolean } = {}) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const board = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board', title: 'B' })
  await seedShare(d1.db, { artifactId: board, userId: cast.viewer, role: 'viewer', createdBy: cast.owner })
  await seedShare(d1.db, { artifactId: board, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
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
  app.route('/api', createBoardRoutes())
  app.route('/api', createVersionRoutes())
  app.route('/api', comments)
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
    const r = (await readRoom({ ROOM: rooms.binding }, board, { userId: cast.owner, kind: 'board' })) as any
    return r.rev as number
  }
  return { d1, cast, board, rooms, call, session, key, rev }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function seeded(s: Setup) {
  const k = await s.key(s.cast.owner)
  const r = await s.call('POST', `/boards/${s.board}/edit`, k, {
    base_version: 0,
    ops: [{ op: 'add_unit', unit: { type: 'section', id: 'sec_a', title: '課題', notes: ['一つ目'] } }],
  })
  expect(r.status).toBe(200)
  return r.body.version as number
}

describe('/api/boards', () => {
  test('an API key creates, reads and edits a board; answers are plain JSON (no data frame)', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const made = await s.call('POST', '/boards', k, {
      title: 'HTTP のボード',
      units: [{ type: 'section', id: 'h1', title: '中', notes: ['付箋'] }],
    })
    expect(made.status).toBe(201)
    const id = made.body.id
    const read = await s.call('GET', `/boards/${id}`, k)
    expect(read.status).toBe(200)
    expect(read.body.outline.sections[0].title).toBe('中')
    expect(typeof read.body.text).toBe('string')
    const edit = await s.call('POST', `/boards/${id}/edit`, k, {
      base_version: read.body.version,
      ops: [{ op: 'add_note', section: 'h1', text: '足した' }],
    })
    expect(edit.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const st = (await readRoom({ ROOM: s.rooms.binding }, id, { userId: s.cast.owner, kind: 'board' })) as any
    expect(checkLayout(st.elements)).toEqual([])
  })

  test('the same Idempotency-Key twice writes once and says it was replayed', async () => {
    const s = await setup()
    const version = await seeded(s)
    const k = { ...(await s.key(s.cast.owner)), 'Idempotency-Key': 'http-k-1' }
    const body = { base_version: version, ops: [{ op: 'add_note', section: 'sec_a', text: '一度' }] }
    const a = await s.call('POST', `/boards/${s.board}/edit`, k, body)
    const b = await s.call('POST', `/boards/${s.board}/edit`, k, body)
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(b.body.version).toBe(a.body.version)
    expect(await s.rev()).toBe(a.body.version)
  })

  test('a read-only key, a viewer and a commenter cannot write; nothing changes', async () => {
    const s = await setup()
    const version = await seeded(s)
    const body = { base_version: version, ops: [{ op: 'add_note', section: 'sec_a', text: 'x' }] }
    const ro = await s.call('POST', `/boards/${s.board}/edit`, await s.key(s.cast.owner, ['artifacts:read']), body)
    expect(ro.status).toBe(403)
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      const r = await s.call('POST', `/boards/${s.board}/edit`, s.session(who), body)
      expect(r.status).toBe(403)
      const viaKey = await s.call('POST', `/boards/${s.board}/edit`, await s.key(who), body)
      expect(viaKey.status).toBe(403)
    }
    expect(await s.rev()).toBe(version)
  })

  test('a publicly shared board: an API key gets 202 and an approval; a person in the app writes at once', async () => {
    const s = await setup()
    const version = await seeded(s)
    await seedLinkShare(s.d1.db, { artifactId: s.board, createdBy: s.cast.owner })
    const body = { base_version: version, ops: [{ op: 'add_note', section: 'sec_a', text: '公開中' }] }
    const viaKey = await s.call('POST', `/boards/${s.board}/edit`, await s.key(s.cast.owner), body)
    expect(viaKey.status).toBe(202)
    expect(viaKey.body.status).toBe('approval_required')
    expect(await s.rev()).toBe(version)
    const viaSession = await s.call('POST', `/boards/${s.board}/edit`, s.session(s.cast.owner), body)
    expect(viaSession.status).toBe(200)
  })

  test('a body larger than the limit is refused before it is read in full; a bad body is 422', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const big = await s.call('POST', `/boards/${s.board}/edit`, k, `{"x":"${'a'.repeat(BOARD_BODY_MAX_BYTES + 10)}"}`)
    expect(big.status).toBe(413)
    const bad = await s.call('POST', `/boards/${s.board}/edit`, k, { base_version: 0, ops: [{ op: 'raw' }] })
    expect(bad.status).toBe(422)
  })
})

describe('R2 over HTTP: an API key cannot restore a board', () => {
  test('POST /api/artifacts/:id/versions/:n/restore with an API key is refused (shared or not); a person can restore', async () => {
    const s = await setup()
    const version = await seeded(s)
    const snap = await requestSnapshot({ ROOM: s.rooms.binding } as never, s.board, {
      trigger: 'manual',
      actor: actorOf({ via: 'session', userId: s.cast.owner, loginProvider: 'access' }),
    })
    expect(snap.ok).toBe(true)
    await s.call('POST', `/boards/${s.board}/edit`, s.session(s.cast.owner), {
      base_version: version,
      ops: [{ op: 'add_note', text: '後で' }],
    })
    const before = await s.rev()
    const k = await s.key(s.cast.owner)
    const refused = await s.call('POST', `/artifacts/${s.board}/versions/1/restore`, k, {})
    expect(refused.status).toBe(422)
    expect(refused.body.error).toBe('board_restore_unavailable')
    expect(await s.rev()).toBe(before)
    await seedLinkShare(s.d1.db, { artifactId: s.board, createdBy: s.cast.owner })
    const shared = await s.call('POST', `/artifacts/${s.board}/versions/1/restore`, k, {})
    expect(shared.body.error).toBe('board_restore_unavailable')
    expect(await s.rev()).toBe(before)
    // 人（セッション）が画面から戻すのは、今までどおり（T3a-2）。
    const byPerson = await s.call('POST', `/artifacts/${s.board}/versions/1/restore`, s.session(s.cast.owner), {})
    expect(byPerson.status).toBe(201)
  })
})

describe('T3b-1 over HTTP: comments on boards', () => {
  /** セクションを置いて、付箋（四角）の ID を返す。 */
  async function noteIds(s: Setup) {
    await seeded(s)
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const st = (await readRoom({ ROOM: s.rooms.binding }, s.board, { userId: s.cast.owner, kind: 'board' })) as any
    return (st.elements as { id: string; type: string }[]).filter((e) => e.type === 'rectangle').map((e) => e.id)
  }

  test('people and keys comment on an element or a point; the list returns the place; documents are unchanged', async () => {
    const s = await setup()
    const [note] = await noteIds(s)
    const owner = s.session(s.cast.owner)
    const onElement = await s.call('POST', `/artifacts/${s.board}/threads`, owner, {
      body: 'この付箋',
      anchor: { board: 1, element: note },
      quote: '一つ目',
    })
    expect(onElement.status).toBe(201)
    const viaKey = await s.call('POST', `/artifacts/${s.board}/threads`, await s.key(s.cast.owner), {
      body: 'ここ',
      anchor: { board: 1, point: { x: 12.3456, y: -8 } },
    })
    expect(viaKey.status).toBe(201)
    const whole = await s.call('POST', `/artifacts/${s.board}/threads`, owner, { body: '全体へ' })
    expect(whole.status).toBe(201)
    const list = await s.call('GET', `/artifacts/${s.board}/threads`, owner)
    expect(list.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をゆるく読む
    const anchors = new Map(list.body.threads.map((t: any) => [t.id, t.anchor]))
    expect(anchors.get(onElement.body.threadId)).toEqual({ board: 1, element: note })
    // 点は 2 桁に丸めて持つ。
    expect(anchors.get(viaKey.body.threadId)).toEqual({ board: 1, point: { x: 12.35, y: -8 } })
    expect(anchors.get(whole.body.threadId)).toBeNull()
    // 文書の位置は、今までどおり中身を見ずに持つ。
    const doc = await s.call('POST', `/artifacts/${s.cast.doc}/threads`, owner, {
      body: '文書へ',
      anchor: { anything: 'kept as is' },
      blockId: 'b1',
    })
    expect(doc.status).toBe(201)
    expect(
      s.d1.sqlite.query('SELECT anchor, block_id FROM comment_threads WHERE id = ?').get(doc.body.threadId),
    ).toEqual({ anchor: '{"anything":"kept as is"}', block_id: 'b1' })
  })

  test('the place is checked: no missing element, no element of another board, no tabs or blocks, no other shapes', async () => {
    const s = await setup()
    await noteIds(s)
    // 別のボードの要素。
    const other = await seedArtifact(s.d1.db, {
      orgId: s.cast.orgId,
      ownerId: s.cast.owner,
      kind: 'board',
      title: 'B2',
    })
    const k = await s.key(s.cast.owner)
    await s.call('POST', `/boards/${other}/edit`, k, {
      base_version: 0,
      ops: [{ op: 'add_note', text: '別のボード' }],
    })
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const st = (await readRoom({ ROOM: s.rooms.binding }, other, { userId: s.cast.owner, kind: 'board' })) as any
    const foreign = (st.elements as { id: string; type: string }[]).find((e) => e.type === 'rectangle')?.id
    expect(foreign).toBeDefined()
    const owner = s.session(s.cast.owner)
    const cases: [unknown, string][] = [
      [{ body: 'x', anchor: { board: 1, element: 'missing_element' } }, 'element_not_found'],
      [{ body: 'x', anchor: { board: 1, element: foreign } }, 'element_not_found'],
      [{ body: 'x', anchor: { board: 1, element: 'bad id!' } }, 'invalid_position'],
      [{ body: 'x', anchor: { board: 1, point: { x: 1, y: Number.MAX_VALUE } } }, 'invalid_position'],
      [{ body: 'x', anchor: { board: 1, element: 'a', extra: 1 } }, 'invalid_position'],
      [{ body: 'x', anchor: { v: 1, start: 'a', end: 'b' } }, 'invalid_position'],
      [{ body: 'x', blockId: 'b1' }, 'invalid_position'],
      [{ body: 'x', tabId: 't1' }, 'invalid_position'],
    ]
    for (const [body, error] of cases) {
      for (const headers of [owner, k]) {
        const r = await s.call('POST', `/artifacts/${s.board}/threads`, headers, body)
        expect([body, r.status, r.body.error]).toEqual([body, 422, error])
      }
    }
    expect(s.d1.sqlite.query('SELECT count(*) AS n FROM comment_threads WHERE artifact_id = ?').get(s.board)).toEqual({
      n: 0,
    })
  })

  test('reply, resolve, reopen, edit, react, send to agents, take back and delete all work on a board thread', async () => {
    const s = await setup()
    const [note] = await noteIds(s)
    const owner = s.session(s.cast.owner)
    const made = await s.call('POST', `/artifacts/${s.board}/threads`, owner, {
      body: '最初',
      anchor: { board: 1, element: note },
    })
    const thread = made.body.threadId
    const cid = made.body.openingCommentId
    const steps: [string, string, unknown, number][] = [
      ['POST', `/threads/${thread}/replies`, { body: '返信' }, 201],
      ['PATCH', `/threads/${thread}`, { status: 'resolved' }, 200],
      ['PATCH', `/threads/${thread}`, { status: 'open' }, 200],
      ['PATCH', `/threads/${thread}/comments/${cid}`, { body: '直した' }, 200],
      ['PUT', `/threads/${thread}/comments/${cid}/reactions`, { emoji: '👍' }, 200],
      ['DELETE', `/threads/${thread}/comments/${cid}/reactions`, { emoji: '👍' }, 200],
      ['POST', `/threads/${thread}/send-to-agent`, {}, 200],
      ['DELETE', `/threads/${thread}/send-to-agent`, undefined, 200],
    ]
    for (const [method, path, body, status] of steps) {
      const r = await s.call(method, path, owner, body)
      expect([method, path, r.status]).toEqual([method, path, status])
    }
    expect(s.d1.sqlite.query('SELECT body FROM comments WHERE id = ?').get(cid)).toEqual({ body: '直した' })
    const removed = await s.call('DELETE', `/threads/${thread}/comments/${cid}`, owner)
    expect(removed.status).toBe(200)
  })

  test('the same rights as documents: a commenter writes; a viewer neither sees nor writes; outsiders get "not found"', async () => {
    const s = await setup()
    const [note] = await noteIds(s)
    const byCommenter = await s.call('POST', `/artifacts/${s.board}/threads`, s.session(s.cast.commenter), {
      body: 'コメントの人',
      anchor: { board: 1, element: note },
    })
    expect(byCommenter.status).toBe(201)
    for (const who of [s.cast.viewer, s.cast.outsider]) {
      const list = await s.call('GET', `/artifacts/${s.board}/threads`, s.session(who))
      expect(list.status).toBe(404)
      const write = await s.call('POST', `/artifacts/${s.board}/threads`, s.session(who), {
        body: 'x',
        anchor: { board: 1, element: note },
      })
      expect(write.status).toBe(404)
      const reply = await s.call('POST', `/threads/${byCommenter.body.threadId}/replies`, s.session(who), { body: 'x' })
      expect(reply.status).toBe(404)
    }
  })

  test('a thread whose element is deleted later stays (its place is kept; readers show it as a comment without a place)', async () => {
    const s = await setup()
    const [note] = await noteIds(s)
    const owner = s.session(s.cast.owner)
    const made = await s.call('POST', `/artifacts/${s.board}/threads`, owner, {
      body: '消える付箋',
      anchor: { board: 1, element: note },
    })
    const del = await s.call('POST', `/boards/${s.board}/edit`, owner, {
      base_version: await s.rev(),
      ops: [{ op: 'delete', id: note }],
    })
    expect(del.status).toBe(200)
    const list = await s.call('GET', `/artifacts/${s.board}/threads`, owner)
    // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をゆるく読む
    const t = list.body.threads.find((x: any) => x.id === made.body.threadId)
    expect(t.anchor).toEqual({ board: 1, element: note })
    expect(t.comments[0].body).toBe('消える付箋')
    // 消えた要素に、新しく付けることはできない。
    const again = await s.call('POST', `/artifacts/${s.board}/threads`, owner, {
      body: 'x',
      anchor: { board: 1, element: note },
    })
    expect(again.body.error).toBe('element_not_found')
  })

  test('an old board thread made before stage 3b (no checked place) is shown and can be answered', async () => {
    const s = await setup()
    const made = await createThread(s.d1.db, {
      artifactId: s.board,
      actor: actorOf({ via: 'session', userId: s.cast.owner, loginProvider: 'access' }),
      author: { name: null, email: null },
      body: '前からある',
      anchor: { legacy: true },
    })
    if (!made) throw new Error('thread was not made')
    const list = await s.call('GET', `/artifacts/${s.board}/threads`, s.session(s.cast.owner))
    // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をゆるく読む
    expect(list.body.threads.map((t: any) => t.id)).toContain(made.threadId)
    const reply = await s.call('POST', `/threads/${made.threadId}/replies`, s.session(s.cast.owner), { body: '返信' })
    expect(reply.status).toBe(201)
  })
})
