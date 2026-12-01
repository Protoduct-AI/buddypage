// TS-2: シートの部屋（接続、断られた接続だけが止まる、単位ごとの番号、読む口、版の写しと復元、構造の数の 8 割・10 割、複製して
// 続ける）。SPEC v07 6章 TS-2 の行と 6.2 の2。部屋は偽の実行環境（room/testing.ts）、D1 は bun:sqlite、R2 は偽物。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import {
  addSheet,
  cellsKv,
  deleteAxis,
  deleteSheet,
  insertAxis,
  moveAxis,
  patchStyles,
  readA1Book,
  readBookView,
  readColWidths,
  readStyles,
  renameSheet,
  SHEET_RULES,
  SHEET_RULES_TARGET,
  setColumnWidths,
  setFormats,
  setInput,
  setTimezone,
  sheetsGone,
  sheetsMap,
} from '@app/sheet'
import type { RoomMessage } from '@app/shared'
import { asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type SnapshotBucket, type SnapshotResult, sheetContentFormat, snapshotIo } from '../room/snapshot'
import { countStructs } from '../room/structs'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb, makeR2 } from '../test/harness'
import type { SheetState } from './content'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const)
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const open = (artifactId: string, t: Partial<RoomTuning> = tuning) => {
    const h = makeRoomHarness(Room, { artifactId, db, tuning: t })
    h.control.now = NOW
    cleanups.push(() => {
      for (const c of h.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    })
    return h
  }
  const harness = open(id)
  const connect = (user: string, opts: { rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'sheet', ...opts })
  return { ...cast, db, id, r2, harness, open, connect }
}

