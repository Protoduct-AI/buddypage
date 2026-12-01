// シートの道具の入力の形（TS-3。SPEC v07 6.3）。MCP の sheet_create・sheet_edit と、HTTP のシートの経路が同じものを使う。
// 細かい確かめ（A1 の形、値の形、上限、形の種類）は sheet/ops/request.ts（部屋も同じものを使う）。

import {
  H_ALIGNS,
  MAX_CELL_CHARS,
  MAX_COL_WIDTH,
  MAX_DECIMALS,
  MIN_COL_WIDTH,
  SHEET_COLORS,
  USER_NUM_FMT_KINDS,
} from '@app/sheet'
import { z } from 'zod'
import { SHEET_AXIS_MAX_COUNT } from '../../sheet/ops/request'

const sheetRef = z
  .string()
  .min(1)
  .max(64)
  .describe('A sheet name or id from sheet_read. Leave out for the first sheet.')
const a1 = z.string().min(2).max(24)
const value = z.union([z.string().max(MAX_CELL_CHARS), z.number(), z.boolean(), z.null()])
export const VALUES_SCHEMA = z
  .array(z.array(value).min(1))
  .min(1)
  .describe(
    'Rows of cell values. Text that starts with "=" is a formula (A1 references); "¥1,000", "50%", "2026/11/26", ' +
      '"10:30" are read as numbers with a format; start with an apostrophe (\'=1+1) to keep text as typed; null or "" clears the cell.',
  )
const count = z.number().int().min(1).max(SHEET_AXIS_MAX_COUNT).optional().describe('How many (default 1).')
const color = z.enum(SHEET_COLORS as unknown as [string, ...string[]]).nullable()
const column = z.union([z.string().regex(/^[A-Za-z]{1,3}$/), z.number().int().min(1)])

export const NEW_SHEET_SCHEMA = z.strictObject({
  name: z.string().min(1).max(31).optional().describe('The sheet (tab) name. Default: Sheet1, Sheet2, …'),
  values: VALUES_SCHEMA.optional(),
})

export const SHEET_OP_SCHEMA = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set_cells'),
    sheet: sheetRef.optional(),
    range: a1.describe('The top-left cell ("B2"), or a range of the same size as "values" ("B2:D4").'),
    values: VALUES_SCHEMA,
  }),
  z.strictObject({
    op: z.literal('set_format'),
    sheet: sheetRef.optional(),
    range: a1.describe('A cell or range ("C2:C20").'),
    number_format: z.enum(USER_NUM_FMT_KINDS as unknown as [string, ...string[]]).optional(),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).optional().describe('For number, percent and currency.'),
    seconds: z.boolean().optional().describe('For time and datetime.'),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    text_color: color.optional().describe('Text colour (null takes it off).'),
    fill_color: color.optional().describe('Cell background colour (null takes it off).'),
    align: z
      .enum(H_ALIGNS as unknown as [string, ...string[]])
      .nullable()
      .optional()
      .describe('Horizontal alignment (null: numbers right, text left).'),
  }),
  z.strictObject({
    op: z.literal('set_column_width'),
    sheet: sheetRef.optional(),
    columns: z.string().min(1).max(7).describe('A column or columns ("B" or "B:D").'),
    width: z
      .number()
      .int()
      .min(MIN_COL_WIDTH)
      .max(MAX_COL_WIDTH)
      .nullable()
      .describe('Pixels; null for the default width.'),
  }),
  z.strictObject({
    op: z.literal('insert_rows'),
    sheet: sheetRef.optional(),
    at: z.number().int().min(1).describe('Insert before this row number (one past the last row adds at the end).'),
    count,
  }),
  z.strictObject({
    op: z.literal('delete_rows'),
    sheet: sheetRef.optional(),
    at: z.number().int().min(1).describe('The first row number to delete.'),
    count,
  }),
  z.strictObject({
    op: z.literal('insert_columns'),
    sheet: sheetRef.optional(),
    at: column.describe('Insert before this column ("C" or 3).'),
    count,
  }),
  z.strictObject({
    op: z.literal('delete_columns'),
    sheet: sheetRef.optional(),
    at: column.describe('The first column to delete ("C" or 3).'),
    count,
  }),
  z.strictObject({
    op: z.literal('add_sheet'),
    name: z.string().min(1).max(31),
    rows: z.number().int().min(1).optional(),
    cols: z.number().int().min(1).optional(),
  }),
  z.strictObject({ op: z.literal('rename_sheet'), sheet: sheetRef, name: z.string().min(1).max(31) }),
  z.strictObject({ op: z.literal('delete_sheet'), sheet: sheetRef }),
  z.strictObject({
    op: z.literal('clear_marks'),
    sheet: sheetRef.optional(),
    range: a1.optional().describe('Only marks in this range (default: the whole sheet).'),
  }),
])
