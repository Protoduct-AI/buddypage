// スライドの直す画面（段L。TL-4）。道は /l/:id（router.tsx。種類の表 lib/kinds.ts）。
//
//   上: 道具の帯（スライドの操作と、いま直している欄の文字の道具。文書の道具の帯の部品を借りる。本人の決め「帯は上」）
//   左: 縮めたスライドの並び（rail.tsx。キーボードで移る・並べ替える・消す・複製する）
//   中央: 1枚（canvas.tsx。欄ごとのエディター。欄＝文書のタブ）。その下に、隠れた欄・はみ出し・ここに居る人の知らせ
//
// - 部屋への入口は文書・ボードと共通（doc/use-room.ts）。スライドの決まりの版 `SLIDES_RULES_TARGET` を名乗る（ボードと同じ形で、
//   部屋の入口に渡す版だけを差し替える）。
// - 並びの操作は deck.ts（取り消しは、この画面が行った操作だけ。消したスライドは、手元の中身から新しい ID で足し直す。L8 (2)）。
// - 「どのスライドにいるか」は awareness の `slide`（presence.ts）。カーソルは欄のエディターが文書と同じ形で出す。
// - 消されたスライドに打っていた文は、lost.ts が見つけ、文書と同じ形（doc/unsent.tsx）で見せる。
// - 閲覧・コメントの人、部屋が書くのを止めているときは、読むだけ（帯を出さない。並びは移れるが、動かせない）。
import { CompactButton, RebaseNotice } from '@/doc/compact'
import { slidesRebase } from './rebase'
import type { DocEditor } from '@app/editor/browser'
import { textOf } from '@app/editor'
import { htmlSlidesEnabled, SLIDES_RULES, SLIDES_RULES_TARGET, slideHtmlTitle, slidesHtmlOnly } from '@app/shared'
import {
  filledSlots,
  isHtmlLayout,
  LAYOUT_CSS_MARKER,
  type LayoutName,
  MAX_SLIDES,
  readAllSlides,
  readDeckCss,
  readSlideHtml,
  slideHtmlText,
  readSlotNodes,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  MAX_SLOT_CHARS,
  NOTES_SLOT,
  SLIDES_KEY,
  type SlideView,
  type SlotKind,
  slotChars,
  type SlideTemplateName,
  slotsOf,
  TAB_KIND,
  type TabSlot,
} from '@app/slides'
import { Code, Play, Plus, X } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { toast } from 'sonner'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { usePreferences } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { useArtifactFrame } from '@/shell/topbar'
import { shownTitle } from '@/shell/topbar/title-menu'
import { RoomHint, RoomStopped } from '@/doc/room-notice'
import { UnsentText } from '@/doc/unsent'
import { isStopped, type RoomFactory, RoomFactoryContext, type RoomView, useArtifactRoom } from '@/doc/use-room'
import { SlideStage, slotName, slotsWithFit } from './canvas'
import { type DeckFailure, DeckHistory, type DeckOp, type DeckResult } from './deck'
import { type LostText, watchLostText } from './lost'
import { announceSlide, peersBySlide } from './presence'
import { type RailItem, SlideRail } from './rail'
import { SpeakerNotes } from './notes'
import { SlidesToolbar } from './toolbar'
import { liveImages, liveSlides } from './present/live'
import { Presenter } from './present/presenter'
import { usePublishSlidesExport } from './export'
import { HtmlNotices } from './html/notices'
import { deckLook, type DeckLook, sameLook } from './html/look'
import { HtmlSource } from './html/source'
import { HtmlAddMenu } from './html/add-menu'
import type { HtmlAdder } from './html/overlay'
import { HtmlSlideView } from './html/view'
import type { SlideRendered } from './html/frame'
import { LeaveConfirm } from './present/leave'
import { convertedCopy, hasLiveLayoutSlides, templateHtml } from './html-only'
import './slides.css'

export function Component() {
  const { id = '' } = useParams()
  return (
    <SlidesRules>
      <SlidesScreen artifactId={id} />
    </SlidesRules>
  )
}

/**
 * 部屋の入口に、スライドの決まりの版を名乗らせる（入口の作りは文書・ボードと共通のまま）。
 * 名乗るのは `SLIDES_RULES_TARGET`。部屋がそれより新しい版（HTML のスライド。TG-5。型をやめた後。TJ-12）で開いていれば、
 * その版まで上げて入り直す。
 */
export function SlidesRules({ children }: { children: ReactNode }) {
  const parent = useContext(RoomFactoryContext)
  const factory = useMemo<RoomFactory>(
    () => (options) => parent({ ...options, rulesVersion: SLIDES_RULES_TARGET, rulesUpTo: SLIDES_RULES.html_only }),
    [parent],
  )
  return <RoomFactoryContext.Provider value={factory}>{children}</RoomFactoryContext.Provider>
}

