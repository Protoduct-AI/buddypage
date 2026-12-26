// 権限の判定の入口。**経路・MCP の道具・部屋は、ここだけを読み込む**（使い方は ./README.md）。
//
//   authorize(db, person, artifactId, 'meta.rename')      1人 × 1つ
//   authorizeMany(db, person, artifactIds, 'artifact.read') 1人 × 何個でも
//   roomAccess(db, artifactId, userIds)                    何人でも × 1つ（部屋がつなぐとき・聞き直すとき）
//   authorizeOrg(db, person, orgId, 'org.settings.manage') 組織に対する操作
//   authorizeFolder(db, person, folderId, 'project.read')  フォルダ（プロジェクトと、その中のフォルダ）に対する操作
//   authorizeAccount(db, person, 'api_key.manage')         自分のアカウントに対する操作
//   authorizeLink(db, linkTokenHash)                       公開リンクだけで来た人
//   visibleArtifacts(person, now)                          一覧用の条件（権限のあるものだけを1回で引く）
//
// どれも、D1 への問い合わせは1回（`db.batch` 1つ）。答えは `AccessDecision`:
// `ok` が true のときだけ、してよい。断るときは `denyResponse(decision)` で状態コードと本文にする。
//
// D1 に聞けなかったときは、例外になる（「権限なし」にしない）。経路は src/db/client.ts の onError が 503 に
// する。部屋は 4503（SPEC 6.2、9.4）。

import {
  API_STATUS,
  type AccountAction,
  type ApiErrorBody,
  type ArtifactAction,
  type OrgAction,
  type ProjectAction,
  apiError,
  canRole,
} from '@app/shared'
import type { BatchItem, BatchResponse } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ArtifactRole } from '@app/shared'
import {
  type AccessDecision,
  type FolderDecision,
  type LinkDecision,
  type Principal,
  type TransferDecision,
  decideAccount,
  decideArtifact,
  decideFolder,
  decideLink,
  decideOrg,
  decideOwnershipTransfer,
} from './access'
import { users } from '../db/schema'
import { collectFacts, collectLinkFacts, inJsonList } from './resolve'

export type {
  AccessDecision,
  AccessFacts,
  ApprovalReason,
  DenyDetail,
  DenyReason,
  FolderDecision,
  FolderFact,
  FolderGrant,
  LinkDecision,
  LinkDenyDetail,
  LinkFacts,
  Principal,
  ProjectFact,
  ProjectMemberFact,
  TransferDecision,
  TransferProblem,
} from './access'
export {
  asPrincipal,
  buildFacts,
  decideAccount,
  decideArtifact,
  decideFolder,
  decideLink,
  decideOrg,
  decideOwnershipTransfer,
  effectiveRole,
} from './access'
export type { FactsQuery, VisibleArtifacts } from './resolve'
export type { OrgFlag, OrgSettingsRow } from './org-settings'
export {
  defaultSettingsSelect,
  emailDomainSql,
  flagOn,
  inviteDomainOkSql,
  inviteEmailAllowed,
  membersMayInviteSql,
  orgFlagOnSql,
  orgSettingsColumns,
  readInviteDomains,
  readInvitePolicy,
  readOrgSettings,
  reportContactOfOrgSql,
  reportHrefOf,
  settingsToColumns,
  unchangedSinceSql,
  userEmailDomainSql,
} from './org-settings'
export {
  artifactRoleSql,
  collectFacts,
  collectLinkFacts,
  inJsonList,
  ownedTrashWhere,
  visibleArtifacts,
} from './resolve'

/** 「この人は、この文書・ボードに、これをしてよいか」。問い合わせは1回。 */
export async function authorize(
  db: DrizzleD1Database,
  principal: Principal,
  artifactId: string,
  action: ArtifactAction,
  now: number = Date.now(),
): Promise<AccessDecision> {
  const { facts } = await collectFacts(db, { principals: [principal], artifactIds: [artifactId] })
  return decideArtifact(facts, principal, artifactId, action, now)
}

/**
 * `authorize` と同じ判定に、自分の文を相乗りさせる（判定と中身の読みを、同じ1回の問い合わせにする）。
 * **`decision.ok` を確かめるまで、`extras` の中身を外に出さない。**
 */
export async function authorizeWith<T extends readonly BatchItem<'sqlite'>[]>(
  db: DrizzleD1Database,
  principal: Principal,
  artifactId: string,
  action: ArtifactAction,
  now: number,
  ...extras: [...T]
): Promise<{ decision: AccessDecision; extras: BatchResponse<T> }> {
  const collected = await collectFacts(db, { principals: [principal], artifactIds: [artifactId] }, ...extras)
  return { decision: decideArtifact(collected.facts, principal, artifactId, action, now), extras: collected.extras }
}

