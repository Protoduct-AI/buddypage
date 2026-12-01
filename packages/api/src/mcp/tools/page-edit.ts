// `page_edit`（TP-3。SPEC v07 4.6、3b 章の V7）: ページの操作をまとめて送る。全部成功か、全部失敗。
// 中身は page-core.ts の `editPageContent`（券の範囲・役割・公開共有中を本体で確かめてから、部屋の書く口へ）。
// 照合（replace は「ちょうど1か所」、rewrite・set_format はページの番号）と書き方は部屋（page/ops/plan.ts）。

import { z } from 'zod'
import { PAGE_EDIT_MAX_CHARS, PAGE_EDIT_MAX_OPS } from '../../page/ops/request'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { editPageContent } from './page-core'
import { PAGE_OP_SCHEMA } from './page-schema'

export const PAGE_EDIT_DESCRIPTION =
  'Changes a page. All operations are applied together, in order, or none is. Operations: replace ("find" must ' +
  'appear exactly once in the source; it becomes "replace"), rewrite (the whole source), set_format (html, react, ' +
  'svg or mermaid).\n' +
  '"base_version" is the "version" from page_read. replace does not look at it: it works while a person edits ' +
  'another part, as long as "find" is still there exactly once ("find_not_found" or "find_ambiguous" otherwise: ' +
  'read again). rewrite and set_format are refused ("page_changed") if the page changed after base_version.\n' +
  `Up to ${PAGE_EDIT_MAX_OPS} operations and ${PAGE_EDIT_MAX_CHARS} characters per request.\n` +
  'Give an "idempotency_key" (for example a UUID) so a request sent again after a lost answer is not applied twice.\n' +
  'A page shared through a public link needs the owner\'s approval: the answer is "status": "approval_required" ' +
  'with "approvalUrl" and nothing is written yet. Give the URL to the person. Do not try another way.'

export const pageEdit = defineTool({
  name: 'page_edit',
  title: 'Edit a page',
  description: PAGE_EDIT_DESCRIPTION,
  kind: 'write',
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The page id.'),
    base_version: z.number().int().min(0).describe('The page "version" you read.'),
    ops: z
      .array(PAGE_OP_SCHEMA)
      .min(1)
      .max(PAGE_EDIT_MAX_OPS)
      .describe(`1 to ${PAGE_EDIT_MAX_OPS} operations, applied in order.`),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat a request safely: it is not applied twice.'),
  }),
  async run(args, ctx) {
    return editPageContent(ctx, ctx.caller, { ...args, ops: args.ops as Record<string, unknown>[] })
  },
})