/** テストが、欄のエディターを受け取る口（本体では何もしない）。 */
export const SlotProbeContext = createContext<(slideId: string, slot: TabSlot, editor: DocEditor | null) => void>(
  () => {},
)

const SLIDES_ROOM = { rebase: slidesRebase }

export function SlidesScreen({ artifactId }: { artifactId: string }) {
  const frame = useArtifactFrame()
  // 「軽くする」（TC-2）で部屋の世代が替わったら、未送信のスライドの並び・型を当て直す（欄の文は見せる）。
  const room = useArtifactRoom(artifactId, SLIDES_ROOM)
  const capacity = room.refusedFull ? 'full' : room.capacity === 'ok' ? null : room.capacity
  const title = frame.artifact ? shownTitle(frame.artifact) : t('frame.untitled.slides')
  const stopped = isStopped(room.state.status) ? room.state.status : null
  // 選んでいるスライドは、部屋が手元の文書を入れ替えても（断られた後のつなぎ直し）、同じスライドのまま。
  const selection = useState<string | null>(null)
  // 型をやめた後（版 5。TJ-12）に、型のスライドが残っている＝部屋が変えられずに止めている。写しを HTML に変えて読むだけで見せる。
  const htmlOnly = slidesHtmlOnly(room.rulesVersion ?? 0)
  const unconverted = useUnconvertedCopy(room.loaded ? room.doc : null, htmlOnly)

  return (
    <section
      aria-label={t('slides.label')}
      className="slides-screen relative flex h-[calc(100dvh-3.75rem)] min-h-96 flex-col"
    >
      <h1 className="sr-only">{title}</h1>
      <div className="grid gap-2 px-4 empty:hidden">
        {stopped ? <RoomStopped status={stopped} onReconnect={room.reconnect} /> : null}
        {room.discarded.map((lost, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 捨てた順に積む。閉じたら詰める
          <UnsentText key={i} text={lost.text} onDismiss={() => room.dismissDiscarded(i)} />
        ))}
        {unconverted ? (
          <RoomHint text={t('slides.unconverted')} />
        ) : room.frozen ? (
          <RoomHint text={t('doc.room.frozen')} />
        ) : null}
        {room.state.status === 'retrying' && room.loaded ? <RoomHint text={t('doc.room.retrying')} /> : null}
        {room.rebaseDropped > 0 ? <RebaseNotice count={room.rebaseDropped} onDismiss={room.dismissRebase} /> : null}
        {capacity && room.canType ? (
          <div
            role={capacity === 'full' ? 'alert' : 'status'}
            data-testid={`slides-capacity-${capacity}`}
            className="flex flex-wrap items-center gap-3 rounded-(--radius-box) bg-(--color-bg-paper) px-5 py-3 text-small"
          >
            <p className="flex-1">{t(capacity === 'full' ? 'compact.slides.full' : 'compact.slides.near')}</p>
            <CompactButton artifactId={artifactId} />
          </div>
        ) : null}
      </div>
      {stopped ? null : room.loaded && room.doc && room.awareness ? (
        <Deck
          key={(unconverted ?? room.doc).guid}
          artifactId={artifactId}
          doc={unconverted ?? room.doc}
          awareness={room.awareness}
          room={room}
          htmlOnly={htmlOnly}
          canType={room.canType && !stopped && !unconverted}
          meId={frame.me?.id ?? null}
          selection={selection}
          title={title}
        />
      ) : (
        <div aria-busy="true" className="grid flex-1 place-items-center">
          <p role="status" className="text-small text-muted-foreground">
            {t('slides.loading')}
          </p>
        </div>
      )}
    </section>
  )
}

/**
 * 版 5 の部屋の文書に型のスライドが残っていれば、HTML に変えた写し（読むだけで見せる。部屋の文書は変えない）。
 * 残っていなければ null。部屋の文書が変わるたびに見直す（止めている部屋なので、まず変わらない）。
 */
function useUnconvertedCopy(doc: Y.Doc | null, htmlOnly: boolean): Y.Doc | null {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!doc || !htmlOnly) return
    // 型が変わるのは根の `slides`（`:l`）だけ。HTML や欄の1打ごとには見直さない。
    const bump = (tr: Y.Transaction) => {
      const root = doc.share.get(SLIDES_KEY)
      if (root && tr.changed.has(root)) setTick((n) => n + 1)
    }
    doc.on('afterTransaction', bump)
    return () => doc.off('afterTransaction', bump)
  }, [doc, htmlOnly])
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は中身が変わった合図
  return useMemo(() => (doc && htmlOnly && hasLiveLayoutSlides(doc) ? convertedCopy(doc) : null), [doc, htmlOnly, tick])
}

