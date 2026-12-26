// 権限の判定。**純粋な関数だけ**（データベースも時計も読まない。材料と時刻は引数でもらう）。
// 画面の API・MCP・WebSocket（部屋）・公開リンクの全部が、ここの判定を通る（SPEC 6.1、9.1、9.2）。
// 入口（材料集めと判定をまとめたもの）は ./index.ts。使い方は ./README.md。
//
// 元にしたもの: Glance の packages/api/src/lib/access.ts（MIT。NOTICE の 1.1）。「判定を1つの純粋な関数に
// まとめ、材料は呼ぶ側が1回で集めて渡す」作りを引き継ぎ、中身は役割（閲覧・コメント・編集・オーナー）に
// 書き直した。
//
// 決まり（SPEC 9.1）:
//   - 役割は、持ち主（owner）か、生きている共有（利用者あて、組織の全員あて）のいちばん強いもの。
//   - **役割を持つには、その文書・ボードの組織に、今、所属していること**（メンバー以上か、ゲスト）。
//     外した人（脱退）は、持ち主でも共有があっても、何もできない。
//   - **ゲスト（組織の外の人）に効くのは、その人あて（指名）の共有だけ。** 組織の全員あての共有は効かない。
//     持ち主にもならない。**組織の外部共有がオフの間は、ゲストは何もできない**（オンに戻すと再開する）。
//   - **組織の役割（管理者）は、中身を読む力にならない。** 管理者も、ほかのメンバーと同じ役割の決まりで読む。
//     ここに「管理者なら通す」を足さない: 読む入口は全部ここを通るので、1行で全部の文書が読めるようになる。
//   - ごみ箱の中のものは、持ち主が「戻す・完全に消す」だけ。ほかは、だれも何もできない。
//   - 無効にした利用者、取り消した・期限の切れた鍵や許可は、何もできない。
//   - API キーと OAuth（エージェント）は、「発行した人の権限」と「範囲（scopes）」の重なる範囲だけ。
//   - **共有のプロジェクトの役割**（SPEC_projects v07 の5章）: 項目のフォルダの `project_id` が、`shared_at` が入っていて
//     `paused_at` が空のプロジェクトを指しているときだけ、メンバーの役割（`manager` は `editor`）と「組織の全員」の役割
//     （ゲストには当てない）を数える。持ち主と、1件ずつの共有は、プロジェクトと関わりなく効く。
//   - **権限の無いものの存在を漏らさない。** 役割が無い人には、無い文書と同じ答え（404）を返す。
//     403 は、役割がある人が、役割・範囲・道の決まりで断られたときだけ。

import {
  ACCOUNT_ACTION_RULES,
  ARTIFACT_ACTION_RULES,
  type AccountAction,
  type ArtifactAction,
  type ArtifactRole,
  ORG_ACTION_RULES,
  type OrgAction,
  type OrgRole,
  PROJECT_ACTION_RULES,
  type ProjectAction,
  type ProjectRole,
  type Scope,
  type ShareRole,
  type ViaRule,
  canOrgRole,
  canRole,
  isApiKeyScope,
  isOAuthScope,
  isOrgAdmin,
  isOrgMember,
  isOrgRole,
  isProjectRole,
  isShareRole,
  projectRoleAtLeast,
  projectRoleToShareRole,
  scopeSatisfied,
  strongerProjectRole,
  strongerRole,
} from '@app/shared'
import type { ApiKeyPerson, OAuthPerson, Person } from '../types'

// ---------------------------------------------------------------------------------------------
// だれが（入力）
// ---------------------------------------------------------------------------------------------

/**
 * 判定の相手。「誰か」（src/types.ts の `Person`）は、そのまま渡せる。
 * 部屋のように利用者の ID しか持たない所は、`{ via: 'session', userId }` を渡す。
 */
export type Principal = { readonly via: 'session'; readonly userId: string } | ApiKeyPerson | OAuthPerson

/** `Person` は `Principal` として渡せる（型の確かめ）。 */
export const asPrincipal = (person: Person): Principal => person

// ---------------------------------------------------------------------------------------------
// 材料（./resolve.ts が、1回の問い合わせで集める）
// ---------------------------------------------------------------------------------------------

export interface UserFact {
  readonly id: string
  readonly isActive: boolean
}

export interface OrgFact {
  readonly id: string
  readonly externalSharingEnabled: boolean
  /**
   * エージェント（API キー・OAuth）を、この組織で使えるか（TC-3。管理者の設定）。材料は ./org-settings.ts が読む。
   * 言わなければ（古いテストの材料）オン。読めない値は、材料を作る所（resolve.ts）が「切」にする。
   */
  readonly agentsEnabled?: boolean
}

export interface ArtifactFact {
  readonly id: string
  readonly orgId: string
  readonly ownerId: string
  readonly kind: string
  readonly deletedAt: number | null
  readonly metaRev: number
  readonly currentVersion: number
  /** 置き場のフォルダ（直下は null）。言わなければ（古いテストの材料）null。プロジェクトの役割は、ここからたどる。 */
  readonly folderId?: string | null
}

/** フォルダ（項目の置き場と、判定するフォルダ。プロジェクトのいちばん上のフォルダも入る）。 */
export interface FolderFact {
  readonly id: string
  readonly orgId: string
  readonly parentId: string | null
  /** いちばん上の先祖のフォルダの ID（写し。空 = プロジェクトの役割なし）。 */
  readonly projectId: string | null
}

/** プロジェクトの設定（`projects` の行。行が無いプロジェクトは、整理だけ）。 */
export interface ProjectFact {
  readonly folderId: string
  readonly sharedAt: number | null
  readonly pausedAt: number | null
  readonly orgRole: string | null
  /** 今も組織に居る、外されていない管理の人が居るか（`project.manager.appoint` の判定）。 */
  readonly hasManager: boolean
}

