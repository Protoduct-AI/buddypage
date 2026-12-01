// シートへのエージェントの書き込みの計画（TS-3。SPEC v07 6.3）。部屋（room.ts の `#editSheet`）が、await をはさまずに呼ぶ。
//
//   1. 依頼の形を確かめる（request.ts）。
//   2. 部屋の文書の写し（サーバー用のクライアント番号 `SHEET_SERVER_CLIENT`）の上で、操作を順に当てる。位置（A1）は、当てる時の
//      並びで ID に直す。**照らすのは、名指ししたものだけ**（書くセルの値・形の番号、位置を使うシートの行・列の並びの番号、
//      名前を変える・消すシートの並びの番号）。`base_version` より後に変わっていたら、全部を断る（`conflict`）。
//   3. 写しの差分を、1つの更新にする（部屋は、人の更新と同じ検査・上限・保存・配るを通す）。
//   4. 下見（承認の画面）: 「どのセルが、何から何に」と、行・列・シートの変化。承認に結びつける番号（単位の名前 → 番号）。
//
// 式は A1 の形で受けて、ID の形に直して持つ（`storeFormula`。検査の1つめ・断る関数と形）。指す先がシートの外なら、上限の内で
// 行・列を足してから直す（S20）。検査の2つめと3つめ（IronCalc）は、本体が部屋に頼む前に計算の Worker で掛ける（sheet-core.ts）。

import {
  type A1Book,
  type BookView,
  type Cell,
  type CellRecord,
  cellKey,
  cellsKv,
  crashMarkKey,
  crashMarksKv,
  type FormulaProblem,
  formatDateTime,
  formatsKv,
  growSheet,
  addSheet as yAddSheet,
  deleteAxis,
  deleteSheet as yDeleteSheet,
  insertAxis,
  interpretInput,
  isCellRecord,
  isFormulaCell,
  isSheetId,
  isValidTimezone,
  MAX_COLS,
  MAX_ROWS,
  MAX_SHEETS,
  type NumFmt,
  numFmtCode,
  parseCellKey,
  parseCrashMarkKey,
  parseNumFmtCode,
  parseStyleCode,
  parseValueText,
  patchStyles,
  readColWidths,
  setColumnWidths,
  stylesKv,
  applyStylePatch,
  styleCode,
  DEFAULT_COL_WIDTH,
  readBookView,
  renameSheet as yRenameSheet,
  renderFormula,
  setCells,
  setTimezone,
  type SheetView,
  sheetsGone,
  sheetsMap,
  storeFormula,
  DEFAULT_SHEET_COLS,
  DEFAULT_SHEET_ROWS,
} from '@app/sheet'
import * as Y from 'yjs'
import { ROOTS, SHEET_SERVER_CLIENT } from '../check'
import { sheetUnit } from '../content'
import {
  type AxisOp,
  type CellInput,
  cellName,
  endsWithOperator,
  type NewSheet,
  rangeName,
  readCreateSheets,
  readSheetOps,
  type SheetOp,
  type SheetProblem,
} from './request'
import type { StylePatch } from '@app/sheet'

export type RevOf = (unit: string) => number | null

export type SheetEditError = 'conflict' | 'invalid' | 'too_large' | 'not_found' | 'not_empty'

export type SheetChangeWhat =
  | 'value'
  | 'format'
  | 'style'
  | 'column_width'
  | 'insert_rows'
  | 'delete_rows'
  | 'insert_columns'
  | 'delete_columns'
  | 'add_sheet'
  | 'rename_sheet'
  | 'delete_sheet'
  | 'clear_marks'

/** 下見の1行（承認の画面に出す。文字は、人やエージェントが書いたもの）。 */
export interface SheetChangeRow {
  /** シートの名前（その操作の時の名前）。 */
  sheet: string
  what: SheetChangeWhat
  /** 値・形: `B2`・`A1:C3`。行: `3:4`。列: `C:D`。 */
  cell?: string
  /** 前（値は打った形の文字、形は形の文字、書式は書式の文字 `b;fg=red`、列の幅は px の数の文字。無ければ null）。 */
  before?: string | null
  after?: string | null
  /** 行・列・シートを消すときに、一緒に消える中身のあるセルの数。 */
  cells?: number
}

export interface SheetSummary {
  cells: number
  formats: number
  /** 書式（太字・色・そろえ）を変えたセルの数（TS-5）。 */
  styles: number
  /** 幅を変えた列の数（TS-5）。 */
  column_widths: number
  rows_inserted: number
  rows_deleted: number
  columns_inserted: number
  columns_deleted: number
  sheets_added: number
  sheets_renamed: number
  sheets_deleted: number
  marks_cleared: number
}

export const SUMMARY_KEYS: readonly (keyof SheetSummary)[] = [
  'cells',
  'formats',
  'styles',
  'column_widths',
  'rows_inserted',
  'rows_deleted',
  'columns_inserted',
  'columns_deleted',
  'sheets_added',
  'sheets_renamed',
  'sheets_deleted',
  'marks_cleared',
]

export const emptySummary = (): SheetSummary =>
  Object.fromEntries(SUMMARY_KEYS.map((k) => [k, 0])) as unknown as SheetSummary

export interface SheetOpResult {
  op: number
  /** シートの ID（足したシートは新しい ID）。 */
  sheet: string
  /** 書いた範囲（A1）。 */
  range?: string
  /** 書いたセルのうち、変わったセルの数。 */
  changed?: number
  /** 書くために足した行・列（S20）。 */
  grown?: { rows: number; cols: number }
  unchanged?: true
}

