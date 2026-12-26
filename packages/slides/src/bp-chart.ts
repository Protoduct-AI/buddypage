// HTML のスライドのグラフの塊 `<bp-chart>`（TJ-3。SPEC_slides_ext_v03 7.3・5.3・9.4）。サーバーでも動く（DOM を使わない）。
//
//   <bp-chart w="720" h="380" highlight="12月" values="on">
//   type: bar
//   | 月 | 売上 |
//   ...
//   </bp-chart>
//
// - 中身は TQ-10 のグラフの文のまま（`parseChart`。決まりは変えない）。足すのはタグの属性だけ。
// - ソースには塊のまま置く。描く時に、本体が `renderBpCharts` で写しの中身を SVG と入れ替えて枠へ渡す（スクリプト無し）。
// - 道具（サーバー）は `bpChartProblems` で確かめ、新しく描けなくなる塊を `chart_invalid` で断る。部屋は数の上限だけ見る
//   （人は1字ずつ打つので、打っている途中の塊を断らない。描けない塊は、画面がその場所に文のまま見せる）。
//
// 塊を探す歩きは、HTML の読み方に合わせて、注釈・`<script>` などの生の文字・`<svg>`・`<math>` の中を飛ばす。
// `<bp-chart>` の中は、閉じタグまで生の文字として読む（中の `<` もグラフの文の字。HTML の参照は解く）。

import { CHART_SIZE, type ChartData, type ChartTheme, type ChartWords, chartSvg, parseChart } from '@app/editor'
import { isHexColor, relativeLuminance, type ThemeColors } from './theme'

/** 1枚に置ける `<bp-chart>` の数（5.3。仮）。 */
export const MAX_BP_CHARTS = 8

/** 大きさを書かなかった時の大きさ（px）。 */
export const BP_CHART_DEFAULT_SIZE = { w: 640, h: 360 } as const

/** 大きさの範囲（5.3: 80〜1,280 × 60〜720）。 */
export const BP_CHART_SIZE = {
  minW: CHART_SIZE.minWidth,
  maxW: CHART_SIZE.maxWidth,
  minH: CHART_SIZE.minHeight,
  maxH: CHART_SIZE.maxHeight,
} as const

/** `highlight` の長さ（字）。 */
export const MAX_BP_CHART_HIGHLIGHT = 80

/** ソースの中の塊1つ（位置は UTF-16 の位置）。 */
export interface BpChartBlock {
  /** `<bp-chart` の `<`。 */
  start: number
  /** 開きタグの `>` の次。 */
  bodyStart: number
  /** 中身の終わり（閉じタグの `<`。閉じていなければソースの終わり）。 */
  bodyEnd: number
  /** 閉じタグの `>` の次（閉じていなければソースの終わり）。 */
  end: number
  closed: boolean
  /** 属性（名前は小文字。値は参照を解いたもの。同じ名前は最初のもの＝HTML と同じ）。 */
  attrs: Record<string, string>
  /** 中身（生の文字）。 */
  body: string
}

/** 描けない理由。`chart` は `parseChart` の理由（`empty`・`no_numbers`・`too_large`・`unknown_type`）。 */
export type BpChartFailure = 'unclosed' | 'chart' | 'size' | 'highlight' | 'values'

export interface BpChartRead {
  chart: ChartData
  w: number
  h: number
  highlight: string | null
  values: boolean
}

export type BpChartParse = ({ ok: true } & BpChartRead) | { ok: false; failure: BpChartFailure; detail: string }

const RAW_TEXT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
])
const FOREIGN = new Set(['svg', 'math'])
const HAS_CHART = /<bp-chart/i
const TAG_NAME = /^[A-Za-z][^\s/>]*/
const ATTR = /[\s/]*([^\s"'>/=][^\s"'>/=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** HTML の参照を解く（よく使うものと数の参照だけ。知らない名前はそのまま）。 */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);/g, (all, ref: string) => {
    if (ref[0] === '#') {
      const n = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10)
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�'
    }
    return NAMED[ref] ?? all
  })
}