export interface ProjectMemberFact {
  readonly projectId: string
  readonly userId: string
  readonly role: string
  readonly removedAt: number | null
}

export interface MembershipFact {
  readonly orgId: string
  readonly userId: string
  readonly role: string
  readonly removedAt: number | null
}

export interface ShareFact {
  readonly artifactId: string
  readonly subjectType: string
  readonly subjectId: string | null
  readonly role: string
  readonly pinnedVersion: number | null
  readonly expiresAt: number | null
  readonly revokedAt: number | null
}

/** API キーか、OAuth の許可の行。保存してあったままの値（`scopes` は、まだ確かめていない）。 */
export interface CredentialFact {
  readonly id: string
  readonly kind: 'api_key' | 'oauth'
  readonly userId: string
  readonly scopes: unknown
  readonly expiresAt: unknown
  readonly revokedAt: unknown
  /** OAuth の許可が、組織に結びついているとき。 */
  readonly orgId: string | null
  /** OAuth のクライアントの ID。 */
  readonly clientId: string | null
}

export interface AccessFactRows {
  readonly users?: readonly UserFact[]
  readonly orgs?: readonly OrgFact[]
  readonly artifacts?: readonly ArtifactFact[]
  readonly memberships?: readonly MembershipFact[]
  readonly shares?: readonly ShareFact[]
  readonly credentials?: readonly CredentialFact[]
  readonly folders?: readonly FolderFact[]
  readonly projects?: readonly ProjectFact[]
  readonly projectMembers?: readonly ProjectMemberFact[]
}

/** 判定が読む材料。`buildFacts` で作る。 */
export interface AccessFacts {
  readonly users: ReadonlyMap<string, UserFact>
  readonly orgs: ReadonlyMap<string, OrgFact>
  readonly artifacts: ReadonlyMap<string, ArtifactFact>
  /** キーは `membershipKey(orgId, userId)`。 */
  readonly memberships: ReadonlyMap<string, MembershipFact>
  /** キーは文書・ボードの ID。 */
  readonly shares: ReadonlyMap<string, readonly ShareFact[]>
  readonly credentials: ReadonlyMap<string, CredentialFact>
  readonly folders: ReadonlyMap<string, FolderFact>
  /** キーはプロジェクト（いちばん上のフォルダ）の ID。 */
  readonly projects: ReadonlyMap<string, ProjectFact>
  /** キーは `membershipKey(projectId, userId)`。 */
  readonly projectMembers: ReadonlyMap<string, ProjectMemberFact>
}

const membershipKey = (orgId: string, userId: string) => `${orgId}\u0000${userId}`

/** 行の並びを、判定が引きやすい形にする。 */
export function buildFacts(rows: AccessFactRows): AccessFacts {
  const shares = new Map<string, ShareFact[]>()
  for (const share of rows.shares ?? []) {
    const list = shares.get(share.artifactId)
    if (list) list.push(share)
    else shares.set(share.artifactId, [share])
  }
  return {
    users: new Map((rows.users ?? []).map((u) => [u.id, u])),
    orgs: new Map((rows.orgs ?? []).map((o) => [o.id, o])),
    artifacts: new Map((rows.artifacts ?? []).map((a) => [a.id, a])),
    memberships: new Map((rows.memberships ?? []).map((m) => [membershipKey(m.orgId, m.userId), m])),
    shares,
    credentials: new Map((rows.credentials ?? []).map((c) => [c.id, c])),
    folders: new Map((rows.folders ?? []).map((f) => [f.id, f])),
    projects: new Map((rows.projects ?? []).map((p) => [p.folderId, p])),
    projectMembers: new Map((rows.projectMembers ?? []).map((m) => [membershipKey(m.projectId, m.userId), m])),
  }
}

// ---------------------------------------------------------------------------------------------
// 答え（出力）
// ---------------------------------------------------------------------------------------------

/**
 * 断る理由のうち、外に出してよいもの（エラーの本文の `error`）。
 * 404 は `not_found` の1つだけ（無いのか、見せられないのかを、外から区別できない）。
 */
export type DenyReason =
  /** 401: だれか分からない（利用者の行が無い、鍵・許可が無い・取り消し済み・期限切れ・読めない）。 */
  | 'unauthorized'
  /** 403: 無効にされた利用者。 */
  | 'user_inactive'
  /** 403: 役割が足りない。 */
  | 'role_insufficient'
  /** 403: 鍵・許可の範囲（scopes）に、要る言葉が無い。 */
  | 'scope_missing'
  /** 403: 人（セッション）だけができる操作。 */
  | 'session_required'
  /** 403: エージェント（OAuth）からはできない操作（削除）。 */
  | 'agent_not_allowed'
  /** 403: この組織では、管理者がエージェント（API キー・MCP）を切っている（TC-3）。役割のある文書でだけ返す。 */
  | 'agents_disabled'
  /** 404: 無い、または見せられない。 */
  | 'not_found'

/** 断った本当の理由（記録とテスト用。**外には出さない**）。 */
export type DenyDetail =
  | 'user_unknown'
  | 'user_inactive'
  | 'credential_unknown'
  | 'credential_mismatch'
  | 'credential_revoked'
  | 'credential_expired'
  | 'credential_unreadable'
  | 'artifact_missing'
  | 'folder_missing'
  | 'org_missing'
  | 'grant_other_org'
  | 'not_member'
  | 'no_role'
  /** ゲストで、組織の外部共有がオフ。 */
  | 'external_sharing_off'
  | 'trashed'
  | 'not_trashed'
  | 'role_insufficient'
  | 'scope_missing'
  | 'session_required'
  | 'agent_not_allowed'
  /** 組織の設定で、エージェントが切ってある（TC-3）。 */
  | 'agents_disabled'
  /** 共有のプロジェクトにしかない操作を、整理だけのプロジェクトに頼んだ。 */
  | 'project_not_shared'
  /** ゲストにはできないプロジェクトの操作（作る、メンバーの一覧、管理）。 */
  | 'guest_not_allowed'
  /** 管理の人が居るプロジェクトに、管理の人を決めようとした。 */
  | 'project_has_manager'

