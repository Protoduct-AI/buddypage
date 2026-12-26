// 共有の API（T1-6a。packages/api/src/routes/shares.ts）。形は、画面が使う所だけ。
import type { ShareRole } from '@app/shared'
import { request } from '@/shell/topbar/api'
import { settleRoom } from '@/lib/room-settle'

/** 共有の1行（`ShareView`）。`email` は持ち主向けの一覧にだけ入る（SPEC 6.1 の例外。API が返すようになったら出る）。 */
export interface ShareItem {
  id: string
  subject:
    | { type: 'user'; userId: string; name: string | null; email?: string | null; guest: boolean; removed: boolean }
    | { type: 'org' }
    /** `copyable`: 持ち主が後から URL をコピーできる（T2b-8。前のサーバーの答えには無い）。 */
    | { type: 'link'; copyable?: boolean }
  role: ShareRole
  version: 'latest' | number
  expiresAt: string | null
  state: 'active' | 'expired' | 'paused' | 'revoked'
  /**
   * 止まっている理由: 運営（TK-4。クラウド版）か、組織のプラン（TK-2。プランを下げて上限を越えた分・プランで作れない種類）。
   * 両方に当たるときは運営。
   */
  pausedBy?: 'ops' | 'plan'
  /** 運営がこのリンクだけを止めたときの理由と申し立ての宛先（TK-4）。 */
  linkHold?: HoldNotice
  createdAt: string
  updatedAt: string
}

export interface ShareList {
  artifactId: string
  metaRev: number
  externalSharingEnabled: boolean
  /** 運営が、このアーティファクトの共有と公開を止めている（TK-4。クラウド版。無ければ null か、無い）。 */
  hold?: HoldNotice | null
  items: ShareItem[]
}

/** 運営の止めの知らせ（TK-4。`reason` は理由の言葉、`appeal` は申し立ての宛先）。 */
export interface HoldNotice {
  reason: string
  appeal: string | null
}

/**
 * 足した・変えた答え。`url` は公開リンクを作ったときだけ入る。後からは `linkUrl` で読む（T2b-8。持ち主だけ。D1 には
 * 印のハッシュと、鍵で閉じた暗号しか無い）。
 */
export interface ShareChange {
  share: ShareItem
  metaRev: number
  url?: string | null
}

export type SubjectInput = { type: 'user'; email: string } | { type: 'org' } | { type: 'link' }
export type VersionChoice = 'latest' | 'current' | number

export interface VersionSummary {
  versionNo: number
  createdAt: string
}

const id = encodeURIComponent

export const shareApi = {
  list: (artifactId: string) => request<ShareList>(`/api/artifacts/${id(artifactId)}/shares`),
  add: (
    artifactId: string,
    metaRev: number,
    subject: SubjectInput,
    fields: { role?: ShareRole; version?: VersionChoice; expiresAt?: string | null } = {},
  ) =>
    // TY-1 の S4: 公開リンクは、作った時の中身を写すことがある。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
    settleRoom(artifactId).then(() =>
      request<ShareChange>(`/api/artifacts/${id(artifactId)}/shares`, {
        method: 'POST',
        body: { metaRev, subject, ...fields },
      }),
    ),
  change: (
    shareId: string,
    metaRev: number,
    fields: { role?: ShareRole; version?: VersionChoice; expiresAt?: string | null },
  ) => request<ShareChange>(`/api/shares/${id(shareId)}`, { method: 'PATCH', body: { metaRev, ...fields } }),
  remove: (shareId: string, metaRev: number) =>
    request<ShareChange>(`/api/shares/${id(shareId)}?metaRev=${metaRev}`, { method: 'DELETE' }),
  /** 公開リンクの URL を、後から読む（T2b-8。持ち主だけ。覚えさせない）。 */
  linkUrl: (shareId: string) => request<{ url: string }>(`/api/shares/${id(shareId)}/link`),
  versions: (artifactId: string) =>
    request<{ currentVersion: number; items: VersionSummary[] }>(`/api/artifacts/${id(artifactId)}/versions?limit=50`),
}
