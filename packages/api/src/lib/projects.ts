// プロジェクトの形と切り替え（SPEC_projects v07 の 5.3、5.5、10章「切り替えと判定」。T3a）。
//
// - **フォルダの口の判定は、切り替え `PROJECTS_MODE` ではなく、そのフォルダのプロジェクトの形で選ぶ。** 整理だけ（`projects`
//   の行が無いか、`shared_at` が空）なら今の `folder.read`・`folder.manage`。共有（止まっている間も）なら `decideFolder`。
//   ここの `folderShape` は、その形を、`decideFolder` と同じ決まりで読む（`decideFolder` は、見せない相手には形を返さない）。
// - 切り替えが止めるのは、新しい動きだけ（中のフォルダを消したときの行き先、上限 `topFolders` の確かめ、プロジェクトの口）。
//   `project_id` の手入れは、`off` の間も動かす。
// - 項目を共有のプロジェクトへ入れる（作る、移す）ときの、行き先の側の決まり（`entryDecision`）も、ここに置く。

import { type SQL, sql } from 'drizzle-orm'
import { type AccessFacts, type FolderDecision, type Principal, decideFolder } from '../authz'

export type ProjectsMode = 'off' | 'on'

/** 切り替え `PROJECTS_MODE`。`on`（前後の空白と大文字小文字は問わない）のときだけ `on`。無い・ほかの値は `off`。 */
export function projectsMode(env: { readonly PROJECTS_MODE?: unknown }): ProjectsMode {
  const raw = env.PROJECTS_MODE
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'on' ? 'on' : 'off'
}

/** プロジェクトの形。`organize`: 整理だけ。`shared`: 共有。`paused`: 共有が止まっている。 */
export type ProjectShape = 'organize' | 'shared' | 'paused'

export interface FolderShape {
  /** そのフォルダが入っているプロジェクト（いちばん上のフォルダ）の ID。写しが空の中のフォルダは null。 */
  readonly projectId: string | null
  readonly state: ProjectShape
}

/**
 * フォルダのプロジェクトの形（材料は `collectFacts` の `folderIds` に、そのフォルダを入れて読んだもの）。無ければ null。
 * 決まりは `decideFolder` と同じ: `project_id` が空なら、いちばん上は自分、中のフォルダは整理だけ。いちばん上のフォルダが
 * 同じ組織に無ければ整理だけ。
 */
export function folderShape(facts: AccessFacts, folderId: string): FolderShape | null {
  const folder = facts.folders.get(folderId)
  if (!folder) return null
  const projectId = folder.projectId ?? (folder.parentId === null ? folder.id : null)
  const row =
    projectId === null || facts.folders.get(projectId)?.orgId !== folder.orgId
      ? undefined
      : facts.projects.get(projectId)
  if (!row || row.sharedAt === null) return { projectId, state: 'organize' }
  return { projectId, state: row.pausedAt === null ? 'shared' : 'paused' }
}

/** 共有か（止まっている間も）。 */
export const isShared = (shape: FolderShape | null): boolean => shape !== null && shape.state !== 'organize'

/** SQL: フォルダ `folderId` の、プロジェクトの ID（`folderShape` と同じ決まり。無いフォルダは NULL）。 */
function projectIdSql(folderId: string): SQL {
  return sql`(SELECT COALESCE(pf."project_id", CASE WHEN pf."parent_id" IS NULL THEN pf."id" END)
    FROM "folders" pf WHERE pf."id" = ${folderId})`
}

/** SQL: フォルダ `folderId` の、プロジェクトの形（'organize'・'shared'・'paused'。無いフォルダは 'organize'）。 */
export function projectStateSql(folderId: string): SQL {
  return sql`COALESCE((
    SELECT CASE WHEN sp."paused_at" IS NULL THEN 'shared' ELSE 'paused' END
    FROM "folders" sf
    JOIN "folders" st ON st."id" = COALESCE(sf."project_id", CASE WHEN sf."parent_id" IS NULL THEN sf."id" END)
      AND st."org_id" = sf."org_id"
    JOIN "projects" sp ON sp."folder_id" = st."id" AND sp."shared_at" IS NOT NULL
    WHERE sf."id" = ${folderId}
  ), 'organize')`
}

