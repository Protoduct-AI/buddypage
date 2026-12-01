// スライドの道具の入力の形（TL-3。SPEC v07 5.3）。MCP の slides_create・slides_edit と、HTTP のスライドの経路が同じものを使う。
// 細かい確かめ（欄の部品、型が見せる欄、上限、同じ依頼の中の重なり）は slides/ops/request.ts（部屋も同じものを使う）。

import { LAYOUT_NAMES, SLOT_NAMES } from '@app/slides'
import { z } from 'zod'

const slideId = z
  .string()
  .regex(/^l[0-9A-Za-z]{10}$/)
  .describe('A slide id from slides_read.')
const layout = z.enum(LAYOUT_NAMES as unknown as [string, ...string[]])
const slotName = z.enum(SLOT_NAMES as unknown as [string, ...string[]])

export const SLOTS_SCHEMA = z
  .strictObject(
    Object.fromEntries(SLOT_NAMES.map((n) => [n, z.string().optional()])) as Record<
      (typeof SLOT_NAMES)[number],
      z.ZodOptional<z.ZodString>
    >,
  )
  .describe('Slot name → Markdown. Only the slots the layout shows (see get_guide "slides").')

export const NEW_SLIDE_SCHEMA = z.strictObject({
  layout: layout.describe('title, section, content, two_column, image_left or image_right.'),
  slots: SLOTS_SCHEMA.optional(),
})

export const SLIDES_OP_SCHEMA = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('add_slide'),
    after: slideId
      .nullable()
      .optional()
      .describe('Put it after this slide; null for the start; leave out for the end.'),
    layout: layout,
    slots: SLOTS_SCHEMA.optional(),
  }),
  z.strictObject({
    op: z.literal('set_slot'),
    slide: slideId,
    slot: slotName,
    markdown: z.string().describe('The whole new content of the slot ("" empties it).'),
  }),
  z.strictObject({ op: z.literal('set_layout'), slide: slideId, layout: layout }),
  z.strictObject({ op: z.literal('move_slide'), slide: slideId, after: slideId.nullable() }),
  z.strictObject({ op: z.literal('delete_slide'), slide: slideId }),
  z.strictObject({ op: z.literal('duplicate_slide'), slide: slideId }),
])
