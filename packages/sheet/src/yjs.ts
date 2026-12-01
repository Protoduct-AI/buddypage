// セルの持ち方（SPEC v07 S1）。正は Yjs。
//
//   doc.getMap('book')         timezone: string（S4。ブックに1つ）
//   doc.getMap('sheets')       シートの ID → Y.Map {
//                                name: string, order: string（順の印）,
//                                rows: Y.Map<行の ID, 順の印>, cols: Y.Map<列の ID, 順の印>,
//                                rowsGone: Y.Map<行の ID, true>, colsGone: Y.Map<列の ID, true>,
//                                cells: Y.Array（`@app/ykv`。キー `行ID:列ID` → セルの値 `CellRecord`）,
//                                formats: Y.Array（`@app/ykv`。同じキー → 数の形の文字 `numFmtCode`）,
//                                styles: Y.Array（`@app/ykv`。同じキー → 書式の文字 `styleCode`。TS-5）,
//                                colWidths: Y.Map<列の ID, 幅の px>（TS-5）
//                              }
//   doc.getMap('sheetsGone')   シートの ID → true
//
// - **消した印は別のマップ**（順の印と同じ値に「消した」を入れると、動かすほうが勝って生き返る。試作の 2章）。
// - **セルは配列の形**（6.2 の1で確定。`@app/ykv`）。書く: そのキーの、自分が知っている生きた項目を消して、終わりに足す
//   （`setMany`。1つの更新で同じキーを2つ足さない）。読む: 同じキーが2つ生きていたら、並びで後ろの生きた方が勝つ。
//   **画面は片づけをしない**（重なりを消すのは、次にそのキーを書く人と、部屋の `cleanupUpdate` だけ）。上限は生きた項目の数
//   （`liveCount`）。部屋が断るのは、1つの更新が自分で同じキーの生きた項目を2つ以上足すとき（TS-2）。
// - **数の形は、値と別の配列**（`formats`。部屋は `parseNumFmtCode` で確かめる）。値の書き込みは値だけ、形の書き込みは形だけを
//   書く（同時に、ある人が形だけを変え、別の人が値を変えても、どちらも残る。レビュー 2往復めの追記の中2: 1つの書き込みにして
//   いた時は、形を変えると、ほかの人の新しい値を古い値に戻した）。打った文字から形が決まるとき（`¥1,000`）は、2つを同じ取引で
//   書く。形だけ入っていて値の無いセルは、空のセルとして読む。太字・色などの書式は3つめの配列 `styles`、列の幅は `colWidths`
//   （TS-5。style.ts）。TS-5 より前に作ったシートには無いので、初めて書く時に作る（数の形と同じ）。
// - **読む側は落ちない**: 悪い画面が入れた形（`cells` が配列でないシート、値の形が違うセル、検査を通らない式、知らない数の形）
//   は読み飛ばす（部屋の検査 TS-2 で断るのとは別に）。
// - 行・列を消したとき、そのセルも消す（部屋を小さく保つ）。同時に、消した行に書かれたセルは見えない残りになる（掃除は TS-2）。
// - Yjs は 13.6.33 に固定（`@app/ykv` が内側の口に頼るため）。

import { YKV } from '@app/ykv'
import * as Y from 'yjs'
import { type A1Book, DEFAULT_TIMEZONE, renderBook, type StoredCellEntry } from './a1book'
import { type BookView, makeAxis, makeBookView } from './book'
import {
  type Cell,
  checkStoredFormula,
  type FormulaCell,
  growthForCell,
  type StoreError,
  storeFormula,
} from './formula'
import { cellKey, cryptoRandom, newId, parseCellKey, type Random } from './ids'
import { type CellValue, interpretInput, isCellValue } from './input'
import { DEFAULT_SHEET_COLS, DEFAULT_SHEET_ROWS, MAX_CELL_CHARS } from './limits'
import { type NumFmt, numFmtCode, parseNumFmtCode } from './numfmt'
import { initialKeys, keyBetween, keysBetween } from './order'
import { applyStylePatch, type CellStyle, isColWidth, parseStyleCode, type StylePatch, styleCode } from './style'

