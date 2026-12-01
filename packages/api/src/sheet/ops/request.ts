// シートの道具の依頼の形を確かめる所（TS-3。SPEC v07 6.3）。部屋（plan.ts）と本体（mcp/tools/sheet-core.ts）の両方が使う。
// 形の誤りは、書く前に、どの操作のどこかと理由を返して断る（全部成功か全部失敗）。
//
// 位置は A1 の形（`B3`、`A1:C4`）。行は 1 始まりの番号、列は文字（`C`）か 1 始まりの番号。どれも「読んだ時の並び」で、
// 部屋は書く直前の並びで ID に直す（並びが読んだ後に変わっていたら、断る。plan.ts）。

import {
  colToNumber,
  isValidSheetName,
  MAX_CELL_CHARS,
  MAX_COLS,
  MAX_DECIMALS,
  MAX_ROWS,
  MAX_SHEETS,
  type NumFmt,
  type NumFmtKind,
  numberToCol,
  H_ALIGNS,
  isColWidth,
  isEmptyStylePatch,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  SHEET_COLORS,
  type StylePatch,
  USER_NUM_FMT_KINDS,
} from '@app/sheet'

/** 1つの依頼の操作の数の上限。 */
export const SHEET_EDIT_MAX_OPS = 100
/** 1つの依頼で書くセルの数の上限（set_cells と set_format の合計）。 */
export const SHEET_EDIT_MAX_CELLS = 10_000
/** 1つの依頼の文字の合計の上限（セルの文字の合計）。 */
export const SHEET_EDIT_MAX_CHARS = 500_000
/** 1回で入れる・消す行・列の数の上限。 */
export const SHEET_AXIS_MAX_COUNT = 1_000

export type CellInput = string | number | boolean | null

export interface CellAddr {
  /** 0 始まり。 */
  row: number
  col: number
}

export interface RangeAddr {
  /** 0 始まり、両端を含む。 */
  top: number
  left: number
  bottom: number
  right: number
}

export type SheetOp =
  | { op: 'set_cells'; sheet?: string; at: CellAddr; values: CellInput[][] }
  | { op: 'set_format'; sheet?: string; range: RangeAddr; format?: NumFmt; style?: StylePatch }
  | { op: 'set_column_width'; sheet?: string; left: number; right: number; width: number | null }
  | AxisOp
  | { op: 'add_sheet'; name: string; rows?: number; cols?: number }
  | { op: 'rename_sheet'; sheet: string; name: string }
  | { op: 'delete_sheet'; sheet: string }
  | { op: 'clear_marks'; sheet?: string; range?: RangeAddr }

export interface AxisOp {
  op: 'insert_rows' | 'delete_rows' | 'insert_columns' | 'delete_columns'
  sheet?: string
  /** 0 始まり（入れる: その前に。消す: そこから）。 */
  at: number
  count: number
}

export interface NewSheet {
  name: string
  values: CellInput[][]
}

/** 断る理由（`problems[].reason`）。 */
export type SheetReason =
  | 'bad_op'
  | 'bad_range'
  | 'bad_values'
  | 'too_long'
  | 'too_many_cells'
  | 'too_many_ops'
  | 'bad_format'
  | 'bad_name'
  | 'name_taken'
  | 'too_many_sheets'
  | 'sheet_not_found'
  | 'last_sheet'
  | 'ref_out_of_range'
  | 'formula_invalid'
  | 'formula_incomplete'
  | 'formula_refused'
  | 'cell_changed'
  | 'format_changed'
  | 'rows_changed'
  | 'columns_changed'
  | 'sheets_changed'
  | 'sheet_changed'
  | 'not_empty'

export interface SheetProblem {
  /** 何番めの操作（0 始まり）。作るときはシートの位置。 */
  op?: number
  sheet?: string
  /** A1 のセル（分かるとき）。 */
  cell?: string
  reason: SheetReason
  detail?: string
  /** 式の問題（`formula_invalid`）。 */
  problems?: { code: string; message?: string; at?: number }[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const CELL_RE = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})$/

