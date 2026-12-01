// ボードのコメントの位置（T3b-1。SPEC v08 4章 T3b-1、X17）。サーバー（routes/comments.ts、MCP の道具）と画面（ピン）が、
// 同じこの形を使う。D1 のスレッドの位置の列（`comment_threads.anchor`。JSON）に、そのまま入る（列は足さない）。
//
// 形は2つだけ:
//   - 要素:   `{ "board": 1, "element": "<要素の ID>" }`         その要素に付く（要素が動けば、ピンもついてくる）
//   - 点:     `{ "board": 1, "point": { "x": 12.5, "y": -40 } }`  キャンバスの点（場面の座標）
// 位置の無いボードのコメント（全体へのコメント）は、文書と同じく `null`。
//
// 決まり:
// - 要素の ID は `isElementId` の形だけ（読む文章に、他人の指示を紛れ込ませない）。
// - 点は有限の数で、±10,000,000 の内（Excalidraw の場面の座標）。小数は 2 桁に丸める。
// - 知らない項目があれば、形が違う（`null` を返す）。書くときは断り、読むときは「位置の無いコメント」として出す
//   （v06 R9 の前に作られた、位置の形を見ていないスレッドも、ここで「位置の無い」になる。X17 の (d)）。
import { isElementId } from './rules'

export const BOARD_ANCHOR_VERSION = 1
/** 点の座標の上限（絶対値）。 */
export const BOARD_POINT_LIMIT = 10_000_000

export type BoardCommentAnchor =
  | { board: typeof BOARD_ANCHOR_VERSION; element: string }
  | { board: typeof BOARD_ANCHOR_VERSION; point: { x: number; y: number } }

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

const coord = (v: unknown): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > BOARD_POINT_LIMIT) return null
  return Math.round(v * 100) / 100
}

/** ボードの位置の形なら、整えた写し（知らない項目を持たない）。形が違えば null。 */
export function parseBoardAnchor(value: unknown): BoardCommentAnchor | null {
  if (!isPlain(value) || value.board !== BOARD_ANCHOR_VERSION) return null
  const keys = Object.keys(value)
  if (keys.length !== 2) return null
  if (keys.includes('element')) {
    return isElementId(value.element) ? { board: BOARD_ANCHOR_VERSION, element: value.element } : null
  }
  if (keys.includes('point')) {
    const p = value.point
    if (!isPlain(p) || Object.keys(p).length !== 2) return null
    const x = coord(p.x)
    const y = coord(p.y)
    return x === null || y === null ? null : { board: BOARD_ANCHOR_VERSION, point: { x, y } }
  }
  return null
}

export function isBoardAnchor(value: unknown): value is BoardCommentAnchor {
  return parseBoardAnchor(value) !== null
}

/** 要素の位置なら、その要素の ID。 */
export function anchorElementId(value: unknown): string | null {
  const a = parseBoardAnchor(value)
  return a && 'element' in a ? a.element : null
}

/**
 * 読む側の、スレッドの今の位置（MCP の答え・画面）。`live` は今ボードにある要素の ID（分からなければ null）。
 * - `element`: 要素に付いていて、その要素が今ある（`live` が null なら、あるかどうかは分からないまま、ID だけ）。
 * - `point`: キャンバスの点。
 * - `detached`: 位置があったが、要素が消えた・位置の形が違う（位置の無いコメントとして出す）。
 * - `board`: 初めから位置の無い（全体への）コメント。
 */
export type BoardThreadPlace =
  | { at: 'element'; element: string }
  | { at: 'point'; point: { x: number; y: number } }
  | { at: 'detached'; element?: string }
  | { at: 'board' }

export function boardThreadPlace(anchor: unknown, live: ReadonlySet<string> | null): BoardThreadPlace {
  if (anchor === null || anchor === undefined) return { at: 'board' }
  const a = parseBoardAnchor(anchor)
  if (!a) return { at: 'detached' }
  if ('point' in a) return { at: 'point', point: a.point }
  if (live !== null && !live.has(a.element)) return { at: 'detached', element: a.element }
  return { at: 'element', element: a.element }
}
