// スライドの道具の入力の形（TL-3。SPEC v07 5.3）。MCP の slides_create・slides_edit と、HTTP のスライドの経路が同じものを使う。
// 細かい確かめ（欄の部品、型が見せる欄、上限、同じ依頼の中の重なり、テーマの濃さの比）は slides/ops/request.ts
// （部屋も同じものを使う）。HTML のスライド・テーマ・共通の CSS は TG-3（SPEC_slides_ext_v02 7章）。
// 型の名前は `html` も受ける（`set_layout` の `html`、HTML のスライドに `slots` など、組み合わせの誤りは request.ts が
// 直し方つきで断る）。
// TJ-6（SPEC_slides_ext_v03 7.1）: `html` のある1枚・`add_slide` は `layout` を省ける（省いた形を正とする。slides-core.ts が
// `layout: 'html'` を補う）。M3〜M4 の間、型と欄の形は受けるが、説明に「無くなる」と書く。
// TJ-11（7.7）: 版 5（M4 の後。`HTML_SLIDES_ONLY`）の形は、型の名前・`slots`・`set_slot`・`set_layout` を持たない（`layout` は
// `html` だけ）。古い形は、形の確かめより先に `layout_removed` で断る（tool.ts の `screen`、slides-core.ts）。

import { htmlSlidesEnabled, SLIDES_RULES_TARGET, slidesHtmlOnly } from '@app/shared'
import {
  COLOR_NAMES,
  FONT_SCALES,
  HEADING_FONTS,
  HEADING_WEIGHTS,
  LAYOUT_NAMES,
  MAX_CHAPTER_CHARS,
  MAX_NOTES_CHARS,
  RADII,
  SLIDE_LAYOUTS,
  SLOT_NAMES,
  SPACES,
} from '@app/slides'
import { z } from 'zod'

/**
 * HTML のスライド・テーマ・共通の CSS を、道具の説明に出すか（M2。SPEC_slides_ext_v03 5.4）。
 * M3 から本番の設定（`SLIDES_RULES_TARGET` が html）で出す。門を閉じた版（notes）では出さず、入力の形には欄を残す
 * （書けば `html_not_enabled` で断る）。
 */
export const HTML_SLIDES_OPEN = htmlSlidesEnabled(SLIDES_RULES_TARGET)
/** 型のスライドを道具の形・説明・手引きから外すか（TJ-11。版 5 の時。M4 までは偽）。 */
export const HTML_SLIDES_ONLY = slidesHtmlOnly(SLIDES_RULES_TARGET)
export const NOT_YET = HTML_SLIDES_OPEN ? '' : ' Not available yet: refused with "html_not_enabled".'

const slideId = z
  .string()
  .regex(/^l[0-9A-Za-z]{10}$/)
  .describe('A slide id from slides_read.')
const layout = z
  .enum(SLIDE_LAYOUTS as unknown as [string, ...string[]])
  .describe(
    HTML_SLIDES_OPEN
      ? `${LAYOUT_NAMES.join(', ')}, or html (a slide written in HTML; see get_guide "slides").`
      : `${LAYOUT_NAMES.join(', ')}.`,
  )
const html = z
  .string()
  .describe(
    'The HTML of the slide: the content of <body> (a <style> element is allowed). 1280 × 720 px. Up to 256 KiB.' +
      NOT_YET,
  )
const slotName = z.enum(SLOT_NAMES as unknown as [string, ...string[]])

export const SLOTS_SCHEMA = z
  .strictObject(
    Object.fromEntries(SLOT_NAMES.map((n) => [n, z.string().optional()])) as Record<
      (typeof SLOT_NAMES)[number],
      z.ZodOptional<z.ZodString>
    >,
  )
  .describe('Slot name → Markdown. Only the slots the layout shows (see get_guide "slides").')

