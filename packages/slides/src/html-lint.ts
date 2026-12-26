// 書いた直後の知らせ（TJ-6。SPEC_slides_ext_v03 7.6）。HTML のスライドのソースを文字として読んで、崩れやすい所を数える。
// サーバーでも動く（DOM を使わない。描かないので、はみ出しそのものは分からない）。どれも断らず、答えに並べる。
//
// - `small_text`: 18 px 未満の文字の大きさ（`font-size`・`font` の略記。px・pt・rem だけ。em と % は親によるので見ない）。
//   style 属性・`<style>`・デッキの共通の CSS を見る。`<svg>` の中は viewBox で拡大されうるので見ない。
// - `outside`: position が absolute か fixed の要素の、インラインの `left`・`top`・`width`・`height`（px）が、枠（1280×720）の
//   縁をまたぐ（absolute の親が relative なら親からの座標なので、ずれることがある）。全部が外にある形
//   （`left: -2000px` で隠す・`top: 720px` など）は、わざと隠したものとして見逃す。
// - `too_much_text`: 1枚の見える文字（空白を除く）が多い（仮: 400 字）。`<style>`・`<script>`・`<bp-chart>` の中は数えない。
// - `duplicate_style`: 1つの開きタグに `style` が2つ以上（HTML は最初の1つだけを使うので、後ろの直しが効かない）。

import { SLIDE_HEIGHT, SLIDE_WIDTH } from './limits'

/** これより小さい文字を知らせる（px）。 */
export const MIN_TEXT_PX = 18
/** 1枚の見える文字（空白を除く）がこれを越えたら知らせる（仮）。 */
export const MAX_SLIDE_TEXT_CHARS = 400
/** 知らせに添える例の数。 */
const MAX_SAMPLES = 5
const SAMPLE_CHARS = 80

export type HtmlLintKind = 'small_text' | 'outside' | 'too_much_text' | 'duplicate_style'

export type HtmlLintIssue =
  | { kind: 'small_text'; count: number; samples: string[] }
  | { kind: 'outside'; count: number; samples: string[] }
  | { kind: 'too_much_text'; chars: number; max: number }
  | { kind: 'duplicate_style'; count: number }

/** 生の文字として読む要素（中のタグを見ない）。 */
const RAW_TEXT = new Set(['style', 'script', 'textarea', 'title', 'bp-chart', 'xmp', 'noscript'])

interface Tag {
  name: string
  attrs: { name: string; value: string }[]
  /** `<svg>` の中（viewBox で拡大・縮小されうるので、文字の大きさを見ない）。 */
  inSvg: boolean
}

/** 生の文字の要素の閉じタグを探す正規表現（大文字・小文字を区別しない。`lastIndex` から探す）。 */
const RAW_CLOSE = new Map([...RAW_TEXT].map((name) => [name, new RegExp(`</${name}`, 'gi')]))

interface Walk {
  tags: Tag[]
  /** `<style>` の中身。 */
  styles: string[]
  /** 見える文字（タグの外。生の文字の要素の中を除く）。 */
  text: string
}

/** HTML を軽く歩く（注釈と生の文字の要素を飛ばし、開きタグの属性を読む）。 */
function walk(html: string): Walk {
  const tags: Tag[] = []
  const styles: string[] = []
  let text = ''
  let i = 0
  let svg = 0
  const n = html.length
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      text += html.slice(i)
      break
    }
    text += html.slice(i, lt)
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? n : end + 3
      continue
    }
    const m = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(lt, lt + 64))
    if (!m) {
      // 閉じタグ・`<!DOCTYPE`・`<?` は飛ばす。ただの `<` は文字。
      if (/^<[/!?]/.test(html.slice(lt, lt + 2))) {
        if (svg > 0 && /^<\/svg[\s>/]/i.test(html.slice(lt, lt + 6))) svg--
        const end = html.indexOf('>', lt)
        i = end < 0 ? n : end + 1
      } else {
        text += '<'
        i = lt + 1
      }
      continue
    }
    const name = (m[1] as string).toLowerCase()
    const read = readAttrs(html, lt + m[0].length)
    tags.push({ name, attrs: read.attrs, inSvg: svg > 0 || name === 'svg' })
    i = read.end
    if (name === 'svg' && !read.selfClosed) svg++
    const closeRe = RAW_CLOSE.get(name)
    if (closeRe && !read.selfClosed) {
      // 毎回 toLowerCase で写すと、要素の数とソースの長さの掛け算の時間がかかる（レビュー TJ-6 1回め）。
      closeRe.lastIndex = i
      const close = closeRe.exec(html)?.index ?? -1
      const body = html.slice(i, close < 0 ? n : close)
      if (name === 'style') styles.push(body)
      if (close < 0) break
      const gt = html.indexOf('>', close)
      i = gt < 0 ? n : gt + 1
    }
  }
  return { tags, styles, text }
}

