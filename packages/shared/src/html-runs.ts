// HTML のスライドのソースを、文字の切れ目で読む（SPEC_slides_ext_v01 4.3 の 1、5.4、7.4。TG-1）。
//
// **木を作らない。HTML として解釈・実行しない。** タグ・コメント・`<style>`・`<script>` などを読み分け、タグの外の文字の並び
// （文字の区間）ごとに、ソースの中の位置を返す。部屋・道具（サーバー）と画面のどちらでも動く（DOM を使わない）。
//
// 使い道:
//   - 枠へ渡す写しに、直せる区間の印（`<!--bp:<描きの番号>:<区間>-->`）を付ける（`annotateRuns`。保存するソースには入れない）。
//   - 枠の中で直した文字を、ソースのその区間に書き戻す差（`runTextEdit`）。書き戻しは「前の文字」がソースの区間の文字と
//     同じときだけ（読み違い・同時の直しでソースを壊さないため）。区間の追い方（Yjs の相対位置）は画面の仕事（TG-6。TG-0 の D1）。
//   - 題（`slideHtmlTitle`）と、先頭の文字の行（一覧の下見。`slideHtmlLines`）。
//   - 書いた直後の知らせ（`scanSlideHtml`: スクリプトの数、外の読み込み、添付の ID、文字が無い）。
//
// 歩き（タグ・注釈・生の文字の読み分け）は html-tags.ts の `walkHtml` を、開きタグの印・書き戻しと共有する（TJ-1）。
// `<bp-chart>` の中（グラフの文）は文字の区間にしない（その場では直さない。直すのは板のグラフの欄か AI。TJ-1）。
//
// 読み方は HTML の決まりの近似（TG-0 で、見本 10 枚と崩れた形 18 本を3つのエンジンの DOM と照らした。読み違いは、全部
// 「前の文字」の確かめで止まった）。近似なので、**ここで出す数・題・行は、守りには使わない**（守りは枠の CSP と sandbox）。

import { closeOf, type HtmlTag, type MarkedTag, markTags, walkHtml } from './html-tags'

export interface HtmlRun {
  /** ソースの中の位置（UTF-16 の単位）。[start, end) */
  start: number
  end: number
  /** ソースのとおりの文字（文字の参照を含む）。 */
  raw: string
  /** 文字の参照を解いた文字（CR LF・CR は LF）。解けない参照があれば null（その区間は、その場では直せない）。 */
  text: string | null
  /** `svg`・`math` の中（その場では直せない）。 */
  foreign: boolean
  /** 空の区間（`htmlRuns(src, { empty: true })` だけが付ける。SPEC_slides_ext_v03 8.5 の 3。TJ-9a）。 */
  empty?: true
}

/** 中が空の時に、空の区間を付ける要素（8.5 の 3）。 */
export const EMPTY_RUN_HOSTS: ReadonlySet<string> = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'td',
  'th',
  'div',
])
/** 閉じタグの直後に文字が無い時、その切れ目を空の区間にする印（8.5 の 3 の「印の後ろの空の区間」。TJ-9d が使う）。 */
export const EMPTY_RUN_AFTER: ReadonlySet<string> = new Set(['strong', 'b', 'em', 'i', 'code', 'a'])

/** 解ける名前の参照（よく使うものだけ。ほかの名前の参照のある区間は、その場では直せない）。 */
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  yen: '¥',
  times: '×',
  divide: '÷',
  middot: '·',
  laquo: '«',
  raquo: '»',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  deg: '°',
  plusmn: '±',
}

interface Decoded {
  text: string
  /** text の i 字目が raw の何字目からか（長さは text.length + 1。最後は raw.length） */
  map: number[]
}