/** A1 のセル（`B3`）を読む。シートの上限（1万行・200 列）を越えるものも、ここでは読む（上限は呼ぶ側）。 */
export function parseCell(text: string): CellAddr | null {
  const m = CELL_RE.exec(text.trim())
  if (!m) return null
  const col = colToNumber(m[1].toUpperCase()) - 1
  const row = Number(m[2]) - 1
  return { row, col }
}

/** 列の範囲（`B`、`B:D`）を読む（0 始まり、両端を含む）。 */
export function parseColumns(text: string): { left: number; right: number } | null {
  const parts = text.trim().split(':')
  if (parts.length > 2) return null
  const nums = parts.map((p) => (/^[A-Za-z]{1,3}$/.test(p.trim()) ? colToNumber(p.trim().toUpperCase()) - 1 : -1))
  if (nums.some((n) => n < 0)) return null
  const a = nums[0]!
  const b = nums[1] ?? a
  return { left: Math.min(a, b), right: Math.max(a, b) }
}

/** A1 の範囲（`A1:C4`、1つのセル `B3` も）を読む。端の順はそろえる。 */
export function parseRange(text: string): RangeAddr | null {
  const parts = text.split(':')
  if (parts.length > 2) return null
  const a = parseCell(parts[0] ?? '')
  const b = parts.length === 2 ? parseCell(parts[1] ?? '') : a
  if (!a || !b) return null
  return {
    top: Math.min(a.row, b.row),
    left: Math.min(a.col, b.col),
    bottom: Math.max(a.row, b.row),
    right: Math.max(a.col, b.col),
  }
}

export const cellName = (row: number, col: number) => `${numberToCol(col + 1)}${row + 1}`
export const rangeName = (r: RangeAddr) =>
  r.top === r.bottom && r.left === r.right
    ? cellName(r.top, r.left)
    : `${cellName(r.top, r.left)}:${cellName(r.bottom, r.right)}`

const withinLimits = (r: RangeAddr) => r.bottom < MAX_ROWS && r.right < MAX_COLS

/** 列の位置（`C` か 1 始まりの番号）。0 始まりで返す。 */
function parseColumn(v: unknown): number | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 1 && v <= MAX_COLS + 1 ? v - 1 : null
  if (typeof v === 'string' && /^[A-Za-z]{1,3}$/.test(v)) {
    const n = colToNumber(v.toUpperCase())
    return n >= 1 && n <= MAX_COLS + 1 ? n - 1 : null
  }
  return null
}

function readValues(
  v: unknown,
  at: number,
  out: SheetProblem[],
  cells: { n: number; chars: number },
): CellInput[][] | null {
  if (!Array.isArray(v) || v.length === 0 || !v.every((row) => Array.isArray(row))) {
    out.push({ op: at, reason: 'bad_values', detail: '"values" must be a non-empty list of rows (lists).' })
    return null
  }
  const rows = v as unknown[][]
  const width = rows[0]?.length ?? 0
  if (width === 0 || rows.some((r) => r.length !== width)) {
    out.push({ op: at, reason: 'bad_values', detail: 'Every row in "values" must have the same, non-zero length.' })
    return null
  }
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < width; c++) {
      const x = rows[r][c]
      if (x === null || typeof x === 'boolean') continue
      if (typeof x === 'number') {
        if (!Number.isFinite(x)) {
          out.push({ op: at, reason: 'bad_values', detail: `row ${r + 1}, column ${c + 1}: numbers must be finite.` })
          return null
        }
        continue
      }
      if (typeof x !== 'string') {
        out.push({
          op: at,
          reason: 'bad_values',
          detail: `row ${r + 1}, column ${c + 1}: a value is text, a number, true/false or null.`,
        })
        return null
      }
      if (x.length > MAX_CELL_CHARS) {
        out.push({
          op: at,
          reason: 'too_long',
          detail: `row ${r + 1}, column ${c + 1}: a cell holds up to ${MAX_CELL_CHARS} characters.`,
        })
        return null
      }
      cells.chars += x.length
    }
  }
  cells.n += rows.length * width
  return rows as CellInput[][]
}

