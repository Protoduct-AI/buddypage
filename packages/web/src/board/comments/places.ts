// ボードのコメントの位置の計算（T3b-1）。Excalidraw を読み込まない（素の要素の形だけを見る。試験しやすいように）。
// - ピンの場所: 要素なら右上の角、点ならその点（場面の座標）。画面の座標へは `sceneToView`。
// - 押した所の要素: いちばん手前の要素（並びの後ろほど手前）。箱の中の文字は、その箱にする。
// - 写し: 要素の文字（箱なら中の文字、枠なら名前）。200 字まで。
import { type BoardCommentAnchor, parseBoardAnchor } from '@app/board'

export interface SceneElementLike {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  isDeleted?: boolean
  text?: string
  name?: string | null
  containerId?: string | null
  boundElements?: readonly { id: string; type: string }[] | null
}

export interface ViewLike {
  scrollX: number
  scrollY: number
  zoom: { value: number }
}

export interface ThreadLike {
  id: string
  anchor: unknown
  status: 'open' | 'resolved'
}

export interface PinPlace {
  id: string
  /** 場面の座標。 */
  x: number
  y: number
  element: string | null
}

export const QUOTE_MAX = 200

const zoomOf = (view: ViewLike) => (view.zoom.value > 0 ? view.zoom.value : 1)

export function sceneToView(p: { x: number; y: number }, view: ViewLike): { x: number; y: number } {
  const z = zoomOf(view)
  return { x: (p.x + view.scrollX) * z, y: (p.y + view.scrollY) * z }
}

export function viewToScene(p: { x: number; y: number }, view: ViewLike): { x: number; y: number } {
  const z = zoomOf(view)
  return { x: p.x / z - view.scrollX, y: p.y / z - view.scrollY }
}

/** 生きた要素を、ID で引ける形に。 */
export function liveElements(elements: readonly SceneElementLike[]): Map<string, SceneElementLike> {
  const map = new Map<string, SceneElementLike>()
  for (const e of elements) if (!e.isDeleted) map.set(e.id, e)
  return map
}

/** 要素の右上の角（傾きは見ない。幅・高さが負の線も、外の箱で）。 */
function cornerOf(e: SceneElementLike): { x: number; y: number } {
  const left = Math.min(e.x, e.x + e.width)
  const right = Math.max(e.x, e.x + e.width)
  const top = Math.min(e.y, e.y + e.height)
  return { x: Math.max(left, right), y: top }
}

/**
 * 一覧のスレッドの、ピンを出せる場所。`live` は、ピンを出せるスレッドの ID（解決済みも含む。右の欄の「ボードで見る」と、
 * 「位置の無いコメント」の分け目）。`pins` は、開いているものだけ。
 */
export function placesOf(
  threads: readonly ThreadLike[],
  elements: ReadonlyMap<string, SceneElementLike>,
): { live: Set<string>; pins: PinPlace[]; all: Map<string, PinPlace> } {
  const live = new Set<string>()
  const pins: PinPlace[] = []
  const all = new Map<string, PinPlace>()
  for (const t of threads) {
    const a = parseBoardAnchor(t.anchor)
    if (!a) continue
    let place: PinPlace | null = null
    if ('point' in a) place = { id: t.id, x: a.point.x, y: a.point.y, element: null }
    else {
      const e = elements.get(a.element)
      if (e) place = { id: t.id, ...cornerOf(e), element: e.id }
    }
    if (!place) continue
    live.add(t.id)
    all.set(t.id, place)
    if (t.status === 'open') pins.push(place)
  }
  return { live, pins, all }
}

const contains = (e: SceneElementLike, p: { x: number; y: number }, pad: number) => {
  const left = Math.min(e.x, e.x + e.width) - pad
  const right = Math.max(e.x, e.x + e.width) + pad
  const top = Math.min(e.y, e.y + e.height) - pad
  const bottom = Math.max(e.y, e.y + e.height) + pad
  return p.x >= left && p.x <= right && p.y >= top && p.y <= bottom
}

/**
 * 押した所の要素（いちばん手前）。箱の中の文字なら、その箱。枠（セクション）は、中のどの要素にも当たらないときだけ。
 * `pad` は、細い線を押しやすくする余り（場面の座標）。
 */
export function hitElement(
  elements: readonly SceneElementLike[],
  p: { x: number; y: number },
  pad = 4,
): SceneElementLike | null {
  const byId = liveElements(elements)
  let frame: SceneElementLike | null = null
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i] as SceneElementLike
    if (e.isDeleted || !contains(e, p, pad)) continue
    if (e.type === 'frame' || e.type === 'magicframe') {
      frame ??= e
      continue
    }
    if (e.type === 'text' && e.containerId) return byId.get(e.containerId) ?? e
    return e
  }
  return frame
}

/** 要素の写し（コメントの欄に出す。人が書いた文字なので、文字として出す）。 */
export function elementQuote(e: SceneElementLike, elements: ReadonlyMap<string, SceneElementLike>): string {
  let text = ''
  if (typeof e.text === 'string') text = e.text
  else if ((e.type === 'frame' || e.type === 'magicframe') && typeof e.name === 'string') text = e.name
  else {
    const bound = e.boundElements?.find((b) => b.type === 'text')
    const t = bound ? elements.get(bound.id) : undefined
    if (t && typeof t.text === 'string') text = t.text
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text
}

/** 要素か点への位置（下書きに渡す形）。 */
export function anchorFor(target: SceneElementLike | null, p: { x: number; y: number }): BoardCommentAnchor {
  if (target) return { board: 1, element: target.id }
  return { board: 1, point: { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 } }
}
