// HTML のスライドを1枚、中身のオリジンの枠（frame.ts）で描く（TG-5。v02 の 4.1・9.4）。直す画面・見せる画面・公開リンクで同じ部品。
//
// - 枠は 1280×720 のまま置き、変形（transform）で縮める（枠の中の組みは、画面の幅で変わらない）。
// - `live` が偽なら、枠を立てずに縮んだ絵（thumb.tsx）だけ。生きた枠の数は、使う側が決める（直す画面は、舞台の今と退いた絵の2つ、並びは見えている分だけ）。
// - 中身のオリジンが無い・届かない: 「このスライドを描けません（中身の場所に届きません）」と、題と本文の行。
// - 10 秒応答しない・描けなかった: 「描けませんでした」と「もう一度」（枠を立て直す）。
// - ソースが変わったら、`delayMs` 待ってから描き直す（直す画面は 800ms）。
// - `edit`（直せる人だけ。TG-6・TJ-4）: 枠は adjust で立て、上に覆い（overlay.tsx）を置く。要素を選ぶ・動かす・大きさを変える・
//   文字をその場で直す。直している間・動かしている間は描き直さず、書き戻し・待ち・取り消しは edit.ts に任せる（ためていた分は、
//   終わった時に待たずに描く）。板（panel.tsx）は `panelHost` へ出す。
import type { ElBox, SlideMode, SlidePasteRaw, SlideTextSel, StructKeyName } from '@app/content/slide/protocol'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@app/slides'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { Button } from '@/components/ui/button'
import { contentOrigin } from '@/doc/diagram/render'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { createRemeasure } from './adjust'
import { createInplace, type Inplace } from './edit'
import { type ShowKey, type SlideFrame, type SlideFrameFailure, type SlideRendered, mountSlideFrame } from './frame'
import { loadSlideImages, type SlideImageSource } from './images'
import type { DeckLook } from './look'
import { AdjustLayer, type HtmlAdder, type StructBridge } from './overlay'
import { HtmlThumb } from './thumb'

/** 中身のオリジン。読み中は undefined。 */
export function useContentOrigin(): string | null | undefined {
  const [origin, setOrigin] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void contentOrigin().then((o) => {
      if (alive) setOrigin(o)
    })
    return () => {
      alive = false
    }
  }, [])
  return origin
}

type Phase = 'loading' | 'shown' | 'error' | 'failed'

/** 文字をその場で直す（TG-6）。 */
export interface HtmlSlideEdit {
  /** その1枚のソース（部屋の Y.Text）。 */
  ytext: Y.Text
  /** 書き戻した。 */
  onTyped?(): void
  /** 覆いから外へ出る（Esc）。 */
  onEscape?(): void
  /** 調整の板を出す所（無ければ板は出さない）。 */
  panelHost?: HTMLElement | null
  /** 上の帯の「足す」の受け口（TJ-5。覆いが出ている間だけ。外す時は null）。 */
  onAdder?(adder: HtmlAdder | null): void
}

export interface HtmlSlideViewProps {
  html: string
  look: DeckLook
  imageSrc: SlideImageSource
  /** 描く幅（px）。高さは 16:9。 */
  width: number
  /** 枠の名前（「スライド n: 題」）。 */
  label: string
  /** 枠を立てるか（偽なら縮んだ絵だけ）。 */
  live?: boolean
  /** ソースが変わってから描き直すまでの待ち（ms）。最初の描きは待たない。 */
  delayMs?: number
  mode?: SlideMode
  /** 直せる人だけ。あれば枠は adjust で立てる。 */
  edit?: HtmlSlideEdit
  onRendered?(result: SlideRendered): void
  onKey?(key: ShowKey): void
  onLink?(url: string): void
  className?: string
  /** 中身のオリジン（テスト用。省けば `/api/config` から読む）。 */
  origin?: string | null
  /** 枠を立てる関数（テスト用。省けば本物）。 */
  mount?: typeof mountSlideFrame
  /**
   * 静かに読む: 描けるまで、文字だけの仮の絵も地の色も出さない（透けて、下にある前の絵が見えたまま）。
   * `QUIET_WAIT_MS` 過ぎても描けなければ、仮の絵を出す。描けたら、ふわっと出す。
   */
  quiet?: boolean
  /** 退いた絵（次のスライドが描けるまで下に残す）。覆いを出さず、印も別にする。枠は立て直さない。 */
  still?: boolean
  /** 飾りの絵（並び）: 描けない時も覆い（描けませんでした・もう一度）を出さず、縮んだ絵のまま。 */
  plain?: boolean
  /** 印（テスト用の data-testid）。省けば `slide-html`（退いた絵は `slide-html-still`）。 */
  testId?: string
}

