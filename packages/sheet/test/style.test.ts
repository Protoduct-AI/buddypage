// TS-5: 書式（style.ts）と列の幅、シートの並べ替え。同時の操作で、値・数の形・書式が互いを消さないこと。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { cellKey } from '../src/ids'
import {
  applyStylePatch,
  type CellStyle,
  isColWidth,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  parseStyleCode,
  SHEET_COLORS,
  styleCode,
} from '../src/style'
import {
  addSheet,
  cellsKv,
  deleteAxis,
  deleteSheet,
  formatsKv,
  moveAxis,
  moveSheet,
  patchStyles,
  readBookView,
  readColWidths,
  readStyles,
  restoreSheet,
  setColumnWidths,
  setFormats,
  setInput,
  setStyles,
  sheetsMap,
  stylesKv,
} from '../src/yjs'
import { seededRandom } from './helpers'

function sync(...docs: Y.Doc[]) {
  for (const x of docs)
    for (const y of docs) if (x !== y) Y.applyUpdate(y, Y.encodeStateAsUpdate(x, Y.encodeStateVector(y)))
}

function pair() {
  const a = new Y.Doc()
  const b = new Y.Doc()
  const sid = addSheet(a, 'Sheet1', 10, 5, seededRandom(1))
  sync(a, b)
  return { a, b, sid }
}

const keyAt = (doc: Y.Doc, sid: string, r: number, c: number) => {
  const sv = readBookView(doc).byId.get(sid)!
  return cellKey(sv.rows.live[r]!, sv.cols.live[c]!)
}

describe('書式の文字', () => {
  test('書く・読むが往復する。空は null', () => {
    const all: CellStyle = { bold: true, italic: true, color: 'red', fill: 'yellow', align: 'center' }
    expect(styleCode(all)).toBe('b;i;fg=red;bg=yellow;h=center')
    expect(parseStyleCode(styleCode(all))).toEqual(all)
    for (const c of SHEET_COLORS) expect(parseStyleCode(`fg=${c}`)).toEqual({ color: c })
    expect(styleCode({})).toBe('')
    expect(parseStyleCode('')).toBeNull()
  })

  test('決まった形でないものは読まない（順が違う、重なり、知らない色・項目、CSS の値）', () => {
    for (const bad of [
      'i;b',
      'b;b',
      'fg=pink',
      'fg=#ff0000',
      'bg=red;fg=red',
      'h=justify',
      'x',
      'b;',
      ';b',
      'fg=red;fg=blue',
      'fg=red);background:url(x)',
      'b'.repeat(80),
      42,
      null,
      { b: true },
    ])
      expect(parseStyleCode(bad)).toBeNull()
  })

  test('変更を当てる: 触らない項目は残り、null と false は外す', () => {
    const base: CellStyle = { bold: true, color: 'blue' }
    expect(applyStylePatch(base, { fill: 'green' })).toEqual({ bold: true, color: 'blue', fill: 'green' })
    expect(applyStylePatch(base, { bold: false, color: null })).toEqual({})
    expect(applyStylePatch(null, { align: 'right' })).toEqual({ align: 'right' })
  })

  test('列の幅の範囲', () => {
    expect(isColWidth(MIN_COL_WIDTH)).toBe(true)
    expect(isColWidth(MAX_COL_WIDTH)).toBe(true)
    for (const bad of [MIN_COL_WIDTH - 1, MAX_COL_WIDTH + 1, 100.5, '100', Number.NaN])
      expect(isColWidth(bad)).toBe(false)
  })
})