export type SheetPlan =
  | {
      ok: true
      /** 書く更新。変わるものが無ければ null。 */
      update: Uint8Array | null
      results: SheetOpResult[]
      changes: SheetChangeRow[]
      summary: SheetSummary
      /** 承認に結びつける単位（単位の名前の集まり。番号は部屋が今の番号を入れる）。 */
      bound: string[]
      /** 変わったシートの ID（出来事に入れる）。 */
      sheets: string[]
      warnings: string[]
    }
  | {
      ok: false
      status: number
      error: SheetEditError
      message: string
      fix: string
      problems: SheetProblem[]
    }

export interface PlanOptions {
  /** 部屋の今の番号（`base_version` の上限）。 */
  version: number
  revOf: RevOf
}

/** 式の問題の短い説明（道具の答え。英語）。 */
export const FORMULA_PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  not_formula: 'A formula starts with =.',
  too_long: 'The formula is too long.',
  unclosed_string: 'A " is not closed.',
  unclosed_sheet_name: "A sheet name's ' is not closed.",
  unclosed_paren: 'A parenthesis is not closed.',
  extra_close_paren: 'There are more closing parentheses than opening ones.',
  bracket: 'Square brackets (other workbooks, table references) are not supported.',
  sheet_without_ref: 'A sheet name is not followed by a reference.',
  bad_sheet_name: 'A sheet name has a character that is not allowed.',
  three_d: 'References across several sheets (Sheet1:Sheet3!A1) are not supported.',
  range_with_sheet: 'Write Sheet2!A1:B2, not Sheet2!A1:Sheet2!B2 or A1:Sheet2!B2.',
  r1c1: 'R1C1 references are not supported; use A1 references.',
  reserved_char: 'The formula has a character that is not allowed.',
  forbidden_function:
    'This function is not available (random numbers, INFO, INDIRECT, OFFSET and functions that read outside data).',
  illegal_token: 'The formula could not be read.',
  changed: 'The formula is not complete or not valid (the calculator would have to change it).',
  first_check: 'The formula could not be read.',
  trailing_operator: 'The formula ends with an operator, so it is not complete.',
  gives_error:
    'The formula cannot be read: it gives #ERROR! by itself (for example a missing operand, a wrong number of ' +
    'arguments, or ";" instead of ",").',
}

const REFUSED_CODES = new Set(['forbidden_function', 'bracket', 'three_d', 'range_with_sheet', 'r1c1'])

export const formulaProblems = (ps: readonly FormulaProblem[]) =>
  ps.map((p) => ({
    code: p.code,
    message: (FORMULA_PROBLEM_MESSAGES[p.code] ?? 'The formula is not valid.') + (p.detail ? ` (${p.detail})` : ''),
    ...(p.at !== undefined ? { at: p.at } : {}),
  }))

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly error: SheetEditError,
    readonly message: string,
    readonly fix: string,
    readonly problems: SheetProblem[],
  ) {
    super(message)
  }
}

const conflict = (problems: SheetProblem[]) =>
  new Refused(
    409,
    'conflict',
    'Part of the sheet you named changed after the version you read. Nothing was written.',
    'Read the sheet again (sheet_read) and send the request with the new "version" as "base_version".',
    problems,
  )

const invalid = (problems: SheetProblem[]) =>
  new Refused(
    422,
    'invalid',
    'The request does not apply to this sheet. Nothing was written.',
    'Fix the parts named in "problems" and send it again.',
    problems,
  )

/** 値のセルを、人が打つ形の文字にする（下見）。 */
export function inputText(
  view: BookView,
  sheetId: string,
  rec: CellRecord | undefined | null,
  fmtCode?: string | null,
): string | null {
  if (!rec) return null
  if (isFormulaCell(rec as Cell)) return renderFormula(view, sheetId, rec as Extract<Cell, { f: string }>)
  const v = (rec as { v: string | number | boolean }).v
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') {
    // 形で丸めた文字が、読み直して同じ数にならないとき（30.004 を 2 桁で「30.00」）は、正しい数を添える（レビュー 2往復めの
    // 確かめ: 丸めで、値の変化が承認の画面から隠れないように）。
    const shown = numberText(v, parseNumFmtCode(fmtCode))
    return parseValueText(shown)?.value === v ? shown : `${shown} (${String(v)})`
  }
  // 文字の値で、打つと数・日付・真偽・式に読まれる形（`30`、`2026/1/1`、`TRUE`、`=1`、`'x`）は、打つ形（先頭に `'`）で出す
  // （レビュー 2往復めの中2: 数の 30 を文字の '30 に替える書き込みが、下見で「30 → 30」に見えないように）。
  const read = interpretInput(v)
  return read.kind === 'value' && read.value === v ? v : `'${v}`
}

/**
 * 数を、数の形を当てて、人が打つ形の文字にする（下見。レビュー 1往復めの中: 形だけが変わる書き込み（30 → 3000%）が、
 * 承認の画面で「変わらない」に見えないように）。日付・時刻は当方の表示（numfmt.ts）、ほかは桁の区切りと小数の桁。
 */
export function numberText(v: number, f: NumFmt | null): string {
  if (!f || f.kind === 'general') return String(v)
  if (f.kind === 'date' || f.kind === 'time' || f.kind === 'datetime') return formatDateTime(v, f) ?? String(v)
  const d = f.decimals ?? 0
  const grouped = (n: number) =>
    Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  const sign = (n: number) => (n < 0 && grouped(n) !== grouped(0) ? '-' : '')
  if (f.kind === 'percent') {
    const n = v * 100
    return `${sign(n)}${Math.abs(n).toFixed(d)}%`
  }
  if (f.kind === 'currency') return `${sign(v)}¥${grouped(v)}`
  return `${sign(v)}${grouped(v)}`
}

export const formatText = (code: string | undefined | null): string | null => {
  if (!code) return null
  const f = parseNumFmtCode(code)
  return f ? numFmtCode(f) : null
}