const notes = z
  .string()
  .describe(
    `Speaker notes in Markdown (paragraphs, lists, bold, italic, links; up to ${MAX_NOTES_CHARS} characters). Not shown on the slide or to people with the public link.`,
  )
const chapter = z
  .string()
  .min(1)
  .describe(`Start a chapter at this slide with this title (1 to ${MAX_CHAPTER_CHARS} characters, one line).`)

const color = z.string().describe('#rrggbb')

/** テーマ（SPEC_slides_ext_v02 5.3）。書いたキーだけ替える。`null` は既定に戻す。 */
export const THEME_SCHEMA = z
  .strictObject({
    colors: z
      .strictObject(
        Object.fromEntries(COLOR_NAMES.map((n) => [n, color])) as Record<(typeof COLOR_NAMES)[number], typeof color>,
      )
      .nullable()
      .optional()
      .describe(
        'All five colors (#rrggbb). Contrast: text/bg and muted/bg at least 4.5:1, onAccent/accent at least 4.5:1, accent/bg at least 3:1.',
      ),
    fonts: z
      .strictObject({
        heading: z.enum(HEADING_FONTS as unknown as [string, ...string[]]),
        body: z.enum(['sans']),
        weight: z.union(
          HEADING_WEIGHTS.map((w) => z.literal(w)) as unknown as [z.ZodLiteral<number>, z.ZodLiteral<number>],
        ),
        scale: z.enum(FONT_SCALES as unknown as [string, ...string[]]),
      })
      .nullable()
      .optional()
      .describe('heading sans or mono, body sans, heading weight 500, 700 or 800, scale small, normal or large.'),
    space: z
      .enum(SPACES as unknown as [string, ...string[]])
      .nullable()
      .optional()
      .describe('Outer margin: compact, normal or roomy.'),
    radius: z
      .enum(RADII as unknown as [string, ...string[]])
      .nullable()
      .optional()
      .describe('Corner rounding: none, soft or round.'),
  })
  .describe(`The deck theme. Only the keys you write change; null puts a key back to the default.${NOT_YET}`)

/**
 * 新しい1枚と操作の形（TJ-6）。`open`（HTML のスライドが開いている）なら、`html` のある1枚・`add_slide` は `layout` を省ける。
 * 閉じている間は、main（TJ-6 の前）と同じ形と説明（`layout` は必ず。省いた形は zod で断る）。
 * `htmlOnly`（TJ-11。版 5）なら、HTML のスライドだけの形（`htmlOnlySchemas`）。
 */
