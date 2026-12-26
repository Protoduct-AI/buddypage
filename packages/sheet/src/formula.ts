// 式の保存の形（SPEC v07 S1）: 参照を ID に直して持つ。A1 への戻しも、ここ。
//
//   { f, refs }  f は式の文字列で、参照の所を `\uE000番号\uE001` に置き換えたもの。refs はその並び。
//   参照 = { s?: シートID, k: 'cell'|'range'|'cols'|'rows', a: 端, b?: 端 }、端 = { r?: 行ID, c?: 列ID, ar?: 1, ac?: 1 }
//
// 戻す時（render）: 行・列が消えていれば `#REF!`。範囲の端が消えていれば、範囲の内側へ縮める（Excel と同じ。IronCalc の
// 行・列の削除は `#REF!` にするので、画面で少しずつ当てる時は描き直す。S11）。指すシートが消えていれば `#REF!`。

import { type BookView, type SheetView, sheetByName } from './book'
import { checkFormula, type FormulaProblem } from './check'
import { isColId, isRowId, isSheetId } from './ids'
import { MAX_CELL_CHARS, MAX_COLS, MAX_REFS_PER_FORMULA, MAX_ROWS } from './limits'
import { type A1End, PH_CLOSE, PH_OPEN, quoteSheet, renderEnd, WORD_CHAR } from './refs'
import type { Axis } from './book'

export interface StoredEnd {
  r?: string
  c?: string
  ar?: 1
  ac?: 1
}
export interface StoredRef {
  s?: string
  k: 'cell' | 'range' | 'cols' | 'rows'
  a: StoredEnd
  b?: StoredEnd
}
export interface FormulaCell {
  f: string
  refs: StoredRef[]
}
/** 値のセル。文字は、いつも文字として IronCalc に渡す（S10。input.ts）。 */
export interface ValueCell {
  v: string | number | boolean
}
export type Cell = ValueCell | FormulaCell

export const isFormulaCell = (c: Cell): c is FormulaCell => 'f' in c

export type StoreError =
  | { code: 'formula'; problems: FormulaProblem[] }
  | { code: 'unknown_sheet'; detail: string }
  | { code: 'ref_out_of_range'; detail: string }
  /** 指す先がシートの外だが、上限の内（S20）。画面と道具は、`grow` の大きさまで行・列を足してから、もう一度直す。 */
  | { code: 'needs_growth'; grow: SheetGrowth[] }
  | { code: 'too_many_refs' }

/** シートを、この行と列の数まで広げる（今より小さければ、広げない）。 */
export interface SheetGrowth {
  sheetId: string
  rows: number
  cols: number
}

export type StoreResult = { ok: true; cell: FormulaCell } | { ok: false; error: StoreError }

class OutOfRange extends Error {}

function toStoredEnd(sv: SheetView, e: A1End): StoredEnd {
  const out: StoredEnd = {}
  if (e.row !== undefined) {
    const id = sv.rows.live[e.row - 1]
    if (!id) throw new OutOfRange(`"${sv.name}" has no row ${e.row} (it has ${sv.rows.live.length} rows)`)
    out.r = id
    if (e.absRow) out.ar = 1
  }
  if (e.col !== undefined) {
    const id = sv.cols.live[e.col - 1]
    if (!id) throw new OutOfRange(`"${sv.name}" has no column ${e.col} (it has ${sv.cols.live.length} columns)`)
    out.c = id
    if (e.absCol) out.ac = 1
  }
  return out
}

/**
 * セル（0 始まりの行と列）に書くとき、シートを広げる必要があるか（S20）。上限（`MAX_ROWS`・`MAX_COLS`）を越えるなら断る。
 * 返す `rows`・`cols` は、書くために要る行と列の数（今の数以上）。
 */
