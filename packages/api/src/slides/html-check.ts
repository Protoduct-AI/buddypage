// HTML のスライドの根の部屋の検査（TG-2。SPEC_slides_ext_v02 5.1・5.2・5.3、9.2 の H10）。check.ts と rules.ts が呼ぶ。
//
//   html:<スライドの ID>  素の文字（Y.Text）だけ。書式・埋め込み・入れ子の型・マップのキーは断る。持ち主は、生きた HTML の
//                         スライドか、消したスライド（同時に打っていた人。部屋が片づける）。型のスライドの ID・マップに無い ID は断る。
//   deck:css              素の文字だけ。
//   deck                  `@app/ykv` の項目（`{ key, val }`）。キーはテーマの4つ、値は `checkThemeValue`。当てた後の色の組が濃さの比を
//                         満たさなければ断る（色を書いた更新だけ）。
// 大きさ（UTF-8）: 1枚 256 KiB、共通の CSS 64 KiB、デッキの合計 4 MiB。**増やした更新だけ**断る（越えた所から消すのは通す。欄と同じ）。
// `<bp-chart>` の数（1枚 8。TJ-3）も、文字を増やして数を増やした更新だけ断る。
// 断る理由の名前には中身を入れない。

import {
  checkDeckEntry,
  countBpCharts,
  contrastProblems,
  DECK_CSS_KEY,
  DECK_KEY,
  deckKv,
  HTML_PREFIX,
  isHtmlLayout,
  MAX_BP_CHARTS,
  MAX_DECK_CSS_BYTES,
  MAX_DECK_HTML_BYTES,
  MAX_HTML_BYTES,
  parseHtmlRootName,
  readDeckCss,
  readSlideHtml,
  slideKey,
  type ThemeColors,
  utf8Bytes,
} from '@app/slides'
import type { YKV } from '@app/ykv'
import type * as Y from 'yjs'

// Yjs の中身の種類の番号（`content.getRef()`）。
const REF = { deleted: 1, string: 4, format: 6, type: 7, any: 8 } as const

export interface HtmlLimits {
  html: number
  css: number
  total: number
}

export const HTML_LIMITS: HtmlLimits = { html: MAX_HTML_BYTES, css: MAX_DECK_CSS_BYTES, total: MAX_DECK_HTML_BYTES }

/** HTML のスライドの決まりの根か（`html:` で始まる名前は、形が違っても、ここが断る）。 */
export const isHtmlPartRoot = (root: string): boolean =>
  root === DECK_KEY || root === DECK_CSS_KEY || root.startsWith(HTML_PREFIX)

/** 文字の根（`html:<ID>`・`deck:css`）の項目1つ。 */
function textItemRule(content: Y.Item['content'], key: string | null): string | null {
  const ref = content.getRef()
  if (ref === REF.deleted) return null
  if (key !== null) return 'slides.html-shape'
  if (ref === REF.format) return 'slides.html-format'
  if (ref !== REF.string) return 'slides.html-content'
  return null
}

/** `deck` の配列の項目1つ（中身の値ごと）。 */
function deckItemRule(content: Y.Item['content'], key: string | null): string | null {
  const ref = content.getRef()
  if (ref === REF.deleted) return null
  if (ref !== REF.any) return 'slides.deck-content'
  if (key !== null) return 'slides.deck-shape'
  for (const entry of (content as Y.ContentAny).arr) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'slides.deck-entry'
    const proto = Object.getPrototypeOf(entry)
    if (proto !== Object.prototype && proto !== null) return 'slides.deck-entry'
    const ks = Object.keys(entry)
    if (ks.length !== 2 || !Object.hasOwn(entry, 'key') || !Object.hasOwn(entry, 'val')) return 'slides.deck-entry'
    const { key: k, val } = entry as { key: unknown; val: unknown }
    if (checkDeckEntry(k, val) !== null) return 'slides.deck-value'
  }
  return null
}

/** 当てる前（と保留の確かめ）: 根の直下の項目1つ。`root` は `isHtmlPartRoot` が真の名前。 */
export function htmlPartItemRule(root: string, content: Y.Item['content'], key: string | null): string | null {
  if (root === DECK_KEY) return deckItemRule(content, key)
  if (root === DECK_CSS_KEY) return textItemRule(content, key)
  if (parseHtmlRootName(root) === null) return 'slides.html-root'
  return textItemRule(content, key)
}