/** 1人 × 何個でも。答えは、渡した ID ごと（無い ID も「できない」で入る）。問い合わせは1回。 */
export async function authorizeMany(
  db: DrizzleD1Database,
  principal: Principal,
  artifactIds: readonly string[],
  action: ArtifactAction,
  now: number = Date.now(),
): Promise<Map<string, AccessDecision>> {
  const { facts } = await collectFacts(db, { principals: [principal], artifactIds })
  return new Map(artifactIds.map((id) => [id, decideArtifact(facts, principal, id, action, now)]))
}

/** 部屋が、つないでいる人について知ること。 */
export interface RoomAccess {
  readonly role: ArtifactRole
  /** 本文を書いてよいか（編集・オーナー）。閲覧・コメントの人の更新は、当てない・配らない・保存しない。 */
  readonly canEdit: boolean
  /** コメントを書いてよいか（コメント以上）。 */
  readonly canComment: boolean
  /** この役割が効く期限（ミリ秒）。過ぎたら、聞き直す。無ければ null。 */
  readonly expiresAt: number | null
  /**
   * 表示名（users.name そのまま。無ければ null）。部屋が、カーソルの `user.name` に入れる前に整える
   * （room/protocol.ts の cursorName。メールの形は出さない）。権限の材料と同じ1回の問い合わせで読む。
   */
  readonly name?: string | null
  /**
   * 文書・ボードの今の `meta_rev`（T2a-13）。権限の材料と同じ1回の問い合わせで読む。部屋は、エージェントの書き込みの
   * 直前に、本体が判定した時の番号と照らす（判定の後に共有が変わっていたら、書かずに判定からやり直させる）。
   */
  readonly metaRev?: number
}

/**
 * 部屋がつなぐとき・聞き直すとき（SPEC 6.2）。**何人ぶんでも、問い合わせは1回。**
 * 答えに入っていない人は、権限なし（部屋は 4403 で閉じる）。前と役割が違う人は 4401。
 * 接続券は、セッションの人にだけ出す。だから、ここは利用者の ID だけを受け取る。
 */
export async function roomAccess(
  db: DrizzleD1Database,
  artifactId: string,
  userIds: readonly string[],
  now: number = Date.now(),
): Promise<Map<string, RoomAccess>> {
  const ids = [...new Set(userIds)]
  const principals = ids.map((userId): Principal => ({ via: 'session', userId }))
  // 表示名は、権限の材料と同じ batch に相乗りさせる（問い合わせは1回のまま。カーソルの名前に使う。T1-9）。
  const {
    facts,
    extras: [nameRows],
  } = await collectFacts(
    db,
    { principals, artifactIds: [artifactId] },
    db.select({ id: users.id, name: users.name }).from(users).where(inJsonList(users.id, ids)),
  )
  const names = new Map(nameRows.map((row) => [row.id, row.name]))
  const out = new Map<string, RoomAccess>()
  const metaRev = facts.artifacts.get(artifactId)?.metaRev
  for (const principal of principals) {
    const decision = decideArtifact(facts, principal, artifactId, 'room.connect', now)
    if (!decision.ok || decision.role === null) continue
    out.set(principal.userId, {
      role: decision.role,
      canEdit: canRole(decision.role, 'content.edit'),
      canComment: canRole(decision.role, 'comment.write'),
      expiresAt: decision.expiresAt,
      name: names.get(principal.userId) ?? null,
      ...(metaRev === undefined ? {} : { metaRev }),
    })
  }
  return out
}

/** 「この人は、この組織に、これをしてよいか」。問い合わせは1回。 */
export async function authorizeOrg(
  db: DrizzleD1Database,
  principal: Principal,
  orgId: string,
  action: OrgAction,
  now: number = Date.now(),
): Promise<AccessDecision> {
  const { facts } = await collectFacts(db, { principals: [principal], orgIds: [orgId] })
  return decideOrg(facts, principal, orgId, action, now)
}

/**
 * 「この人は、このフォルダ（プロジェクトそのもの、またはその中のフォルダ）に、これをしてよいか」。問い合わせは1回。
 * プロジェクトの設定・メンバーの行も、同じ1回で読む。断るときは `folderDenyResponse(decision)`（止まっている間は 409）。
 */
export async function authorizeFolder(
  db: DrizzleD1Database,
  principal: Principal,
  folderId: string,
  action: ProjectAction,
  now: number = Date.now(),
): Promise<FolderDecision> {
  const { facts } = await collectFacts(db, { principals: [principal], folderIds: [folderId] })
  return decideFolder(facts, principal, folderId, action, now)
}

/**
 * 「この人は、この組織で、`fromUserId` の持ち物を `toUserId` に移してよいか」（人を外す・ゲストに替えるとき。
 * T1-10）。問い合わせは1回。通ったら、`db/members.ts` の `changeMembership` で、所属の変更と持ち主の移し替えを、
 * 1つの取引で流す（そこで、最後の owner・持ち物の有無・移す先を、もう1度、書き込みの中で確かめる）。
 */
