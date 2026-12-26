// ページの下見（SPEC_thumbs_v01 4.2・5.3・9.2 L1）: 題（`<title>` か最初の見出し）と、先頭の文字 8 行まで。
//
// **HTML として解釈も実行もしない。** ソースの先頭 64 KiB の文字を、決まった手順で文字だけにする。どの手順も、`indexOf` と長さに上限の
// ある式で前から1回なめるだけ（同じ所を何度も読み直さない。閉じの無いタグを大量に並べても、時間は長さに比例するだけ）:
//   1. コメント・CDATA・`<!…>`・`<?…>` を捨てる（閉じが無ければ、そこから後ろを全部捨てる）。
//   2. `<script>`・`<style>`・`<template>`・`<noscript>`・`<textarea>`・`<iframe>`・`<object>`・`<svg>`・`<math>` を中身ごと捨てる
//      （閉じが無ければ、後ろを全部捨てる）。
//   3. 残りから題（最初の `<title>` の中の文字）を取る。題の中のタグは文字として扱わず、捨てる（行の側と同じ決まりで）。
// タグの名前を探すときは英字だけを小文字にして比べる（`İ` などで長さが変わらないように）。閉じタグは名前の後の字まで見る
// （`</scripty>` は `</script>` ではない）。
//   4. `<head>` を中身ごと捨てる（閉じが無ければ `<body` まで。それも無ければ head に置けない要素の開きタグまで）。
//   5. タグを捨てる（区切りのタグ（段落・見出し・項目・行など）は行の区切りにする）。閉じの `>` が無いタグからは後ろを捨てる。
//   6. 文字の参照（`&amp;`・`&#x41;` など）を戻す。知らない名前の参照は、そのまま残す。空白をまとめる。
// 限界: 属性の値の中の `<!--` や `<script` も、その字のとおりに扱う（ブラウザーの読み方とずれることがある）。ずれても出るのは
// 文字だけで、何も動かない（描く側は React の文字として置く）。
// `react`・`svg`・`mermaid` は文字を取らない（窓＋形式の札だけ）。

import {
  PAGE_PREVIEW_FORMATS,
  type PageLine,
  type PagePreviewFormat,
  PREVIEW_LIMITS,
  type Preview,
  previewText,
  PREVIEW_VERSION,
} from '@app/shared/preview'
import type * as Y from 'yjs'
import { readPage } from '../../page/content'

/** 読むソースの長さ（UTF-16 の単位で 64 Ki。ASCII なら 64 KiB）。 */
export const PAGE_HEAD_CHARS = 64 * 1024

const DROP_WITH_CONTENT = ['script', 'style', 'template', 'noscript', 'textarea', 'iframe', 'object', 'svg', 'math']
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const BREAKS = new Set([
  'p',
  'div',
  'br',
  'li',
  'tr',
  'td',
  'th',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'nav',
  'aside',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'blockquote',
  'pre',
  'hr',
  'table',
  'figure',
  'figcaption',
  'form',
  'button',
  'label',
  'body',
  'html',
  'title',
  ...HEADINGS,
])

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  laquo: '«',
  raquo: '»',
  yen: '¥',
  euro: '€',
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code =
        ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10)
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�'
      return String.fromCodePoint(code)
    }
    return NAMED[ref] ?? whole
  })
}

interface Piece {
  heading: boolean
  text: string
}

/** タグの名前の後ろに続いてよい字（`<title` の後に `x` が来たら別のタグ）。 */
const NAME_END = /[\t\n\f\r />]/ // HTML の空白だけ（JS の \s は NBSP・\v なども含む）
/** タグの中の長さの上限（これを超えて `>` が無ければ、タグの終わりを探すのをやめて後ろを捨てる）。 */
const MAX_TAG_CHARS = 2048
/** タグの始まり（`<` か `</` の後に名前）。 */
const TAG_START = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/
/** `<head>` の中に置ける要素（これ以外の開きタグが来たら、head はそこで終わる。HTML の省略の決まりに近づける）。 */
const HEAD_CONTENT = new Set(['title', 'meta', 'link', 'base', 'style', 'script', 'noscript', 'template', 'head'])

/**
 * 英字だけを小文字にする（長さが変わらない。`İ` などを `toLowerCase` すると長さが変わり、位置がずれるため。
 * 探すのは英字のタグの名前だけなので、ほかの字はそのままでよい）。
 */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase())
}

