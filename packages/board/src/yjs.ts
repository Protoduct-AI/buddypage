// ボードの中身の持ち方（Yjs）。SPEC v06 2.1・3a 章 R15（T3a-2b で、マップから配列の形に替えた。決まりの版 3）。
//
//   doc.getArray('elements') : 項目 `{ key: 要素の ID, val: 要素の JSON まるごと }`（Yjs の ContentAny）。`@app/ykv` の形。
//
//   - 書くときは、その要素の、知っている生きた項目を全部消し、配列の終わりに1つ足す（`@app/ykv` の `setMany`。1つの取引）。
//     マップの形は、要素を動かすたびに構造が1つ残り、付箋のドラッグ約1,250回で部屋の構造の上限に届いた（T3a-2 の 5a）。
//     この形では、1人が続けて書くと、消えた項目がまとまって残らない（R15 の計測: ドラッグ 1.7〜2.4%、全書き直し 0%）。
//   - 同じ要素の生きた項目が2つあれば（同時の書き込み）、**並びで後ろの方が勝つ**。全員と部屋で同じ。読む側は片づけない。
//     重なりの古い方を消すのは、次にその要素を書く人と、部屋だけ。
//   - 要素1つを「まるごと1つの値」で持つ。項目ごとには分けない（文と幅と高さ、矢印の点と外枠など、項目どうしの
//     決まりが壊れないように）。同じ要素への同時の書き込みは、片方がまるごと勝つ（全員が同じ結果になる）。
//     「動かす」と「消す」が同時のときも、どちらもありうる（消すほうを必ず勝たせる作りは入れない。v06 2.1）。
//   - 消すときは、キーを消さずに、isDeleted: true の要素を書く（墓石）。
//   - 重なりの順は、要素の index。並べるときは index、同じなら ID の順。配列の並びは重なりの順ではない。
//   - 改訂番号（部屋が数える通し番号と、要素ごとの最後の番号）は部屋の持ち物（T3a-2）。ここには無い。
// 部屋は、配列に書けるのが `{ key, val }` の ContentAny の項目だけであること、キーと値の ID が同じこと、`checkElement`、
// 1つの更新が同じキーを2つ足さないことを確かめる（T3a-2・T3a-2b）。ここの読み書きは、決まりに合わない値を読み飛ばす。
import { YKV } from '@app/ykv'
import type * as Y from 'yjs'
import { settleBoundTexts } from './bound'
import { byIndex } from './elements'
import { isElementId } from './rules'
import type { BoardElement } from './types'

/** 要素の配列の名前（根）。 */
export const ELEMENTS_KEY = 'elements'

/** 文書の要素の `YKV`（同じ文書には同じもの。索引を持ち、取引ごとに直す）。 */
export function boardKv(doc: Y.Doc): YKV<unknown> {
  return YKV.root<unknown>(doc, ELEMENTS_KEY)
}

/** 読むときに最低限要る形か（壊れた値で、読む側を落とさない）。決まりの全部は `checkElement`。 */
export function isElementLike(v: unknown): v is BoardElement {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return isElementId(o.id) && typeof o.type === 'string' && Number.isFinite(o.x) && Number.isFinite(o.y)
}

/**
 * 今の要素を、重なりの順に並べて返す。キーと ID が違うもの、壊れた値は飛ばす。箱に結びついた文字の位置は、保存の値ではなく
 * 箱から求める（`settleBoundTexts`。T3b-7c）。保存の値そのものが要るときは `boardKv(doc).entries()` を読む。
 */
export function readElements(doc: Y.Doc, opts: { includeDeleted?: boolean } = {}): BoardElement[] {
  const out: BoardElement[] = []
  for (const [key, value] of boardKv(doc).entries()) {
    if (!isElementLike(value) || value.id !== key) continue
    if (value.isDeleted === true && !opts.includeDeleted) continue
    out.push(value)
  }
  return settleBoundTexts(out).sort(byIndex)
}

/** 要素を書く（新しい要素も、直した要素も、消した印も、同じ）。1つの transaction で。値は写して入れる。 */
export function putElements(doc: Y.Doc, elements: readonly BoardElement[], origin?: unknown): void {
  if (elements.length === 0) return
  boardKv(doc).setMany(
    elements.map((el) => [el.id, JSON.parse(JSON.stringify(el)) as unknown] as const),
    origin,
  )
}

/**
 * 消した印（墓石）を作る。キーは消さず、isDeleted: true にして、version を上げる。
 * versionNonce は呼ぶ側の乱数（Excalidraw が「同期済みか」を見分ける印）。
 */
export function tombstone(el: BoardElement, versionNonce: number, now: number): BoardElement {
  return { ...el, isDeleted: true, version: (Number(el.version) || 0) + 1, versionNonce, updated: now }
}