/** 配列に入れるセルの値。式 `{f, refs}` か値 `{v}`。 */
export type CellRecord = FormulaCell | { v: CellValue }

export type AxisName = 'rows' | 'cols'

export const bookMap = (doc: Y.Doc) => doc.getMap<unknown>('book')
export const sheetsMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('sheets')
export const sheetsGone = (doc: Y.Doc) => doc.getMap<true>('sheetsGone')

function sheetY(doc: Y.Doc, sheetId: string): Y.Map<unknown> {
  const s = sheetsMap(doc).get(sheetId)
  if (!s) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  return s
}

/** シートのセルの `YKV`。 */
export function cellsKv(doc: Y.Doc, sheetId: string): YKV<CellRecord> {
  const arr = sheetY(doc, sheetId).get('cells')
  if (!(arr instanceof Y.Array)) throw new Error(`@app/sheet: sheet ${sheetId} has no cells array`)
  return YKV.of<CellRecord>(arr)
}

/** シートの数の形の `YKV`（無い・配列でなければ null）。 */
export function formatsKv(doc: Y.Doc, sheetId: string): YKV<string> | null {
  const arr = sheetsMap(doc).get(sheetId)?.get('formats')
  return arr instanceof Y.Array ? YKV.of<string>(arr) : null
}

/** シートの書式の `YKV`（無い・配列でなければ null。TS-5 より前のシート）。 */
export function stylesKv(doc: Y.Doc, sheetId: string): YKV<string> | null {
  const arr = sheetsMap(doc).get(sheetId)?.get('styles')
  return arr instanceof Y.Array ? YKV.of<string>(arr) : null
}

/** シートの書式（キー `行ID:列ID` → 書式。読めない値は飛ばす）。 */
export function readStyles(doc: Y.Doc, sheetId: string): Map<string, CellStyle> {
  const out = new Map<string, CellStyle>()
  for (const [k, v] of stylesKv(doc, sheetId)?.entries() ?? []) {
    const s = parseCellKey(k) ? parseStyleCode(v) : null
    if (s) out.set(k, s)
  }
  return out
}

/** シートの列の幅（列の ID → px。決まりに合わない値は飛ばす）。 */
export function readColWidths(doc: Y.Doc, sheetId: string): Map<string, number> {
  const m = sheetsMap(doc).get(sheetId)?.get('colWidths')
  const out = new Map<string, number>()
  if (m instanceof Y.Map) for (const [k, v] of m.entries()) if (isColWidth(v)) out.set(k, v)
  return out
}

/** 読めるセルの値か（形が正しい値、か、部屋の検査を通る式）。 */
export function isCellRecord(rec: unknown): rec is CellRecord {
  if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return false
  const keys = Object.keys(rec)
  if (keys.length === 1 && keys[0] === 'v') return isCellValue((rec as { v: unknown }).v, MAX_CELL_CHARS)
  return checkStoredFormula(rec).ok
}

export function readTimezone(doc: Y.Doc): string {
  const tz = bookMap(doc).get('timezone')
  return typeof tz === 'string' ? tz : DEFAULT_TIMEZONE
}

/** 正の見え方。消したシートは入れない。形の壊れたシート（部屋が断るはずのもの）は飛ばす。 */
export function readBookView(doc: Y.Doc): BookView {
  const gone = sheetsGone(doc)
  const sheets = []
  for (const [id, s] of sheetsMap(doc).entries()) {
    if (gone.has(id) || !(s instanceof Y.Map)) continue
    const rows = s.get('rows')
    const cols = s.get('cols')
    const rowsGone = s.get('rowsGone')
    const colsGone = s.get('colsGone')
    if (!(rows instanceof Y.Map && cols instanceof Y.Map && rowsGone instanceof Y.Map && colsGone instanceof Y.Map))
      continue
    if (!(s.get('cells') instanceof Y.Array)) continue
    const name = s.get('name')
    const order = s.get('order')
    sheets.push({
      id,
      name: typeof name === 'string' ? name : '',
      order: typeof order === 'string' ? order : '',
      rows: makeAxis(rows.entries() as IterableIterator<[string, string]>, (r) => rowsGone.has(r)),
      cols: makeAxis(cols.entries() as IterableIterator<[string, string]>, (c) => colsGone.has(c)),
    })
  }
  return makeBookView(sheets)
}