/** `from` から後ろで、名前が `name`（小文字）の開きタグ `<name` の位置（無ければ -1）。大文字・小文字は区別しない。 */
function findOpen(low: string, name: string, from: number): number {
  let i = low.indexOf(`<${name}`, from)
  while (i !== -1) {
    const next = low[i + name.length + 1]
    if (next === undefined || NAME_END.test(next)) return i
    i = low.indexOf(`<${name}`, i + 1)
  }
  return -1
}

/** `from` から後ろで、閉じタグ `</name`（名前の後が空白・`/`・`>`）の終わり（`>` の次）の位置。無ければ -1。 */
function findCloseEnd(low: string, name: string, from: number): number {
  let i = low.indexOf(`</${name}`, from)
  while (i !== -1) {
    const next = low[i + name.length + 2]
    if (next === undefined) return -1
    if (NAME_END.test(next)) {
      const gt = low.indexOf('>', i)
      return gt === -1 || gt - i > MAX_TAG_CHARS ? -1 : gt + 1
    }
    i = low.indexOf(`</${name}`, i + 1)
  }
  return -1
}

/** `[open, close)` の区間を、`replacement` に置き換える（前から順に。区間は重ならないこと）。 */
function splice(src: string, cuts: readonly [number, number][], replacement: string): string {
  if (cuts.length === 0) return src
  let out = ''
  let last = 0
  for (const [from, to] of cuts) {
    out += src.slice(last, from) + replacement
    last = to
  }
  return out + src.slice(last)
}

/** 手順 1: コメント・CDATA・宣言・処理命令を捨てる。 */
function dropMarkup(src: string): string {
  const cuts: [number, number][] = []
  let i = 0
  for (;;) {
    const lt = src.indexOf('<', i)
    if (lt === -1) break
    const head = src.slice(lt, lt + 9)
    let end: string | null = null
    if (head.startsWith('<!--')) end = '-->'
    else if (head.toUpperCase().startsWith('<![CDATA[')) end = ']]>'
    else if (head.startsWith('<!') || head.startsWith('<?')) end = '>'
    if (end === null) {
      i = lt + 1
      continue
    }
    const close = src.indexOf(end, lt + 2)
    if (close === -1) {
      cuts.push([lt, src.length])
      break
    }
    cuts.push([lt, close + end.length])
    i = close + end.length
  }
  return splice(src, cuts, ' ')
}

/**
 * 手順 2: 中身ごと捨てる要素を捨てる（前から順に。閉じが無ければ後ろを全部）。
 * 種類ごとに「次に出る位置」を覚えておき、その位置を読み終えた所より前になったときだけ探し直す（どの種類も、探す位置は前へ
 * 進むだけなので、時間は長さに比例する）。
 */
function dropElements(src: string): string {
  const low = asciiLower(src)
  const cuts: [number, number][] = []
  const next = new Map<string, number>()
  let i = 0
  for (;;) {
    let first = -1
    let tag = ''
    for (const t of DROP_WITH_CONTENT) {
      let at = next.get(t)
      if (at === undefined || (at !== -1 && at < i)) {
        at = findOpen(low, t, i)
        next.set(t, at)
      }
      if (at !== -1 && (first === -1 || at < first)) {
        first = at
        tag = t
      }
    }
    if (first === -1) break
    const end = findCloseEnd(low, tag, first + tag.length + 1)
    if (end === -1) {
      cuts.push([first, src.length])
      break
    }
    cuts.push([first, end])
    i = end
  }
  return splice(src, cuts, '\n')
}

/** 手順 3: 最初の `<title>` の中の文字（タグは捨てる）。無ければ空。 */
function titleOf(src: string, low: string): string {
  const open = findOpen(low, 'title', 0)
  if (open === -1) return ''
  const gt = low.indexOf('>', open)
  if (gt === -1 || gt - open > MAX_TAG_CHARS) return ''
  const close = findCloseEnd(low, 'title', gt)
  const closeAt = close === -1 ? -1 : low.lastIndexOf('</title', close)
  const inner = src.slice(gt + 1, closeAt === -1 ? Math.min(src.length, gt + 1 + 1024) : closeAt)
  return decodeEntities(stripTags(inner)).replace(/\s+/g, ' ').trim()
}

