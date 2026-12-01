// TS-5: 画面の行・列・シート・列の幅・書式の操作と、自分の分だけの取り消し（structure.ts、write.ts の styleCells）。
import { describe, expect, test } from 'bun:test'
import { readA1Book, readBookView, readColWidths, readStyles, setInput, sheetsGone } from '@app/sheet'
import * as Y from 'yjs'
import { readPublicBook } from './public-sheet'
import {
  addSheetOp,
  deleteLines,
  deleteSheetOp,
  insertLines,
  moveLines,
  moveSheetOp,
  nextSheetName,
  renameSheetOp,
  setWidths,
} from './structure'
import { sheetDoc } from './testing'
import { formatCells, SheetHistory, styleCells } from './write'

const ME = { me: true }
const inputs = (doc: Y.Doc) => readA1Book(doc).sheets[0]!.cells.map((c) => `${c.row},${c.col}=${c.input}`)
function sync(...docs: Y.Doc[]) {
  for (const x of docs)
    for (const y of docs) if (x !== y) Y.applyUpdate(y, Y.encodeStateAsUpdate(x, Y.encodeStateVector(y)))
}

describe('rows and columns from the screen', () => {
  test('inserting a row above a formula keeps it pointing at the same cells; undo and redo', () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: '1', A2: '2', A3: '=SUM(A1:A2)' })
    const h = new SheetHistory(doc, ME)
    h.push(insertLines(doc, sheetId, 'rows', 1, 2, ME))
    expect(inputs(doc)).toEqual(['0,0=1', '3,0=2', '4,0==SUM(A1:A4)'])
    h.undo()
    expect(inputs(doc)).toEqual(['0,0=1', '1,0=2', '2,0==SUM(A1:A2)'])
    h.redo()
    expect(readBookView(doc).byId.get(sheetId)!.rows.live).toHaveLength(7)
  })

  test('deleting rows takes their cells, styles and formats; undo brings the same rows back with them', () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: '1', A2: '¥200', B2: 'x', A3: '=A2*2' })
    const view = readBookView(doc)
    const h = new SheetHistory(doc, ME)
    h.push(styleCells(doc, sheetId, view, [{ row: 1, col: 1 }], { bold: true, fill: 'yellow' }, ME))
    h.push(deleteLines(doc, sheetId, 'rows', 1, 1, ME))
    expect(inputs(doc)[0]).toBe('0,0=1')
    expect(inputs(doc)[1]).toContain('#REF!')
    expect(readStyles(doc, sheetId).size).toBe(0)
    expect(h.undo()).toMatchObject({ applied: 1, op: true })
    expect(inputs(doc)).toEqual(['0,0=1', '1,0=200', "1,1='x", '2,0==A2*2'])
    expect(readA1Book(doc).sheets[0]!.cells[1]!.numFmt?.kind).toBe('currency')
    expect([...readStyles(doc, sheetId).values()]).toEqual([{ bold: true, fill: 'yellow' }])
  })

  test('undoing an inserted row is skipped when someone else wrote into it afterwards (their value stays)', () => {
    const { doc, sheetId } = sheetDoc(4, 3, { A1: 'top' })
    const other = new Y.Doc()
    sync(doc, other)
    const h = new SheetHistory(doc, ME)
    h.push(insertLines(doc, sheetId, 'rows', 1, 1, ME))
    sync(doc, other)
    setInput(other, sheetId, 1, 0, 'theirs')
    sync(doc, other)
    expect(h.undo()).toMatchObject({ applied: 0, skipped: 1, op: true })
    expect(inputs(doc)).toContain("1,0='theirs")
    // 列も同じ（書式だけでも、幅だけでも、中身として見る）。
    h.push(insertLines(doc, sheetId, 'cols', 0, 1, ME))
    sync(doc, other)
    setWidths(other, sheetId, [0], 200, {})
    sync(doc, other)
    expect(h.undo()).toMatchObject({ skipped: 1 })
    expect(readBookView(doc).byId.get(sheetId)!.cols.live).toHaveLength(4)
  })

  test('undo that would go past the limits is skipped (20 sheets; 200 columns)', () => {
    const { doc, sheetId } = sheetDoc(2, 199)
    const h = new SheetHistory(doc, ME)
    h.push(deleteLines(doc, sheetId, 'cols', 0, 1, ME))
    // ほかの人が2列を足して、200 列に。消した列を戻すと 201 列になるので、戻さない。
    insertLines(doc, sheetId, 'cols', 0, 2, {})
    expect(h.undo()).toMatchObject({ applied: 0, skipped: 1, op: true })
    expect(readBookView(doc).byId.get(sheetId)!.cols.live).toHaveLength(200)
    const s = sheetDoc(1, 1)
    for (let i = 0; i < 19; i++) addSheetOp(s.doc, {})
    const h2 = new SheetHistory(s.doc, ME)
    h2.push(deleteSheetOp(s.doc, s.sheetId, ME))
    addSheetOp(s.doc, {})
    expect(readBookView(s.doc).sheets).toHaveLength(20)
    expect(h2.undo()).toMatchObject({ applied: 0, skipped: 1 })
    expect(readBookView(s.doc).sheets).toHaveLength(20)
  })

  test('the last row or column cannot be deleted', () => {
    const { doc, sheetId } = sheetDoc(2, 1)
    expect(deleteLines(doc, sheetId, 'cols', 0, 1, ME)).toBeNull()
    expect(deleteLines(doc, sheetId, 'rows', 0, 2, ME)).toBeNull()
  })

  test('moving columns keeps the widths with the column; undo puts them back', () => {
    const { doc, sheetId } = sheetDoc(3, 4, { A1: 'a', B1: 'b', C1: '=A1&B1' })
    const h = new SheetHistory(doc, ME)
    h.push(setWidths(doc, sheetId, [0], 240, ME))
    h.push(moveLines(doc, sheetId, 'cols', 0, 1, 3, ME))
    expect(inputs(doc)).toEqual(["0,0='b", '0,1==C1&A1', "0,2='a"])
    const colA = readBookView(doc).byId.get(sheetId)!.cols.live[2]!
    expect(readColWidths(doc, sheetId).get(colA)).toBe(240)
    h.undo()
    expect(inputs(doc)).toEqual(["0,0='a", "0,1='b", '0,2==A1&B1'])
    h.undo()
    expect(readColWidths(doc, sheetId).size).toBe(0)
  })

  test('an undo is skipped when someone else changed the same thing afterwards', () => {
    const { doc, sheetId } = sheetDoc(4, 3)
    const other = new Y.Doc()
    sync(doc, other)
    const h = new SheetHistory(doc, ME)
    h.push(insertLines(doc, sheetId, 'rows', 0, 1, ME))
    sync(doc, other)
    // ほかの人が、入れた行をもう消した。
    deleteLines(other, sheetId, 'rows', 0, 1, {})
    sync(doc, other)
    expect(h.undo()).toMatchObject({ applied: 0, skipped: 1, op: true })
    // 列の幅も同じ。
    h.push(setWidths(doc, sheetId, [1], 300, ME))
    sync(doc, other)
    setWidths(other, sheetId, [1], 90, {})
    sync(doc, other)
    expect(h.undo()).toMatchObject({ skipped: 1 })
    expect([...readColWidths(doc, sheetId).values()]).toEqual([90])
  })

  test('delete and move of the same column at the same time: the delete wins', () => {
    const { doc, sheetId } = sheetDoc(2, 5, { B1: 'target' })
    const other = new Y.Doc()
    sync(doc, other)
    deleteLines(doc, sheetId, 'cols', 1, 1, ME)
    moveLines(other, sheetId, 'cols', 1, 1, 4, {})
    sync(doc, other)
    for (const d of [doc, other]) {
      expect(readBookView(d).byId.get(sheetId)!.cols.live).toHaveLength(4)
      expect(readA1Book(d).sheets[0]!.cells).toEqual([])
    }
  })

  test('a formula written below while someone inserts a row keeps pointing at the cells it meant', () => {
    const { doc, sheetId } = sheetDoc(6, 2, { A1: '1', A2: '2', A3: '3' })
    const other = new Y.Doc()
    sync(doc, other)
    insertLines(doc, sheetId, 'rows', 0, 1, ME)
    // 相手は、まだ入れた行を知らずに、A4 に「A1〜A3 の合計」を書く。
    expect(setInput(other, sheetId, 3, 0, '=SUM(A1:A3)')).toEqual({ ok: true })
    sync(doc, other)
    for (const d of [doc, other]) expect(inputs(d)).toContain('4,0==SUM(A2:A4)')
  })
})