/** 人の承認が要る理由（承認の中身は T1-8b）。 */
export type ApprovalReason =
  /** 共有を広げる（SPEC 7.3 の `sharing:write`）。 */
  | 'share_widen'
  /** 公開リンクで共有中のものを変える（SPEC 7.4）。 */
  | 'public_content_change'

interface Granted {
  /** 効いている役割（文書・ボードに対する）。組織やアカウントの操作では null。 */
  readonly role: ArtifactRole | null
  /** その組織での役割。 */
  readonly orgRole: OrgRole | null
  /**
   * この役割が効く期限（ミリ秒）。無ければ null。**過ぎたら、聞き直す**（弱い役割が残っていることがある。
   * 「権限なし」と決めつけない）。
   */
  readonly expiresAt: number | null
}

export type AccessDecision =
  /** できる。 */
  | ({ readonly ok: true; readonly outcome: 'allow' } & Granted)
  /** 役割と範囲は足りているが、人の承認が要る（まだ、してはいけない）。 */
  | ({ readonly ok: false; readonly outcome: 'needs_approval'; readonly approval: ApprovalReason } & Granted)
  /** できない。 */
  | ({
      readonly ok: false
      readonly outcome: 'deny'
      readonly status: 401 | 403 | 404
      readonly reason: DenyReason
      readonly detail: DenyDetail
      /** 足りなかった範囲の言葉（`scope_missing` のとき）。 */
      readonly scope?: Scope
    } & Granted)

const NOTHING: Granted = { role: null, orgRole: null, expiresAt: null }

const STATUS_OF: Record<DenyReason, 401 | 403 | 404> = {
  unauthorized: 401,
  user_inactive: 403,
  role_insufficient: 403,
  scope_missing: 403,
  session_required: 403,
  agent_not_allowed: 403,
  agents_disabled: 403,
  not_found: 404,
}

function deny(reason: DenyReason, detail: DenyDetail, granted: Granted = NOTHING, scope?: Scope): AccessDecision {
  const base = { ok: false, outcome: 'deny', status: STATUS_OF[reason], reason, detail, ...granted } as const
  return scope === undefined ? base : { ...base, scope }
}

/** 「無い、または見せられない」。役割などは、答えに入れない（存在を漏らさない）。 */
const notFound = (detail: DenyDetail): AccessDecision => deny('not_found', detail)

// ---------------------------------------------------------------------------------------------
// だれか、の確かめ（利用者が有効か。鍵・許可が生きているか）
// ---------------------------------------------------------------------------------------------

type Who =
  | { readonly ok: false; readonly decision: AccessDecision }
  | {
      readonly ok: true
      readonly userId: string
      /** 効く範囲。セッションは null（人としての全部）。 */
      readonly scopes: ReadonlySet<Scope> | null
      /** OAuth の許可が結びついている組織。 */
      readonly boundOrgId: string | null
    }

const refuse = (reason: DenyReason, detail: DenyDetail): Who => ({ ok: false, decision: deny(reason, detail) })

function checkPrincipal(facts: AccessFacts, principal: Principal, now: number): Who {
  const user = facts.users.get(principal.userId)
  if (!user) return refuse('unauthorized', 'user_unknown')
  if (!user.isActive) return refuse('user_inactive', 'user_inactive')
  if (principal.via === 'session') return { ok: true, userId: user.id, scopes: null, boundOrgId: null }

  // API キー・OAuth: 保存してある行を、全部の欄について確かめる。読めない欄があれば通さない（SPEC 7.3）。
  const credential = facts.credentials.get(principal.credentialId)
  if (!credential) return refuse('unauthorized', 'credential_unknown')
  if (credential.kind !== principal.via || credential.userId !== principal.userId) {
    return refuse('unauthorized', 'credential_mismatch')
  }
  if (principal.via === 'oauth' && credential.clientId !== principal.clientId) {
    return refuse('unauthorized', 'credential_mismatch')
  }
  if (credential.revokedAt !== null) {
    return refuse(
      'unauthorized',
      typeof credential.revokedAt === 'number' ? 'credential_revoked' : 'credential_unreadable',
    )
  }
  if (typeof credential.expiresAt !== 'number' || !Number.isFinite(credential.expiresAt)) {
    return refuse('unauthorized', 'credential_unreadable')
  }
  if (credential.expiresAt <= now) return refuse('unauthorized', 'credential_expired')
  const isKnown = principal.via === 'api_key' ? isApiKeyScope : isOAuthScope
  if (!Array.isArray(credential.scopes) || !credential.scopes.every(isKnown)) {
    return refuse('unauthorized', 'credential_unreadable')
  }
  // 効く範囲は、「誰か」が持ってきた範囲と、保存してある範囲の、重なる所だけ。
  const stored = new Set<Scope>(credential.scopes)
  const scopes = new Set<Scope>((principal.scopes as readonly Scope[]).filter((s) => stored.has(s)))
  return { ok: true, userId: user.id, scopes, boundOrgId: credential.orgId }
}

// ---------------------------------------------------------------------------------------------
// 道（via）と範囲の決まり
// ---------------------------------------------------------------------------------------------

