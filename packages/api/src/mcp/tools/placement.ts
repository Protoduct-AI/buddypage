// 作る道具の置き場（SPEC_projects v12 の 7章「エージェントの置き場の決まり」、9.4。T6）。5つの作る道具
// （`doc_create`・`board_create`・`slides_create`・`sheet_create`・`page_create`）が、中身を作る前後に通す。
//
// 決まり（7章の流れ図）:
// - `folderId` を言わない: 人が画面で決めた置き場が今使えればそこ（共有のプロジェクトでも承認なし）、無ければ組織の直下。
// - 置き場のプロジェクトの共有が止まっている（置き場でも、言ったフォルダでも）: 直下に作り、`project` は null、理由
//   `project_paused` を添える。承認は頼まない。
// - `folderId` が、置き場でない共有のプロジェクトの中: 直下に作り、そのフォルダへ移す承認を頼む（`pendingApproval`）。
// - それ以外（直下・整理だけのフォルダ・同じ置き場のプロジェクト・見えないフォルダ）: そのまま中身の作りに渡す（見えない
//   フォルダは、作りが「無いフォルダ」と同じに断る）。
// - 切り替え `PROJECTS_MODE` が `off` の間は、置き場は無いのと同じで、`project` も添えない（今までと同じ答え）。
// 答えには、作った項目のプロジェクト（`project`。自分に見えるときだけ。無ければ null）を添える。

import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { collectFacts } from '../../authz'
import { defaultOrgFor } from '../../db/my-orgs'
import { artifacts } from '../../db/schema'
import { resolvePlacement } from '../../lib/agent-folder'
import { projectOfFolder } from '../../lib/artifact-list'
import { entryDecision, needsEntryApproval, projectsMode } from '../../lib/projects'
import { requestMoveApproval } from '../../routes/approvals'
import { type ToolContext, type ToolOutcome, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'

/** 作る道具の `folderId` の説明（5つで同じ）。 */
export const FOLDER_ID_DESCRIPTION =
  'A folder in that organization (from list_projects), or null for the top of the organization. Default: the ' +
  'folder the person chose for agents (whoami "defaultFolderId"), else the top. A folder in a shared project other ' +
  'than that one needs a person\'s approval: the item is created at the top and the answer has "pendingApproval".'

/**
 * 切り替えが `on` でない配置での、作る道具の形（SPEC_oss_release v01 7章）。`folderId` の説明を、プロジェクトの前の文に戻す
 * （置き場も承認も無い。今までと同じ）。
 */
export const PLACEMENT_OFF = {
  input: <S extends z.ZodObject>(input: S): z.ZodObject =>
    input.extend({
      folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional().describe('A folder in that organization.'),
    }),
}

/** 作る道具の、置き場に関わる入力。 */
export interface PlacementInput {
  orgId?: string | undefined
  folderId?: string | null | undefined
}

/** 作る道具の中身の作り（`placementProjectId` つきの文脈と、決めた入力で呼ぶ）。 */
export type CreateRun<I extends PlacementInput> = (
  ctx: ToolContext & { placementProjectId: string | null },
  input: I,
) => Promise<ToolOutcome>

const PAUSED_NOTE =
  'The project sharing is paused, so the item was created at the top of the organization instead. ' +
  'Nothing was moved; ask the person what to do.'

const PENDING_NOTE =
  'The item was created at the top of the organization. Putting it in that shared project makes it visible to every ' +
  'project member, so a person has to approve it first. Give "approvalUrl" to the person and wait.'

/** 置き場の決まりを通して作る。 */
export async function createPlaced<I extends PlacementInput>(
  ctx: ToolContext,
  input: I,
  run: CreateRun<I>,
): Promise<ToolOutcome> {
  if (projectsMode(ctx.env) !== 'on') return run({ ...ctx, placementProjectId: null }, input)
  const orgId = input.orgId ?? (await defaultOrgFor(ctx.db, ctx.caller.userId))
  // 組織が決まらない: 作りが `org_required` で断る。
  if (orgId === null) return run({ ...ctx, placementProjectId: null }, input)
  const now = ctx.now()

  let folderId: string | null = input.folderId ?? null
  let placementProjectId: string | null = null
  let reason: 'project_paused' | null = null
  /** 作ってから、移す承認を頼む行き先。 */
  let pending: { folderId: string; projectId: string } | null = null

  if (input.folderId === undefined) {
    const placement = await resolvePlacement(ctx.db, ctx.env, ctx.caller, orgId, now)
    if (placement.kind === 'ok') {
      folderId = placement.folderId
      placementProjectId = placement.shape.state === 'shared' ? placement.shape.projectId : null
    } else if (placement.kind === 'paused') {
      folderId = null
      reason = 'project_paused'
    } else {
      folderId = null
    }
  } else if (input.folderId !== null) {
    const target = input.folderId
    const placement = await resolvePlacement(ctx.db, ctx.env, ctx.caller, orgId, now)
    const placedProject =
      placement.kind === 'ok' && placement.shape.state === 'shared' ? placement.shape.projectId : null
    const { facts } = await collectFacts(ctx.db, { principals: [ctx.caller], folderIds: [target] })
    const folder = facts.folders.get(target)
    const entry = folder && folder.orgId === orgId ? entryDecision(facts, ctx.caller, target, null, now) : null
    if (entry && !entry.decision.ok) {
      if (needsEntryApproval(entry.decision)) {
        if (placedProject !== null && entry.shape.projectId === placedProject) {
          placementProjectId = placedProject
        } else if (entry.shape.projectId !== null) {
          pending = { folderId: target, projectId: entry.shape.projectId }
          folderId = null
        }
      } else if ('outcome' in entry.decision && entry.decision.outcome === 'project_paused') {
        folderId = null
        reason = 'project_paused'
      }
    }
  }

  const created = await run({ ...ctx, placementProjectId }, { ...input, orgId, folderId })
  if (!created.ok) return created
  const data = created.data as { id?: unknown }
  const project = await projectOfFolder(ctx.db, ctx.caller.userId, orgId, folderId)
  const extra: Record<string, unknown> = { project }
  if (reason) extra.reason = reason
  if (reason) extra.note = PAUSED_NOTE
  if (pending && typeof data.id === 'string') {
    const id = data.id
    const [row] = await ctx.db
      .select({ metaRev: artifacts.metaRev })
      .from(artifacts)
      .where(and(eq(artifacts.id, id), eq(artifacts.orgId, orgId)))
      .limit(1)
    const asked = row
      ? await requestMoveApproval({
          db: ctx.db,
          requester: ctx.caller,
          artifactId: id,
          metaRev: row.metaRev,
          folderId: pending.folderId,
          projectId: pending.projectId,
          origin: ctx.origin,
          now: ctx.now(),
        })
      : null
    if (asked?.ok) {
      const target = await projectOfFolder(ctx.db, ctx.caller.userId, orgId, pending.folderId)
      extra.pendingApproval = {
        approvalId: asked.approvalId,
        approvalUrl: asked.url,
        expiresAt: asked.expiresAt,
        folderId: pending.folderId,
        project: target,
      }
      extra.note = PENDING_NOTE
    } else {
      // 頼めなかった（その間に役割が変わった等）。項目は直下にある。移すのは move_artifact でやり直せる。
      extra.pendingApproval = null
      extra.note =
        'The item was created at the top of the organization, but the move into that folder could not be requested. ' +
        'Try move_artifact.'
    }
  }
  return ok({ ...(created.data as object), ...extra })
}
