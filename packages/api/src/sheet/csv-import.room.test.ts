// TS-6: CSV の取り込み（画面が Yjs に書く）を、部屋が受け入れるか。大きな取り込みの小分けの更新が、部屋の1通の上限と検査を
// 通り、ほかの人に同じに見えること。式として取り込んだ式も、部屋の検査（S6・参照の先）を通ること。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { addSheet, applyCsvImport, csvSheetName, parseCsv, planCsvImport, readA1Book, readBookView } from '@app/sheet'
import type * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb, makeR2 } from '../test/harness'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

async function setup() {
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
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning: {} })
  harness.control.now = NOW
  cleanups.push(() => {
    for (const c of harness.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  })
  const connect = (user: string) => harness.connect(user, { kind: 'sheet' })
  return { ...cast, harness, connect }
}

function importInto(doc: Y.Doc, text: string, formulas = false) {
  const parsed = parseCsv(text)
  if (!parsed.ok) throw new Error(parsed.error.code)
  const planned = planCsvImport(doc, parsed.rows, { name: csvSheetName('import.csv', readBookView(doc)), formulas })
  if (!planned.ok) throw new Error(JSON.stringify(planned.error))
  return applyCsvImport(doc, planned.plan)
}

describe('CSV import through the room (TS-6)', () => {
  test('a 10,000-row import goes through in several updates; the other editor sees the same book', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    addSheet(a.doc, 'Sheet1', 20, 5)
    await harness.settle()
    // 5 列 × 1万行 = 5万セル（ブックの上限ちょうど）。
    const line = `${'長い文字'.repeat(20)},=1+1,2026/11/26,"a,b",'=RAND()`
    const updates = importInto(a.doc, `${Array(10_000).fill(line).join('\r\n')}\r\n`)
    expect(updates).toBeGreaterThan(3)
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const room = readA1Book(harness.room.document)
    expect(readA1Book(a.doc)).toEqual(room)
    expect(readA1Book(b.doc)).toEqual(room)
    expect(room.sheets[1]!.cells.length).toBe(50_000)
    expect(room.sheets[1]!.cells.find((c) => c.row === 0 && c.col === 1)!.input).toBe("'=1+1")
    expect(room.sheets[1]!.cells.find((c) => c.row === 0 && c.col === 4)!.input).toBe("'=RAND()")
  })

  test('imported formulas (the person chose “as formulas”) pass the room checks and point at the new sheet', async () => {
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    addSheet(a.doc, 'Sheet1', 20, 5)
    await harness.settle()
    importInto(a.doc, '1,2,=A1+B1,=SUM(A1:A400),=Sheet1!A1\n', true)
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const s = readA1Book(harness.room.document).sheets[1]!
    expect(s.rows).toBe(400)
    expect(s.cells.map((c) => c.input)).toEqual(['1', '2', '=A1+B1', '=SUM(A1:A400)', '=Sheet1!A1'])
  })

  test('a viewer’s import is refused (read-only); nothing reaches the book', async () => {
    const { harness, owner, viewer, connect } = await setup()
    const a = await connect(owner)
    const v = await connect(viewer)
    addSheet(a.doc, 'Sheet1', 20, 5)
    await harness.settle()
    importInto(v.doc, 'x,y\n')
    await harness.settle()
    expect(v.rejections()[0]).toMatchObject({ reason: 'read-only' })
    expect(readBookView(harness.room.document).sheets.map((s) => s.name)).toEqual(['Sheet1'])
  })
})