/** 全部の生きたシートの、勝つセル（消した行・列の残りも含む。`renderBook` が飛ばす）。 */
export function readCells(doc: Y.Doc, view: BookView = readBookView(doc)): StoredCellEntry[] {
  const out: StoredCellEntry[] = []
  for (const sv of view.sheets) {
    const fmts = formatsKv(doc, sv.id)
    for (const [key, rec] of cellsKv(doc, sv.id).entries()) {
      const k = parseCellKey(key)
      if (!k || !isCellRecord(rec)) continue
      const numFmt = parseNumFmtCode(fmts?.get(key)) ?? undefined
      out.push({ sheetId: sv.id, rowId: k.rowId, colId: k.colId, cell: rec as Cell, numFmt })
    }
  }
  return out
}

/** 正から A1 のブック（組み立ての入口）。 */
export function readA1Book(doc: Y.Doc): A1Book {
  const view = readBookView(doc)
  return renderBook(view, readCells(doc, view), readTimezone(doc))
}

// ---------------------------------------------------------------- 書く

/** シートを足す（最後に）。行と列は既定の大きさ（S20）。 */
export function addSheet(
  doc: Y.Doc,
  name: string,
  rows = DEFAULT_SHEET_ROWS,
  cols = DEFAULT_SHEET_COLS,
  random: Random = cryptoRandom,
): string {
  const id = newId('s', random)
  doc.transact(() => {
    const view = readBookView(doc)
    const last = view.sheets.at(-1)
    const lastOrder = last ? (sheetY(doc, last.id).get('order') as string) : null
    const s = new Y.Map<unknown>()
    sheetsMap(doc).set(id, s)
    s.set('name', name)
    s.set('order', keyBetween(lastOrder, null, random))
    const rm = new Y.Map<string>()
    const cm = new Y.Map<string>()
    s.set('rows', rm)
    s.set('cols', cm)
    s.set('rowsGone', new Y.Map())
    s.set('colsGone', new Y.Map())
    s.set('cells', new Y.Array())
    s.set('formats', new Y.Array())
    s.set('styles', new Y.Array())
    s.set('colWidths', new Y.Map())
    for (const k of initialKeys(rows)) rm.set(newId('r', random), k)
    for (const k of initialKeys(cols)) cm.set(newId('c', random), k)
  })
  return id
}

export function renameSheet(doc: Y.Doc, sheetId: string, name: string): void {
  sheetY(doc, sheetId).set('name', name)
}

export function deleteSheet(doc: Y.Doc, sheetId: string, origin?: unknown): void {
  doc.transact(() => sheetsGone(doc).set(sheetId, true), origin)
}

/** 消したシートを戻す（消した印を消す。取り消しに使う）。 */
export function restoreSheet(doc: Y.Doc, sheetId: string, origin?: unknown): void {
  doc.transact(() => sheetsGone(doc).delete(sheetId), origin)
}

/**
 * シートを並びの `to` 番め（0 始まり。動かした後の並びでの位置）へ動かす（順の印を書き換える）。同時に2人が別の所へ動かすと、
 * 後の方の印が勝つ（どちらかの位置になる。壊れない）。
 */