/** 移し替えたデッキの知らせ（TJ-12）を、この人・このデッキで出したかの印（このブラウザーの中だけ）。 */
const convertedSeenKey = (meId: string | null, artifactId: string) => `bp.slides.converted.${meId ?? '-'}.${artifactId}`

function seenConverted(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return false
  }
}

/** HTML の欄を出すか（このブラウザーの中で覚える。既定は隠す: スライドの主役は絵で、ソースではない）。 */
const SOURCE_KEY = 'bp.slides.showSource'

function readShowSource(): boolean {
  try {
    return localStorage.getItem(SOURCE_KEY) === '1'
  } catch {
    return false
  }
}

function writeShowSource(on: boolean) {
  try {
    if (on) localStorage.setItem(SOURCE_KEY, '1')
    else localStorage.removeItem(SOURCE_KEY)
  } catch {
    // 覚えられない（プライベートの窓など）。
  }
}

/** 退いた絵を残す最長の時間（ms）。次のスライドが描けないままでも、これで外す。 */
const STILL_MAX_MS = 3000

/** HTML の欄を出す・隠す（既定は隠す）。 */
function SourceToggle({ open, onToggle }: { open: boolean; onToggle(): void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="self-start"
      aria-expanded={open}
      onClick={onToggle}
      data-testid="slides-source-toggle"
    >
      <Code aria-hidden="true" />
      {open ? t('slides.html.sourceHide') : t('slides.html.sourceShow')}
    </Button>
  )
}

function markConverted(key: string) {
  try {
    localStorage.setItem(key, '1')
  } catch {
    // 覚えられない（プライベートの窓など）。次に開いたときも出る。
  }
}

/** 中身が変わるたびに進む番号（描き直しの合図。1回の描画の間に何度変わっても、描き直しは1回）。 */
function useDocTick(doc: Y.Doc): [number, () => void] {
  const [tick, setTick] = useState(0)
  const now = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => {
    let frame = 0
    const bump = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setTick((n) => n + 1)
      })
    }
    doc.on('afterTransaction', bump)
    return () => {
      doc.off('afterTransaction', bump)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [doc])
  return [tick, now]
}

function useAwarenessTick(awareness: Awareness): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    awareness.on('change', bump)
    return () => awareness.off('change', bump)
  }, [awareness])
  return tick
}

/** 中央の1枚の倍率（入る大きさで、縦横比はそのまま）。 */
function useStageScale(floor = 0.2): [React.RefCallback<HTMLElement>, number] {
  const [scale, setScale] = useState(0.5)
  const observer = useRef<ResizeObserver | null>(null)
  const floorRef = useRef(floor)
  floorRef.current = floor
  const ref = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (w <= 0 || h <= 0) return
      setScale(Math.max(floorRef.current, Math.min(w / SLIDE_WIDTH, h / SLIDE_HEIGHT, 1.25)))
    }
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(measure)
      observer.current.observe(el)
    }
  }, [])
  return [ref, scale]
}

interface DeckProps {
  artifactId: string
  doc: Y.Doc
  awareness: Awareness
  room: RoomView
  canType: boolean
  meId: string | null
  selection: [string | null, React.Dispatch<React.SetStateAction<string | null>>]
  /** デッキの題（見せる画面の名前）。 */
  title: string
  /** 型をやめた後（版 5。TJ-12）。型を選ぶ所を出さず、足すのは見本だけ。 */
  htmlOnly?: boolean
}

