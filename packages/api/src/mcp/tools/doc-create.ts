// `doc_create`（SPEC v04 7.1、v05 T2a-4）: 新しい文書を作って、中身を入れる。中身は doc-core.ts の `createDoc`。
// 新しい文書は、部屋が空の段落1つで始める。その段落を中身に差し替える（T2a-3 の報告 2.2）。

import { z } from 'zod'
import { defineTool } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { FOLDER_ID_DESCRIPTION, PLACEMENT_OFF, createPlaced } from './placement'
import { DOC_SERVICE_DEPS, type DocServiceDeps, EDIT_MAX_CHARS, createDoc } from './doc-core'
import { KIND_USE_WHEN } from '../kinds-guide'

export const DOC_CREATE_DESCRIPTION =
  KIND_USE_WHEN.doc +
  'Creates a new document owned by the connected person, with Markdown content, and returns its "id", "url" and ' +
  '"version". A new document starts with one empty paragraph; the content replaces it. ' +
  `Content can be up to ${EDIT_MAX_CHARS} characters; add more afterwards with doc_edit (insert_after). ` +
  'Links must be http, https, mailto or #…; images can only point to attachments. Callouts, image captions and ' +
  'image rows are supported, for example "> [!NOTE]" then "> text", and ![a](attachment:ID "Caption") ' +
  '![b](attachment:ID) alone on one line for two images side by side (see get_guide). Markdown that documents do ' +
  'not support (footnotes, <details>, other HTML and more; see get_guide) is not refused: it is kept as plain ' +
  'text or left out, and the answer names it in "markdown_losses" (kind and count). If the answer says the document ' +
  'was created but the content was not written ("created" in the error), do not create it again: write the content ' +
  'with doc_edit, or send the same request with the same "idempotency_key". With an "idempotency_key", sending the ' +
  'same request again (for example after a lost answer) returns the first document ("replayed": true) instead of ' +
  'creating another one. Without a key, look for the document with list_artifacts before creating it again.'

export function createDocCreateTool(deps: DocServiceDeps = DOC_SERVICE_DEPS) {
  return defineTool({
    name: 'doc_create',
    title: 'Create a document',
    description: DOC_CREATE_DESCRIPTION,
    kind: 'write',
    adds: () => true,
    scope: 'artifacts:write',
    input: z.strictObject({
      title: z.string().max(200).optional().describe('The title. Default: empty.'),
      markdown: z.string().optional().describe('The content. Default: one empty paragraph.'),
      orgId: z
        .string()
        .regex(TOOL_ID_PATTERN)
        .optional()
        .describe(
          'Which organization to create it in: an id from whoami "orgs" (owner, admin or member). Default: whoami "defaultOrgId" (the same every time; not the organization open in the app).',
        ),
      folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional().describe(FOLDER_ID_DESCRIPTION),
      stream: z.boolean().optional().describe('Show the writing a little at a time. Default false.'),
      idempotency_key: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe('Optional. Send the same key again to repeat the request safely: only one document is created.'),
    }),
    projectsOff: PLACEMENT_OFF,
    async run(args, ctx) {
      return createPlaced(ctx, args, (c, a) => createDoc(c, c.caller, a, deps))
    },
  })
}

export const docCreate = createDocCreateTool()
