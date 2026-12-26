// 左の、縮めたスライドの並び（TL-4）。WAI-ARIA の listbox の形: Tab で止まるのは今のスライドの1つだけ、上下の矢印・Home・End
// で移る（移ると中央の1枚も替わる）。直せる人は、Alt＋上下で並べ替え、Delete（Backspace）で消し、Ctrl/⌘＋D で複製し、
// Ctrl/⌘＋Z で取り消す。Enter で、そのスライドの最初の欄へ。マウスでは、つかんで動かせる（HTML の drag and drop）。
// 各スライドには、そこに居る人（名前は部屋が入れたもの。色だけで伝えない: 頭の字と、読み上げの名前）と、隠れた欄の印。
import type { AnySlideView, SlideView } from '@app/slides'
import { EyeOff } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import type { Peer } from '@/doc/presence'
import { AGENT_TONE, toneOf } from '@/doc/tones'
import { cn } from '@/lib/utils'
import { SlideThumb } from './canvas'
import type { SlideImageSource } from './html/images'
import type { DeckLook } from './html/look'
import { HtmlSlideView } from './html/view'
import { layoutName } from './toolbar'

export interface RailItem {
  slide: AnySlideView
  title: string
  /** HTML のスライドのソース（並びでは、見えている間だけ本物の枠で描く）。 */
  html?: string
  hidden: boolean
  peers: Peer[]
}

export interface RailProps {
  doc: Y.Doc
  artifactId: string
  items: RailItem[]
  selected: string | null
  canEdit: boolean
  /** 描き直しの合図。 */
  tick: number
  /** デッキの見た目（HTML のスライドの縮んだ絵の地と文字の色）。 */
  look: DeckLook
  /** HTML のスライドの画像の読み方。 */
  imageSrc: SlideImageSource
  /** 本物の枠で描くか（見せる画面の間は止める）。 */
  live: boolean
  onSelect(id: string): void
  onOpen(id: string): void
  onMove(id: string, after: string | null): void
  onMoveBy(delta: -1 | 1): void
  onDelete(): void
  onDuplicate(): void
  onUndo(): void
  onRedo(): void
  /** 並びの今のスライドの要素（ほかの所から、ここへ焦点を戻すため）。 */
  focusRef: React.RefObject<(() => void) | null>
}

const THUMB = 168

/** 描いたものを待つ時間（ms）。直している間の並びは、ゆっくり追いかける。 */
const RAIL_DELAY_MS = 1500
/** 見えなくなった並びの枠を外すまでの待ち（ms）。 */
const RAIL_KEEP_MS = 2000

/**
 * 並びの HTML のスライド1枚。見えている間だけ本物の枠で描く（見えなくなったら外す。枠の数を抑える）。
 * 枠は飾り: 焦点もマウスも受けない（選ぶ・つかんで動かすのは、項目のほう）。読み上げの名前も項目が持つ。
 */
function RailHtml({
  html,
  look,
  imageSrc,
  live,
}: {
  html: string
  look: DeckLook
  imageSrc: SlideImageSource
  live: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    // 見えているか分からない所（試験の場など）は、本物の枠を立てない（文字だけの縮んだ絵）。
    if (!el || typeof IntersectionObserver === 'undefined') return
    // 少し手前から立て、見えなくなっても少し待ってから外す（並びを動かすたびに枠を読み直さない）。
    let off: ReturnType<typeof setTimeout> | undefined
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          clearTimeout(off)
          if (e.isIntersecting) setSeen(true)
          else off = setTimeout(() => setSeen(false), RAIL_KEEP_MS)
        }
      },
      // 並びは自分で流れる箱。その箱を基準に、少し手前から立てる。
      { root: el.closest('[data-testid="slides-rail"]'), rootMargin: '200px 0px' },
    )
    observer.observe(el)
    return () => {
      clearTimeout(off)
      observer.disconnect()
    }
  }, [])
  return (
    <span ref={ref} className="pointer-events-none block" style={{ background: look.bg }} aria-hidden="true" inert>
      <HtmlSlideView
        html={html}
        look={look}
        imageSrc={imageSrc}
        width={THUMB}
        label=""
        live={live && seen}
        delayMs={RAIL_DELAY_MS}
        quiet
        plain
        testId="slide-rail-html"
      />
    </span>
  )
}

const initial = (name: string | null) => Array.from(name?.trim() || '?')[0] ?? '?'

