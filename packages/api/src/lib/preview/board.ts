// ボードの下見（SPEC_thumbs_v01 4.2・5.3）: 全部の要素を囲む四角を、0〜1000 に縮めて描く形。60 個まで（大きい順に選び、重なりの順は保つ）。
//
// 読み方: 要素の生の値（`existingBoardKv`。根を作らない）から、下見に要る項目（種類・位置・大きさ・点・線と塗りの色・文字・
// フレームの名前・結びついた箱）だけを、ここで型を確かめて読む。`readBoardState`（全部の項目を `checkElement` で確かめる）は使わない:
// 5,000 要素で 7 ms あまりかかり（`scripts/bench-preview.ts`）、目安の 2 ms を超えるため。読んだ値は、どれも `checkPreview`
// （数は 0〜1000 の整数、色は `#rrggbb`、文字は洗って 24 字）を通ってから書くので、決まりに合わない値が下見に出ることはない。
// 消した要素（`isDeleted`）は入れない。箱に結びついた文字（`containerId`）は、別の要素にせず、箱の文字にする。

import {
  PREVIEW_LIMITS,
  type BoardItem,
  type Preview,
  previewColor,
  previewText,
  PREVIEW_VERSION,
} from '@app/shared/preview'
import type * as Y from 'yjs'
import { existingBoardKv } from '../../board/check'

const TYPE: Record<string, BoardItem['t']> = {
  rectangle: 'rect',
  ellipse: 'ellipse',
  diamond: 'diamond',
  line: 'line',
  arrow: 'arrow',
  freedraw: 'draw',
  text: 'text',
  image: 'image',
  frame: 'frame',
  magicframe: 'frame',
}

interface Box {
  id: string
  index: string
  t: BoardItem['t']
  x0: number
  y0: number
  x1: number
  y1: number
  c?: string
  f?: string
  /** 洗う前の文字（フレームの名前・文字の要素の文字）。 */
  raw?: string
}

type Raw = Record<string, unknown>

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const LIMIT = 1e7

/** 要素の囲む四角（線・矢印・手書きは点から。回転は見ない）。読めなければ null。 */
function boxOf(el: Raw): { x0: number; y0: number; x1: number; y1: number } | null {
  const { x, y } = el
  if (!finite(x) || !finite(y) || Math.abs(x) > LIMIT || Math.abs(y) > LIMIT) return null
  const pts = el.points
  if (Array.isArray(pts) && pts.length > 0) {
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const p of pts) {
      if (!Array.isArray(p) || !finite(p[0]) || !finite(p[1])) continue
      minX = Math.min(minX, p[0])
      minY = Math.min(minY, p[1])
      maxX = Math.max(maxX, p[0])
      maxY = Math.max(maxY, p[1])
    }
    if (minX !== Number.POSITIVE_INFINITY && Math.max(-minX, -minY, maxX, maxY) <= LIMIT)
      return { x0: x + minX, y0: y + minY, x1: x + maxX, y1: y + maxY }
  }
  const { width, height } = el
  if (!finite(width) || !finite(height) || Math.abs(width) > LIMIT || Math.abs(height) > LIMIT) return null
  return { x0: x, y0: y, x1: x + Math.abs(width), y1: y + Math.abs(height) }
}

const area = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0)
const byOrder = (a: Box, b: Box) => (a.index !== b.index ? (a.index < b.index ? -1 : 1) : a.id < b.id ? -1 : 1)

/** `clean` は文字を洗う関数（テストが、呼んだ回数を数えるために差し替える）。 */
export function boardPreview(doc: Y.Doc, clean: typeof previewText = previewText): Preview | null {
  const kv = existingBoardKv(doc)
  if (!kv) return null
  const boxes: Box[] = []
  /** 箱の ID → 結びついた文字。 */
  const bound = new Map<string, string>()
  for (const [key, value] of kv.entries()) {
    if (typeof value !== 'object' || value === null) continue
    const el = value as Raw
    if (el.isDeleted === true || el.id !== key || typeof el.type !== 'string') continue
    // 自分の項目だけを見る（`constructor`・`toString` などの名前で、Object の持ち物を拾わない）。
    const t = Object.hasOwn(TYPE, el.type) ? TYPE[el.type] : undefined
    if (!t) continue
    if (t === 'text' && typeof el.containerId === 'string') {
      // 文字を洗うのは、選んだ 60 個の分だけ（ここでは元の値を覚えるだけ）。
      if (typeof el.text === 'string' && el.text !== '') bound.set(el.containerId, el.text)
      continue
    }
    const b = boxOf(el)
    if (!b) continue
    const box: Box = { id: key, index: typeof el.index === 'string' ? el.index : '', t, ...b }
    const c = previewColor(el.strokeColor)
    if (c) box.c = c
    const f = previewColor(el.backgroundColor)
    if (f) box.f = f
    const label = t === 'frame' ? el.name : t === 'text' ? el.text : undefined
    if (typeof label === 'string' && label !== '') box.raw = label
    boxes.push(box)
  }
  if (boxes.length === 0) return null
  // 大きい順に 60 個を選び、重なりの順に戻す。
  const more = boxes.length > PREVIEW_LIMITS.boardItems
  const chosen = (
    more ? [...boxes].sort((a, b) => area(b) - area(a) || byOrder(a, b)).slice(0, PREVIEW_LIMITS.boardItems) : boxes
  ).sort(byOrder)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const b of chosen) {
    minX = Math.min(minX, b.x0)
    minY = Math.min(minY, b.y0)
    maxX = Math.max(maxX, b.x1)
    maxY = Math.max(maxY, b.y1)
  }
  // 縦横の比を保って、長い辺を 1000 にする。
  const scale = PREVIEW_LIMITS.boardSpan / Math.max(maxX - minX, maxY - minY, 1)
  const fit = (n: number) => Math.min(PREVIEW_LIMITS.boardSpan, Math.max(0, Math.round(n * scale)))
  const items: BoardItem[] = chosen.map((b) => {
    const item: BoardItem = {
      t: b.t,
      x: fit(b.x0 - minX),
      y: fit(b.y0 - minY),
      w: fit(b.x1 - b.x0),
      h: fit(b.y1 - b.y0),
    }
    if (b.c) item.c = b.c
    if (b.f) item.f = b.f
    const s = clean(b.raw ?? bound.get(b.id), PREVIEW_LIMITS.boardChars)
    if (s) item.s = s
    return item
  })
  return { v: PREVIEW_VERSION, kind: 'board', items, more }
}
