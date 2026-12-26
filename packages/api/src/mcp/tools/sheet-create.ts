// `sheet_create`（TS-3。SPEC v07 6.3）: 新しいシート（表計算）を作って、シートと値・式を並べる。中身は sheet-core.ts の
// `createSheetContent`。

import { MAX_SHEETS } from '@app/sheet'
import { z } from 'zod'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { FOLDER_ID_DESCRIPTION, PLACEMENT_OFF, createPlaced } from './placement'
import { createSheetContent } from './sheet-core'
import { NEW_SHEET_SCHEMA } from './sheet-schema'
import { KIND_USE_WHEN } from '../kinds-guide'

export const SHEET_CREATE_DESCRIPTION =
  KIND_USE_WHEN.sheet +
  'Creates a new sheet (spreadsheet) owned by the connected person. Give the sheets (tabs) in order, each with a ' +
  'name and rows of values or formulas from A1 (formulas start with "="; see sheet_edit). Returns "id", "url", ' +
  `"version" and the sheet ids. Up to ${MAX_SHEETS} sheets; with no sheets, one empty "Sheet1" is made. ` +
  '"timezone" (IANA, default Asia/Tokyo) is used by NOW, TODAY and dates. If the answer says the sheet was created ' +
  'but its content was not written ("created" in the error), do not create it again: write with sheet_edit, or send ' +
  'the same request with the same "idempotency_key". Check the result with sheet_read.'

export const sheetCreate = defineTool({
  name: 'sheet_create',
  title: 'Create a sheet',
  description: SHEET_CREATE_DESCRIPTION,
  kind: 'write',
  adds: () => true,
  scope: 'artifacts:write',
  input: z.strictObject({
    title: z.string().max(200).optional().describe('The title (the name in the list). Default: empty.'),
    sheets: z.array(NEW_SHEET_SCHEMA).max(MAX_SHEETS).optional().describe('The sheets, in order.'),
    timezone: z.string().min(1).max(64).optional().describe('IANA time zone. Default: Asia/Tokyo.'),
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
      .describe('Optional. Send the same key again to repeat the request safely: only one sheet is created.'),
  }),
  projectsOff: PLACEMENT_OFF,
  async run(args, ctx) {
    return createPlaced(ctx, args, (c, a) =>
      createSheetContent(c, c.caller, { ...a, sheets: a.sheets as Record<string, unknown>[] | undefined }),
    )
  },
})
