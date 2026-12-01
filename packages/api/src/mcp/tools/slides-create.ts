// `slides_create`（TL-3。SPEC v07 5.3）: 新しいスライドのデッキを作って、スライドを並べる。中身は slides-core.ts の
// `createSlidesContent`。位置と大きさは型が決める（エージェントは型と欄の文だけを渡す）。

import { MAX_SLIDES } from '@app/slides'
import { z } from 'zod'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { createSlidesContent } from './slides-core'
import { NEW_SLIDE_SCHEMA } from './slides-schema'

export const SLIDES_CREATE_DESCRIPTION =
  'Creates a new slide deck owned by the connected person. Each slide is a layout (title, section, content, ' +
  'two_column, image_left, image_right) with Markdown for the slots it shows; positions and sizes come from the ' +
  'layout. Returns "id", "url", "version" and the slide ids in order. ' +
  `Up to ${MAX_SLIDES} slides. Slots accept only some Markdown (see slides_edit and get_guide "slides"). If the ` +
  'answer says the deck was created but the slides were not written ("created" in the error), do not create it ' +
  'again: add slides with slides_edit, or send the same request with the same "idempotency_key". Check the result ' +
  'with slides_read.'

export const slidesCreate = defineTool({
  name: 'slides_create',
  title: 'Create a slide deck',
  description: SLIDES_CREATE_DESCRIPTION,
  kind: 'write',
  adds: () => true,
  scope: 'artifacts:write',
  input: z.strictObject({
    title: z.string().max(200).optional().describe('The deck title (the name in the list). Default: empty.'),
    slides: z.array(NEW_SLIDE_SCHEMA).max(MAX_SLIDES).optional().describe('The slides, in order. Default: none.'),
    orgId: z
      .string()
      .regex(TOOL_ID_PATTERN)
      .optional()
      .describe(
        'Which organization to create it in: an id from whoami "orgs" (owner, admin or member). Default: whoami "defaultOrgId" (the same every time; not the organization open in the app).',
      ),
    folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional().describe('A folder in that organization.'),
    idempotency_key: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional. Send the same key again to repeat the request safely: only one deck is created.'),
  }),
  async run(args, ctx) {
    return createSlidesContent(ctx, ctx.caller, {
      ...args,
      slides: args.slides as Record<string, unknown>[] | undefined,
    })
  },
})
