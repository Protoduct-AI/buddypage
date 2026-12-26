// `move_artifact`（SPEC_projects v12 の 7章。T6。引数はほかの1件の道具と同じ `id`）: 自分の項目を、フォルダへ移す。
//
// 決まり:
// - 移すのは、項目の経路（routes/artifacts.ts の `PATCH /artifacts/:id`）の同じ書き込みを、呼んだエージェントとして通す
//   （`callShareRoute`）。持ち主だけ（`meta.move`）・`meta_rev` の照合・行き先が同じ組織・行き先のプロジェクトの決まり・
//   監査が、画面からの移動と同じに動く。範囲は `artifacts:write`。
// - 共有のプロジェクトへ外から入れるのは、人の承認が要る（7章。置き場のプロジェクトだけは要らない）。経路が 403
//   `approval_required` で断ったときだけ、移す承認を頼む（routes/approvals.ts の `requestMoveApproval`）。
// - 共有が止まっていれば 409 `project_paused`。見えないフォルダは、無いフォルダと同じ答え（`folder_not_found`）。

import { API_STATUS } from '@app/shared'
import { z } from 'zod'
import { collectFacts } from '../../authz'
import { projectOfFolder } from '../../lib/artifact-list'
import { folderShape } from '../../lib/projects'
import { artifacts as artifactRoutes } from '../../routes/artifacts'
import { callShareRoute, requestMoveApproval } from '../../routes/approvals'
import type { AppEnv } from '../../types'
import type { Hono } from 'hono'
import { defineTool, fail, notFound, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { passOnRoute } from './route-call'

export const MOVE_ARTIFACT_DESCRIPTION =
  'Moves one item you own into a folder ("folderId" from list_projects) or to the top of the organization ' +
  '(folderId null). Send "metaRev" from list_artifacts or get_artifact. Putting an item into a shared project from ' +
  'outside makes it visible to every member of that project ("hasGuests" in list_projects: people outside the ' +
  "organization too), so it needs a person's approval, except for the folder the person chose for agents (whoami " +
  '"defaultFolderId"). Then the answer is "approval_required" with an "approvalUrl": nothing has moved yet. Give ' +
  'the URL to the person and wait. "project_paused" means that project\'s sharing is paused; ask the person.'

/** 道具を作る。テストが、項目の経路（時計）を差し替えたものを渡せるように。 */
export function createMoveArtifactTool(routes: Hono<AppEnv> = artifactRoutes) {
  return defineTool({
    name: 'move_artifact',
    title: 'Move an item to a folder',
    description: MOVE_ARTIFACT_DESCRIPTION,
    kind: 'write',
    scope: 'artifacts:write',
    projectsOnly: true,
    input: z.strictObject({
      id: z.string().regex(TOOL_ID_PATTERN).describe('The id from list_artifacts.'),
      metaRev: z
        .number()
        .int()
        .min(0)
        .describe('The "metaRev" from list_artifacts or get_artifact. If it changed since, read again.'),
      folderId: z
        .string()
        .regex(TOOL_ID_PATTERN)
        .nullable()
        .describe('The folder to move it into (from list_projects), or null for the top of the organization.'),
    }),
    async run(args, ctx) {
      const { db, caller, env } = ctx
      const result = await callShareRoute(
        routes,
        env,
        db,
        caller,
        'PATCH',
        `/artifacts/${encodeURIComponent(args.id)}`,
        {
          metaRev: args.metaRev,
          folderId: args.folderId,
        },
      )
      if (result.status === 200) {
        const view = result.body as { id: string; orgId: string; folderId: string | null; metaRev: number }
        return ok({
          status: 'moved',
          id: view.id,
          folderId: view.folderId,
          metaRev: view.metaRev,
          project: await projectOfFolder(db, caller.userId, view.orgId, view.folderId),
        })
      }
      if (!(result.status === API_STATUS.forbidden && result.body.error === 'approval_required') || !args.folderId) {
        return passOnRoute(result)
      }
      // 共有のプロジェクトへ入れる。行き先のプロジェクトを読んで、承認を頼む（頼む中でも、もう一度確かめる）。
      const folderId = args.folderId
      const { facts } = await collectFacts(db, { principals: [caller], folderIds: [folderId] })
      const projectId = folderShape(facts, folderId)?.projectId ?? null
      const orgId = facts.folders.get(folderId)?.orgId
      if (projectId === null || orgId === undefined) return passOnRoute(result)
      const asked = await requestMoveApproval({
        db,
        requester: caller,
        artifactId: args.id,
        metaRev: args.metaRev,
        folderId,
        projectId,
        origin: ctx.origin,
        now: ctx.now(),
      })
      if (!asked.ok) {
        if (asked.status === API_STATUS.notFound) return notFound()
        return fail(asked.status, asked.body)
      }
      return ok({
        status: 'approval_required',
        message:
          'Nothing has moved yet. Putting it in this shared project makes it visible to every project member, so a ' +
          'person has to approve it first. Give "approvalUrl" to the person, ask them to open it and decide, and wait.',
        approvalId: asked.approvalId,
        approvalUrl: asked.url,
        expiresAt: asked.expiresAt,
        folderId,
        project: await projectOfFolder(db, caller.userId, orgId, folderId),
      })
    },
  })
}

export const moveArtifact = createMoveArtifactTool()
