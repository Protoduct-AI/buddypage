// エージェントの置き場（SPEC_projects v12 の 5章 `users.preferences.agentFolderByOrg`、6章 `PUT /api/me/agent-folder`、
// 7章「エージェントの置き場の決まり」、9.4「置き場が使えなくなった」。T6）。
//
// - 置き場は、人が画面（「エージェントとつなぐ」）で、組織ごとに1つ選ぶ。`users.preferences` の `agentFolderByOrg`
//   （組織の ID → フォルダの ID）。書けるのは人（セッション）だけ。エージェントの道具からは書けない。
// - 使えるかは、使うたびに決め直す（`placementIn`）: そのフォルダが同じ組織にあり、呼んだ人（API キー・OAuth なら、その
//   範囲も重ねて）が、そこに項目を入れられる（`project.items.add`）こと。共有が止まっていれば `paused`。見えない・消えた・
//   外された・役割が足りないなら `none`（直下に作る）。
// - 切り替え `PROJECTS_MODE` が `off` の間は、置き場は無いのと同じ（読まない。画面にも出さない）。

import { sql, eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type AccessFacts, type Principal, collectFacts, decideFolder } from '../authz'
import { users } from '../db/schema'
import { type FolderShape, folderShape, projectsMode } from './projects'

/** `users.preferences` の中の、置き場の欄。 */
export const AGENT_FOLDER_PREF = 'agentFolderByOrg'

export type Placement =
  /** 置き場が無い（決めていない、使えなくなった、切り替えが `off`）。直下に作る。 */
  | { kind: 'none'; folderId: string | null }
  /** 置き場に作れる。`shape` は、そのフォルダのプロジェクトの形。 */
  | { kind: 'ok'; folderId: string; shape: FolderShape }
  /** 置き場のプロジェクトの共有が止まっている。直下に作り、理由 `project_paused` を添える。 */
  | { kind: 'paused'; folderId: string; projectId: string | null }

/** 置き場の欄（組織の ID → フォルダの ID）を、形の合うものだけ読む。 */
export function parseAgentFolders(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [orgId, folderId] of Object.entries(value as Record<string, unknown>)) {
    if (typeof folderId === 'string' && folderId !== '' && folderId.length <= 128) out[orgId] = folderId
  }
  return out
}

/** 置き場の欄を読む文（`collectFacts` の `extras` にも渡せる）。 */
export function agentFoldersStatement(db: DrizzleD1Database, userId: string) {
  return db
    .select({ value: sql<string | null>`json_extract(${users.preferences}, ${`$.${AGENT_FOLDER_PREF}`})` })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
}

/** 読んだ行（`agentFoldersStatement`）から、置き場の欄を作る。 */
export function agentFoldersFrom(rows: readonly { value: string | null }[]): Record<string, string> {
  const text = rows[0]?.value
  if (typeof text !== 'string') return {}
  try {
    return parseAgentFolders(JSON.parse(text))
  } catch {
    return {}
  }
}

/**
 * フォルダ `folderId` が、組織 `orgId` の、`principal` の置き場として今使えるか。材料には、そのフォルダを `folderIds` で
 * 入れておく。
 */
export function placementIn(
  facts: AccessFacts,
  principal: Principal,
  orgId: string,
  folderId: string | null | undefined,
  now: number,
): Placement {
  if (typeof folderId !== 'string') return { kind: 'none', folderId: null }
  const folder = facts.folders.get(folderId)
  const shape = folderShape(facts, folderId)
  if (!folder || folder.orgId !== orgId || shape === null) return { kind: 'none', folderId }
  const decision = decideFolder(facts, principal, folderId, 'project.items.add', now)
  if (decision.ok) return { kind: 'ok', folderId, shape }
  if ('outcome' in decision && decision.outcome === 'project_paused') {
    return { kind: 'paused', folderId, projectId: shape.projectId }
  }
  return { kind: 'none', folderId }
}

/** 組織 `orgId` の置き場を、読んで決める（切り替えが `off` なら、いつも `none`）。 */
export async function resolvePlacement(
  db: DrizzleD1Database,
  env: { readonly PROJECTS_MODE?: unknown },
  principal: Principal,
  orgId: string,
  now: number,
): Promise<Placement> {
  if (projectsMode(env) !== 'on') return { kind: 'none', folderId: null }
  const folderId = agentFoldersFrom(await agentFoldersStatement(db, principal.userId))[orgId]
  if (folderId === undefined) return { kind: 'none', folderId: null }
  const { facts } = await collectFacts(db, { principals: [principal], folderIds: [folderId] })
  return placementIn(facts, principal, orgId, folderId, now)
}

/**
 * 承認なしで入れてよいプロジェクト（置き場が今使えて、共有のプロジェクトの中にあるとき、そのプロジェクトの ID）。
 * 無ければ null。
 */
export async function placementProjectOf(
  db: DrizzleD1Database,
  env: { readonly PROJECTS_MODE?: unknown },
  principal: Principal,
  orgId: string,
  now: number,
): Promise<string | null> {
  if (principal.via === 'session') return null
  const placement = await resolvePlacement(db, env, principal, orgId, now)
  return placement.kind === 'ok' && placement.shape.state === 'shared' ? placement.shape.projectId : null
}