/** 文字の参照を解く。解けない参照（知らない名前、`;` の無い名前）があれば null。 */
export function decodeRun(raw: string): Decoded | null {
  let text = ''
  const map: number[] = []
  let i = 0
  while (i < raw.length) {
    const ch = raw[i] as string
    if (ch === '\r') {
      map.push(i)
      text += '\n'
      i += raw[i + 1] === '\n' ? 2 : 1
      continue
    }
    if (ch !== '&') {
      map.push(i)
      text += ch
      i++
      continue
    }
    const m = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/.exec(raw.slice(i, i + 20))
    if (!m) {
      // 素の `&`（後ろが名前・番号でない）は、そのまま文字。名前や番号らしいのに読めないものは断る。
      if (/^&[a-zA-Z#]/.test(raw.slice(i, i + 3))) return null
      map.push(i)
      text += ch
      i++
      continue
    }
    let s: string | undefined
    if (m[1] !== undefined || m[2] !== undefined) {
      const cp = m[1] !== undefined ? Number(m[1]) : Number.parseInt(m[2] as string, 16)
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null
      s = String.fromCodePoint(cp)
    } else s = NAMED[m[3] as string]
    if (s === undefined) return null
    for (let k = 0; k < s.length; k++) map.push(i)
    text += s
    i += m[0].length
  }
  map.push(raw.length)
  return { text, map }
}

/**
 * 文字の区間（空白だけの並びは入れない）。`blank` を立てると、タグの間の空・空白だけの切れ目も入れる（書き戻しの照らしだけが
 * 使う。全部消してから打ち直した区間を見つけるため。SPEC_slides_ext_v02 4.3 の 6 の D1b）。タグ・コメント・`<style>` などの
 * 中は、どちらでも入れない。
 */
export function htmlRuns(src: string, opts: { blank?: boolean; empty?: boolean } = {}): HtmlRun[] {
  if (opts.empty && !opts.blank) return runsWithEmpty(src)
  const runs: HtmlRun[] = []
  walkHtml(
    src,
    (start, end, foreign) => {
      const raw = src.slice(start, end)
      if (!opts.blank && raw.trim() === '') return
      runs.push({ start, end, raw, text: decodeRun(raw)?.text ?? null, foreign })
    },
    undefined,
    opts.blank === true,
  )
  return runs
}

/**
 * 文字の区間に、空の区間を足した並び（8.5 の 3。印を付ける側と、書き戻しの照らしの側が同じ数え方を使う）。
 * 空の区間: (a) `p`・`h1`〜`h6`・`li`・`td`・`th`・`div` の開きタグの直後から、同じ名前の閉じタグまでが空か空白だけ。
 * (b) `</strong>`・`</b>`・`</em>`・`</i>`・`</code>`・`</a>` の直後に文字が無い（次がタグか、ソースの終わり）。
 * どちらも SVG の外だけ。並びは出てきた順（空でない区間と混ざる）。
 */
function runsWithEmpty(src: string): HtmlRun[] {
  type Gap = { start: number; end: number; foreign: boolean; prev: HtmlTag | null; next: HtmlTag | null }
  const gaps: Gap[] = []
  let prev: HtmlTag | null = null
  walkHtml(
    src,
    (start, end, foreign) => {
      gaps.push({ start, end, foreign, prev, next: null })
      return undefined
    },
    (t) => {
      const g = gaps[gaps.length - 1]
      if (g && g.next === null && g.end === t.start) g.next = t
      prev = t
      return undefined
    },
    true,
  )
  const runs: HtmlRun[] = []
  for (const g of gaps) {
    const raw = src.slice(g.start, g.end)
    const text = decodeRun(raw)?.text ?? null
    if (raw.trim() !== '') {
      runs.push({ start: g.start, end: g.end, raw, text, foreign: g.foreign })
      continue
    }
    if (g.foreign || text === null) continue
    const p = g.prev
    const n = g.next
    // 前のタグが、この切れ目のすぐ前で終わっていること（注釈などを挟んだ切れ目は数えない）
    if (!p || p.end !== g.start) continue
    const host = !p.closing && !p.selfClose && EMPTY_RUN_HOSTS.has(p.name) && n?.closing === true && n.name === p.name
    const after = p.closing && EMPTY_RUN_AFTER.has(p.name) && (n !== null || g.end === src.length)
    if (host || after) runs.push({ start: g.start, end: g.end, raw, text, foreign: false, empty: true })
  }
  return runs
}

/** 区間の中の位置（解いた文字の何字目。0〜文字の長さ）→ ソースの位置。読めない・範囲の外・サロゲートの組の間なら null。 */
export function runOffsetToSource(src: string, run: Pick<HtmlRun, 'start' | 'end'>, offset: number): number | null {
  if (!Number.isInteger(offset) || offset < 0) return null
  const d = decodeRun(src.slice(run.start, run.end))
  if (!d || offset > d.text.length) return null
  if (offset > 0 && offset < d.text.length && /[\uDC00-\uDFFF]/.test(d.text[offset] as string)) {
    if (/[\uD800-\uDBFF]/.test(d.text[offset - 1] as string)) return null
  }
  // 参照1つが2字に解ける時（サロゲートの組）、2字めの位置は参照の頭と同じになる。後ろの字の頭を返す。
  return run.start + (d.map[offset] as number)
}

/** ソースの位置 → 区間の番号と、その中の位置（`runs` は同じソースの `htmlRuns`）。区間の中・端でなければ null。 */
export function sourceToRunOffset(
  src: string,
  runs: readonly HtmlRun[],
  index: number,
): { run: number; offset: number } | null {
  for (let n = 0; n < runs.length; n++) {
    const r = runs[n] as HtmlRun
    if (index < r.start || index > r.end) continue
    if (r.text === null || r.foreign) return null
    const d = decodeRun(src.slice(r.start, r.end))
    if (!d) return null
    const rel = index - r.start
    const k = d.map.indexOf(rel)
    if (k < 0) return null // 参照の途中
    return { run: n, offset: k }
  }
  return null
}

/** その場で直せる区間か（参照が解けて、SVG の外）。 */
export const isEditableRun = (r: HtmlRun) => r.text !== null && !r.foreign

/** 区間の印のコメントの形。`seq` は描きの番号（古い描きの印で書き戻さないため。TG-0 の 3章）。 */
export const RUN_MARK = /^bp:(\d{1,9}):(\d{1,6})$/

/** 直せる区間の印（`<!--bp:<seq>:<区間の番号>-->`）と、入れる位置。区間の番号は `runs` の添え字。 */
export function runMarks(runs: readonly HtmlRun[], seq: number): Array<{ at: number; text: string }> {
  const out: Array<{ at: number; text: string }> = []
  runs.forEach((r, n) => {
    if (isEditableRun(r)) out.push({ at: r.start, text: `<!--bp:${seq}:${n}-->` })
  })
  return out
}

/** 枠へ渡す写し: 直せる区間の前に `<!--bp:<seq>:<区間の番号>-->` を付ける。区間の番号は `runs` の添え字。 */
export function annotateRuns(src: string, runs: readonly HtmlRun[], seq: number): string {
  let out = ''
  let at = 0
  for (const m of runMarks(runs, seq)) {
    out += `${src.slice(at, m.at)}${m.text}`
    at = m.at
  }
  return out + src.slice(at)
}

/**
 * 微調整の写し（6.2 の adjust）: 開きタグの印 `data-bp-el` と、文字の区間の印の両方を付ける（書いた人の `data-bp-el` は落とす）。
 * 区間の番号は `htmlRuns(src, { empty: true })` の添え字（空の区間にも印を付け、6.2 の `sel` と同じ数え方にする。TJ-9b）、
 * 要素の番号は `markedTags(src)` の添え字。
 */
export function annotateAdjust(src: string, seq: number): { html: string; tags: MarkedTag[]; runs: HtmlRun[] } {
  const runs = htmlRuns(src, { empty: true })
  const { html, tags } = markTags(src, runMarks(runs, seq))
  return { html, tags, runs }
}

/** 書き戻しで入れる文字: `&`・`<`・NBSP を参照に書き換える（区間の中だけに入るように）。 */
export const escapeRunText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/ /g, '&nbsp;')

/**
 * 書き戻しの差: `before`（解いた文字）が区間の文字と同じときだけ、前後の同じ部分を除いた差を、ソースの [from, to) を
 * insert に替える形で返す。同じでなければ null（入れない）。
 */
export function runTextEdit(
  src: string,
  run: Pick<HtmlRun, 'start' | 'end'>,
  before: string,
  after: string,
): { from: number; to: number; insert: string } | null {
  const raw = src.slice(run.start, run.end)
  const d = decodeRun(raw)
  if (d === null || d.text !== before || before === after) return null
  // 区間の終わりが、ソースの文字の切れ目の終わりと一致するか（区間の外のタグを、区間と読み違えていないか）。空・空白だけの
  // 切れ目も候補に数える（全部消した区間への打ち直し。D1b）。
  const again = htmlRuns(src, { blank: true }).find((r) => r.start === run.start)
  if (!again || again.end !== run.end || again.foreign) return null
  let p = 0
  while (p < before.length && p < after.length && before[p] === after[p]) p++
  let s = 0
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s])
    s++
  // サロゲートの組を割らない
  if (p > 0 && /[\uD800-\uDBFF]/.test(before[p - 1] as string)) p--
  if (s > 0 && /[\uDC00-\uDFFF]/.test(before[before.length - s] as string)) s--
  const edit = {
    from: run.start + (d.map[p] as number),
    to: run.start + (d.map[before.length - s] as number),
    insert: escapeRunText(after.slice(p, after.length - s)),
  }
  // 入れた後のソースを読み直して確かめる（TG-1 レビュー1）: 素の `<`・`&`・単独の CR の隣に入れると、つながってタグ・
  // コメント・参照・CRLF になり、区間の外を変えうる。同じ所から始まる切れ目が、増えた長さのとおりに終わり、解いた文字が
  // `after` と同じ時だけ通す。合わなければ入れない（画面は「ソースで直して」へ）。
  const next = src.slice(0, edit.from) + edit.insert + src.slice(edit.to)
  const grown = edit.insert.length - (edit.to - edit.from)
  const check = htmlRuns(next, { blank: true }).find((r) => r.start === run.start)
  if (!check || check.foreign || check.end !== run.end + grown) return null
  if (decodeRun(next.slice(check.start, check.end))?.text !== after) return null
  return edit
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()
const runText = (r: HtmlRun) => r.text ?? r.raw

