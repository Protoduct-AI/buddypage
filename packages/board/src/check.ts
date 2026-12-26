// ボードの検査: 要素の外枠が重なっていないか、文字が入れ物からはみ出していないか。
// 測る関数を差し替えられる。テストでは見積もりと書体のファイルの実測、ブラウザー（T3a-7）では canvas の実測で、
// 同じ検査を回す。試作C（board-sync/src/board/check.ts）から移した。
import { BOUND_TEXT_PADDING, type Box, bbox, outerBox } from './elements'
import { estimateLine, type MeasureLine } from './measure'
import { semOf } from './rules'
import type { BoardElement, Sem } from './types'

export interface LayoutProblem {
  kind: 'overlap' | 'text-wider-than-box' | 'text-taller-than-box' | 'text-outside-container' | 'outside-frame'
  ids: string[]
  detail: string
}

/** 許す誤差（px）。小数の計算のずれ */
const EPS = 0.01

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS
}

function inside(inner: Box, outer: Box, inset = 0): boolean {
  return (
    inner.x >= outer.x + inset - EPS &&
    inner.y >= outer.y + inset - EPS &&
    inner.x + inner.w <= outer.x + outer.w - inset + EPS &&
    inner.y + inner.h <= outer.y + outer.h - inset + EPS
  )
}

/** 文字の要素が、画面で実際に占める箱（行の幅を測って、そろえ方に合わせて置く）。 */
export function renderedTextBox(el: BoardElement, measure: MeasureLine): Box & { lineWidths: number[] } {
  const lines = String(el.text ?? '').split('\n')
  const fontSize = Number(el.fontSize) || 16
  const lineHeight = Number(el.lineHeight) || 1.25
  const widths = lines.map((l) => measure(l, fontSize, Number(el.fontFamily) || 0))
  const w = Math.max(0, ...widths)
  const h = lines.length * fontSize * lineHeight
  const b = bbox(el)
  const x = el.textAlign === 'center' ? b.x + (b.w - w) / 2 : el.textAlign === 'right' ? b.x + b.w - w : b.x
  return { x, y: b.y, w, h, lineWidths: widths }
}

/**
 * 重なりの検査から外す組:
 *   - 箱と、その中に結びつけた文字（containerId）
 *   - フレーム（セクション）と、その中身（frameId）
 *   - カードと、その上に重ねて置いた文字（sem.box）
 *   - 矢印と、その言葉
 *   - アイコンの線どうし（同じ相手のもの）と、アイコンと、付けた相手（sem.box。付箋・箱・カード）
 * アイコンと文字は、どれとも「仲間」にしない（アイコンが文字に重なったら、重なりとして出す）。
 */
function related(a: BoardElement, b: BoardElement): boolean {
  if (a.containerId === b.id || b.containerId === a.id) return true
  if (a.type === 'frame' && b.frameId === a.id) return true
  if (b.type === 'frame' && a.frameId === b.id) return true
  const sa = semOf(a)
  const sb = semOf(b)
  if (sa?.kind === 'icon') return iconRelated(sa, b, sb)
  if (sb?.kind === 'icon') return iconRelated(sb, a, sa)
  return sa?.box === b.id || sb?.box === a.id
}

/** アイコンの線（印 icon）と other が仲間か: 同じ相手のアイコンの線か、相手そのもの（文字でないもの）。 */
function iconRelated(icon: Sem, other: BoardElement, otherSem: Sem | null): boolean {
  if (other.type === 'text' || icon.box === undefined) return false
  return other.id === icon.box || (otherSem?.kind === 'icon' && otherSem.box === icon.box)
}