describe('styles and number formats from the screen', () => {
  test('a style change keeps the other style fields of each cell; undo goes back per cell', () => {
    const { doc, sheetId } = sheetDoc(3, 3, { A1: '1', B1: '2' })
    const view = readBookView(doc)
    const h = new SheetHistory(doc, ME)
    h.push(styleCells(doc, sheetId, view, [{ row: 0, col: 0 }], { color: 'red' }, ME))
    h.push(
      styleCells(
        doc,
        sheetId,
        view,
        [
          { row: 0, col: 0 },
          { row: 0, col: 1 },
        ],
        { bold: true },
        ME,
      ),
    )
    expect([...readStyles(doc, sheetId).values()]).toEqual([{ bold: true, color: 'red' }, { bold: true }])
    h.undo()
    expect([...readStyles(doc, sheetId).values()]).toEqual([{ color: 'red' }])
    // 書式だけの取り消しは、値の構造を増やさない。
    const sv = Y.encodeStateVector(doc)
    h.redo()
    const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(doc, sv)).structs
    expect(structs.every((s) => !(s instanceof Y.Item) || JSON.stringify(s.content.getContent()).includes('"b'))).toBe(
      true,
    )
  })

  test('a number format changes the format only; a value typed at the same time by someone else stays', () => {
    const { doc, sheetId } = sheetDoc(2, 2, { A1: '1000' })
    const other = new Y.Doc()
    sync(doc, other)
    formatCells(doc, sheetId, readBookView(doc), [{ row: 0, col: 0 }], { kind: 'currency' }, ME)
    setInput(other, sheetId, 0, 0, '2500')
    sync(doc, other)
    for (const d of [doc, other]) {
      const c = readA1Book(d).sheets[0]!.cells[0]!
      expect(c).toMatchObject({ input: '2500', numFmt: { kind: 'currency' } })
    }
  })
})

