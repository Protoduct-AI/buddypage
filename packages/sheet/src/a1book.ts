// A1 のブック: 正（ID の形）から作る、IronCalc に渡す直前の形（S11 の組み立ての入口）。IronCalc を読み込まない。
//
// 部屋・本体の Worker が作って計算の Worker（TS-2b）に渡す「今の値だけの写し」にも使える（消した値の記録を含まない。
// S3）。計算の Worker 側は、これを `@app/sheet/engine` の `LiveSheetModel.build` に渡すだけでよい。

import type { BookView } from './book'
import { checkFormula, type FormulaProblemCode } from './check'
import { usesTimeFunctions } from './forbidden'
import { type Cell, isFormulaCell, renderFormula } from './formula'
import { engineInputForValue } from './input'
import type { NumFmt } from './numfmt'

/** 時間帯の既定（S4。ブックに1つ）。 */
export const DEFAULT_TIMEZONE = 'Asia/Tokyo'

/** IANA の時間帯の名前か（IronCalc も `Intl.DateTimeFormat` で確かめる。同じ決め方）。 */
export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export interface A1Cell {
  /** 0 始まり。 */
  row: number
  col: number
  /** IronCalc の `setUserInput` に渡す文字（式、`'` 付きの文字、数、TRUE/FALSE）。 */
  input: string
  numFmt?: NumFmt
  /**
   * 式を IronCalc に渡さなかった理由（式は文字として出す）。検査を通らなかった（部屋の検査をすり抜けた形）か、
   * `engine_crash`（その式で IronCalc が止まった。`findCrashingCells`）。
   */
  blocked?: (FormulaProblemCode | 'engine_crash')[]
  /** 時刻の関数（NOW・TODAY）を使う式（S7: 画面は1分ごとに計算し直す。`sheet_read` は印を返す）。 */
  usesTime?: true
  /** 正のセル（`シートID|行ID:列ID`）。止める式の印（`crashMark`）を当てるのに使う。 */
  id?: string
  /** 式のセルの、保存の形の指紋（`crashMark`）。 */
  mark?: string
}

export interface A1Sheet {
  name: string
  rows: number
  cols: number
  cells: A1Cell[]
}

export interface A1Book {
  timezone: string
  sheets: A1Sheet[]
  /** どこかの式が時刻の関数を使うか。 */
  usesTime?: true
}

export interface StoredCellEntry {
  sheetId: string
  rowId: string
  colId: string
  cell: Cell
  numFmt?: NumFmt
}

/** 式の検査の1つめの結果（`renderCell` が覚えておく形。TS-4: 読むたびに全部を検査し直すと、1万式で 64〜81 ms）。 */
export interface RenderCheck {
  ok: boolean
  codes?: FormulaProblemCode[]
  usesTime?: true
}

/** 検査の結果を覚えておく所（キーは IronCalc に渡す式の文字）。呼ぶ側が持ち、同じ式の検査を省く。 */
export type RenderCheckCache = Map<string, RenderCheck>

/** 覚える数の上限（越えたら空にして始め直す）。 */
export const RENDER_CHECK_CACHE_MAX = 200_000

function checkCached(text: string, cache: RenderCheckCache | undefined): RenderCheck {
  const hit = cache?.get(text)
  if (hit) return hit
  const check = checkFormula(text, { maxChars: Number.POSITIVE_INFINITY })
  const out: RenderCheck = check.ok
    ? usesTimeFunctions(check.scan)
      ? { ok: true, usesTime: true }
      : { ok: true }
    : { ok: false, codes: check.problems.map((p) => p.code) }
  if (cache) {
    if (cache.size >= RENDER_CHECK_CACHE_MAX) cache.clear()
    cache.set(text, out)
  }
  return out
}

/**
 * 1つのセルを A1 の形にする（`renderBook` の1セル分。画面が、書き換えたセルだけを組み立てるのに使う。TS-4）。
 * 消した行・列・シートのセル、空の値は null。戻した式に、もう一度、検査の1つめを掛ける（`renderBook` と同じ）。
 */
