// 型のスライド → HTML のスライド（移し替え。TJ-7。SPEC_slides_ext_v03 5.5 の 3・4）。純粋な関数で、DOM を使わない（部屋で動く）。
// 部屋・道具・画面には、まだつないでいない（つなぐのは TJ-10〜12）。
//
// 見た目は、今の描き方（見せる画面・公開リンク・印刷の `SlidePicture`。packages/web/src/slides/present/picture.tsx と
// render.tsx）のまま:
//   - 型が見せる欄だけを、読む順に、欄1つ = 要素1つで書く。位置と大きさは型の表（`LAYOUTS`。今の描き方と同じ既定の表）、
//     文字の大きさは、はみ出しの見積もり（`fitPlace`）の段。どれも、その要素の `style` に書く（微調整で動かせる形。5.2）。
//   - 題・副題（1行の欄）は、段落がいくつあっても1行にする（picture.tsx の `oneLine` と同じ）。題は `<h1>`（HTML の
//     スライドの題を取る `slideHtmlTitle` が読む）、副題は `<p>`。本文の欄は `<div>` の中に、段落・リスト・表・グラフ。
//   - 空の欄（中身が無い・空の段落だけ・描ける画像が無い）は、要素を作らない。隠れた欄（型が見せない欄）は書かない。
//   - 欄の中の決まり（字下げ・表の線など）は `LAYOUT_CSS`（layout-css.ts）。`deck:css` に `withLayoutCss` で1回だけ足す。
// HTML は詰めて書く（箱は `white-space: pre-wrap` なので、タグの間に空白や改行を入れると、それが見える）。
// 文字は `&`・`<`・`>` を、属性の値は加えて `"` を参照に書き換える。リンクは http・https・mailto だけ `<a href>`、ほかは
// リンクの見た目の `<span>`（今の描き方も、押せないリンクを文字のまま描く）。スクリプト・外の読み込み・`url(` は書かない。
//
// `compareLayoutHtml` は、変える前の欄の文字と、変えた後の HTML の文字（`@app/shared` の html-runs）を、欄ごとに比べる
// （5.5 の 4）。欄の文字は節（DocNode）から直に取る（Markdown の記号を除く手間が無く、同じ文字になる。仕様の「Markdown
// から記号を除く」との違いは TJ-7 の報告に書いた）。空白は1つにならし、前後を除いて比べる。段落・セルの境と改行の節は、
// HTML でも文字にならないので、どちらも何も足さない。グラフは `<bp-chart>` の中の文、画像は添付の ID と代替の文字を、順に比べる。

import { type DocMark, type DocNode, isAttachmentId, isSafeUrl, linkRenderAttrs } from '@app/editor'
import { htmlRuns } from '@app/shared/html-runs'
import type * as Y from 'yjs'
import { BP_CHART_SIZE, bpChartSource, decodeEntities, findBpCharts } from './bp-chart'
import { CHART_MAX_SHARE, fitPlace } from './fit'
import { type LayoutName, LAYOUTS, SLOT_KIND, type SlotName, type SlotPlace } from './layouts'
import { CHART_LANGUAGE } from './slot'
import { readSlotNodes } from './yjs'

/** 移し替える1枚（型と、欄の名前 → 中身）。型が見せない欄は読まない。 */
export interface LayoutSlideInput {
  layout: LayoutName
  slots: Partial<Record<SlotName, readonly DocNode[]>>
}

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;')

/** 向きを変える字（見える並びを入れ替えて、行き先をごまかせる。render.tsx の `BIDI_CONTROLS` と同じ）。 */
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/

/** URL の読み方（部屋・画面・テストのどこにもある。この包みの tsconfig は DOM の型を読まないので、使う所だけ書く）。 */
type ReadUrl = new (
  s: string,
) => { protocol: string; username: string; password: string; hostname: string; href: string }
const ReadUrl = (globalThis as unknown as { URL: ReadUrl }).URL

/**
 * `<a href>` にしてよい URL。http・https は、今の描き方（render.tsx の `outsideHref`）と同じく、URL として読めて、
 * ユーザー情報（`user@host`・`user:pw@host`）が無く、ホストがあるものだけ。返すのは読んだ後の形（ホストは Punycode）。
 * mailto はそのまま。ほか（向きを変える字を含むものも）は null（リンクの見た目の文字にする）。
 */
