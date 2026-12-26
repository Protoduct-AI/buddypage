// 型のスライドを HTML のスライドへ移し替える（TJ-10。SPEC_slides_ext_v03 5.5）。待ちの無い関数だけ（部屋・本体の読む口・
// 復元が、同じ関数を使う）。どこで動かすかは呼ぶ側（部屋は版 5（`slidesHtmlOnly`）の時に、開いた時と復元の時。本体の読む口は
// `workerHtmlOnly()` の時に、メモリーの写しだけ）。
//
//   移し替える物   `:l` が型の名前のスライドの全部（消したスライド `:x` も。版 5 の部屋に、型の名前の `:l` を残さない）。
//   変える所       `:l` を `{ layout: 'html' }` に、生きたスライドは `html:<ID>` に `layoutToHtml` のソース（空なら書かない）、
//                  ノートでない欄の本文は全部空に（隠れた欄も。消したスライドも）。`deck:css` に `LAYOUT_CSS` を1回だけ
//                  （`withLayoutCss`。生きた型のスライドがあった時だけ）。
//   変えない所     ID・順の印 `:o`・章の印 `:s`・消した印 `:x`・ノート・テーマ・ほかの HTML のスライド。
//   確かめ（4）    生きたスライドごとに、変える前の欄の文字と、変えた後の HTML の文字を比べる（`compareLayoutHtml`。文字・
//                  グラフの文・画像）。AI の HTML と同じ上限（1枚 256 KiB・共通の CSS 64 KiB・デッキの合計 4 MiB・1枚の
//                  グラフ 8 つ）。部屋は、加えて文書の上限（構造の数・保存の大きさ）。**1つでも合わなければ、何も変えない。**
//                  描けないグラフの文は、比べで同じ文と分かる（型のときも描けなかった）ので、新しく描けなくはならない。断らない。
// 知らせ・記録に、中身（文字）は入れない。スライドの番号と数と理由だけ。

import {
  bpChartProblems,
  compareLayoutHtml,
  htmlRootName,
  isLayoutName,
  LAYOUTS,
  type LayoutName,
  type LayoutSlideInput,
  layoutToHtml,
  MAX_DECK_CSS_BYTES,
  MAX_DECK_HTML_BYTES,
  MAX_HTML_BYTES,
  NOTES_SLOT,
  parseSlideKey,
  readAllSlides,
  readDeckCss,
  readSlotNodes,
  setDeckCss,
  setSlideHtml,
  SLIDES_KEY,
  slideKey,
  slidesKv,
  slotRootName,
  TAB_SLOTS,
  utf8Bytes,
  withLayoutCss,
} from '@app/slides'
import * as Y from 'yjs'
import { countStructs } from '../room/structs'
import { deckHtmlBytes, htmlBytes } from './html-check'

/** 移し替えられなかった理由（知らせ・記録に出す名前）。 */
export type SlidesConvertCause =
  /** 変える前と後の文字・グラフ・画像が合わない（`compareLayoutHtml`）。 */
  | 'text'
  /** 1枚のソースが上限（256 KiB）を越える。 */
  | 'html_too_long'
  /** 1枚のグラフが上限（8）を越える。 */
  | 'too_many_charts'
  /** 共通の CSS が上限（64 KiB）を越える。 */
  | 'css_too_long'
  /** デッキの HTML と CSS の合計が上限（4 MiB）を越える。 */
  | 'deck_too_long'
  /** 部屋の文書の上限（構造の数・保存の大きさ）を越える。 */
  | 'too_large'

export interface SlidesConvertLimits {
  html: number
  css: number
  total: number
  /** 部屋の文書の上限（本体の読む口は持たない）。 */
  structs?: number
  storedBytes?: number
}

export const CONVERT_HTML_LIMITS: SlidesConvertLimits = {
  html: MAX_HTML_BYTES,
  css: MAX_DECK_CSS_BYTES,
  total: MAX_DECK_HTML_BYTES,
}

export type SlidesConvertPlan =
  | {
      ok: true
      /** 移し替えた生きたスライドの数。 */
      converted: number
      /** `:l` を替えた消したスライドの数。 */
      deleted: number
    }
  | {
      ok: false
      /** 最初に見つかった理由。 */
      cause: SlidesConvertCause
      /** 合わなかった生きたスライドの番号（並びの番号。1から。デッキ全体の理由のときは空）。 */
      slides: number[]
      /** 移し替えようとした生きた型のスライドの数。 */
      layoutSlides: number
    }