interface ViaContext {
  readonly rule: {
    readonly scope: Scope | null
    /** `scope` の代わりに通る言葉（`comment.answer` の `comments:reply`。T2b-2）。 */
    readonly orScope?: Scope
    readonly apiKey: ViaRule
    readonly oauth: ViaRule
  }
  readonly principal: Principal
  readonly scopes: ReadonlySet<Scope> | null
  readonly granted: Granted
  /** 公開リンクで共有中か（`approval_if_public` の判定に使う）。 */
  readonly publiclyShared: boolean
  /** `approval` のときの理由。 */
  readonly approval: ApprovalReason
}

/**
 * 組織の設定でエージェントが切ってあるか（TC-3）。人（セッション）は、いつも通る。
 * 役割・ごみ箱・所属の確かめの**後**に呼ぶ（役割の無い人には、無い文書と同じ 404 のまま。存在を漏らさない）。
 */
function agentsOff(facts: AccessFacts, principal: Principal, orgId: string): boolean {
  if (principal.via === 'session') return false
  return facts.orgs.get(orgId)?.agentsEnabled === false
}

/** 役割は足りている、と分かった後で、道と範囲の決まりを当てる。 */
function applyViaRules(ctx: ViaContext): AccessDecision {
  const { rule, principal, granted } = ctx
  const allow: AccessDecision = { ok: true, outcome: 'allow', ...granted }
  if (principal.via === 'session') return allow

  const viaRule = principal.via === 'api_key' ? rule.apiKey : rule.oauth
  if (viaRule === 'deny') {
    // 範囲の言葉が無い操作は、人だけ。言葉があるのに断るのは、エージェントからの削除。
    return rule.scope === null
      ? deny('session_required', 'session_required', granted)
      : deny('agent_not_allowed', 'agent_not_allowed', granted)
  }
  // 範囲: `scope` か、それに代わる `orScope` のどちらか（T2b-2）。断るときに伝える言葉は `scope`（前と同じ）。
  if (!scopeSatisfied(rule, (s) => ctx.scopes?.has(s) === true)) {
    return deny('scope_missing', 'scope_missing', granted, rule.scope ?? undefined)
  }
  if (viaRule === 'approval') return { ok: false, outcome: 'needs_approval', approval: ctx.approval, ...granted }
  if (viaRule === 'approval_if_public' && ctx.publiclyShared) {
    return { ok: false, outcome: 'needs_approval', approval: 'public_content_change', ...granted }
  }
  return allow
}

// ---------------------------------------------------------------------------------------------
// 文書・ボードに対する判定
// ---------------------------------------------------------------------------------------------

/** その組織に、今、所属している人の役割（ゲストを含む）。外した人・知らない言葉は null。 */
function activeOrgRole(facts: AccessFacts, orgId: string, userId: string): OrgRole | null {
  const membership = facts.memberships.get(membershipKey(orgId, userId))
  if (!membership || membership.removedAt !== null) return null
  return isOrgRole(membership.role) ? membership.role : null
}

/** 期限が来ていないか。期限は、空（期限なし）か、数。数でない値が入っていたら、切れたものとして扱う。 */
const notExpired = (expiresAt: unknown, now: number) =>
  expiresAt === null || (typeof expiresAt === 'number' && expiresAt > now)

const isLive = (share: ShareFact, now: number) => share.revokedAt === null && notExpired(share.expiresAt, now)

/**
 * 効いている役割と、その期限。**ここが、役割を決めるただ1つの場所。**
 * 一覧用の SQL（./resolve.ts の `artifactRoleSql`）は、これと同じ決まりを SQL で書いたもの
 * （テストが、2つの答えが同じになることを見張る）。
 */
export function effectiveRole(
  facts: AccessFacts,
  artifact: ArtifactFact,
  userId: string,
  now: number,
): { role: ArtifactRole | null; orgRole: OrgRole | null; expiresAt: number | null; guestStopped?: true } {
  const orgRole = activeOrgRole(facts, artifact.orgId, userId)
  // 組織に所属していなければ、持ち主でも共有があっても、役割は無い。
  if (orgRole === null) return { role: null, orgRole: null, expiresAt: null }
  const member = isOrgMember(orgRole)
  // ゲストは、組織の外部共有がオンの間だけ。組織の行が読めていなければ、オフとして扱う。
  if (!member && !facts.orgs.get(artifact.orgId)?.externalSharingEnabled) {
    return { role: null, orgRole, expiresAt: null, guestStopped: true }
  }
  // 持ち主になれるのは、メンバー以上だけ（ゲストに効くのは、指名の共有だけ）。
  if (member && artifact.ownerId === userId) return { role: 'owner', orgRole, expiresAt: null }

  let role: ArtifactRole | null = null
  // いちばん強い役割をくれる共有のうち、いちばん長く効くものの期限。期限なしが1つでもあれば null。
  let expiresAt: number | null = null
  const fromProject = projectItemRole(facts, artifact, userId, member)
  for (const share of facts.shares.get(artifact.id) ?? []) {
    if (!isLive(share, now)) continue
    // 固定の版を選べるのは、公開リンクだけ（SPEC 5.2）。利用者・組織あての共有に入っていても、役割にしない。
    if (share.pinnedVersion !== null) continue
    if (!isShareRole(share.role)) continue
    const forUser = share.subjectType === 'user' && share.subjectId === userId
    // 「組織の全員」は、その文書・ボードの組織だけ。ゲストには効かない。
    const forOrg = member && share.subjectType === 'org' && share.subjectId === artifact.orgId
    if (!forUser && !forOrg) continue
    const stronger: ArtifactRole | null = strongerRole<ArtifactRole>(role, share.role)
    if (stronger !== role) {
      role = stronger
      expiresAt = share.expiresAt
    } else if (share.role === role && expiresAt !== null) {
      expiresAt = share.expiresAt === null ? null : Math.max(expiresAt, share.expiresAt)
    }
  }
  // プロジェクトの役割には期限が無い。共有と同じか強ければ、期限なし。弱ければ、共有の期限が過ぎた後に残る（聞き直す）。
  if (fromProject !== null && strongerRole<ArtifactRole>(role, fromProject) === fromProject) {
    return { role: fromProject, orgRole, expiresAt: null }
  }
  return { role, orgRole, expiresAt }
}