export function layoutLinkHref(href: unknown): string | null {
  if (!isSafeUrl(href)) return null
  const clean = linkRenderAttrs(href).href
  if (!clean || BIDI_CONTROLS.test(clean)) return null
  if (/^mailto:/i.test(clean)) return clean
  if (!/^https?:\/\//i.test(clean)) return null
  let url: InstanceType<ReadUrl>
  try {
    url = new ReadUrl(clean)
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname)
    return null
  return url.href
}

const isChart = (n: DocNode) => n.type === 'codeBlock' && n.attrs?.language === CHART_LANGUAGE

/** 節の文字（改行の節は "\n"。render.tsx が文字として描く `textOf` と同じ）。 */
function plain(n: DocNode): string {
  if (typeof n.text === 'string') return n.text
  if (n.type === 'hardBreak') return '\n'
  return (n.content ?? []).map(plain).join('')
}

/** 題・副題の中身を、1つの段落にする（picture.tsx の `oneLine` と同じ。段落の間は空白）。 */
export function oneLineNodes(nodes: readonly DocNode[]): readonly DocNode[] {
  const paras = nodes.filter((n) => n.type === 'paragraph')
  if (nodes.length <= 1 && paras.length === nodes.length) return nodes
  const content: DocNode[] = []
  const texts = (n: DocNode): DocNode[] => (n.type === 'text' ? [n] : (n.content ?? []).flatMap(texts))
  for (const p of nodes) {
    const inner = p.type === 'paragraph' ? (p.content ?? []) : texts(p)
    if (inner.length === 0) continue
    if (content.length > 0) content.push({ type: 'text', text: ' ' })
    content.push(...inner)
  }
  return [{ type: 'paragraph', content }]
}

function markOpen(m: DocMark): [string, string] | null {
  switch (m.type) {
    case 'bold':
      return ['<strong>', '</strong>']
    case 'italic':
      return ['<em>', '</em>']
    case 'code':
      return ['<code>', '</code>']
    case 'link': {
      const href = layoutLinkHref(m.attrs?.href)
      return href ? [`<a href="${escAttr(href)}">`, '</a>'] : ['<span class="bp-l-link">', '</span>']
    }
    default:
      return null
  }
}

/** 段落の中（render.tsx の `inline`。印は、内側から順に包む）。 */
function inline(nodes: readonly DocNode[] | undefined): string {
  let out = ''
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') {
      out += '<br>'
      continue
    }
    if (typeof n.text !== 'string') {
      out += escText(plain(n))
      continue
    }
    let el = escText(n.text)
    for (const m of n.marks ?? []) {
      const tags = markOpen(m)
      if (tags) el = `${tags[0]}${el}${tags[1]}`
    }
    out += el
  }
  return out
}

function chartSize(place: SlotPlace): { w: number; h: number } {
  const s = BP_CHART_SIZE
  const w = Math.min(s.maxW, Math.max(s.minW, Math.round(place.box.w)))
  const h = Math.round(Math.min(place.box.w / 2, place.box.h * CHART_MAX_SHARE))
  return { w, h: Math.min(s.maxH, Math.max(s.minH, h)) }
}

function table(n: DocNode, place: SlotPlace): string {
  const rows = (n.content ?? []).filter((r) => r.type === 'tableRow')
  const isHead = (r: DocNode | undefined) => !!r?.content?.length && r.content.every((c) => c.type === 'tableHeader')
  const head = isHead(rows[0]) ? rows[0] : undefined
  const body = head ? rows.slice(1) : rows
  const cells = (r: DocNode, as: 'th' | 'td') =>
    (r.content ?? [])
      .map((c) => {
        const tag = c.type === 'tableHeader' ? 'th' : as
        return `<${tag}>${blocks(c.content, place)}</${tag}>`
      })
      .join('')
  const thead = head ? `<thead><tr>${cells(head, 'th')}</tr></thead>` : ''
  return `<table>${thead}<tbody>${body.map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody></table>`
}