/** set_format の書式の項目（TS-5）。無ければ {}、誤りなら null。 */
function readStyle(v: Record<string, unknown>, at: number, out: SheetProblem[]): StylePatch | null {
  const p: StylePatch = {}
  for (const k of ['bold', 'italic'] as const) {
    if (v[k] === undefined) continue
    if (typeof v[k] !== 'boolean') {
      out.push({ op: at, reason: 'bad_format', detail: `"${k}" is true or false.` })
      return null
    }
    p[k] = v[k] as boolean
  }
  for (const [field, k] of [
    ['text_color', 'color'],
    ['fill_color', 'fill'],
  ] as const) {
    const c = v[field]
    if (c === undefined) continue
    if (c !== null && !(typeof c === 'string' && (SHEET_COLORS as readonly string[]).includes(c))) {
      out.push({
        op: at,
        reason: 'bad_format',
        detail: `"${field}" is one of ${SHEET_COLORS.join(', ')}, or null to take it off.`,
      })
      return null
    }
    p[k] = c as StylePatch['color']
  }
  if (v.align !== undefined) {
    if (v.align !== null && !(typeof v.align === 'string' && (H_ALIGNS as readonly string[]).includes(v.align))) {
      out.push({ op: at, reason: 'bad_format', detail: `"align" is one of ${H_ALIGNS.join(', ')}, or null.` })
      return null
    }
    p.align = v.align as StylePatch['align']
  }
  return p
}

function readFormat(v: Record<string, unknown>, at: number, out: SheetProblem[]): NumFmt | null {
  const kind = v.number_format
  if (typeof kind !== 'string' || !USER_NUM_FMT_KINDS.includes(kind as NumFmtKind)) {
    out.push({
      op: at,
      reason: 'bad_format',
      detail: `"number_format" is one of ${USER_NUM_FMT_KINDS.join(', ')}.`,
    })
    return null
  }
  const f: NumFmt = { kind: kind as NumFmtKind }
  if (v.decimals !== undefined) {
    if (!(['number', 'percent', 'currency'] as string[]).includes(kind)) {
      out.push({ op: at, reason: 'bad_format', detail: '"decimals" is only for number, percent and currency.' })
      return null
    }
    if (!Number.isSafeInteger(v.decimals) || (v.decimals as number) < 0 || (v.decimals as number) > MAX_DECIMALS) {
      out.push({ op: at, reason: 'bad_format', detail: `"decimals" is 0 to ${MAX_DECIMALS}.` })
      return null
    }
    f.decimals = v.decimals as number
  }
  if (v.seconds !== undefined) {
    if (!(['time', 'datetime'] as string[]).includes(kind) || typeof v.seconds !== 'boolean') {
      out.push({ op: at, reason: 'bad_format', detail: '"seconds" (true or false) is only for time and datetime.' })
      return null
    }
    f.seconds = v.seconds
  }
  return f
}

const OP_KEYS: Record<string, readonly string[]> = {
  set_cells: ['op', 'sheet', 'range', 'values'],
  set_format: [
    'op',
    'sheet',
    'range',
    'number_format',
    'decimals',
    'seconds',
    'bold',
    'italic',
    'text_color',
    'fill_color',
    'align',
  ],
  set_column_width: ['op', 'sheet', 'columns', 'width'],
  insert_rows: ['op', 'sheet', 'at', 'count'],
  delete_rows: ['op', 'sheet', 'at', 'count'],
  insert_columns: ['op', 'sheet', 'at', 'count'],
  delete_columns: ['op', 'sheet', 'at', 'count'],
  add_sheet: ['op', 'name', 'rows', 'cols'],
  rename_sheet: ['op', 'sheet', 'name'],
  delete_sheet: ['op', 'sheet'],
  clear_marks: ['op', 'sheet', 'range'],
}