let mountForTest: typeof mountSlideFrame | undefined
/** テスト用: 画面の中のすべての絵の枠を、この関数で立てる（undefined で本物に戻す）。 */
export function setSlideFrameMountForTest(mount: typeof mountSlideFrame | undefined) {
  mountForTest = mount
}

/** 静かに読むとき、仮の絵を出すまでの待ち（ms）。 */
export const QUIET_WAIT_MS = 1500

export function HtmlSlideView({
  html,
  look,
  imageSrc,
  width,
  label,
  live = true,
  delayMs = 0,
  mode: modeProp = 'show',
  edit,
  onRendered,
  onKey,
  onLink,
  className,
  origin: originProp,
  mount = mountForTest ?? mountSlideFrame,
  quiet = false,
  still = false,
  plain = false,
  testId,
}: HtmlSlideViewProps) {
  const loaded = useContentOrigin()
  const origin = originProp !== undefined ? originProp : loaded
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<SlideFrame | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [detail, setDetail] = useState('')
  const [failure, setFailure] = useState<SlideFrameFailure | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [mounted, setMounted] = useState(0)
  // 知らせの受け口は、最新の関数を見る（枠を立て直さないため）。
  const events = useRef({ onRendered, onKey, onLink })
  events.current = { onRendered, onKey, onLink }
  const labelRef = useRef(label)
  labelRef.current = label

  const frameOn = live && typeof origin === 'string'
  const ytext = edit?.ytext ?? null
  const mode: SlideMode = ytext ? 'adjust' : modeProp
  const editRef = useRef(edit)
  editRef.current = edit

  // 文字をその場で直す（TG-6）。
  const inplaceRef = useRef<Inplace | null>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const [redraw, setRedraw] = useState(0)
  const [layout, setLayout] = useState<{ seq: number; items: ElBox[] }>({ seq: -1, items: [] })
  const [editing, setEditing] = useState(false)
  const editingRef = useRef(false)
  editingRef.current = editing
  const [others, setOthers] = useState(false)
  const [rejected, setRejected] = useState<string | null>(null)
  const hitsRef = useRef<((id: number, els: number[]) => void) | null>(null)
  // 構造のキーの知らせと、次・前のセルを選ぶ受け口（覆いが置く。TJ-9b）。
  const structRef = useRef<StructBridge | null>(null)
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const getFrame = useCallback(() => frameRef.current, [])
  const getInplace = useCallback(() => inplaceRef.current, [])
  const onAdder = useCallback((adder: HtmlAdder | null) => editRef.current?.onAdder?.(adder), [])
  useEffect(() => {
    if (!ytext) return
    const inplace = createInplace(ytext, {
      rerender() {
        setEditing(false)
        setRedraw((n) => n + 1)
      },
      rejected: (after) => setRejected(after),
      others: setOthers,
      typed: () => editRef.current?.onTyped?.(),
      note: (note) => structRef.current?.note(note),
      say: (say) => structRef.current?.say(say),
    })
    inplaceRef.current = inplace
    return () => {
      inplace.destroy()
      if (inplaceRef.current === inplace) inplaceRef.current = null
      setEditing(false)
      setOthers(false)
    }
  }, [ytext])

  const startText = useCallback((el: number, x?: number, y?: number, sel?: SlideTextSel, afterRule?: boolean) => {
    const frame = frameRef.current
    const inplace = inplaceRef.current
    if (!frame || frame.disposed || !inplace || frame.seq < 0) return
    setRejected(null)
    frame.element.focus()
    if (!frame.textStart(el, x, y, sel, afterRule)) {
      layerRef.current?.focus()
      return
    }
    inplace.start(frame.seq, el)
    setEditing(true)
  }, [])

  /** 構造を変えるキー（6.2）: 何もしなければすぐ `key_none`、次・前のセルはその場で `text_start`。 */
  const structKey = useCallback((seq: number, key: StructKeyName) => {
    const frame = frameRef.current
    const inplace = inplaceRef.current
    if (!frame || frame.disposed) return
    if (!inplace) {
      frame.keyNone()
      return
    }
    const lay = layoutRef.current
    const insideOf = (el: number) => (lay.seq === seq ? (lay.items.find((b) => b.el === el)?.inside ?? null) : null)
    const out = inplace.key(seq, key, { insideOf })
    if (out.kind === 'none') frame.keyNone()
    else if (out.kind === 'cell') {
      if (!frame.textStart(out.el, undefined, undefined, out.sel)) {
        frame.keyNone()
        return
      }
      inplace.start(seq, out.el)
      structRef.current?.pick(out.el)
    }
  }, [])

  /** 書式を残した貼り付け（TJ-9d。8.5 の 11）: 行わなければすぐ `key_none`。書いた時は描き直しの後に打ち直す。 */
  const paste = useCallback((seq: number, body: SlidePasteRaw) => {
    const frame = frameRef.current
    const inplace = inplaceRef.current
    if (!frame || frame.disposed) return
    if (!inplace || inplace.paste(seq, body).kind === 'none') frame.keyNone()
  }, [])

  // 枠を立てる（もう一度のたびに立て直す）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt は「もう一度」の合図
  useEffect(() => {
    const parent = hostRef.current
    if (!frameOn || !parent || typeof origin !== 'string') return
    setPhase('loading')
    setDetail('')
    setFailure(null)
    const remeasure = createRemeasure((seq) => {
      if (!frame.disposed && frame.seq === seq) frame.preview(null)
    })
    const frame = mount({
      contentOrigin: origin,
      parent,
      title: labelRef.current,
      mode,
      className: 'slide-html-frame',
      events: {
        onRendered(result) {
          setPhase('shown')
          setDetail('')
          events.current.onRendered?.(result)
        },
        onError(message) {
          setPhase('error')
          setDetail(message)
        },
        onKey: (key) => events.current.onKey?.(key),
        onLink: (url) => events.current.onLink?.(url),
        onLayout(seq, items) {
          // 文字を直している間の箱は使わない（直し終えた後の描きで受け直す。TJ-2 の引き継ぎ）。
          if (editingRef.current) return
          setLayout({ seq, items })
          // 枠がまだ配置していない箱（全部 0×0）なら、待って測り直しを頼む（仮の見た目を消すと、枠が layout を送り直す）。
          remeasure.layout(seq, items)
        },
        // 人が仮の見た目を当てたら、測り直しの preview(null) で消さない。
        onPreview: () => remeasure.cancel(),
        onHit: (id, els) => hitsRef.current?.(id, els),
        // 枠も受け口も1つのスライドのもの（呼ぶ側がスライドごとに key で立て直す。別のスライドの残りは来ない）。
        onText: (change) => inplaceRef.current?.text(change),
        onBusy: (on) => inplaceRef.current?.busy(on),
        onTextEnd() {
          inplaceRef.current?.end()
          // 焦点が枠に残っていれば（Esc）、覆いへ戻す（ほかの所へ移ったなら、そのまま）。
          const active = document.activeElement
          if (active === frame.element || active === document.body || active === null) layerRef.current?.focus()
        },
        onSel: (seq, run, from, to) => inplaceRef.current?.sel(seq, run, from, to),
        onStructKey: (seq, key) => structKey(seq, key),
        onPaste: (seq, body) => paste(seq, body),
        onEditKey(key) {
          // 戻す物が無ければ、枠がためた字を放す（打ちながらの書式の直後の Backspace の後は、枠が字をためる。TJ-9d）。
          if (key === 'undo') {
            if (!inplaceRef.current?.undo()) frame.keyNone()
          } else inplaceRef.current?.redo()
        },
        onFailed(reason) {
          setFailure(reason)
          setPhase('failed')
        },
      },
    })
    frameRef.current = frame
    setLayout({ seq: -1, items: [] })
    setEditing(false)
    setMounted((n) => n + 1)
    return () => {
      remeasure.cancel()
      frame.dispose()
      if (frameRef.current === frame) frameRef.current = null
    }
  }, [frameOn, origin, mode, attempt, startText, structKey, paste])

  useEffect(() => {
    frameRef.current?.element.setAttribute('title', label)
  }, [label])

  // 中身を渡す（最初はすぐ、変わったら待ってから）。文字をその場で直している間は渡さない（終わったら、待たずに渡す）。
  const firstRef = useRef(true)
  const drawnRedraw = useRef(0)
  useEffect(() => {
    if (mounted === 0) return
    const frame = frameRef.current
    if (!frame || frame.disposed) return
    const held = () => inplaceRef.current?.held() === true
    if (held()) return
    let alive = true
    const wait = firstRef.current || drawnRedraw.current !== redraw ? 0 : delayMs
    firstRef.current = false
    drawnRedraw.current = redraw
    const timer = setTimeout(() => {
      void loadSlideImages(html, look.css, imageSrc).then((images) => {
        if (!alive || frame.disposed || held()) return
        const inplace = inplaceRef.current
        frame.render({
          html,
          colors: look.colors,
          css: look.css,
          vars: look.vars,
          images,
          annotate: inplace && mode === 'adjust' ? (seq) => inplace.annotate(seq) : undefined,
        })
      })
    }, wait)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [mounted, html, look, imageSrc, delayMs, redraw, mode])

  // 枠を立て直したら、最初の描きは待たない。
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt・frameOn は枠を立て直した合図
  useEffect(() => {
    firstRef.current = true
  }, [attempt, frameOn])

  // 静かに読む間、待ちが過ぎたか（過ぎたら仮の絵を出す）。
  const [slow, setSlow] = useState(false)
  const waiting = quiet && frameOn && phase === 'loading'
  useEffect(() => {
    if (!waiting) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), QUIET_WAIT_MS)
    return () => clearTimeout(timer)
  }, [waiting])

  const scale = width / SLIDE_WIDTH
  const height = SLIDE_HEIGHT * scale
  const noOrigin = live && origin === null && !plain
  const broken = frameOn && !plain && (phase === 'error' || phase === 'failed')
  const hushed = waiting && !slow
  const showThumb = (!frameOn || phase !== 'shown') && !hushed

  return (
    <div
      className={cn('slide-html relative overflow-hidden', className)}
      style={{ width, height, background: hushed ? 'transparent' : look.bg }}
      data-quiet={hushed ? '' : undefined}
      data-testid={testId ?? (still ? 'slide-html-still' : 'slide-html')}
      data-phase={frameOn ? phase : noOrigin ? 'no_origin' : 'static'}
      data-failure={frameOn && phase === 'failed' && failure ? failure : undefined}
    >
      {showThumb ? (
        <HtmlThumb html={html} look={look} width={width} lines={6} badge={false} className="absolute inset-0" />
      ) : null}
      {frameOn ? (
        <div
          ref={hostRef}
          className={cn(
            'absolute top-0 left-0',
            quiet && 'transition-opacity duration-150 motion-reduce:transition-none',
            phase !== 'shown' && 'opacity-0',
          )}
          style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, transform: `scale(${scale})`, transformOrigin: '0 0' }}
        />
      ) : null}
      {frameOn && ytext && phase === 'shown' && !still ? (
        <AdjustLayer
          items={layout.items}
          seq={layout.seq}
          scale={scale}
          editing={editing}
          others={others}
          rejected={rejected}
          ytext={ytext}
          layerRef={layerRef}
          frame={getFrame}
          inplace={getInplace}
          hits={hitsRef}
          struct={structRef}
          panelHost={edit?.panelHost}
          colors={look.colors}
          onAdder={onAdder}
          onStartText={startText}
          onEscape={() => editRef.current?.onEscape?.()}
          onDismiss={() => {
            setRejected(null)
            layerRef.current?.focus()
          }}
        />
      ) : null}
      {noOrigin ? (
        <div className="slide-html-cover" data-testid="slide-html-no-origin">
          <p role="status" className="grid max-w-md justify-items-center gap-2 text-small font-semibold">
            <AlertTriangle aria-hidden="true" className="size-5 text-warning" />
            {t('slides.html.noOrigin')}
          </p>
        </div>
      ) : null}
      {broken ? (
        <div className="slide-html-cover" data-testid="slide-html-failed">
          <div role="alert" className="grid max-w-md justify-items-center gap-2">
            <AlertTriangle aria-hidden="true" className="size-5 text-warning" />
            <p className="text-small font-semibold">{t('slides.html.failed')}</p>
            {phase === 'error' && detail ? (
              <p className="line-clamp-3 font-mono text-caption break-words text-muted-foreground">{detail}</p>
            ) : null}
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)} data-testid="slide-html-retry">
              <RefreshCw aria-hidden="true" />
              {t('slides.html.retry')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