/** 開きタグを読む（`at` は `<`）。名前・属性・タグの終わり（`>` の次）。読めなければ null。 */
function readOpenTag(src: string, at: number): { name: string; attrs: Record<string, string>; end: number } | null {
  const m = TAG_NAME.exec(src.slice(at + 1, at + 65))
  if (!m) return null
  const name = m[0].toLowerCase()
  const attrs: Record<string, string> = {}
  let i = at + 1 + m[0].length
  for (;;) {
    while (i < src.length && /[\s/]/.test(src[i] as string)) i++
    if (i >= src.length) return { name, attrs, end: src.length }
    if (src[i] === '>') return { name, attrs, end: i + 1 }
    ATTR.lastIndex = i
    const a = ATTR.exec(src)
    if (!a || a[0].length === 0) {
      i++
      continue
    }
    const key = (a[1] as string).toLowerCase()
    if (!Object.hasOwn(attrs, key)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
    i = ATTR.lastIndex
  }
}

const closeRes = new Map<string, RegExp>()
const openRes = new Map<string, RegExp>()
const cached = (m: Map<string, RegExp>, key: string, make: () => RegExp) => {
  let r = m.get(key)
  if (!r) {
    r = make()
    m.set(key, r)
  }
  return r
}

/**
 * `</name` を探す（大小を問わず、後ろが空白・`/`・`>`・終わりのもの）。無ければ -1。
 * 大小は正規表現の `i` で見る（`toLowerCase` は字の数が変わる字があり、位置がずれるため。1回の歩きで全体を何度も写さない）。
 */
function findClose(src: string, name: string, from: number): number {
  const re = cached(closeRes, name, () => new RegExp(`</${name}(?=[\\s/>]|$)`, 'gi'))
  re.lastIndex = from
  const m = re.exec(src)
  return m ? m.index : -1
}

/** 入れ子を数えて、外の要素の閉じタグを探す（`<svg>` の中の `<svg>`）。無ければ -1。 */
function findForeignClose(src: string, name: string, from: number): number {
  const re = cached(openRes, name, () => new RegExp(`<(/?)${name}(?=[\\s/>]|$)`, 'gi'))
  re.lastIndex = from
  let depth = 1
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[1] === '/') {
      depth--
      if (depth === 0) return m.index
    } else {
      const at = m.index
      const tag = readOpenTag(src, at)
      if (tag && !/\/\s*>$/.test(src.slice(at, tag.end))) depth++
      re.lastIndex = Math.max(re.lastIndex, tag?.end ?? at + 1)
    }
  }
  return -1
}

/** ソースの中の `<bp-chart>` を、前から順に全部探す。 */
export function findBpCharts(src: string): BpChartBlock[] {
  const out: BpChartBlock[] = []
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) break
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4)
      i = e < 0 ? src.length : e + 3
      continue
    }
    const c = src[lt + 1]
    if (c === '!' || c === '?' || c === '/') {
      const e = src.indexOf('>', lt + 1)
      i = e < 0 ? src.length : e + 1
      continue
    }
    const tag = readOpenTag(src, lt)
    if (!tag) {
      i = lt + 1
      continue
    }
    if (tag.name === 'bp-chart') {
      const close = findClose(src, 'bp-chart', tag.end)
      const closed = close >= 0
      const bodyEnd = closed ? close : src.length
      const gt = closed ? src.indexOf('>', close) : -1
      const end = closed ? (gt < 0 ? src.length : gt + 1) : src.length
      out.push({
        start: lt,
        bodyStart: tag.end,
        bodyEnd,
        end,
        closed,
        attrs: tag.attrs,
        body: src.slice(tag.end, bodyEnd),
      })
      i = end
      continue
    }
    if (RAW_TEXT.has(tag.name)) {
      const close = findClose(src, tag.name, tag.end)
      i = close < 0 ? src.length : close
      continue
    }
    if (FOREIGN.has(tag.name) && !/\/\s*>$/.test(src.slice(lt, tag.end))) {
      const close = findForeignClose(src, tag.name, tag.end)
      i = close < 0 ? src.length : close
      continue
    }
    i = tag.end
  }
  return out
}