const optSheet = (v: unknown): v is string | undefined => v === undefined || (typeof v === 'string' && v.length > 0)

/** 操作の並びの形を確かめる（シートの有る無し・番号は部屋で見る）。 */
export function readSheetOps(raw: unknown): { ops: SheetOp[] } | { problems: SheetProblem[] } {
  const out: SheetProblem[] = []
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SHEET_EDIT_MAX_OPS) {
    return {
      problems: [{ reason: 'too_many_ops', detail: `"ops" must have 1 to ${SHEET_EDIT_MAX_OPS} operations.` }],
    }
  }
  const ops: SheetOp[] = []
  const cells = { n: 0, chars: 0 }
  raw.forEach((v, at) => {
    if (!isRecord(v) || typeof v.op !== 'string' || !Object.hasOwn(OP_KEYS, v.op)) {
      out.push({ op: at, reason: 'bad_op', detail: `"op" is one of ${Object.keys(OP_KEYS).join(', ')}.` })
      return
    }
    const extra = Object.keys(v).filter((k) => !OP_KEYS[v.op as string].includes(k))
    if (extra.length) {
      out.push({ op: at, reason: 'bad_op', detail: `Unknown fields for ${v.op}: ${extra.join(', ')}.` })
      return
    }
    if (!optSheet(v.sheet)) {
      out.push({ op: at, reason: 'bad_op', detail: '"sheet" is a sheet name or id.' })
      return
    }
    const sheet = v.sheet as string | undefined
    switch (v.op) {
      case 'set_cells': {
        const r = typeof v.range === 'string' ? parseRange(v.range) : null
        if (!r) {
          out.push({
            op: at,
            reason: 'bad_range',
            detail: '"range" is an A1 cell or range, for example "B2" or "A1:C3".',
          })
          return
        }
        const values = readValues(v.values, at, out, cells)
        if (!values) return
        const h = values.length
        const w = values[0].length
        const single = r.top === r.bottom && r.left === r.right
        if (!single && (r.bottom - r.top + 1 !== h || r.right - r.left + 1 !== w)) {
          out.push({
            op: at,
            reason: 'bad_values',
            detail: `"range" ${rangeName(r)} is ${r.bottom - r.top + 1}×${r.right - r.left + 1} but "values" is ${h}×${w}. Give the top-left cell only, or a range of the same size.`,
          })
          return
        }
        const full: RangeAddr = { top: r.top, left: r.left, bottom: r.top + h - 1, right: r.left + w - 1 }
        if (!withinLimits(full)) {
          out.push({
            op: at,
            reason: 'ref_out_of_range',
            detail: `A sheet has up to ${MAX_ROWS} rows and ${MAX_COLS} columns (${rangeName(full)}).`,
          })
          return
        }
        ops.push({
          op: 'set_cells',
          ...(sheet !== undefined ? { sheet } : {}),
          at: { row: r.top, col: r.left },
          values,
        })
        return
      }
      case 'set_format': {
        const r = typeof v.range === 'string' ? parseRange(v.range) : null
        if (!r || !withinLimits(r)) {
          out.push({ op: at, reason: 'bad_range', detail: '"range" is an A1 cell or range inside the sheet limits.' })
          return
        }
        const hasNumber = v.number_format !== undefined || v.decimals !== undefined || v.seconds !== undefined
        const f = hasNumber ? readFormat(v, at, out) : undefined
        if (f === null) return
        const style = readStyle(v, at, out)
        if (!style) return
        if (!f && isEmptyStylePatch(style)) {
          out.push({
            op: at,
            reason: 'bad_format',
            detail: 'Give "number_format" and/or one of "bold", "italic", "text_color", "fill_color", "align".',
          })
          return
        }
        cells.n += (r.bottom - r.top + 1) * (r.right - r.left + 1)
        ops.push({
          op: 'set_format',
          ...(sheet !== undefined ? { sheet } : {}),
          range: r,
          ...(f ? { format: f } : {}),
          ...(!isEmptyStylePatch(style) ? { style } : {}),
        })
        return
      }
      case 'set_column_width': {
        const cols = typeof v.columns === 'string' ? parseColumns(v.columns) : null
        if (!cols || cols.right >= MAX_COLS) {
          out.push({
            op: at,
            reason: 'bad_range',
            detail: '"columns" is a column or a range of columns, for example "B" or "B:D".',
          })
          return
        }
        if (v.width !== null && !isColWidth(v.width)) {
          out.push({
            op: at,
            reason: 'bad_format',
            detail: `"width" is a whole number of pixels from ${MIN_COL_WIDTH} to ${MAX_COL_WIDTH}, or null for the default width.`,
          })
          return
        }
        ops.push({
          op: 'set_column_width',
          ...(sheet !== undefined ? { sheet } : {}),
          left: cols.left,
          right: cols.right,
          width: v.width as number | null,
        })
        return
      }
      case 'insert_rows':
      case 'delete_rows':
      case 'insert_columns':
      case 'delete_columns': {
        const rows = v.op.endsWith('_rows')
        const pos = rows
          ? Number.isSafeInteger(v.at) && (v.at as number) >= 1 && (v.at as number) <= MAX_ROWS + 1
            ? (v.at as number) - 1
            : null
          : parseColumn(v.at)
        if (pos === null) {
          out.push({
            op: at,
            reason: 'bad_range',
            detail: rows
              ? '"at" is a row number (1 is the first row).'
              : '"at" is a column letter ("C") or number (1 is A).',
          })
          return
        }
        const count = v.count === undefined ? 1 : v.count
        if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > SHEET_AXIS_MAX_COUNT) {
          out.push({ op: at, reason: 'bad_range', detail: `"count" is 1 to ${SHEET_AXIS_MAX_COUNT}.` })
          return
        }
        ops.push({ op: v.op, ...(sheet !== undefined ? { sheet } : {}), at: pos, count: count as number })
        return
      }
      case 'add_sheet': {
        if (!isValidSheetName(v.name)) {
          out.push({ op: at, reason: 'bad_name', detail: SHEET_NAME_RULE })
          return
        }
        const size = (x: unknown, max: number) =>
          x === undefined || (Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= max)
        if (!size(v.rows, MAX_ROWS) || !size(v.cols, MAX_COLS)) {
          out.push({ op: at, reason: 'bad_range', detail: `"rows" is 1 to ${MAX_ROWS}, "cols" 1 to ${MAX_COLS}.` })
          return
        }
        ops.push({
          op: 'add_sheet',
          name: v.name,
          ...(v.rows !== undefined ? { rows: v.rows as number } : {}),
          ...(v.cols !== undefined ? { cols: v.cols as number } : {}),
        })
        return
      }
      case 'rename_sheet': {
        if (sheet === undefined) {
          out.push({ op: at, reason: 'bad_op', detail: '"sheet" names the sheet to rename.' })
          return
        }
        if (!isValidSheetName(v.name)) {
          out.push({ op: at, reason: 'bad_name', detail: SHEET_NAME_RULE })
          return
        }
        ops.push({ op: 'rename_sheet', sheet, name: v.name })
        return
      }
      case 'delete_sheet': {
        if (sheet === undefined) {
          out.push({ op: at, reason: 'bad_op', detail: '"sheet" names the sheet to delete.' })
          return
        }
        ops.push({ op: 'delete_sheet', sheet })
        return
      }
      case 'clear_marks': {
        let range: RangeAddr | undefined
        if (v.range !== undefined) {
          const r = typeof v.range === 'string' ? parseRange(v.range) : null
          if (!r) {
            out.push({ op: at, reason: 'bad_range', detail: '"range" is an A1 cell or range.' })
            return
          }
          range = r
        }
        ops.push({ op: 'clear_marks', ...(sheet !== undefined ? { sheet } : {}), ...(range ? { range } : {}) })
        return
      }
    }
  })
  if (out.length === 0 && cells.n > SHEET_EDIT_MAX_CELLS)
    out.push({ reason: 'too_many_cells', detail: `One request writes up to ${SHEET_EDIT_MAX_CELLS} cells.` })
  if (out.length === 0 && cells.chars > SHEET_EDIT_MAX_CHARS)
    out.push({ reason: 'too_long', detail: `One request writes up to ${SHEET_EDIT_MAX_CHARS} characters.` })
  return out.length ? { problems: out.slice(0, 50) } : { ops }
}

