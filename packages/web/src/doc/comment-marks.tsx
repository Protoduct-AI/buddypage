// 本文のコメントの印（T2a-8）。右の欄と同じ一覧（comments/store.ts）を使う。
//
// - 位置つきのスレッドの印を、エディターに描かせる（位置は Yjs の相対の位置。形はエディターが確かめる）。
//   解決済みは色を付けずに描く（印が残っているかは数える）。今のタブのものだけ。
// - 印が残っているスレッドを、欄に知らせる（付けた文字が全部消えたら、欄は「元の文字が消えました」と出す）。
//   部屋から文書を読み終えるまでは知らせない（読む前は全部「消えた」に見えるため）。
// - 印を押すと、右の欄でそのスレッドを開く。欄の「本文で見る」で、印の文字を選んで見せる。
// - コメントを読めない人（閲覧の人）には、この部品を置かない（一覧も読まない）。
// - タブ（T2b-9）: ほかのタブ（今ある）のスレッドは、印が残っているとみなす（そのタブの本文は今描いていないため）。
//   「本文で見る」がほかのタブのスレッドなら、そのタブへ移ってから見せる（移った先の本文で、この部品が見せる）。
import type { CommentMark, DocEditor } from '@app/editor/browser'
import { useEffect, useRef } from 'react'
import { useCommentStore } from '@/comments/use-comments'
import { isCommentAnchor } from '@app/editor'
import { docTabs, useDocTabs } from './tabs/store'

export interface CommentMarksProps {
  editor: DocEditor
  host: HTMLElement | null
  artifactId: string
  viewerId: string
  tabId: string
  /** 部屋から文書を読み終えたか（読み終える前は、印が残っているかを欄に知らせない）。 */
  loaded: boolean
}

export function CommentMarks({ editor, host, artifactId, viewerId, tabId, loaded }: CommentMarksProps) {
  const { store, snapshot } = useCommentStore(artifactId, viewerId)
  const threads = snapshot.state.status === 'ready' ? snapshot.state.threads : null
  const active = snapshot.active

  // 印を描く（一覧・選んでいるスレッドが変わるたびに、丸ごと入れ替える）。
  useEffect(() => {
    const marks: CommentMark[] = (threads ?? [])
      .filter((t) => isCommentAnchor(t.anchor) && (t.tabId === null || t.tabId === tabId))
      .map((t) => ({ id: t.id, anchor: t.anchor, active: t.id === active, resolved: t.status === 'resolved' }))
    editor.setCommentMarks(marks)
  }, [editor, threads, active, tabId])

  // 印が残っているスレッドを、欄に知らせる。ほかの今あるタブのスレッドは、残っているとみなす。
  const { tabs } = useDocTabs(artifactId)
  const otherTabs = tabs
    .map((x) => x.id)
    .filter((id) => id !== tabId)
    .join(' ')
  useEffect(() => {
    if (!loaded || threads === null) {
      store.setLive(null)
      return
    }
    const others = new Set(otherTabs ? otherTabs.split(' ') : [])
    const elsewhere = threads.filter((x) => x.tabId !== null && others.has(x.tabId)).map((x) => x.id)
    const report = () => store.setLive(new Set([...editor.liveComments(), ...elsewhere]))
    report()
    const off = editor.on('comments', report)
    return () => {
      off()
      store.setLive(null)
    }
  }, [editor, store, loaded, threads, otherTabs])

  // 印を押すと、そのスレッドを欄で開く（解決済みの印は押せない）。
  useEffect(() => {
    if (!host) return
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('[data-comment-thread]') : null
      const id = target?.getAttribute('data-comment-thread')
      if (!id || target?.classList.contains('doc-comment-resolved')) return
      store.openThread(id)
    }
    host.addEventListener('click', onClick)
    return () => host.removeEventListener('click', onClick)
  }, [host, store])

  // 欄の「本文で見る」。ほかのタブのスレッドなら、そのタブへ移ってから（移った先のこの部品が見せる）。
  const threadsRef = useRef(threads)
  threadsRef.current = threads
  useEffect(
    () =>
      store.onReveal((id) => {
        const thread = threadsRef.current?.find((x) => x.id === id)
        const other = thread?.tabId
        if (other && other !== tabId && docTabs.get(artifactId).tabs.some((x) => x.id === other)) {
          docTabs.revealLater(artifactId, other, id)
          return
        }
        if (editor.revealComment(id)) editor.focus()
      }),
    [editor, store, artifactId, tabId],
  )
  // 別のタブから移ってきたときの「本文で見る」（印を描いた後に）。
  useEffect(() => {
    if (threads === null) return
    const id = docTabs.takeReveal(artifactId)
    if (id && editor.revealComment(id)) editor.focus()
  }, [editor, artifactId, threads])

  return null
}
