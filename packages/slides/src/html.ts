// HTML のスライドの持ち方（SPEC_slides_ext_v01 5.1。TG-1）。
//
//   doc.getText('html:<スライドの ID>')  その1枚のソース（素の文字だけ。`<body>` の中身に当たる断片。`<style>` を含んでよい）
//   doc.getText('deck:css')              共通の CSS（HTML のスライドの全部に効く1本）
//   doc.getArray('deck')                 テーマ（theme.ts）
//
// - 根は消せない（Yjs の決まり）。スライドを消すと、ソースを空にする（欄と同じ）。
// - ソースは文字として持つだけ。ここでも部屋でも、HTML として解釈しない（文字の切れ目で読むのは `@app/shared` の html-runs）。

import type * as Y from 'yjs'
import { isSlideId } from './ids'

export const HTML_PREFIX = 'html:'
export const DECK_CSS_KEY = 'deck:css'

export const htmlRootName = (slideId: string) => `${HTML_PREFIX}${slideId}`

/** `html:<ID>` の ID。形が違えば null。 */
export function parseHtmlRootName(name: unknown): string | null {
  if (typeof name !== 'string' || !name.startsWith(HTML_PREFIX)) return null
  const id = name.slice(HTML_PREFIX.length)
  return isSlideId(id) ? id : null
}

/** その1枚のソースの根（無ければ作る）。 */
export const slideHtmlText = (doc: Y.Doc, slideId: string): Y.Text => doc.getText(htmlRootName(slideId))

/** その1枚のソース。根が無ければ空。根が文字でなければ（壊れた更新）空として読む。 */
export function readSlideHtml(doc: Y.Doc, slideId: string): string {
  return readText(doc, htmlRootName(slideId))
}

export function readDeckCss(doc: Y.Doc): string {
  return readText(doc, DECK_CSS_KEY)
}

function readText(doc: Y.Doc, name: string): string {
  if (!doc.share.has(name)) return ''
  try {
    return doc.getText(name).toString()
  } catch {
    return ''
  }
}

/** 文字を丸ごと置き換える（作る・複製・道具の `set_html`）。同じなら何もしない。 */
export function replaceText(text: Y.Text, value: string): void {
  const now = text.toString()
  if (now === value) return
  // 前後の同じ部分を残す（同時に直している人の位置を、なるべく動かさない）
  let p = 0
  while (p < now.length && p < value.length && now[p] === value[p]) p++
  let s = 0
  while (s < now.length - p && s < value.length - p && now[now.length - 1 - s] === value[value.length - 1 - s]) s++
  // サロゲートの組を割らない（TG-1 レビュー2。上位の半分が同じ絵文字どうしで、組の片方だけを消し・入れないように）
  if (p > 0 && /[\uD800-\uDBFF]/.test(now[p - 1] as string)) p--
  if (s > 0 && /[\uDC00-\uDFFF]/.test(now[now.length - s] as string)) s--
  text.doc?.transact(() => {
    if (now.length - p - s > 0) text.delete(p, now.length - p - s)
    if (value.length - p - s > 0) text.insert(p, value.slice(p, value.length - s))
  })
}

export function setSlideHtml(doc: Y.Doc, slideId: string, html: string, origin?: unknown): void {
  doc.transact(() => replaceText(slideHtmlText(doc, slideId), html), origin)
}

export function setDeckCss(doc: Y.Doc, css: string, origin?: unknown): void {
  doc.transact(() => replaceText(doc.getText(DECK_CSS_KEY), css), origin)
}

/** UTF-8 のバイト数（上限の検査）。 */
export const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength

/** 新しい HTML のスライドの見本のソース（4.1「足す」: テーマの地に題が1つ）。 */
export const HTML_SLIDE_STARTER =
  '<style>\n  .slide { position: absolute; inset: 0; display: flex; align-items: center; padding: 0 var(--bp-space); }\n' +
  '  h1 { margin: 0; font-size: 72px; font-family: var(--bp-heading-font); font-weight: var(--bp-heading-weight); }\n</style>\n' +
  '<div class="slide">\n  <h1>Title</h1>\n</div>\n'
