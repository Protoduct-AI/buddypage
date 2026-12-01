// 招待の API（TM-2。packages/api/src/routes/invitations.ts）。形は、画面が使う所だけ。
import type { ShareRole } from '@app/shared'
import { request } from '@/shell/topbar/api'

export type InviteRole = ShareRole | 'member' | 'admin'

export interface InvitationItem {
  id: string
  kind: 'artifact' | 'org'
  /** 招いた側の一覧と、作った答えにだけ入る。 */
  email?: string
  role: InviteRole
  state: 'pending' | 'expired' | 'revoked' | 'accepted'
  invitedBy: { id: string; name: string | null }
  createdAt: string
  expiresAt: string
}

/** メールの様子。`off` はメールの無い配置、`not_sent` は上限・止められた宛先などで送れなかった。 */
export type InviteMailState = 'queued' | 'delayed' | 'off' | 'not_sent'

export interface InvitationList {
  items: InvitationItem[]
  /** セルフホスト（Access）: Access の許可リストにも足す必要がある。 */
  accessNote: boolean
}

export interface InvitationMade {
  invitation: InvitationItem
  url: string
  mail: InviteMailState
  accessNote: boolean
}

export type InviteTarget =
  | { type: 'artifact'; artifactId: string; artifactKind: string; title: string | null }
  | { type: 'org'; orgId: string; name: string }

export interface InvitationOpened {
  invitation: InvitationItem
  target: InviteTarget | null
}

export interface InvitationAccepted {
  accepted: true
  again: boolean
  target: InviteTarget | null
}

const id = encodeURIComponent

export const inviteApi = {
  listForArtifact: (artifactId: string) => request<InvitationList>(`/api/artifacts/${id(artifactId)}/invitations`),
  inviteToArtifact: (artifactId: string, email: string, role: ShareRole) =>
    request<InvitationMade>(`/api/artifacts/${id(artifactId)}/invitations`, {
      method: 'POST',
      body: { email, role },
    }),
  listForOrg: (orgId: string) => request<InvitationList>(`/api/org/invitations?orgId=${id(orgId)}`),
  inviteToOrg: (orgId: string, email: string, role: 'member' | 'admin') =>
    request<InvitationMade>('/api/org/invitations', { method: 'POST', body: { orgId, email, role } }),
  revoke: (invitationId: string) =>
    request<{ invitation: InvitationItem }>(`/api/invitations/${id(invitationId)}`, { method: 'DELETE' }),
  relink: (invitationId: string) =>
    request<{ url: string }>(`/api/invitations/${id(invitationId)}/link`, { method: 'POST' }),
  mine: () => request<{ items: InvitationItem[]; emailVerified: boolean }>('/api/invitations/mine'),
  open: (token: string) => request<InvitationOpened>('/api/invitations/open', { method: 'POST', body: { token } }),
  acceptToken: (token: string) =>
    request<InvitationAccepted>('/api/invitations/accept', { method: 'POST', body: { token } }),
  acceptId: (invitationId: string) =>
    request<InvitationAccepted>('/api/invitations/accept', { method: 'POST', body: { id: invitationId } }),
}
