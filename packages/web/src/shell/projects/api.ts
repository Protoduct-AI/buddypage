// プロジェクトの口（packages/api/src/routes/projects.ts。SPEC_projects v12 の 5.1、5.5、5.6、6章、9.1）。T4b-1 の画面が使う所だけ。
// 切り替え `PROJECTS_MODE` が `off` の間は、どの口も 404（画面は `off` の間、ここを呼ばない）。本当の判定は、いつもサーバー。
import type { ShareRole } from '@app/shared'
import { type MessageKey, t } from '@/i18n'
import { ApiError, api } from '@/lib/api'
import type { InvitationItem, InvitationList, InvitationMade } from '@/shell/invite/api'
import { inviteReason } from '@/shell/invite/parts'
import { idempotent, send } from '@/shell/list/api'

/** プロジェクトの役割（9.1）。 */
export type ProjectRole = 'manager' | 'editor' | 'commenter' | 'viewer'
export const PROJECT_ROLES: readonly ProjectRole[] = ['manager', 'editor', 'commenter', 'viewer']
/** メールで招くときに選べる役割（管理は選べない）。 */
export const INVITE_ROLES: readonly ShareRole[] = ['editor', 'commenter', 'viewer']

export interface ProjectView {
  id: string
  orgId: string
  name: string
  description: string | null
  state: 'off' | 'on' | 'paused'
  /** 「組織の全員」の役割（null は、メンバーだけ）。 */
  orgRole: ShareRole | null
  rev: number
  sharedAt: string | null
  pausedAt: string | null
  memberCount: number
  hasGuests: boolean
}

export interface ProjectRead {
  project: ProjectView
  /** 自分の役割（メンバーでなければ null）。 */
  role: ProjectRole | null
}

export interface ProjectMember {
  userId: string
  name: string | null
  /** 管理の人が、人の画面から見るときだけ入る。 */
  email?: string | null
  role: ProjectRole
  guest?: boolean
  active?: boolean
}

export interface MemberList {
  /** 管理の人が居ないときの、組織の管理者への答え（決める相手の候補だけ）。 */
  candidatesOnly: boolean
  items: ProjectMember[]
}

export interface ProjectInvitation extends InvitationItem {
  projectId?: string
}

const id = encodeURIComponent
const base = (projectId: string) => `/api/projects/${id(projectId)}`

export const projectsApi = {
  get: (projectId: string) => api.get<ProjectRead>(base(projectId)),
  update: (projectId: string, body: { rev: number; description?: string | null; orgRole?: ShareRole | null }) =>
    send<{ project: ProjectView }>(base(projectId), idempotent('PATCH', body)),
  /**
   * 共有を入れる・やめる。ほかの人の項目があるときは、初めは 409 `others_items`（`count` つき）。同意したら
   * `othersItems: 'return'` と、見せた数 `expect` を送る（その間に数が変われば 409 `others_items_changed`）。
   */
  setSharing: (projectId: string, body: { rev: number; shared: boolean; othersItems?: 'return'; expect?: number }) =>
    send<{ project: ProjectView; returned: number }>(`${base(projectId)}/sharing`, idempotent('PUT', body)),
  /** 止まっている共有を確かめ直す（管理の人だけ。1つの組織に1分に1回まで。5.5）。 */
  recheck: (projectId: string) =>
    send<{ state: ProjectView['state']; project: ProjectView | null }>(
      `${base(projectId)}/sharing/recheck`,
      idempotent('POST', {}),
    ),
  members: (projectId: string) => api.get<MemberList>(`${base(projectId)}/members`),
  /** 足す・役割を変える・管理の人を決める。 */
  setMember: (projectId: string, userId: string, role: ProjectRole) =>
    send<{ member: { userId: string; role: ProjectRole } }>(
      `${base(projectId)}/members/${id(userId)}`,
      idempotent('PUT', { role }),
    ),
  removeMember: (projectId: string, userId: string) =>
    send<{ userId: string; removed: true }>(`${base(projectId)}/members/${id(userId)}`, idempotent('DELETE')),
  invite: (projectId: string, email: string, role: ShareRole) =>
    send<InvitationMade>(`${base(projectId)}/invitations`, idempotent('POST', { email, role })),
  invitations: (projectId: string) => api.get<InvitationList>(`${base(projectId)}/invitations`),
  revokeInvitation: (projectId: string, invitationId: string) =>
    send<{ invitation: ProjectInvitation }>(`${base(projectId)}/invitations/${id(invitationId)}`, idempotent('DELETE')),
  relinkInvitation: (projectId: string, invitationId: string) =>
    send<{ url: string }>(`${base(projectId)}/invitations/${id(invitationId)}/link`, idempotent('POST', {})),
}

/** 409 `others_items`・`others_items_changed` の数（ほかの人の項目）。それ以外は null。 */
export function othersCount(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  if (error.message !== 'others_items' && error.message !== 'others_items_changed') return null
  const count = (error.body as { count?: unknown } | undefined)?.count
  return typeof count === 'number' && count >= 0 ? count : null
}

/** プロジェクトの口で断られた理由を、利用者に見せる文にする（中の言葉はそのまま見せない）。 */
export function projectReason(error: unknown): string {
  if (error instanceof ApiError) {
    const key = `projectShare.error.${error.message}` as MessageKey
    const text = t(key)
    if (text !== key) return text
  }
  // 招待・共有の言葉（invite.error.*・share.error.*）、無ければ一覧と同じ（上限・状態ごとの文）。
  return inviteReason(error)
}
