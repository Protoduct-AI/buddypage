// `slides_create`（TL-3。SPEC v07 5.3）: 新しいスライドのデッキを作って、スライドを並べる。中身は slides-core.ts の
// `createSlidesContent`。位置と大きさは型が決める（エージェントは型と欄の文だけを渡す）。
// TJ-6（SPEC_slides_ext_v03 7.1）: HTML のスライドが開いた後（M3）は、1回で、HTML を先に勧める形にする（`html` だけの1枚、
// `starter` で土台の CSS を写し込む）。閉じている間（版 3。M3 の前、または戻したあと）は、説明も動きも今のまま。

import { MAX_SLIDES, STARTER_CSS, utf8Bytes } from '@app/slides'
import { z } from 'zod'
import { defineTool } from '../tool'
import { KIND_USE_WHEN } from '../kinds-guide'
import { TOOL_ID_PATTERN } from '../untrusted'
import { FOLDER_ID_DESCRIPTION, PLACEMENT_OFF, createPlaced } from './placement'
import { createSlidesContent, layoutRemovedOutcome } from './slides-core'
import { HTML_SLIDES_ONLY, HTML_SLIDES_OPEN, NOT_YET, slideSchemas, THEME_SCHEMA } from './slides-schema'

const LAYOUT_DESCRIPTION =
  'Creates a new slide deck owned by the connected person. Each slide is a layout (title, section, content, ' +
  'two_column, image_left, image_right) with Markdown for the slots it shows; positions and sizes come from the ' +
  'layout. Returns "id", "url", "version" and the slide ids in order. ' +
  'A slide can also have "notes" (speaker notes in Markdown) and "chapter" (a chapter starts at that slide). Bodies ' +
  'take Markdown tables and one ```chart block. '

const HTML_CORE =
  'Creates a new slide deck owned by the connected person, with all its slides in one call. Write each slide as ' +
  'HTML on a 1280 × 720 canvas: {"html": "<div class=\\"slide\\">…</div>", "notes": "…", "chapter": "…"} (the ' +
  'content of <body>; no scripts, nothing loaded from outside). Put numbers in <bp-chart> (bar, line, pie). ' +
  `"starter" (default true) copies the starter CSS (${Math.ceil(utf8Bytes(STARTER_CSS) / 1024)} KiB: .slide, ` +
  '.bp-title, .bp-cards, .bp-kpi, .bp-table, .bp-steps and more, all from the theme variables) to the start of the ' +
  'deck "css", where you and people can read and change it. Optional deck "theme" (colors, fonts, space, radius; ' +
  'colors need enough contrast) and "css" (added after the starter). Call get_guide "slides" first for the rules ' +
  'and examples. Returns "id", "url", "version" and the slide ids in order; "notices" lists what may look wrong ' +
  '(small text, text past the edge, too much text, no speaker notes). '

const HTML_DESCRIPTION = `${HTML_CORE}Layout slides (layout + slots) still work but will be removed: do not start new ones. `

/** 道具の説明（門が開いているかで変わる。テストは開いた形も見る）。`htmlOnly`（版 5）は型の話を書かない（TJ-11）。 */
export function slidesCreateDescription(open: boolean, htmlOnly = false): string {
  if (htmlOnly) {
    return (
      KIND_USE_WHEN.slides +
      HTML_CORE +
      `Up to ${MAX_SLIDES} slides. If the answer says the deck was created but the slides were not written ` +
      '("created" in the error), do not create it again: add slides with slides_edit, or send the same request with ' +
      'the same "idempotency_key". Check the result with slides_read.'
    )
  }
  return (
    KIND_USE_WHEN.slides +
    (open ? HTML_DESCRIPTION : LAYOUT_DESCRIPTION) +
    `Up to ${MAX_SLIDES} slides. ${open ? 'Layout slots' : 'Slots'} accept only some Markdown (see slides_edit and get_guide "slides"). If the ` +
    'answer says the deck was created but the slides were not written ("created" in the error), do not create it ' +
    'again: add slides with slides_edit, or send the same request with the same "idempotency_key". Check the result ' +
    'with slides_read.'
  )
}

export const SLIDES_CREATE_DESCRIPTION = slidesCreateDescription(HTML_SLIDES_OPEN, HTML_SLIDES_ONLY)

/**
 * 道具を作る。`open`（HTML のスライドが開いている）の時だけ、`starter` と layout を省いた1枚を受ける。閉じている間は main
 * （TJ-6 の前）と同じ形と説明。本番は `HTML_SLIDES_OPEN`（読み込み時の定数）。テストは開いた形を作って渡す。
 */
export function createSlidesCreateTool(open: boolean, htmlOnly = false) {
  return defineTool({
    name: 'slides_create',
    title: 'Create a slide deck',
    description: slidesCreateDescription(open, htmlOnly),
    kind: 'write',
    adds: () => true,
    // 版 5（M4 の後）: 型の枚は、形の確かめより先に `layout_removed` で断る（TJ-11。版 4 までは何もしない）。
    screen: (raw) => layoutRemovedOutcome({ slides: (raw as { slides?: unknown } | null)?.slides }),
    scope: 'artifacts:write',
    input: z.strictObject({
      title: z.string().max(200).optional().describe('The deck title (the name in the list). Default: empty.'),
      slides: z
        .array(slideSchemas(open, htmlOnly).newSlide)
        .max(MAX_SLIDES)
        .optional()
        .describe('The slides, in order. Default: none.'),
      theme: THEME_SCHEMA.optional(),
      css: z
        .string()
        .optional()
        .describe(
          htmlOnly
            ? 'Shared CSS for every slide. Up to 64 KiB with the starter CSS. Default: none.'
            : open
              ? 'Shared CSS for every HTML slide (not for layout slides). Up to 64 KiB with the starter CSS. Default: none.'
              : `Shared CSS for every HTML slide (not for layout slides). Up to 64 KiB. Default: none.${NOT_YET}`,
        ),
      ...(open
        ? {
            starter: z
              .boolean()
              .optional()
              .describe(
                'Copy the starter CSS for HTML slides (classes .slide, .bp-title, .bp-cards and more) to the start of "css". Default: true. Set false to write all the CSS yourself.',
              ),
          }
        : {}),
      orgId: z
        .string()
        .regex(TOOL_ID_PATTERN)
        .optional()
        .describe(
          'Which organization to create it in: an id from whoami "orgs" (owner, admin or member). Default: whoami "defaultOrgId" (the same every time; not the organization open in the app).',
        ),
      folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional().describe(FOLDER_ID_DESCRIPTION),
      idempotency_key: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe('Optional. Send the same key again to repeat the request safely: only one deck is created.'),
    }),
    projectsOff: PLACEMENT_OFF,
    async run(args, ctx) {
      return createPlaced(ctx, args, (c, a) =>
        createSlidesContent(c, c.caller, {
          ...a,
          slides: a.slides as Record<string, unknown>[] | undefined,
          theme: a.theme as Record<string, unknown> | undefined,
          // 閉じている時は欄が無い（写さない）。
          starter: open ? ((a as { starter?: boolean }).starter ?? true) : false,
        }),
      )
    },
  })
}

export const slidesCreate = createSlidesCreateTool(HTML_SLIDES_OPEN, HTML_SLIDES_ONLY)