/** 区間を1つずつ読む（空白だけの区間は飛ばす）。`onRun` が true を返すとやめる。 */
function eachRun(src: string, onRun: (r: HtmlRun) => boolean | undefined, onTag?: (t: HtmlTag) => boolean | undefined) {
  walkHtml(
    src,
    (start, end, foreign) => {
      const raw = src.slice(start, end)
      if (raw.trim() === '') return
      return onRun({ start, end, raw, text: decodeRun(raw)?.text ?? null, foreign })
    },
    onTag,
  )
}

/**
 * 題: 最初の `<h1>` の中の文字、無ければ最初の `<h2>`、無ければ最初の文字の区間（SVG の外）。80 字まで。
 * 1回なぞるだけで、`<h1>` の題が取れた所で読むのをやめる（読む口・公開・版のたびに呼ばれるため。R1）。
 */
export function slideHtmlTitle(src: string): string {
  type Head = { state: 'none' | 'open' | 'done'; text: string }
  const heads: Record<'h1' | 'h2', Head> = { h1: { state: 'none', text: '' }, h2: { state: 'none', text: '' } }
  let first: string | null = null
  const cut = (t: string) => [...t].slice(0, 80).join('')
  eachRun(
    src,
    (r) => {
      if (r.foreign) return
      if (first === null) first = runText(r)
      for (const h of [heads.h1, heads.h2]) if (h.state === 'open') h.text += runText(r)
    },
    (t) => {
      if (t.name !== 'h1' && t.name !== 'h2') return
      const h = heads[t.name]
      if (!t.closing && h.state === 'none') h.state = 'open'
      else if (t.closing && h.state === 'open') h.state = 'done'
      // `<h1>` が閉じて文字があれば、それで決まり。`<h1>` が空で閉じ、`<h2>` も閉じて文字があれば、それで決まり。
      if (heads.h1.state === 'done') {
        if (squash(heads.h1.text)) return true
        if (heads.h2.state === 'done' && squash(heads.h2.text)) return true
      }
    },
  )
  for (const h of [heads.h1, heads.h2]) {
    const t = h.state === 'none' ? '' : squash(h.text)
    if (t) return cut(t)
  }
  return first === null ? '' : cut(squash(first))
}