/** `deck` の項目のキー（形の合うものだけ）。1つの更新で同じキーを2つ足すのを見るため。 */
export function deckEntryKeys(content: Y.Item['content']): string[] {
  if (content.getRef() !== REF.any) return []
  const out: string[] = []
  for (const e of (content as Y.ContentAny).arr) {
    const k = (e as { key?: unknown } | null)?.key
    if (typeof k === 'string') out.push(k)
  }
  return out
}

/** そのスライドの `:l` の型が HTML か（キーが無ければ null）。 */
export function layoutIsHtml(kv: YKV<unknown> | null, slideId: string): boolean | null {
  if (!kv) return null
  const l = kv.get(slideKey(slideId, 'l')) as { layout?: unknown } | undefined
  if (l === undefined) return null
  return isHtmlLayout(l?.layout)
}

/**
 * `html:<ID>` に書けるか: 生きた HTML のスライド（`:o` と `:l` があり、型が html）か、消したスライド（`:x`）。断る名前か null。
 */
export function htmlOwnerRule(kv: YKV<unknown> | null, slideId: string): string | null {
  if (!kv) return 'slides.unknown-html'
  if (kv.has(slideKey(slideId, 'x'))) return null
  if (!kv.has(slideKey(slideId, 'o'))) return 'slides.unknown-html'
  const html = layoutIsHtml(kv, slideId)
  if (html === null) return 'slides.unknown-html'
  return html ? null : 'slides.html-on-layout-slide'
}

/** 文字の根の大きさ（UTF-8）。根が無ければ 0（根を作らない）。 */
export function htmlBytes(doc: Y.Doc, root: string): number {
  if (!doc.share.has(root)) return 0
  if (root === DECK_CSS_KEY) return utf8Bytes(readDeckCss(doc))
  const id = parseHtmlRootName(root)
  return id === null ? 0 : utf8Bytes(readSlideHtml(doc, id))
}

/** デッキのソースの合計（生きているかを問わず、全部の `html:` の根と共通の CSS）。 */
export function deckHtmlBytes(doc: Y.Doc): number {
  let total = 0
  for (const name of doc.share.keys())
    if (name === DECK_CSS_KEY || name.startsWith(HTML_PREFIX)) total += htmlBytes(doc, name)
  return total
}

/**
 * 当てた後の写しで: 大きさ（触った文字の根）と、テーマの濃さの比（`deck` を触ったとき）。断る名前か null。
 * `before` は当てる前の部屋の文書（読むだけ）。増やした根だけ断る。
 */
export function htmlProbeRule(
  probe: Y.Doc,
  before: Y.Doc,
  touched: { texts: Iterable<string>; deck: boolean },
  limits: HtmlLimits,
): string | null {
  let grew = false
  for (const root of new Set(touched.texts)) {
    const after = htmlBytes(probe, root)
    const was = htmlBytes(before, root)
    if (after > was) grew = true
    const max = root === DECK_CSS_KEY ? limits.css : limits.html
    if (after > max && after > was) return root === DECK_CSS_KEY ? 'slides.css-too-long' : 'slides.html-too-long'
    if (root !== DECK_CSS_KEY && chartCountRule(probe, before, root) !== null) return 'slides.too-many-charts'
  }
  if (grew) {
    const total = deckHtmlBytes(probe)
    if (total > limits.total && total > deckHtmlBytes(before)) return 'slides.deck-html-too-long'
  }
  if (touched.deck) return themeContrastRule(probe)
  return null
}

/**
 * `<bp-chart>` の数（TJ-3。1枚 8）。増やした更新だけ断る。部屋は、描けない塊は断らない（人は1字ずつ打つ。打っている途中の
 * 塊を断ると打てない）。描けない塊は、画面がその場所に文のまま見せる（9.4）。道具は、新しく描けない塊を `chart_invalid` で断る。
 */
function chartCountRule(probe: Y.Doc, before: Y.Doc, root: string): string | null {
  const id = parseHtmlRootName(root)
  if (id === null) return null
  const after = countBpCharts(readSlideHtml(probe, id))
  if (after <= MAX_BP_CHARTS) return null
  const was = before.share.has(root) ? countBpCharts(readSlideHtml(before, id)) : 0
  return after > was ? 'slides.too-many-charts' : null
}

/** 当てた後のテーマの色の組が、濃さの比を満たすか（色が無ければ既定で満たす）。 */
export function themeContrastRule(doc: Y.Doc): string | null {
  if (!doc.share.has(DECK_KEY)) return null
  const colors = deckKv(doc).get('colors')
  if (colors === undefined) return null
  if (checkDeckEntry('colors', colors) !== null) return 'slides.deck-value'
  return contrastProblems(colors as ThemeColors).length > 0 ? 'slides.theme-contrast' : null
}
