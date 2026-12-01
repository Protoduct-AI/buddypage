// 箱に結びついた文字（付箋の中の文字など）の位置は、**保存の値を信用せず、箱から求める**（SPEC v08 T3b-7c）。
//
// 付箋は、箱と中の文字の2つの要素。同じ要素への同時の書き込みは、要素ごとに片方がまるごと勝つ（v06 2.1）ので、箱と文字の
// 勝つ値が別の書き込みになりうる。また、相手のドラッグの最中に付箋の文字が初めて届くと、その画面の Excalidraw は文字を箱と
// 一緒に動かさない（箱の結びつけがまだ無い）か、ドラッグの始めの写しに文字が無いので、動かしすぎる（T3b-7c の調べ）。
// どちらも、部屋の文字の値が箱の外に残る。だから、読む側（画面、`board_read`、配置の計算、公開の画面、書き出し）は、文字の
// 位置（と向き）を箱から求める。書き戻しはしない（読むときに求める。往復の書き込みを増やさない）。
//
// 求め方は、Excalidraw 0.18.1 の `computeBoundTextPosition` と `getContainerCoords`・`getBoundTextMaxWidth/Height`
// と同じ（MIT。packages/web の束に入っている版。余白 5、楕円と菱形は内側の四角）。矢印の上の文字（ラベル）は Excalidraw が
// 描くときに求めるので、ここでは扱わない（保存の値のまま）。向きは、Excalidraw と同じく箱の向き。
import { BOUND_TEXT_PADDING } from './elements'
import type { BoardElement } from './types'

/** 中に文字を入れられる箱の種類（矢印は除く。矢印のラベルは保存の値のまま）。 */
const CONTAINERS = new Set(['rectangle', 'ellipse', 'diamond'])

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * 箱の中の文字の、Excalidraw が置く位置（左上）。求められなければ null（箱の種類が違う、数が壊れている）。
 * 文字の幅・高さ・そろえ（textAlign・verticalAlign）は文字の値を使う。
 */
export function boundTextPosition(container: BoardElement, text: BoardElement): { x: number; y: number } | null {
  if (!CONTAINERS.has(container.type)) return null
  const bx = num(container.x)
  const by = num(container.y)
  const bw = num(container.width)
  const bh = num(container.height)
  const tw = num(text.width)
  const th = num(text.height)
  if (bx === null || by === null || bw === null || bh === null || tw === null || th === null) return null
  const pad = BOUND_TEXT_PADDING
  let ox = pad
  let oy = pad
  let maxW = bw - pad * 2
  let maxH = bh - pad * 2
  if (container.type === 'ellipse') {
    ox += (bw / 2) * (1 - Math.SQRT2 / 2)
    oy += (bh / 2) * (1 - Math.SQRT2 / 2)
    maxW = Math.round((bw / 2) * Math.SQRT2) - pad * 2
    maxH = Math.round((bh / 2) * Math.SQRT2) - pad * 2
  } else if (container.type === 'diamond') {
    ox += bw / 4
    oy += bh / 4
    maxW = Math.round(bw / 2) - pad * 2
    maxH = Math.round(bh / 2) - pad * 2
  }
  const cx = bx + ox
  const cy = by + oy
  const y =
    text.verticalAlign === 'top' ? cy : text.verticalAlign === 'bottom' ? cy + (maxH - th) : cy + (maxH / 2 - th / 2)
  const x = text.textAlign === 'left' ? cx : text.textAlign === 'right' ? cx + (maxW - tw) : cx + (maxW / 2 - tw / 2)
  return { x, y }
}

/** 箱の結びつけの一覧に入っている文字の ID（無ければ空）。 */
function boundTextIds(container: BoardElement): string[] {
  const out: string[] = []
  if (Array.isArray(container.boundElements))
    for (const b of container.boundElements) if (b && b.type === 'text' && typeof b.id === 'string') out.push(b.id)
  return out
}

export interface SettleOptions {
  /** 置き直さない要素（画面で、今まさに直している要素）。その文字も、その箱の文字も置き直さない。 */
  skip?: ReadonlySet<string>
}

/**
 * 箱に結びついた文字の位置と向きを、箱から求め直した要素の並び（同じ順）。変えた要素だけを写す（ほかは同じもの）。
 * あわせて、文字が指す箱の結びつけの一覧に、その文字が無く、ほかの文字も無ければ足す（Excalidraw が、箱と文字を一緒に
 * 動かす印。同時の書き込みで落ちることがある）。
 *
 * 対象は、消していない文字で、`containerId` が、消していない箱（四角・楕円・菱形）を指すもの。箱の結びつけの一覧が、
 * ほかの文字を指しているとき（1つの箱に文字は1つ）は、その文字は扱わない（保存の値のまま）。
 */
export function settleBoundTexts<T extends BoardElement>(elements: readonly T[], opts: SettleOptions = {}): T[] {
  const skip = opts.skip
  const byId = new Map<string, T>()
  for (const e of elements) if (e && typeof e.id === 'string') byId.set(e.id, e)
  const changed = new Map<string, T>()
  for (const text of elements) {
    if (text?.type !== 'text' || text.isDeleted === true || typeof text.containerId !== 'string') continue
    const box = changed.get(text.containerId) ?? byId.get(text.containerId)
    if (!box || box.isDeleted === true || box.id === text.id || !CONTAINERS.has(box.type)) continue
    if (skip && (skip.has(text.id) || skip.has(box.id))) continue
    const listed = boundTextIds(box)
    if (listed.length > 0 && !listed.includes(text.id)) continue
    const at = boundTextPosition(box, text)
    if (!at) continue
    const angle = num(box.angle) ?? 0
    if (text.x !== at.x || text.y !== at.y || (num(text.angle) ?? 0) !== angle)
      changed.set(text.id, { ...text, x: at.x, y: at.y, angle })
    if (listed.length === 0) {
      const refs = Array.isArray(box.boundElements) ? box.boundElements : []
      changed.set(box.id, { ...box, boundElements: [...refs, { type: 'text', id: text.id }] })
    }
  }
  if (changed.size === 0) return [...elements]
  return elements.map((e) => (e && typeof e.id === 'string' ? (changed.get(e.id) ?? e) : e))
}
