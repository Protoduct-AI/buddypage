// 設定の画面が使う API（T1-8a3 の /api/api-keys、T1-8a1 の /api/oauth-grants、T1-10 の /api/org）。
// 形は、答えのうち画面が使う所だけを書く。本当の判定は、いつもサーバー（ここで権限を決めない）。
import type { ApiKeyScope, OrgAllowance, OrgRole, OrgSettings } from '@app/shared'
import { type MessageKey, getLocale, t, formatDate } from '@/i18n'
import { ApiError, api } from '@/lib/api'
import { limitText } from '@/lib/limit-text'

export interface ApiKeyItem {
  id: string
  name: string
  prefix: string
  scopes: ApiKeyScope[]
  createdAt: number | null
  expiresAt: number | null
  lastUsedAt: number | null
  revokedAt: number | null
  status: 'active' | 'expired' | 'revoked' | 'unusable'
}

export interface KeyLimits {
  durations: number[]
  defaultDurationDays: number
  maxActiveKeys: number
  maxNameLength: number
  scopes: ApiKeyScope[]
  defaultScopes: ApiKeyScope[]
}

export interface KeyList {
  items: ApiKeyItem[]
  limits: KeyLimits
}

/** 作った直後の答え。`secret` は、この1回だけ出る。 */
export type MintedKey = ApiKeyItem & { secret: string }

export interface GrantItem {
  id: string
  clientId: string
  clientName: string | null
  redirectHost: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
}

/** エージェントの置き場（T6）。`folderId` は、`ok` と `paused` のときだけ。 */
export interface AgentFolderView {
  orgId: string
  folderId: string | null
  state: 'none' | 'ok' | 'paused' | 'lost'
}

/** 管理者の設定（TC-3）。`inviteDomainsBroken` は、保存されている一覧が読めない（だれも招けない）とき。 */
export type OrgSettingsView = OrgSettings & { inviteDomainsBroken?: boolean }

export interface OrgInfo {
  org: { id: string; name: string; kind: 'instance' | 'personal' | 'team'; externalSharingEnabled: boolean }
  /** 管理者の設定（TC-3。メンバーにも来る。変えられるのは管理者だけ）。 */
  settings: OrgSettingsView
  role: OrgRole
  canManage: boolean
}

/** 監査の記録の1行（TC-3）。 */
export interface AuditItem {
  id: string
  at: string
  action: string
  actor: {
    via: 'session' | 'api_key' | 'oauth' | 'system'
    userId: string | null
    name: string | null
    credentialId: string | null
    requestedBy: string | null
  }
  targetType: string
  targetId: string
  artifactId: string | null
  detail: unknown
}

export interface Member {
  userId: string
  name: string | null
  avatarUrl: string | null
  role: OrgRole
  active: boolean
  isMe: boolean
  /** 管理者が見るときだけ入る。 */
  email?: string | null
  /** 管理者が見るときだけ入る。 */
  ownedCount?: number
  /** この人あての、取り消していない指名の共有の数。外すと全部取り消される（管理者が見るときだけ。直しの一覧の 60）。 */
  namedShareCount?: number
}

/** 外した人（管理者にだけ来る）。`role` は外したときの役割。 */
export interface RemovedMember {
  userId: string
  name: string | null
  avatarUrl: string | null
  email: string | null
  role: OrgRole
  active: boolean
  removedAt: string
}

export interface MemberList {
  orgId: string
  role: OrgRole
  canManage: boolean
  items: Member[]
  truncated: boolean
  /** 外した人（管理者が見るときだけ入る）。 */
  removed?: RemovedMember[]
  /**
   * 外すときに、本人の API キーとつないだエージェントも取り消す配置か（組織が1つの配置＝セルフホスト）。
   * 管理者が見るときだけ入る（直しの一覧の 60）。
   */
  removeRevokesCredentials?: boolean
}

export interface MembershipResult {
  userId: string
  membership: { role: OrgRole; removed: boolean }
  moved: number
  /** 外した人を戻したとき。 */
  restored?: boolean
  /** 外したときに取り消した指名の共有・API キー・つないだエージェントの数（直しの一覧の 60）。 */
  sharesRevoked?: number
  keysRevoked?: number
  grantsRevoked?: number
}