/** 開きタグの属性を読む（引用符の中の `>` を飛ばす）。`end` は `>` の次。 */
function readAttrs(html: string, from: number): { attrs: Tag['attrs']; end: number; selfClosed: boolean } {
  const attrs: Tag['attrs'] = []
  let i = from
  const n = html.length
  let selfClosed = false
  while (i < n) {
    while (i < n && /[\s/]/.test(html[i] as string)) {
      if (html[i] === '/') selfClosed = true
      i++
    }
    if (i >= n) break
    if (html[i] === '>') return { attrs, end: i + 1, selfClosed }
    selfClosed = false
    const start = i
    while (i < n && !/[\s/>=]/.test(html[i] as string)) i++
    const name = html.slice(start, i).toLowerCase()
    while (i < n && /\s/.test(html[i] as string)) i++
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < n && /\s/.test(html[i] as string)) i++
      const q = html[i]
      if (q === '"' || q === "'") {
        const end = html.indexOf(q, i + 1)
        value = html.slice(i + 1, end < 0 ? n : end)
        i = end < 0 ? n : end + 1
      } else {
        const s = i
        while (i < n && !/[\s>]/.test(html[i] as string)) i++
        value = html.slice(s, i)
      }
    }
    if (name) attrs.push({ name, value })
  }
  return { attrs, end: n, selfClosed }
}

const decode = (s: string) =>
  s
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')

const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?(\*\/|$)/g, '')

/** 長さを px に直す（px・pt・rem・単位なしの 0。ほかは null）。 */
function toPx(num: string, unit: string | undefined): number | null {
  const v = Number(num)
  if (!Number.isFinite(v)) return null
  const u = (unit ?? '').toLowerCase()
  if (u === 'px') return v
  if (u === 'pt') return (v * 4) / 3
  if (u === 'rem') return v * 16
  if (u === '' && v === 0) return 0
  return null
}

const sample = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > SAMPLE_CHARS ? `${t.slice(0, SAMPLE_CHARS - 1)}…` : t
}

