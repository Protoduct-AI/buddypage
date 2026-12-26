// ボードの道具の入力の形（T3a-4。SPEC v06 2.3）。MCP の board_create・board_edit と、HTTP のボードの経路が同じものを使う。
// 意味の単位（セクション、付箋、流れ、年表、文字）で受ける。**位置と大きさは受けない**（TC-5 から: 形に無い
// 項目は、どの階層でも `unknown_field` で断る。黙って落とさない）。細かい確かめ（字数、数、合計、ID の重なり）は `@app/board` が配置の前にする（ここで2つ書かない）。

import { BOARD_ICON_NAMES, NOTE_COLOR_NAMES } from '@app/board'
import { z } from 'zod'
import { TOOL_ID_PATTERN } from '../untrusted'

const elementId = z.string().regex(TOOL_ID_PATTERN)
const color = z.enum(NOTE_COLOR_NAMES as unknown as [string, ...string[]])
const direction = z.enum(['row', 'column'])
// アイコンの名前。形では文字列として受け、知らない名前は `@app/board` が、使える名前を並べて断る（答えに名前の一覧が出る）。
// 一覧は道具の説明と get_guide に1度だけ書く（項目ごとに並べると、形が長くなるので）。
export const BOARD_ICON_HINT = `Icon names: ${BOARD_ICON_NAMES.join(', ')}.`
const icon = z
  .string()
  .max(40)
  .describe(
    'Optional line icon drawn with it, by name (see the icon names in the tool description). Use it instead of emoji.',
  )

export const LAYOUT_HINT_SCHEMA = z
  .strictObject({
    type: z
      .enum(['auto', 'grid', 'row', 'column'])
      .optional()
      .describe('auto (default): wrap to fit; row; column; grid (use "columns").'),
    columns: z.number().int().min(1).max(12).optional().describe('Columns for grid (1 to 12).'),
  })
  .describe('How to arrange the notes or units. The service decides positions and sizes.')

const noteInput = z.union([
  z.string(),
  z.strictObject({ id: elementId.optional(), text: z.string(), color: color.optional(), icon: icon.optional() }),
])

/** 題の左のアイコン（board_create の `titleIcon`）。 */
export const BOARD_TITLE_ICON_SCHEMA = icon.describe(
  'Optional line icon left of the title, by name (see the icon names in the tool description). Needs "title".',
)

/** 意味の単位（board_create の `units`、board_edit の add_unit の `unit`）。 */
export const BOARD_UNIT_SCHEMA = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('section'),
    id: elementId.optional(),
    title: z.string().describe('The section name.'),
    icon: icon.optional(),
    color: color.optional().describe('Default color of its notes.'),
    layout: LAYOUT_HINT_SCHEMA.optional(),
    notes: z.array(noteInput).optional().describe('Notes in the section (text, or { text, color, icon }).'),
  }),
  z.strictObject({
    type: z.literal('note'),
    id: elementId.optional(),
    text: z.string(),
    color: color.optional(),
    icon: icon.optional(),
  }),
  z.strictObject({
    type: z.literal('flow'),
    id: elementId.optional(),
    title: z.string().optional(),
    direction: direction.optional().describe('row: left to right (default); column: top to bottom.'),
    wrap: z.number().int().min(1).max(50).optional().describe('Boxes per row (or column) before wrapping.'),
    steps: z
      .array(
        z.union([
          z.string(),
          z.strictObject({
            id: elementId.optional(),
            text: z.string(),
            color: color.optional(),
            icon: icon.optional(),
            label: z.string().optional().describe('Words on the arrow to the next box.'),
          }),
        ]),
      )
      .describe('Boxes in order, joined by arrows.'),
  }),
  z.strictObject({
    type: z.literal('timeline'),
    id: elementId.optional(),
    title: z.string().optional(),
    direction: direction.optional(),
    wrap: z.number().int().min(1).max(50).optional(),
    items: z.array(
      z.strictObject({
        id: elementId.optional(),
        date: z.string(),
        title: z.string(),
        owner: z.string().optional(),
        icon: icon.optional(),
      }),
    ),
  }),
  z.strictObject({
    type: z.literal('text'),
    id: elementId.optional(),
    text: z.string(),
    size: z.enum(['title', 'heading', 'body', 'small']).optional(),
    width: z.number().min(80).max(1600).optional().describe('Wrap width in px (80 to 1600). Default 560.'),
  }),
])

/** 見た目の項目だけ（色・線・名前・リンク）。位置は move、文は set_text。 */
const PATCH_PROPS = z.strictObject({
  strokeColor: z.string().optional(),
  backgroundColor: z.string().optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  strokeWidth: z.number().optional(),
  opacity: z.number().optional(),
  locked: z.boolean().optional(),
  name: z.string().optional().describe('A section (frame) name.'),
  link: z.string().nullable().optional().describe('http, https or mailto only. null removes it.'),
})

/** board_edit の操作（`@app/board` の `EditOp` と同じ）。 */
export const BOARD_OP_SCHEMA = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('add_note'),
    section: elementId.optional().describe('Add it inside this section (its id). Without it: in a free spot.'),
    text: z.string(),
    color: color.optional(),
    icon: icon.optional(),
    id: elementId.optional().describe('Optional id for the new note. Default: chosen by the service.'),
  }),
  z.strictObject({ op: z.literal('add_unit'), unit: BOARD_UNIT_SCHEMA.describe('A new unit, placed in a free spot.') }),
  z.strictObject({
    op: z.literal('set_text'),
    id: elementId.describe('A note, box, text or section.'),
    text: z.string(),
  }),
  z.strictObject({
    op: z.literal('move'),
    id: elementId.describe('An element or a unit (flow, timeline) id.'),
    x: z.number().describe('New left edge.'),
    y: z.number().describe('New top edge.'),
  }),
  z.strictObject({ op: z.literal('delete'), id: elementId }),
  z.strictObject({ op: z.literal('patch'), id: elementId, props: PATCH_PROPS }),
])