/** 書く1つのセルの中身（null は空にする）。 */
type Planned =
  | { kind: 'empty' }
  | { kind: 'formula'; text: string }
  | { kind: 'value'; value: string | number | boolean; format?: NumFmt }

function plannedOf(x: CellInput): Planned {
  if (x === null || x === '') return { kind: 'empty' }
  if (typeof x === 'number') return { kind: 'value', value: x === 0 ? 0 : x }
  if (typeof x === 'boolean') return { kind: 'value', value: x }
  return interpretInput(x)
}

const stable = (v: unknown) => JSON.stringify(v)

/** 計画を立てる。`body` は `{ base_version, ops }` か `{ create: { sheets, timezone? } }`。 */
export function planSheetEdit(doc: Y.Doc, body: unknown, o: PlanOptions): SheetPlan {
  const b = (body ?? {}) as Record<string, unknown>
  let ops: SheetOp[]
  let base: number
  let timezone: string | undefined
  if (b.create !== undefined) {
    const c = b.create as Record<string, unknown> | null
    if (!c || typeof c !== 'object') return refusal(invalid([{ reason: 'bad_op', detail: '"create" is { sheets }.' }]))
    if (c.timezone !== undefined && !isValidTimezone(c.timezone))
      return refusal(
        invalid([{ reason: 'bad_op', detail: '"timezone" is an IANA time zone, for example "Asia/Tokyo".' }]),
      )
    timezone = c.timezone as string | undefined
    const shape = readCreateSheets(c.sheets)
    if ('problems' in shape) return refusal(shapeRefusal(shape.problems))
    // 部屋にシートが1枚でもあれば作らない（送り直し・承認の後に人が足していたとき、重ねて作らない）。
    if (doc.share.has(ROOTS.sheets) && sheetsMap(doc).size > 0)
      return refusal(
        new Refused(
          409,
          'not_empty',
          'The sheet already has content, so it was not filled again.',
          'Read it with sheet_read and change it with sheet_edit.',
          [{ reason: 'not_empty' }],
        ),
      )
    ops = createOps(shape.sheets)
    base = Number.POSITIVE_INFINITY
  } else {
    if (!Number.isSafeInteger(b.base_version) || (b.base_version as number) < 0)
      return refusal(invalid([{ reason: 'bad_op', detail: '"base_version" is the "version" from sheet_read.' }]))
    base = b.base_version as number
    if (base > o.version)
      return refusal(
        invalid([{ reason: 'bad_op', detail: `"base_version" ${base} is newer than the sheet (${o.version}).` }]),
      )
    const shape = readSheetOps(b.ops)
    if ('problems' in shape) return refusal(shapeRefusal(shape.problems))
    ops = shape.ops
  }
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
    scratch.clientID = SHEET_SERVER_CLIENT
    const before = Y.encodeStateVector(scratch)
    const run = new Run(doc, scratch, base, o.revOf)
    scratch.transact(() => {
      if (timezone !== undefined) setTimezone(scratch, timezone)
      for (const [i, op] of ops.entries()) run.apply(op, i)
    })
    if (run.problems.length)
      throw run.problems.every((p) => CONFLICT_REASONS.has(p.reason)) ? conflict(run.problems) : invalid(run.problems)
    const update = Y.encodeStateAsUpdate(scratch, before)
    const decoded = Y.decodeUpdate(update)
    const empty = decoded.structs.length === 0 && decoded.ds.clients.size === 0
    return {
      ok: true,
      update: empty ? null : update,
      results: run.results,
      changes: run.changes,
      summary: run.summary,
      bound: [...run.bound],
      sheets: [...run.touched],
      warnings: run.warnings,
    }
  } catch (e) {
    if (e instanceof Refused) return refusal(e)
    throw e
  } finally {
    scratch.destroy()
  }
}

const CONFLICT_REASONS = new Set([
  'cell_changed',
  'format_changed',
  'rows_changed',
  'columns_changed',
  'sheets_changed',
  'sheet_changed',
])

function refusal(e: Refused): Extract<SheetPlan, { ok: false }> {
  return {
    ok: false,
    status: e.status,
    error: e.error,
    message: e.message,
    fix: e.fix,
    problems: e.problems.slice(0, 50),
  }
}

function shapeRefusal(problems: SheetProblem[]): Refused {
  const big = problems.some(
    (p) =>
      p.reason === 'too_many_cells' ||
      p.reason === 'too_long' ||
      p.reason === 'too_many_ops' ||
      p.reason === 'too_many_sheets',
  )
  if (big)
    return new Refused(
      413,
      'too_large',
      'The request is too large. Nothing was written.',
      'Split it into several smaller requests.',
      problems,
    )
  return invalid(problems)
}

function createOps(sheets: readonly NewSheet[]): SheetOp[] {
  const ops: SheetOp[] = []
  for (const s of sheets) {
    const h = s.values.length
    const w = s.values[0]?.length ?? 0
    ops.push({
      op: 'add_sheet',
      name: s.name,
      rows: Math.max(DEFAULT_SHEET_ROWS, h),
      cols: Math.max(DEFAULT_SHEET_COLS, w),
    })
    if (h > 0 && w > 0) ops.push({ op: 'set_cells', sheet: s.name, at: { row: 0, col: 0 }, values: s.values })
  }
  return ops
}

/** 操作を順に当てる（写しの上）。問題は `problems` に集め、最後にまとめて断る。 */
class Run {
  readonly problems: SheetProblem[] = []
  readonly results: SheetOpResult[] = []
  readonly changes: SheetChangeRow[] = []
  readonly summary = emptySummary()
  readonly bound = new Set<string>()
  readonly touched = new Set<string>()
  readonly warnings: string[] = []
  /** 依頼の前からあったシート（番号を照らす）。依頼の中で足したシートは照らさない。 */
  readonly #original: Set<string>
  /** 並びを照らしたシート。 */
  readonly #axisChecked = new Set<string>()