/** 先頭の文字の行（一覧の下見。SVG の外の区間を、1区間 1行で `max` 行、1行 `chars` 字まで）。`max` 行で読むのをやめる。 */
export function slideHtmlLines(src: string, max = 6, chars = 80): string[] {
  const out: string[] = []
  if (max <= 0) return out
  eachRun(src, (r) => {
    if (r.foreign) return
    const t = squash(runText(r))
    if (!t) return
    out.push([...t].slice(0, chars).join(''))
    return out.length >= max
  })
  return out
}

/** 添付の参照（`attachment:<ID>`。ID は UUID か 32 桁の 16 進。`@app/editor` の ATTACHMENT_ID_RE と同じ形）。 */
export const HTML_ATTACHMENT_RE =
  /attachment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})(?![0-9a-f-])/g

/** ソースと CSS の中の添付の ID（重ならないように、出てきた順）。 */
export function htmlAttachmentIds(...sources: string[]): string[] {
  const out = new Set<string>()
  for (const s of sources) for (const m of s.matchAll(HTML_ATTACHMENT_RE)) out.add(m[1] as string)
  return [...out]
}

export interface SlideHtmlScan {
  /** `<script>`（HTML と SVG）と `on…` の属性と `javascript:` の URL の数。 */
  scripts: number
  /** 外から読むもの（`http(s):`・`//` の画像と CSS の `url()`、`@import`、`<link>`、埋め込みの部品）の数と、先頭 5 つ。 */
  external: number
  externalUrls: string[]
  /** 外すフォームの部品の数。 */
  forms: number
  /** 添付の ID。 */
  attachments: string[]
  /** 文字の区間（SVG の外）が1つも無い。 */
  noText: boolean
}

