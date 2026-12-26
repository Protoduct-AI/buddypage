// 本文の横のコメント（T2b-13。SPEC v08 3章の D10）。広い画面では本文の右にカード、狭い画面では本文の右の余白にアイコン。
// どちらにするかは文書の画面（index.tsx）が幅から決める（page-layout.ts）。見た目は comments/margin.tsx。
//
// - 出すのは、今のタブで本文に印が残っている、開いているスレッドだけ（解決済み・全体へのコメント・元の文字が消えた
//   ものは右の欄だけ）。高さは印の始まりの字の上端に合わせる（エディターの `commentTops`）。
// - カードが重なるときは下へずらす。選んでいるスレッドは印の高さに置き、ほかをその上下へずらす。
// - アイコンは、同じ行（高さの差が 8px 未満）のスレッドを1つにまとめる。押すと、その行の最初のスレッドを開く。
// - 本文が変わる・印が変わる・幅が変わる・一覧が変わるたびに、次の描画の前に1回だけ測り直す。
// - コメントを読めない人（閲覧の人）と公開リンクには出さない（この部品を置かない）。印刷には出さない。
import type { DocEditor } from '@app/editor/browser'
import { isCommentAnchor } from '@app/editor'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MarginCard, MarginIcon } from '@/comments/margin'
import { commentLabels } from '@/comments/strings'
import type { CommentThreadItem } from '@/comments/store'
import { useCommentStore } from '@/comments/use-comments'
import { CARD_GAP_PX, CARD_PX, type CommentPlacement } from './page-layout'

/** カードの間（px）。 */
const CARD_SPACE_PX = 8
/** 同じ行とみなす高さの差（px）。 */
const SAME_LINE_PX = 8
/** アイコンの高さと間（px。size-8 と 4px）。 */
const ICON_STEP_PX = 36

/** 本文の横に出してよいスレッド（開いている・位置つき・今のタブ・印が残っている）。 */
export function marginThreads(
  threads: readonly CommentThreadItem[] | null,
  live: ReadonlySet<string> | null,
  tabId: string | null,
): CommentThreadItem[] {
  if (!threads || !live) return []
  return threads.filter(
    (t) =>
      t.status === 'open' && isCommentAnchor(t.anchor) && (t.tabId === null || t.tabId === tabId) && live.has(t.id),
  )
}

/** 置きたい高さ（印の頭）と高さから、重ならない高さを決める。選んでいるものは動かさず、ほかを上下へずらす。 */
export function stackTops(
  items: readonly { want: number; height: number }[],
  activeIndex: number,
  space = CARD_SPACE_PX,
): number[] {
  const tops = items.map((x) => x.want)
  const pivot = Math.max(activeIndex, 0)
  // 選んでいるものより下: 前のものの下に詰める。
  for (let i = pivot + 1; i < items.length; i++) {
    tops[i] = Math.max(items[i]!.want, tops[i - 1]! + items[i - 1]!.height + space)
  }
  // 選んでいるものより上: 次のものの上に収める（上の端 0 より上には出さず、出るなら下へ戻して詰め直す）。
  if (activeIndex > 0) {
    for (let i = pivot - 1; i >= 0; i--) {
      tops[i] = Math.min(items[i]!.want, tops[i + 1]! - items[i]!.height - space)
    }
    if (tops[0]! < 0) {
      tops[0] = 0
      for (let i = 1; i < items.length; i++) {
        tops[i] = Math.max(tops[i]!, tops[i - 1]! + items[i - 1]!.height + space)
      }
    }
  }
  return tops
}

export interface CommentMarginProps {
  editor: DocEditor
  host: HTMLElement | null
  artifactId: string
  viewerId: string
  tabId: string | null
  placement: Exclude<CommentPlacement, 'none'>
}