  constructor(
    readonly doc: Y.Doc,
    readonly scratch: Y.Doc,
    readonly base: number,
    readonly revOf: RevOf,
  ) {
    this.#original = new Set(doc.share.has(ROOTS.sheets) ? sheetsMap(doc).keys() : [])
  }

  rev(unit: string): number {
    return this.revOf(unit) ?? 0
  }

  view(): BookView {
    return readBookView(this.scratch)
  }

  /** `sheet` の指すシート（ID か名前。無ければ最初のシート）。 */
  sheetOf(name: string | undefined, at: number): SheetView | null {
    const view = this.view()
    if (name === undefined) {
      const first = view.sheets[0]
      if (!first)
        this.problems.push({
          op: at,
          reason: 'sheet_not_found',
          detail: 'The sheet has no sheets: add one with add_sheet.',
        })
      return first ?? null
    }
    if (isSheetId(name)) {
      const s = view.byId.get(name)
      if (s) return s
    }
    const exact = view.sheets.find((s) => s.storedName === name || s.name === name)
    if (exact) return exact
    const loose = view.byName.get(name.toUpperCase())
    if (loose) return loose
    this.problems.push({
      op: at,
      sheet: name,
      reason: 'sheet_not_found',
      detail: `No live sheet is named "${name}". Sheets: ${view.sheets.map((s) => s.name).join(', ') || '(none)'}.`,
    })
    return null
  }

