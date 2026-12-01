// `sheet_edit`（TS-3。SPEC v07 6.3）: シートの操作をまとめて送る。全部成功か、全部失敗。中身は sheet-core.ts の
// `editSheetContent`（券の範囲・役割・公開共有中・式の検査を本体で確かめてから、部屋の書く口へ）。照合（名指ししたセルと並び
// だけ）と書き方は部屋（sheet/ops/plan.ts）。

import { z } from 'zod'
import { defineTool, hasOp } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { SHEET_EDIT_MAX_CELLS, SHEET_EDIT_MAX_OPS } from '../../sheet/ops/request'
import { editSheetContent } from './sheet-core'
import { SHEET_OP_SCHEMA } from './sheet-schema'

export const SHEET_EDIT_DESCRIPTION =
  'Changes a sheet. All operations are applied together, in order, or none is. Operations: set_cells (values or ' +
  'formulas from a top-left cell), set_format (number format: general, number, percent, currency (yen), date, time, ' +
  'datetime; and/or bold, italic, text_color, fill_color, align), set_column_width, insert_rows, delete_rows, insert_columns, delete_columns, add_sheet, rename_sheet, delete_sheet, ' +
  'clear_marks (let the server try "not_calculated" formulas again). Positions are A1 cells, row numbers and column ' +
  'letters of the sheet as you read it.\n' +
  '"base_version" is the "version" from sheet_read. Only what you name is checked: if a cell you write (or delete) ' +
  'changed after base_version, or rows or columns of a sheet you use by position were inserted, deleted or moved, the ' +
  'whole request is refused ("conflict", reasons in "problems"); a person typing in other cells does not stop you. ' +
  'Formulas are checked before anything is written: errors and refused functions (RAND, INDIRECT, OFFSET, INFO, ' +
  'outside data) come back with the cell and the reason. Cells or references outside the sheet add rows and columns ' +
  `(up to 10,000 rows and 200 columns). Up to ${SHEET_EDIT_MAX_OPS} operations and ${SHEET_EDIT_MAX_CELLS} cells.\n` +
  'Give an "idempotency_key" (for example a UUID) so a request sent again after a lost answer is not applied twice.\n' +
  'A sheet shared through a public link needs the owner\'s approval: the answer is "status": "approval_required" ' +
  'with "approvalUrl" and nothing is written yet. Give the URL to the person. Do not try another way.'

export const sheetEdit = defineTool({
  name: 'sheet_edit',
  title: 'Edit a sheet',
  description: SHEET_EDIT_DESCRIPTION,
  kind: 'write',
  adds: (args) => hasOp(args, ['add_sheet']),
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The sheet id.'),
    base_version: z.number().int().min(0).describe('The sheet "version" you read.'),
    ops: z
      .array(SHEET_OP_SCHEMA)
      .min(1)
      .max(SHEET_EDIT_MAX_OPS)
      .describe(`1 to ${SHEET_EDIT_MAX_OPS} operations, applied in order.`),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat a request safely: it is not applied twice.'),
  }),
  async run(args, ctx) {
    return editSheetContent(ctx, ctx.caller, { ...args, ops: args.ops as Record<string, unknown>[] })
  },
})