export function CommentMargin({ editor, host, artifactId, viewerId, tabId, placement }: CommentMarginProps) {
  const { store, snapshot } = useCommentStore(artifactId, viewerId)
  const labels = commentLabels()
  const ready = snapshot.state.status === 'ready' ? snapshot.state : null
  const shown = useMemo(
    () => marginThreads(ready?.threads ?? null, snapshot.live, tabId),
    [ready, snapshot.live, tabId],
  )
  const active = snapshot.active
  const box = useRef<HTMLElement>(null)
  const cards = useRef(new Map<string, HTMLButtonElement>())
  // 印の頭の高さ（この部品の箱からの px）。印が DOM に無いスレッドは入らない。
  const [wants, setWants] = useState<ReadonlyMap<string, number>>(new Map())
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map())

  const measure = useCallback(() => {
    const root = box.current
    if (!root) return
    const origin = root.getBoundingClientRect().top
    // 印の位置はエディターに聞く（同じ文字に付いた2つのスレッドは、DOM では1つの要素にまとまるため）。
    const tops = editor.commentTops()
    const next = new Map<string, number>()
    for (const thread of shown) {
      const top = tops.get(thread.id)
      if (top === undefined) continue
      next.set(thread.id, Math.max(0, Math.round(top - origin)))
    }
    setWants((prev) => (sameMap(prev, next) ? prev : next))
  }, [editor, shown])

  // 測り直しのきっかけ: 本文の変更・印の変更・箱の大きさ・画面の幅。次の描画の前に1回だけ。
  useEffect(() => {
    let frame = 0
    const later = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    measure()
    const offs = [editor.on('change', later), editor.on('comments', later)]
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later)
    if (host) observer?.observe(host)
    window.addEventListener('resize', later)
    // 字の形が読み込まれると行の高さが変わる。
    void document.fonts?.ready.then(later)
    // 後から読む字（コードの塊の等幅の字など）でも、折り返しが変わる。
    document.fonts?.addEventListener?.('loadingdone', later)
    return () => {
      document.fonts?.removeEventListener?.('loadingdone', later)
      for (const off of offs) off()
      observer?.disconnect()
      window.removeEventListener('resize', later)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [editor, host, measure])

  // カードの高さを測る（文の長さで変わる）。
  useLayoutEffect(() => {
    if (placement !== 'cards') return
    const next = new Map<string, number>()
    for (const [id, el] of cards.current) next.set(id, el.offsetHeight)
    setHeights((prev) => (sameMap(prev, next) ? prev : next))
  })

  const placed = shown
    .filter((t) => wants.has(t.id))
    .sort((a, b) => wants.get(a.id)! - wants.get(b.id)! || a.id.localeCompare(b.id))

  const open = (id: string) => store.openThread(id)

  if (placement === 'cards') {
    const items = placed.map((t) => ({ want: wants.get(t.id)!, height: heights.get(t.id) ?? 96 }))
    const tops = stackTops(
      items,
      placed.findIndex((t) => t.id === active),
    )
    return (
      <section
        ref={box}
        aria-label={labels.margin}
        data-testid="comment-margin"
        data-placement="cards"
        className="absolute inset-y-0 print:hidden"
        style={{ insetInlineStart: `calc(100% + ${CARD_GAP_PX}px)`, width: CARD_PX }}
      >
        {placed.map((thread, i) => (
          <MarginCard
            key={thread.id}
            ref={(el) => {
              if (el) cards.current.set(thread.id, el)
              else cards.current.delete(thread.id)
            }}
            thread={thread}
            labels={labels}
            people={ready?.people ?? null}
            active={thread.id === active}
            top={tops[i]!}
            onOpen={() => open(thread.id)}
          />
        ))}
      </section>
    )
  }

  // アイコン: 同じ行のものをまとめ、重なれば下へずらす。
  const rows: { top: number; threads: CommentThreadItem[] }[] = []
  for (const thread of placed) {
    const want = wants.get(thread.id)!
    const last = rows.at(-1)
    if (last && Math.abs(want - last.top) < SAME_LINE_PX) last.threads.push(thread)
    else rows.push({ top: want, threads: [thread] })
  }
  const iconTops = stackTops(
    rows.map((r) => ({ want: r.top, height: ICON_STEP_PX - 4 })),
    -1,
    4,
  )
  return (
    <section
      ref={box}
      aria-label={labels.margin}
      data-testid="comment-margin"
      data-placement="icons"
      // 列の幅（40px）は、アイコンがあるときだけ。本文の右の余白は、印のある文書でだけ列の分を広げる（page-layout.ts）ので、
      // 空の列に幅を持たせると、狭い画面（320px）で紙の外へはみ出し、ページが横に流れる（SPEC_i18n_v01 の S3）。
      className={rows.length > 0 ? 'absolute inset-y-0 w-10 print:hidden' : 'absolute inset-y-0 w-0 print:hidden'}
      style={{ insetInlineStart: '100%' }}
    >
      {rows.map((row, i) => (
        <MarginIcon
          key={row.threads[0]!.id}
          threads={row.threads}
          labels={labels}
          active={row.threads.some((t) => t.id === active)}
          top={iconTops[i]!}
          onOpen={() => open(row.threads[0]!.id)}
        />
      ))}
    </section>
  )
}

function sameMap(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (b.get(k) !== v) return false
  return true
}
