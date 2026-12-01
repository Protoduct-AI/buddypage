// TS-3: 公開共有中のシートへの、エージェントの書き込みの承認（SPEC v07 6.3「公開共有中は承認（下見は「どのセルが、何から何に」。
// 上限を越える書き換えは、V7 と同じく断る）」、3章「承認」: 結びつけるのは名指しした単位の番号と `meta_rev`）。
// 本物の OAuth の層と `/mcp` の入口、本物の部屋、本物の承認の経路（スライドの approvals.slides.test.ts と同じ組み立て）。
import { beforeAll, describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { editSheetRoom } from '../sheet/ops/room-edit'
import { calcService, loadCalcCore } from '../test/calc-kit'
import { holdNextAccess, makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'
import { parseContentChange, createApprovalRoutes } from './approvals'
import { createShareRoutes } from './shares'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: テストの中で、答えの JSON をゆるく読む
type Loose = any

beforeAll(async () => {
  await loadCalcCore()
}, 120_000)

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const sheet = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet', title: '売上' })
  await seedShare(w.db, { artifactId: sheet, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = {
    ROOM: rooms.binding,
    FILES: r2,
    CALC: calcService(),
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  }
  w.setEnv(env)
  const hooks: { beforeEdit: (() => Promise<void>) | null } = { beforeEdit: null }
  const editCalls: Record<string, unknown>[] = []
  const approvalRoutes = createApprovalRoutes({
    now: () => Date.now(),
    shareRoutes: createShareRoutes(),
    async editSheetRoom(e, id, person, body) {
      editCalls.push(body)
      if (hooks.beforeEdit) await hooks.beforeEdit()
      return editSheetRoom(e, id, person, body)
    },
  })
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', async (c, next) => {
    const who = people.get(c.req.header('x-who') ?? '')
    if (!who) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', w.db)
    c.set('person', who)
    return next()
  })
  app.route('/api', approvalRoutes)
  const call = async (who: Person, method: string, path: string, body?: unknown) => {
    const name = `p${people.size}`
    people.set(name, who)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'x-who': name, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env as never,
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Loose }
  }
  const key = (who: string, scopes: Parameters<McpWorld['key']>[1] = ['artifacts:read', 'artifacts:write']) =>
    w.key(who, scopes)
  const room = async () =>
    (await readRoom({ ROOM: rooms.binding }, sheet, { userId: cast.owner, kind: 'sheet' })) as Loose
  /** 人（セッション）が HTTP の書く口で直す（画面の代わり。承認は要らない）。 */
  const person = async (ops: Record<string, unknown>[]) => {
    const st = await room()
    const r = await editSheetRoom({ ROOM: rooms.binding }, sheet, session(cast.editor), { base_version: st.rev, ops })
    expect(r.status).toBe(200)
    return r.body as Loose
  }
  const publish = async () => {
    await seedLinkShare(w.db, { artifactId: sheet, createdBy: cast.owner })
    w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(sheet)
  }
  const audit = (action: string) =>
    w.d1.sqlite.query('SELECT actor_via, detail FROM audit_log WHERE action = ?').all(action) as {
      actor_via: string
      detail: string
    }[]
  return { w, cast, sheet, rooms, env, hooks, editCalls, call, key, room, person, publish, audit }
}
type Setup = Awaited<ReturnType<typeof setup>>

async function seededAndPublished(s: Setup) {
  const owner = await s.key(s.cast.owner)
  const made = await s.w.callTool(owner, 'sheet_edit', {
    id: s.sheet,
    base_version: 0,
    ops: [
      { op: 'add_sheet', name: 'Sales' },
      {
        op: 'set_cells',
        range: 'A1',
        values: [
          ['Item', 'Amount'],
          ['Apples', 120],
          ['Pears', 80],
          ['Total', '=SUM(B2:B3)'],
        ],
      },
    ],
  })
  expect(made.error).toBeNull()
  await s.publish()
  return { owner }
}