export function growthForCell(
  sheet: SheetView,
  row: number,
  col: number,
): { ok: true; grow: boolean; rows: number; cols: number } | { ok: false; code: 'ref_out_of_range'; detail: string } {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0)
    return { ok: false, code: 'ref_out_of_range', detail: `row ${row + 1}, column ${col + 1} does not exist` }
  if (row >= MAX_ROWS || col >= MAX_COLS)
    return {
      ok: false,
      code: 'ref_out_of_range',
      detail: `a sheet has up to ${MAX_ROWS} rows and ${MAX_COLS} columns (row ${row + 1}, column ${col + 1})`,
    }
  const rows = Math.max(sheet.rows.live.length, row + 1)
  const cols = Math.max(sheet.cols.live.length, col + 1)
  return { ok: true, grow: rows > sheet.rows.live.length || cols > sheet.cols.live.length, rows, cols }
}

/**
 * 人やエージェントが打った A1 の式（先頭の = を含む）を、検査して（S9 の1つめ、S6）、ID の形に直す。
 * シートに無い行・列を指す参照（S20）: 上限（1万行・200 列）の内なら `needs_growth`（広げる大きさを返す。広げてから、
 * もう一度呼ぶ）、越えるなら `ref_out_of_range`。部屋の検査は、広げた後の形で見る（無い行・列は部屋では断る、のまま）。
 */
export function storeFormula(book: BookView, sheetId: string, input: string): StoreResult {
  const check = checkFormula(input)
  if (!check.ok) return { ok: false, error: { code: 'formula', problems: check.problems } }
  const here = book.byId.get(sheetId)
  if (!here) return { ok: false, error: { code: 'unknown_sheet', detail: sheetId } }
  const { refs } = check.scan
  if (refs.length > MAX_REFS_PER_FORMULA) return { ok: false, error: { code: 'too_many_refs' } }
  // 先に、全部の参照の指す先がシートの中か、広げれば入るか、上限を越えるかを見る。
  const need = new Map<string, SheetGrowth>()
  for (const r of refs) {
    const sv = r.sheet === null ? here : sheetByName(book, r.sheet)
    if (!sv) return { ok: false, error: { code: 'unknown_sheet', detail: r.sheet ?? '' } }
    const g = need.get(sv.id) ?? { sheetId: sv.id, rows: sv.rows.live.length, cols: sv.cols.live.length }
    for (const e of r.b ? [r.a, r.b] : [r.a]) {
      if (e.row !== undefined && e.row > MAX_ROWS)
        return {
          ok: false,
          error: { code: 'ref_out_of_range', detail: `"${sv.name}" can have up to ${MAX_ROWS} rows (row ${e.row})` },
        }
      if (e.col !== undefined && e.col > MAX_COLS)
        return {
          ok: false,
          error: {
            code: 'ref_out_of_range',
            detail: `"${sv.name}" can have up to ${MAX_COLS} columns (column ${e.col})`,
          },
        }
      if (e.row !== undefined) g.rows = Math.max(g.rows, e.row)
      if (e.col !== undefined) g.cols = Math.max(g.cols, e.col)
    }
    need.set(sv.id, g)
  }
  const grow = [...need.values()].filter((g) => {
    const sv = book.byId.get(g.sheetId)!
    return g.rows > sv.rows.live.length || g.cols > sv.cols.live.length
  })
  if (grow.length) return { ok: false, error: { code: 'needs_growth', grow } }
  let f = ''
  let last = 0
  const stored: StoredRef[] = []
  for (const r of refs) {
    const sv = r.sheet === null ? here : sheetByName(book, r.sheet)
    if (!sv) return { ok: false, error: { code: 'unknown_sheet', detail: r.sheet ?? '' } }
    try {
      const sr: StoredRef = { k: r.kind, a: toStoredEnd(sv, r.a) }
      if (r.b) sr.b = toStoredEnd(sv, r.b)
      if (r.sheet !== null) sr.s = sv.id
      f += input.slice(last, r.start) + PH_OPEN + stored.length + PH_CLOSE
      stored.push(sr)
      last = r.end
    } catch (e) {
      if (e instanceof OutOfRange) return { ok: false, error: { code: 'ref_out_of_range', detail: e.message } }
      throw e
    }
  }
  f += input.slice(last)
  return { ok: true, cell: { f, refs: stored } }
}