export function moveSheet(
  doc: Y.Doc,
  sheetId: string,
  to: number,
  origin?: unknown,
  random: Random = cryptoRandom,
): void {
  const view = readBookView(doc)
  const rest = view.sheets.filter((s) => s.id !== sheetId)
  if (rest.length === view.sheets.length) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const at = Math.max(0, Math.min(rest.length, to))
  const orderOf = (id: string | undefined) => (id ? ((sheetY(doc, id).get('order') as string) ?? null) : null)
  const key = keyBetween(orderOf(rest[at - 1]?.id), orderOf(rest[at]?.id), random)
  doc.transact(() => sheetY(doc, sheetId).set('order', key), origin)
}

export function setTimezone(doc: Y.Doc, tz: string): void {
  bookMap(doc).set('timezone', tz)
}

const gone = (axis: AxisName) => (axis === 'rows' ? 'rowsGone' : 'colsGone')

/** at（0 始まり。今の並び）の前に count 個を入れる。入れた ID を返す。 */
export function insertAxis(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  at: number,
  count: number,
  random: Random = cryptoRandom,
  origin?: unknown,
): string[] {
  const ax = readBookView(doc).byId.get(sheetId)?.[axis]
  if (!ax) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const m = sheetY(doc, sheetId).get(axis) as Y.Map<string>
  const before = at > 0 ? (m.get(ax.live[at - 1]) ?? null) : null
  const after = at < ax.live.length ? (m.get(ax.live[at]) ?? null) : null
  const ids: string[] = []
  doc.transact(() => {
    for (const k of keysBetween(before, after, count, random)) {
      const id = newId(axis === 'rows' ? 'r' : 'c', random)
      m.set(id, k)
      ids.push(id)
    }
  }, origin)
  return ids
}

/** at から count 個を消す（消した印を付け、そのセルも消す）。 */
export function deleteAxis(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  at: number,
  count: number,
  origin?: unknown,
): string[] {
  const ax = readBookView(doc).byId.get(sheetId)?.[axis]
  if (!ax) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const ids = ax.live.slice(at, at + count)
  const set = new Set(ids)
  const kv = cellsKv(doc, sheetId)
  const fk = formatsKv(doc, sheetId)
  const sk = stylesKv(doc, sheetId)
  const inGone = (key: string) => {
    const k = parseCellKey(key)
    return k !== null && set.has(axis === 'rows' ? k.rowId : k.colId)
  }
  doc.transact(() => {
    const g = sheetY(doc, sheetId).get(gone(axis)) as Y.Map<true>
    for (const id of ids) g.set(id, true)
    kv.deleteMany([...kv.keys()].filter(inGone))
    if (fk) fk.deleteMany([...fk.keys()].filter(inGone))
    if (sk) sk.deleteMany([...sk.keys()].filter(inGone))
    if (axis === 'cols') {
      const w = sheetY(doc, sheetId).get('colWidths')
      if (w instanceof Y.Map) for (const id of ids) if (w.has(id)) w.delete(id)
    }
  }, origin)
  return ids
}

/** from から count 個を、to（動かす前の並びでの位置。その前に置く）へ動かす。自分の中へは動かさない（何もしない）。 */
export function moveAxis(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  from: number,
  count: number,
  to: number,
  random: Random = cryptoRandom,
  origin?: unknown,
): void {
  if (to > from && to < from + count) return
  const ax = readBookView(doc).byId.get(sheetId)?.[axis]
  if (!ax) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const m = sheetY(doc, sheetId).get(axis) as Y.Map<string>
  const moving = ax.live.slice(from, from + count)
  const rest = ax.live.filter((id) => !moving.includes(id))
  const target = to > from ? to - count : to
  const before = target > 0 ? (m.get(rest[target - 1]) ?? null) : null
  const after = target < rest.length ? (m.get(rest[target]) ?? null) : null
  doc.transact(() => {
    keysBetween(before, after, moving.length, random).forEach((k, i) => {
      m.set(moving[i], k)
    })
  }, origin)
}

export interface CellWrite {
  /** 0 始まり（今の並び）。 */
  row: number
  col: number
  /** null は値を空にする。undefined は値に触らない（形だけを書く）。 */
  cell?: Cell | null
  /** 数の形。null は形を外す（標準）。undefined は形に触らない。 */
  numFmt?: NumFmt | null
}