async function ask(s: Setup, owner: string, ops: Loose[]) {
  const read = await s.w.callTool(owner, 'sheet_read', { id: s.sheet, values: 'formulas' })
  const edit = await s.w.callTool(owner, 'sheet_edit', { id: s.sheet, base_version: read.data?.version, ops })
  expect(edit.error).toBeNull()
  expect(edit.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
  return { id: String(edit.data?.approvalId), version: read.data?.version as number }
}

const approve = async (s: Setup, id: string, who = s.cast.owner) => {
  const view = await s.call(session(who), 'GET', `/approvals/${id}`)
  if (view.status !== 200) return view
  return s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: view.body.approval.changeHash })
}

const value = async (s: Setup, cell: string) => {
  const owner = await s.key(s.cast.owner)
  const r = await s.w.callTool(owner, 'sheet_read', { id: s.sheet, range: cell })
  return (r.data as Loose).cells[0]?.value ?? null
}

describe('approval of sheet changes on a publicly shared sheet', () => {
  test('nothing changes without approval; the approval shows which cells change from what to what; approving writes once', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const before = await s.room()
    const a = await ask(s, owner, [
      { op: 'set_cells', range: 'B2', values: [[150], ['=B2/2']] },
      { op: 'insert_rows', at: 4, count: 2 },
      { op: 'rename_sheet', sheet: 'Sales', name: 'Fruit' },
    ])
    expect((await s.room()).rev).toBe(before.rev)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    expect(view.status).toBe(200)
    const change = view.body.approval.change
    expect(change.kind).toBe('sheet.edit')
    expect(change.summary).toMatchObject({ cells: 2, rows_inserted: 2, sheets_renamed: 1 })
    expect(change.changes).toEqual([
      { sheet: 'Sales', what: 'value', cell: 'B2', before: '120', after: '150' },
      { sheet: 'Sales', what: 'value', cell: 'B3', before: '80', after: '=B2/2' },
      { sheet: 'Sales', what: 'insert_rows', cell: '4:5' },
      { sheet: 'Sales', what: 'rename_sheet', before: 'Sales', after: 'Fruit' },
    ])
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    expect(done.body.approval.state).toBe('approved')
    expect(await value(s, 'B6')).toBe('225')
    expect(s.editCalls).toHaveLength(1)
    // 結びつけた単位（書くセル、位置を使うシートの行・列の並び、名前を変えるシートの並び）と、共有の番号。
    const sent = JSON.parse(JSON.stringify(s.editCalls[0])) as Loose
    expect(typeof sent.expect_meta_rev).toBe('number')
    const units = Object.keys(sent.expect_sheet)
    expect(units.filter((u) => u.startsWith('cell:'))).toHaveLength(2)
    expect(units.filter((u) => u.startsWith('rows:') || u.startsWith('cols:'))).toHaveLength(2)
    expect(units).toContain('sheets')
    const rows = s.audit('sheet.edit')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.actor_via).toBe('api_key')
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toMatchObject({ approvedBy: s.cast.owner })
    const again = await approve(s, a.id)
    expect(again.status).toBe(409)
  })

  test('review 1: a change of number format shows in the preview as typed (30 → 3000%, ¥30, a date); added rows and columns show too', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [
      { op: 'set_cells', range: 'B3', values: [['3000%'], ['¥30'], ['2026-01-01']] },
      { op: 'set_cells', range: 'AB150', values: [['far']] },
    ])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    const change = view.body.approval.change
    expect(change.changes).toEqual([
      { sheet: 'Sales', what: 'value', cell: 'B3', before: '80', after: '3000%' },
      { sheet: 'Sales', what: 'value', cell: 'B4', before: '=SUM(B2:B3)', after: '¥30' },
      { sheet: 'Sales', what: 'value', cell: 'B5', before: null, after: '2026/01/01' },
      { sheet: 'Sales', what: 'value', cell: 'AB150', before: null, after: 'far' },
      { sheet: 'Sales', what: 'insert_rows', cell: '101:150' },
      { sheet: 'Sales', what: 'insert_columns', cell: 'AA:AB' },
    ])
    expect(change.summary).toMatchObject({ cells: 4, rows_inserted: 50, columns_inserted: 2 })
    // 値は同じで形だけが変わる書き込みも、前と後が違って見える。
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    const b = await ask(s, owner, [{ op: 'set_cells', range: 'B3', values: [['300000%']] }])
    const v2 = await s.call(session(s.cast.owner), 'GET', `/approvals/${b.id}`)
    expect(v2.body.approval.change.changes).toEqual([
      { sheet: 'Sales', what: 'value', cell: 'B3', before: '3000%', after: '300000%' },
    ])
    // 丸めた表示が同じでも、値が違えば正しい数を添える（30.004 → 30.001 は「30.00」どうしにならない）。
    const r1 = await s.w.callTool(owner, 'sheet_read', { id: s.sheet, values: 'formulas' })
    const w1 = await s.w.callTool(owner, 'sheet_edit', {
      id: s.sheet,
      base_version: (r1.data as Loose).version,
      ops: [
        { op: 'set_cells', range: 'C2', values: [['30.004']] },
        { op: 'set_format', range: 'C2', number_format: 'number', decimals: 2 },
      ],
    })
    expect(w1.data).toMatchObject({ status: 'approval_required' })
    expect((await approve(s, String((w1.data as Loose).approvalId))).status).toBe(200)
    const d = await ask(s, owner, [{ op: 'set_cells', range: 'C2', values: [[30.001]] }])
    const v4 = await s.call(session(s.cast.owner), 'GET', `/approvals/${d.id}`)
    expect(v4.body.approval.change.changes).toEqual([
      { sheet: 'Sales', what: 'value', cell: 'C2', before: '30.00 (30.004)', after: '30.00 (30.001)' },
    ])
    // 数を、数に見える文字に替える書き込み（'120）は、打つ形で出す。丸めで隠れる値（¥1,000 の形に 999.6）にも数を添える。
    const e = await ask(s, owner, [
      { op: 'set_cells', range: 'B2', values: [["'120"]] },
      { op: 'set_cells', range: 'B4', values: [[30.4]] },
    ])
    const v5 = await s.call(session(s.cast.owner), 'GET', `/approvals/${e.id}`)
    expect(v5.body.approval.change.changes).toEqual([
      { sheet: 'Sales', what: 'value', cell: 'B2', before: '120', after: "'120" },
      { sheet: 'Sales', what: 'value', cell: 'B4', before: '¥30', after: '¥30 (30.4)' },
    ])
    // 打った 30 は形を決めないので、前の形（通貨）のまま、値も同じ: 変わらないので、承認も頼まない。
    const read = await s.w.callTool(owner, 'sheet_read', { id: s.sheet, values: 'formulas' })
    const same = await s.w.callTool(owner, 'sheet_edit', {
      id: s.sheet,
      base_version: (read.data as Loose).version,
      ops: [{ op: 'set_cells', range: 'B4', values: [['30']] }],
    })
    expect(same.data).toMatchObject({ unchanged: true })
  })

  test('a named cell changed after asking: not carried out; a change in another cell does not stop it', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_cells', range: 'B2', values: [[999]] }])
    await s.person([{ op: 'set_cells', range: 'B2', values: [[121]] }])
    const no = await approve(s, a.id)
    expect(no.body.approval.state).toBe('invalid')
    expect(no.body.approval.invalidReason).toBe('content_changed')
    expect(await value(s, 'B2')).toBe('121')
    const b = await ask(s, owner, [{ op: 'set_cells', range: 'B2', values: [[999]] }])
    await s.person([{ op: 'set_cells', range: 'C9', values: [['note']] }])
    const yes = await approve(s, b.id)
    expect(yes.status).toBe(200)
    expect(await value(s, 'B2')).toBe('999')
  })

  test('rows inserted after asking (positions may have shifted): not carried out, also when it lands between approving and writing', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_cells', range: 'C2', values: [['x']] }])
    await s.person([{ op: 'insert_rows', at: 1 }])
    const no = await approve(s, a.id)
    expect(no.body.approval.state).toBe('invalid')
    const b = await ask(s, owner, [{ op: 'set_cells', range: 'C3', values: [['y']] }])
    s.hooks.beforeEdit = async () => {
      s.hooks.beforeEdit = null
      await s.person([{ op: 'delete_rows', at: 1 }])
    }
    const late = await approve(s, b.id)
    expect(late.body.approval.state).toBe('invalid')
    const st = await s.room()
    expect(JSON.stringify(st.book)).not.toContain('"\'y"')
  })

  test('sharing changing (meta_rev) after asking makes the approval unusable; too large a change is refused before asking', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'delete_rows', at: 3 }])
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.sheet)
    const done = await approve(s, a.id)
    expect(done.status).toBe(409)
    expect(await value(s, 'A3')).toBe('Pears')
    // 1,000 を越える単位を結びつける書き換えは、承認を作らずに断る。
    const read = await s.w.callTool(owner, 'sheet_read', { id: s.sheet })
    const big = await s.w.callTool(owner, 'sheet_edit', {
      id: s.sheet,
      base_version: (read.data as Loose).version,
      ops: [{ op: 'set_cells', range: 'A10', values: Array.from({ length: 1100 }, (_, i) => [i]) }],
    })
    expect(big.error).toMatchObject({ error: 'approval_too_large', status: 413 })
  })

  test('a stored sheet change with a bad shape is read as nothing', () => {
    const good = {
      kind: 'sheet.edit',
      request: { base_version: 1, ops: [{ op: 'set_cells', range: 'A1', values: [[1]] }] },
      idem: null,
      sheetRevs: { 'cell:sAAAAAAAA:rAAAAAAAA:cAAAAAAAA': 0, sheets: 2 },
      preview: [{ sheet: 'S', what: 'value', cell: 'A1', before: null, after: '1' }],
      summary: {
        cells: 1,
        formats: 0,
        rows_inserted: 0,
        rows_deleted: 0,
        columns_inserted: 0,
        columns_deleted: 0,
        sheets_added: 0,
        sheets_renamed: 0,
        sheets_deleted: 0,
        marks_cleared: 0,
      },
    }
    expect(parseContentChange('sheet.edit', good)).not.toBeNull()
    for (const bad of [
      { ...good, sheetRevs: { 'not a unit': 1 } },
      { ...good, preview: [{ sheet: 'S', what: 'drop_table', cell: 'A1' }] },
      { ...good, preview: [{ sheet: 'S', what: 'value', cell: '<script>' }] },
      { ...good, summary: { cells: 1 } },
      { ...good, request: { base_version: 1, ops: [] } },
    ])
      expect(parseContentChange('sheet.edit', bad)).toBeNull()
  })
})

// TX-1b（守りの一覧 G7・N5）: 判定（公開でない）の後、部屋が書く前の聞き直しの間に公開リンクができたら、書かずに承認へ回る。
describe('a public link made between the check and the room write (G7)', () => {
  test('N5: the sharing changed after the check and before the room write: the check is done again and an approval is asked for', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'sheet_edit', {
      id: s.sheet,
      base_version: 0,
      ops: [
        { op: 'add_sheet', name: 'Sales' },
        {
          op: 'set_cells',
          range: 'A1',
          values: [
            ['Item', 'Amount'],
            ['Apples', 120],
          ],
        },
      ],
    })
    expect(made.error).toBeNull()
    const read = await s.w.callTool(owner, 'sheet_read', { id: s.sheet })
    const before = await s.room()
    const hold = holdNextAccess(s.rooms.harness(s.sheet))
    const pending = s.w.callTool(owner, 'sheet_edit', {
      id: s.sheet,
      base_version: read.data?.version,
      ops: [{ op: 'set_cells', range: 'A2', values: [['Plums']] }],
    })
    await hold.reached
    await s.publish()
    hold.release()
    const edit = await pending
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    expect((await s.room()).rev).toBe(before.rev)
  })
})
