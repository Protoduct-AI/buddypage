// `project_create`（SPEC_projects v12 の 7章。T6）: 組織に、新しいプロジェクト（いちばん上のフォルダ。整理だけ）を作る。
//
// 決まり:
// - 作るのは、フォルダの経路（routes/folders.ts の `POST /folders`、親なし）の同じ書き込みを、呼んだエージェントとして
//   通す（`callShareRoute`）。組織の `folder.manage`・上限 `topFolders`（403 `limit_reached`。本文をそのまま返す。
//   エージェントは `message`・`fix` を人に伝える）・監査が、画面から作るのと同じに動く。範囲は `artifacts:write`。
// - 作ったプロジェクトは整理だけ（共有にするのは、人が画面で）。人の承認は要らない（だれにも何も見せない）。
// - 切り替え `PROJECTS_MODE` が `on` でない間は、道具の一覧に出ない（呼ばれても `projects_off`。mcp/tool.ts の `projectsOnly`）。

import { z } from 'zod'
import { callShareRoute } from '../../routes/approvals'
import { folders as folderRoutes } from '../../routes/folders'
import { defineTool, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { passOnRoute } from './route-call'

export const projectCreate = defineTool({
  name: 'project_create',
  title: 'Create a project',
  description:
    'Creates a new project (a top-level folder, only for organizing; a person can share it later in the app) in ' +
    'one organization and returns its "id". It is not shared with anyone. Check "canCreate" in list_projects ' +
    'first. If the answer is "limit_reached", tell the person its "message" and "fix"; do not retry.',
  kind: 'write',
  scope: 'artifacts:write',
  projectsOnly: true,
  input: z.strictObject({
    name: z.string().min(1).max(200).describe('The project name.'),
    orgId: z.string().regex(TOOL_ID_PATTERN).describe('The organization: an id from whoami "orgs".'),
  }),
  async run(args, ctx) {
    const result = await callShareRoute(folderRoutes, ctx.env, ctx.db, ctx.caller, 'POST', '/folders', {
      orgId: args.orgId,
      name: args.name,
      parentId: null,
    })
    if (result.status !== 201) return passOnRoute(result)
    const body = result.body as { id: string; name: string; orgId: string }
    return ok({ id: body.id, name: body.name, orgId: body.orgId, state: 'off' })
  },
})
