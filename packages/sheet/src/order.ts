// 行・列・シートの順の印（SPEC v07 S1）。並びは (印, ID) で決める。
//
// 印は `fractional-indexing`（CC0-1.0、npm 3.2.0。ボードと同じ）の印に、**乱数の尾（3字）**を付けたもの。2人が同じ所へ同時に
// 入れても印が重ならない（重なると、その間に次の行を入れられなくなる。試作の乱数の場面で見つかった。試作の 2章）。
// 尾は、末尾が '0' にならない字（`fractional-indexing` の決まり: 小数の部分は 0 で終わらない）。

import { BASE_62_DIGITS, generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'
import { cryptoRandom, type Random } from './ids'

/** 印の長さの上限（部屋の検査）。何度も同じ所へ入れると印は伸びる。越えたら画面は並びを詰め直す（後の作業）。 */
export const MAX_ORDER_KEY_CHARS = 64

function tail(random: Random): string {
  let s = ''
  for (let i = 0; i < 3; i++) s += BASE_62_DIGITS[1 + Math.floor(random() * 61)]
  return s
}

/** a と b の間の印（a < b。null は端）。乱数の尾つき。 */
export function keyBetween(a: string | null, b: string | null, random: Random = cryptoRandom): string {
  let k = generateKeyBetween(a, b)
  for (let tries = 0; tries < 8; tries++) {
    const cand = k + tail(random)
    if (b === null || cand < b) return cand
    k = generateKeyBetween(k, b) // k が b の頭と同じ形のとき。少し b へ寄せて試し直す
  }
  return k
}

/** a と b の間に、並んだ n 個の印。 */
export function keysBetween(a: string | null, b: string | null, n: number, random: Random = cryptoRandom): string[] {
  const out: string[] = []
  let lo = a
  for (let i = 0; i < n; i++) {
    const k = keyBetween(lo, b, random)
    out.push(k)
    lo = k
  }
  return out
}

/** 新しいシートの最初の n 個の印（尾なし。1人が作るので重ならない）。 */
export function initialKeys(n: number): string[] {
  return generateNKeysBetween(null, null, n)
}

/** 印の形か（部屋の検査）。`fractional-indexing` が読める形で、長さの上限の内。 */
export function isOrderKey(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_ORDER_KEY_CHARS) return false
  if (!/^[0-9A-Za-z]+$/.test(v)) return false
  try {
    generateKeyBetween(v, null)
    return true
  } catch {
    return false
  }
}

/** 並びの比べ（印、同じなら ID）。 */
export function compareOrder(ka: string, ida: string, kb: string, idb: string): number {
  if (ka !== kb) return ka < kb ? -1 : 1
  return ida < idb ? -1 : ida > idb ? 1 : 0
}
