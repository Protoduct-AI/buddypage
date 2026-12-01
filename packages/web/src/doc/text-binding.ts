// 素の文字の欄（textarea）と、同時編集の文字（Y.Text）をつなぐ、React を使わない小さな計算。
// 段1の文書は「素の文字の欄1つ」（SPEC 4.1、部屋の検査は packages/api/src/room/validate.ts の stage1DocRules）。
// 段2a でエディター（Tiptap）に入れ替えるときに、このファイルごと捨てる。

/** 打つ前と後の文字の違い（1か所の置き換え）。 */
export interface TextChange {
  index: number
  remove: number
  insert: string
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff

/**
 * 前の文字 `prev` から次の文字 `next` への違いを、1か所の置き換えで表す。違いが無ければ null。
 * `cursor` は、打った後のカーソルの位置（textarea の selectionEnd）。同じ字が続く所（「ああ」に「あ」を足す）で、
 * どこに足したかを決めるのに使う（相手の同時の編集と合わさる位置が、打った人の見た位置になる）。
 * サロゲートペア（絵文字など）の途中では切らない（片割れの字を Y.Text に入れない）。
 */
export function diffText(prev: string, next: string, cursor?: number): TextChange | null {
  if (prev === next) return null
  let prefix = 0
  const max = Math.min(prev.length, next.length)
  while (prefix < max && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++
  if (cursor !== undefined) {
    const grown = Math.max(0, next.length - prev.length)
    prefix = Math.min(prefix, Math.max(0, cursor - grown))
  }
  if (prefix > 0 && isHigh(prev.charCodeAt(prefix - 1))) prefix--
  let suffix = 0
  while (
    suffix < prev.length - prefix &&
    suffix < next.length - prefix &&
    prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++
  }
  if (suffix > 0 && isLow(prev.charCodeAt(prev.length - suffix))) suffix--
  return {
    index: prefix,
    remove: prev.length - prefix - suffix,
    insert: next.slice(prefix, next.length - suffix),
  }
}

/** Yjs の変更の表し方（`YTextEvent.delta`）。 */
export type TextDelta = { retain?: number; insert?: unknown; delete?: number }[]

/**
 * 相手の変更（delta）の後で、自分のカーソルの位置がどこへ動くか。
 * 自分のカーソルのちょうどその位置に相手が足したときは、カーソルを足された字の前に置いたままにする。
 */
export function transformIndex(index: number, delta: TextDelta): number {
  let at = 0
  let result = index
  for (const op of delta) {
    if (op.retain !== undefined) {
      at += op.retain
    } else if (op.insert !== undefined) {
      const length = typeof op.insert === 'string' ? op.insert.length : 1
      if (at < result) result += length
      at += length
    } else if (op.delete !== undefined) {
      if (at < result) result -= Math.min(op.delete, result - at)
    }
    if (at > result) break
  }
  return result
}

/** UTF-8 のバイト数（部屋の上限はバイトで数える。SPEC 6.1）。 */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** 「1 MiB」「5 MiB」のような、上限の見せ方。 */
export function formatBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024)
  if (mib >= 1) return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`
  return `${Math.round(bytes / 1024)} KiB`
}