describe('書式の持ち方（styles の配列）', () => {
  test('新しいシートは styles と colWidths を持つ', () => {
    const { a, sid } = pair()
    const s = sheetsMap(a).get(sid)!
    expect(s.get('styles')).toBeInstanceOf(Y.Array)
    expect(s.get('colWidths')).toBeInstanceOf(Y.Map)
  })

  test('TS-5 より前のシート（styles が無い）にも書ける', () => {
    const { a, sid } = pair()
    const s = sheetsMap(a).get(sid)!
    s.delete('styles')
    s.delete('colWidths')
    expect(stylesKv(a, sid)).toBeNull()
    patchStyles(a, sid, [{ row: 0, col: 0 }], { bold: true })
    setColumnWidths(a, sid, [{ col: 1, width: 200 }])
    expect([...readStyles(a, sid).values()]).toEqual([{ bold: true }])
    expect([...readColWidths(a, sid).values()]).toEqual([200])
  })

  test('同時に、1人が書式・1人が値・1人が数の形を変えても、3つとも残る', () => {
    const { a, b, sid } = pair()
    const c = new Y.Doc()
    sync(a, c)
    setInput(a, sid, 0, 0, '100')
    sync(a, b, c)
    patchStyles(a, sid, [{ row: 0, col: 0 }], { bold: true, fill: 'yellow' })
    setInput(b, sid, 0, 0, '250')
    setFormats(c, sid, [{ row: 0, col: 0, numFmt: { kind: 'currency' } }])
    sync(a, b, c)
    for (const d of [a, b, c]) {
      const k = keyAt(d, sid, 0, 0)
      expect(cellsKv(d, sid).get(k)).toEqual({ v: 250 })
      expect(formatsKv(d, sid)?.get(k)).toBe('"¥"#,##0')
      expect(readStyles(d, sid).get(k)).toEqual({ bold: true, fill: 'yellow' })
    }
  })

  test('同じセルの書式を2人が同時に変えると、どちらか一方が全員で同じに残る（仮の決め）', () => {
    const { a, b, sid } = pair()
    patchStyles(a, sid, [{ row: 1, col: 1 }], { bold: true })
    patchStyles(b, sid, [{ row: 1, col: 1 }], { color: 'red' })
    sync(a, b)
    const k = keyAt(a, sid, 1, 1)
    expect(readStyles(a, sid).get(k)).toEqual(readStyles(b, sid).get(k)!)
    expect(['b', 'fg=red']).toContain(styleCode(readStyles(a, sid).get(k)!))
  })

  test('書式を外すと項目が消える。変わらない書き込みは構造を増やさない', () => {
    const { a, sid } = pair()
    patchStyles(a, sid, [{ row: 0, col: 0 }], { bold: true })
    const n = stylesKv(a, sid)!.liveCount()
    patchStyles(a, sid, [{ row: 0, col: 0 }], { bold: true })
    expect(stylesKv(a, sid)!.liveCount()).toBe(n)
    const sv = Y.encodeStateVector(a)
    patchStyles(a, sid, [{ row: 0, col: 0 }], { bold: true })
    expect(Y.decodeUpdate(Y.encodeStateAsUpdate(a, sv)).structs.length).toBe(0)
    setStyles(a, sid, [{ row: 0, col: 0, style: null }])
    expect(readStyles(a, sid).size).toBe(0)
  })

  test('行・列を消すと、その書式と列の幅も消える', () => {
    const { a, sid } = pair()
    patchStyles(
      a,
      sid,
      [
        { row: 2, col: 2 },
        { row: 3, col: 1 },
      ],
      { italic: true },
    )
    setColumnWidths(a, sid, [
      { col: 2, width: 300 },
      { col: 3, width: 60 },
    ])
    deleteAxis(a, sid, 'cols', 2, 1)
    expect(readStyles(a, sid).size).toBe(1)
    expect([...readColWidths(a, sid).values()]).toEqual([60])
    deleteAxis(a, sid, 'rows', 3, 1)
    expect(readStyles(a, sid).size).toBe(0)
  })

  test('列の幅は列の ID についていく（前に列を入れても、動かしても）', () => {
    const { a, b, sid } = pair()
    setColumnWidths(a, sid, [{ col: 1, width: 240 }])
    const colId = readBookView(a).byId.get(sid)!.cols.live[1]!
    moveAxis(b, sid, 'cols', 1, 1, 4)
    sync(a, b)
    expect(readColWidths(a, sid).get(colId)).toBe(240)
    expect(readBookView(a).byId.get(sid)!.cols.live[3]).toBe(colId)
    setColumnWidths(a, sid, [{ col: 3, width: null }])
    expect(readColWidths(a, sid).size).toBe(0)
    expect(() => setColumnWidths(a, sid, [{ col: 0, width: 5 }])).toThrow()
  })
})

describe('シートの並べ替え（moveSheet）', () => {
  const names = (d: Y.Doc) => readBookView(d).sheets.map((s) => s.name)

  test('前へ・後ろへ・端へ', () => {
    const a = new Y.Doc()
    const r = seededRandom(7)
    const s1 = addSheet(a, 'A', 2, 2, r)
    addSheet(a, 'B', 2, 2, r)
    const s3 = addSheet(a, 'C', 2, 2, r)
    moveSheet(a, s3, 0, undefined, r)
    expect(names(a)).toEqual(['C', 'A', 'B'])
    moveSheet(a, s1, 2, undefined, r)
    expect(names(a)).toEqual(['C', 'B', 'A'])
    moveSheet(a, s1, 1, undefined, r)
    expect(names(a)).toEqual(['C', 'A', 'B'])
  })

  test('2人が同時に動かしても、全員が同じ並び（シートは消えず、増えない）', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = seededRandom(seed)
      const a = new Y.Doc()
      const ids = ['A', 'B', 'C', 'D'].map((n) => addSheet(a, n, 1, 1, r))
      const b = new Y.Doc()
      sync(a, b)
      moveSheet(a, ids[Math.floor(r() * 4)]!, Math.floor(r() * 4), undefined, r)
      moveSheet(b, ids[Math.floor(r() * 4)]!, Math.floor(r() * 4), undefined, r)
      sync(a, b)
      expect(names(a)).toEqual(names(b))
      expect([...names(a)].sort()).toEqual(['A', 'B', 'C', 'D'])
    }
  })

  test('消したシートは戻せる（取り消し）', () => {
    const a = new Y.Doc()
    addSheet(a, 'A', 1, 1)
    const s2 = addSheet(a, 'B', 1, 1)
    deleteSheet(a, s2)
    expect(names(a)).toEqual(['A'])
    restoreSheet(a, s2)
    expect(names(a)).toEqual(['A', 'B'])
  })
})