/**
 * 比べる関数（テストが、文字の合わない移し替えを起こすために差し替える。`snapshotIo` と同じ形）。本番は `compareLayoutHtml`。
 */
export const convertIo: { compare: typeof compareLayoutHtml } = { compare: compareLayoutHtml }

/** `:l` が型の名前のスライドの ID（生きたものも、消したものも）。根を作らない。 */
export function layoutSlideIds(doc: Y.Doc): string[] {
  if (!doc.share.has(SLIDES_KEY)) return []
  const kv = slidesKv(doc)
  const out: string[] = []
  for (const key of kv.keys()) {
    const k = parseSlideKey(key)
    if (k?.field !== 'l') continue
    const v = kv.get(key) as { layout?: unknown } | undefined
    if (v && typeof v === 'object' && isLayoutName(v.layout)) out.push(k.slideId)
  }
  return out
}

/** 型のスライドが残っているか（消したスライドも数える）。 */
export const hasLayoutSlides = (doc: Y.Doc): boolean => layoutSlideIds(doc).length > 0

/** 型のスライド1枚の、型が見せている欄の中身。 */
function inputOf(doc: Y.Doc, id: string, layout: LayoutName): LayoutSlideInput {
  const slots: LayoutSlideInput['slots'] = {}
  for (const place of LAYOUTS[layout].slots) slots[place.slot] = readSlotNodes(doc, id, place.slot)
  return { layout, slots }
}

/**
 * 型のスライド1枚を HTML にし、移し替えと同じ確かめ（文字の比べ・1枚の上限・グラフの数）に通れば、そのソースを返す。通らなければ
 * null（下見が、移せないデッキの下見を作らないため。TJ-10）。`doc` は変えない。
 */
export function checkedLayoutSlideHtml(
  doc: Y.Doc,
  id: string,
  layout: LayoutName,
  limits: SlidesConvertLimits = CONVERT_HTML_LIMITS,
): string | null {
  const input = inputOf(doc, id, layout)
  const html = layoutToHtml(input)
  if (!convertIo.compare(input, html).ok) return null
  if (utf8Bytes(html) > limits.html) return null
  if (bpChartProblems(html).problems.some((p) => p.failure === 'too_many')) return null
  return html
}

/** 読む口（公開リンク・版の中身・添付の見える組）で、写しを移し替えられなかった（TJ-10）。呼ぶ側の「読めない」に流す。 */
export class SlidesReadConvertError extends Error {
  readonly convertCause: SlidesConvertCause
  constructor(cause: SlidesConvertCause) {
    super(`slides: the layout slides could not be moved to HTML (${cause})`)
    this.name = 'SlidesReadConvertError'
    this.convertCause = cause
  }
}

/**
 * `doc` の型のスライドを、その場で HTML のスライドにする（1つの取引）。確かめに通らなければ、**何も変えずに**理由を返す。
 * `doc` は部屋の文書そのものに使わない（部屋は写しで作り、更新にして入れる。`slidesHtmlUpdate`）。
 */
