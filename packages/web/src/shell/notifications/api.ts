// アプリの中の知らせ（T2b-1）が話す API（packages/api の routes/notifications.ts）。
// - GET  /api/notifications            → { items, unread }（自分あてで、今の権限で見えるもの。新しい順に最大100）
// - GET  /api/notifications/count      → { unread }
// - POST /api/notifications/:id/read   → { ok }
// - POST /api/notifications/read-all   → { ok }
// 知らせには中身が無い（種類・時刻・文書の題だけ）。中身は、開いた先の画面が、権限を確かめてから出す。
import { api } from '@/lib/api'
import { artifactPathFor } from '@/lib/kinds'

export type NoticeType =
  | 'approval.requested'
  | 'question.asked'
  | 'agent.replied'
  | 'mention.body'
  | 'mention.comment'
  /** 自分が持ち主の文書などに、新しいスレッドが付いた（TM-3）。 */
  | 'comment.thread'
  /** 自分が書いたスレッドに、返信が付いた（TM-3。人でも、エージェントでも）。 */
  | 'comment.reply'

export interface Notice {
  id: string
  type: NoticeType
  createdAt: string
  read: boolean
  /** 承認・質問が、もう待っていない。 */
  done: boolean
  artifact: { id: string; kind: 'doc' | 'board' | 'page' | 'sheet' | 'slides'; title: string }
  approvalId: string | null
  /** コメントのメンション・エージェントの返信のスレッド（T2b-7。ID だけ）。 */
  threadId?: string | null
}

export const noticesApi = {
  list: () => api.get<{ items: Notice[]; unread: number }>('/api/notifications'),
  count: () => api.get<{ unread: number }>('/api/notifications/count'),
  read: (id: string) => api.post<{ ok: true }>(`/api/notifications/${encodeURIComponent(id)}/read`),
  readAll: () => api.post<{ ok: true }>('/api/notifications/read-all'),
}

/** 開く先。承認は承認の画面、ほかは文書・ボード（質問のカードと返信は、そこに出る）。 */
export function noticeHref(notice: Notice): string {
  if (notice.type === 'approval.requested' && notice.approvalId) {
    return `/approvals/${encodeURIComponent(notice.approvalId)}`
  }
  return artifactPathFor(notice.artifact.kind, notice.artifact.id)
}