/** 中身をグラフの文にする（注釈を除き、参照を解く）。 */
export function bpChartSource(body: string): string {
  return decodeEntities(body.replace(/<!--[\s\S]*?(?:-->|$)/g, ''))
}

const NUMBER = /^\s*(\d{1,5}(?:\.\d+)?)\s*(?:px)?\s*$/i

function readSize(v: string | undefined, fallback: number, min: number, max: number): number | null {
  if (v === undefined) return fallback
  const m = NUMBER.exec(v)
  if (!m) return null
  const n = Math.round(Number(m[1]))
  return n >= min && n <= max ? n : null
}

/** 塊1つを読む（中身と属性）。 */
export function readBpChart(block: BpChartBlock): BpChartParse {
  if (!block.closed) return { ok: false, failure: 'unclosed', detail: 'the <bp-chart> has no closing </bp-chart>' }
  const p = parseChart(bpChartSource(block.body))
  if (!p.ok) return { ok: false, failure: 'chart', detail: p.reason }
  const s = BP_CHART_SIZE
  const w = readSize(block.attrs.w, BP_CHART_DEFAULT_SIZE.w, s.minW, s.maxW)
  const h = readSize(block.attrs.h, BP_CHART_DEFAULT_SIZE.h, s.minH, s.maxH)
  if (w === null || h === null)
    return {
      ok: false,
      failure: 'size',
      detail: `w must be a number of pixels (rounded) from ${s.minW} to ${s.maxW} and h from ${s.minH} to ${s.maxH}`,
    }
  const hl = block.attrs.highlight?.trim() ?? ''
  if (hl.length > MAX_BP_CHART_HIGHLIGHT || (hl !== '' && !p.chart.categories.includes(hl)))
    return { ok: false, failure: 'highlight', detail: 'highlight must be one of the row names of the chart' }
  const v = block.attrs.values?.trim().toLowerCase()
  let values: boolean
  if (v === undefined || v === 'off' || v === 'false') values = false
  else if (v === '' || v === 'on' || v === 'true' || v === 'values') values = true
  else return { ok: false, failure: 'values', detail: 'values must be "on" or "off"' }
  return { ok: true, chart: p.chart, w, h, highlight: hl === '' ? null : hl, values }
}

export interface BpChartProblem {
  /** そのソースで何番目の塊か（0から）。 */
  index: number
  failure: BpChartFailure | 'too_many'
  detail: string
  /** 塊のソース（前と後で同じ塊かを見分ける）。 */
  raw: string
}

/** ソースの塊を全部確かめる。数が上限を越えたら、`too_many` を1つ足す。 */
export function bpChartProblems(src: string): { count: number; problems: BpChartProblem[] } {
  if (!HAS_CHART.test(src)) return { count: 0, problems: [] }
  const blocks = findBpCharts(src)
  const problems: BpChartProblem[] = []
  blocks.forEach((b, index) => {
    const r = readBpChart(b)
    if (!r.ok) problems.push({ index, failure: r.failure, detail: r.detail, raw: src.slice(b.start, b.end) })
  })
  if (blocks.length > MAX_BP_CHARTS)
    problems.push({
      index: MAX_BP_CHARTS,
      failure: 'too_many',
      detail: `a slide may hold up to ${MAX_BP_CHARTS} <bp-chart> blocks`,
      raw: '',
    })
  return { count: blocks.length, problems }
}

/** `<bp-chart>` の数（部屋の上限。速く数える）。 */
export function countBpCharts(src: string): number {
  return HAS_CHART.test(src) ? findBpCharts(src).length : 0
}

/** グラフに渡す色（テーマから。決まった値）。 */
export interface BpChartInk {
  theme: ChartTheme
  text: string
  muted: string
  grid: string
  bg: string
  accent: string
}