/** 重なり0・はみ出し0 かを調べる。消した要素は見ない。 */
export function checkLayout(elements: readonly BoardElement[], measure: MeasureLine = estimateLine): LayoutProblem[] {
  const live = elements.filter((e) => e && !e.isDeleted)
  const byId = new Map(live.map((e) => [e.id, e]))
  const problems: LayoutProblem[] = []

  // 1. 外枠の重なり（x の順に並べて、届く範囲だけを比べる）
  const boxes = live.map((e) => ({ el: e, box: outerBox(e) }))
  boxes.sort((a, b) => a.box.x - b.box.x)
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]!
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!
      if (b.box.x >= a.box.x + a.box.w - EPS) break
      if (!intersects(a.box, b.box) || related(a.el, b.el)) continue
      problems.push({
        kind: 'overlap',
        ids: [a.el.id, b.el.id],
        detail: `the outer boxes of ${a.el.type}(${a.el.id}) and ${b.el.type}(${b.el.id}) overlap`,
      })
    }
  }

  // 2. 文字のはみ出し
  for (const el of live) {
    if (el.type !== 'text') continue
    const own = bbox(el)
    const r = renderedTextBox(el, measure)
    if (r.w > own.w + EPS) {
      const worst = r.lineWidths.indexOf(r.w)
      problems.push({
        kind: 'text-wider-than-box',
        ids: [el.id],
        detail: `line ${worst + 1} is ${r.w.toFixed(1)} wide, wider than the text width ${own.w.toFixed(1)}: ${String(el.text).split('\n')[worst]}`,
      })
    }
    if (r.h > own.h + EPS)
      problems.push({
        kind: 'text-taller-than-box',
        ids: [el.id],
        detail: `height ${r.h.toFixed(1)} is more than ${own.h.toFixed(1)}`,
      })
    // 入れ物（結びつけた箱、重ねて置いたカード）の内側にあるか
    const containerId = el.containerId ?? semOf(el)?.box
    const container = containerId ? byId.get(containerId) : undefined
    if (container && container.type !== 'arrow' && container.type !== 'line') {
      const cb = bbox(container)
      const shown: Box = { x: Math.min(r.x, own.x), y: own.y, w: Math.max(r.w, own.w), h: Math.max(r.h, own.h) }
      if (!inside(shown, cb, BOUND_TEXT_PADDING))
        problems.push({
          kind: 'text-outside-container',
          ids: [el.id, container.id],
          detail: `text (${shown.x.toFixed(1)},${shown.y.toFixed(1)},${shown.w.toFixed(1)}x${shown.h.toFixed(1)}) does not fit inside box (${cb.x},${cb.y},${cb.w}x${cb.h}) with padding ${BOUND_TEXT_PADDING}`,
        })
    }
  }

  // 3. セクション（フレーム）の中身が、枠の内側にあるか
  for (const el of live) {
    if (!el.frameId) continue
    const frame = byId.get(el.frameId)
    if (frame?.type !== 'frame') continue
    if (!inside(bbox(el), bbox(frame)))
      problems.push({
        kind: 'outside-frame',
        ids: [el.id, frame.id],
        detail: `${el.type}(${el.id}) is outside frame ${frame.id}`,
      })
  }
  return problems
}

/**
 * `ids` の要素と、それ以外の要素の、外枠の重なり（`checkLayout` の 1 と同じ決まり。`ids` どうしの重なりは見ない）。
 * 1つの要素を動かした後の確かめに使う（T3a-3: `checkLayout` を全部に回すと、要素 4,000 のボードで1回 0.2 秒かかり、
 * 100 個の move で部屋が 20 秒止まった）。手間は（ids の数）×（要素の数）。答えの組の並びは `checkLayout` と違ってよい。
 */
export function overlapsWith(elements: readonly BoardElement[], ids: ReadonlySet<string>): LayoutProblem[] {
  const live = elements.filter((e) => e && !e.isDeleted)
  const mine = live.filter((e) => ids.has(e.id)).map((e) => ({ el: e, box: outerBox(e) }))
  const problems: LayoutProblem[] = []
  if (mine.length === 0) return problems
  for (const other of live) {
    if (ids.has(other.id)) continue
    const ob = outerBox(other)
    for (const a of mine) {
      if (!intersects(a.box, ob) || related(a.el, other)) continue
      problems.push({
        kind: 'overlap',
        ids: [a.el.id, other.id],
        detail: `the outer boxes of ${a.el.type}(${a.el.id}) and ${other.type}(${other.id}) overlap`,
      })
    }
  }
  return problems
}

/** 全体の外枠（消した要素は除く）。 */
export function boundsOf(elements: readonly BoardElement[]): Box | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const e of elements) {
    if (!e || e.isDeleted) continue
    const b = outerBox(e)
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w)
    maxY = Math.max(maxY, b.y + b.h)
  }
  return minX === Number.POSITIVE_INFINITY ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}