export function renderCell(
  book: BookView,
  e: StoredCellEntry,
  opts: { cache?: RenderCheckCache } = {},
): { sheet: number; cell: A1Cell } | null {
  const sv = book.byId.get(e.sheetId)
  if (!sv) return null
  const sheet = book.sheets.indexOf(sv)
  const row = sv.rows.index.get(e.rowId)
  const col = sv.cols.index.get(e.colId)
  if (row === undefined || col === undefined) return null
  let a1: A1Cell
  if (isFormulaCell(e.cell)) {
    const text = renderFormula(book, sv.id, e.cell, { engine: true })
    const check = checkCached(text, opts.cache)
    a1 = check.ok
      ? { row, col, input: text }
      : { row, col, input: engineInputForValue(text), blocked: [...(check.codes ?? [])] }
    if (check.usesTime) a1.usesTime = true
  } else {
    const input = engineInputForValue(e.cell.v)
    if (input === '') return null
    a1 = { row, col, input }
  }
  if (e.numFmt) a1.numFmt = e.numFmt
  a1.id = `${e.sheetId}|${e.rowId}:${e.colId}`
  if (isFormulaCell(e.cell)) a1.mark = crashMark(e.cell)
  return { sheet, cell: a1 }
}

/**
 * 正の見え方と、セルの並びから、A1 のブックを作る。消した行・列・シートのセル（同時の書き込みの残り）は入れない。
 * 戻した式に、もう一度、検査の1つめを掛ける（部屋の検査をすり抜けた形が IronCalc に届かないように）。通らなければ、
 * 式の文字を、文字の値として出す（`blocked`）。
 */
export function renderBook(
  book: BookView,
  cells: Iterable<StoredCellEntry>,
  timezone: string,
  opts: { cache?: RenderCheckCache } = {},
): A1Book {
  const sheets: A1Sheet[] = book.sheets.map((s) => ({
    name: s.name,
    rows: s.rows.live.length,
    cols: s.cols.live.length,
    cells: [],
  }))
  let usesTime = false
  for (const e of cells) {
    const r = renderCell(book, e, opts)
    if (!r) continue
    if (r.cell.usesTime) usesTime = true
    sheets[r.sheet].cells.push(r.cell)
  }
  // 並びを決める（行、列の順）。正の読み手ごとに中の順が違っても、同じブックになる。
  for (const s of sheets) s.cells.sort((x, y) => x.row - y.row || x.col - y.col)
  return usesTime ? { timezone, sheets, usesTime: true } : { timezone, sheets }
}

// ---- IronCalc を止める式の切り分け（S9 の残るリスク、S16 の守りの3つめ。レビュー 1往復めの追記） ----------------------
//
// 名前や形を断っても、IronCalc を止める式は残る（例: `=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))`
// は、ふつうの参照だけで 1万×1万の配列を2つ作り、メモリーが尽きて止まる。TS-1 で確かめた: 1.2 秒）。そこで、止まったら、
// 式のセルを半分ずつ外して組み立て直し、止める式のセルを見つけて、そのセルだけを「計算できない」にする（ほかのセルは計算を続ける）。
// IronCalc は止まると、その wasm の実体が使えなくなるので、**試す（`tryBook`）たびに新しい実体**（画面は新しい Web Worker、
// 計算の Worker は新しい Instance、テストは新しいプロセス）で組み立てる。この関数は IronCalc を読まない（試し方は呼ぶ側）。

/**
 * 保存の形の式の指紋（FNV-1a 32 ビット、16 進 8 字）。止める式の印に使う（レビュー 2往復めの最後の追記の案①）: 見つけた止める
 * 式を、部屋に `セルの ID → 指紋` で残せば、次からは、だれが開いても先に外せる（切り分けを毎回くり返さない）。式が書き換わると
 * 指紋が変わるので、印は効かなくなる。印の置き場と、だれが書けるかは TS-2・TS-4 で決める。
 */