/**
 * セルの値と数の形をまとめて書く（1つの取引、1つの更新）。値と形は別の配列なので、書いたものだけが変わる。
 * 行・列はシートの中にあること（S20 の広げ方は呼ぶ側）。
 */
export function setCells(doc: Y.Doc, sheetId: string, writes: readonly CellWrite[], origin?: unknown): void {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const kv = cellsKv(doc, sheetId)
  const put = new Map<string, CellRecord>()
  const clear = new Set<string>()
  const fput = new Map<string, string>()
  const fclear = new Set<string>()
  for (const w of writes) {
    const rowId = sv.rows.live[w.row]
    const colId = sv.cols.live[w.col]
    if (!rowId || !colId) throw new Error(`@app/sheet: cell ${w.row},${w.col} is outside the sheet`)
    const key = cellKey(rowId, colId)
    if (w.cell === null) {
      put.delete(key)
      clear.add(key)
    } else if (w.cell !== undefined) {
      clear.delete(key)
      put.set(key, { ...w.cell } as CellRecord)
    }
    if (w.numFmt === null) {
      fput.delete(key)
      fclear.add(key)
    } else if (w.numFmt !== undefined) {
      fclear.delete(key)
      fput.set(key, numFmtCode(w.numFmt))
    }
  }
  doc.transact(() => {
    kv.deleteMany(clear, origin)
    kv.setMany(put, origin)
    if (fput.size || fclear.size) {
      let fk = formatsKv(doc, sheetId)
      if (!fk) {
        sheetY(doc, sheetId).set('formats', new Y.Array())
        fk = formatsKv(doc, sheetId)!
      }
      fk.deleteMany(fclear, origin)
      fk.setMany(fput, origin)
    }
  }, origin)
}

/** 数の形だけを書く（値に触らない）。null は形を外す。 */
export function setFormats(
  doc: Y.Doc,
  sheetId: string,
  writes: readonly { row: number; col: number; numFmt: NumFmt | null }[],
  origin?: unknown,
): void {
  setCells(
    doc,
    sheetId,
    writes.map((w) => ({ row: w.row, col: w.col, numFmt: w.numFmt })),
    origin,
  )
}

/** 書式を書く（null は書式を外す）。値・数の形に触らない。TS-5 より前のシートには、書式の配列を作る。 */
export function setStyles(
  doc: Y.Doc,
  sheetId: string,
  writes: readonly { row: number; col: number; style: CellStyle | null }[],
  origin?: unknown,
): void {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const put = new Map<string, string>()
  const clear = new Set<string>()
  for (const w of writes) {
    const rowId = sv.rows.live[w.row]
    const colId = sv.cols.live[w.col]
    if (!rowId || !colId) throw new Error(`@app/sheet: cell ${w.row},${w.col} is outside the sheet`)
    const key = cellKey(rowId, colId)
    const code = w.style ? styleCode(w.style) : ''
    if (code === '') {
      put.delete(key)
      clear.add(key)
    } else {
      clear.delete(key)
      put.set(key, code)
    }
  }
  doc.transact(() => {
    let sk = stylesKv(doc, sheetId)
    if (!sk) {
      if (put.size === 0) return
      sheetY(doc, sheetId).set('styles', new Y.Array())
      sk = stylesKv(doc, sheetId)!
    }
    // 変わらないセルは書かない（構造を増やさない）。
    sk.deleteMany(
      [...clear].filter((k) => sk.has(k)),
      origin,
    )
    sk.setMany(
      [...put].filter(([k, v]) => sk.get(k) !== v),
      origin,
    )
  }, origin)
}