/** ブロック1つ（render.tsx の `block`）。 */
function block(n: DocNode, place: SlotPlace): string {
  switch (n.type) {
    case 'paragraph':
      return `<p>${inline(n.content)}</p>`
    case 'bulletList':
    case 'orderedList': {
      const tag = n.type === 'bulletList' ? 'ul' : 'ol'
      return `<${tag}>${(n.content ?? []).map((item) => `<li>${blocks(item.content, place)}</li>`).join('')}</${tag}>`
    }
    case 'table':
      return table(n, place)
    case 'codeBlock': {
      if (isChart(n)) {
        const { w, h } = chartSize(place)
        return `<bp-chart w="${w}" h="${h}">${escText(plain(n))}</bp-chart>`
      }
      return `<pre class="bp-l-code"><code>${escText(plain(n))}</code></pre>`
    }
    default:
      return `<p>${escText(plain(n))}</p>`
  }
}

function blocks(nodes: readonly DocNode[] | undefined, place: SlotPlace): string {
  return (nodes ?? []).map((n) => block(n, place)).join('')
}

/** 画像の欄の中身（画像1つ）。描ける添付の ID が無ければ null（render.tsx の `imageOf`）。 */
function imageOf(nodes: readonly DocNode[]): { attachment: string; alt: string } | null {
  const img = nodes.find((n) => n.type === 'image')
  const id = img?.attrs?.attachment
  if (!isAttachmentId(id)) return null
  const alt = img?.attrs?.alt
  return { attachment: id, alt: typeof alt === 'string' ? alt : '' }
}

/** 文字の欄が空か（節が無い、または見える文字の無い段落だけ。空白・改行の節だけの段落も空）。 */
const emptyText = (nodes: readonly DocNode[]) => nodes.every((n) => n.type === 'paragraph' && !plain(n).trim())