/**
 * フォルダが入っている、共有のプロジェクトの設定（止まっていても返す）。整理だけ・無い・組織が違うときは null。
 * 組織は、置き場のフォルダと、`project_id` が指すいちばん上のフォルダの両方で見る（壊れた写しが、ほかの組織の
 * プロジェクトを指していても、役割を渡さない。一覧の SQL の `projectRankSql` も同じ）。
 */
function sharedProjectOf(facts: AccessFacts, folderId: string | null | undefined, orgId: string): ProjectFact | null {
  if (folderId === null || folderId === undefined) return null
  const folder = facts.folders.get(folderId)
  if (!folder || folder.orgId !== orgId || folder.projectId === null) return null
  if (facts.folders.get(folder.projectId)?.orgId !== orgId) return null
  const project = facts.projects.get(folder.projectId)
  return project && project.sharedAt !== null ? project : null
}

/**
 * 共有のプロジェクトでの、その人の役割（メンバーの役割と、「組織の全員」の役割の強いほう）。止まっているかは見ない。
 * 「組織の全員」はメンバー以上だけ（ゲストには当てない）。外したメンバー・知らない言葉は数えない。
 */
function projectRoleIn(facts: AccessFacts, project: ProjectFact, userId: string, member: boolean): ProjectRole | null {
  const row = facts.projectMembers.get(membershipKey(project.folderId, userId))
  const own = row && row.removedAt === null && isProjectRole(row.role) ? row.role : null
  const everyone = member && isShareRole(project.orgRole) ? project.orgRole : null
  return strongerProjectRole(own, everyone)
}

/**
 * 中の項目に対する、プロジェクトからの役割（`manager` は `editor`）。**`shared_at` が入っていて、`paused_at` が空の
 * プロジェクトだけ**（SPEC_projects 5章・5.5）。一覧の SQL（./resolve.ts の `projectRankSql`）と同じ決まり。
 */
function projectItemRole(
  facts: AccessFacts,
  artifact: ArtifactFact,
  userId: string,
  member: boolean,
): ShareRole | null {
  const project = sharedProjectOf(facts, artifact.folderId, artifact.orgId)
  if (project === null || project.pausedAt !== null) return null
  const role = projectRoleIn(facts, project, userId, member)
  return role === null ? null : projectRoleToShareRole(role)
}

/**
 * 「公開共有中」か（SPEC 7.4）: **取り消されておらず、期限の内の公開リンクが、1つでもあること。**
 *
 * - **組織の外部共有のオンオフでは、変えない。** オフの間は、リンクからは読めない（それは `decideLink` が
 *   決める）。でも、オフの間のエージェントの変更に承認が要らないと、オンに戻したときに、承認なしの変更が
 *   そのまま公開される（コードレビュー1回目の指摘）。「いま読めるか」と「公開されるものを変えるか」は、別の問い。
 * - ゲストや、指名・組織あての共有があるだけでは、公開共有中と数えない。
 */
export function isPubliclyShared(facts: AccessFacts, artifact: ArtifactFact, now: number): boolean {
  return (facts.shares.get(artifact.id) ?? []).some((share) => share.subjectType === 'link' && isLive(share, now))
}

/**
 * 「この人は、この文書・ボードに、これをしてよいか」。
 * `ok` が true のときだけ、してよい。`needs_approval` は「人の承認が要る」（まだ、してはいけない）。
 */
export function decideArtifact(
  facts: AccessFacts,
  principal: Principal,
  artifactId: string,
  action: ArtifactAction,
  now: number,
): AccessDecision {
  const who = checkPrincipal(facts, principal, now)
  if (!who.ok) return who.decision

  const artifact = facts.artifacts.get(artifactId)
  if (!artifact) return notFound('artifact_missing')
  if (who.boundOrgId !== null && who.boundOrgId !== artifact.orgId) return notFound('grant_other_org')

  const { guestStopped, ...granted } = effectiveRole(facts, artifact, who.userId, now)
  const rule = ARTIFACT_ACTION_RULES[action]
  // 外部共有がオフの間のゲストには、無いのと同じ答え（どの操作でも）。
  if (guestStopped) return notFound('external_sharing_off')
  const trashed = artifact.deletedAt !== null

  // 組織の管理者だけの操作（部屋の修復）。役割は見ない。中身を読む力にはならない。
  if (rule.minRole === null) {
    if (granted.orgRole === null) return notFound('not_member')
    // ごみ箱の中のものには、管理者の操作もできない（だれにも、無いのと同じ答え）。
    if (trashed) return notFound('trashed')
    if (!(rule.orgAdmin && isOrgAdmin(granted.orgRole))) {
      // 役割がある人は、文書があることを知っている。無い人には、無いのと同じ答え。
      return granted.role === null ? notFound('no_role') : deny('role_insufficient', 'role_insufficient', granted)
    }
    if (agentsOff(facts, principal, artifact.orgId)) return deny('agents_disabled', 'agents_disabled', granted)
    return applyViaRules({
      rule,
      principal,
      scopes: who.scopes,
      granted,
      publiclyShared: false,
      approval: 'share_widen',
    })
  }

  // ここより下は、役割で決まる操作。役割が無ければ、無い文書と同じ答え（管理者でも同じ）。
  if (granted.role === null) return notFound(granted.orgRole === null ? 'not_member' : 'no_role')

  // ごみ箱の中のものは、持ち主が「戻す・完全に消す」だけ。
  if (trashed && !(rule.trashed && granted.role === 'owner')) return notFound('trashed')
  if (!trashed && rule.trashed) return notFound('not_trashed')

  if (!canRole(granted.role, action)) return deny('role_insufficient', 'role_insufficient', granted)
  // 組織の設定（TC-3）。一覧の条件（resolve.ts の `visibleArtifacts`）にも、同じ決まりがある。
  if (agentsOff(facts, principal, artifact.orgId)) return deny('agents_disabled', 'agents_disabled', granted)

  return applyViaRules({
    rule,
    principal,
    scopes: who.scopes,
    granted,
    publiclyShared: isPubliclyShared(facts, artifact, now),
    approval: 'share_widen',
  })
}