describe('sheet tabs from the screen', () => {
  test('add, rename, move and delete, with undo; the last sheet stays', () => {
    const { doc, sheetId } = sheetDoc(2, 2)
    const h = new SheetHistory(doc, ME)
    expect(nextSheetName(doc)).toBe('Sheet2')
    const { id, entry } = addSheetOp(doc, ME)
    h.push(entry)
    h.push(renameSheetOp(doc, id, 'Costs', ME))
    h.push(moveSheetOp(doc, id, 0, ME))
    const names = () => readBookView(doc).sheets.map((s) => s.name)
    expect(names()).toEqual(['Costs', 'Sheet1'])
    h.push(deleteSheetOp(doc, sheetId, ME))
    expect(names()).toEqual(['Costs'])
    expect(deleteSheetOp(doc, id, ME)).toBeNull()
    h.undo()
    expect(names()).toEqual(['Costs', 'Sheet1'])
    h.undo()
    expect(names()).toEqual(['Sheet1', 'Costs'])
    h.undo()
    expect(names()).toEqual(['Sheet1', 'Sheet2'])
    h.undo()
    expect(names()).toEqual(['Sheet1'])
    expect(sheetsGone(doc).get(id)).toBe(true)
  })
})

describe('public sheet looks are read as untrusted data', () => {
  test('only the fixed style codes and widths in range are kept', () => {
    const book = readPublicBook({
      timezone: 'UTC',
      sheets: [
        {
          name: 'S',
          rows: 2,
          cols: 2,
          cells: [],
          styles: [
            { row: 0, col: 0, style: 'b;fg=red' },
            { row: 0, col: 1, style: 'fg=#ff0000' },
            { row: 1, col: 1, style: 'bg=blue;x' },
            { row: 9, col: 0, style: 'b' },
            { row: 1, col: 0, style: 'i;h=right' },
          ],
          widths: [
            { col: 0, width: 300 },
            { col: 1, width: 99999 },
            { col: 5, width: 100 },
          ],
        },
      ],
    })
    const looks = book.sheets[0]!.looks
    expect([...looks.styles.values()]).toEqual([
      { bold: true, color: 'red' },
      { italic: true, align: 'right' },
    ])
    expect(looks.widths).toEqual([300, 112])
  })
})
