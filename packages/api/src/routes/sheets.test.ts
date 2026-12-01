// TS-3: シートの中身を読む・直す・作る HTTP の経路（routes/sheets.ts）。MCP の sheet_* と同じ中身（mcp/tools/sheet-core.ts）。
// 守りの順は本体と同じ（書き込み止め → CSRF → D1 → ログインの門。門と API キーの確かめは本物）。部屋は本物の room.ts。
import { beforeAll, describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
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
import { type CalcKitOptions, calcService, hasFormula, loadCalcCore } from '../test/calc-kit'
import { eq } from 'drizzle-orm'
import { artifacts, events, versions } from '../db/schema'
import { readSheetContent } from '../mcp/tools/sheet-core'
import { writeSheetReadHintsRoom } from '../sheet/ops/room-edit'
import { SHEETS_BODY_MAX_BYTES, createSheetsRoutes } from './sheets'

const Room = await loadRoomClass(mock.module)
const SESSION = 'x-test-session-user'

beforeAll(async () => {
  await loadCalcCore()
}, 120_000)

async function setup(
  o: { freeze?: boolean; noCalc?: boolean; exportLimit?: 'none' | 'deny'; calc?: CalcKitOptions } = {},
) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db)
  const deck = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet', title: 'S' })
  await seedShare(d1.db, { artifactId: deck, userId: cast.viewer, role: 'viewer', createdBy: cast.owner })
  await seedShare(d1.db, { artifactId: deck, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
  const rooms = makeRoomNamespace(Room, d1.db)
  const r2 = makeR2()
  snapshotIo.db = () => d1.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = makeEnv(d1, {
    ROOM: rooms.binding,
    FILES: r2,
    ...(o.noCalc ? {} : { CALC: calcService(o.calc) }),
    WRITE_FREEZE: o.freeze ? '1' : '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
    ...(o.exportLimit === 'none' ? {} : { RL_EXPORT: { limit: async () => ({ success: o.exportLimit !== 'deny' }) } }),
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
  app.route('/api', createSheetsRoutes())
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
    const text = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return {
      status: res.status,
      headers: res.headers,
      text,
      // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をテストの中で読む
      body: json as any,
    }
  }
  const session = (userId: string) => ({ [SESSION]: userId, Origin: ORIGIN, 'Content-Type': 'application/json' })
  const key = async (
    userId: string,
    scopes: Parameters<typeof mintKey>[1]['scopes'] = ['artifacts:read', 'artifacts:write'],
  ) => ({ ...asKey((await mintKey(d1.db, { userId, scopes })).secret), 'Content-Type': 'application/json' })
  const rev = async () => {
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const r = (await readRoom({ ROOM: rooms.binding }, deck, { userId: cast.owner, kind: 'sheet' })) as any
    return r as { rev: number; sheets: { id: string; name: string }[] }
  }
  return { d1, cast, deck, rooms, call, session, key, rev, env }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function seeded(s: Setup) {
  const k = await s.key(s.cast.owner)
  const r = await s.call('POST', `/sheets/${s.deck}/edit`, k, {
    base_version: 0,
    ops: [
      { op: 'add_sheet', name: 'Data' },
      {
        op: 'set_cells',
        range: 'A1',
        values: [
          [1, 2],
          ['=A1+B1', null],
        ],
      },
    ],
  })
  expect(r.status).toBe(200)
  return { version: r.body.version as number }
}

describe('HTTP routes for sheets (same core as the MCP tools)', () => {
  test('create, read and edit with an API key; the same Idempotency-Key twice creates one sheet', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const body = { title: 'Book', sheets: [{ name: 'One', values: [['a', '=1+1']] }], timezone: 'UTC' }
    const a = await s.call('POST', '/sheets', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(a.status).toBe(201)
    expect(a.body.url).toContain(`/t/${a.body.id}`)
    const b = await s.call('POST', '/sheets', { ...k, 'Idempotency-Key': 'one' }, body)
    expect(b.body.id).toBe(a.body.id)
    expect(b.headers.get('Idempotent-Replayed')).toBe('true')
    const read = await s.call('GET', `/sheets/${a.body.id}?as=markdown`, k)
    expect(read.status).toBe(200)
    expect(read.body.timezone).toBe('UTC')
    expect(read.body.cells).toEqual([
      expect.objectContaining({ cell: 'A1', value: 'a' }),
      expect.objectContaining({ cell: 'B1', formula: '=1+1', value: '2' }),
    ])
    expect(read.body.markdown).toContain('| 1 | a | 2 |')
    const { version } = await seeded(s)
    const e = await s.call('POST', `/sheets/${s.deck}/edit`, k, {
      base_version: version,
      ops: [{ op: 'set_cells', range: 'B2', values: [['=A2*2']] }],
    })
    expect(e.status).toBe(200)
    const one = await s.call('GET', `/sheets/${s.deck}?sheet=Data&range=B2&values=values`, k)
    expect(one.body.cells).toEqual([expect.objectContaining({ cell: 'B2', value: '6' })])
    const badQuery = await s.call('GET', `/sheets/${s.deck}?values=all`, k)
    expect(badQuery.status).toBe(422)
  })

  test('a read-only key, a viewer and a commenter cannot write; nothing changes', async () => {
    const s = await setup()
    const { version } = await seeded(s)
    const body = { base_version: version, ops: [{ op: 'delete_rows', at: 1 }] }
    const ro = await s.call('POST', `/sheets/${s.deck}/edit`, await s.key(s.cast.owner, ['artifacts:read']), body)
    expect(ro.status).toBe(403)
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      expect((await s.call('POST', `/sheets/${s.deck}/edit`, s.session(who), body)).status).toBe(403)
    }
    expect((await s.rev()).rev).toBe(version)
  })

  test('a publicly shared sheet: an API key gets 202 and an approval; a person in the app writes at once', async () => {
    const s = await setup()
    const { version } = await seeded(s)
    await seedLinkShare(s.d1.db, { artifactId: s.deck, createdBy: s.cast.owner })
    const body = { base_version: version, ops: [{ op: 'set_cells', range: 'C1', values: [['public']] }] }
    const viaKey = await s.call('POST', `/sheets/${s.deck}/edit`, await s.key(s.cast.owner), body)
    expect(viaKey.status).toBe(202)
    expect(viaKey.body.status).toBe('approval_required')
    expect((await s.rev()).rev).toBe(version)
    const viaSession = await s.call('POST', `/sheets/${s.deck}/edit`, s.session(s.cast.owner), body)
    expect(viaSession.status).toBe(200)
  })

  test('a body larger than the limit is refused before it is read in full; a bad body is 422; unknown fields are refused; the write freeze is 503', async () => {
    const s = await setup()
    const k = await s.key(s.cast.owner)
    const big = await s.call('POST', `/sheets/${s.deck}/edit`, k, `{"x":"${'a'.repeat(SHEETS_BODY_MAX_BYTES + 10)}"}`)
    expect(big.status).toBe(413)
    const bad = await s.call('POST', `/sheets/${s.deck}/edit`, k, { base_version: 0, ops: [{ op: 'nope' }] })
    expect(bad.status).toBe(422)
    const unknown = await s.call('POST', `/sheets/${s.deck}/edit`, k, {
      base_version: 0,
      ops: [{ op: 'delete_rows', at: 1, preview: true }],
    })
    expect(unknown.body.error).toBe('unknown_field')
    const f = await setup({ freeze: true })
    const frozen = await f.call('POST', '/sheets', await f.key(f.cast.owner), { title: 'x' })
    expect(frozen.status).toBe(503)
  })
})

describe('CSV export (TS-6, V9)', () => {
  /** 守りの要る文字・数・式を入れたシート。 */
  async function withValues(s: Setup) {
    const k = await s.key(s.cast.owner)
    const r = await s.call('POST', `/sheets/${s.deck}/edit`, k, {
      base_version: 0,
      ops: [
        { op: 'add_sheet', name: 'Data' },
        {
          op: 'set_cells',
          range: 'A1',
          values: [
            ['\'=HYPERLINK("http://evil")', "'-1+2", "'@SUM(A1)", "'\tx", "' =1"],
            [-5, '¥1,000', '2026/11/26', '=1+2', 'a,"b"'],
            ["'＝1", "'+cmd|' /C calc'!A0", true, '50%', null],
          ],
        },
      ],
    })
    expect(r.status).toBe(200)
  }

  test('a viewer exports the shown values; text that a spreadsheet would run gets a leading quote; numbers do not', async () => {
    const s = await setup()
    await withValues(s)
    const r = await s.call('GET', `/sheets/${s.deck}/export.csv?sheet=Data`, s.session(s.cast.viewer))
    expect(r.status).toBe(200)
    expect(r.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(r.headers.get('Content-Disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('S - Data.csv')}`)
    expect(r.headers.get('X-Sheet-Calculation')).toBe('ok')
    expect(r.text.split('\r\n')).toEqual([
      `\uFEFF"'=HYPERLINK(""http://evil"")",'-1+2,'@SUM(A1),'\tx,' =1`,
      '-5,"¥1,000",2026/11/26,3,"a,""b"""',
      `'＝1,'+cmd|' /C calc'!A0,TRUE,50%`.concat(','),
      '',
    ])
  })

  test('without the calculation service the formulas are written as guarded text and the header says so', async () => {
    const s = await setup({ noCalc: true })
    await withValues(s)
    const r = await s.call('GET', `/sheets/${s.deck}/export.csv`, s.session(s.cast.owner))
    expect(r.status).toBe(200)
    expect(r.headers.get('X-Sheet-Calculation')).toBe('not_configured')
    expect(r.text).toContain(",'=1+2,")
    expect(r.text).toContain(',2026/11/26,')
  })

  test('who may export: read keys yes, write-only keys and strangers no; wrong kind, unknown sheet and a too-large range are refused', async () => {
    const s = await setup()
    await withValues(s)
    const ok = await s.call('GET', `/sheets/${s.deck}/export.csv`, await s.key(s.cast.viewer, ['artifacts:read']))
    expect(ok.status).toBe(200)
    const writeOnly = await s.call(
      'GET',
      `/sheets/${s.deck}/export.csv`,
      await s.key(s.cast.owner, ['artifacts:write']),
    )
    expect(writeOnly.status).toBe(403)
    expect((await s.call('GET', `/sheets/${s.deck}/export.csv`, s.session(s.cast.outsider))).status).toBe(404)
    expect((await s.call('GET', `/sheets/${s.deck}/export.csv`, {})).status).toBe(401)
    const missing = await s.call('GET', `/sheets/${s.deck}/export.csv?sheet=Nope`, s.session(s.cast.owner))
    expect(missing.status).toBe(404)
    expect(missing.body.error).toBe('sheet_not_found')
    const doc = await seedArtifact(s.d1.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'doc', title: 'D' })
    expect((await s.call('GET', `/sheets/${doc}/export.csv`, s.session(s.cast.owner))).status).toBe(422)
    const k = await s.key(s.cast.owner)
    const read = await s.call('GET', `/sheets/${s.deck}`, k)
    const big = await s.call('POST', `/sheets/${s.deck}/edit`, k, {
      base_version: read.body.version,
      ops: [{ op: 'set_cells', sheet: 'Data', range: 'GR600', values: [['far']] }],
    })
    expect(big.status).toBe(200)
    const tooLarge = await s.call('GET', `/sheets/${s.deck}/export.csv?sheet=Data`, s.session(s.cast.owner))
    expect(tooLarge.status).toBe(413)
    expect(tooLarge.body.error).toBe('export_too_large')
  })

  test('the HTTP export is rate limited per person (RL_EXPORT); without the binding it is refused (503)', async () => {
    const denied = await setup({ exportLimit: 'deny' })
    await withValues(denied)
    const r = await denied.call('GET', `/sheets/${denied.deck}/export.csv`, denied.session(denied.cast.owner))
    expect(r.status).toBe(429)
    expect(r.body.error).toBe('rate_limited')
    const none = await setup({ exportLimit: 'none' })
    await withValues(none)
    const n = await none.call('GET', `/sheets/${none.deck}/export.csv`, none.session(none.cast.owner))
    expect(n.status).toBe(503)
    expect(n.body.error).toBe('rate_limit_unavailable')
  })
})

// TS-8（SPEC v07 4.9 の P10、4.4 の 9）: 読む GET は、計算の止まる式の印を部屋に書かない。答えの中だけで外す。
describe('TS-8: the read GETs do not write calculation marks', () => {
  const CRASH = '=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))'

  /** 止まる式（C1）と、それを使わない式（C2）を置いたシート。 */
  async function stopping(calls?: NonNullable<CalcKitOptions['calls']>) {
    const s = await setup({ calc: { crashIf: (req) => hasFormula(req, CRASH), ...(calls ? { calls } : {}) } })
    const { version } = await seeded(s)
    const w = await s.call('POST', `/sheets/${s.deck}/edit`, await s.key(s.cast.owner), {
      base_version: version,
      ops: [{ op: 'set_cells', range: 'C1', values: [[CRASH], ['=A2*10']] }],
    })
    expect(w.status).toBe(200)
    return s
  }

  /** 部屋の印・改訂番号・版・出来事・アーティファクトの行（GET の前後で同じはず）。 */
  async function state(s: Setup) {
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const room = (await readRoom({ ROOM: s.rooms.binding }, s.deck, { userId: s.cast.owner, kind: 'sheet' })) as any
    return {
      rev: room.rev as number,
      marks: room.marks as unknown[],
      versions: (await s.d1.db.select().from(versions).where(eq(versions.artifactId, s.deck))).length,
      events: (await s.d1.db.select().from(events).where(eq(events.artifactId, s.deck))).length,
      artifact: (await s.d1.db.select().from(artifacts).where(eq(artifacts.id, s.deck)))[0],
    }
  }

  test('GET /api/sheets/:id and /export.csv by the owner (an editor) leave the room marks, the revision and the versions as they were; the answers leave the formula out', async () => {
    const s = await stopping()
    const before = await state(s)
    expect(before.marks).toEqual([])
    for (const who of [s.session(s.cast.owner), await s.key(s.cast.owner)]) {
      const read = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, who)
      expect(read.status).toBe(200)
      expect(read.body.calculation).toMatchObject({ status: 'ok', not_calculated: 1 })
      expect(read.body.calculation.marked).toBeUndefined()
      const c1 = read.body.cells.find((c: { cell: string }) => c.cell === 'C1')
      expect(c1).toMatchObject({ formula: CRASH, not_calculated: true })
      expect(c1.value).toBeUndefined()
      expect(read.body.cells.find((c: { cell: string }) => c.cell === 'C2')).toMatchObject({ value: '30' })
      const csv = await s.call('GET', `/sheets/${s.deck}/export.csv?sheet=Data`, who)
      expect(csv.status).toBe(200)
      expect(csv.headers.get('X-Sheet-Calculation')).toBe('ok')
      expect(csv.headers.get('X-Sheet-Not-Calculated')).toBe('1')
      expect(csv.text.split('\r\n')).toEqual([`\uFEFF1,2,'${CRASH}`, '3,,30', ''])
    }
    // 閲覧・コメントの人の GET も同じ。
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      expect((await s.call('GET', `/sheets/${s.deck}`, s.session(who))).body.calculation.not_calculated).toBe(1)
      expect((await s.call('GET', `/sheets/${s.deck}/export.csv`, s.session(who))).status).toBe(200)
    }
    expect(await state(s)).toEqual(before)
  })

  test('the GET answer is the same as a reading that writes marks (values and "not_calculated"), except the "marked" count', async () => {
    const s = await stopping()
    const person = { via: 'session' as const, userId: s.cast.owner, loginProvider: 'access' as const }
    const ctx = {
      env: s.env,
      db: s.d1.db,
      now: () => Date.now(),
      // biome-ignore lint/suspicious/noExplicitAny: 読み取りは、ほかの文脈を使わない
    } as any
    const get = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, s.session(s.cast.owner))
    expect((await state(s)).marks).toEqual([])
    // 編集の人の、印を書く読み取り（MCP の sheet_read の道）。
    const writes = await readSheetContent(ctx, person, { id: s.deck, sheet: 'Data' }, { marks: 'if_editor' })
    if (!writes.ok) throw new Error('read failed')
    const w = writes.data as { cells: unknown[]; calculation: Record<string, unknown> }
    expect(w.calculation).toMatchObject({ status: 'ok', not_calculated: 1, marked: 1 })
    expect((await state(s)).marks).toHaveLength(1)
    expect(get.body.cells).toEqual(w.cells)
    const { marked: _m, evaluated_at: _a, ...rest } = w.calculation
    const { evaluated_at: _b, ...getRest } = get.body.calculation
    expect(getRest).toEqual(rest)
    // 印のあとの GET も、同じ答え（印で外す）で、何も書かない。
    const after = await state(s)
    const again = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, s.session(s.cast.owner))
    expect(again.body.cells).toEqual(w.cells)
    expect(await state(s)).toEqual(after)
  })

  test('reads that do not mark keep what they found outside the room document: the next read of the same revision asks the calculator once; an edit drops it', async () => {
    const calls: NonNullable<CalcKitOptions['calls']> = []
    const s = await stopping(calls)
    const evaluations = () => calls.filter((c) => c.op === 'evaluate').length
    const before = await state(s)
    const viewer = s.session(s.cast.viewer)
    const asked: number[] = []
    for (let i = 0; i < 3; i++) {
      calls.length = 0
      const r = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, viewer)
      expect(r.body.calculation).toMatchObject({ status: 'ok', not_calculated: 1 })
      asked.push(evaluations())
    }
    // 1回目は探す（数回）。2回目からは控えで先に外すので1回。
    expect(asked[0]).toBeGreaterThan(1)
    expect(asked.slice(1)).toEqual([1, 1])
    // CSV（ほかの人・読むだけの鍵）も同じ控えを使う。
    calls.length = 0
    const csv = await s.call(
      'GET',
      `/sheets/${s.deck}/export.csv?sheet=Data`,
      await s.key(s.cast.viewer, ['artifacts:read']),
    )
    expect(csv.headers.get('X-Sheet-Not-Calculated')).toBe('1')
    expect(evaluations()).toBe(1)
    // 控えは文書の外: 印・改訂番号・版・出来事は変わらない。
    expect(await state(s)).toEqual(before)
    // 中身が変わる（改訂番号が進む）と、控えは使わない（探し直す）。
    const w = await s.call('POST', `/sheets/${s.deck}/edit`, await s.key(s.cast.owner), {
      base_version: before.rev,
      ops: [{ op: 'set_cells', range: 'D1', values: [['x']] }],
    })
    expect(w.status).toBe(200)
    calls.length = 0
    const after = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, viewer)
    expect(after.body.calculation).toMatchObject({ status: 'ok', not_calculated: 1 })
    expect(evaluations()).toBeGreaterThan(1)
  })

  test('the room keeps a hint only for its current revision and well-formed marks; answers never show it', async () => {
    const s = await stopping()
    const env = { ROOM: s.rooms.binding }
    // biome-ignore lint/suspicious/noExplicitAny: 部屋の答えをゆるく読む
    const read = async () => (await readRoom(env, s.deck, { userId: s.cast.owner, kind: 'sheet' })) as any
    const now = await read()
    const c1 = now.book.sheets[0].cells.find((c: { row: number; col: number }) => c.row === 0 && c.col === 2)
    expect(now.readHints).toEqual([])
    await writeSheetReadHintsRoom(env, s.deck, now.rev - 1, [{ cell: c1.id, mark: c1.mark }])
    expect((await read()).readHints).toEqual([])
    await writeSheetReadHintsRoom(env, s.deck, now.rev, [{ cell: c1.id, mark: 'NOT-HEX!' }])
    expect((await read()).readHints).toEqual([])
    await writeSheetReadHintsRoom(env, s.deck, now.rev, [{ cell: c1.id, mark: c1.mark }])
    const kept = await read()
    expect(kept.readHints).toEqual([{ cell: c1.id, mark: c1.mark }])
    expect(kept.rev).toBe(now.rev)
    expect(kept.marks).toEqual([])
    const r = await s.call('GET', `/sheets/${s.deck}?sheet=Data`, s.session(s.cast.viewer))
    expect(r.text).not.toContain('readHints')
    expect(r.text).not.toContain(c1.mark)
  })
})