/**
 * 書く文の条件: フォルダ `folderId` のプロジェクトが、判定したときと同じ（同じプロジェクトで、同じ形）。判定と書き込みの
 * 間に、共有に切り替わった・止まった・動かされたときは、書かない。
 */
export function sameShapeSql(folderId: string, shape: FolderShape): SQL {
  return sql`(${projectIdSql(folderId)} IS ${shape.projectId} AND ${projectStateSql(folderId)} = ${shape.state})`
}

/**
 * 項目を、フォルダ `folderId` へ入れる（中で作る、外から移す）ときの、行き先の側の判定（SPEC_projects 5.3 の「項目の出し入れ」、
 * 7章、9.1）。材料には、そのフォルダを `folderIds` で入れておく。
 *
 * - 行き先が整理だけ・直下・無いフォルダ・出る元と同じプロジェクト（`fromProjectId`）なら null（確かめは要らない。今と同じ）。
 *   出る側のプロジェクトの決まりは通さない（止まっている間も出せる）。
 * - 行き先が別の共有のプロジェクトなら `project.items.add`（組織のメンバーで、編集より上。止まっていれば `project_paused`）。
 * - 通っても、API キーと OAuth からは人の承認が要る（7章）。ここは承認の行を作らず、`needs_approval` として返す（口は
 *   403 `approval_required`。MCP の道具が、それを受けて承認を頼む。T6）。
 * - 例外（T6）: 行き先が、人が画面で決めた置き場のプロジェクト（`placementProjectId`。lib/agent-folder.ts が決める）なら、
 *   承認は要らない（通った判定をそのまま返す）。
 */
export function entryDecision(
  facts: AccessFacts,
  principal: Principal,
  folderId: string | null,
  fromProjectId: string | null,
  now: number,
  placementProjectId: string | null = null,
): { shape: FolderShape; decision: FolderDecision } | null {
  if (folderId === null) return null
  const shape = folderShape(facts, folderId)
  if (shape === null || !isShared(shape)) return null
  if (fromProjectId !== null && shape.projectId === fromProjectId) return null
  const decision = decideFolder(facts, principal, folderId, 'project.items.add', now)
  if (
    decision.ok &&
    principal.via !== 'session' &&
    !(placementProjectId !== null && shape.projectId === placementProjectId)
  ) {
    const { projectId, projectState, projectRole } = decision
    return {
      shape,
      decision: {
        ok: false,
        outcome: 'needs_approval',
        approval: 'share_widen',
        role: decision.role,
        orgRole: decision.orgRole,
        expiresAt: decision.expiresAt,
        projectId,
        projectState,
        projectRole,
      },
    }
  }
  return { shape, decision }
}

/** エージェント（API キー、OAuth）が、人の承認を待てば入れられる（承認を頼める）判定か。 */
export const needsEntryApproval = (decision: FolderDecision): boolean =>
  !decision.ok && 'outcome' in decision && decision.outcome === 'needs_approval'

/** 判定が「無いのと同じ」（404）か。役割の無い共有のプロジェクトには、あることを言わない（口は、無いフォルダと同じ答え）。 */
export const isHiddenDecision = (decision: FolderDecision): boolean =>
  !decision.ok && 'status' in decision && decision.status === 404

/**
 * 項目を、フォルダ `folderId` へ入れる文の条件（作る、移す）。`shape` は、判定したときの行き先の形。渡さなければ、
 * 行き先が整理だけのときだけ書く（判定をしていない道からは、共有のプロジェクトへ入らない）。直下（null）は条件なし。
 */
export function entryGuardSql(folderId: string | null, shape?: FolderShape | null): SQL | undefined {
  if (folderId === null) return undefined
  return shape ? sameShapeSql(folderId, shape) : sql`${projectStateSql(folderId)} = 'organize'`
}
