// 版の API（T1-7a。packages/api/src/routes/versions.ts）。形は、画面が使う所だけ。
import { request } from '@/shell/topbar/api'
import { settleRoom } from '@/lib/room-settle'

export type VersionTrigger = 'auto' | 'manual' | 'share' | 'agent_done' | 'restore'

export interface VersionItem {
  versionNo: number
  rev: number
  trigger: VersionTrigger
  restoredFrom: number | null
  sizeBytes: number
  /**
   * だれが残したか。`name` は表示名だけ（無ければ null →「利用者」。メールは来ない）。エージェントのとき、`userId`・
   * `name` は頼んだ人、`agentName` はエージェントの名前（T2a-11。無ければ null）。
   */
  createdBy: {
    kind: 'person' | 'agent' | 'system'
    userId: string | null
    name: string | null
    agentName?: string | null
  }
  createdAt: string
}

export interface VersionPage {
  artifactId: string
  currentVersion: number
  items: VersionItem[]
  nextBefore: number | null
}

/**
 * 1つの版の中身（T2b-3・TC-8。`GET /api/artifacts/:id/versions/:n`。packages/api/src/routes/version-content.ts）。
 * `content` は種類で分ける。形は公開リンクと同じ（文書・スライドの木は無害な形、ボードは生きた要素だけ、シートは今の値だけ、
 * ページは形とソース。ページのソースは、中身のオリジンの枠にだけ渡す）。
 */
export interface DocVersionContent {
  type: 'doc'
  form: 'plain' | 'editor'
  tabs: { title: string; blocks: unknown[] }[]
  skipped: number
}

export interface BoardVersionContent {
  type: 'board'
  elements: unknown[]
  skipped: number
}

export interface SlidesVersionContent {
  type: 'slides'
  slides: unknown[]
  /** デッキのテーマ（変えた所だけ）と共通の CSS（HTML のスライドの見た目。TJ-12 で版の画面にも渡す）。 */
  theme?: unknown
  css?: unknown
  skipped: number
}

export interface SheetVersionContent {
  type: 'sheet'
  book: unknown
  skipped: number
}

export interface PageVersionContent {
  type: 'page'
  format: unknown
  source: unknown
  skipped: number
}

export type VersionContent =
  | DocVersionContent
  | BoardVersionContent
  | SlidesVersionContent
  | SheetVersionContent
  | PageVersionContent

/**
 * 戻した答え（TC-8）: 戻してできた版と、**戻す直前の中身を写した版の番号**（`beforeRestore`。「元に戻す」の行き先）。
 * 前のサーバーや、分からないときは null か、項目が無い。
 */
export type RestoredVersion = VersionItem & { beforeRestore?: number | null }

export interface VersionDetail {
  artifactId: string
  kind: string
  currentVersion: number
  version: VersionItem & { title?: string | null }
  content: VersionContent
  notice: 'unverified_user_content'
}

const id = encodeURIComponent

export const historyApi = {
  list: (artifactId: string, before?: number | null) =>
    request<VersionPage>(`/api/artifacts/${id(artifactId)}/versions?limit=50${before ? `&before=${before}` : ''}`),
  view: (artifactId: string, versionNo: number) =>
    request<VersionDetail>(`/api/artifacts/${id(artifactId)}/versions/${versionNo}`),
  // TY-1 の S4: 部屋の今の中身を写す・今の中身から戻す。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
  save: async (artifactId: string) => {
    await settleRoom(artifactId)
    return request<VersionItem>(`/api/artifacts/${id(artifactId)}/versions`, { method: 'POST', body: {} })
  },
  restore: async (artifactId: string, versionNo: number) => {
    await settleRoom(artifactId)
    return request<RestoredVersion>(`/api/artifacts/${id(artifactId)}/versions/${versionNo}/restore`, {
      method: 'POST',
      body: {},
    })
  },
}