// ---------------------------------------------------------------------------------------------
// 組織に対する判定、自分のアカウントに対する判定
// ---------------------------------------------------------------------------------------------

/** 「この人は、この組織に、これをしてよいか」（メンバー、外部共有のオンオフ、監査の記録、フォルダ、作る）。 */
export function decideOrg(
  facts: AccessFacts,
  principal: Principal,
  orgId: string,
  action: OrgAction,
  now: number,
): AccessDecision {
  const who = checkPrincipal(facts, principal, now)
  if (!who.ok) return who.decision
  if (!facts.orgs.has(orgId)) return notFound('org_missing')
  if (who.boundOrgId !== null && who.boundOrgId !== orgId) return notFound('grant_other_org')

  const orgRole = activeOrgRole(facts, orgId, who.userId)
  if (orgRole === null) return notFound('not_member')
  // ゲストは、組織に対する操作を1つもできない（表の決まり）。外部共有がオフの間は、無いのと同じ答え。
  if (!isOrgMember(orgRole) && !facts.orgs.get(orgId)?.externalSharingEnabled) {
    return notFound('external_sharing_off')
  }
  const granted: Granted = { role: null, orgRole, expiresAt: null }
  if (!canOrgRole(orgRole, action)) return deny('role_insufficient', 'role_insufficient', granted)
  if (agentsOff(facts, principal, orgId)) return deny('agents_disabled', 'agents_disabled', granted)
  return applyViaRules({
    rule: ORG_ACTION_RULES[action],
    principal,
    scopes: who.scopes,
    granted,
    publiclyShared: false,
    approval: 'share_widen',
  })
}

// ---------------------------------------------------------------------------------------------
// フォルダ（プロジェクトと、その中のフォルダ）に対する判定（SPEC_projects v07 の 5.3・5.5・9.1）
// ---------------------------------------------------------------------------------------------

/** フォルダの判定が、答えに添えるもの（存在を漏らさない 404 のときは、全部 null）。 */
export interface FolderGrant {
  /** そのフォルダが入っているプロジェクト（いちばん上のフォルダ）の ID。 */
  readonly projectId: string | null
  /** `organize`（整理だけ）、`shared`（共有）、`paused`（共有が止まっている）。 */
  readonly projectState: 'organize' | 'shared' | 'paused' | null
  /** 共有のプロジェクトでの役割（メンバーの役割と「組織の全員」の役割の強いほう）。整理だけのときは null。 */
  readonly projectRole: ProjectRole | null
}

export type FolderDecision =
  | (AccessDecision & FolderGrant)
  /**
   * 役割も道も足りているが、共有が止まっている間はできない操作（SPEC 5.5。口は 409 `project_paused` を返す）。
   * 断る文書を返す口（T3）が、この答えを 409 にする。
   */
  | ({ readonly ok: false; readonly outcome: 'project_paused'; readonly status: 409 } & Granted & FolderGrant)

const NO_PROJECT: FolderGrant = { projectId: null, projectState: null, projectRole: null }

/**
 * 「この人は、このフォルダ（プロジェクトそのもの、またはその中のフォルダ）に、これをしてよいか」。
 *
 * - 整理だけのプロジェクト: 組織のメンバーならだれでも（今のフォルダと同じ。`organize` の道の決まりがある操作だけ）。
 *   API キーと OAuth からも、今の `folder.manage` と同じ答え（成功の条件 24）。ゲストは見えない（404）。
 * - 共有のプロジェクト: プロジェクトの役割で決まる。役割が無い人には、無いフォルダと同じ答え（404。メンバーでない組織の
 *   管理者も同じ）。ただし `project.manager.appoint` は、組織の管理者（メンバーでも、メンバーでなくても）が、管理の人の
 *   居ないプロジェクトにだけできる。形を変える操作（名前と説明、中のフォルダ、消す）は、API キーと OAuth からは
 *   403 `session_required`（止まっている間も）。
 * - 共有が止まっている: 役割は今までどおり数える（名前は見える）が、`paused: false` の操作は `project_paused`。
 * - 外部共有がオフの間のゲストには、どのフォルダも無いのと同じ答え。
 * - `project_id` が空のフォルダ（移行の後に、口がまだ書いていないもの）は、いちばん上なら自分がプロジェクト、そうでなければ
 *   整理だけとして扱う（今のフォルダと同じ。プロジェクトの役割は、どちらにしても与えない）。
 */
