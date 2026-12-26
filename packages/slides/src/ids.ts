// スライドの ID と、欄のタブの ID（SPEC v07 5.2・3b 章 V6）。
//
// 欄のタブの ID は、スライドの ID と欄の名前で決まる: `<スライドの ID>-<欄の名前>`（例 `lAb3dE9xQ2-body2`）。
// だから、欄の中身の根は `body:<スライドの ID>-<欄の名前>`（文書のタブと同じ形の根の断片）。
// 決まった名前にする理由: 2人が同時に型を替えて同じ欄を作っても、同じ根に書くので、片方の文が別のタブに残って見えなく
// なることが無い（タブの ID を乱数で作ってマップに書く形だと、マップの勝ち負けで片方のタブが宙に浮く）。

import { isTabId } from '@app/editor'
import { isTabSlot, type TabSlot } from './layouts'

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
/** 頭の `l` の後ろの乱数の字数。62^10 ≒ 8.4×10^17。 */
export const SLIDE_ID_RANDOM_CHARS = 10

/** 乱数（0 以上 1 未満）を返す関数。テストで差し替える。既定は暗号の乱数。 */
export type Random = () => number

export const cryptoRandom: Random = () => {
  const a = new Uint32Array(1)
  crypto.getRandomValues(a)
  return a[0]! / 2 ** 32
}

export function newSlideId(random: Random = cryptoRandom): string {
  let s = 'l'
  for (let i = 0; i < SLIDE_ID_RANDOM_CHARS; i++) s += ALPHABET[Math.floor(random() * 62)]
  return s
}

const SLIDE_ID_RE = /^l[0-9A-Za-z]{10}$/

export function isSlideId(v: unknown): v is string {
  return typeof v === 'string' && SLIDE_ID_RE.test(v)
}

/** 欄のタブの ID（型の欄とノート。ノートは `<スライドの ID>-notes`。TQ-10）。 */
export function slotTabId(slideId: string, slot: TabSlot): string {
  return `${slideId}-${slot}`
}

/** 欄のタブの ID を分ける。形が違えば null（部屋が「マップが指していないタブ」を断るときに使う）。 */
export function parseSlotTabId(tabId: unknown): { slideId: string; slot: TabSlot } | null {
  if (!isTabId(tabId)) return null
  const i = tabId.indexOf('-')
  if (i < 0) return null
  const slideId = tabId.slice(0, i)
  const slot = tabId.slice(i + 1)
  return isSlideId(slideId) && isTabSlot(slot) ? { slideId, slot } : null
}
