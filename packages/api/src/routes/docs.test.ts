// T2a-4: 文書の中身を読む・直す・作る HTTP の経路（routes/docs.ts）。MCP の doc_* と同じ中身（mcp/tools/doc-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts
// （test/doc-kit.ts）。行き先の形は新しい形にして試す。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { textOf } from '@app/editor'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { seedCast, seedLinkShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeR2 } from '../test/harness'
import { ORIGIN, asKey, makeD1, makeEnv, makeExecutionContext, mintKey } from '../test/api-key-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import type { AppEnv, PersonResult } from '../types'
import { DOC_BODY_MAX_BYTES, createDocRoutes } from './docs'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

async function setup(o: { freeze?: boolean; target?: 1 | 2 } = {}) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const rooms = makeRoomNamespace(Room, d1.db, { docRulesTarget: o.target ?? DOC_RULES.editor })
  const env = makeEnv(d1, {
    ROOM: rooms.binding,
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
  app.route('/api', createDocRoutes({ docRulesTarget: o.target ?? DOC_RULES.editor }))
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
  ) => asKey((await mintKey(d1.db, { userId, scopes })).secret)
  const rawTexts = async (id: string) => {
    const r = await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind: 'doc' })
    return r.ok ? (r.tabs?.[0]?.nodes.map((n) => textOf(n)) ?? []) : null
  }
  return { d1, cast, rooms, call, session, key, rawTexts }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function filled(s: Setup, markdown: string) {
  const read = await s.call('GET', `/docs/${s.cast.doc}`, s.session(s.cast.owner))
  expect(read.status).toBe(200)
  const edit = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), {
    base_version: read.body.version,
    ops: [{ op: 'replace_block', id: read.body.blocks[0].id, markdown }],
    stream: false,
  })
  expect(edit.status).toBe(200)
  return (await s.call('GET', `/docs/${s.cast.doc}`, s.session(s.cast.owner))).body
}

