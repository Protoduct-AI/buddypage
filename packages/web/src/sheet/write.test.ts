import { describe, expect, test } from 'bun:test'
import { readA1Book, readBookView, setInput } from '@app/sheet'
import * as Y from 'yjs'
import { parseTsv, pasteCells, rememberCopy, shiftFormula, toTsv } from './clipboard'
import { editTextOf, SheetMirror } from './mirror'
import { sheetDoc } from './testing'
import { clearCells, SheetHistory, writeTexts } from './write'

const ME = { me: true }

function inputAt(doc: Y.Doc, row: number, col: number): string {
  const m = new SheetMirror(doc)
  const t = m.editText(0, row, col)
  m.destroy()
  return t
}

describe('writing typed text', () => {
  test('values, yen, dates and formulas are read the same way as the room and the tools (S4, S14)', () => {
    const { doc, sheetId } = sheetDoc(5, 3)
    const r = writeTexts(
      doc,
      sheetId,
      readBookView(doc),
      [
        { row: 0, col: 0, text: '¥1,000' },
        { row: 1, col: 0, text: '2026/11/26' },
        { row: 2, col: 0, text: '=A1*2' },
        { row: 3, col: 0, text: "'=not a formula" },
        { row: 4, col: 0, text: '+A1' },
      ],
      ME,
    )
    expect(r.ok).toBe(true)
    const book = readA1Book(doc)
    const inputs = book.sheets[0].cells.map((c) => c.input)
    expect(inputs).toEqual(['1000', '46352', '=A1*2', "'=not a formula", "'+A1"])
    expect(book.sheets[0].cells[0].numFmt?.kind).toBe('currency')
    // 打ち直せる形に戻る。
    expect(inputAt(doc, 0, 0)).toBe('¥1000')
    expect(inputAt(doc, 1, 0)).toBe('2026/11/26')
    expect(inputAt(doc, 3, 0)).toBe("'=not a formula")
    expect(inputAt(doc, 4, 0)).toBe('+A1')
  })

  test('a bad or forbidden formula writes nothing and says which cell (S6, S9)', () => {
    const { doc, sheetId } = sheetDoc(5, 3)
    const before = Y.encodeStateVector(doc)
    for (const text of ['=SUM(1,', '=RAND()', '=INDIRECT("A1")', '=Sheet2:Sheet3!A1']) {
      const r = writeTexts(doc, sheetId, readBookView(doc), [{ row: 1, col: 1, text }], ME)
      expect(r.ok).toBe(false)
      if (!r.ok && r.error.code === 'formula') expect([r.error.row, r.error.col]).toEqual([1, 1])
    }
    expect(Y.encodeStateVector(doc)).toEqual(before)
  })

  test('writing past the edge grows the sheet in the same transaction (S20); past the limit writes nothing', () => {
    const { doc, sheetId } = sheetDoc(5, 3)
    let updates = 0
    doc.on('update', () => updates++)
    const r = writeTexts(doc, sheetId, readBookView(doc), [{ row: 9, col: 4, text: '=A30' }], ME)
    expect(r.ok).toBe(true)
    expect(updates).toBe(1)
    const v = readBookView(doc).sheets[0]
    expect([v.rows.live.length, v.cols.live.length]).toEqual([30, 5])
    const far = writeTexts(doc, sheetId, readBookView(doc), [{ row: 10_000, col: 0, text: '1' }], ME)
    expect(far.ok).toBe(false)
  })

  test('pasted outside text starting with = stays text', () => {
    const { doc, sheetId } = sheetDoc(5, 3)
    writeTexts(doc, sheetId, readBookView(doc), [{ row: 0, col: 0, text: '=1+1', literal: true }], ME)
    expect(readA1Book(doc).sheets[0].cells[0].input).toBe("'=1+1")
  })
})

