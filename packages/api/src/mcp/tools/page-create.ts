// `page_create`（TP-3。SPEC v07 4.6）: 新しいページを作って、形とソースを入れる。中身は page-core.ts の `createPageContent`。

import { PAGE_LIMITS } from '@app/shared'
import { z } from 'zod'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { FOLDER_ID_DESCRIPTION, PLACEMENT_OFF, createPlaced } from './placement'
import { createPageContent } from './page-core'
import { PAGE_FORMAT_SCHEMA } from './page-schema'
import { KIND_USE_WHEN } from '../kinds-guide'

export const PAGE_CREATE_DESCRIPTION =
  KIND_USE_WHEN.page +
  'Creates a new page owned by the connected person: code that people see running in the app (an HTML page, a ' +
  'React component, an SVG image or a Mermaid diagram). It runs in a sandbox with no network: only the libraries ' +
  'the service provides (see get_guide "pages"). Returns "id", "url" and "version". ' +
  `The source can be up to ${PAGE_LIMITS.sourceBytes} bytes (UTF-8). If the answer says the page was created but ` +
  'the source was not written ("created" in the error), do not create it again: write it with page_edit, or send ' +
  'the same request with the same "idempotency_key". Check the result with page_read.'

export const pageCreate = defineTool({
  name: 'page_create',
  title: 'Create a page',
  description: PAGE_CREATE_DESCRIPTION,
  kind: 'write',
  adds: () => true,
  scope: 'artifacts:write',
  input: z.strictObject({
    title: z.string().max(200).optional().describe('The page title (the name in the list). Default: empty.'),
    format: PAGE_FORMAT_SCHEMA.optional().describe('html, react, svg or mermaid. Default: html.'),
    source: z.string().max(PAGE_LIMITS.sourceBytes).optional().describe('The source. Default: empty.'),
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
      .describe('Optional. Send the same key again to repeat the request safely: only one page is created.'),
  }),
  projectsOff: PLACEMENT_OFF,
  async run(args, ctx) {
    return createPlaced(ctx, args, (c, a) => createPageContent(c, c.caller, a))
  },
})
