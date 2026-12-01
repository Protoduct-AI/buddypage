// `slides_edit`（TL-3。SPEC v07 5.3、5.5 の L5・L8 の (2)）: スライドの操作をまとめて送る。全部成功か、全部失敗。
// 中身は slides-core.ts の `editSlidesContent`（券の範囲・役割・公開共有中を本体で確かめてから、部屋の書く口へ）。
// 照合（名指ししたスライド・欄だけ）と書き方（欄はブロックの違う所だけ）は部屋（slides/ops/plan.ts）。

import { z } from 'zod'
import { defineTool, hasOp } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { SLIDES_EDIT_MAX_OPS } from '../../slides/ops/request'
import { editSlidesContent } from './slides-core'
import { SLIDES_OP_SCHEMA } from './slides-schema'

export const SLIDES_EDIT_DESCRIPTION =
  'Changes a slide deck. All operations are applied together, or none is. Operations: add_slide (layout and slot ' +
  'Markdown; "after" a slide, null for the start, or leave out for the end), set_slot (the whole Markdown of one ' +
  'slot), set_layout (slot content is kept: slots the new layout does not show are hidden, not deleted), move_slide, ' +
  'delete_slide, duplicate_slide. Results give the ids of new slides.\n' +
  '"base_version" is the deck "version" from slides_read. Only what you name is checked: if a slot you set (or a ' +
  'slide you delete or change the layout of) changed after base_version, the whole request is refused ("conflict", ' +
  'reasons in "problems"); a person typing in another slot does not stop you. "slide_deleted" means the slide was ' +
  'deleted (a slide a person brings back with undo gets a new id): read the deck again. "busy" means a person is ' +
  'typing in a block you would rewrite: wait "retry_after_ms".\n' +
  'Slots accept only some Markdown: titles are one line of plain text (a leading "# " is removed and reported); ' +
  'bodies take paragraphs, lists (2 levels), bold, italic, code and links. Other parts are refused with "allowed". ' +
  `Up to ${SLIDES_EDIT_MAX_OPS} operations. "warnings" with "overflow" means text likely does not fit.\n` +
  'Give an "idempotency_key" (for example a UUID) so a request sent again after a lost answer is not applied twice.\n' +
  'A deck shared through a public link needs the owner\'s approval: the answer is "status": "approval_required" ' +
  'with "approvalUrl" and nothing is written yet. Give the URL to the person. Do not try another way.'

export const slidesEdit = defineTool({
  name: 'slides_edit',
  title: 'Edit a slide deck',
  description: SLIDES_EDIT_DESCRIPTION,
  kind: 'write',
  adds: (args) => hasOp(args, ['add_slide', 'duplicate_slide']),
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The deck id.'),
    base_version: z.number().int().min(0).describe('The deck "version" you read.'),
    ops: z
      .array(SLIDES_OP_SCHEMA)
      .min(1)
      .max(SLIDES_EDIT_MAX_OPS)
      .describe(`1 to ${SLIDES_EDIT_MAX_OPS} operations, applied in order.`),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat a request safely: it is not applied twice.'),
  }),
  async run(args, ctx) {
    return editSlidesContent(ctx, ctx.caller, { ...args, ops: args.ops as Record<string, unknown>[] })
  },
})