describe('undo only my own cells', () => {
  test('undo restores my cells but not a cell someone changed afterwards; redo puts mine back', () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: 'old', B1: 'keep' })
    const history = new SheetHistory(doc, ME)
    const r = writeTexts(
      doc,
      sheetId,
      readBookView(doc),
      [
        { row: 0, col: 0, text: 'mine' },
        { row: 0, col: 1, text: 'mine too' },
      ],
      ME,
    )
    if (!r.ok) throw new Error('write')
    history.push(r.entry)
    // ほかの人（別の文書から同期）が、後から B1 を書く。
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    setInput(other, sheetId, 0, 1, 'theirs')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    const u = history.undo()
    expect(u).toMatchObject({ applied: 1, skipped: 1 })
    expect(inputAt(doc, 0, 0)).toBe('old')
    expect(inputAt(doc, 0, 1)).toBe('theirs')
    const re = history.redo()
    expect(re).toMatchObject({ applied: 1 })
    expect(inputAt(doc, 0, 0)).toBe('mine')
  })

  test('clearing and undoing brings the value and its number format back', () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: '¥2,500' })
    const history = new SheetHistory(doc, ME)
    history.push(clearCells(doc, sheetId, readBookView(doc), [{ row: 0, col: 0 }], ME))
    expect(inputAt(doc, 0, 0)).toBe('')
    history.undo()
    expect(inputAt(doc, 0, 0)).toBe('¥2500')
    expect(history.canRedo).toBe(true)
  })

  test('writing the same value again is not an undo step', () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: '5' })
    const r = writeTexts(doc, sheetId, readBookView(doc), [{ row: 0, col: 0, text: '5' }], ME)
    expect(r.ok && r.entry).toBeNull()
  })
})

describe('clipboard', () => {
  test('TSV round trip with tabs, new lines and quotes', () => {
    const rows = [
      ['a', 'b\tc'],
      ['line\nbreak', 'say "hi"'],
      ['', 'x'],
    ]
    expect(parseTsv(toTsv(rows))).toEqual(rows)
    expect(parseTsv('1\t2\r\n3\t4\r\n')).toEqual([
      ['1', '2'],
      ['3', '4'],
    ])
  })

  test('relative references shift, absolute ones stay, and moving past A1 gives #REF!', () => {
    expect(shiftFormula('=A1+$B$2+C$3+$D4', 1, 1)).toBe('=B2+$B$2+D$3+$D5')
    expect(shiftFormula('=SUM(A1:B2)', 2, 0)).toBe('=SUM(A3:B4)')
    expect(shiftFormula("='My Sheet'!A1*2", 0, 2)).toBe("='My Sheet'!C1*2")
    expect(shiftFormula('=A:A', 0, 1)).toBe('=B:B')
    expect(shiftFormula('=A1', -1, 0)).toBe('=#REF!')
    expect(shiftFormula('="A1"&B1', 0, 1)).toBe('="A1"&C1')
  })

  test('pasting text copied in this screen carries formulas; other text is read as typed input', () => {
    rememberCopy({ tsv: '3\t30', row: 0, col: 2, texts: [['=A1+B1', '=C1*10']] })
    expect(pasteCells('3\t30', 1, 2)).toEqual([
      { row: 1, col: 2, text: '=A2+B2' },
      { row: 1, col: 3, text: '=C2*10' },
    ])
    expect(pasteCells('x\t=1+1\n', 4, 0)).toEqual([
      { row: 4, col: 0, text: 'x', literal: false },
      { row: 4, col: 1, text: '=1+1', literal: true },
    ])
    rememberCopy(null)
  })
})

describe('mirror', () => {
  test('a cell write becomes a patch of only that cell; a row insert becomes a full rebuild', async () => {
    const { doc, sheetId } = sheetDoc(5, 3, { A1: '1', B1: '=A1+1' })
    const m = new SheetMirror(doc)
    const changes: unknown[] = []
    m.subscribe((c) => changes.push(c))
    setInput(doc, sheetId, 0, 0, '7')
    await Promise.resolve()
    await Promise.resolve()
    expect(changes).toEqual([
      { full: false, patch: [{ sheet: 0, row: 0, col: 0, cell: expect.objectContaining({ input: '7' }) }] },
    ])
    const { insertAxis } = await import('@app/sheet')
    insertAxis(doc, sheetId, 'rows', 0, 1)
    await Promise.resolve()
    await Promise.resolve()
    expect(changes.at(-1)).toEqual({ full: true })
    expect(m.cellAt(0, 1, 1)?.input).toBe('=A2+1')
    m.destroy()
  })

  test('the formula text in the bar uses the sheet size form the person wrote (A:A), not the engine form', () => {
    const { doc } = sheetDoc(5, 3, { C1: '=SUM(A:A)' })
    const m = new SheetMirror(doc)
    expect(m.editText(0, 0, 2)).toBe('=SUM(A:A)')
    expect(m.cellAt(0, 0, 2)?.input).toBe('=SUM(A$1:A$5)')
    const e = m.entryAt(0, 0, 2)!
    expect(editTextOf(m.view, e)).toBe('=SUM(A:A)')
    m.destroy()
  })
})