function Deck({ artifactId, doc, awareness, room, canType, meId, selection, title, htmlOnly = false }: DeckProps) {
  const [tick, refresh] = useDocTick(doc)
  // 書き出し（TQ-13）: 上の帯の「…」が、この部屋の文書と題を読む（押した時だけ）。
  usePublishSlidesExport(artifactId, doc, title)
  // 見せる画面（TL-5）。開いている間も、部屋の中身の変化を映す（tick で読み直す）。
  const [presenting, setPresenting] = useState<number | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は中身が変わった合図
  const shownSlides = useMemo(() => (presenting === null ? [] : liveSlides(doc)), [doc, tick, presenting !== null])
  const imageSrc = useMemo(() => liveImages(artifactId), [artifactId])
  const peersTick = useAwarenessTick(awareness)
  const { toolbarLabels } = usePreferences()
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は中身が変わった合図
  const slides = useMemo(() => readAllSlides(doc), [doc, tick])
  // デッキの見た目（HTML のスライドの枠と縮んだ絵）。変わらなければ同じものを返す（枠を描き直さないため）。
  const lookRef = useRef<DeckLook | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は中身が変わった合図
  const look = useMemo(() => {
    const next = deckLook(doc)
    if (
      lookRef.current &&
      sameLook(lookRef.current, next) &&
      lookRef.current.bg === next.bg &&
      lookRef.current.text === next.text
    )
      return lookRef.current
    lookRef.current = next
    return next
  }, [doc, tick])
  const htmlEnabled = htmlSlidesEnabled(room.rulesVersion ?? 0)
  const [rendered, setRendered] = useState<{ id: string; result: SlideRendered } | null>(null)
  const [leaveHref, setLeaveHref] = useState<string | null>(null)
  // HTML のスライドの調整の板を出す所（TJ-4。ソースの欄の上）。
  const [adjustHost, setAdjustHost] = useState<HTMLDivElement | null>(null)
  // HTML のスライドの「要素を足す」の受け口（TJ-5。覆いが出ている間だけ。関数でなく物を持つ）。
  const [htmlAdder, setHtmlAdder] = useState<{ adder: HtmlAdder } | null>(null)
  const onAdder = useCallback((adder: HtmlAdder | null) => setHtmlAdder(adder ? { adder } : null), [])
  const [showSource, setShowSource] = useState(readShowSource)
  const history = useMemo(() => new DeckHistory(doc), [doc])
  const [selected, setSelected] = selection
  const lastIndex = useRef(0)
  const [active, setActive] = useState<{ slideId: string; slot: TabSlot; editor: DocEditor } | null>(null)
  const [guarded, setGuarded] = useState<string | null>(null)
  const [lost, setLost] = useState<LostText[]>([])
  // 日本語入力の後に、欄の決まりを越えたので戻した自分の字（L13 (4)。「保存できなかった文字」と同じ知らせで、写せる）。
  const [reverted, setReverted] = useState<string[]>([])
  const [, setHistoryTick] = useState(0)
  const railFocus = useRef<(() => void) | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  // HTML のスライドは、狭い画面でも、はみ出さずに縮める（型のスライドは今までどおり）。
  const [measureRef, scale] = useStageScale(isHtmlLayout(slides.find((s) => s.id === selected)?.layout) ? 0.05 : 0.2)
  const probe = useContext(SlotProbeContext)
  const pendingFocus = useRef<string | null>(null)
  // 移し替えた（型のスライドから HTML に変えた）デッキを、直せる人が初めて開いたときの知らせ（1度だけ。TJ-12）。
  const seenKey = convertedSeenKey(meId, artifactId)
  const [convertedNotice, setConvertedNotice] = useState(
    () => htmlOnly && canType && readDeckCss(doc).includes(LAYOUT_CSS_MARKER) && !seenConverted(seenKey),
  )
  useEffect(() => {
    if (convertedNotice) markConverted(seenKey)
  }, [convertedNotice, seenKey])

  // 選んだスライドが消えた（ほかの人が消した・自分が消した）ら、同じ番号の所のスライドを選ぶ。
  const current = slides.find((s) => s.id === selected) ?? null
  useEffect(() => {
    if (current) {
      lastIndex.current = current.number - 1
      return
    }
    // まだ描き直していないだけ（この画面が今足した・戻したスライド）なら、読み直す。
    if (selected && readAllSlides(doc).some((s) => s.id === selected)) {
      refresh()
      return
    }
    // 並びが空（入れ替えた文書が、まだ部屋とそろっていない）なら、選んだものを覚えたまま待つ。
    if (slides.length === 0) return
    const next = slides[Math.min(lastIndex.current, slides.length - 1)] ?? null
    setSelected(next?.id ?? null)
  }, [current, slides, selected, doc, refresh, setSelected])

  // 居るスライドを知らせる（画面を閉じたら消す）。
  useEffect(() => {
    announceSlide(awareness, current?.id ?? null)
  }, [awareness, current?.id])
  useEffect(() => () => announceSlide(awareness, null), [awareness])

  // 消されたスライドに打っていた文の見張り。
  const lostWatch = useMemo(() => watchLostText(doc, (l) => setLost((list) => [...list, l])), [doc])
  useEffect(() => () => lostWatch.stop(), [lostWatch])

  // biome-ignore lint/correctness/useExhaustiveDependencies: peersTick は相手が変わった合図
  const peers = useMemo(() => peersBySlide(awareness, meId), [awareness, meId, peersTick])

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は中身が変わった合図（HTML のソース）
  const items: RailItem[] = useMemo(
    () =>
      slides.map((slide): RailItem => {
        if (isHtmlLayout(slide.layout)) {
          const html = readSlideHtml(doc, slide.id)
          return { slide, title: slideHtmlTitle(html), html, hidden: false, peers: peers.get(slide.id) ?? [] }
        }
        const shown = new Set(slotsOf(slide.layout))
        return {
          slide,
          title: readSlotNodes(doc, slide.id, 'title').map(textOf).join(' ').trim(),
          hidden: filledSlots(doc, slide.id).some((s) => !shown.has(s)),
          peers: peers.get(slide.id) ?? [],
        }
      }),
    [slides, doc, peers, tick],
  )

  const finish = (r: DeckResult | { failed: DeckFailure } | null, then?: (r: DeckResult) => void) => {
    setHistoryTick((n) => n + 1)
    refresh()
    if (!r) return
    if ('failed' in r) {
      if (r.failed === 'too_many_slides') toast.error(t('slides.tooMany', { max: MAX_SLIDES }))
      else if (r.failed === 'changed') toast.message(t('slides.undoSkipped'), { id: 'slides-undo' })
      return
    }
    if (r.select) setSelected(r.select)
    then?.(r)
  }
  const run = (op: DeckOp, then?: (r: DeckResult) => void) => {
    if (!canType) return
    finish(history.run(op), then)
  }

  const actions = {
    addTemplate: (name: SlideTemplateName) =>
      run(
        { type: 'add', layout: 'html', html: templateHtml(name, readDeckCss(doc)), after: current?.id ?? undefined },
        (r) => {
          pendingFocus.current = r.select
        },
      ),
    add: (layout: LayoutName | 'html') =>
      run({ type: 'add', layout, after: current?.id ?? undefined }, (r) => {
        pendingFocus.current = r.select
      }),
    duplicate: () => {
      if (current) run({ type: 'duplicate', id: current.id })
    },
    remove: () => {
      if (!current) return
      const number = current.number
      run({ type: 'delete', id: current.id }, () => {
        toast.message(t('slides.deleted', { n: number }), {
          id: 'slides-deleted',
          description: t('slides.undoNote'),
          action: { label: t('slides.deleted.undo'), onClick: () => actions.undo() },
        })
      })
    },
    moveBy: (delta: -1 | 1) => {
      if (!current) return
      const i = current.number - 1
      const j = i + delta
      if (j < 0 || j >= slides.length) return
      // 前へ: 2つ前の後ろ（先頭なら null）。後ろへ: 1つ後ろの後ろ。
      const after = delta === -1 ? (slides[j - 1]?.id ?? null) : slides[j]!.id
      run({ type: 'move', id: current.id, after })
    },
    setLayout: (layout: LayoutName) => {
      if (current && !isHtmlLayout(current.layout) && current.layout !== layout)
        run({ type: 'layout', id: current.id, layout })
    },
    undo: () => {
      if (!canType) return
      finish(history.undo(), (r) => {
        if (r.inverse.type === 'delete') toast.message(t('slides.restored'), { id: 'slides-deleted' })
      })
    },
    redo: () => {
      if (canType) finish(history.redo())
    },
  }

  // 足したスライドを開いたら、最初の欄へ焦点を入れる（欄のエディターができるのを、数回の描画まで待つ）。
  useEffect(() => {
    if (!pendingFocus.current || current?.id !== pendingFocus.current) return
    pendingFocus.current = null
    let tries = 0
    const attempt = () => {
      if (focusFirstSlot() || ++tries > 10) return
      requestAnimationFrame(attempt)
    }
    requestAnimationFrame(attempt)
  })

  const focusFirstSlot = (): boolean => {
    const el =
      stageRef.current?.querySelector<HTMLElement>('[role="textbox"]') ??
      document.querySelector<HTMLElement>('[data-testid="slide-html-source-text"]')
    el?.focus()
    return el !== null && el !== undefined && document.activeElement === el
  }
  const focusToolbar = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="slides-toolbar"] [data-tool][tabindex="0"]')
    el?.focus()
  }

  const activeKind: SlotKind | null = active && active.slideId === current?.id ? TAB_KIND[active.slot] : null
  const activeEditor = active && active.slideId === current?.id ? active.editor : null

  // 今のスライドの知らせ: 隠れた欄、はみ出し、ここに居る人。
  const notes: ReactNode[] = []
  const currentHtml = current && isHtmlLayout(current.layout) ? readSlideHtml(doc, current.id) : null
  const currentLayout = current && !isHtmlLayout(current.layout) ? (current as SlideView) : null
  // スライドを替えたら、次の絵が描けるまで、前の絵を下に残す（文字だけの仮の絵や地の色を、一瞬も見せない）。
  // 描いている絵の順は ID で決める（枠を DOM の中で動かすと読み直しになる。重なりは z で決める）。
  const htmlId = current && currentHtml !== null ? current.id : null
  const [stage, setStage] = useState<{ cur: string | null; still: string | null }>({ cur: htmlId, still: null })
  if (stage.cur !== htmlId) {
    // 退く絵は、描けていた絵。今の絵がまだ描けていなければ、前に残していた絵をそのまま残す（速く替えても何も無い絵を見せない）。
    const keep = stage.still !== null && rendered?.id !== stage.cur ? stage.still : stage.cur
    setStage({ cur: htmlId, still: htmlId !== null ? keep : null })
    // 「足す」の受け口は前のスライドのもの。次の絵の覆いが出るまで消す（前のスライドに足さない）。
    if (htmlAdder !== null) setHtmlAdder(null)
  }
  const stillHtml =
    stage.still !== null && stage.still !== htmlId
      ? (() => {
          const s = slides.find((x) => x.id === stage.still)
          return s && isHtmlLayout(s.layout) ? readSlideHtml(doc, s.id) : null
        })()
      : null
  const stillId = stillHtml !== null ? stage.still : null
  useEffect(() => {
    if (stillId === null) return
    const timer = setTimeout(() => setStage((st) => (st.still === stillId ? { ...st, still: null } : st)), STILL_MAX_MS)
    return () => clearTimeout(timer)
  }, [stillId])
  const dropStill = useCallback(() => setStage((st) => (st.still === null ? st : { ...st, still: null })), [])
  const sourceOpen = showSource && current !== null && currentHtml !== null
  const sideColumn = canType || sourceOpen
  if (current && currentHtml !== null) {
    notes.push(<HtmlNotices key="html" result={rendered?.id === current.id ? rendered.result : null} />)
  }
  if (currentLayout) {
    const shown = new Set(slotsOf(currentLayout.layout))
    const hidden = filledSlots(doc, currentLayout.id).filter((s) => !shown.has(s))
    if (hidden.length)
      notes.push(
        <p key="hidden" data-testid="slides-hidden" className="slides-note">
          {t('slides.hidden', { slots: hidden.map(slotName).join('、') })}
        </p>,
      )
    for (const { place, fit, nodes } of slotsWithFit(doc, currentLayout)) {
      // 上限の 9 割から、残りの字数（L9 (5)。部屋と同じ数え方）。
      const used = slotChars(nodes)
      if (used >= MAX_SLOT_CHARS * 0.9)
        notes.push(
          <p key={`left-${place.slot}`} data-testid="slides-chars-left" className="slides-note slides-note-warn">
            {t('slides.charsLeft', {
              slot: slotName(place.slot),
              n: Math.max(0, MAX_SLOT_CHARS - used),
              max: MAX_SLOT_CHARS,
            })}
          </p>,
        )
      if (fit.overflow)
        notes.push(
          <p key={`over-${place.slot}`} data-testid="slides-overflow" className="slides-note slides-note-warn">
            {t('slides.overflow', { slot: slotName(place.slot) })}
          </p>,
        )
    }
  }
  if (current) {
    const here = peers.get(current.id) ?? []
    if (here.length)
      notes.push(
        <p key="peers" data-testid="slides-peers-here" className="slides-note">
          {t('slides.peersHere', { names: here.map((p) => p.name ?? t('doc.someone')).join('、') })}
        </p>,
      )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canType ? (
        <div className="sticky top-15 z-20 px-4 pb-2">
          <SlidesToolbar
            actions={actions}
            layout={current?.layout ?? null}
            htmlEnabled={htmlEnabled}
            templatesOnly={htmlOnly}
            canMoveUp={current !== null && current.number > 1}
            canMoveDown={current !== null && current.number < slides.length}
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            editor={activeEditor}
            editorKind={activeKind}
            showLabels={toolbarLabels}
            onEscape={() => railFocus.current?.()}
            htmlAdd={
              current && currentHtml !== null ? (
                <HtmlAddMenu adder={htmlAdder?.adder ?? null} artifactId={artifactId} showLabel={toolbarLabels} />
              ) : undefined
            }
          />
        </div>
      ) : null}
      {convertedNotice ? (
        <div className="px-4 pb-2">
          <div
            role="status"
            data-testid="slides-converted"
            className="flex items-start gap-3 rounded-(--radius-box) bg-(--color-bg-paper) px-5 py-3 text-small"
          >
            <p className="flex-1">{t('slides.converted.body')}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="slides-converted-close"
              onClick={() => setConvertedNotice(false)}
            >
              <X aria-hidden="true" />
              {t('slides.converted.close')}
            </Button>
          </div>
        </div>
      ) : null}
      {lost.length || reverted.length ? (
        <div className="grid gap-2 px-4 pb-2">
          {reverted.map((text, i) => (
            <UnsentText
              // biome-ignore lint/suspicious/noArrayIndexKey: 戻した順に積む。閉じたら詰める
              key={`reverted-${i}`}
              body={t('slides.reverted.body')}
              text={text}
              onDismiss={() => setReverted((list) => list.filter((_, k) => k !== i))}
            />
          ))}
          {lost.map((l, i) => (
            <UnsentText
              // biome-ignore lint/suspicious/noArrayIndexKey: 見つけた順に積む。閉じたら詰める
              key={i}
              title={t('slides.lost.title')}
              body={t('slides.lost.body')}
              text={l.text}
              onDismiss={() => setLost((list) => list.filter((_, k) => k !== i))}
            />
          ))}
        </div>
      ) : null}
      <div className="grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-2 max-[700px]:grid-cols-1">
        <SlideRail
          doc={doc}
          artifactId={artifactId}
          items={items}
          selected={current?.id ?? null}
          canEdit={canType}
          tick={tick}
          look={look}
          imageSrc={imageSrc}
          live={presenting === null}
          onSelect={setSelected}
          onOpen={(id) => {
            setSelected(id)
            setTimeout(focusFirstSlot, 0)
          }}
          onMove={(id, after) => run({ type: 'move', id, after })}
          onMoveBy={actions.moveBy}
          onDelete={actions.remove}
          onDuplicate={actions.duplicate}
          onUndo={actions.undo}
          onRedo={actions.redo}
          focusRef={railFocus}
        />
        <main className="flex min-h-0 min-w-0 flex-col items-center gap-3 overflow-auto px-4 pb-6">
          <p className="sr-only" aria-live="polite">
            {current
              ? currentHtml !== null
                ? `${t('slides.count', { n: current.number, total: slides.length })} ${t('slides.html.announce', { n: current.number, title: slideHtmlTitle(currentHtml) || t('slides.rail.untitled') })}`
                : t('slides.count', { n: current.number, total: slides.length })
              : ''}
          </p>
          {current && currentHtml !== null ? (
            // 狭い画面（ソースが下）では縮めずに、下へ並べて main ごと流す（縮めると、ソースがスライドとノートに重なる）。
            <div
              className={cn(
                'grid min-h-0 w-full flex-1 grid-cols-[minmax(0,1fr)] gap-3 max-[1100px]:flex-none',
                sideColumn && 'min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(18rem,26rem)]',
              )}
            >
              <div
                ref={measureRef}
                // 測る箱は、中の1枚の幅で広がらない（広がると、測り直して大きくなり続ける）。
                className="grid min-h-0 w-full min-w-0 grid-cols-[minmax(0,1fr)] place-items-center overflow-hidden max-[1100px]:aspect-video"
                data-testid="slides-html-stage"
              >
                <div className="relative">
                  {[
                    { id: current.id, html: currentHtml, number: current.number, on: true },
                    ...(stillId !== null && stillHtml !== null
                      ? [
                          {
                            id: stillId,
                            html: stillHtml,
                            number: slides.find((x) => x.id === stillId)?.number ?? 0,
                            on: false,
                          },
                        ]
                      : []),
                  ]
                    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
                    .map((v) => (
                      <div
                        key={v.id}
                        data-stage-slide={v.id}
                        ref={v.on ? stageRef : undefined}
                        className={v.on ? 'relative z-[1]' : 'pointer-events-none absolute inset-0 z-0'}
                        aria-hidden={v.on ? undefined : true}
                        inert={v.on ? undefined : true}
                      >
                        <HtmlSlideView
                          html={v.html}
                          look={look}
                          imageSrc={imageSrc}
                          width={Math.round(SLIDE_WIDTH * scale)}
                          label={t('slides.html.frameTitle', {
                            n: v.number,
                            title: slideHtmlTitle(v.html) || t('slides.rail.untitled'),
                          })}
                          delayMs={800}
                          quiet
                          still={!v.on}
                          // 直せる人は、文字をその場で直せる（TG-6）。退いた絵も同じ形で渡す（枠を立て直さない）。
                          edit={
                            canType
                              ? {
                                  ytext: slideHtmlText(doc, v.id),
                                  onTyped: () => lostWatch.touch(v.id),
                                  onEscape: () => railFocus.current?.(),
                                  panelHost: v.on ? adjustHost : null,
                                  onAdder: v.on ? onAdder : undefined,
                                }
                              : undefined
                          }
                          // 見せる画面の間は、止める（見せる画面の枠は、今と次の 2 つまで。S10）。
                          live={presenting === null}
                          onRendered={(result) => {
                            if (!v.on) return
                            setRendered({ id: v.id, result })
                            dropStill()
                          }}
                          onKey={(key) => {
                            if (v.on && key === 'close') railFocus.current?.()
                          }}
                          onLink={(url) => {
                            if (v.on) setLeaveHref(url)
                          }}
                        />
                      </div>
                    ))}
                </div>
              </div>
              {/* 切り替えのボタンは、いつも同じ所に置く（押しても作り直さない。焦点を落とさない）。 */}
              <div className={sideColumn ? 'flex min-h-0 min-w-0 flex-col gap-3' : 'flex justify-end'}>
                {canType ? <div ref={setAdjustHost} className="contents" data-testid="slides-adjust-host" /> : null}
                <SourceToggle
                  open={sourceOpen}
                  onToggle={() => {
                    writeShowSource(!sourceOpen)
                    setShowSource(!sourceOpen)
                  }}
                />
                {sourceOpen ? (
                  <HtmlSource
                    key={current.id}
                    doc={doc}
                    slideId={current.id}
                    number={current.number}
                    canType={canType}
                    gate={room.gate}
                    onTyped={() => lostWatch.touch(current.id)}
                    onEscape={() => railFocus.current?.()}
                    className="max-[1100px]:min-h-60 min-[1100px]:min-h-0 min-[1100px]:flex-1"
                  />
                ) : null}
              </div>
            </div>
          ) : null}
          <div
            ref={currentHtml !== null ? undefined : measureRef}
            className={currentHtml !== null ? 'hidden' : 'grid min-h-0 w-full flex-1 place-items-center'}
          >
            {currentLayout ? (
              <div ref={stageRef}>
                <SlideStage
                  key={currentLayout.id}
                  doc={doc}
                  awareness={awareness}
                  artifactId={artifactId}
                  slide={currentLayout}
                  scale={scale}
                  canType={canType}
                  room={room.gate}
                  guardedSlot={guarded}
                  tick={tick}
                  onFocusSlot={(slot, editor) => {
                    setActive({ slideId: currentLayout.id, slot, editor })
                    setGuarded(`${currentLayout.id}:${slot}`)
                    lostWatch.touch(currentLayout.id)
                  }}
                  onChange={() => {}}
                  onEscape={() => railFocus.current?.()}
                  onEditor={(slot, editor) => probe(currentLayout.id, slot, editor)}
                  onReverted={(text) => setReverted((list) => [...list, text])}
                  onToolbar={focusToolbar}
                />
              </div>
            ) : current ? null : (
              <div className="grid place-items-center gap-3 text-center" data-testid="slides-empty">
                <p className="text-ui font-semibold">{t(canType ? 'slides.empty.title' : 'slides.empty.readOnly')}</p>
                {canType ? (
                  <>
                    <p className="text-small text-(--color-text-sub)">{t('slides.empty.body')}</p>
                    <Button
                      type="button"
                      onClick={() => (htmlOnly ? actions.addTemplate('title') : actions.add('title'))}
                    >
                      <Plus aria-hidden="true" />
                      {t('slides.add')}
                    </Button>
                  </>
                ) : null}
              </div>
            )}
          </div>
          {current ? (
            <div className="flex w-full max-w-(--size-doc) flex-col items-center gap-1 text-center">
              <div className="flex items-center gap-3">
                <p aria-hidden="true" className="text-caption text-(--color-text-sub)">
                  {t('slides.count', { n: current.number, total: slides.length })}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  title={t('slides.present.openHint')}
                  data-testid="slides-present-open"
                  onClick={() => setPresenting(current.number - 1)}
                >
                  <Play aria-hidden="true" />
                  {t('slides.present.open')}
                </Button>
              </div>
              {notes}
              {!canType ? <p className="slides-note">{t('slides.readOnly')}</p> : null}
              <SpeakerNotes
                key={current.id}
                doc={doc}
                awareness={awareness}
                slideId={current.id}
                number={current.number}
                canType={canType}
                room={room.gate}
                guarded={guarded === `${current.id}:${NOTES_SLOT}`}
                tick={tick}
                onFocusEditor={(editor) => {
                  setActive({ slideId: current.id, slot: NOTES_SLOT, editor })
                  setGuarded(`${current.id}:${NOTES_SLOT}`)
                  lostWatch.touch(current.id)
                }}
                onChange={() => {}}
                onEscape={() => railFocus.current?.()}
                onToolbar={focusToolbar}
                onEditor={(editor) => probe(current.id, NOTES_SLOT, editor)}
                onReverted={(text) => setReverted((list) => [...list, text])}
              />
            </div>
          ) : null}
        </main>
      </div>
      {presenting !== null ? (
        <Presenter
          slides={shownSlides}
          start={presenting}
          title={title}
          imageSrc={imageSrc}
          look={look}
          onClose={() => setPresenting(null)}
        />
      ) : null}
      {leaveHref !== null ? <LeaveConfirm href={leaveHref} onDone={() => setLeaveHref(null)} /> : null}
    </div>
  )
}