/** 型が見せる欄ごとの、描く中身（1行の欄はつないだもの）。 */
function shownSlots(input: LayoutSlideInput): { place: SlotPlace; nodes: readonly DocNode[] }[] {
  return LAYOUTS[input.layout].slots.map((place) => {
    const raw = input.slots[place.slot] ?? []
    return { place, nodes: SLOT_KIND[place.slot] === 'line' ? oneLineNodes(raw) : raw }
  })
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`

function boxStyle(place: SlotPlace, fontSize: number | null): string {
  const { x, y, w, h } = place.box
  let s = `position:absolute;left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)}`
  if (fontSize !== null) {
    s += `;font-size:${px(fontSize)};line-height:${place.lineHeight}`
    if (place.bold) s += ';font-weight:700'
    s += `;text-align:${place.align}`
  }
  return s
}

/**
 * 型のスライド1枚を、HTML のスライドのソースにする（5.5 の 3）。見た目は今の描き方のまま。欄の中の決まりは `LAYOUT_CSS`
 * （`deck:css` に `withLayoutCss` で足す）。見せる欄が全部空なら、空の文字。
 */
export function layoutToHtml(input: LayoutSlideInput): string {
  let out = ''
  for (const { place, nodes } of shownSlots(input)) {
    const kind = SLOT_KIND[place.slot]
    const cls = `bp-l-box bp-l-${place.slot}`
    if (kind === 'image') {
      const img = imageOf(nodes)
      if (!img) continue
      out +=
        `<div class="${cls}" style="${boxStyle(place, null)}">` +
        `<img class="bp-l-img" src="attachment:${escAttr(img.attachment)}" alt="${escAttr(img.alt)}"></div>`
      continue
    }
    if (emptyText(nodes)) continue
    const style = boxStyle(place, fitPlace(place, nodes).fontSize)
    if (kind === 'line') {
      // 1つの段落（oneLineNodes）の中を、要素の中に直に書く。
      const tag = place.slot === 'title' ? 'h1' : 'p'
      const inner = nodes.map((n) => (n.type === 'paragraph' ? inline(n.content) : escText(plain(n)))).join('')
      out += `<${tag} class="${cls}" style="${style}">${inner}</${tag}>`
      continue
    }
    out += `<div class="${cls}" style="${style}">${blocks(nodes, place)}</div>`
  }
  return out
}

/** 部屋の文書の型のスライド1枚を移し替える（`layoutToHtml` に、型が見せる欄の中身を渡す）。 */
export function layoutSlideToHtml(doc: Y.Doc, slide: { id: string; layout: LayoutName }): string {
  const slots: Partial<Record<SlotName, readonly DocNode[]>> = {}
  for (const place of LAYOUTS[slide.layout].slots) slots[place.slot] = readSlotNodes(doc, slide.id, place.slot)
  return layoutToHtml({ layout: slide.layout, slots })
}

// ---- 変える前に確かめる（5.5 の 4）----

export type LayoutHtmlMismatch = 'text' | 'undecodable' | 'charts' | 'images'

export interface LayoutHtmlCompare {
  ok: boolean
  problems: LayoutHtmlMismatch[]
  /** 比べた文字（欄ごとに「欄の名前 + タブ + 文字」。空白はならした後。知らせには入れない。テストと調べもの用）。 */
  expected: string[]
  actual: string[]
}

/** 空白を1つにならし、前後を除く。 */
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 欄の中の、比べる文字（グラフの文と改行の節は除く。1行の欄はつないだ後）。 */
function slotText(nodes: readonly DocNode[]): string {
  const walk = (n: DocNode): string => {
    if (isChart(n) || n.type === 'hardBreak') return ''
    if (typeof n.text === 'string') return n.text
    return (n.content ?? []).map(walk).join('')
  }
  return nodes.map(walk).join('')
}

function chartsOf(nodes: readonly DocNode[], into: string[]) {
  for (const n of nodes) {
    if (isChart(n)) into.push(plain(n))
    else if (n.content) chartsOf(n.content, into)
  }
}

/** HTML の `<img>` の添付の ID と代替の文字（読む順）。 */
function htmlImages(html: string): string[] {
  const out: string[] = []
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1] ?? ''
    const src = /\ssrc\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
    const alt = /\salt\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
    out.push(`${decodeEntities(src ?? '')}|${decodeEntities(alt ?? '')}`)
  }
  return out
}

/** HTML の文字を、欄の箱（`bp-l-box bp-l-<欄>` の開きタグ）ごとに分ける。最初の箱より前の文字は `?` の欄。 */
function htmlSlotTexts(html: string): { texts: string[]; undecodable: boolean } {
  const starts = [...html.matchAll(/<[a-z0-9]+\s[^>]*\bclass="bp-l-box bp-l-([a-z0-9]+)"/gi)].map((m) => ({
    at: m.index ?? 0,
    slot: m[1] ?? '?',
  }))
  const parts = new Map<number, string>()
  let undecodable = false
  for (const r of htmlRuns(html)) {
    if (r.foreign) continue
    if (r.text === null) undecodable = true
    let box = -1
    for (let b = 0; b < starts.length && starts[b]!.at <= r.start; b++) box = b
    parts.set(box, (parts.get(box) ?? '') + (r.text ?? ''))
  }
  const texts: string[] = []
  const before = tidy(parts.get(-1) ?? '')
  if (before) texts.push(`?\t${before}`)
  starts.forEach((s, b) => {
    const t = tidy(parts.get(b) ?? '')
    if (t) texts.push(`${s.slot}\t${t}`)
  })
  return { texts, undecodable }
}

/**
 * 変える前の欄の中身と、変えた後の HTML を比べる（5.5 の 4）。見えている欄ごとの文字（空白はならす）・グラフの文・
 * 画像の添付と代替の文字が、全部同じなら `ok`。
 */
export function compareLayoutHtml(input: LayoutSlideInput, html: string): LayoutHtmlCompare {
  const problems: LayoutHtmlMismatch[] = []
  const shown = shownSlots(input)
  const expected: string[] = []
  for (const { place, nodes } of shown) {
    if (SLOT_KIND[place.slot] === 'image') continue
    const t = tidy(slotText(nodes))
    if (t) expected.push(`${place.slot}\t${t}`)
  }
  const { texts: actual, undecodable } = htmlSlotTexts(html)
  if (undecodable) problems.push('undecodable')
  if (JSON.stringify(actual) !== JSON.stringify(expected)) problems.push('text')

  const wantCharts: string[] = []
  for (const { place, nodes } of shown) if (SLOT_KIND[place.slot] !== 'image') chartsOf(nodes, wantCharts)
  const gotCharts = findBpCharts(html).map((b) => (b.closed ? bpChartSource(b.body) : '\u0000'))
  if (JSON.stringify(wantCharts) !== JSON.stringify(gotCharts)) problems.push('charts')

  const wantImages: string[] = []
  for (const { place, nodes } of shown) {
    if (SLOT_KIND[place.slot] !== 'image') continue
    const img = imageOf(nodes)
    if (img) wantImages.push(`attachment:${img.attachment}|${img.alt}`)
  }
  if (JSON.stringify(wantImages) !== JSON.stringify(htmlImages(html))) problems.push('images')

  return { ok: problems.length === 0, problems, expected, actual }
}
