// スライドを見せる画面（TL-5。SPEC v07 5.4）: 全画面で1枚ずつ。直す画面の「見せる」と、公開リンクの画面の両方が使う。
//
// - 開くと、この画面の板を全画面にする（Fullscreen API。使えない・断られたときは、窓いっぱいの板のまま）。
// - キー: → ・Space・PageDown・Enter・↓ で次、← ・Shift+Space・PageUp・Backspace・↑ で前、Home で最初、End で最後、Esc で閉じる。
//   全画面の間の Esc は、ブラウザーが全画面を解くのに使う（ページにキーが届かないことがある）ので、全画面が解けたら閉じる。
// - 最後の1枚の次は「終わり」の画面（もう1回「次」で閉じる、ではなく、閉じるのは Esc か閉じるボタン）。
// - 絵を押すと次へ。下の帯（前・枚数・次・閉じる）は、マウスを動かした時と、帯に焦点がある間だけ出す。
// - キーの案内（TL-6a の Q11。仮）: 開いた時に2秒だけ「→ 次へ ・ Esc 閉じる」を上に出す（目で見る人へ。読み上げには、
//   板の説明（aria-describedby）が同じことを言うので、この案内は読み上げから隠す）。
// - 板は `role="dialog"`（aria-modal）。開いた時に板へ焦点を入れ、Tab は板の中を回る。閉じたら、開く前の所へ焦点を戻す。
// - 枚数は「n / 全部」。読み上げには、移るたびに「n 枚め: 題」を知らせる。
// - リンク（TL-6a の Q10。仮）: http・https のリンクは押せる。`confirmLinks` なら（公開リンクの画面）、外へ出る前に確かめを
//   出す。そうでなければ（直す画面から開いた見せる画面）、すぐ新しいタブで開く。どちらも `noopener`・`noreferrer`。
// - 中身は読むだけ（エディターを置かない）。部屋の中身から作った並びが、見せている間に変わったら（ほかの人が消した）、
//   今の番号を並びの中に収める。
// - HTML のスライド（TG-5）: 中身のオリジンの枠で描く（html/view.tsx）。枠に焦点があるときのキーは、枠が知らせ（`key`）で
//   返す（次・前・最初・最後・閉じる）。次の1枚が HTML なら、隠して先に描いておく（生きた枠は今と次の2つまで）。
//   枠の中のリンクは、上と同じ確かめを通す。
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@app/slides'
import type { ShowKey } from '../html/frame'
import { type DeckLook, publicLook } from '../html/look'
import { HtmlSlideView } from '../html/view'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { LeaveConfirm, openOutside } from './leave'
import { type ImageSource, type PictureSlide, pictureLabel, SlidePicture } from './picture'

const HIDE_CONTROLS_MS = 2500
/** リンクで外へ出た後、全画面が解けても閉じない間（ミリ秒）。 */
const LINK_LEAVE_GRACE_MS = 3000
/** 外へ出る確かめを閉じた後、全画面が解けても閉じない間（ミリ秒）。 */
const ASK_CLOSE_GRACE_MS = 1000

export interface PresenterProps {
  slides: readonly PictureSlide[]
  /** 始める番号（0から）。 */
  start: number
  /** 板の名前（デッキの題）。 */
  title: string
  imageSrc: ImageSource
  /** リンクを押したとき、外へ出る前に確かめるか（公開リンクの画面）。既定は、すぐ開く。 */
  confirmLinks?: boolean
  /** デッキの見た目（HTML のスライドの枠に渡す。省けば既定のテーマ）。 */
  look?: DeckLook
  onClose(): void
}

const DEFAULT_LOOK = publicLook(undefined, undefined)

/** 開いた時のキーの案内を出しておく間（ミリ秒。TL-6a の Q11）。 */
export const KEYS_HINT_MS = 2000

/** 入る大きさ（縦横比はそのまま）。 */
function fitWidth(w: number, h: number): number {
  if (w <= 0 || h <= 0) return SLIDE_WIDTH / 4
  return Math.max(160, Math.min(w, (h * SLIDE_WIDTH) / SLIDE_HEIGHT))
}