/** 範囲の端が消えていたら、範囲の内側へ寄せる。全部消えていたら null。 */
function resolveEnd(ax: Axis, id: string, inward: 1 | -1, limit: string): number | null {
  const i = ax.index.get(id)
  if (i !== undefined) return i
  let k = ax.allIndex.get(id)
  if (k === undefined) return null
  const stop = ax.allIndex.get(limit) ?? -1
  for (;;) {
    if (k === stop) return null
    k += inward
    if (k < 0 || k >= ax.all.length) return null
    const j = ax.index.get(ax.all[k])
    if (j !== undefined) return j
  }
}

/** 2つの端を、並びの上で上・下（左・右）にそろえて、生きている位置を返す。端が無ければ undefined、全部消えていれば null。 */
function span(ax: Axis, x?: string, y?: string): [number, number] | null | undefined {
  if (x === undefined || y === undefined) return undefined
  const ix = ax.allIndex.get(x)
  const iy = ax.allIndex.get(y)
  if (ix === undefined || iy === undefined) return null
  const [lo, hi] = ix <= iy ? [x, y] : [y, x]
  const a = resolveEnd(ax, lo, 1, hi)
  const z = resolveEnd(ax, hi, -1, lo)
  if (a === null || z === null || a > z) return null
  return [a, z]
}

const REF_ERROR = '#REF!'

export interface RenderOptions {
  /**
   * IronCalc に渡す形にする（組み立て用。画面と道具に見せる式には使わない）: 列全体（`A:B`）・行全体（`1:3`）を、シートの
   * 今の大きさの範囲（`A$1:B$<行の数>`、`$A1:$<最後の列>3`）にする。理由: IronCalc 0.9.1 は、列全体の範囲をセルに置くと
   * 1,048,576 行 × 列の数の配列を作り、`=AB:CD`（56 列）を1行目に書くとメモリーが尽きて止まる（wasm の実体ごと使えなくなる。
   * TS-1 で確かめた）。当方のシートは 1万行 × 200 列までなので、シートの大きさに直せば、配列は 200万セルまでに収まる。
   * 意味の違い: `ROWS(A:A)` が 1,048,576 でなく行の数になる、など（シートの外は空なので、合計などは同じ）。
   */
  engine?: boolean
}

/** 1つの参照を A1 に戻す。 */
export function renderRef(book: BookView, hereId: string, r: StoredRef, opts: RenderOptions = {}): string {
  const sv = r.s === undefined ? book.byId.get(hereId) : book.byId.get(r.s)
  if (!sv) return REF_ERROR
  const prefix = r.s === undefined ? '' : `${quoteSheet(sv.name)}!`
  const end = (e: StoredEnd, row: number | undefined, col: number | undefined): string =>
    renderEnd({
      row: row === undefined ? undefined : row + 1,
      col: col === undefined ? undefined : col + 1,
      absRow: e.ar === 1,
      absCol: e.ac === 1,
    })
  if (r.k === 'cell') {
    const row = r.a.r === undefined ? undefined : sv.rows.index.get(r.a.r)
    const col = r.a.c === undefined ? undefined : sv.cols.index.get(r.a.c)
    if (row === undefined || col === undefined) return REF_ERROR
    return prefix + end(r.a, row, col)
  }
  const b = r.b
  if (!b) return REF_ERROR
  const rows = span(sv.rows, r.a.r, b.r)
  const cols = span(sv.cols, r.a.c, b.c)
  if (rows === null || cols === null) return REF_ERROR
  // 端の形が種類と合わなければ（部屋の検査が断るはずの形）、参照エラーにする。
  if (r.k === 'range' && (rows === undefined || cols === undefined)) return REF_ERROR
  if (r.k === 'cols' && (cols === undefined || rows !== undefined)) return REF_ERROR
  if (r.k === 'rows' && (rows === undefined || cols !== undefined)) return REF_ERROR
  const [r1, r2] = rows ?? [undefined, undefined]
  const [c1, c2] = cols ?? [undefined, undefined]
  if (opts.engine && (r.k === 'cols' || r.k === 'rows')) {
    // 行の番号・列の名前は、範囲を動かさない（$）。端の列・行の $ は、書いた形のまま。
    const nRows = sv.rows.live.length
    const nCols = sv.cols.live.length
    if (nRows === 0 || nCols === 0) return REF_ERROR
    const lo = (e: StoredEnd, row: number, col: number, fixRow: boolean, fixCol: boolean) =>
      renderEnd({ row: row + 1, col: col + 1, absRow: fixRow || e.ar === 1, absCol: fixCol || e.ac === 1 })
    if (r.k === 'cols') return `${prefix}${lo(r.a, 0, c1!, true, false)}:${lo(b, nRows - 1, c2!, true, false)}`
    return `${prefix}${lo(r.a, r1!, 0, false, true)}:${lo(b, r2!, nCols - 1, false, true)}`
  }
  return `${prefix}${end(r.a, r1, c1)}:${end(b, r2, c2)}`
}