export function convertLayoutSlides(
  doc: Y.Doc,
  limits: SlidesConvertLimits = CONVERT_HTML_LIMITS,
  origin?: unknown,
): SlidesConvertPlan {
  const all = layoutSlideIds(doc)
  const liveSlides = readAllSlides(doc).filter((s) => isLayoutName(s.layout))
  const live = new Set(liveSlides.map((s) => s.id))
  const fail = (cause: SlidesConvertCause, slides: number[]): SlidesConvertPlan => ({
    ok: false,
    cause,
    slides,
    layoutSlides: liveSlides.length,
  })
  // 1. 作って比べる（まだ何も変えない）。
  const built: { id: string; number: number; html: string }[] = []
  const mismatch: number[] = []
  const tooLong: number[] = []
  const charts: number[] = []
  for (const s of liveSlides) {
    const input = inputOf(doc, s.id, s.layout as LayoutName)
    const html = layoutToHtml(input)
    if (!convertIo.compare(input, html).ok) mismatch.push(s.number)
    if (utf8Bytes(html) > limits.html) tooLong.push(s.number)
    if (bpChartProblems(html).problems.some((p) => p.failure === 'too_many')) charts.push(s.number)
    built.push({ id: s.id, number: s.number, html })
  }
  if (mismatch.length > 0) return fail('text', mismatch)
  if (tooLong.length > 0) return fail('html_too_long', tooLong)
  if (charts.length > 0) return fail('too_many_charts', charts)
  const css = liveSlides.length > 0 ? withLayoutCss(readDeckCss(doc)) : readDeckCss(doc)
  if (utf8Bytes(css) > limits.css && css !== readDeckCss(doc)) return fail('css_too_long', [])
  // 合計（変えた後の文書の数え方。部屋の `htmlProbeRule` と同じ）。
  let total = deckHtmlBytes(doc) - utf8Bytes(readDeckCss(doc)) + utf8Bytes(css)
  for (const b of built) total += utf8Bytes(b.html) - htmlBytes(doc, htmlRootName(b.id))
  if (total > limits.total) return fail('deck_too_long', [])

  // 2. 変える（1つの取引）。
  doc.transact(() => {
    const kv = slidesKv(doc)
    kv.setMany(all.map((id) => [slideKey(id, 'l'), { layout: 'html' }] as const))
    for (const id of all) {
      for (const slot of TAB_SLOTS) {
        if (slot === NOTES_SLOT) continue
        const name = slotRootName(id, slot)
        if (!doc.share.has(name)) continue
        const root = doc.getXmlFragment(name)
        if (root.length) root.delete(0, root.length)
      }
    }
    for (const b of built) if (b.html !== '' || doc.share.has(htmlRootName(b.id))) setSlideHtml(doc, b.id, b.html)
    if (css !== readDeckCss(doc)) setDeckCss(doc, css)
  }, origin)
  return { ok: true, converted: built.length, deleted: all.filter((id) => !live.has(id)).length }
}

export type SlidesHtmlUpdate =
  | {
      ok: true
      update: Uint8Array
      converted: number
      deleted: number
      structs: number
      storedBytes: number
    }
  | Extract<SlidesConvertPlan, { ok: false }>

/**
 * 部屋の文書 `current`（読むだけ）を移し替える更新を作る。写しで変えてから、部屋の上限（構造の数・保存の大きさ）も見る。
 * 型のスライドが無ければ呼ばない（呼ぶ側が `hasLayoutSlides` で見る）。
 */
export function slidesHtmlUpdate(current: Y.Doc, limits: SlidesConvertLimits): SlidesHtmlUpdate {
  const draft = new Y.Doc({ gc: current.gc })
  try {
    Y.applyUpdate(draft, Y.encodeStateAsUpdate(current))
    const before = Y.encodeStateVector(draft)
    const plan = convertLayoutSlides(draft, limits)
    if (!plan.ok) return plan
    const structs = countStructs(draft)
    const storedBytes = Y.encodeStateAsUpdate(draft).byteLength
    if (
      (limits.structs !== undefined && structs > limits.structs) ||
      (limits.storedBytes !== undefined && storedBytes > limits.storedBytes)
    ) {
      return { ok: false, cause: 'too_large', slides: [], layoutSlides: plan.converted }
    }
    return {
      ok: true,
      update: Y.encodeStateAsUpdate(draft, before),
      converted: plan.converted,
      deleted: plan.deleted,
      structs,
      storedBytes,
    }
  } finally {
    draft.destroy()
  }
}

/**
 * 版の写し（Yjs の更新）を移し替えた写し（版 5 の復元。5.5「戻す」）。型のスライドが無ければ、そのまま返す。
 * 移し替えられなければ、理由を返す（呼ぶ側は、戻さない）。
 */
export function convertedVersionBytes(
  bytes: Uint8Array,
): { ok: true; bytes: Uint8Array; converted: boolean } | Extract<SlidesConvertPlan, { ok: false }> {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, bytes)
    if (!hasLayoutSlides(doc)) return { ok: true, bytes, converted: false }
    const plan = convertLayoutSlides(doc)
    if (!plan.ok) return plan
    return { ok: true, bytes: Y.encodeStateAsUpdate(doc), converted: true }
  } finally {
    doc.destroy()
  }
}