export function decideFolder(
  facts: AccessFacts,
  principal: Principal,
  folderId: string,
  action: ProjectAction,
  now: number,
): FolderDecision {
  const hide = (detail: DenyDetail): FolderDecision => ({ ...notFound(detail), ...NO_PROJECT })
  const who = checkPrincipal(facts, principal, now)
  if (!who.ok) return { ...who.decision, ...NO_PROJECT }
  const folder = facts.folders.get(folderId)
  if (!folder) return hide('folder_missing')
  if (who.boundOrgId !== null && who.boundOrgId !== folder.orgId) return hide('grant_other_org')

  const orgRole = activeOrgRole(facts, folder.orgId, who.userId)
  if (orgRole === null) return hide('not_member')
  const member = isOrgMember(orgRole)
  if (!member && !facts.orgs.get(folder.orgId)?.externalSharingEnabled) return hide('external_sharing_off')

  const rule = PROJECT_ACTION_RULES[action]
  const projectId = folder.projectId ?? (folder.parentId === null ? folder.id : null)
  // いちばん上のフォルダが同じ組織に無ければ、プロジェクトは無いものとして扱う（整理だけ。`sharedProjectOf` と同じ）。
  const row =
    projectId === null || facts.folders.get(projectId)?.orgId !== folder.orgId
      ? undefined
      : facts.projects.get(projectId)
  const project = row !== undefined && row.sharedAt !== null ? row : null
  const granted: Granted = { role: null, orgRole, expiresAt: null }
  const via = (extra: FolderGrant): FolderDecision => {
    if (agentsOff(facts, principal, folder.orgId))
      return { ...deny('agents_disabled', 'agents_disabled', granted), ...extra }
    // 道の決まりは、プロジェクトの形で選ぶ（SPEC_projects v07 の 5.3 の道の表）。整理だけなら `organize`（今のフォルダと同じ）、
    // 共有のプロジェクトなら（止まっている間も）上に持つ決まり（形を変える操作は人だけ。API キーと OAuth は 403 `session_required`）。
    const viaRule = extra.projectState === 'organize' ? rule.organize : rule
    if (viaRule === null) return { ...deny('role_insufficient', 'project_not_shared', granted), ...extra }
    const decision = applyViaRules({
      rule: viaRule,
      principal,
      scopes: who.scopes,
      granted,
      publiclyShared: false,
      approval: 'share_widen',
    })
    if (decision.ok && extra.projectState === 'paused' && !rule.paused) {
      return { ok: false, outcome: 'project_paused', status: 409, ...granted, ...extra }
    }
    return { ...decision, ...extra }
  }

  // 整理だけ（プロジェクトの行が無い、`shared_at` が空、`project_id` が空）。
  if (project === null) {
    // ゲストは、整理だけのプロジェクトを見られない（あることも言わない）。
    if (!member) return hide('no_role')
    const extra: FolderGrant = { projectId, projectState: 'organize', projectRole: null }
    // `organize` が空の操作は、共有のプロジェクトにしか無い操作。
    if (rule.organize === null) return { ...deny('role_insufficient', 'project_not_shared', granted), ...extra }
    return via(extra)
  }

  const projectRole = projectRoleIn(facts, project, who.userId, member)
  const extra: FolderGrant = {
    projectId: project.folderId,
    projectState: project.pausedAt === null ? 'shared' : 'paused',
    projectRole,
  }
  if (rule.minProjectRole === null) {
    // 管理の人を決める: 組織の管理者だけ。そのプロジェクトのメンバーでも、メンバーでなくてもよい（SPEC_projects v07 の 9.1。
    // 編集の役割で入っている組織の owner も決められる）。だれを決められるか（相手の決まり）は、決める口が見る（T3b）。
    if (!isOrgAdmin(orgRole)) {
      return projectRole === null
        ? hide('no_role')
        : { ...deny('role_insufficient', 'role_insufficient', granted), ...extra }
    }
    // 管理の人が居るなら、決められない。メンバーでない管理者には、中が見えないまま（無いのと同じ答え）。
    if (project.hasManager)
      return projectRole === null
        ? hide('project_has_manager')
        : { ...deny('role_insufficient', 'project_has_manager', granted), ...extra }
    return via(extra)
  }
  // 役割が無い人には、無いフォルダと同じ答え（メンバーでない組織の管理者も）。
  if (projectRole === null) return hide('no_role')
  if (!member && !rule.guest) return { ...deny('role_insufficient', 'guest_not_allowed', granted), ...extra }
  if (!projectRoleAtLeast(projectRole, rule.minProjectRole)) {
    return { ...deny('role_insufficient', 'role_insufficient', granted), ...extra }
  }
  return via(extra)
}

/** 持ち主を移せないと分かったときの理由（操作そのものは、してよい人）。API は 422 で返す。 */
export type TransferProblem =
  /** 移す元と先が、同じ人。 */
  | 'same_person'
  /**
   * 移す先が、その組織の、外されていない・無効でない・ゲストでないメンバーではない。
   * （知らない人、ほかの組織の人、外された人、無効な人、ゲスト。どれかは、答えない。）
   */
  | 'recipient_not_eligible'

export type TransferDecision =
  | { readonly ok: true; readonly orgRole: OrgRole }
  /** その操作を、してはいけない人（管理者でない、人でない、所属していない…）。`denyResponse(decision)` で返す。 */
  | { readonly ok: false; readonly kind: 'access'; readonly decision: Exclude<AccessDecision, { ok: true }> }
  /** してよい人だが、移す先が正しくない。 */
  | { readonly ok: false; readonly kind: 'invalid'; readonly problem: TransferProblem }

/**
 * 「この人は、この組織で、`fromUserId` の持ち物を `toUserId` に移してよいか」（SPEC 9.1。人を外す・ゲストに
 * 替えるとき）。
 *
 * - できるのは、その組織の管理者（admin・owner）で、人（セッション）だけ。`org.artifacts.reassign`。
 * - 移す先は、その組織の、外されていない・無効でない・ゲストでないメンバー（持ち主になれる人）。
 *   **管理者が、自分を移す先に選ぶのは、かまわない**（SPEC 9.1「管理者が自分を選べば、管理者が読める」。
 *   だれが移したかは、監査の記録で分かる）。
 * - 移す元は、問わない（外された人・ゲスト・無効な人の持ち物を片づけるときにも使う）。元と先が同じは、断る。
 * - `toUserId` が null（持ち物が無いはず、という呼び方）のときは、してよい人かどうかだけを見る。
 *
 * ここで見るのは「だれが、だれに」。**「最後の owner は外せない」「持ち物があるのに移す先が無い」は、
 * 書き込みの側（db/members.ts の `changeMembership`）が、同じ取引の中で見る**（読んでから書く、をしない）。
 */