/** 契約の要約（`GET /api/org/billing`）。外の ID・秘密は入らない。 */
export interface BillingView {
  configured: boolean
  plan: string | null
  status: string | null
  cancelAtPeriodEnd: boolean
  periodEnd: number | null
  hasAccount: boolean
  plans: string[]
  /** 運営がプランを割り当てた組織（申し込みのボタンを出さない。古いサーバーは送らない＝undefined は false）。 */
  assigned?: boolean
  canManage: boolean
}

/** 抜ける前の下見（TK-1d）。 */
export interface LeavePreview {
  orgId: string
  role: OrgRole
  owned: number
  sharesRevoked: number
  lastOwner: boolean
}

const enc = encodeURIComponent

export const settingsApi = {
  keys: () => api.get<KeyList>('/api/api-keys'),
  createKey: (input: { name: string; expiresInDays: number; scopes: ApiKeyScope[] }) =>
    api.post<MintedKey>('/api/api-keys', input),
  revokeKey: (id: string) => api.delete<{ id: string; revoked: true }>(`/api/api-keys/${enc(id)}`),
  grants: () => api.get<{ items: GrantItem[] }>('/api/oauth-grants'),
  revokeGrant: (id: string) => api.delete<{ revoked: number }>(`/api/oauth-grants/${enc(id)}`),
  /** 組織の設定。`orgId` は今の組織（TK-1b。無いのは組織が決まらないときだけ＝サーバーの既定）。 */
  org: (orgId?: string | null) => api.get<OrgInfo>(orgId ? `/api/org?orgId=${enc(orgId)}` : '/api/org'),
  /** チームの組織の名前を変える（TK-1a の `PATCH /api/orgs/:orgId`。管理者）。 */
  renameOrg: (orgId: string, name: string) =>
    api.patch<{ org: { id: string; name: string } }>(`/api/orgs/${enc(orgId)}`, { name }),
  /** 中身の無いチームの組織を消す（TK-1a の `DELETE /api/orgs/:orgId`。owner）。 */
  deleteOrg: (orgId: string) => api.delete<{ deleted: true }>(`/api/orgs/${enc(orgId)}`),
  /** 持ち主（owner）を渡す（TK-1d の `POST /api/orgs/:orgId/owner`。owner）。自分は `keepAs` の役割になる。 */
  handOver: (orgId: string, userId: string, keepAs: 'admin' | 'member') =>
    api.post<{ orgId: string; owner: string; role: 'admin' | 'member' }>(`/api/orgs/${enc(orgId)}/owner`, {
      userId,
      keepAs,
    }),
  /** 抜ける前の下見（TK-1d。自分の持ち物の数、取り消す指名の共有の数、最後の owner か）。 */
  leavePreview: (orgId: string) => api.get<LeavePreview>(`/api/orgs/${enc(orgId)}/leave`),
  /** 自分で抜ける（TK-1d。持ち物があれば `transferTo` が要る）。 */
  leave: (orgId: string, transferTo: string | null) =>
    api.post<{ orgId: string; left: true; moved: number; sharesRevoked: number }>(`/api/orgs/${enc(orgId)}/leave`, {
      transferTo,
    }),
  /**
   * エージェントの置き場（T6。`GET /api/me/agent-folder`）。切り替え `PROJECTS_MODE` が `on` でない配置では 404。
   * `lost` は、決めた置き場が使えなくなった（直下に戻った）。
   */
  agentFolder: (orgId: string) => api.get<AgentFolderView>(`/api/me/agent-folder?orgId=${enc(orgId)}`),
  /** 置き場を決める・外す（`folderId: null` で組織の直下）。 */
  setAgentFolder: (orgId: string, folderId: string | null) =>
    api.put<AgentFolderView>('/api/me/agent-folder', { orgId, folderId }),
  /** 上限と使用量（TC-4 の口。TK-2 の使用量の画面）。 */
  limits: (orgId: string) => api.get<OrgAllowance>(`/api/org/limits?orgId=${enc(orgId)}`),
  /** 契約の要約（TK-3。課金の差し込み口がある配置だけ。無ければ 404）。 */
  billing: (orgId: string) => api.get<BillingView>(`/api/org/billing?orgId=${enc(orgId)}`),
  /**
   * 申し込みの画面の URL（owner だけ）。送るのは組織とプランの名前と、画面の言語だけ（外の支払いの画面と領収書の
   * 言語になる。SPEC_i18n_v01 の A9）。
   */
  billingCheckout: (orgId: string, plan: string) =>
    api.post<{ url: string }>('/api/org/billing/checkout', { orgId, plan, locale: getLocale() }),
  /** 請求の画面の URL（owner だけ）。画面の言語も送る。 */
  billingPortal: (orgId: string) =>
    api.post<{ url: string }>('/api/org/billing/portal', { orgId, locale: getLocale() }),
  setExternalSharing: (orgId: string, enabled: boolean) =>
    api.patch<{ org: OrgInfo['org']; settings: OrgSettingsView }>('/api/org', {
      orgId,
      externalSharingEnabled: enabled,
    }),
  /** 管理者の設定を変える（TC-3。変える欄だけを送る）。 */
  updateSettings: (orgId: string, settings: Partial<OrgSettings>) =>
    api.patch<{ org: OrgInfo['org']; settings: OrgSettingsView }>('/api/org', { orgId, settings }),
  /** 監査の記録（TC-3。新しい順。`before` は前の答えの `next`）。 */
  audit: (orgId: string, before: string | null = null) =>
    api.get<{ items: AuditItem[]; next: string | null }>(
      `/api/org/audit?orgId=${enc(orgId)}&limit=50${before ? `&before=${enc(before)}` : ''}`,
    ),
  /** 監査の記録の CSV の道（ブラウザーが、ログインしたまま取りに行く）。 */
  auditCsvHref: (orgId: string) => `/api/org/audit.csv?orgId=${enc(orgId)}`,
  members: (orgId: string) => api.get<MemberList>(`/api/org/members?orgId=${enc(orgId)}`),
  setRole: (orgId: string, userId: string, role: OrgRole, transferTo: string | null = null) =>
    api.post<MembershipResult>('/api/org/members', { orgId, userId, role, transferTo }),
  /** 外した人を戻す（同じ道。サーバーが、外された人だと見て所属を戻す）。 */
  restoreMember: (orgId: string, userId: string, role: 'member' | 'guest') =>
    api.post<MembershipResult>('/api/org/members', { orgId, userId, role }),
  removeMember: (orgId: string, userId: string, transferTo: string | null = null) =>
    api.delete<MembershipResult>(`/api/org/members/${enc(userId)}`, { orgId, transferTo }),
  /** 退会の下見（TK-5。クラウド版だけ）。 */
  deletionPreview: () => api.get<DeletionPreview>('/api/account/deletion'),
  /** 退会を申し込む（TK-5）。自分だけが owner のチームの組織は、全部 `deleteOrgIds` に入れる（先に渡したものは入れない）。 */
  requestDeletion: (deleteOrgIds: string[]) =>
    api.post<{ state: 'pending'; requestedAt: number; purgeAt: number }>('/api/account/deletion', { deleteOrgIds }),
}