async function read(h: RoomHarness, id: string, userId: string) {
  const res = await h.state.event(
    () =>
      h.room.fetch(
        new Request(`http://room${ROOM_PATH.read}`, {
          method: 'GET',
          headers: { [ROOM_HEADER.name]: id, [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: 'sheet' },
        }),
      ),
    { reply: true },
  )
  await h.settle()
  return { status: res.status, body: (await res.json()) as SheetState & Record<string, unknown> }
}

async function ask(harness: RoomHarness, id: string, body: unknown): Promise<SnapshotResult> {
  const res = await harness.room.fetch(
    new Request(`http://room${ROOM_PATH.snapshot}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify(body),
    }),
  )
  await harness.settle()
  expect(res.status).toBe(200)
  return (await res.json()) as SnapshotResult
}

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const manual = (userId: string) => ({ trigger: 'manual', actor: actorOf(session(userId)) })
const restoreTo = (userId: string, n: number) => ({
  trigger: 'restore',
  actor: actorOf(session(userId)),
  restoredFrom: n,
})

const capacities = (c: FakeClient) =>
  c.notices.filter((n): n is Extract<RoomMessage, { type: 'capacity' }> => n.type === 'capacity').map((n) => n.level)

/** シートの見える形（並び、名前、大きさ、セルの入力と数の形、時間帯）。 */
const picture = (doc: Y.Doc) => readA1Book(doc)

describe('writing a sheet', () => {
  test('two editors write; everyone has the same book; the hello names the sheet rules', async () => {
    const { harness, owner, editor, viewer, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    const v = await connect(viewer)
    expect(a.hello()).toMatchObject({ kind: 'sheet', canEdit: true, rulesVersion: SHEET_RULES_TARGET, rulesOk: true })
    expect(v.hello()).toMatchObject({ canEdit: false })
    const sheet = addSheet(a.doc, 'Sheet1', 20, 5)
    await harness.settle()
    setInput(a.doc, sheet, 0, 0, '10')
    setInput(b.doc, sheet, 1, 0, '=A1*2')
    setFormats(b.doc, sheet, [{ row: 0, col: 0, numFmt: { kind: 'currency', decimals: 0 } }])
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    for (const d of [a.doc, b.doc, v.doc]) expect(picture(d)).toEqual(picture(harness.room.document))
    expect(picture(harness.room.document).sheets[0]!.cells.map((c) => c.input)).toEqual(['10', '=A1*2'])
  })

  test('a viewer and a screen on another rules version cannot write; TS-1’s version is not this one', async () => {
    const { harness, owner, viewer, connect } = await setup()
    expect(SHEET_RULES_TARGET).toBe(SHEET_RULES.styles)
    const v = await connect(viewer)
    const old = await connect(owner, { rules: SHEET_RULES.first })
    addSheet(v.doc, 'V')
    addSheet(old.doc, 'O')
    await harness.settle()
    expect(v.rejections()[0]).toMatchObject({ reason: 'read-only' })
    expect(old.rejections()[0]).toMatchObject({ reason: 'rules-mismatch' })
    expect(readBookView(harness.room.document).sheets).toEqual([])
  })

  test('a bad update stops only that connection; the other person keeps writing', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    const sheet = addSheet(a.doc, 'S', 5, 5)
    await harness.settle()
    // b が、別の型の値をセルに入れる（画面を通さずに）。
    const r = readBookView(b.doc).byId.get(sheet)!
    ;(sheetsMap(b.doc).get(sheet)!.get('cells') as Y.Array<unknown>).push([
      { key: `${r.rows.live[0]}:${r.cols.live[0]}`, val: { v: { html: '<img>' } } },
    ])
    await harness.settle()
    expect(b.rejections()[0]).toMatchObject({ reason: 'content', detail: 'sheet.bad-cell' })
    setInput(a.doc, sheet, 2, 2, 'still fine')
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect(cellsKv(harness.room.document, sheet).liveCount()).toBe(1)
  })
})

describe('numbers per unit and the read port', () => {
  test('cells, number formats, rows, columns and the sheet list each have their own last revision', async () => {
    const { harness, id, owner, connect } = await setup()
    const a = await connect(owner)
    const sheet = addSheet(a.doc, 'S', 5, 5)
    await harness.settle()
    setInput(a.doc, sheet, 0, 0, '1')
    await harness.settle()
    setInput(a.doc, sheet, 1, 1, '2')
    await harness.settle()
    let s = (await read(harness, id, owner)).body
    const [c1, c2] = s.book.sheets[0]!.cells.map((c) => c.id!)
    const rev1 = s.cellRevs[c1!]!.value
    const rev2 = s.cellRevs[c2!]!.value
    expect(rev2).toBeGreaterThan(rev1)
    expect(s.cellRevs[c1!]!.format).toBe(0)
    const sheetsRev = s.sheetsRev
    const rowsRev = s.sheets[0]!.rowsRev
    expect(sheetsRev).toBeGreaterThan(0)
    // 数の形だけを変える: 値の番号は動かず、数の形の番号が進む。
    setFormats(a.doc, sheet, [{ row: 0, col: 0, numFmt: { kind: 'percent', decimals: 0 } }])
    await harness.settle()
    s = (await read(harness, id, owner)).body
    expect(s.cellRevs[c1!]!.value).toBe(rev1)
    expect(s.cellRevs[c1!]!.format).toBeGreaterThan(rev2)
    // 行を入れる: 行の並びの番号が進む。列とシートの並びは動かない。
    insertAxis(a.doc, sheet, 'rows', 0, 1)
    await harness.settle()
    s = (await read(harness, id, owner)).body
    expect(s.sheets[0]!.rowsRev).toBeGreaterThan(rowsRev)
    expect(s.sheetsRev).toBe(sheetsRev)
    renameSheet(a.doc, sheet, 'Renamed')
    await harness.settle()
    s = (await read(harness, id, owner)).body
    expect(s.sheetsRev).toBeGreaterThan(sheetsRev)
    expect(s.sheets[0]).toMatchObject({ name: 'Renamed', rows: 6, cols: 5, number: 1 })
    expect(s).toMatchObject({ kind: 'sheet', rulesVersion: SHEET_RULES_TARGET, capacity: { level: 'ok' } })
    // 読む口の写しは、今の値だけ（部屋の中身と同じブック）。
    expect(s.book).toEqual(JSON.parse(JSON.stringify(readA1Book(harness.room.document))))
  })

  test('the clean-up after a write into a deleted row does not make the room the last editor', async () => {
    const { harness, db, id, owner, editor, connect } = await setup({ lastEditSameMs: 0, lastEditSwitchMs: 0 })
    const a = await connect(owner)
    const sheet = addSheet(a.doc, 'S', 5, 5)
    await harness.settle()
    const b = await connect(editor)
    deleteAxis(a.doc, sheet, 'rows', 1, 1)
    // b はまだ知らない: 届く前に書く（順番に送るので、部屋では a の後）。
    const late = new Y.Doc()
    Y.applyUpdate(late, Y.encodeStateAsUpdate(b.doc))
    await harness.settle()
    const sv = Y.encodeStateVector(late)
    setInput(late, sheet, 1, 0, 'into the gone row')
    b.sendUpdate(Y.encodeStateAsUpdate(late, sv))
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(cellsKv(harness.room.document, sheet).liveCount()).toBe(0)
    const [row] = await db
      .select({ userId: artifacts.lastEditorUserId, via: artifacts.lastEditorVia })
      .from(artifacts)
      .where(eq(artifacts.id, id))
    expect(row).toEqual({ userId: editor, via: 'session' })
  })
})

/** 書式と列の幅（TS-5）を、行・列の位置で（ID は同じでも、並びで比べる）。 */
function look(doc: Y.Doc, sheet: string) {
  const sv = readBookView(doc).byId.get(sheet)
  if (!sv) return null
  const styles: Record<string, unknown> = {}
  for (const [k, st] of readStyles(doc, sheet)) {
    const [r, c] = k.split(':') as [string, string]
    const row = sv.rows.index.get(r)
    const col = sv.cols.index.get(c)
    if (row !== undefined && col !== undefined) styles[`${row},${col}`] = st
  }
  const widths: Record<number, number> = {}
  for (const [c, w] of readColWidths(doc, sheet)) {
    const col = sv.cols.index.get(c)
    if (col !== undefined) widths[col] = w
  }
  return { styles, widths }
}

describe('TS-5: sheets made before styles and column widths', () => {
  test('the room adds the containers when it opens, so two people styling at once are both kept', async () => {
    const { harness, owner, editor, viewer, db, id, connect } = await setup()
    const a = await connect(owner)
    // 前の決まりの形のシート（styles・colWidths が無い）を作る。
    let sheet = ''
    a.doc.transact(() => {
      sheet = addSheet(a.doc, 'Old', 5, 5)
      const s = sheetsMap(a.doc).get(sheet) as Y.Map<unknown>
      s.delete('styles')
      s.delete('colWidths')
    })
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const roomSheet = () => sheetsMap(harness.room.document).get(sheet) as Y.Map<unknown>
    expect(roomSheet().has('styles')).toBe(false)
    const editedBefore = await db
      .select({ at: artifacts.updatedAt, userId: artifacts.lastEditorUserId, via: artifacts.lastEditorVia })
      .from(artifacts)
      .where(eq(artifacts.id, id))
    // 休眠から起きる（部屋が開き直す）と、部屋が入れ物を足す。閲覧の人が開いただけでも同じ。
    harness.wake()
    await connect(viewer)
    expect(roomSheet().get('styles')).toBeInstanceOf(Y.Array)
    expect(roomSheet().get('colWidths')).toBeInstanceOf(Y.Map)
    // 部屋が足しただけでは、「最後に直した人・時刻」は動かない（一覧の並びが、開いただけで変わらない）。
    await harness.settle()
    expect(
      await db
        .select({ at: artifacts.updatedAt, userId: artifacts.lastEditorUserId, via: artifacts.lastEditorVia })
        .from(artifacts)
        .where(eq(artifacts.id, id)),
    ).toEqual(editedBefore)
    const b = await connect(owner)
    const c = await connect(editor)
    // 2人が同時に、初めての書式と幅を書く: どちらも断られない。
    patchStyles(b.doc, sheet, [{ row: 0, col: 0 }], { bold: true })
    setColumnWidths(b.doc, sheet, [{ col: 0, width: 200 }])
    patchStyles(c.doc, sheet, [{ row: 1, col: 1 }], { fill: 'blue' })
    setColumnWidths(c.doc, sheet, [{ col: 1, width: 90 }])
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(c.rejections()).toEqual([])
    expect(readStyles(harness.room.document, sheet).size).toBe(2)
    expect(readColWidths(harness.room.document, sheet).size).toBe(2)
    for (const d of [b.doc, c.doc]) expect(readStyles(d, sheet)).toEqual(readStyles(harness.room.document, sheet))
  })
})

describe('versions', () => {
  async function history() {
    const s = await setup()
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    const sheet = addSheet(a.doc, 'Data', 10, 4)
    const other = addSheet(a.doc, 'Gone later', 3, 3)
    await s.harness.settle()
    setInput(a.doc, sheet, 0, 0, '¥1,200')
    setInput(a.doc, sheet, 1, 0, '=A1*3')
    setInput(b.doc, sheet, 2, 0, "='Gone later'!A1")
    setInput(b.doc, other, 0, 0, '7')
    // TS-5: 書式と列の幅も版に入る。
    patchStyles(a.doc, sheet, [{ row: 0, col: 0 }], { bold: true, fill: 'green' })
    setColumnWidths(b.doc, sheet, [{ col: 0, width: 180 }])
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const v1 = picture(s.harness.room.document)
    const v1Look = look(s.harness.room.document, sheet)
    // 版1の後: 書き換え、行を消す・足す・動かす、列を消す、シートを足す・消す・名前、時間帯。
    setInput(a.doc, sheet, 0, 0, '5')
    setInput(b.doc, sheet, 3, 3, 'new')
    patchStyles(b.doc, sheet, [{ row: 0, col: 0 }], { bold: false, color: 'red' })
    patchStyles(a.doc, sheet, [{ row: 3, col: 3 }], { italic: true })
    setColumnWidths(a.doc, sheet, [
      { col: 0, width: 64 },
      { col: 2, width: 400 },
    ])
    deleteAxis(a.doc, sheet, 'rows', 1, 1)
    insertAxis(b.doc, sheet, 'rows', 0, 2)
    moveAxis(a.doc, sheet, 'cols', 0, 1, 3)
    deleteAxis(b.doc, sheet, 'cols', 1, 1)
    await s.harness.settle()
    const added = addSheet(a.doc, 'Added', 2, 2)
    deleteSheet(b.doc, other)
    renameSheet(a.doc, sheet, 'Renamed')
    setTimezone(b.doc, 'Europe/Paris')
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    return { ...s, a, b, sheet, other, added, v1, v1Look }
  }

  test('a version stores the sheet with the sheet rules and the IronCalc version in its format', async () => {
    const { db, id } = await history()
    const [row] = await db.select().from(versions).where(eq(versions.artifactId, id))
    expect(row!.contentFormat).toBe(sheetContentFormat())
    expect(row!.contentFormat).toBe('yjs-update-v1;rules=3;engine=ironcalc-0.9.1')
  })

  test('restoring brings everything back on every screen: values, formulas, formats, rows, columns, sheets, names, time zone', async () => {
    const { harness, id, editor, a, b, added, other, v1, v1Look, sheet } = await history()
    expect(picture(harness.room.document)).not.toEqual(v1)
    expect(look(harness.room.document, sheet)).not.toEqual(v1Look)
    expect(await ask(harness, id, restoreTo(editor, 1))).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(picture(doc)).toEqual(v1)
      expect(look(doc, sheet)).toEqual(v1Look)
      // 版の後に足したシートは、キーを消さずに消した印で消える。版の後に消したシートは同じ ID で戻る。
      expect(sheetsGone(doc).get(added)).toBe(true)
      expect(sheetsGone(doc).has(other)).toBe(false)
    }
    // 戻した後も書ける。もう1度戻しても変わらない。
    setInput(a.doc, readBookView(a.doc).sheets[0]!.id, 5, 0, 'after')
    await harness.settle()
    expect(a.rejections()).toEqual([])
  })

  test('restoring the latest content again changes nothing', async () => {
    const { harness, id, owner } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const rev = (await harness.room.look()).store.rev
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 3, rev, before: 2 })
  })

  test('a screen typing into a sheet the restore removes is not refused (the sheet is deleted, not unknown)', async () => {
    const { harness, id, editor, b, added } = await history()
    expect(await ask(harness, id, restoreTo(editor, 1))).toMatchObject({ ok: true })
    // b の手元は、もう戻した中身を受け取っている。消えたシートに書いても、断られない（見えないだけ）。
    const sm = sheetsMap(b.doc).get(added)!
    const row = [...(sm.get('rows') as Y.Map<string>).keys()][0]
    const col = [...(sm.get('cols') as Y.Map<string>).keys()][0]
    cellsKv(b.doc, added).set(`${row}:${col}`, { v: 'late' })
    await harness.settle()
    expect(b.rejections()).toEqual([])
  })

  test('a copy starts from the current values, formats and order only (same ids)', async () => {
    const { harness, db, id, owner, orgId, open, other } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const [, source] = await db
      .select()
      .from(versions)
      .where(eq(versions.artifactId, id))
      .orderBy(asc(versions.versionNo))
    const target = await seedArtifact(db, { orgId, ownerId: owner, kind: 'sheet' })
    await db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = open(target)
    const c = await copy.connect(owner, { kind: 'sheet' })
    expect(c.hello()).toMatchObject({ kind: 'sheet', canEdit: true })
    expect(picture(c.doc)).toEqual(picture(harness.room.document))
    for (const sv of readBookView(harness.room.document).sheets)
      expect(look(c.doc, sv.id)).toEqual(look(harness.room.document, sv.id))
    expect(readBookView(c.doc).sheets.map((s) => s.id)).toEqual(
      readBookView(harness.room.document).sheets.map((s) => s.id),
    )
    // 消したシートは、生きた式が指していれば、空の殻と消した印だけ（`'Gone later'!A1` を指す式がある）。
    expect(sheetsGone(c.doc).get(other)).toBe(true)
    expect(cellsKv(c.doc, other).liveCount()).toBe(0)
    expect(countStructs(copy.room.document)).toBeLessThan(countStructs(harness.room.document))
  })
})

describe('the struct limit (v07 6.2 the 2): 80 % tells, 100 % refuses, reading still works, a copy continues', () => {
  test('one person rewriting cells walks the room up to the limit; then a copy has as many structs as its content', async () => {
    const s = await setup({ maxStructs: 400 })
    const { harness, id, owner, editor, connect, db, orgId, open } = s
    const a = await connect(owner)
    const b = await connect(editor)
    const sheet = addSheet(a.doc, 'S', 30, 4)
    await harness.settle()
    // 2人が代わる代わる同じセルを書き換える（v07 6.2 の1: この場面は書いた分だけ構造が増える）。
    const writers = [a, b]
    let k = 0
    while (capacities(a).length === 0 && k < 1000) {
      setInput(writers[k % 2]!.doc, sheet, k % 3, 0, String(k))
      await harness.settle()
      k++
    }
    expect(capacities(a)).toEqual(['near'])
    expect((await read(harness, id, owner)).body.capacity).toMatchObject({ level: 'near' })
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 1 })
    while (a.rejections().length === 0 && b.rejections().length === 0 && k < 2000) {
      setInput(writers[k % 2]!.doc, sheet, k % 3, 0, String(k))
      await harness.settle()
      k++
    }
    expect([...a.rejections(), ...b.rejections()][0]).toMatchObject({ reason: 'too-many-parts' })
    // 読める。
    const r = await read(harness, id, owner)
    expect(r.status).toBe(200)
    expect(r.body.capacity).toMatchObject({ level: 'full' })
    expect(r.body.book.sheets[0]!.cells.length).toBe(3)
    // 版に戻すこと: 写しは作れるが、戻す更新は構造の上限で断られる（v07 6.2 の2「できない見込み」を確かめた）。
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const atVersion = picture(harness.room.document)
    expect(await ask(harness, id, restoreTo(owner, 1))).toMatchObject({
      ok: false,
      reason: 'bad_request',
      detail: 'apply_too-many-parts',
    })
    expect(picture(harness.room.document)).toEqual(atVersion)
    // 複製して続ける: 写しの部屋は、今の中身だけから始まり、構造の数が中身の数まで減っている。
    const [, source] = await db
      .select()
      .from(versions)
      .where(eq(versions.artifactId, id))
      .orderBy(asc(versions.versionNo))
    const target = await seedArtifact(db, { orgId, ownerId: owner, kind: 'sheet' })
    await db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: id, copiedFromVersion: 2 })
      .where(eq(artifacts.id, target))
    const copy = open(target, { maxStructs: 400 })
    const c = await copy.connect(owner, { kind: 'sheet' })
    const structs = countStructs(copy.room.document)
    // 中身の数: シート1枚の鍵 10（TS-5 で書式の配列と列の幅のマップを足した）、行 30、列 4、セルの配列 1、数の形・書式の配列
    // 0（空）、それに根。
    expect(structs).toBeLessThanOrEqual(10 + 30 + 4 + 3)
    expect(picture(c.doc)).toEqual(atVersion)
    setInput(c.doc, sheet, 0, 0, 'continued')
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(capacities(c)).toEqual([])
  })
})