/** CSS の文字（宣言の並びでも、規則の並びでもよい）の中の、小さすぎる文字の大きさ。 */
export function smallFontSizes(css: string): string[] {
  const out: string[] = []
  const text = stripCssComments(css)
  const size = /(?:^|[;{\s])font-size\s*:\s*(-?[\d.]+)\s*(px|pt|rem)?\b[^;}]*/gi
  for (let m = size.exec(text); m; m = size.exec(text)) {
    const px = toPx(m[1] as string, m[2])
    if (px !== null && px > 0 && px < MIN_TEXT_PX) out.push(sample(m[0].replace(/^[;{\s]/, '')))
  }
  // 略記 `font: [style] [weight] SIZE[/line-height] family`。
  const font = /(?:^|[;{\s])font\s*:\s*([^;}]*)/gi
  for (let m = font.exec(text); m; m = font.exec(text)) {
    const s = /(?:^|\s)([\d.]+)(px|pt|rem)(?=\s|\/|$)/i.exec(m[1] as string)
    if (!s) continue
    const px = toPx(s[1] as string, s[2])
    if (px !== null && px > 0 && px < MIN_TEXT_PX) out.push(sample(m[0].replace(/^[;{\s]/, '')))
  }
  return out
}

/** インラインの style の宣言を読む（後に書いた方が勝つ）。 */
function declarations(style: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of stripCssComments(style).split(';')) {
    const c = part.indexOf(':')
    if (c < 0) continue
    const key = part.slice(0, c).trim().toLowerCase()
    const value = part
      .slice(c + 1)
      .replace(/!important/i, '')
      .trim()
    if (key) out.set(key, value)
  }
  return out
}

function pxOf(value: string | undefined): number | null {
  if (value === undefined) return null
  const m = /^(-?[\d.]+)(px)?$/i.exec(value.trim())
  if (!m) return null
  if (!m[2] && Number(m[1]) !== 0) return null
  const v = Number(m[1])
  return Number.isFinite(v) ? v : null
}

/** 1つの軸で、縁をまたぐか（全部が外にある形は見逃す）。 */
function crosses(start: number | null, size: number | null, limit: number): boolean {
  if (size !== null && size > limit) return true
  if (start === null) return false
  if (start < 0) {
    // 全部が外（左・上へ隠す）なら見逃す。大きさが分からなければ、枠の大きさを越えて外へ出した形だけ見逃す。
    return size !== null ? start + size > 0 : start > -limit
  }
  if (start >= limit) return false
  return size !== null && start + size > limit
}

/** インラインの style が枠の縁をまたぐか。 */
export function inlineOutside(style: string): boolean {
  const d = declarations(style)
  const left = pxOf(d.get('left'))
  const top = pxOf(d.get('top'))
  const width = pxOf(d.get('width'))
  const height = pxOf(d.get('height'))
  return crosses(left, width, SLIDE_WIDTH) || crosses(top, height, SLIDE_HEIGHT)
}

/** 見える文字の数（空白を除く。参照は1字に数える）。 */
export function visibleChars(html: string): number {
  return walk(html)
    .text.replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, 'x')
    .replace(/\s+/g, '').length
}

/**
 * HTML のスライド1枚のソースを読み、知らせを返す（無ければ空）。デッキの共通の CSS は `lintDeckCss` で別に見る。
 */
export function lintSlideHtml(html: string): HtmlLintIssue[] {
  const w = walk(html)
  const issues: HtmlLintIssue[] = []
  const small: string[] = []
  const outside: string[] = []
  let duplicate = 0
  for (const t of w.tags) {
    let styles = 0
    for (const a of t.attrs) {
      if (a.name === 'style') {
        styles++
        if (styles > 1) continue
        const css = decode(a.value)
        if (!t.inSvg) small.push(...smallFontSizes(css))
        // 位置を持つ（absolute・fixed）要素だけ。static・relative の left・top は縁からの座標ではない。
        if (/position\s*:\s*(absolute|fixed)\b/i.test(css) && inlineOutside(css))
          outside.push(`<${t.name} style="${sample(css)}">`)
      } else if (a.name === 'font-size' && !t.inSvg) {
        const m = /^\s*(-?[\d.]+)\s*(px|pt|rem)?\s*$/i.exec(a.value)
        if (!m) continue
        const px = m[2] ? toPx(m[1] as string, m[2]) : Number(m[1])
        if (px !== null && px > 0 && px < MIN_TEXT_PX) small.push(`<${t.name} font-size="${sample(a.value)}">`)
      }
    }
    if (styles > 1) duplicate++
  }
  for (const s of w.styles) small.push(...smallFontSizes(s))
  if (small.length) issues.push({ kind: 'small_text', count: small.length, samples: small.slice(0, MAX_SAMPLES) })
  if (outside.length) issues.push({ kind: 'outside', count: outside.length, samples: outside.slice(0, MAX_SAMPLES) })
  const chars = w.text.replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, 'x').replace(/\s+/g, '').length
  if (chars > MAX_SLIDE_TEXT_CHARS) issues.push({ kind: 'too_much_text', chars, max: MAX_SLIDE_TEXT_CHARS })
  if (duplicate) issues.push({ kind: 'duplicate_style', count: duplicate })
  return issues
}

/** デッキの共通の CSS を読み、知らせを返す（今は `small_text` だけ）。 */
export function lintDeckCss(css: string): HtmlLintIssue[] {
  const small = smallFontSizes(css)
  return small.length ? [{ kind: 'small_text', count: small.length, samples: small.slice(0, MAX_SAMPLES) }] : []
}