export function Presenter({
  slides,
  start,
  title,
  imageSrc,
  confirmLinks = false,
  look = DEFAULT_LOOK,
  onClose,
}: PresenterProps) {
  const total = slides.length
  const [index, setIndex] = useState(() => Math.max(0, Math.min(start, total)))
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [controls, setControls] = useState(true)
  const [keysHint, setKeysHint] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setKeysHint(false), KEYS_HINT_MS)
    return () => clearTimeout(timer)
  }, [])
  const board = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [leaving, setLeaving] = useState<string | null>(null)
  const leftForLink = useRef(0)
  const askingRef = useRef(false)
  askingRef.current = leaving !== null
  const leave = useCallback((href: string) => {
    leftForLink.current = Date.now()
    openOutside(href)
  }, [])
  const links = useMemo(
    () => ({
      onLink: (href: string) => (confirmLinks ? setLeaving(href) : leave(href)),
      // 公開リンクの画面は href を付けない（右クリックのメニューなどで、確かめを通らずに開かれないように）。
      bare: confirmLinks,
    }),
    [confirmLinks, leave],
  )
  // 確かめを閉じた時（TL-6a のレビュー (4)）。全画面の Esc は、ブラウザーが全画面を解くのと、ページの Esc（確かめを
  // 閉じる）の両方になることがある。閉じた直後に全画面が解けても、発表は閉じない。
  const askClosedAt = useRef(0)
  const closeAsk = useCallback(() => {
    askClosedAt.current = Date.now()
    setLeaving(null)
  }, [])

  // 並びが縮んだら（見せている間に、ほかの人が消した）、番号を収める（終わりの画面は total）。
  const shown = Math.min(index, total)
  const atEnd = shown >= total

  const go = useCallback((to: number) => setIndex(Math.max(0, Math.min(to, total))), [total])

  // 開く: 焦点を入れ、全画面にする。閉じる: 全画面を解き、焦点を戻す。
  useLayoutEffect(() => {
    const el = board.current
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    el?.focus()
    let entered = false
    const onChange = () => {
      if (document.fullscreenElement === el) entered = true
      else if (entered) {
        // リンクで新しいタブを開いた直後に解けたとき（Firefox はタブを移ると全画面を解く）は、閉じずに、窓いっぱいの板の
        // まま残す（戻ってきた人が続きを見られる。閉じるのは Esc か閉じるボタン）。TL-6a の Q10。
        // 外へ出る確かめが出ている間に解けたとき（全画面の Esc はブラウザーが受け、確かめに届かないことがある）も、
        // 発表は閉じず、確かめだけを閉じる（やめた、と同じ）。
        const now = Date.now()
        if (
          now - leftForLink.current < LINK_LEAVE_GRACE_MS ||
          askingRef.current ||
          now - askClosedAt.current < ASK_CLOSE_GRACE_MS
        ) {
          entered = false
          setLeaving(null)
          return
        }
        closeRef.current()
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    try {
      el?.requestFullscreen?.()?.catch(() => {})
    } catch {
      // 使えない所では、窓いっぱいの板のまま。
    }
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      // 焦点は、全画面が解けてから戻す（解ける前に戻すと、ブラウザーが解く時に焦点を body へ移す）。
      const restore = () => {
        if (before?.isConnected) before.focus()
      }
      if (document.fullscreenElement && document.fullscreenElement === el && document.exitFullscreen) {
        document.exitFullscreen().then(restore, restore)
      } else {
        restore()
        // 全画面が、閉じる直前に解けたとき（Esc）も、解いた後の焦点の移りの後に、もう一度戻す。
        requestAnimationFrame(restore)
      }
    }
  }, [])

  // 板の大きさ（全画面になると変わる）。
  useLayoutEffect(() => {
    const el = board.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const wake = useCallback(() => {
    setControls(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      // 帯に焦点がある間は、隠さない。
      if (board.current?.querySelector('[data-present-controls]')?.contains(document.activeElement)) return
      setControls(false)
    }, HIDE_CONTROLS_MS)
  }, [])
  useEffect(() => {
    wake()
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [wake])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const key = e.key
    const onButton = e.target instanceof HTMLButtonElement
    let handled = true
    if (key === 'Escape') closeRef.current()
    else if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') go(shown + 1)
    else if ((key === ' ' || key === 'Enter') && !onButton) go(e.shiftKey ? shown - 1 : shown + 1)
    else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || key === 'Backspace') go(shown - 1)
    else if (key === 'Home') go(0)
    else if (key === 'End') go(Math.max(0, total - 1))
    else if (key === 'Tab') {
      // 板の中を回る（板そのものと、帯のボタン）。
      setControls(true)
      const items = [
        board.current,
        // 今の HTML のスライドの枠（枠の中では、リンクにだけ止まる）。
        ...(board.current?.querySelectorAll<HTMLElement>('[data-present-current] iframe') ?? []),
        ...(board.current?.querySelectorAll<HTMLElement>('[data-present-controls] button:not(:disabled)') ?? []),
      ].filter((x): x is HTMLDivElement | HTMLElement => x !== null)
      const at = items.indexOf(document.activeElement as HTMLElement)
      const next = items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]
      next?.focus()
    } else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  const slide = atEnd ? null : slides[shown]
  const width = fitWidth(size.w, size.h)
  // 生きた HTML の枠: 今の1枚と、次の1枚（先に描いておく）。鍵で並べるので、次へ移っても枠は立て直さない。
  const next = atEnd ? null : slides[shown + 1]
  const htmlWindow = [slide, next].filter(
    (s): s is PictureSlide => s !== null && s !== undefined && s.html !== undefined,
  )
  const onFrameKey = (key: ShowKey) => {
    // 焦点は板へ戻す（移った先が型のスライドだと、焦点のあった枠が消え、焦点が body へ落ちてキーが効かなくなる）。
    if (key !== 'close') board.current?.focus()
    if (key === 'next') go(shown + 1)
    else if (key === 'prev') go(shown - 1)
    else if (key === 'first') go(0)
    else if (key === 'last') go(Math.max(0, total - 1))
    else if (key === 'close') closeRef.current()
  }
  const announce = slide
    ? `${t('slides.count', { n: shown + 1, total })}。${pictureLabel(slide, shown + 1)}`
    : t('slides.present.end')

  return createPortal(
    <div
      ref={board}
      role="dialog"
      aria-modal="true"
      aria-label={t('slides.present.label', { title })}
      aria-describedby="slides-present-hint"
      tabIndex={-1}
      className={cn('slides-present', !controls && 'slides-present-idle')}
      data-testid="slides-present"
      data-index={shown}
      onKeyDown={onKeyDown}
      onMouseMove={wake}
    >
      <p id="slides-present-hint" className="sr-only">
        {t('slides.present.hint')}
      </p>
      {keysHint ? (
        <p className="slides-present-keys" aria-hidden="true" data-testid="slides-present-keys">
          {t('slides.present.keys')}
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite" data-testid="slides-present-live">
        {announce}
      </p>
      <div className="slides-present-stage">
        {slide ? (
          // biome-ignore lint/a11y/useKeyWithClickEvents: キーは板が受ける（→ ・Space など）。押すのはマウスの近道
          <div className="slides-present-hit" onClick={() => go(shown + 1)}>
            {slide.html === undefined ? (
              <SlidePicture key={slide.key} slide={slide} width={width} imageSrc={imageSrc} links={links} />
            ) : null}
            {htmlWindow.map((s) => {
              const on = s === slide
              const n = slides.indexOf(s) + 1
              return (
                <div
                  key={s.key}
                  className={on ? undefined : 'slides-present-prerender'}
                  aria-hidden={on ? undefined : true}
                  inert={on ? undefined : true}
                  data-present-current={on ? '' : undefined}
                >
                  <HtmlSlideView
                    html={s.html ?? ''}
                    look={look}
                    imageSrc={imageSrc}
                    width={width}
                    label={pictureLabel(s, n)}
                    onKey={on ? onFrameKey : undefined}
                    onLink={on ? links.onLink : undefined}
                  />
                </div>
              )
            })}
          </div>
        ) : (
          <div className="slides-present-end" data-testid="slides-present-end">
            <p className="text-h2">{t('slides.present.end')}</p>
            <p className="text-small">{t('slides.present.endHint')}</p>
          </div>
        )}
      </div>
      <div className="slides-present-controls" data-present-controls="" onFocus={() => setControls(true)}>
        <button
          type="button"
          className="slides-present-btn"
          aria-label={t('slides.present.prev')}
          title={t('slides.present.prev')}
          disabled={shown === 0}
          onClick={() => go(shown - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <span className="slides-present-count" data-testid="slides-present-count">
          {total === 0 ? t('slides.present.none') : t('slides.count', { n: Math.min(shown + 1, total), total })}
        </span>
        <button
          type="button"
          className="slides-present-btn"
          aria-label={t('slides.present.next')}
          title={t('slides.present.next')}
          disabled={atEnd}
          onClick={() => go(shown + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </button>
        <button
          type="button"
          className="slides-present-btn"
          aria-label={t('slides.present.close')}
          title={t('slides.present.close')}
          onClick={() => closeRef.current()}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      {leaving !== null ? (
        <LeaveConfirm href={leaving} onOpen={leave} onDone={closeAsk} returnFocus={() => board.current} />
      ) : null}
    </div>,
    document.body,
  )
}
