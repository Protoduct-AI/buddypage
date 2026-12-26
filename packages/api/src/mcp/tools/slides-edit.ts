// `slides_edit`（TL-3。SPEC v07 5.3、5.5 の L5・L8 の (2)）: スライドの操作をまとめて送る。全部成功か、全部失敗。
// 中身は slides-core.ts の `editSlidesContent`（券の範囲・役割・公開共有中を本体で確かめてから、部屋の書く口へ）。
// 照合（名指ししたスライド・欄だけ）と書き方（欄はブロックの違う所だけ）は部屋（slides/ops/plan.ts）。

import { z } from 'zod'
import { defineTool, hasOp } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { SLIDES_EDIT_MAX_OPS } from '../../slides/ops/request'
import { editSlidesContent, layoutRemovedOutcome } from './slides-core'
import { HTML_SLIDES_ONLY, HTML_SLIDES_OPEN, slideSchemas } from './slides-schema'

const COMMON_TAIL =
  'Give an "idempotency_key" (for example a UUID) so a request sent again after a lost answer is not applied twice.\n' +
  'A deck shared through a public link needs the owner\'s approval: the answer is "status": "approval_required" ' +
  'with "approvalUrl" and nothing is written yet. Give the URL to the person. Do not try another way.'

/** 版 5（M4 の後。TJ-11）: HTML のスライドだけ。型の話は書かない。 */
const HTML_ONLY_DESCRIPTION =
  'Changes a slide deck. All operations are applied together, or none is. Operations: add_slide ("html": the ' +
  'slide as HTML; "after" a slide, null for the start, or leave out for the end; also takes "notes" and ' +
  '"chapter"), set_html (the whole source; refused if the slide changed after base_version), replace_html ("find" ' +
  'must appear exactly once in the source; it becomes "replace"; works while a person edits elsewhere), move_slide, ' +
  'delete_slide, duplicate_slide (copies the speaker notes too), set_notes (the whole speaker notes of a slide; "" ' +
  'empties them), set_chapter (start a chapter at a slide with a title, rename it, or null to remove it), set_css ' +
  '(the whole CSS shared by the slides) and set_theme (changes only the theme keys you write; null restores the ' +
  'default; colors with too little contrast are refused with the pair, its ratio and the minimum). Results give the ' +
  'ids of new slides. "notices" tells what a slide will not show: scripts_ignored, external_blocked (first 5 URLs), ' +
  'unknown_attachment, no_text. Whether it fits 1280 × 720 is not checked. See get_guide "slides".\n' +
  '"base_version" is the deck "version" from slides_read. Only what you name is checked: if a slide you change, ' +
  'delete or set the notes or chapter of changed after base_version, the whole request is refused ("conflict", ' +
  'reasons in "problems"). "slide_deleted" means the slide was deleted (a slide a person brings back with undo gets ' +
  'a new id): read the deck again. "busy" means a person is typing in a block you would rewrite: wait ' +
  '"retry_after_ms". Speaker notes take paragraphs, lists, bold, italic and links. ' +
  `Up to ${SLIDES_EDIT_MAX_OPS} operations.\n` +
  COMMON_TAIL

/** 道具の説明（TJ-11）。`open`: HTML のスライドが開いている（M3〜M4 は、型が無くなることも書く）。`htmlOnly`: 版 5。 */
export function slidesEditDescription(open: boolean, htmlOnly = false): string {
  if (htmlOnly) return HTML_ONLY_DESCRIPTION
  return (
    'Changes a slide deck. All operations are applied together, or none is. Operations: add_slide (layout and slot ' +
    'Markdown; "after" a slide, null for the start, or leave out for the end), set_slot (the whole Markdown of one ' +
    'slot), set_layout (slot content is kept: slots the new layout does not show are hidden, not deleted), move_slide, ' +
    'delete_slide, duplicate_slide (copies the speaker notes too), set_notes (the whole speaker notes of a slide; "" ' +
    'empties them) and set_chapter (start a chapter at a slide with a title, rename it, or null to remove it). ' +
    'add_slide also takes "notes" and "chapter". Results give the ids of new slides.\n' +
    (open
      ? 'HTML slides: add_slide with "html" (no slots; "layout" can be left out); ' +
        'set_html (the whole source; refused if the slide changed after base_version); replace_html ("find" must appear ' +
        'exactly once in the source; it becomes "replace"; works while a person edits elsewhere); set_css (the whole CSS ' +
        'shared by HTML slides). set_theme changes only the theme keys you write (null restores the default); colors with ' +
        'too little contrast are refused with the pair, its ratio and the minimum. A slide cannot change between a layout ' +
        'and html (add a new slide and delete the old one), and set_slot does not work on an HTML slide. "notices" tells ' +
        'what an HTML slide will not show: scripts_ignored, external_blocked (first 5 URLs), unknown_attachment, no_text. ' +
        'Whether it fits 1280 × 720 is not checked. Notes and chapters work on HTML slides too. See get_guide "slides".\n' +
        'Layout slides (add_slide with a layout and slots, set_slot, set_layout) still work but will be removed: do not ' +
        'start new ones; the answer then lists the notice "layout_deprecated".\n'
      : '') +
    '"base_version" is the deck "version" from slides_read. Only what you name is checked: if a slot or the notes ' +
    'you set (or a slide you delete or change the layout or chapter of) changed after base_version, the whole request is refused ("conflict", ' +
    'reasons in "problems"); a person typing in another slot does not stop you. "slide_deleted" means the slide was ' +
    'deleted (a slide a person brings back with undo gets a new id): read the deck again. "busy" means a person is ' +
    'typing in a block you would rewrite: wait "retry_after_ms".\n' +
    'Slots accept only some Markdown: titles are one line of plain text (a leading "# " is removed and reported; a ' +
    'leading "1." or "-" stays text); bodies take paragraphs, lists (2 levels), bold, italic, code, links, Markdown ' +
    'tables (up to 5 columns and 8 rows) and one ```chart block; notes take paragraphs, lists, bold, italic and ' +
    'links. Other parts are refused with "allowed". ' +
    `Up to ${SLIDES_EDIT_MAX_OPS} operations. "warnings": "overflow" means text likely does not fit, ` +
    '"chart_unreadable" means a chart cannot be drawn.\n' +
    COMMON_TAIL
  )
}

export const SLIDES_EDIT_DESCRIPTION = slidesEditDescription(HTML_SLIDES_OPEN, HTML_SLIDES_ONLY)

/** 道具を作る（TJ-6）。`open` の時だけ、`add_slide` は layout を省ける。本番は `HTML_SLIDES_OPEN`。 */
export function createSlidesEditTool(open: boolean, htmlOnly = false) {
  return defineTool({
    name: 'slides_edit',
    title: 'Edit a slide deck',
    description: slidesEditDescription(open, htmlOnly),
    kind: 'write',
    adds: (args) => hasOp(args, ['add_slide', 'duplicate_slide']),
    scope: 'artifacts:write',
    // 版 5（M4 の後）: 型と欄の操作は、形の確かめより先に `layout_removed` で断る（TJ-11。版 4 までは何もしない）。
    screen: (raw) => layoutRemovedOutcome({ ops: (raw as { ops?: unknown } | null)?.ops }),
    input: z.strictObject({
      id: z.string().regex(TOOL_ID_PATTERN).describe('The deck id.'),
      base_version: z.number().int().min(0).describe('The deck "version" you read.'),
      ops: z
        .array(slideSchemas(open, htmlOnly).ops)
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
}

export const slidesEdit = createSlidesEditTool(HTML_SLIDES_OPEN, HTML_SLIDES_ONLY)