const PLACEHOLDER = /\uE000(\d{1,5})\uE001/g

/** 式のセルを A1 の式に戻す。 */
export function renderFormula(book: BookView, hereId: string, cell: FormulaCell, opts: RenderOptions = {}): string {
  return cell.f.replace(PLACEHOLDER, (_, i: string) => {
    const r = cell.refs[Number(i)]
    return r ? renderRef(book, hereId, r, opts) : REF_ERROR
  })
}

// ---- 部屋の検査（TS-2 が呼ぶ）: 保存の形の式が、壊れていないか・断る名前と形を含まないか ------------------------------

export type StoredCheckCode = 'shape' | 'too_long' | 'too_many_refs' | 'bad_ref' | 'placeholder' | 'raw_ref' | 'formula'

export type StoredCheck = { ok: true } | { ok: false; code: StoredCheckCode; problems?: FormulaProblem[] }

function isEnd(v: unknown, kind: StoredRef['k']): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const e = v as Record<string, unknown>
  for (const k of Object.keys(e)) if (!['r', 'c', 'ar', 'ac'].includes(k)) return false
  if (e.r !== undefined && !isRowId(e.r)) return false
  if (e.c !== undefined && !isColId(e.c)) return false
  if (e.ar !== undefined && (e.ar !== 1 || e.r === undefined)) return false
  if (e.ac !== undefined && (e.ac !== 1 || e.c === undefined)) return false
  const hasR = e.r !== undefined
  const hasC = e.c !== undefined
  if (kind === 'cell' || kind === 'range') return hasR && hasC
  if (kind === 'cols') return hasC && !hasR
  return hasR && !hasC // rows
}

function isStoredRef(v: unknown): v is StoredRef {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as Record<string, unknown>
  for (const k of Object.keys(r)) if (!['s', 'k', 'a', 'b'].includes(k)) return false
  if (r.s !== undefined && !isSheetId(r.s)) return false
  if (r.k !== 'cell' && r.k !== 'range' && r.k !== 'cols' && r.k !== 'rows') return false
  if (!isEnd(r.a, r.k)) return false
  if (r.k === 'cell') return r.b === undefined
  return isEnd(r.b, r.k)
}

/** 検査のために、参照を形だけの A1 にしたもの（シートは `S!`）。位置の印の前後の文字を見るのにも使う。 */
function dummyRef(r: StoredRef): string {
  const p = r.s === undefined ? '' : 'S!'
  if (r.k === 'cell') return `${p}A1`
  if (r.k === 'range') return `${p}A1:B2`
  if (r.k === 'cols') return `${p}A:B`
  return `${p}1:2`
}

