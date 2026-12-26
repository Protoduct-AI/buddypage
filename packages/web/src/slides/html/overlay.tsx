// HTML のスライドの上の覆い（TJ-4。SPEC_slides_ext_v03 の 4.1〜4.3）。TG-6 の文字の覆い（矢印で文字を選ぶ）に替わる。
//
// - 1回押すと、押した点を枠に尋ね（`hit`。座標はスライドの 0〜1280・0〜720 に収める）、一番深い選べる要素を選ぶ。
//   選んだ箱の中を押して 3px より動かせば引く。引いた量は、押した点からの差（答えを待つ間の動きも失わない）。
// - 取っ手（components/resize-handles.tsx）で大きさ。Shift で縦横の比を保つ。二度押し・Enter・F2 で文字を直す（TG-6）。
// - キー（4.2）: Tab・Shift+Tab で次・前の要素（端では外へ出る）、Shift+Enter で親、Enter で文字か最初の子、
//   矢印で 1px（Shift で 10px）、Alt+矢印で幅・高さ、Esc で動かしをやめる・選びを外す・外へ出る、Ctrl/⌘+Z で取り消し。
// - 書くのは adjust.ts の `createAdjustSession`（元の値は始めた時に1回だけ写し取る）。書き戻しは edit.ts の `writeTag`。
// - 板（panel.tsx）は、使う側の置き場（`panelHost`）へ出す。名前・ぱんくず・数字の欄・揃え・要素の一覧。
// - 枠の言う箱は信用しないデータ。使うのは、枠線と取っ手の位置、選びの順だけ。名前は本体がソースから作る（edit.ts の `tags`）。
// - その2（TJ-5）: 色・文字の大きさ・順・「指定を消す」・代わりの文字は `writeTag`、複製・消す・グラフの数字・足すは、要素を
//   丸ごと書く（edit.ts）。キーは Ctrl/⌘+D で複製、Delete・Backspace で消す、Ctrl/⌘+]・[ で前へ・後ろへ。
//   足す（上の帯のメニュー）は `onAdder` で受け口を渡す。足した・複製した要素は、書いた後の描きが来たら選ぶ。
//   **流れの中の要素に `position: absolute` を書く操作は無い**（順は `relative` だけ。5.2）。
import type { ElBox, SlideTextSel } from '@app/content/slide/protocol'
import { ADJUST_LIMITS } from '@app/shared'
import type { TagChange } from '@app/shared'
import { MAX_BP_CHARTS, SLIDE_HEIGHT, SLIDE_WIDTH, type ThemeColors } from '@app/slides'
import { Copy, CornerLeftUp, Users, X } from 'lucide-react'
import {
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import type * as Y from 'yjs'
import { handleOf, ResizeHandles } from '@/components/resize-handles'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import {
  type AdjustSession,
  type CannotReason,
  type Changed,
  createAdjustSession,
  elementKind,
  type Grab,
  grabOf,
  type Handle,
  isSelectable,
  type Rect,
  readInline,
  resizeRect,
} from './adjust'
import type { Inplace, StructNote, StructSay, WholeResult } from './edit'
import type { SlideFrame } from './frame'
import {
  type AddKind,
  addTemplate,
  type ClearKind,
  type ColorProp,
  chartTextAt,
  clearChange,
  colorChange,
  canArrange,
  canColor,
  canFontSize,
  fontSizeChange,
  absInside,
  orderChange,
  type OrderMove,
  orderZ,
  readTagState,
  tooManyCharts,
} from './ops'
import { AdjustPanel } from './panel'
import { AdjustMore } from './panel-more'

/** 引き始めるまでの動き（画面の px）。 */
const DRAG_START_PX = 3

export interface AdjustLayerProps {
  /** 最後の `layout` の箱（スライドの座標）。 */
  items: ElBox[]
  /** その描きの番号。 */
  seq: number
  scale: number
  editing: boolean
  others: boolean
  rejected: string | null
  ytext: Y.Text
  layerRef: RefObject<HTMLDivElement | null>
  frame(): SlideFrame | null
  inplace(): Inplace | null
  /** 枠の `hit` の答えの受け口（view.tsx が呼ぶ）。 */
  hits: MutableRefObject<((id: number, els: number[]) => void) | null>
  /** 構造のキーの知らせ・次のセルを選ぶ受け口（view.tsx が呼ぶ。TJ-9b）。 */
  struct?: MutableRefObject<StructBridge | null>
  /** 板を出す所（無ければ出さない）。 */
  panelHost?: HTMLElement | null
  /** デッキのテーマの色（板の色の見本）。 */
  colors?: ThemeColors | null
  /** 上の帯の「足す」に、足す受け口を渡す（外す時は null）。 */
  onAdder?(adder: HtmlAdder | null): void
  /** `afterRule`: 打ちながらの書式で書いた直後（TJ-9d。枠は次の Backspace を取り消しにする）。 */
  onStartText(el: number, x?: number, y?: number, sel?: SlideTextSel, afterRule?: boolean): void
  onEscape?(): void
  onDismiss(): void
}

/** 構造のキーの受け口（覆いが置く）。 */
export interface StructBridge {
  /** 見える1行の知らせ。 */
  note(note: StructNote): void
  /** 読み上げだけの断り。 */
  say(say: StructSay): void
  /** 次・前のセルへ移った（その要素を選んだ印にする）。 */
  pick(el: number): void
}

/** 構造のキーの文（9.4）。 */
export function structText(key: StructNote | StructSay): string {
  return t(`slides.html.struct.${key}` as 'slides.html.struct.check')
}

type Drag =
  | { kind: 'hit'; id: number; start: { x: number; y: number }; last: { x: number; y: number } }
  | {
      kind: 'press'
      el: number
      start: { x: number; y: number }
      last: { x: number; y: number }
      /** 選んだ箱の中を押した（引かずに離したら、押した所の要素を選び直す）。 */
      fresh?: boolean
    }
  | { kind: 'move'; g: Grab; start: { x: number; y: number } }
  | { kind: 'resize'; g: Grab; handle: Handle; start: { x: number; y: number } }

/** 書けなかった理由（`cannot` = 画面ではできない、`style` = その値は書けない、ほかは edit.ts の `WholeResult`）。 */
export type FailReason = 'cannot' | 'style' | 'unbalanced' | 'charts' | 'chart' | 'too_big'

export type Notice =
  | { kind: 'cannot'; reason: CannotReason }
  | { kind: 'others' }
  | { kind: 'fail'; reason: FailReason }
  /** 0 より下の順を書いた（地の色のある入れ物の後ろに隠れることがある。5.2）。 */
  | { kind: 'behind' }
  /** 構造のキー・後始末・取り消しの知らせ（TJ-9b）。 */
  | { kind: 'struct'; note: StructNote }
  | null

/** 知らせの文。 */
export function noticeText(n: Exclude<Notice, null>): string {
  if (n.kind === 'others') return t('slides.html.adjust.others')
  if (n.kind === 'cannot') return t('slides.html.adjust.cannot')
  if (n.kind === 'behind') return t('slides.html.adjust.orderBehind')
  if (n.kind === 'struct') return structText(n.note)
  switch (n.reason) {
    case 'unbalanced':
      return t('slides.html.adjust.unbalanced')
    case 'charts':
      return t('slides.html.adjust.tooManyCharts', { max: MAX_BP_CHARTS })
    case 'chart':
      return t('slides.html.adjust.chartBad')
    case 'too_big':
      return t('slides.html.adjust.tooBig')
    default:
      return t('slides.html.adjust.failCannot')
  }
}

/** 上の帯の「足す」が使う受け口。 */
export interface HtmlAdder {
  /** 足す（`text`・`chart` は中身の文。`image` は添付の ID）。書けなかった時は理由。 */
  add(kind: AddKind, opts?: { text?: string; chart?: string; imageId?: string }): WholeResult
  /** グラフをもう1つ足せるか（1枚に 8 個まで）。 */
  canChart(): boolean
}

const failOf = (res: WholeResult | null): Notice =>
  !res
    ? { kind: 'fail', reason: 'cannot' }
    : res.ok
      ? null
      : res.reason === 'others'
        ? { kind: 'others' }
        : { kind: 'fail', reason: res.reason }

/** 要素の名前（「見出し「売上の推移」」）。 */
export function elementName(tag: { name: string; text: string } | undefined): string {
  const kind = t(`slides.html.adjust.kind.${elementKind(tag?.name ?? '')}` as 'slides.html.adjust.kind.box')
  return tag?.text ? t('slides.html.adjust.name', { kind, text: tag.text }) : kind
}

const clampX = (x: number) => Math.min(SLIDE_WIDTH, Math.max(0, x))
const clampY = (y: number) => Math.min(SLIDE_HEIGHT, Math.max(0, y))
const round = (n: number) => Math.round(n)

export function AdjustLayer({
  items,
  seq,
  scale,
  editing,
  others,
  rejected,
  ytext,
  layerRef,
  frame,
  inplace,
  hits,
  struct,
  panelHost,
  colors = null,
  onAdder,
  onStartText,
  onEscape,
  onDismiss,
}: AdjustLayerProps) {
  const [selected, setSelected] = useState<number | null>(null)
  const [live, setLive] = useState<Rect | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [say, setSay] = useState('')
  // 構造のキーの断り（直している間も読む。同じ文を続けて読ませるため、空白を足し引きする）。
  const [keySay, setKeySay] = useState<{ text: string; n: number }>({ text: '', n: 0 })
  const [copiedText, setCopiedText] = useState<string | null>(null)
  const copied = rejected !== null && copiedText === rejected

  const byEl = useMemo(() => new Map(items.map((b) => [b.el, b])), [items])
  const selectable = useMemo(() => items.filter(isSelectable).sort((a, b) => a.el - b.el), [items])
  const box = selected === null ? undefined : byEl.get(selected)
  const tags = inplace()?.tags(seq)?.tags
  const nameOf = useCallback((el: number) => elementName(tags?.[el]), [tags])

  // 最新の値を、知らせの受け口から読む。
  const now = useRef({ items, seq, byEl, nameOf, frame, inplace })
  now.current = { items, seq, byEl, nameOf, frame, inplace }

  const sessionRef = useRef<AdjustSession | null>(null)
  if (!sessionRef.current) {
    sessionRef.current = createAdjustSession({
      preview: (el, set) => {
        now.current.frame()?.preview(el, set)
      },
      write(g, change) {
        const attrs = Object.keys(change.attrs).length > 0 ? change.attrs : undefined
        const res = now.current.inplace()?.writeTag(g.seq, g.el, { style: change.style, ...(attrs ? { attrs } : {}) })
        if (!res) return { ok: false, reason: 'cannot' }
        if (res.ok) return { ok: true }
        return { ok: false, reason: res.reason === 'anchor' || res.reason === 'seq' ? 'others' : 'cannot' }
      },
      hold: (on) => now.current.inplace()?.hold(on),
      done(g, plan, result) {
        // 書けた時は、次の描き（layout）が来るまで行き先の箱を見せる（古い箱へ戻ってから進むちらつきを避ける。枠も同じ）。
        if (!result.ok) {
          setLive(null)
          setNotice(result.reason === 'others' ? { kind: 'others' } : { kind: 'cannot', reason: 'style' })
          return
        }
        const name = now.current.nameOf(g.el)
        const r = plan.rect
        setSay(
          plan.set.width !== undefined || plan.set.height !== undefined
            ? t('slides.html.adjust.resized', { name, w: round(r.w), h: round(r.h) })
            : t('slides.html.adjust.moved', { name, x: round(r.x), y: round(r.y) }),
        )
      },
    })
  }
  const session = sessionRef.current
  useEffect(() => () => session.destroy(), [session])

  useEffect(() => {
    if (!struct) return
    struct.current = {
      note: (note) => setNotice({ kind: 'struct', note }),
      say: (key) => setKeySay((k) => ({ text: structText(key), n: k.n + 1 })),
      pick: (el) => {
        setSelected(el)
        setLive(null)
      },
    }
    return () => {
      struct.current = null
    }
  }, [struct])

  // 構造のキーで描き直した後: 新しいカーソルの要素を選び、文字を直し直す（置けなければ、選んだ状態に戻す。8.5 の 1.7）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 描き（seq・byEl）が来た時だけ見る
  useEffect(() => {
    const r = inplace()?.resume?.(seq)
    if (!r) return
    const b = byEl.get(r.el)
    if (!b || !isSelectable(b)) {
      layerRef.current?.focus({ preventScroll: true })
      return
    }
    setSelected(r.el)
    setLive(null)
    if (r.sel && b.txt) onStartText(r.el, undefined, undefined, r.sel, r.afterRule)
    else layerRef.current?.focus({ preventScroll: true })
  }, [seq, byEl])

  // 描き直しで箱が変わったら、同じ印の要素を選んだままにする（無くなれば外す）。
  useEffect(() => {
    setSelected((el) => (el !== null && byEl.has(el) && isSelectable(byEl.get(el) as ElBox) ? el : null))
    if (session.active() === null) setLive(null)
  }, [byEl, session])

  /** 元の値を写し取る（動かせなければ知らせて null）。 */
  const grab = useCallback(
    (b: ElBox): Grab | null => {
      const g = grabFor(b, now.current.seq, inplace(), ytext)
      if ('reason' in g) {
        setNotice({ kind: 'cannot', reason: g.reason })
        return null
      }
      return g
    },
    [inplace, ytext],
  )

  const select = useCallback(
    (el: number | null) => {
      if (el !== selected) {
        session.commit()
        setLive(null)
      }
      setSelected(el)
      setNotice(null)
      if (el === null) {
        setSay('')
        return
      }
      const b = now.current.byEl.get(el)
      if (b) {
        setSay(
          t('slides.html.adjust.selected', {
            name: now.current.nameOf(el),
            x: round(b.x),
            y: round(b.y),
            w: round(b.w),
            h: round(b.h),
          }),
        )
      }
    },
    [selected, session],
  )

  // ----- 押す・引く -----
  const drag = useRef<Drag | null>(null)
  const hitSeq = useRef(0)
  const pointOf = (e: { clientX: number; clientY: number }) => {
    const rect = layerRef.current?.getBoundingClientRect()
    if (!rect || scale <= 0) return { x: 0, y: 0 }
    return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale }
  }
  const far = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot((a.x - b.x) * scale, (a.y - b.y) * scale) > DRAG_START_PX

  const dragTo = (p: { x: number; y: number }, shift: boolean) => {
    const d = drag.current
    if (!d) return
    if (d.kind === 'press') {
      d.last = p
      if (!far(p, d.start)) return
      const b = now.current.byEl.get(d.el)
      const g = b ? grab(b) : null
      if (!g) {
        drag.current = null
        return
      }
      session.begin(g)
      drag.current = { kind: 'move', g, start: d.start }
      dragTo(p, shift)
      return
    }
    if (d.kind === 'hit') {
      d.last = p
      return
    }
    // 引いた量は、スライドの座標で 1px 単位（80px 引けば 80px。画面の倍率の端数を書かない）。
    const dx = Math.round(p.x - d.start.x)
    const dy = Math.round(p.y - d.start.y)
    if (d.kind === 'move') session.move({ ...d.g.box, x: d.g.box.x + dx, y: d.g.box.y + dy }, { pos: true })
    else {
      const min = { w: ADJUST_LIMITS.sizeMin * d.g.sx, h: ADJUST_LIMITS.sizeMin * d.g.sy }
      const r = resizeRect(d.g.box, d.handle, dx, dy, shift, min)
      session.move(r.rect, r.changed)
    }
    setLive(session.target())
  }

  hits.current = (id, els) => {
    const d = drag.current
    const asked = d?.kind === 'hit' && d.id === id ? d : null
    if (!asked && id !== hitSeq.current) return
    const el = els.find((n) => {
      const b = now.current.byEl.get(n)
      return b !== undefined && isSelectable(b)
    })
    select(el ?? null)
    if (asked) {
      if (el === undefined) drag.current = null
      else {
        drag.current = { kind: 'press', el, start: asked.start, last: asked.start }
        dragTo(asked.last, false)
      }
    }
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (editing || e.button !== 0 || scale <= 0) return
    const p = pointOf(e)
    e.currentTarget.setPointerCapture?.(e.pointerId)
    layerRef.current?.focus({ preventScroll: true })
    const handle = handleOf(e.target)
    if (handle && box) {
      e.preventDefault()
      const g = grab(box)
      if (!g) return
      session.begin(g)
      drag.current = { kind: 'resize', g, handle, start: p }
      return
    }
    if (box && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h) {
      drag.current = { kind: 'press', el: box.el, start: p, last: p, fresh: true }
      return
    }
    const f = frame()
    if (!f || f.disposed) return
    hitSeq.current += 1
    drag.current = { kind: 'hit', id: hitSeq.current, start: p, last: p }
    f.hit(hitSeq.current, clampX(p.x), clampY(p.y))
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) dragTo(pointOf(e), e.shiftKey)
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d?.kind === 'hit') {
      // 答えはまだ: 来たら選ぶだけ（引かない）。
      d.last = d.start
      drag.current = null
      return
    }
    drag.current = null
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    if (d?.kind === 'move' || d?.kind === 'resize') session.commit()
    if (d?.kind === 'press' && d.fresh) {
      // 引かずに離した: 中の深い要素を選べるよう、押した所を枠に聞く（答えは選ぶだけ）。
      const f = frame()
      if (!f || f.disposed) return
      hitSeq.current += 1
      f.hit(hitSeq.current, clampX(d.start.x), clampY(d.start.y))
    }
  }
  const onPointerCancel = () => {
    const d = drag.current
    drag.current = null
    if (d?.kind === 'move' || d?.kind === 'resize') {
      session.cancel()
      setLive(null)
    }
  }
  const onDoubleClick = (e: { clientX: number; clientY: number }) => {
    if (editing || !box?.txt) return
    const p = pointOf(e)
    session.commit()
    onStartText(box.el, clampX(p.x), clampY(p.y))
  }

  // ----- キー -----
  const nudge = (b: ElBox, step: (r: Rect) => { rect: Rect; changed: Partial<Changed> }) =>
    session.nudge(() => grab(b), step)

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || e.target !== e.currentTarget) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    if (mod && !e.altKey && (key === 'z' || (key === 'y' && !e.shiftKey))) {
      e.preventDefault()
      session.commit()
      if (key === 'z' && !e.shiftKey) inplace()?.undo()
      else inplace()?.redo()
      return
    }
    if (mod && !e.altKey && !e.shiftKey && (key === 'd' || e.key === ']' || e.key === '[')) {
      if (!box || !canArrange(box)) return
      e.preventDefault()
      if (key === 'd') duplicate()
      else order(e.key === ']' ? 'forward' : 'backward')
      return
    }
    if (mod) return
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey && !e.shiftKey && box && canArrange(box)) {
      e.preventDefault()
      remove()
      return
    }
    const index = box ? selectable.findIndex((b) => b.el === box.el) : -1
    switch (e.key) {
      case 'Tab': {
        if (e.altKey) return
        const next = e.shiftKey ? (box ? index - 1 : -1) : index + 1
        const to = selectable[next]
        if (!to) {
          session.commit()
          return
        }
        e.preventDefault()
        select(to.el)
        return
      }
      case 'Enter': {
        e.preventDefault()
        if (e.shiftKey) {
          const up = box?.up ?? null
          if (up !== null && byEl.has(up) && isSelectable(byEl.get(up) as ElBox)) select(up)
          return
        }
        if (!box) {
          if (selectable[0]) select(selectable[0].el)
          return
        }
        if (box.txt) {
          session.commit()
          onStartText(box.el)
          return
        }
        const child = selectable.find((b) => b.up === box.el)
        if (child) select(child.el)
        return
      }
      case 'F2':
        if (box?.txt) {
          e.preventDefault()
          session.commit()
          onStartText(box.el)
        }
        return
      case 'Escape':
        e.preventDefault()
        if (session.active() !== null) {
          drag.current = null
          session.cancel()
          setLive(null)
        } else if (selected !== null) select(null)
        else onEscape?.()
        return
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown': {
        if (!box) return
        e.preventDefault()
        const sign = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1
        const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
        const px = e.shiftKey ? 10 : 1
        const sx = box.sx > 0 ? box.sx : 1
        const sy = box.sy > 0 ? box.sy : 1
        const ok = nudge(box, (r) => {
          if (e.altKey) {
            if (horizontal)
              return {
                rect: { ...r, w: Math.max(ADJUST_LIMITS.sizeMin * sx, r.w + sign * px * sx) },
                changed: { w: true },
              }
            return {
              rect: { ...r, h: Math.max(ADJUST_LIMITS.sizeMin * sy, r.h + sign * px * sy) },
              changed: { h: true },
            }
          }
          if (horizontal) return { rect: { ...r, x: r.x + sign * px * sx }, changed: { pos: true } }
          return { rect: { ...r, y: r.y + sign * px * sy }, changed: { pos: true } }
        })
        if (ok) setLive(session.target())
        return
      }
    }
  }

  const onBlur = (e: { relatedTarget: EventTarget | null; currentTarget: HTMLElement }) => {
    const to = e.relatedTarget
    if (to instanceof Node && e.currentTarget.contains(to)) return
    session.commit()
  }

  // 文字を直し始めたら、動かしは書いて終える。
  useEffect(() => {
    if (editing) session.commit()
  }, [editing, session])

  const copy = () => {
    if (rejected === null) return
    const text = rejected
    void navigator.clipboard?.writeText(text).then(
      () => setCopiedText(text),
      () => setCopiedText(null),
    )
  }

  const shown = box ? (live ?? box) : null
  const g0 = useMemo(() => (box ? grabFor(box, seq, inplace(), ytext) : null), [box, seq, inplace, ytext])
  const cannot: CannotReason | null = g0 && 'reason' in g0 ? g0.reason : null
  const parent = box && box.up !== null ? byEl.get(box.up) : undefined
  const canParent = parent !== undefined && isSelectable(parent)
  const labelAbove = shown ? shown.y * scale >= 32 : true

  const apply = (target: (r: Rect) => Rect, changed: Partial<Changed>) => {
    if (!box) return
    const g = grab(box)
    if (!g) return
    session.run(g, target(g.box), changed)
  }

  // ----- その2（TJ-5） -----
  const tagName = box ? (tags?.[box.el]?.name ?? '') : ''
  // 今のインラインの値・グラフの文（描きごと・選びごとに読み直す。書いた後は描き直しで seq が進む）。
  const read = useMemo(() => {
    if (!box) return { state: null, chart: null }
    const at = inplace()?.tagStart(seq, box.el) ?? null
    if (at === null) return { state: null, chart: null }
    const src = ytext.toString()
    return { state: readTagState(src, at), chart: tagName === 'bp-chart' ? chartTextAt(src, at) : null }
  }, [box, seq, inplace, ytext, tagName])

  /** 開きタグへ書く（色・文字の大きさ・順・指定を消す・代わりの文字）。 */
  const writeChange = (change: TagChange | null, said: string): boolean => {
    if (!box) return false
    session.commit()
    const ip = inplace()
    if (!change || !ip) {
      setNotice({ kind: 'fail', reason: change ? 'cannot' : 'style' })
      return false
    }
    const res = ip.writeTag(seq, box.el, change)
    if (!res.ok) {
      setNotice(
        res.reason === 'anchor' || res.reason === 'seq' ? { kind: 'others' } : { kind: 'fail', reason: 'style' },
      )
      return false
    }
    ip.redraw()
    setNotice(null)
    setSay(said)
    return true
  }

  // 足した・複製した要素は、書いた後の描き（`after` より後の seq）が来たら選ぶ。
  const pending = useRef<{ el: number; after: number; text: boolean; said: string } | null>(null)
  /** 描き直しの後に `el` を選ぶ。`said`（何をしたか）は、選んだ知らせの前に付けて読ませる（選びの知らせで消さない）。 */
  const pickLater = (el: number, text: boolean, said: string) => {
    const ip = inplace()
    setSay(said)
    pending.current = { el, after: ip ? ip.lastSeq() : seq, text, said }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 描き（seq・byEl）が来た時だけ見る
  useEffect(() => {
    const p = pending.current
    if (!p || seq <= p.after) return
    pending.current = null
    const b = byEl.get(p.el)
    if (!b || !isSelectable(b)) return
    select(p.el)
    setSay((chosen) => `${p.said} ${chosen}`)
    layerRef.current?.focus({ preventScroll: true })
    if (p.text && b.txt) onStartText(p.el)
  }, [seq, byEl])

  const order = (move: OrderMove) => {
    if (!box || !canArrange(box)) return
    // 中の absolute の子の基準を変えない（子が跳ぶ）。足さずに断る。
    if (box.pos === 'static' && absInside(items, box)) {
      setNotice({ kind: 'fail', reason: 'cannot' })
      return
    }
    const z = orderZ(items, box.el, move)
    const name = nameOf(box.el)
    if (z === null) {
      setSay(t('slides.html.adjust.orderEnd', { name }))
      return
    }
    // 選びはその要素のまま（印は変わらない）。0 より下の数は、板で1行知らせる。
    if (writeChange(orderChange(box, z), t('slides.html.adjust.ordered', { name, z })) && z < 0) {
      setNotice({ kind: 'behind' })
    }
  }
  const duplicate = () => {
    if (!box || !canArrange(box)) return
    session.commit()
    const res = inplace()?.duplicateEl(seq, box.el, box.inside) ?? null
    const n = failOf(res)
    setNotice(n)
    if (n) return
    // 写しの印は、元の要素と中の印の次。
    pickLater(box.el + box.inside.length + 1, false, t('slides.html.adjust.duplicated', { name: nameOf(box.el) }))
  }
  const remove = () => {
    if (!box || !canArrange(box)) return
    session.commit()
    const name = nameOf(box.el)
    const res = inplace()?.removeEl(seq, box.el, box.inside) ?? null
    const n = failOf(res)
    if (n) {
      setNotice(n)
      return
    }
    select(null)
    setSay(t('slides.html.adjust.removed', { name }))
    layerRef.current?.focus({ preventScroll: true })
  }
  const clear = (kind: ClearKind) => {
    if (!box || !read.state) return
    const change = clearChange(kind, read.state, absInside(items, box))
    if (!change) return
    writeChange(change, t('slides.html.adjust.cleared', { name: nameOf(box.el) }))
  }
  const setColor = (prop: ColorProp, value: string) => {
    if (!box || !canColor(box, tagName)) return
    writeChange(colorChange(prop, value), t('slides.html.adjust.colored', { name: nameOf(box.el) }))
  }
  const setFontSize = (px: number) => {
    if (!box || !canFontSize(box, tagName)) return false
    const change = fontSizeChange(px)
    return writeChange(
      change,
      t('slides.html.adjust.fontSized', { name: nameOf(box.el), px: Math.round(px * 10) / 10 }),
    )
  }
  const setChart = (text: string) => {
    if (!box || tagName !== 'bp-chart') return false
    session.commit()
    const res = inplace()?.setChartText(seq, box.el, text) ?? null
    const n = failOf(res)
    // 文が読めない時は、欄の下に出す（板の知らせは出さない）。
    if (n && !(n.kind === 'fail' && n.reason === 'chart')) setNotice(n)
    if (n) return false
    setNotice(null)
    setSay(t('slides.html.adjust.chartWritten', { name: nameOf(box.el) }))
    return true
  }
  const setAlt = (text: string) => {
    if (!box || tagName !== 'img') return
    writeChange({ attrs: { alt: text } }, t('slides.html.adjust.altWritten', { name: nameOf(box.el) }))
  }

  // 上の帯の「足す」の受け口（最新の値は `now` と ref から読む）。
  const addRef = useRef<HtmlAdder['add']>(() => ({ ok: false, reason: 'cannot' }))
  addRef.current = (kind, opts = {}) => {
    const ip = inplace()
    if (!ip || editing) return { ok: false, reason: 'cannot' }
    const html = addTemplate(kind, opts)
    if (html === null) return { ok: false, reason: 'cannot' }
    session.commit()
    const res = ip.append(html)
    const n = failOf(res)
    setNotice(n)
    if (res.ok && res.el !== undefined) {
      pickLater(res.el, kind === 'text', t('slides.html.adjust.added'))
    }
    return res
  }
  useEffect(() => {
    if (!onAdder) return
    onAdder({
      add: (kind, opts) => addRef.current(kind, opts),
      canChart: () => !tooManyCharts(ytext.toString(), '<bp-chart></bp-chart>'),
    })
    return () => onAdder(null)
  }, [onAdder, ytext])

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: スライドの要素を選ぶ入り口で、入力の組ではない（fieldset にしない） */}
      <div
        ref={layerRef}
        role="group"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 要素を選ぶ、キーボードの入り口（要素は枠の中にあり、ここには置けない）
        tabIndex={0}
        aria-label={t('slides.html.adjust.label')}
        aria-roledescription={t('slides.html.adjust.role')}
        className={cn('slide-adjust absolute inset-0 touch-none', editing && 'pointer-events-none')}
        data-testid="slide-adjust"
        data-editing={editing ? 'true' : undefined}
        data-selected={selected ?? undefined}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
        onBlur={onBlur}
      >
        {shown && box && !editing ? (
          <div
            className="slide-adjust-box"
            data-testid="slide-adjust-box"
            data-el={box.el}
            style={{ left: shown.x * scale, top: shown.y * scale, width: shown.w * scale, height: shown.h * scale }}
          >
            {cannot === null ? <ResizeHandles /> : null}
            <div className={cn('slide-adjust-tag', labelAbove ? 'bottom-full mb-1' : 'top-full mt-1')}>
              <span className="truncate" data-testid="slide-adjust-name">
                {nameOf(box.el)}
              </span>
              {canParent ? (
                <button
                  type="button"
                  tabIndex={-1}
                  className="slide-adjust-parent"
                  aria-label={t('slides.html.adjust.parent')}
                  title={t('slides.html.adjust.parent')}
                  data-testid="slide-adjust-parent"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    select(parent.el)
                    layerRef.current?.focus({ preventScroll: true })
                  }}
                >
                  <CornerLeftUp aria-hidden="true" className="size-4" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      <p className="sr-only" aria-live="polite" data-testid="slide-adjust-say">
        {editing ? t('slides.html.inplaceEditing') : say}
      </p>
      <p className="sr-only" aria-live="polite" data-testid="slide-adjust-key-say">
        {keySay.text}
        {keySay.n % 2 ? '\u00a0' : ''}
      </p>
      {notice ? (
        <p
          role="status"
          className="slide-adjust-note"
          data-testid={`slide-adjust-${notice.kind}`}
          data-reason={notice.kind === 'fail' ? notice.reason : notice.kind === 'struct' ? notice.note : undefined}
        >
          {notice.kind === 'others' ? <Users aria-hidden="true" className="size-4" /> : null}
          {noticeText(notice)}
        </p>
      ) : others ? (
        <p role="status" className="slide-adjust-note" data-testid="slide-html-inplace-others">
          <Users aria-hidden="true" className="size-4" />
          {t('slides.html.inplaceOthers')}
        </p>
      ) : null}
      {rejected !== null ? (
        <div role="alert" className="slide-html-inplace-rejected" data-testid="slide-html-inplace-rejected">
          <p className="text-small font-semibold">{t('slides.html.inplaceRejected')}</p>
          <textarea
            readOnly
            value={rejected}
            aria-label={t('slides.html.inplaceRejectedText')}
            className="slide-html-inplace-typed"
            rows={2}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={copy}>
              <Copy aria-hidden="true" />
              {t(copied ? 'slides.html.inplaceCopied' : 'slides.html.inplaceCopy')}
            </Button>
            <Button size="sm" variant="outline" onClick={onDismiss} data-testid="slide-html-inplace-dismiss">
              <X aria-hidden="true" />
              {t('slides.html.inplaceDismiss')}
            </Button>
          </div>
        </div>
      ) : null}
      {panelHost
        ? createPortal(
            <AdjustPanel
              items={items}
              selectable={selectable}
              box={box ?? null}
              rect={shown}
              nameOf={nameOf}
              cannot={cannot}
              notice={notice}
              noticeSaid={notice && notice.kind !== 'cannot' ? noticeText(notice) : null}
              onSelect={(el) => select(el)}
              onField={(field, value) =>
                apply(
                  (r) => ({ ...r, [field]: value }),
                  field === 'x' || field === 'y' ? { pos: true } : { [field]: true },
                )
              }
              onAlign={(target) => apply(target, { pos: true })}
              onEditText={() => {
                if (!box) return
                session.commit()
                onStartText(box.el)
              }}
              more={
                box ? (
                  <AdjustMore
                    key={box.el}
                    box={box}
                    tagName={tagName}
                    state={read.state}
                    chartText={read.chart}
                    colors={colors}
                    onColor={setColor}
                    onFontSize={setFontSize}
                    onOrder={order}
                    onDuplicate={duplicate}
                    onRemove={remove}
                    onClear={clear}
                    onChartText={setChart}
                    onAlt={setAlt}
                  />
                ) : null
              }
            />,
            panelHost,
          )
        : null}
    </>
  )
}

/** 元の値を写し取る（その描きの覚えで、今のソースの開きタグを読む）。 */
function grabFor(b: ElBox, seq: number, inplace: Inplace | null, ytext: Y.Text): Grab | { reason: CannotReason } {
  const at = inplace?.tagStart(seq, b.el) ?? null
  const inline = at === null ? null : readInline(ytext.toString(), at)
  return grabOf(seq, b, inline, inplace?.tags(seq)?.tags[b.el]?.name === 'bp-chart')
}