export function decideOwnershipTransfer(
  facts: AccessFacts,
  principal: Principal,
  orgId: string,
  transfer: { readonly fromUserId: string; readonly toUserId: string | null },
  now: number,
): TransferDecision {
  const decision = decideOrg(facts, principal, orgId, 'org.artifacts.reassign', now)
  if (!decision.ok) return { ok: false, kind: 'access', decision }
  const orgRole = decision.orgRole as OrgRole
  if (transfer.toUserId === null) return { ok: true, orgRole }
  if (transfer.toUserId === transfer.fromUserId) return { ok: false, kind: 'invalid', problem: 'same_person' }
  const recipient = facts.users.get(transfer.toUserId)
  const recipientRole = activeOrgRole(facts, orgId, transfer.toUserId)
  if (!recipient?.isActive || !isOrgMember(recipientRole)) {
    return { ok: false, kind: 'invalid', problem: 'recipient_not_eligible' }
  }
  return { ok: true, orgRole }
}

/** 「この人は、自分のアカウントに、これをしてよいか」（API キー、つないだエージェント）。 */
export function decideAccount(
  facts: AccessFacts,
  principal: Principal,
  action: AccountAction,
  now: number,
): AccessDecision {
  const who = checkPrincipal(facts, principal, now)
  if (!who.ok) return who.decision
  return applyViaRules({
    rule: ACCOUNT_ACTION_RULES[action],
    principal,
    scopes: who.scopes,
    granted: NOTHING,
    publiclyShared: false,
    approval: 'share_widen',
  })
}

// ---------------------------------------------------------------------------------------------
// 公開リンクだけで来た人
// ---------------------------------------------------------------------------------------------

/** 公開リンクの材料（印のハッシュから引いた、共有・文書・組織・版）。 */
export interface LinkFacts {
  readonly shareId: string
  readonly subjectType: string
  readonly role: string
  readonly pinnedVersion: number | null
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly artifactId: string
  readonly artifactDeletedAt: number | null
  readonly currentVersion: number
  readonly externalSharingEnabled: boolean
  /** 組織の設定: 公開リンク（TC-3）。言わなければオン（古いテストの材料）。 */
  readonly publicLinksEnabled?: boolean
  /** 組織の設定: ページの種類（TC-3）。切ってあると、ページの公開リンクが止まる。言わなければオン。 */
  readonly pagesEnabled?: boolean
  /** 文書などの種類（ページの公開リンクを止めるため。TC-3）。 */
  readonly kind?: string
  /** 文書などの組織（TK-2。プランの上限で止めるリンクを決めるため。判定 `decideLink` は見ない）。 */
  readonly orgId?: string
  /** 見せる版（固定の版、または今の版）が、版の表にあるか。 */
  readonly versionExists: boolean
}

export type LinkDenyDetail =
  | 'link_unknown'
  | 'link_revoked'
  | 'link_expired'
  | 'external_sharing_off'
  /** 組織の設定で、公開リンクが切ってある（TC-3）。 */
  | 'public_links_off'
  /** 組織の設定で、ページの種類が切ってあり、これはページ（TC-3）。 */
  | 'pages_off'
  | 'trashed'
  | 'no_saved_version'

export type LinkDecision =
  | {
      readonly ok: true
      readonly shareId: string
      readonly artifactId: string
      /** 見せてよい、ただ1つの版。添付も、この版の分だけ。 */
      readonly versionNo: number
      readonly expiresAt: number | null
    }
  /** どの理由でも、外への答えは同じ（「このリンクは使えません」。理由は出さない）。 */
  | { readonly ok: false; readonly status: 404; readonly reason: 'not_found'; readonly detail: LinkDenyDetail }

/**
 * 公開リンクだけで来た人が読めるもの: **リンクが指す版と、その版の添付だけ**（SPEC 9.1）。
 * 部屋にはつなげない。コメントも、版の履歴も、ほかの版も見えない（それらの入口は `decideArtifact` で、
 * 公開リンクの人は「誰か」を持たないので通れない）。
 * 取り消し・期限切れ・組織の外部共有の停止・ごみ箱は、本文にも添付にも同じように効く
 * （添付の取得も、この判定を通す）。
 */
export function decideLink(facts: LinkFacts | null, now: number): LinkDecision {
  const no = (detail: LinkDenyDetail): LinkDecision => ({ ok: false, status: 404, reason: 'not_found', detail })
  if (facts === null) return no('link_unknown')
  if (facts.subjectType !== 'link' || facts.role !== 'viewer') return no('link_unknown')
  if (facts.revokedAt !== null) return no('link_revoked')
  // 期限が、数でない値のときも、切れたものとして断る。
  if (!notExpired(facts.expiresAt, now)) return no('link_expired')
  if (!facts.externalSharingEnabled) return no('external_sharing_off')
  // 管理者の設定（TC-3）。止めるだけで、リンクは消さない（入れ直すと、同じリンクが再開する）。
  if (facts.publicLinksEnabled === false) return no('public_links_off')
  if (facts.pagesEnabled === false && facts.kind === 'page') return no('pages_off')
  if (facts.artifactDeletedAt !== null) return no('trashed')
  // 最新のリンクは、保存済みのいちばん新しい版の写し。書いている途中の中身は見せない。
  const versionNo = facts.pinnedVersion ?? facts.currentVersion
  if (versionNo < 1 || !facts.versionExists) return no('no_saved_version')
  return { ok: true, shareId: facts.shareId, artifactId: facts.artifactId, versionNo, expiresAt: facts.expiresAt }
}