describe('HTTP: GET /api/docs/:id and POST /api/docs/:id/edit', () => {
  test('a signed-in editor reads and edits; the answer is plain JSON with the stored characters', async () => {
    const s = await setup()
    const IVS = '\u{E0100}'
    const read = await filled(s, `葛${IVS}城の計画`)
    expect(read.markdown).toContain(`葛${IVS}城の計画`) // HTTP は字を変えない（枠も無い）
    const edit = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.editor), {
      base_version: read.version,
      ops: [{ op: 'replace_text', id: read.blocks[0].id, find: '計画', replace: '予定' }],
    })
    expect(edit.status).toBe(200)
    expect(edit.body).toMatchObject({ version: read.version + 1 })
    expect(await s.rawTexts(s.cast.doc)).toEqual([`葛${IVS}城の予定`])
  })

  test('API keys: without artifacts:read, no read; without artifacts:write, no write; the room is not asked', async () => {
    const s = await setup()
    const read = await filled(s, '秘密の本文')
    const before = s.rooms.calls.length
    const writeOnly = await s.key(s.cast.owner, ['artifacts:write'])
    const r = await s.call('GET', `/docs/${s.cast.doc}`, writeOnly)
    expect(r).toMatchObject({ status: 403, body: { error: 'scope_missing' } })
    expect(JSON.stringify(r.body)).not.toContain('秘密')
    const readOnly = await s.key(s.cast.owner, ['artifacts:read'])
    const w = await s.call('POST', `/docs/${s.cast.doc}/edit`, readOnly, {
      base_version: read.version,
      ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
    })
    expect(w).toMatchObject({ status: 403, body: { error: 'scope_missing' } })
    expect(s.rooms.calls.length).toBe(before)
    const c = await s.call('POST', '/docs', readOnly, { orgId: s.cast.orgId })
    expect(c).toMatchObject({ status: 403, body: { error: 'scope_missing' } })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['秘密の本文'])
  })

  test('viewers and commenters cannot write (session or key)', async () => {
    const s = await setup()
    const read = await filled(s, '元')
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      for (const headers of [s.session(who), await s.key(who)]) {
        const w = await s.call('POST', `/docs/${s.cast.doc}/edit`, headers, {
          base_version: read.version,
          ops: [{ op: 'replace_text', id: read.blocks[0].id, find: '元', replace: '新' }],
        })
        expect(w).toMatchObject({ status: 403, body: { error: 'role_insufficient' } })
      }
    }
    expect(await s.rawTexts(s.cast.doc)).toEqual(['元'])
  })

  test('publicly shared: an API key gets an approval request (202, nothing written); a signed-in person can still edit', async () => {
    const s = await setup()
    const read = await filled(s, '公開中')
    await seedLinkShare(s.d1.db, { artifactId: s.cast.doc, createdBy: s.cast.owner })
    const op = { op: 'replace_text', id: read.blocks[0].id, find: '公開中', replace: '直した' }
    const byKey = await s.call('POST', `/docs/${s.cast.doc}/edit`, await s.key(s.cast.owner), {
      base_version: read.version,
      ops: [op],
    })
    expect(byKey).toMatchObject({ status: 202, body: { status: 'approval_required' } })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['公開中'])
    const byPerson = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), {
      base_version: read.version,
      ops: [op],
    })
    expect(byPerson.status).toBe(200)
  })

  test('while writes are frozen, edits and creation are refused with 503 (reading still works)', async () => {
    const s = await setup({ freeze: true })
    expect((await s.call('GET', `/docs/${s.cast.doc}`, s.session(s.cast.owner))).status).toBe(200)
    const w = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), {
      base_version: 0,
      ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
    })
    expect(w).toMatchObject({ status: 503, body: { error: 'maintenance' } })
    expect((await s.call('POST', '/docs', s.session(s.cast.owner), { orgId: s.cast.orgId })).status).toBe(503)
  })

  test('a stale base_version on the same block refuses the whole request with every reason', async () => {
    const s = await setup()
    const read = await filled(s, 'A\n\nB')
    const [a, b] = read.blocks.map((x: { id: string }) => x.id)
    await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.editor), {
      base_version: read.version,
      ops: [{ op: 'replace_text', id: a, find: 'A', replace: 'A2' }],
    })
    const stale = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), {
      base_version: read.version,
      ops: [
        { op: 'replace_text', id: b, find: 'B', replace: 'B2' },
        { op: 'delete_block', id: a },
      ],
    })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: 'conflict', version: read.version + 1 })
    expect(stale.body.problems).toEqual([
      { op: 1, reason: 'block_changed', block: a, changed_at_version: read.version + 1 },
    ])
    expect(await s.rawTexts(s.cast.doc)).toEqual(['A2', 'B'])
  })

  test('cross-site writes with only a cookie are refused (CSRF); bad bodies and huge bodies are refused', async () => {
    const s = await setup()
    const cross = await s.call(
      'POST',
      `/docs/${s.cast.doc}/edit`,
      {
        [SESSION]: s.cast.owner,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      { base_version: 0, ops: [{ op: 'insert_after', after: null, markdown: 'x' }] },
    )
    expect(cross.status).toBe(403)
    const shape = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), { ops: [] })
    expect(shape).toMatchObject({ status: 422, body: { error: 'invalid' } })
    const notJson = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.owner), 'not json')
    expect(notJson.status).toBe(422)
    const huge = await s.call(
      'POST',
      `/docs/${s.cast.doc}/edit`,
      s.session(s.cast.owner),
      JSON.stringify({
        base_version: 0,
        ops: [{ op: 'insert_after', after: null, markdown: 'a'.repeat(DOC_BODY_MAX_BYTES) }],
      }),
    )
    expect(huge).toMatchObject({ status: 413, body: { error: 'body_too_large' } })
    const badQuery = await s.call('GET', `/docs/${s.cast.doc}?start=-1`, s.session(s.cast.owner))
    expect(badQuery.status).toBe(422)
    expect(await s.rawTexts(s.cast.doc)).toEqual([''])
  })

  test('not signed in → 401; no access → 404 (the same as a missing id)', async () => {
    const s = await setup()
    expect((await s.call('GET', `/docs/${s.cast.doc}`, {})).status).toBe(401)
    expect((await s.call('GET', `/docs/${s.cast.doc}`, s.session(s.cast.outsider))).status).toBe(404)
    expect((await s.call('GET', '/docs/nope', s.session(s.cast.owner))).status).toBe(404)
  })
})

describe('HTTP: POST /api/docs', () => {
  test('creates a document with content (201) owned by the caller', async () => {
    const s = await setup()
    const made = await s.call('POST', '/docs', s.session(s.cast.owner), {
      title: '新しい文書',
      markdown: '## 見出し\n\n本文',
      orgId: s.cast.orgId,
    })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ title: '新しい文書' })
    expect(await s.rawTexts(made.body.id)).toEqual(['見出し', '本文'])
    const row = s.d1.sqlite.query('SELECT owner_id, kind FROM artifacts WHERE id = ?').get(made.body.id)
    expect(row).toEqual({ owner_id: s.cast.owner, kind: 'doc' })
  })

  test('before the target form is switched, creation is refused and nothing is created', async () => {
    const s = await setup({ target: DOC_RULES.plainText })
    const count = () => s.d1.sqlite.query('SELECT count(*) AS n FROM artifacts').get()
    const before = count()
    const made = await s.call('POST', '/docs', s.session(s.cast.owner), { markdown: 'x', orgId: s.cast.orgId })
    expect(made).toMatchObject({ status: 409, body: { error: 'not_editor_form' } })
    expect(count()).toEqual(before)
  })
})