export async function authorizeOwnershipTransfer(
  db: DrizzleD1Database,
  principal: Principal,
  orgId: string,
  transfer: { fromUserId: string; toUserId: string | null },
  now: number = Date.now(),
): Promise<TransferDecision> {
  // 移す先の所属と有効かどうかも、同じ1回で読む。
  const principals: Principal[] = [principal]
  if (transfer.toUserId !== null) principals.push({ via: 'session', userId: transfer.toUserId })
  const { facts } = await collectFacts(db, { principals, orgIds: [orgId] })
  return decideOwnershipTransfer(facts, principal, orgId, transfer, now)
}

/** 「この人は、自分のアカウントに、これをしてよいか」（API キー、つないだエージェント）。問い合わせは1回。 */
export async function authorizeAccount(
  db: DrizzleD1Database,
  principal: Principal,
  action: AccountAction,
  now: number = Date.now(),
): Promise<AccessDecision> {
  const { facts } = await collectFacts(db, { principals: [principal] })
  return decideAccount(facts, principal, action, now)
}

/**
 * 公開リンクだけで来た人（`/s/:token`）。`linkTokenHash` は、印の SHA-256（src/db/hash.ts の `sha256Hex`）。
 * 通ったら、`versionNo` の版と、その版の添付だけを返してよい。添付の取得も、毎回これを通す。問い合わせは1回。
 */
export async function authorizeLink(
  db: DrizzleD1Database,
  linkTokenHash: string,
  now: number = Date.now(),
): Promise<LinkDecision> {
  const { facts } = await collectLinkFacts(db, linkTokenHash)
  return decideLink(facts, now)
}

// ---------------------------------------------------------------------------------------------
// 断るときの答え
// ---------------------------------------------------------------------------------------------

const FORBIDDEN_TEXT = {
  user_inactive: ['This account has been turned off.', 'Ask an administrator of your organization.'],
  role_insufficient: ['Your role does not allow this.', 'Ask the owner for a stronger role.'],
  scope_missing: ['This key or connection does not have the permission this needs.', 'Create one that includes it.'],
  session_required: ['Only a signed-in person can do this.', 'Do this in the app, signed in.'],
  agent_not_allowed: ['A connected agent cannot do this.', 'Do this in the app, signed in.'],
  agents_disabled: [
    'An administrator has turned off agents (API keys and MCP) for this organization.',
    'Ask an administrator of the organization to turn agents on, or do this in the app, signed in.',
  ],
} as const

/**
 * 断るときの、状態コードと本文（SPEC 6.1 の `{ error, message, fix }`）。
 * - 401: だれか分からない。
 * - 403: 役割がある人が、役割・範囲・道の決まりで断られた（理由つき）。
 * - 404: 無い、または見せられない。**本文は、どの理由でも同じ**（src/app.ts の「無い」と同じ文）。
 * `needs_approval` は、承認を作る所（T1-8b）が自分で扱う。ここに渡すと 403 `approval_required`。
 */
export function denyResponse(decision: Exclude<AccessDecision, { ok: true }> | Extract<LinkDecision, { ok: false }>): {
  status: 401 | 403 | 404
  body: ApiErrorBody
} {
  if ('outcome' in decision && decision.outcome === 'needs_approval') {
    return {
      status: API_STATUS.forbidden,
      body: apiError('approval_required', 'A person has to approve this change first.', 'Ask the owner to approve it.'),
    }
  }
  if (decision.reason === 'not_found') {
    return { status: API_STATUS.notFound, body: apiError('not_found', 'There is nothing at this address.') }
  }
  if (decision.reason === 'unauthorized') {
    return {
      status: API_STATUS.unauthorized,
      body: apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'),
    }
  }
  const [message, fix] = FORBIDDEN_TEXT[decision.reason]
  return { status: API_STATUS.forbidden, body: apiError(decision.reason, message, fix) }
}

/**
 * フォルダの判定で断るときの、状態コードと本文。共有が止まっている間にできない操作は 409 `project_paused`
 * （SPEC_projects 5.5）。それ以外は `denyResponse` と同じ。
 */
export function folderDenyResponse(decision: Exclude<FolderDecision, { ok: true }>): {
  status: 401 | 403 | 404 | 409
  body: ApiErrorBody
} {
  if ('outcome' in decision && decision.outcome === 'project_paused') {
    return {
      status: API_STATUS.conflict,
      body: apiError(
        'project_paused',
        'Sharing of this project is paused.',
        'Ask a manager of the project to resume sharing.',
      ),
    }
  }
  return denyResponse(decision)
}