/**
 * 保存の形の式の検査（部屋。S6・S9 の1つめ）。人の画面から来た式も、エージェントの式も、同じに見る。
 * - 形: `f` は = で始まる文字（上限の字数まで）、`refs` は参照の形の並び（ID の形、端の形が種類と合う）。
 * - 位置の印: 全部の印の番号が refs の中にある。印が文字列（"…"）の中に無い。印の前後に語の文字・`$`・`!`・`(`・`[` が無い
 *   （前後の文字と合わさって、別の語や参照になるのを防ぐ。例: `<0>D()` に列 `A:RAN` を当てると `A:RAND()` になる）。
 * - 生の参照: 印のほかに、A1 の参照が書いてない（参照は全部 ID で持つ）。
 * - 中身: 参照を形だけの A1 にした式に、S9 の1つめ（断る名前と形）を掛ける。
 * 戻した式（本物の名前）にも、組み立ての時にもう一度掛ける（a1book.ts の `renderBook`）。
 */
export function checkStoredFormula(cell: unknown): StoredCheck {
  if (cell === null || typeof cell !== 'object' || Array.isArray(cell)) return { ok: false, code: 'shape' }
  const c = cell as Record<string, unknown>
  for (const k of Object.keys(c)) if (k !== 'f' && k !== 'refs') return { ok: false, code: 'shape' }
  if (typeof c.f !== 'string' || !c.f.startsWith('=') || !Array.isArray(c.refs)) return { ok: false, code: 'shape' }
  if (c.f.length > MAX_CELL_CHARS) return { ok: false, code: 'too_long' }
  if (c.refs.length > MAX_REFS_PER_FORMULA) return { ok: false, code: 'too_many_refs' }
  const refs = c.refs as unknown[]
  for (const r of refs) if (!isStoredRef(r)) return { ok: false, code: 'bad_ref' }
  const f = c.f
  // 印を、形だけの A1 に置き換える。印の形が壊れていたら断る。
  let dummy = ''
  let last = 0
  const spans: [number, number][] = []
  for (let i = 0; i < f.length; i++) {
    if (f[i] === PH_CLOSE) return { ok: false, code: 'placeholder' }
    if (f[i] !== PH_OPEN) continue
    const close = f.indexOf(PH_CLOSE, i + 1)
    if (close < 0) return { ok: false, code: 'placeholder' }
    const num = f.slice(i + 1, close)
    if (!/^(0|[1-9][0-9]{0,4})$/.test(num) || Number(num) >= refs.length) return { ok: false, code: 'placeholder' }
    const before = f[i - 1]
    const after = f[close + 1]
    const glued = (ch: string | undefined) => ch !== undefined && (WORD_CHAR.test(ch) || '$!(['.includes(ch))
    if (glued(after) || (before !== undefined && (WORD_CHAR.test(before) || "$!'].".includes(before))))
      return { ok: false, code: 'placeholder' }
    dummy += f.slice(last, i)
    const text = dummyRef(refs[Number(num)] as StoredRef)
    spans.push([dummy.length, dummy.length + text.length])
    dummy += text
    last = close + 1
    i = close
  }
  dummy += f.slice(last)
  // 形だけの A1 は本物より長いことがあるので、字数はここでは見ない（上で `f` の字数を見た）。
  const check = checkFormula(dummy, { maxChars: Number.POSITIVE_INFINITY })
  if (!check.ok) {
    // 印が文字列の中にあると、閉じていない文字列などとして出る。中身の問題として返す。
    return { ok: false, code: 'formula', problems: check.problems }
  }
  // 読み取りが拾った参照が、置き換えた所とちょうど同じであること（ほかに生の参照が無い。印が文字列の中に無い）。
  const found = check.scan.refs
  if (found.length !== spans.length) return { ok: false, code: 'raw_ref' }
  for (let i = 0; i < spans.length; i++) {
    if (found[i].start !== spans[i][0] || found[i].end !== spans[i][1]) return { ok: false, code: 'raw_ref' }
  }
  return { ok: true }
}