describe('HTTP: Idempotency-Key on the two write routes', () => {
  test('edit and create with the same key are applied once; the second answer says Idempotent-Replayed', async () => {
    const s = await setup()
    const read = await filled(s, '本文')
    const headers = { ...s.session(s.cast.owner), 'Idempotency-Key': 'http-key-1' }
    const body = {
      base_version: read.version,
      ops: [{ op: 'insert_after', after: null, markdown: '一度だけ' }],
      stream: false,
    }
    const a = await s.call('POST', `/docs/${s.cast.doc}/edit`, headers, body)
    const b = await s.call('POST', `/docs/${s.cast.doc}/edit`, headers, body)
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(b.headers.get('Idempotent-Replayed')).toBe('true')
    expect(b.body.version).toBe(a.body.version)
    expect(await s.rawTexts(s.cast.doc)).toEqual(['一度だけ', '本文'])
    const count = () => (s.d1.sqlite.query('SELECT count(*) AS n FROM artifacts').get() as { n: number }).n
    const before = count()
    const createHeaders = { ...s.session(s.cast.owner), 'Idempotency-Key': 'http-key-2' }
    const made = { title: 't', markdown: 'x', orgId: s.cast.orgId }
    const c1 = await s.call('POST', '/docs', createHeaders, made)
    const c2 = await s.call('POST', '/docs', createHeaders, made)
    expect(c1.status).toBe(201)
    expect(c2.status).toBe(201)
    expect(c2.body.id).toBe(c1.body.id)
    expect(c2.headers.get('Idempotent-Replayed')).toBe('true')
    expect(count()).toBe(before + 1)
  })
})

describe('HTTP: タブ（T2b-9。画面が使う経路）', () => {
  const undo: (() => void)[] = []
  const afterThis = (fn: () => void) => undo.push(fn)
  afterEach(() => {
    for (const fn of undo.splice(0)) fn()
  })
  test('編集の人は、足す・名前を変える・並べ替える・消すができる。閲覧・コメントの人はできない', async () => {
    const s = await setup()
    // タブを消す前に版を写す（部屋の版の置き場を、このテストの D1 と R2 に向ける）。
    const r2 = makeR2()
    const io = { ...snapshotIo }
    afterThis(() => Object.assign(snapshotIo, io))
    snapshotIo.db = () => s.d1.db
    snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
    const read = await filled(s, '本文')
    const first = read.tabs[0].id as string
    const add = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.editor), {
      base_version: read.version,
      ops: [
        { op: 'add_tab', title: '二つめ' },
        { op: 'add_tab', title: '三つめ' },
      ],
    })
    expect(add.status).toBe(200)
    const [second, third] = add.body.results.map((r: { tab: string }) => r.tab)
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      const ng = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(who), {
        base_version: add.body.version,
        ops: [{ op: 'delete_tab', tab: second }],
      })
      expect(ng.status).toBe(403)
    }
    // エージェント（API キー）は、消す・並べ替えるができない（道具の決めと同じ）。足す・名前はできる。
    for (const op of [
      { op: 'delete_tab', tab: second },
      { op: 'move_tab', tab: third, after: null },
    ]) {
      const byKey = await s.call('POST', `/docs/${s.cast.doc}/edit`, await s.key(s.cast.editor), {
        base_version: add.body.version,
        ops: [op],
      })
      expect(byKey.status).toBe(403)
      expect(byKey.body.error).toBe('session_required')
    }
    const change = await s.call('POST', `/docs/${s.cast.doc}/edit`, s.session(s.cast.editor), {
      base_version: add.body.version,
      ops: [
        { op: 'move_tab', tab: third, after: null },
        { op: 'rename_tab', tab: first, title: '本文' },
        { op: 'delete_tab', tab: second },
      ],
    })
    expect(change.status).toBe(200)
    const after = await s.call('GET', `/docs/${s.cast.doc}`, s.session(s.cast.viewer))
    expect(after.body.tabs.map((t: { id: string; title: string }) => [t.id, t.title])).toEqual([
      [third, '三つめ'],
      [first, '本文'],
    ])
  })
})
