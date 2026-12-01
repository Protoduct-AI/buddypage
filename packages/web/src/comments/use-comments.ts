// 右の欄と本文の印が、コメントの一覧の置き場（store.ts）を使う入口。
import { useMemo, useSyncExternalStore } from 'react'
import { type CommentStore, type CommentsSnapshot, commentStore } from './store'

export type {
  CommentDraft,
  CommentItem,
  CommentThreadItem,
  CommentsSnapshot,
  Mutation,
  PanelState,
  WriteProblem,
} from './store'

/** その文書・ボードの、その人の置き場と、今の中身。 */
export function useCommentStore(
  artifactId: string,
  viewerId: string,
  fetcher: typeof fetch = fetch,
): { store: CommentStore; snapshot: CommentsSnapshot } {
  const store = useMemo(() => commentStore(artifactId, viewerId, fetcher), [artifactId, viewerId, fetcher])
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { store, snapshot }
}

/** 欄が使う形（段1の `useComments` と同じ項目に、位置つきコメントの分を足した）。 */
export function useComments(artifactId: string, viewerId: string, fetcher: typeof fetch = fetch) {
  const { store, snapshot } = useCommentStore(artifactId, viewerId, fetcher)
  return {
    ...snapshot,
    store,
    refresh: store.refresh,
    mutate: store.mutate,
    listPath: store.listPath,
  }
}