const EMBED_TAGS = new Set([
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'link',
  'frame',
  'frameset',
  'portal',
  'source',
  'track',
])
const FORM_TAGS = new Set(['form', 'input', 'textarea', 'select', 'button'])
const URL_ATTRS = new Set([
  'src',
  'srcset',
  'poster',
  'background',
  'data',
  'href',
  'xlink:href',
  'action',
  'formaction',
])

/** 書いた直後の知らせ（7.4）。読むだけ。近似（守りではない）。 */
export function scanSlideHtml(src: string, css = ''): SlideHtmlScan {
  let scripts = 0
  let forms = 0
  const external: string[] = []
  const ext = (u: string) => external.push(u.slice(0, 200))
  // SVG の中の `<style>` の終わり（前にしか進まない。閉じが無ければ src.length のまま、もう探さない）と、読み終えた位置。
  let nextClose = -1
  let scanned = 0
  let charts = false
  walkHtml(
    src,
    () => {},
    (t) => {
      if (t.closing) return
      if (t.name === 'bp-chart' && !t.foreign) charts = true
      if (t.name === 'script') scripts++
      if (t.name === 'meta' && /http-equiv\s*=\s*["']?refresh/i.test(src.slice(t.start, t.end))) scripts++
      if (FORM_TAGS.has(t.name)) forms++
      const attrs = src.slice(t.start, t.end)
      for (const m of attrs.matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
        const name = (m[1] as string).toLowerCase()
        const value = (m[3] ?? m[4] ?? m[5] ?? '').trim()
        if (name.startsWith('on')) scripts++
        else if (URL_ATTRS.has(name)) {
          if (/^\s*javascript:/i.test(value)) scripts++
          else if (t.name !== 'a' && /^(https?:)?\/\//i.test(value)) ext(value)
        } else if (name === 'style') for (const u of cssExternal(value)) ext(u)
      }
      if (EMBED_TAGS.has(t.name) && !/\s(src|href|data)\s*=\s*["']?(https?:)?\/\//i.test(attrs)) ext(`<${t.name}>`)
      if (t.name === 'style') {
        // 中身の終わりは walk が求めた位置。SVG の中の `<style>`（walk は中をタグとして読む）は `</style>` まで探す。どちらも
        // 同じ所を2度読まない（TG-1 レビュー2往復め。次のタグまでにすると、CDATA やコメントの後ろの URL を取りこぼした）。
        let end = t.rawEnd
        if (end === undefined) {
          if (nextClose < t.end) nextClose = closeOf(src, t.end, 'style')
          end = nextClose
        }
        const from = Math.max(t.end, scanned)
        if (from < end) for (const u of cssExternal(src.slice(from, end))) ext(u)
        scanned = Math.max(scanned, end)
      }
    },
  )
  for (const u of cssExternal(css)) ext(u)
  return {
    scripts,
    external: external.length,
    externalUrls: external.slice(0, 5),
    forms,
    attachments: htmlAttachmentIds(src, css),
    // `<bp-chart>` だけの枚は、文字が無いとは言わない（グラフの文は区間にしないが、見える中身がある。TJ-1）
    noText: !charts && !htmlRuns(src).some((r) => !r.foreign),
  }
}

/** CSS の中の外の読み込み（`@import` と、`http(s):`・`//` の `url()`）。 */
export function cssExternal(css: string): string[] {
  const out: string[] = []
  for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]*)/gi)) out.push(m[1] || '@import')
  const rest = css.replace(/@import[^;]*;?/gi, '')
  // 引用の有無で分けた形（後ろ戻りの無い形。前の形は `url(` を並べると2乗に遅かった。TG-1 レビュー4）。
  // 空白は前読みで取って後ろ戻りさせない（`url(` の後に空白を並べると、頭と後ろの `\s*` が取り合って2乗に遅かった。
  // TG-1 レビュー2往復め）。
  for (const m of rest.matchAll(/url\((?=(\s*))\1(?:"([^"]*)"|'([^']*)'|([^"'()\s]*))(?=(\s*))\5\)/gi)) {
    const u = (m[2] ?? m[3] ?? m[4] ?? '').trim()
    if (/^(https?:)?\/\//i.test(u)) out.push(u)
  }
  return out
}
