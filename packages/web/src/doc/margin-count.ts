// 本文の横に出すコメントの数（T2b-13）。文書の画面が、余白のアイコンの列を空けるかを決めるのに使う（コメントの無い
// 文書の本文を狭めない）。数え方は comment-margin.tsx の `marginThreads` と同じ。コメントを読めない人は 0。
import { useSyncExternalStore } from 'react'
import { type CommentsSnapshot, commentStore } from '@/comments/store'
import { marginThreads } from './comment-margin'

const none = () => () => {}
const nothing = (): CommentsSnapshot | null => null

export function useMarginThreadCount(
  comments: { artifactId: string; viewerId: string } | null,
  tabId: string | null,
): number {
  const store = comments ? commentStore(comments.artifactId, comments.viewerId) : null
  const snapshot = useSyncExternalStore<CommentsSnapshot | null>(
    store?.subscribe ?? none,
    store?.getSnapshot ?? nothing,
  )
  if (!snapshot) return 0
  const state = snapshot.state
  return marginThreads(state.status === 'ready' ? state.threads : null, snapshot.live, tabId).length
}
