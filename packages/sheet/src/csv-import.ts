// CSV の取り込みを、Yjs に書く（SPEC v07 TS-6。IronCalc の貼り付けは使わない）。
//
// - 取り込みは、**ブックの終わりに新しいシートを1枚足して**、そこに書く（今のシートを上書きしない。取り消しは、そのシートを消す）。
// - 先に全部を決める（`planCsvImport`。新しいシートの行・列の ID と順の印を先に作り、式は、そのシートを入れた見え方で検査して
//   ID の形に直す）。決めた後で書くので、**途中で断られる書き込みが無い**（式の間違い・上限は、何も書かずに返す）。
// - 書く（`applyCsvImport`）: 1つめの取引でシート（行と列）を作り、セルと数の形は、**1つの更新が部屋の1通の上限（1 MiB）を
//   越えないよう、小分けの取引**にする（同じ JavaScript の流れの中で続けて書くので、間にほかの人の更新は入らない）。
// - 上限（limits.ts）: シートの数（20）、行（1万）・列（200）、1セルの字数、ブック全体の中身のあるセル（5万）と数の形（5万）。

import * as Y from 'yjs'
import { type BookView, makeAxis, type SheetView, isValidSheetName } from './book'
import { type CsvError, type CsvImportOptions, controlsTo, interpretCsvField } from './csv'
import { type FormulaCell, type StoreError, storeFormula } from './formula'
import { cellKey, cryptoRandom, newId, type Random } from './ids'
import type { CellValue } from './input'
import {
  DEFAULT_SHEET_COLS,
  DEFAULT_SHEET_ROWS,
  MAX_CELLS,
  MAX_COLS,
  MAX_ROWS,
  MAX_SHEET_NAME_CHARS,
  MAX_SHEETS,
} from './limits'
import { numFmtCode } from './numfmt'
import { keyBetween, keysBetween } from './order'
import { BAD_SHEET_CHARS } from './refs'
import { type CellRecord, cellsKv, formatsKv, readBookView, sheetsMap, stylesKv } from './yjs'

export type CsvImportError =
  | CsvError
  | { code: 'too_many_sheets'; limit: number }
  /** ブック全体の中身のあるセル（か数の形）が上限を越える。`limit` は残り。 */
  | { code: 'book_full'; limit: number }
  /** 式として取り込むとき、その式が検査を通らない（1 始まりの行・列）。 */
  | { code: 'formula'; row: number; col: number; error: StoreError }

export interface CsvImportPlan {
  sheetId: string
  name: string
  order: string
  rows: [string, string][]
  cols: [string, string][]
  cells: [string, CellRecord][]
  formats: [string, string][]
  /** 式の数（式として取り込んだもの）。 */
  formulas: number
  /** `=` で始まり、文字として入れた値の数。 */
  formulaTexts: number
}

export type CsvPlanResult = { ok: true; plan: CsvImportPlan } | { ok: false; error: CsvImportError }