export function crashMark(cell: { f: string; refs: unknown[] }): string {
  const text = JSON.stringify([cell.f, cell.refs])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 部屋に残った印（`セルの ID → 指紋`）のうち、今の式と指紋が同じセルの位置。`findCrashingCells` の `known` に渡す。 */
export function knownCrashPositions(book: A1Book, marks: ReadonlyMap<string, string>): string[] {
  const out: string[] = []
  book.sheets.forEach((s, si) => {
    for (const c of s.cells) if (c.id && c.mark && marks.get(c.id) === c.mark) out.push(cellPos(si, c.row, c.col))
  })
  return out
}

/** セルの位置の印（シートの位置、行、列。0 始まり）。 */
export const cellPos = (sheet: number, row: number, col: number) => `${sheet}:${row}:${col}`

/** 位置の印のセル（式）を、IronCalc に渡さない形（式の文字を文字の値として出す。`blocked: ['engine_crash']`）にする。 */
export function excludeCells(book: A1Book, positions: ReadonlySet<string>): A1Book {
  if (positions.size === 0) return book
  return {
    ...book,
    sheets: book.sheets.map((s, si) => ({
      ...s,
      cells: s.cells.map((c) =>
        positions.has(cellPos(si, c.row, c.col)) && c.input.startsWith('=')
          ? { ...c, input: engineInputForValue(c.input), blocked: ['engine_crash' as const] }
          : c,
      ),
    })),
  }
}

export interface CrashSearch {
  /** 外した式のセルの位置の印。 */
  excluded: string[]
  /**
   * 式を全部外しても止まる、外す数か試す回数が上限を越えた（そのときは、式を全部外した）。画面は「このシートの式は計算でき
   * ませんでした」と、外した式の数を出す（TS-4）。
   */
  gaveUp: boolean
  /** 試した回数。 */
  tries: number
}

/**
 * 止める式のセルを探す。`tryBook(book)` は、新しい実体で組み立てて、計算できたら true、IronCalc が止まったら false。
 * やり方: 式のセルを並べ、前から k 個だけを入れた形で試す二分探索で、「入れると止まる」最初のセルを見つけて外す。外しても
 * 止まるなら、もう一度（`maxCells` 個まで）。1つ見つけるのに、およそ log2(式の数) + 1 回試す（2万セルで約 16 回）。
 *
 * **呼ぶ側の決まり**（レビュー 2往復めの最後の追記）:
 * - `tryBook` は、1回ごとに時間の上限を持つ（画面は `UI_CALC_ABORT_MS`、計算の Worker は `CALC_WORKER_CPU_MS`）。時間切れ、
 *   Worker が落ちた（OS に落とされたものを含む）、メモリー切れは、どれも false（止まった）として答える。
 * - 止まる回は重い（手元で 1〜5 秒、RSS 3 GB）。だから、見つけた止める式は部屋に印として残し（`crashMark`）、次からは
 *   `known`（`knownCrashPositions`）に渡して先に外す。印が当たれば1回で終わる。
 * - `maxTries`（既定 64）を越えたら、あきらめて式を全部外す（`gaveUp`）。
 */
export async function findCrashingCells(
  book: A1Book,
  tryBook: (b: A1Book) => Promise<boolean>,
  opts: { maxCells?: number; maxTries?: number; known?: Iterable<string> } = {},
): Promise<CrashSearch> {
  const maxCells = opts.maxCells ?? 20
  const maxTries = opts.maxTries ?? 64
  let tries = 0
  class OutOfTries extends Error {}
  const attempt = async (b: A1Book) => {
    if (tries >= maxTries) throw new OutOfTries()
    tries++
    return tryBook(b)
  }
  try {
    return await search()
  } catch (e) {
    if (!(e instanceof OutOfTries)) throw e
    const all: string[] = []
    book.sheets.forEach((s, si) => {
      for (const c of s.cells) if (c.input.startsWith('=')) all.push(cellPos(si, c.row, c.col))
    })
    return { excluded: all, gaveUp: true, tries }
  }

  async function search(): Promise<CrashSearch> {
    const formulas: string[] = []
    book.sheets.forEach((s, si) => {
      for (const c of s.cells) if (c.input.startsWith('=')) formulas.push(cellPos(si, c.row, c.col))
    })
    const formulaSet = new Set(formulas)
    const excluded = new Set<string>([...(opts.known ?? [])].filter((p) => formulaSet.has(p)))
    const withOnly = (k: number, left: string[]) => excludeCells(book, new Set([...excluded, ...left.slice(k)]))
    if (await attempt(excludeCells(book, excluded))) return { excluded: [...excluded], gaveUp: false, tries }
    for (;;) {
      const left = formulas.filter((p) => !excluded.has(p))
      // 式を全部外しても止まるなら、式のせいではない。
      if (!(await attempt(withOnly(0, left)))) return { excluded: formulas, gaveUp: true, tries }
      let lo = 0 // 前から lo 個なら止まらない
      let hi = left.length // 前から hi 個なら止まる
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (await attempt(withOnly(mid, left))) lo = mid
        else hi = mid
      }
      excluded.add(left[hi - 1])
      if (await attempt(excludeCells(book, excluded))) return { excluded: [...excluded], gaveUp: false, tries }
      if (excluded.size >= maxCells) return { excluded: formulas, gaveUp: true, tries }
    }
  }
}