export function SlideRail(props: RailProps) {
  const { items, selected, canEdit } = props
  const listRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ id: string; before: boolean } | null>(null)

  const focusSelected = () => {
    const el = listRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
    el?.focus()
    el?.scrollIntoView({ block: 'nearest' })
  }
  props.focusRef.current = focusSelected

  // 選んだスライドが替わったら、見える所まで巻く（焦点は動かさない）。
  useEffect(() => {
    if (!selected) return
    listRef.current?.querySelector<HTMLElement>(`[data-slide-id="${selected}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])

  const index = items.findIndex((i) => i.slide.id === selected)
  const go = (i: number) => {
    const item = items[Math.max(0, Math.min(items.length - 1, i))]
    if (!item) return
    props.onSelect(item.slide.id)
    queueMicrotask(focusSelected)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    const mod = event.ctrlKey || event.metaKey
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      if (!canEdit) return
      event.preventDefault()
      props.onMoveBy(event.key === 'ArrowUp' ? -1 : 1)
      queueMicrotask(focusSelected)
      return
    }
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft':
        event.preventDefault()
        go(index - 1)
        return
      case 'ArrowDown':
      case 'ArrowRight':
        event.preventDefault()
        go(index + 1)
        return
      case 'Home':
        event.preventDefault()
        go(0)
        return
      case 'End':
        event.preventDefault()
        go(items.length - 1)
        return
      case 'Enter':
        if (selected) {
          event.preventDefault()
          props.onOpen(selected)
        }
        return
      case 'Delete':
      case 'Backspace':
        if (!canEdit || !selected) return
        event.preventDefault()
        props.onDelete()
        queueMicrotask(focusSelected)
        return
    }
    if (!mod || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'd' && canEdit) {
      event.preventDefault()
      props.onDuplicate()
      queueMicrotask(focusSelected)
    } else if (key === 'z' && canEdit) {
      event.preventDefault()
      if (event.shiftKey) props.onRedo()
      else props.onUndo()
      queueMicrotask(focusSelected)
    } else if (key === 'y' && canEdit) {
      event.preventDefault()
      props.onRedo()
      queueMicrotask(focusSelected)
    }
  }

  const drop = () => {
    if (!dragging || !dropAt) return
    const at = items.findIndex((i) => i.slide.id === dropAt.id)
    const target = dropAt.before ? (items[at - 1]?.slide.id ?? null) : dropAt.id
    if (target !== dragging) props.onMove(dragging, target)
    setDragging(null)
    setDropAt(null)
  }

  const hintId = 'slides-rail-hint'
  return (
    <nav aria-label={t('slides.rail.label')} className="slides-rail flex min-h-0 flex-col">
      <p id={hintId} className="sr-only">
        {t(canEdit ? 'slides.rail.hint' : 'slides.rail.hint.readOnly')}
      </p>
      <div
        ref={listRef}
        role="listbox"
        aria-label={t('slides.rail.label')}
        aria-describedby={hintId}
        aria-activedescendant={undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-testid="slides-rail"
        className="grid min-h-0 content-start gap-3 overflow-y-auto px-3 py-3"
      >
        {items.map((item) => {
          const on = item.slide.id === selected
          const names = item.peers.map((p) => p.name ?? t('doc.someone')).join('、')
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: キーは並び（listbox）が受ける（上下の矢印・Enter など）
            <div
              key={item.slide.id}
              role="option"
              aria-selected={on}
              tabIndex={on || (selected === null && item === items[0]) ? 0 : -1}
              aria-label={`${t('slides.rail.item', { n: item.slide.number, layout: layoutName(item.slide.layout), title: item.title || t('slides.rail.untitled') })}${names ? `。${t('slides.rail.peers', { names })}` : ''}${item.hidden ? `。${t('slides.rail.hidden')}` : ''}`}
              data-slide-id={item.slide.id}
              draggable={canEdit}
              onClick={() => props.onSelect(item.slide.id)}
              onDoubleClick={() => props.onOpen(item.slide.id)}
              onDragStart={(e) => {
                setDragging(item.slide.id)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', '')
              }}
              onDragEnd={() => {
                setDragging(null)
                setDropAt(null)
              }}
              onDragOver={(e) => {
                if (!dragging) return
                e.preventDefault()
                const box = e.currentTarget.getBoundingClientRect()
                setDropAt({ id: item.slide.id, before: e.clientY < box.top + box.height / 2 })
              }}
              onDrop={(e) => {
                e.preventDefault()
                drop()
              }}
              className={cn(
                'group relative flex cursor-default gap-2 rounded-(--radius-box) p-1.5 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)',
                on ? 'bg-(--color-bg-pressed)' : 'hover:bg-(--color-bg-sunken)',
                dragging === item.slide.id && 'opacity-50',
              )}
            >
              {dropAt?.id === item.slide.id ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-x-2 h-0.5 rounded-(--radius-tick) bg-(--color-on)',
                    dropAt.before ? '-top-2' : '-bottom-2',
                  )}
                />
              ) : null}
              <span aria-hidden="true" className="w-5 flex-none pt-1 text-right text-caption text-(--color-text-sub)">
                {item.slide.number}
              </span>
              <span className="relative block flex-none overflow-hidden rounded-(--radius-thumb) shadow-(--shadow-raise)">
                {item.html !== undefined ? (
                  <RailHtml html={item.html} look={props.look} imageSrc={props.imageSrc} live={props.live} />
                ) : (
                  <SlideThumb
                    doc={props.doc}
                    slide={item.slide as Pick<SlideView, 'id' | 'layout'>}
                    artifactId={props.artifactId}
                    width={THUMB}
                  />
                )}
                {item.hidden ? (
                  <span
                    aria-hidden="true"
                    title={t('slides.rail.hidden')}
                    className="absolute bottom-1 left-1 grid size-5 place-items-center rounded-(--radius-chip) bg-(--color-bg-sunken) text-(--color-text-sub)"
                  >
                    <EyeOff className="size-3" />
                  </span>
                ) : null}
                {item.peers.length ? (
                  <span aria-hidden="true" className="absolute right-1 bottom-1 flex -space-x-1">
                    {item.peers.slice(0, 3).map((p) => {
                      const tone = p.kind === 'agent' ? AGENT_TONE : toneOf(p.userId)
                      return (
                        <span
                          key={p.clientId}
                          title={p.name ?? ''}
                          className={cn(
                            'grid size-5 place-items-center rounded-(--radius-chip) text-caption font-semibold text-(--color-on-person) ring-2 ring-(--color-bg-paper)',
                            tone.bg,
                          )}
                        >
                          {initial(p.name)}
                        </span>
                      )
                    })}
                  </span>
                ) : null}
              </span>
            </div>
          )
        })}
      </div>
    </nav>
  )
}