/** ファイルの名前から、シートの名前を作る（使えない字は空白に、31 字まで、ほかのシートと重ならないように ` (2)`…）。 */
export function csvSheetName(fileName: string, view: BookView): string {
  let base = controlsTo(fileName, '')
    .replace(/\.(csv|tsv|tab|txt)$/i, '')
    .replace(new RegExp(BAD_SHEET_CHARS.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim()
  base = [...base].slice(0, MAX_SHEET_NAME_CHARS).join('').trimEnd()
  if (!isValidSheetName(base)) base = 'Sheet'
  const taken = new Set(view.sheets.flatMap((s) => [s.name.toUpperCase(), s.storedName.toUpperCase()]))
  let name = base
  for (let n = 2; taken.has(name.toUpperCase()); n++) {
    const suffix = ` (${n})`
    name =
      [...base]
        .slice(0, MAX_SHEET_NAME_CHARS - suffix.length)
        .join('')
        .trimEnd() + suffix
  }
  return name
}

function liveCount(doc: Y.Doc, view: BookView, which: 'cells' | 'formats'): number {
  let n = 0
  for (const s of view.sheets) {
    if (which === 'cells') n += cellsKv(doc, s.id).liveCount()
    else n += formatsKv(doc, s.id)?.liveCount() ?? 0
  }
  return n
}

/** 新しいシートを入れた見え方（式を検査して ID に直すため。正には、まだ書いていない）。 */
function viewWith(view: BookView, sheet: SheetView): BookView {
  const sheets = [...view.sheets, sheet]
  return {
    sheets,
    byId: new Map(sheets.map((s) => [s.id, s])),
    byName: new Map(sheets.map((s) => [s.name.toUpperCase(), s])),
  }
}

/**
 * 取り込みを決める（何も書かない）。`rows` は `parseCsv` の結果。`name` は `csvSheetName` で作った、重ならない名前。
 */
export function planCsvImport(
  doc: Y.Doc,
  rows: readonly (readonly string[])[],
  opts: CsvImportOptions & { name: string; random?: Random },
): CsvPlanResult {
  const random = opts.random ?? cryptoRandom
  const view = readBookView(doc)
  if (view.sheets.length >= MAX_SHEETS) return { ok: false, error: { code: 'too_many_sheets', limit: MAX_SHEETS } }
  if (!isValidSheetName(opts.name) || view.byName.has(opts.name.toUpperCase()))
    throw new Error('@app/sheet: planCsvImport needs a free, valid sheet name (csvSheetName)')
  if (rows.length > MAX_ROWS) return { ok: false, error: { code: 'too_many_rows', limit: MAX_ROWS } }
  let width = 0
  for (const r of rows) width = Math.max(width, r.length)
  if (width > MAX_COLS) return { ok: false, error: { code: 'too_many_cols', limit: MAX_COLS } }

  // 値は先に読む（式は、シートの見え方ができてから）。
  type Pending = { row: number; col: number; text: string }
  const values: [number, number, CellValue, string | undefined][] = []
  const formulas: Pending[] = []
  let formulaTexts = 0
  for (let r = 0; r < rows.length; r++) {
    const line = rows[r]
    for (let c = 0; c < line.length; c++) {
      const it = interpretCsvField(line[c], opts)
      if (it.kind === 'empty') continue
      if (it.kind === 'formula') formulas.push({ row: r, col: c, text: it.text })
      else {
        if (typeof it.value === 'string' && it.value.startsWith('=')) formulaTexts++
        values.push([r, c, it.value, it.format ? numFmtCode(it.format) : undefined])
      }
    }
  }
  const cellCount = values.length + formulas.length
  const formatCount = values.reduce((n, v) => n + (v[3] ? 1 : 0), 0)
  const cellsLeft = MAX_CELLS - liveCount(doc, view, 'cells')
  if (cellCount > cellsLeft) return { ok: false, error: { code: 'book_full', limit: Math.max(0, cellsLeft) } }
  const formatsLeft = MAX_CELLS - liveCount(doc, view, 'formats')
  if (formatCount > formatsLeft) return { ok: false, error: { code: 'book_full', limit: Math.max(0, formatsLeft) } }

  // 新しいシートの行・列（既定の大きさより小さくしない。S20）。
  const last = view.sheets.at(-1)
  const lastOrder = last ? ((sheetsMap(doc).get(last.id)?.get('order') as string | undefined) ?? null) : null
  const sheetId = newId('s', random)
  const order = keyBetween(lastOrder, null, random)
  const rowIds: [string, string][] = []
  const colIds: [string, string][] = []
  const growTo = (list: [string, string][], kind: 'r' | 'c', n: number) => {
    if (n <= list.length) return
    const keys = keysBetween(list.at(-1)?.[1] ?? null, null, n - list.length, random)
    for (const k of keys) list.push([newId(kind, random), k])
  }
  growTo(rowIds, 'r', Math.max(DEFAULT_SHEET_ROWS, rows.length))
  growTo(colIds, 'c', Math.max(DEFAULT_SHEET_COLS, width))

  const cells: [string, CellRecord][] = []
  const formats: [string, string][] = []
  // 式（選んだときだけ）。指す先が新しいシートの外なら、上限の内で広げて、全部を読み直す（広げるのは多くて数回）。
  let stored: FormulaCell[] = []
  for (let tries = 0; formulas.length > 0; tries++) {
    const sheet: SheetView = {
      id: sheetId,
      storedName: opts.name,
      name: opts.name,
      rows: makeAxis(rowIds, () => false),
      cols: makeAxis(colIds, () => false),
    }
    const v = viewWith(view, sheet)
    stored = []
    let growRows = 0
    let growCols = 0
    for (const f of formulas) {
      const r = storeFormula(v, sheetId, f.text)
      if (r.ok) {
        stored.push(r.cell)
        continue
      }
      if (r.error.code === 'needs_growth') {
        const other = r.error.grow.find((g) => g.sheetId !== sheetId)
        const mine = r.error.grow.find((g) => g.sheetId === sheetId)
        if (other || tries >= 3)
          return {
            ok: false,
            error: {
              code: 'formula',
              row: f.row + 1,
              col: f.col + 1,
              error: { code: 'ref_out_of_range', detail: 'outside another sheet' },
            },
          }
        if (mine) {
          growRows = Math.max(growRows, mine.rows)
          growCols = Math.max(growCols, mine.cols)
        }
        stored.push(null as unknown as FormulaCell)
        continue
      }
      return { ok: false, error: { code: 'formula', row: f.row + 1, col: f.col + 1, error: r.error } }
    }
    if (growRows === 0 && growCols === 0) break
    growTo(rowIds, 'r', growRows)
    growTo(colIds, 'c', growCols)
  }
  for (const [r, c, v, fmt] of values) {
    const key = cellKey(rowIds[r][0], colIds[c][0])
    cells.push([key, { v }])
    if (fmt) formats.push([key, fmt])
  }
  formulas.forEach((f, i) => {
    cells.push([cellKey(rowIds[f.row][0], colIds[f.col][0]), stored[i] as CellRecord])
  })
  return {
    ok: true,
    plan: {
      sheetId,
      name: opts.name,
      order,
      rows: rowIds,
      cols: colIds,
      cells,
      formats,
      formulas: formulas.length,
      formulaTexts,
    },
  }
}

/** 1つの取引で書くセルの大きさの目安（バイト。部屋の1通の上限 1 MiB の 1/4）。 */
export const CSV_IMPORT_CHUNK_BYTES = 256 * 1024

const sizeOf = (key: string, val: unknown) => key.length + JSON.stringify(val).length * 3 + 32

/**
 * 決めた取り込みを書く。1つめの取引でシートを作り、セルと数の形は小分けの取引で書く。書いた取引の数を返す。
 * `planCsvImport` の後、間を置かずに呼ぶ（間にほかの人がシートを足しても壊れないが、名前が重なると ` (2)` で見える）。
 */
export function applyCsvImport(
  doc: Y.Doc,
  plan: CsvImportPlan,
  origin?: unknown,
  chunkBytes = CSV_IMPORT_CHUNK_BYTES,
): number {
  let updates = 0
  doc.transact(() => {
    const s = new Y.Map<unknown>()
    sheetsMap(doc).set(plan.sheetId, s)
    s.set('name', plan.name)
    s.set('order', plan.order)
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
    for (const [id, k] of plan.rows) rm.set(id, k)
    for (const [id, k] of plan.cols) cm.set(id, k)
  }, origin)
  updates++
  const write = (
    entries: readonly [string, unknown][],
    kv: () => { setMany(e: Iterable<readonly [string, unknown]>, o?: unknown): void },
  ) => {
    let batch: [string, unknown][] = []
    let bytes = 0
    const flush = () => {
      if (batch.length === 0) return
      const b = batch
      doc.transact(() => kv().setMany(b, origin), origin)
      updates++
      batch = []
      bytes = 0
    }
    for (const e of entries) {
      const size = sizeOf(e[0], e[1])
      if (bytes + size > chunkBytes) flush()
      batch.push(e)
      bytes += size
    }
    flush()
  }
  write(plan.cells, () => cellsKv(doc, plan.sheetId) as never)
  write(plan.formats, () => formatsKv(doc, plan.sheetId)! as never)
  return updates
}

/**
 * 取り込んだシートが、取り込んだ時のままか（取り消しの前に見る。TS-6 のレビュー1の必ず直す1）。行・列（数・順の印・消した印）、
 * セルと数の形（同じキーに同じ中身、ほかに無い）、書式、列の幅のどれかを、だれかが後から変えていたら false（取り消さない。
 * 「自分の操作の取り消しは、後からのほかの人の書き込みを残す」TS-5 の決め）。シートの名前・並びの位置は見ない（中身ではない）。
 */
export function isImportUntouched(doc: Y.Doc, plan: CsvImportPlan): boolean {
  const s = sheetsMap(doc).get(plan.sheetId)
  if (!(s instanceof Y.Map)) return false
  const rows = s.get('rows')
  const cols = s.get('cols')
  const rowsGone = s.get('rowsGone')
  const colsGone = s.get('colsGone')
  const widths = s.get('colWidths')
  if (!(rows instanceof Y.Map && cols instanceof Y.Map && rowsGone instanceof Y.Map && colsGone instanceof Y.Map))
    return false
  if (rowsGone.size > 0 || colsGone.size > 0 || (widths instanceof Y.Map && widths.size > 0)) return false
  if (rows.size !== plan.rows.length || cols.size !== plan.cols.length) return false
  for (const [id, k] of plan.rows) if (rows.get(id) !== k) return false
  for (const [id, k] of plan.cols) if (cols.get(id) !== k) return false
  const cells = cellsKv(doc, plan.sheetId)
  if (cells.size !== plan.cells.length) return false
  for (const [key, rec] of plan.cells) if (JSON.stringify(cells.get(key)) !== JSON.stringify(rec)) return false
  const formats = formatsKv(doc, plan.sheetId)
  if ((formats?.size ?? 0) !== plan.formats.length) return false
  for (const [key, code] of plan.formats) if (formats?.get(key) !== code) return false
  return (stylesKv(doc, plan.sheetId)?.size ?? 0) === 0
}