export function slideSchemas(open: boolean, htmlOnly = false) {
  if (htmlOnly) return htmlOnlySchemas()
  const notYet = open ? '' : ' Not available yet: refused with "html_not_enabled".'
  const newLayout = open
    ? layout
        .optional()
        .describe(
          `Leave out for an HTML slide (write "html"). Layout slides (${LAYOUT_NAMES.join(', ')}) still work but will be removed; do not start new ones.`,
        )
    : layout
  const newSlide = z.strictObject({
    layout: newLayout,
    slots: SLOTS_SCHEMA.optional().describe('For a layout slide only.'),
    html: html
      .optional()
      .describe(
        open
          ? 'The slide as HTML: the content of <body> (no slots; "layout" can be left out). Up to 256 KiB.'
          : 'For layout html only (no slots): the content of <body>. Up to 256 KiB.',
      ),
    notes: notes.optional(),
    chapter: chapter.optional(),
  })
  const ops = z.discriminatedUnion('op', [
    z.strictObject({
      op: z.literal('add_slide'),
      after: slideId
        .nullable()
        .optional()
        .describe('Put it after this slide; null for the start; leave out for the end.'),
      layout: newLayout,
      slots: SLOTS_SCHEMA.optional(),
      html: html
        .optional()
        .describe(
          open ? 'The slide as HTML (no slots; "layout" can be left out).' : 'For layout html only (no slots).',
        ),
      notes: notes.optional(),
      chapter: chapter.optional(),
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
    z.strictObject({
      op: z.literal('set_notes'),
      slide: slideId,
      markdown: z.string().describe('The whole new speaker notes of the slide ("" empties them).'),
    }),
    z.strictObject({
      op: z.literal('set_chapter'),
      slide: slideId,
      title: z
        .string()
        .min(1)
        .nullable()
        .describe('Start a chapter at this slide with this title, rename it, or null to remove the chapter mark.'),
    }),
    z.strictObject({
      op: z.literal('set_html'),
      slide: slideId,
      html: html.describe('The whole new HTML of an HTML slide. Refused if the slide changed after base_version.'),
    }),
    z.strictObject({
      op: z.literal('replace_html'),
      slide: slideId,
      find: z.string().min(1).describe('Text that appears exactly once in the slide source.'),
      replace: z.string().describe('What it becomes.'),
    }),
    z.strictObject({ op: z.literal('set_theme'), theme: THEME_SCHEMA }),
    z.strictObject({
      op: z.literal('set_css'),
      css: z.string().describe(`The whole shared CSS for every HTML slide ("" empties it). Up to 64 KiB.${notYet}`),
    }),
  ])
  return { newSlide, ops }
}

/** 版 5（M4 の後）の形: HTML のスライドだけ。`layout` は省くか `html`。型の名前・`slots`・`set_slot`・`set_layout` は無い。 */
function htmlOnlySchemas() {
  const htmlLayout = z.literal('html').optional().describe('Leave out ("html" is accepted too).')
  const newSlide = z.strictObject({
    layout: htmlLayout,
    html: html.describe('The slide as HTML: the content of <body>. 1280 × 720 px. Up to 256 KiB.'),
    notes: notes.optional(),
    chapter: chapter.optional(),
  })
  const ops = z.discriminatedUnion('op', [
    z.strictObject({
      op: z.literal('add_slide'),
      after: slideId
        .nullable()
        .optional()
        .describe('Put it after this slide; null for the start; leave out for the end.'),
      layout: htmlLayout,
      html: html.describe('The slide as HTML: the content of <body>. Up to 256 KiB.'),
      notes: notes.optional(),
      chapter: chapter.optional(),
    }),
    z.strictObject({ op: z.literal('move_slide'), slide: slideId, after: slideId.nullable() }),
    z.strictObject({ op: z.literal('delete_slide'), slide: slideId }),
    z.strictObject({ op: z.literal('duplicate_slide'), slide: slideId }),
    z.strictObject({
      op: z.literal('set_notes'),
      slide: slideId,
      markdown: z.string().describe('The whole new speaker notes of the slide ("" empties them).'),
    }),
    z.strictObject({
      op: z.literal('set_chapter'),
      slide: slideId,
      title: z
        .string()
        .min(1)
        .nullable()
        .describe('Start a chapter at this slide with this title, rename it, or null to remove the chapter mark.'),
    }),
    z.strictObject({
      op: z.literal('set_html'),
      slide: slideId,
      html: html.describe('The whole new HTML of the slide. Refused if the slide changed after base_version.'),
    }),
    z.strictObject({
      op: z.literal('replace_html'),
      slide: slideId,
      find: z.string().min(1).describe('Text that appears exactly once in the slide source.'),
      replace: z.string().describe('What it becomes.'),
    }),
    z.strictObject({ op: z.literal('set_theme'), theme: THEME_SCHEMA }),
    z.strictObject({
      op: z.literal('set_css'),
      css: z.string().describe('The whole shared CSS for every slide ("" empties it). Up to 64 KiB.'),
    }),
  ])
  return { newSlide, ops }
}

const SCHEMAS = slideSchemas(HTML_SLIDES_OPEN, HTML_SLIDES_ONLY)
export const NEW_SLIDE_SCHEMA = SCHEMAS.newSlide
export const SLIDES_OP_SCHEMA = SCHEMAS.ops