/** 文字の中のタグを捨てる（行の側と同じ決まり: `<` の後が名前のときだけタグ。閉じの `>` が無ければ後ろを捨てる）。 */
function stripTags(s: string): string {
  let out = ''
  let i = 0
  for (;;) {
    const lt = s.indexOf('<', i)
    if (lt === -1) return out + s.slice(i)
    out += s.slice(i, lt)
    if (!TAG_START.test(s.slice(lt, lt + 3))) {
      out += '<'
      i = lt + 1
      continue
    }
    const gt = s.indexOf('>', lt)
    if (gt === -1) return out
    i = gt + 1
  }
}

/**
 * 手順 4: `<head>` を中身ごと捨てる。閉じが無ければ `<body` まで。それも無ければ、head に置けない要素（`<p>` など）の
 * 開きタグまで。それも無ければ後ろを全部。
 */
function dropHead(src: string, low: string): string {
  const open = findOpen(low, 'head', 0)
  if (open === -1) return src
  let end = findCloseEnd(low, 'head', open + 5)
  if (end === -1) end = findOpen(low, 'body', open + 5)
  if (end === -1) {
    end = src.length
    let i = open + 5
    for (;;) {
      const lt = low.indexOf('<', i)
      if (lt === -1) break
      const m = /^<([a-z][a-z0-9-]*)/.exec(low.slice(lt, lt + 64))
      if (m && !HEAD_CONTENT.has(m[1] ?? '')) {
        end = lt
        break
      }
      i = lt + 1
    }
  }
  return `${src.slice(0, open)}\n${src.slice(end)}`
}

/** HTML のソースを、題と行にする（解釈しない。文字の並びとして見るだけ）。 */
export function htmlText(source: string): { title: string; pieces: Piece[] } {
  let src = dropElements(dropMarkup(source.slice(0, PAGE_HEAD_CHARS)))
  const title = titleOf(src, asciiLower(src))
  src = dropHead(src, asciiLower(src))
  const pieces: Piece[] = []
  let heading = false
  let buf = ''
  const flush = () => {
    const text = decodeEntities(buf).replace(/\s+/g, ' ').trim()
    if (text) pieces.push({ heading, text })
    buf = ''
  }
  const limit = PREVIEW_LIMITS.pageLines * 4
  let i = 0
  for (;;) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      buf += src.slice(i)
      break
    }
    buf += src.slice(i, lt)
    const m = TAG_START.exec(src.slice(lt, lt + 64))
    if (!m) {
      // `<` の後が名前でない（`a < b` など）なら、`<` だけを文字として残す（後ろのタグはタグとして読む）。
      buf += '<'
      i = lt + 1
      continue
    }
    const gt = src.indexOf('>', lt)
    // 閉じの無いタグ（か、長すぎるタグ）から後ろは捨てる。
    if (gt === -1 || gt - lt > MAX_TAG_CHARS) break
    i = gt + 1
    const name = (m[1] ?? '').toLowerCase()
    if (BREAKS.has(name)) {
      flush()
      if (pieces.length > limit) break
      heading = !m[0].startsWith('</') && HEADINGS.has(name)
    }
  }
  if (pieces.length <= limit) flush()
  return { title, pieces }
}

export function pagePreview(doc: Y.Doc): Preview | null {
  const { format, source } = readPage(doc)
  const fmt = (PAGE_PREVIEW_FORMATS as readonly string[]).includes(format) ? format : 'html'
  if (fmt !== 'html') return { v: PREVIEW_VERSION, kind: 'page', format: fmt as PagePreviewFormat, lines: [] }
  const { title, pieces } = htmlText(source)
  const lines: PageLine[] = []
  let shownTitle = previewText(title, PREVIEW_LIMITS.pageChars)
  for (const p of pieces) {
    if (lines.length >= PREVIEW_LIMITS.pageLines) break
    const s = previewText(p.text, PREVIEW_LIMITS.pageChars)
    if (!s) continue
    // 題が無ければ、最初の見出しを題にする（行には重ねて出さない）。
    if (!shownTitle && p.heading) {
      shownTitle = s
      continue
    }
    if (s === shownTitle && lines.length === 0) continue
    lines.push({ t: p.heading ? 'h' : 'p', s })
  }
  const out: Preview = { v: PREVIEW_VERSION, kind: 'page', format: 'html', lines }
  if (shownTitle) out.title = shownTitle
  return out
}