export const SHEET_NAME_RULE =
  'A sheet name is 1 to 31 characters, without [ ] : \\ / ? *, not starting or ending with an apostrophe or a space.'

/** 作る中身（`sheet_create` の `sheets`）の形を確かめる。空なら、空のシートを1枚（`Sheet1`）。 */
export function readCreateSheets(raw: unknown): { sheets: NewSheet[] } | { problems: SheetProblem[] } {
  if (raw === undefined) return { sheets: [{ name: 'Sheet1', values: [] }] }
  if (!Array.isArray(raw) || raw.length > MAX_SHEETS) {
    return { problems: [{ reason: 'too_many_sheets', detail: `A sheet holds up to ${MAX_SHEETS} sheets.` }] }
  }
  if (raw.length === 0) return { sheets: [{ name: 'Sheet1', values: [] }] }
  const out: SheetProblem[] = []
  const sheets: NewSheet[] = []
  const names = new Set<string>()
  const cells = { n: 0, chars: 0 }
  raw.forEach((v, at) => {
    if (!isRecord(v) || Object.keys(v).some((k) => k !== 'name' && k !== 'values')) {
      out.push({ op: at, reason: 'bad_op', detail: 'A sheet is { "name", "values"? }.' })
      return
    }
    const name = v.name === undefined ? `Sheet${at + 1}` : v.name
    if (!isValidSheetName(name)) {
      out.push({ op: at, reason: 'bad_name', detail: SHEET_NAME_RULE })
      return
    }
    if (names.has(name.toUpperCase())) {
      out.push({ op: at, reason: 'name_taken', detail: `Two sheets are named "${name}".` })
      return
    }
    names.add(name.toUpperCase())
    let values: CellInput[][] = []
    if (v.values !== undefined) {
      const read = readValues(v.values, at, out, cells)
      if (!read) return
      if (read.length > MAX_ROWS || (read[0]?.length ?? 0) > MAX_COLS) {
        out.push({
          op: at,
          reason: 'ref_out_of_range',
          detail: `A sheet has up to ${MAX_ROWS} rows and ${MAX_COLS} columns.`,
        })
        return
      }
      values = read
    }
    sheets.push({ name, values })
  })
  if (out.length === 0 && cells.n > SHEET_EDIT_MAX_CELLS)
    out.push({ reason: 'too_many_cells', detail: `sheet_create writes up to ${SHEET_EDIT_MAX_CELLS} cells.` })
  if (out.length === 0 && cells.chars > SHEET_EDIT_MAX_CHARS)
    out.push({ reason: 'too_long', detail: `sheet_create writes up to ${SHEET_EDIT_MAX_CHARS} characters.` })
  return out.length ? { problems: out.slice(0, 50) } : { sheets }
}

// ---------------------------------------------------------------- 式（エージェントの書き込みだけに掛ける足しの確かめ）

const TRAILING_OPERATOR = /[+\-*/^&=<>]$/

/**
 * 式が演算子で終わっているか（`=1+`。TS-2b の申し送り (c)）。IronCalc は `#ERROR!` にするだけで、検査の3つを全部通るので、
 * エージェントの書き込みでは、ここで断る（人の入力と部屋の検査には掛けない）。文字列の中（`="a+"`）は見ない。
 */
export function endsWithOperator(formula: string): boolean {
  let inString = false
  let last = ''
  for (const ch of formula.slice(1)) {
    if (ch === '"') inString = !inString
    if (!inString && !/\s/.test(ch)) last = ch
    else if (inString) last = '"'
  }
  if (inString) return false
  return TRAILING_OPERATOR.test(last)
}
