// ボードのコメント（T3b-1。SPEC v08 4章 T3b-1、W13）。右の欄（comments/CommentsPanel）と同じ一覧（comments/store.ts）を使う。
//
// - ピン: 開いているスレッドを、要素の右上の角か、キャンバスの点に出す（場面が動けば、ついてくる）。押すと右の欄で
//   そのスレッドを開く。解決済みは出さない（欄には残る）。ピンはボタンなので、Tab で届く（並びは上から、左から）。
// - 「コメントを付ける」（コメントを書ける人。閲覧の人には出さない）: 要素を1つ選んでいれば、その要素に。選んでいなければ、
//   押した所（いちばん手前の要素か、何も無ければその点）を選ぶ形になる。キーボードで押したときと Ctrl/⌘+Alt+M は、
//   選んだ要素か、画面の真ん中の点にすぐ付ける（キーボードだけでも付けられる）。どれも、右の欄に下書きを出す。
// - ピンを出せるスレッドを欄に知らせる（`setLive`）。要素が消えたスレッド・位置の形が違うスレッドは、欄が「位置の無い
//   コメント」と出す。欄の「ボードで見る」で、その場所へ動かして、ピンに焦点を置く。
// - コメントを読めない人（閲覧の人）には、この部品を置かない（一覧も読まない）。公開リンクの画面にも置かない。
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { MessageSquare, MessageSquarePlus, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { useCommentStore } from '@/comments/use-comments'
import { t } from '@/i18n'
import { anchorFor, elementQuote, hitElement, liveElements, placesOf, sceneToView, viewToScene } from './places'
import type { SceneFeed } from './scene-feed'

export interface BoardCommentsProps {
  api: ExcalidrawImperativeAPI
  feed: SceneFeed
  artifactId: string
  viewerId: string
  /** コメントを書ける（`comment.write`）。 */
  canWrite: boolean
  /** 場面の入れ物（焦点を戻す所）。 */
  container: () => HTMLElement | null
}

/** ピンの丸の大きさ（px）。 */
const PIN = 32
/** 同じ所のピンを並べる間（px）。 */
const PIN_GAP = 6
/** 本文の先頭を、ピンの名前に入れる長さ。 */
const PIN_TEXT = 60

export function BoardComments({ api, feed, artifactId, viewerId, canWrite, container }: BoardCommentsProps) {
  const { store, snapshot } = useCommentStore(artifactId, viewerId)
  const scene = useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot)
  const threads = snapshot.state.status === 'ready' ? snapshot.state.threads : null
  const byId = useMemo(() => liveElements(scene.elements), [scene.elements])
  const places = useMemo(() => placesOf(threads ?? [], byId), [threads, byId])
  const [picking, setPicking] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const layer = useRef<HTMLDivElement>(null)

  // ピンを出せるスレッドを、欄に知らせる（要素が読み込まれる前は知らせない: 全部「位置の無い」に見えるため）。
  const sceneLoaded = scene.width > 0
  const liveKey = [...places.live].sort().join(' ')
  // biome-ignore lint/correctness/useExhaustiveDependencies: 中身（ID の並び）が変わったときだけ知らせる
  useEffect(() => {
    if (threads === null || !sceneLoaded) {
      store.setLive(null)
      return
    }
    store.setLive(new Set(places.live))
  }, [store, threads, sceneLoaded, liveKey])
  useEffect(() => () => store.setLive(null), [store])

  // 欄の「ボードで見る」: その場所へ動かして、ピンに焦点を置く。
  const placesRef = useRef(places)
  placesRef.current = places
  useEffect(
    () =>
      store.onReveal((id) => {
        const place = placesRef.current.all.get(id)
        if (!place) return
        const el = place.element ? api.getSceneElements().find((e) => e.id === place.element) : undefined
        if (el) api.scrollToContent(el, { animate: true, fitToContent: false })
        else {
          const app = api.getAppState()
          const zoom = app.zoom.value > 0 ? app.zoom.value : 1
          api.updateScene({
            appState: { scrollX: app.width / 2 / zoom - place.x, scrollY: app.height / 2 / zoom - place.y },
          })
        }
        // 動かし終えてから、ピンに焦点（解決済みならピンが無いので、場面へ）。
        setTimeout(() => {
          const pin = layer.current?.querySelector<HTMLElement>(`[data-pin="${CSS.escape(id)}"]`)
          if (pin) pin.focus()
          else container()?.focus()
        }, 350)
      }),
    [api, store, container],
  )

  /** 下書きを始める（右の欄が開く）。 */
  const startAt = useCallback(
    (target: ReturnType<typeof hitElement>, point: { x: number; y: number }) => {
      const map = liveElements(api.getSceneElements() as never)
      store.startDraft({
        anchor: anchorFor(target, point),
        quote: target ? elementQuote(target, map) : '',
        blockId: null,
        tabId: null,
      })
    },
    [api, store],
  )

  /** 選んでいる要素が1つならその要素、無ければ画面の真ん中の点（キーボードの道）。 */
  const commentNow = useCallback(() => {
    const app = api.getAppState()
    const selected = Object.entries(app.selectedElementIds ?? {})
      .filter(([, on]) => on)
      .map(([id]) => id)
    const map = liveElements(api.getSceneElements() as never)
    const one = selected.length === 1 ? map.get(selected[0] as string) : undefined
    const target = one?.type === 'text' && one.containerId ? (map.get(one.containerId) ?? one) : (one ?? null)
    const zoom = app.zoom.value > 0 ? app.zoom.value : 1
    const center = { x: app.width / 2 / zoom - app.scrollX, y: app.height / 2 / zoom - app.scrollY }
    startAt(target, target ? { x: target.x, y: target.y } : center)
  }, [api, startAt])

  const onAdd = (event: React.MouseEvent) => {
    if (picking) {
      setPicking(false)
      return
    }
    const app = api.getAppState()
    const selected = Object.values(app.selectedElementIds ?? {}).filter(Boolean).length
    // キーボードで押した（detail 0）・選んでいる要素がある: すぐ付ける。ほかは、押す所を選ぶ形に。
    if (event.detail === 0 || selected === 1) commentNow()
    else setPicking(true)
  }

  // Ctrl/⌘+Alt+M（文書の「選んだ文字へのコメント」と同じ組み合わせ）。ボードの中に焦点があるときだけ。
  useEffect(() => {
    if (!canWrite) return
    const root = container()?.closest<HTMLElement>('.board-canvas')
    if (!root) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== 'KeyM') return
      event.preventDefault()
      event.stopPropagation()
      setPicking(false)
      commentNow()
    }
    root.addEventListener('keydown', onKey, true)
    return () => root.removeEventListener('keydown', onKey, true)
  }, [canWrite, container, commentNow])

  // 選ぶ形の間: Esc でやめる。
  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setPicking(false)
      addButton.current?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [picking])

  const pick = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const p = viewToScene({ x: event.clientX - box.left, y: event.clientY - box.top }, api.getAppState())
    setPicking(false)
    startAt(hitElement(api.getSceneElements() as never, p), p)
  }

  // ピン（見えている所だけ。並びは上から、左から）。
  // 同じ所のピン（同じ要素に2つ以上のスレッド）は、重ならないように右へ並べる。
  const seenAt = new Map<string, number>()
  const pins = places.pins
    .map((place) => {
      const key = `${Math.round(place.x)},${Math.round(place.y)}`
      const nth = seenAt.get(key) ?? 0
      seenAt.set(key, nth + 1)
      const at = sceneToView(place, scene.view)
      return { place, at: { x: at.x + nth * (PIN + PIN_GAP), y: at.y } }
    })
    .filter(({ at }) => at.x >= -PIN && at.y >= 0 && at.x <= scene.width && at.y <= scene.height + PIN)
    .sort((a, b) => a.at.y - b.at.y || a.at.x - b.at.x)
  const threadOf = new Map((threads ?? []).map((x) => [x.id, x]))

  return (
    <>
      {picking ? (
        <div
          className="absolute inset-0 z-10 cursor-crosshair"
          data-testid="board-comment-picker"
          onPointerDown={(event) => event.preventDefault()}
          onPointerUp={pick}
        >
          <p
            role="status"
            className="absolute inset-x-0 top-4 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-full bg-(--color-ai) px-5 py-2 text-small text-(--color-text-on-dark) shadow-(--shadow-float)"
          >
            {t('board.comments.pick')}
          </p>
        </div>
      ) : null}
      <div
        ref={layer}
        className="pointer-events-none absolute inset-0 z-[6] overflow-hidden"
      >
        {pins.map(({ place, at }) => {
          const thread = threadOf.get(place.id)
          const first = thread?.comments.find((c) => !c.deleted) ?? thread?.comments[0]
          const count = thread?.comments.filter((c) => !c.deleted).length ?? 0
          const text = (first?.body ?? '').replace(/\s+/g, ' ').trim().slice(0, PIN_TEXT)
          const active = snapshot.active === place.id
          const label = text
            ? t('board.comments.pin', { count, author: first?.author ?? '', text })
            : t('board.comments.pinNoText', { count })
          return (
            <button
              key={place.id}
              type="button"
              data-pin={place.id}
              data-active={active ? '' : undefined}
              aria-label={label}
              title={label}
              onClick={() => store.openThread(place.id)}
              className={`pointer-events-auto absolute grid place-items-center rounded-full rounded-bl-none bg-(--color-ai) text-(--color-text-on-dark) shadow-(--shadow-float) outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${active ? 'ring-2 ring-ring ring-offset-2' : ''}`}
              style={{ left: at.x, top: at.y - PIN, width: PIN, height: PIN }}
            >
              {count > 1 ? (
                <span className="text-small font-semibold tabular-nums">{count > 99 ? '99+' : count}</span>
              ) : (
                <MessageSquare className="size-4" aria-hidden="true" />
              )}
            </button>
          )
        })}
      </div>
      {canWrite ? (
        <div className="absolute end-4 top-4 z-20">
          <Button
            ref={addButton}
            type="button"
            variant={picking ? 'default' : 'secondary'}
            className="rounded-full shadow-(--shadow-float)"
            aria-pressed={picking}
            title={t('board.comments.addHint')}
            onClick={onAdd}
          >
            {picking ? <X aria-hidden="true" /> : <MessageSquarePlus aria-hidden="true" />}
            <span className="max-sm:sr-only">{t('board.comments.add')}</span>
          </Button>
        </div>
      ) : null}
    </>
  )
}