  /** 位置を使う操作の前に、そのシートの行・列の並びが、読んだ後に変わっていないかを見る（1つのシートに1回）。 */
  checkAxes(sv: SheetView, at: number): void {
    if (!this.#original.has(sv.id)) return
    for (const axis of ['rows', 'cols'] as const) {
      const unit = sheetUnit.axis(sv.id, axis)
      this.bound.add(unit)
      if (this.#axisChecked.has(unit)) continue
      this.#axisChecked.add(unit)
      if (this.rev(unit) > this.base)
        this.problems.push({
          op: at,
          sheet: sv.name,
          reason: axis === 'rows' ? 'rows_changed' : 'columns_changed',
          detail: `Rows or columns of "${sv.name}" were inserted, deleted, moved or added after the version you read, so cell positions may have shifted.`,
        })
    }
  }

  /** 前からあったセルの単位の番号を照らし、結びつける。 */
  checkUnit(unit: string, at: number, problem: () => SheetProblem): void {
    this.bound.add(unit)
    if (this.rev(unit) > this.base) this.problems.push({ op: at, ...problem() })
  }

  apply(op: SheetOp, at: number): void {
    switch (op.op) {
      case 'set_cells':
        this.setCells(op, at)
        return
      case 'set_format':
        if (op.format) this.setFormat({ ...op, format: op.format }, at)
        if (op.style) this.setStyle({ ...op, style: op.style }, at)
        return
      case 'set_column_width':
        this.setColumnWidth(op, at)
        return
      case 'insert_rows':
      case 'insert_columns':
        this.insert(op, at)
        return
      case 'delete_rows':
      case 'delete_columns':
        this.remove(op, at)
        return
      case 'add_sheet':
        this.addSheet(op, at)
        return
      case 'rename_sheet':
        this.renameSheet(op, at)
        return
      case 'delete_sheet':
        this.deleteSheet(op, at)
        return
      case 'clear_marks':
        this.clearMarks(op, at)
        return
    }
  }

  setCells(op: Extract<SheetOp, { op: 'set_cells' }>, at: number): void {
    const sv0 = this.sheetOf(op.sheet, at)
    if (!sv0) return
    const sid = sv0.id
    this.checkAxes(sv0, at)
    const h = op.values.length
    const w = op.values[0].length
    const planned = op.values.map((row) => row.map(plannedOf))
    // 書くセルがシートの外なら、上限の内で、行・列を足す（S20。上限は request.ts で見た）。
    const startRows = sv0.rows.live.length
    const startCols = sv0.cols.live.length
    const grownOthers = new Map<string, { rows: number; cols: number }>()
    const grow = (sheetId: string, rows: number, cols: number) => {
      const sv = this.view().byId.get(sheetId)
      if (!sv) return
      if (rows > sv.rows.live.length || cols > sv.cols.live.length) {
        if (sheetId !== sid && !grownOthers.has(sheetId))
          grownOthers.set(sheetId, { rows: sv.rows.live.length, cols: sv.cols.live.length })
        growSheet(this.scratch, sheetId, Math.max(rows, sv.rows.live.length), Math.max(cols, sv.cols.live.length))
        this.touched.add(sheetId)
      }
    }
    grow(sid, op.at.row + h, op.at.col + w)
    // 式を ID の形に直す（指す先が外なら、足してから、もう一度）。
    const stored = new Map<string, CellRecord>()
    let bad = false
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const p = planned[r][c]
        if (p.kind !== 'formula') continue
        const name = cellName(op.at.row + r, op.at.col + c)
        if (endsWithOperator(p.text)) {
          this.problems.push({
            op: at,
            sheet: sv0.name,
            cell: name,
            reason: 'formula_incomplete',
            problems: formulaProblems([{ code: 'trailing_operator' as never }]),
          })
          bad = true
          continue
        }
        let result = storeFormula(this.view(), sid, p.text)
        for (let tries = 0; !result.ok && result.error.code === 'needs_growth' && tries < 4; tries++) {
          for (const g of result.error.grow) grow(g.sheetId, g.rows, g.cols)
          result = storeFormula(this.view(), sid, p.text)
        }
        if (!result.ok) {
          bad = true
          const e = result.error
          if (e.code === 'formula')
            this.problems.push({
              op: at,
              sheet: sv0.name,
              cell: name,
              reason: e.problems.some((x) => REFUSED_CODES.has(x.code)) ? 'formula_refused' : 'formula_invalid',
              problems: formulaProblems(e.problems),
            })
          else
            this.problems.push({
              op: at,
              sheet: sv0.name,
              cell: name,
              reason: e.code === 'unknown_sheet' ? 'sheet_not_found' : 'ref_out_of_range',
              detail:
                e.code === 'unknown_sheet'
                  ? `The formula names a sheet that does not exist ("${e.detail}").`
                  : e.code === 'ref_out_of_range'
                    ? e.detail
                    : e.code === 'too_many_refs'
                      ? 'The formula has too many references.'
                      : 'The formula points outside the sheet limits.',
            })
          continue
        }
        stored.set(`${r}:${c}`, result.cell)
      }
    }
    if (bad) return
    const view = this.view()
    const sv = view.byId.get(sid)!
    const kv = cellsKv(this.scratch, sid)
    const fk = formatsKv(this.scratch, sid)
    const writes: { row: number; col: number; cell?: Cell | null; numFmt?: NumFmt | null }[] = []
    let changed = 0
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const row = op.at.row + r
        const col = op.at.col + c
        const rowId = sv.rows.live[row]
        const colId = sv.cols.live[col]
        const key = cellKey(rowId, colId)
        const name = cellName(row, col)
        if (this.#original.has(sid) && row < startRows && col < startCols) {
          this.checkUnit(sheetUnit.cell(sid, key), at, () => ({
            sheet: sv.name,
            cell: name,
            reason: 'cell_changed',
            detail: 'This cell was changed after the version you read.',
          }))
        }
        const p = planned[r][c]
        const prev = kv.get(key)
        const prevRec = prev !== undefined && isCellRecord(prev) ? prev : undefined
        let next: CellRecord | null
        let fmt: NumFmt | undefined
        if (p.kind === 'empty') next = null
        else if (p.kind === 'formula') next = stored.get(`${r}:${c}`)!
        else {
          next = { v: p.value }
          fmt = p.format
        }
        const prevFmt = fk?.get(key)
        const sameValue =
          next === null ? prevRec === undefined : prevRec !== undefined && stable(prevRec) === stable(next)
        const sameFmt = fmt === undefined || prevFmt === numFmtCode(fmt)
        if (fmt !== undefined && this.#original.has(sid) && row < startRows && col < startCols)
          this.checkUnit(sheetUnit.format(sid, key), at, () => ({
            sheet: sv.name,
            cell: name,
            reason: 'format_changed',
            detail: 'The number format of this cell was changed after the version you read.',
          }))
        if (sameValue && sameFmt) continue
        changed++
        writes.push({
          row,
          col,
          ...(sameValue ? {} : { cell: next as Cell | null }),
          ...(fmt !== undefined && !sameFmt ? { numFmt: fmt } : {}),
        })
        this.changes.push({
          sheet: sv.name,
          what: 'value',
          cell: name,
          before: inputText(view, sid, prevRec, prevFmt),
          after:
            next === null
              ? null
              : p.kind === 'formula'
                ? renderFormula(view, sid, next as never)
                : inputText(view, sid, next, fmt !== undefined ? numFmtCode(fmt) : prevFmt),
        })
      }
    }
    if (writes.length) {
      setCells(this.scratch, sid, writes)
      this.touched.add(sid)
    }
    this.summary.cells += changed
    const grownRows = sv.rows.live.length - startRows
    const grownCols = sv.cols.live.length - startCols
    // 書くために足した行・列も、下見に出す（レビュー 1往復めの軽2）。式の指す先のために、ほかのシートに足した分は、
    // そのシートの行として、下の `growChanges` が出す。
    this.growChanges(sid, startRows, startCols)
    for (const [other, start] of grownOthers) this.growChanges(other, start.rows, start.cols)
    this.results.push({
      op: at,
      sheet: sid,
      range: rangeName({ top: op.at.row, left: op.at.col, bottom: op.at.row + h - 1, right: op.at.col + w - 1 }),
      changed,
      ...(grownRows > 0 || grownCols > 0
        ? { grown: { rows: Math.max(0, grownRows), cols: Math.max(0, grownCols) } }
        : {}),
      ...(changed === 0 ? { unchanged: true as const } : {}),
    })
  }

  /** シートを足した分（S20）を、下見の行にする。数は要約の行・列の「入れる」に入れる。 */
  growChanges(sid: string, startRows: number, startCols: number): void {
    const sv = this.view().byId.get(sid)
    if (!sv) return
    const rows = sv.rows.live.length - startRows
    const cols = sv.cols.live.length - startCols
    if (rows > 0) {
      this.changes.push({ sheet: sv.name, what: 'insert_rows', cell: axisName(true, startRows, rows) })
      this.summary.rows_inserted += rows
    }
    if (cols > 0) {
      this.changes.push({ sheet: sv.name, what: 'insert_columns', cell: axisName(false, startCols, cols) })
      this.summary.columns_inserted += cols
    }
  }

  setFormat(op: Extract<SheetOp, { op: 'set_format' }> & { format: NumFmt }, at: number): void {
    const sv0 = this.sheetOf(op.sheet, at)
    if (!sv0) return
    const sid = sv0.id
    this.checkAxes(sv0, at)
    const startRows = sv0.rows.live.length
    const startCols = sv0.cols.live.length
    const r = op.range
    if (r.bottom + 1 > startRows || r.right + 1 > startCols) {
      growSheet(this.scratch, sid, Math.max(startRows, r.bottom + 1), Math.max(startCols, r.right + 1))
      this.touched.add(sid)
      this.growChanges(sid, startRows, startCols)
    }
    const sv = this.view().byId.get(sid)!
    const fk = formatsKv(this.scratch, sid)
    const code = numFmtCode(op.format)
    const general = op.format.kind === 'general'
    const writes: { row: number; col: number; numFmt: NumFmt | null }[] = []
    const befores = new Set<string | null>()
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const key = cellKey(sv.rows.live[row], sv.cols.live[col])
        if (this.#original.has(sid) && row < startRows && col < startCols)
          this.checkUnit(sheetUnit.format(sid, key), at, () => ({
            sheet: sv.name,
            cell: cellName(row, col),
            reason: 'format_changed',
            detail: 'The number format of this cell was changed after the version you read.',
          }))
        const prev = fk?.get(key)
        befores.add(formatText(prev))
        if (general ? prev === undefined : prev === code) continue
        writes.push({ row, col, numFmt: general ? null : op.format })
      }
    }
    if (writes.length) {
      setCells(this.scratch, sid, writes)
      this.touched.add(sid)
      this.changes.push({
        sheet: sv.name,
        what: 'format',
        cell: rangeName(r),
        before: befores.size === 1 ? [...befores][0] : null,
        after: general ? null : code,
      })
    }
    this.summary.formats += writes.length
    this.results.push({
      op: at,
      sheet: sid,
      range: rangeName(r),
      changed: writes.length,
      ...(writes.length === 0 ? { unchanged: true as const } : {}),
    })
  }

  /** 書式（太字・斜体・色・そろえ。TS-5）。ほかの項目は、セルごとの今の書式のまま。 */
  setStyle(op: Extract<SheetOp, { op: 'set_format' }> & { style: StylePatch }, at: number): void {
    const sv0 = this.sheetOf(op.sheet, at)
    if (!sv0) return
    const sid = sv0.id
    this.checkAxes(sv0, at)
    const startRows = sv0.rows.live.length
    const startCols = sv0.cols.live.length
    const r = op.range
    if (r.bottom + 1 > startRows || r.right + 1 > startCols) {
      growSheet(this.scratch, sid, Math.max(startRows, r.bottom + 1), Math.max(startCols, r.right + 1))
      this.touched.add(sid)
      this.growChanges(sid, startRows, startCols)
    }
    const sv = this.view().byId.get(sid)!
    const sk = stylesKv(this.scratch, sid)
    const cells: { row: number; col: number }[] = []
    const befores = new Set<string | null>()
    const afters = new Set<string | null>()
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const key = cellKey(sv.rows.live[row], sv.cols.live[col])
        if (this.#original.has(sid) && row < startRows && col < startCols)
          this.checkUnit(sheetUnit.style(sid, key), at, () => ({
            sheet: sv.name,
            cell: cellName(row, col),
            reason: 'format_changed',
            detail: 'The style (bold, colour, alignment) of this cell was changed after the version you read.',
          }))
        const prev = sk?.get(key)
        const next = styleCode(applyStylePatch(parseStyleCode(prev), op.style))
        befores.add(prev ?? null)
        afters.add(next || null)
        if ((prev ?? '') === next) continue
        cells.push({ row, col })
      }
    }
    if (cells.length) {
      patchStyles(this.scratch, sid, cells, op.style)
      this.touched.add(sid)
      this.changes.push({
        sheet: sv.name,
        what: 'style',
        cell: rangeName(r),
        before: befores.size === 1 ? [...befores][0] : null,
        after: afters.size === 1 ? [...afters][0] : null,
      })
    }
    this.summary.styles += cells.length
    this.results.push({
      op: at,
      sheet: sid,
      range: rangeName(r),
      changed: cells.length,
      ...(cells.length === 0 ? { unchanged: true as const } : {}),
    })
  }

  /** 列の幅（TS-5）。位置は列の並びの番号で照らす（checkAxes）。 */
  setColumnWidth(op: Extract<SheetOp, { op: 'set_column_width' }>, at: number): void {
    const sv0 = this.sheetOf(op.sheet, at)
    if (!sv0) return
    const sid = sv0.id
    this.checkAxes(sv0, at)
    const startRows = sv0.rows.live.length
    const startCols = sv0.cols.live.length
    if (op.right + 1 > startCols) {
      growSheet(this.scratch, sid, startRows, op.right + 1)
      this.touched.add(sid)
      this.growChanges(sid, startRows, startCols)
    }
    const sv = this.view().byId.get(sid)!
    const now = readColWidths(this.scratch, sid)
    const writes: { col: number; width: number | null }[] = []
    const befores = new Set<number>()
    for (let col = op.left; col <= op.right; col++) {
      const prev = now.get(sv.cols.live[col]!)
      befores.add(prev ?? DEFAULT_COL_WIDTH)
      if ((prev ?? null) === op.width) continue
      writes.push({ col, width: op.width })
    }
    const name = axisName(false, op.left, op.right - op.left + 1)
    if (writes.length) {
      setColumnWidths(this.scratch, sid, writes)
      this.touched.add(sid)
      this.changes.push({
        sheet: sv.name,
        what: 'column_width',
        cell: name,
        before: befores.size === 1 ? String([...befores][0]) : null,
        after: String(op.width ?? DEFAULT_COL_WIDTH),
      })
    }
    this.summary.column_widths += writes.length
    this.results.push({
      op: at,
      sheet: sid,
      range: name,
      changed: writes.length,
      ...(writes.length === 0 ? { unchanged: true as const } : {}),
    })
  }

  insert(op: AxisOp, at: number): void {
    const sv = this.sheetOf(op.sheet, at)
    if (!sv) return
    this.checkAxes(sv, at)
    const rows = op.op === 'insert_rows'
    const ax = rows ? sv.rows : sv.cols
    const max = rows ? MAX_ROWS : MAX_COLS
    if (op.at > ax.live.length) {
      this.problems.push({
        op: at,
        sheet: sv.name,
        reason: 'bad_range',
        detail: `"${sv.name}" has ${ax.live.length} ${rows ? 'rows' : 'columns'}; "at" is 1 to ${ax.live.length + 1}.`,
      })
      return
    }
    if (ax.live.length + op.count > max) {
      this.problems.push({
        op: at,
        sheet: sv.name,
        reason: 'ref_out_of_range',
        detail: `A sheet has up to ${max} ${rows ? 'rows' : 'columns'}.`,
      })
      return
    }
    insertAxis(this.scratch, sv.id, rows ? 'rows' : 'cols', op.at, op.count)
    this.touched.add(sv.id)
    if (rows) this.summary.rows_inserted += op.count
    else this.summary.columns_inserted += op.count
    this.changes.push({ sheet: sv.name, what: op.op, cell: axisName(rows, op.at, op.count) })
    this.results.push({ op: at, sheet: sv.id, range: axisName(rows, op.at, op.count) })
  }

  remove(op: AxisOp, at: number): void {
    const sv = this.sheetOf(op.sheet, at)
    if (!sv) return
    this.checkAxes(sv, at)
    const rows = op.op === 'delete_rows'
    const ax = rows ? sv.rows : sv.cols
    if (op.at + op.count > ax.live.length) {
      this.problems.push({
        op: at,
        sheet: sv.name,
        reason: 'bad_range',
        detail: `"${sv.name}" has ${ax.live.length} ${rows ? 'rows' : 'columns'}.`,
      })
      return
    }
    if (op.count >= ax.live.length) {
      this.problems.push({
        op: at,
        sheet: sv.name,
        reason: 'bad_range',
        detail: `A sheet keeps at least one ${rows ? 'row' : 'column'}.`,
      })
      return
    }
    const ids = new Set(ax.live.slice(op.at, op.at + op.count))
    // 消える行・列の中のセルが、読んだ後に変わっていたら断る（人が打ったばかりの中身を、知らずに消さない）。
    const kv = cellsKv(this.scratch, sv.id)
    let lost = 0
    for (const key of kv.keys()) {
      const k = parseCellKey(key)
      if (!k || !ids.has(rows ? k.rowId : k.colId)) continue
      const live = sv.rows.index.has(k.rowId) && sv.cols.index.has(k.colId)
      if (!live) continue
      lost++
      if (this.#original.has(sv.id))
        this.checkUnit(sheetUnit.cell(sv.id, key), at, () => ({
          sheet: sv.name,
          cell: cellName(sv.rows.index.get(k.rowId)!, sv.cols.index.get(k.colId)!),
          reason: 'cell_changed',
          detail: 'A cell in the rows or columns to delete was changed after the version you read.',
        }))
    }
    deleteAxis(this.scratch, sv.id, rows ? 'rows' : 'cols', op.at, op.count)
    this.touched.add(sv.id)
    if (rows) this.summary.rows_deleted += op.count
    else this.summary.columns_deleted += op.count
    this.changes.push({ sheet: sv.name, what: op.op, cell: axisName(rows, op.at, op.count), cells: lost })
    this.results.push({ op: at, sheet: sv.id, range: axisName(rows, op.at, op.count) })
  }

  addSheet(op: Extract<SheetOp, { op: 'add_sheet' }>, at: number): void {
    const view = this.view()
    if (view.sheets.length >= MAX_SHEETS) {
      this.problems.push({
        op: at,
        reason: 'too_many_sheets',
        detail: `A sheet file holds up to ${MAX_SHEETS} sheets.`,
      })
      return
    }
    if (view.sheets.some((s) => s.storedName.toUpperCase() === op.name.toUpperCase())) {
      this.problems.push({
        op: at,
        sheet: op.name,
        reason: 'name_taken',
        detail: `A sheet is already named "${op.name}".`,
      })
      return
    }
    const id = yAddSheet(this.scratch, op.name, op.rows ?? DEFAULT_SHEET_ROWS, op.cols ?? DEFAULT_SHEET_COLS)
    this.touched.add(id)
    this.summary.sheets_added++
    this.changes.push({ sheet: op.name, what: 'add_sheet', after: op.name })
    this.results.push({ op: at, sheet: id })
  }

  checkSheets(sv: SheetView, at: number): void {
    if (!this.#original.has(sv.id)) return
    this.checkUnit(sheetUnit.sheets, at, () => ({
      sheet: sv.name,
      reason: 'sheets_changed',
      detail: 'Sheets were added, renamed, moved or deleted after the version you read.',
    }))
  }

  renameSheet(op: Extract<SheetOp, { op: 'rename_sheet' }>, at: number): void {
    const sv = this.sheetOf(op.sheet, at)
    if (!sv) return
    this.checkSheets(sv, at)
    if (sv.storedName === op.name) {
      this.results.push({ op: at, sheet: sv.id, unchanged: true })
      return
    }
    if (this.view().sheets.some((s) => s.id !== sv.id && s.storedName.toUpperCase() === op.name.toUpperCase())) {
      this.problems.push({
        op: at,
        sheet: op.name,
        reason: 'name_taken',
        detail: `A sheet is already named "${op.name}".`,
      })
      return
    }
    yRenameSheet(this.scratch, sv.id, op.name)
    this.touched.add(sv.id)
    this.summary.sheets_renamed++
    this.changes.push({ sheet: sv.name, what: 'rename_sheet', before: sv.storedName, after: op.name })
    this.results.push({ op: at, sheet: sv.id })
  }

  deleteSheet(op: Extract<SheetOp, { op: 'delete_sheet' }>, at: number): void {
    const sv = this.sheetOf(op.sheet, at)
    if (!sv) return
    if (this.view().sheets.length <= 1) {
      this.problems.push({ op: at, sheet: sv.name, reason: 'last_sheet', detail: 'The last sheet cannot be deleted.' })
      return
    }
    this.checkSheets(sv, at)
    let lost = 0
    for (const key of cellsKv(this.scratch, sv.id).keys()) {
      const k = parseCellKey(key)
      if (!k || !sv.rows.index.has(k.rowId) || !sv.cols.index.has(k.colId)) continue
      lost++
      if (this.#original.has(sv.id))
        this.checkUnit(sheetUnit.cell(sv.id, key), at, () => ({
          sheet: sv.name,
          cell: cellName(sv.rows.index.get(k.rowId)!, sv.cols.index.get(k.colId)!),
          reason: 'sheet_changed',
          detail: 'A cell of this sheet was changed after the version you read.',
        }))
    }
    yDeleteSheet(this.scratch, sv.id)
    this.touched.add(sv.id)
    this.summary.sheets_deleted++
    this.changes.push({ sheet: sv.name, what: 'delete_sheet', before: sv.storedName, cells: lost })
    this.results.push({ op: at, sheet: sv.id })
  }

  clearMarks(op: Extract<SheetOp, { op: 'clear_marks' }>, at: number): void {
    const sv = this.sheetOf(op.sheet, at)
    if (!sv) return
    if (op.range) this.checkAxes(sv, at)
    if (!this.scratch.share.has(ROOTS.marks)) {
      this.results.push({ op: at, sheet: sv.id, unchanged: true })
      return
    }
    const kv = crashMarksKv(this.scratch)
    const drop: string[] = []
    for (const key of kv.keys()) {
      const k = parseCrashMarkKey(key)
      if (!k || k.sheetId !== sv.id) continue
      if (op.range) {
        const row = sv.rows.index.get(k.rowId)
        const col = sv.cols.index.get(k.colId)
        const r = op.range
        if (row === undefined || col === undefined || row < r.top || row > r.bottom || col < r.left || col > r.right)
          continue
      }
      drop.push(key)
    }
    if (drop.length) {
      kv.deleteMany(drop)
      this.touched.add(sv.id)
      this.changes.push({
        sheet: sv.name,
        what: 'clear_marks',
        ...(op.range ? { cell: rangeName(op.range) } : {}),
        cells: drop.length,
      })
    }
    this.summary.marks_cleared += drop.length
    this.results.push({
      op: at,
      sheet: sv.id,
      changed: drop.length,
      ...(drop.length === 0 ? { unchanged: true as const } : {}),
    })
  }
}

const axisName = (rows: boolean, at: number, count: number) =>
  rows
    ? `${at + 1}:${at + count}`
    : `${cellName(0, at).replace(/\d+$/, '')}:${cellName(0, at + count - 1).replace(/\d+$/, '')}`

// ---------------------------------------------------------------- 承認の結びつけ

/** 結びつける単位と、今の番号（承認に保存する）。 */
export function boundSheetRevs(units: readonly string[], revOf: RevOf): Record<string, number> {
  const out: Record<string, number> = {}
  for (const u of units) out[u] = revOf(u) ?? 0
  return out
}

/** 承認に結びつけた単位のうち、番号が変わったもの（実行の直前に部屋が見る）。 */
export function staleSheetUnits(expect: readonly [string, number][], revOf: RevOf): string[] {
  const out: string[] = []
  for (const [unit, rev] of expect) if ((revOf(unit) ?? 0) !== rev) out.push(unit)
  return out
}

/** 単位の名前の形（承認に保存した結びつけを読むとき）。 */
export const SHEET_UNIT_RE =
  /^(?:cell|fmt|sty):s[0-9A-Za-z]{8}:r[0-9A-Za-z]{8}:c[0-9A-Za-z]{8}$|^(?:rows|cols):s[0-9A-Za-z]{8}$|^sheets$|^book$/

// ---------------------------------------------------------------- 計算できない式の印（本体が見つけたもの）

export interface MarkCandidate {
  cell: string
  mark: string
}

/**
 * 本体（sheet_read の計算。S24）が見つけた「計算できない式」の印を書く更新。今の式と指紋が同じセルだけ（読んだ後に書き換わった
 * 式には付けない）、印の数の上限（200）まで。もう同じ印があれば書かない。書くものが無ければ null。
 */
export function sheetMarksUpdate(
  doc: Y.Doc,
  book: Pick<A1Book, 'sheets'>,
  candidates: readonly MarkCandidate[],
  now: number,
  max: number,
): Uint8Array | null {
  const live = new Map<string, string>()
  for (const s of book.sheets) for (const c of s.cells) if (c.id && c.mark) live.set(c.id, c.mark)
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
    scratch.clientID = SHEET_SERVER_CLIENT
    const before = Y.encodeStateVector(scratch)
    const kv = crashMarksKv(scratch)
    const gone = sheetsGone(scratch)
    let count = kv.liveCount()
    const puts: [string, { mark: string; by: 'server'; at: number }][] = []
    for (const c of candidates) {
      const k = parseCrashMarkKey(c.cell)
      if (!k || gone.get(k.sheetId) === true || live.get(c.cell) !== c.mark) continue
      const prev = kv.get(c.cell) as { mark?: string } | undefined
      if (prev?.mark === c.mark) continue
      if (!prev && count >= max) break
      if (!prev) count++
      puts.push([crashMarkKey(k.sheetId, k.rowId, k.colId), { mark: c.mark, by: 'server', at: now }])
    }
    if (puts.length === 0) return null
    kv.setMany(puts)
    return Y.encodeStateAsUpdate(scratch, before)
  } finally {
    scratch.destroy()
  }
}