function mix(a: string, b: string, t: number): string {
  const pa = Number.parseInt(a.slice(1), 16)
  const pb = Number.parseInt(b.slice(1), 16)
  const ch = (shift: number) => {
    const x = (pa >> shift) & 255
    const y = (pb >> shift) & 255
    return Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(16)}${ch(8)}${ch(0)}`
}

/** テーマの色から、グラフの色を作る（地が暗ければ、系列は暗い地のパレット）。形の合わない色は既定の色へ。 */
export function bpChartInk(colors: Partial<ThemeColors>): BpChartInk {
  const hex = (v: unknown, fallback: string) =>
    typeof v === 'string' && isHexColor(v.toLowerCase()) ? v.toLowerCase() : fallback
  const bg = hex(colors.bg, '#ffffff')
  const dark = relativeLuminance(bg) < 0.18
  const text = hex(colors.text, dark ? '#f2f2f2' : '#0d0d0d')
  const muted = hex(colors.muted, dark ? '#a3a3a3' : '#666666')
  const accent = hex(colors.accent, text)
  return { theme: dark ? 'dark' : 'light', text, muted, bg, accent, grid: mix(bg, muted, 0.3) }
}

/** 描けない時に見せる言葉（画面の言葉で渡す）。 */
export interface BpChartRenderWords extends Partial<ChartWords> {
  /** 例「グラフを描けません」。 */
  cannotDraw: string
}

const escHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 1つの塊の中身にする HTML（SVG か、描けない知らせ）。 */
export function bpChartInner(block: BpChartBlock, index: number, ink: BpChartInk, words: BpChartRenderWords): string {
  const r = readBpChart(block)
  const chartWords: ChartWords | undefined =
    words.typeName && words.noValue !== undefined ? { typeName: words.typeName, noValue: words.noValue } : undefined
  if (r.ok) {
    return chartSvg(r.chart, ink.theme, chartWords, {
      size: { width: r.w, height: r.h },
      ink: { text: ink.text, muted: ink.muted, grid: ink.grid, bg: ink.bg, accent: ink.accent },
      ...(r.highlight !== null ? { highlight: r.highlight } : {}),
      values: r.values,
      idPrefix: `bpc${index}-`,
    }).svg
  }
  // 描けない時: その場所に「描けません」と、文をそのまま文字で（9.4）。大きさは書いた値（読めなければ既定）。
  const s = BP_CHART_SIZE
  const w = readSize(block.attrs.w, BP_CHART_DEFAULT_SIZE.w, s.minW, s.maxW) ?? BP_CHART_DEFAULT_SIZE.w
  const h = readSize(block.attrs.h, BP_CHART_DEFAULT_SIZE.h, s.minH, s.maxH) ?? BP_CHART_DEFAULT_SIZE.h
  return (
    `<div style="box-sizing:border-box;width:${w}px;height:${h}px;overflow:hidden;padding:12px;` +
    `border:2px dashed ${ink.muted};color:${ink.text};background:${ink.bg};font-size:16px;line-height:1.4">` +
    `<div style="font-weight:600;margin-bottom:8px">${escHtml(words.cannotDraw)}</div>` +
    `<pre style="margin:0;white-space:pre-wrap;word-break:break-all;font-size:14px;color:${ink.muted}">` +
    `${escHtml(bpChartSource(block.body).trim())}</pre></div>`
  )
}

/**
 * 写しの `<bp-chart>` の中身を、描いた SVG と入れ替える（開きタグはそのまま。`style` や位置はソースのまま効く）。
 * 閉じていない塊は、閉じタグを足す。塊が無ければ、同じ文字を返す。上限を越えた分は描かない（中身を空にする）。
 */
export function renderBpCharts(src: string, ink: BpChartInk, words: BpChartRenderWords): string {
  if (!HAS_CHART.test(src)) return src
  const blocks = findBpCharts(src)
  if (blocks.length === 0) return src
  let out = ''
  let at = 0
  blocks.forEach((b, i) => {
    out += src.slice(at, b.bodyStart)
    out += i < MAX_BP_CHARTS ? bpChartInner(b, i, ink, words) : ''
    out += b.closed ? src.slice(b.bodyEnd, b.end) : '</bp-chart>'
    at = b.end
  })
  return out + src.slice(at)
}