/** 退会の下見（TK-5。`GET /api/account/deletion`）。 */
export interface DeletionPreview {
  state: 'none'
  graceDays: number
  soleOwnedOrgs: { id: string; name: string; others: number; items: number }[]
  personalItems: number
  ownedElsewhere: number
  keys: number
  agents: number
  /** 断る理由（`subscription_active` など。空なら申し込める）。 */
  blockers: string[]
  retained: string[]
}

/** 表示名。名前が無い人は、一般的な表示名（SPEC 6.1。メールを代わりに出さない）。 */
export const displayName = (name: string | null | undefined): string => name?.trim() || t('settings.userFallback')

/** 失敗の理由（人が読む文）。 */
export function failureText(error: unknown): string {
  const limit = limitText(error)
  if (limit) return limit
  if (error instanceof ApiError) {
    const byCode: Partial<Record<string, MessageKey>> = {
      maintenance: 'settings.reason.maintenance',
      rate_limited: 'settings.reason.rate_limited',
      last_owner: 'settings.members.error.last_owner',
      not_team_org: 'org.error.notTeam',
      session_required: 'settings.reason.forbidden',
      owner_required: 'settings.members.error.owner_required',
      transfer_required: 'settings.members.error.transfer_required',
      recipient_not_eligible: 'settings.members.error.recipient',
      same_person: 'settings.members.error.recipient',
      conflict: 'settings.members.error.conflict',
      invalid_setting: 'admin.error.invalid_setting',
      not_found: 'settings.reason.not_found',
    }
    const key = byCode[error.message]
    if (key) return t(key)
    if (error.status === 403) return t('settings.reason.forbidden')
  }
  return t('settings.reason.unknown')
}

/** 日付（年月日）。無ければ null。 */
export function formatDay(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  return formatDate(ms, { year: 'numeric', month: 'short', day: 'numeric' })
}