/** 範囲のセルの書式に、変更を当てる（太字だけ、色だけ、など。ほかの項目は、セルごとの今の書式のまま）。 */
export function patchStyles(
  doc: Y.Doc,
  sheetId: string,
  cells: readonly { row: number; col: number }[],
  patch: StylePatch,
  origin?: unknown,
): void {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  const sk = stylesKv(doc, sheetId)
  setStyles(
    doc,
    sheetId,
    cells.map(({ row, col }) => {
      const rowId = sv.rows.live[row]
      const colId = sv.cols.live[col]
      const cur = rowId && colId ? parseStyleCode(sk?.get(cellKey(rowId, colId))) : null
      return { row, col, style: applyStylePatch(cur, patch) }
    }),
    origin,
  )
}

/** 列の幅を書く（列の位置 → px。null は既定に戻す）。TS-5 より前のシートには、幅のマップを作る。 */
export function setColumnWidths(
  doc: Y.Doc,
  sheetId: string,
  writes: readonly { col: number; width: number | null }[],
  origin?: unknown,
): void {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  doc.transact(() => {
    const s = sheetY(doc, sheetId)
    let m = s.get('colWidths')
    for (const w of writes) {
      const colId = sv.cols.live[w.col]
      if (!colId) throw new Error(`@app/sheet: column ${w.col} is outside the sheet`)
      if (w.width === null) {
        if (m instanceof Y.Map && m.has(colId)) m.delete(colId)
        continue
      }
      if (!isColWidth(w.width)) throw new Error(`@app/sheet: bad column width ${w.width}`)
      if (!(m instanceof Y.Map)) {
        m = new Y.Map<number>()
        s.set('colWidths', m)
      }
      const map = m as Y.Map<number>
      if (map.get(colId) !== w.width) map.set(colId, w.width)
    }
  }, origin)
}

export type SetInputResult =
  | { ok: true }
  | { ok: false; error: StoreError | { code: 'ref_out_of_range'; detail: string } }

/**
 * 人が打った文字を1つのセルに書く（S4 の読み替え、式は検査して ID の形に）。書くセルや式の指す先がシートの外なら、
 * 書かずに返す（`needs_growth` なら、呼ぶ側が広げて、もう一度呼ぶ。S20）。
 */
export function setInput(
  doc: Y.Doc,
  sheetId: string,
  row: number,
  col: number,
  input: string,
  origin?: unknown,
): SetInputResult {
  const view = readBookView(doc)
  const sv = view.byId.get(sheetId)
  if (!sv) return { ok: false, error: { code: 'unknown_sheet', detail: sheetId } }
  const g = growthForCell(sv, row, col)
  if (!g.ok) return { ok: false, error: { code: 'ref_out_of_range', detail: g.detail } }
  if (g.grow) return { ok: false, error: { code: 'needs_growth', grow: [{ sheetId, rows: g.rows, cols: g.cols }] } }
  const it = interpretInput(input)
  if (it.kind === 'empty') {
    setCells(doc, sheetId, [{ row, col, cell: null }], origin)
    return { ok: true }
  }
  if (it.kind === 'formula') {
    const r = storeFormula(view, sheetId, it.text)
    if (!r.ok) return { ok: false, error: r.error }
    setCells(doc, sheetId, [{ row, col, cell: r.cell }], origin)
    return { ok: true }
  }
  // 打った文字から形が決まるとき（¥1,000、10:30）は、値と形を同じ取引で書く。決まらないときは、形に触らない（前の形のまま）。
  setCells(doc, sheetId, [{ row, col, cell: { v: it.value }, numFmt: it.format }], origin)
  return { ok: true }
}

/** シートを広げる（S20。`needs_growth` の `grow` を当てる）。終わりに行・列を足す。 */
export function growSheet(
  doc: Y.Doc,
  sheetId: string,
  rows: number,
  cols: number,
  random: Random = cryptoRandom,
): void {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) throw new Error(`@app/sheet: no sheet ${sheetId}`)
  doc.transact(() => {
    if (rows > sv.rows.live.length)
      insertAxis(doc, sheetId, 'rows', sv.rows.live.length, rows - sv.rows.live.length, random)
    if (cols > sv.cols.live.length)
      insertAxis(doc, sheetId, 'cols', sv.cols.live.length, cols - sv.cols.live.length, random)
  })
}
