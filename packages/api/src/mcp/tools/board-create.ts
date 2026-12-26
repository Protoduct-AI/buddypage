// `board_create`（SPEC v06 2.3、3章 T3a-4）: 新しいボードを作って、意味の単位から中身を置く。中身は board-core.ts の
// `createBoardContent`。位置と大きさはサーバーが決める（`@app/board` の `layoutBoard`）。

import { BOARD_LIMITS } from '@app/board'
import { z } from 'zod'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { FOLDER_ID_DESCRIPTION, PLACEMENT_OFF, createPlaced } from './placement'
import { createBoardContent } from './board-core'
import { BOARD_ICON_HINT, BOARD_TITLE_ICON_SCHEMA, BOARD_UNIT_SCHEMA, LAYOUT_HINT_SCHEMA } from './board-schema'
import { KIND_USE_WHEN } from '../kinds-guide'

export const BOARD_CREATE_DESCRIPTION =
  KIND_USE_WHEN.board +
  'Creates a new whiteboard owned by the connected person and lays out its content from meaning units: sections ' +
  'with sticky notes, single notes, flows (boxes joined by arrows), timelines and texts. You never give positions or ' +
  'sizes: the service places everything without overlaps and sizes boxes to their text. Returns "id", "url", ' +
  '"version" and the ids of the units it placed ("units"). ' +
  `Up to ${BOARD_LIMITS.unitsPerRequest} units and ${BOARD_LIMITS.itemsPerRequest} notes, boxes and items per request; ` +
  'add more afterwards with board_edit (add_unit). If the answer says the board was created but the content was not ' +
  'written ("created" in the error), do not create it again: add the units with board_edit, or send the same request ' +
  'with the same "idempotency_key". With an "idempotency_key", sending the same request again returns the first ' +
  'board ("replayed": true) instead of creating another one. Check the result with board_read.\n' +
  'Icons: sections, notes, flow boxes, timeline items and the title ("titleIcon") take an optional "icon": a simple ' +
  'line icon drawn in the color of its text. Use "icon" instead of putting emoji in the text. ' +
  BOARD_ICON_HINT

export const boardCreate = defineTool({
  name: 'board_create',
  title: 'Create a board',
  description: BOARD_CREATE_DESCRIPTION,
  kind: 'write',
  adds: () => true,
  scope: 'artifacts:write',
  input: z.strictObject({
    title: z.string().max(200).optional().describe('The title (also shown at the top of the board). Default: empty.'),
    titleIcon: BOARD_TITLE_ICON_SCHEMA.optional(),
    layout: LAYOUT_HINT_SCHEMA.optional(),
    units: z.array(BOARD_UNIT_SCHEMA).optional().describe('What to put on the board, in reading order. Default: none.'),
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
      .describe('Optional. Send the same key again to repeat the request safely: only one board is created.'),
  }),
  projectsOff: PLACEMENT_OFF,
  async run(args, ctx) {
    return createPlaced(ctx, args, (c, a) =>
      createBoardContent(c, c.caller, { ...a, units: a.units as Record<string, unknown>[] | undefined }),
    )
  },
})
