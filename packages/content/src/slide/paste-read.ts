// 枠の側の貼る形の読み手（SPEC_slides_ext_v03 の 8.5 の 11 の (3)。TJ-9d。J19）。
//
// クリップボードの `text/html` と `text/plain` を、**DOM を作らずに**（DOMParser・innerHTML・template を使わない）文字として
// 読み、`paste` の中身（`PasteBody`）にする。HTML の文字そのものは本体へ送らない。読みは HTML の決まりの近似で、守りには
// 使わない（本体が `validatePaste` でもう一度確かめる。J18）。
//
// 中身の Worker・枠は `@app/shared` を読まないので、タグの歩き（`@app/shared` の `walkHtml`・`readStrictOpenTag`）の、
// ここで要る所だけを写して持つ。読みの形は `packages/shared/src/html-paste.test.ts` の、枠の読み → 本体の確かめの試しで揃える。
//
// このファイルは、枠の糸と Bun のどちらからも読む。DOM も Node も使わない。

import { safeSlideLink } from './protocol'

export type PasteInline = { t: string; b?: true; i?: true; c?: true; a?: string } | { br: true }
export interface PasteBlock {
  k: 'p' | 'li'
  lvl?: 1 | 2
  ord?: boolean
  inl: PasteInline[]
}
/** `paste` の知らせの中身（`type`・`seq` を除く）。 */
export interface PasteBody {
  plain: boolean
  lossy: boolean
  over: boolean
  blocks: PasteBlock[]
}

/** 上限（仮。8.5 の 11 の (3)。本体の `PASTE_LIMITS` と同じ数）。 */
export const PASTE_READ_LIMITS = {
  blocks: 200,
  inlines: 200,
  chars: 65_536,
  /** これを越える `text/html` は読まずに `text/plain` を使う。 */
  html: 1_048_576,
} as const

/** 開いている要素の深さの上限。越えたら HTML は読まず、文字だけにして lossy（悪いページの、閉じない入れ子で固まらないように）。 */
export const PASTE_DEPTH_MAX = 512

type TextInline = { t: string; b?: true; i?: true; c?: true; a?: string }

const isBr = (x: PasteInline): x is { br: true } => 'br' in x

/** 制御の字・改行・タブを空白に（`t` の決まり）。 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御の字を空白に直すための式
const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ')

const hasMarks = (blocks: readonly PasteBlock[]) =>
  blocks.some((b) => b.inl.some((x) => isBr(x) || x.b || x.i || x.c || x.a !== undefined))

// ---------------------------------------------------------------------------------------------------------------------
// タグの歩き（`@app/shared` の html-tags の写し。要る所だけ）

const RAW_TEXT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'plaintext',
  'bp-chart',
])

interface HtmlTag {
  name: string
  closing: boolean
  selfClose: boolean
  start: number
  end: number
  rawEnd?: number
}

function findCloseTag(src: string, from: number, name: string): number | null {
  const re = new RegExp(`</${name.replace(/[^a-z0-9-]/g, '')}(?=[\\t\\n\\f\\r />]|$)`, 'ig')
  re.lastIndex = from
  const m = re.exec(src)
  if (!m) return null
  const e = src.indexOf('>', m.index)
  return e < 0 ? null : e + 1
}

function readTag(src: string, i: number): HtmlTag {
  const closing = src[i + 1] === '/'
  const nameM = /^<\/?([a-zA-Z][^\t\n\f\r />]*)/.exec(src.slice(i, i + 80))
  const name = (nameM?.[1] ?? '').toLowerCase()
  let j = i + (nameM?.[0].length ?? 1)
  let selfClose = false
  while (j < src.length && src[j] !== '>') {
    const c = src[j]
    if (c === '"' || c === "'") {
      const e = src.indexOf(c, j + 1)
      j = e < 0 ? src.length : e + 1
      continue
    }
    if (c === '/' && src[j + 1] === '>') selfClose = true
    j++
  }
  return { name, closing, selfClose, start: i, end: j < src.length ? j + 1 : src.length }
}

/** 文字の区間・タグの順にたどる（注釈・`<!…>`・`<?…>`・生の文字の中身は飛ばす）。true を返すと、そこでやめる。 */
function walk(
  src: string,
  onRun: (start: number, end: number, foreign: boolean) => undefined,
  onTag: (t: HtmlTag) => boolean | undefined,
) {
  let i = 0
  let textStart = 0
  let foreign = 0
  const flush = (end: number) => {
    if (end > textStart) onRun(textStart, end, foreign > 0)
  }
  while (i < src.length) {
    if (src[i] !== '<') {
      i++
      continue
    }
    const next = src[i + 1] ?? ''
    if (src.startsWith('<!--', i)) {
      flush(i)
      const e = src.indexOf('-->', i + 4)
      i = e < 0 ? src.length : e + 3
      textStart = i
      continue
    }
    if (next === '!' || next === '?') {
      flush(i)
      if (src.startsWith('<![CDATA[', i)) {
        const e = src.indexOf(']]>', i)
        i = e < 0 ? src.length : e + 3
      } else {
        const e = src.indexOf('>', i)
        i = e < 0 ? src.length : e + 1
      }
      textStart = i
      continue
    }
    if (!/[a-zA-Z/]/.test(next)) {
      i++
      continue
    }
    if (next === '/' && !/[a-zA-Z]/.test(src[i + 2] ?? '')) {
      flush(i)
      const e = src.indexOf('>', i)
      i = e < 0 ? src.length : e + 1
      textStart = i
      continue
    }
    flush(i)
    const tag = readTag(src, i)
    if (!tag.closing && RAW_TEXT.has(tag.name) && foreign === 0)
      tag.rawEnd = findCloseTag(src, tag.end, tag.name) ?? src.length
    if (onTag(tag) === true) return
    i = tag.end
    textStart = i
    if (tag.name === 'svg' || tag.name === 'math') {
      if (!tag.closing && !tag.selfClose) foreign++
      else if (tag.closing) foreign = Math.max(0, foreign - 1)
    }
    if (tag.rawEnd !== undefined) {
      i = tag.rawEnd
      textStart = i
    }
  }
  flush(src.length)
}

const HTML_WS = /[ \t\n\f\r]/
const ATTR_NAME = /[^ \t\n\f\r"'<>/=]+/y

/** 開きタグの属性を厳しく読む（値の無い属性と、引用符つきの値だけ）。読めなければ null。 */
function strictAttrs(src: string, at: number): Array<{ name: string; value: string | null }> | null {
  const nameM = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[ \t\n\f\r/>])/.exec(src.slice(at, at + 80))
  if (!nameM) return null
  const attrs: Array<{ name: string; value: string | null }> = []
  let i = at + nameM[0].length
  for (;;) {
    const lead = i
    while (i < src.length && HTML_WS.test(src[i] as string)) i++
    if (i >= src.length) return null
    const c = src[i]
    if (c === '>') return attrs
    if (c === '/') return src[i + 1] === '>' ? attrs : null
    if (i === lead) return null
    ATTR_NAME.lastIndex = i
    const m = ATTR_NAME.exec(src)
    if (!m) return null
    i += m[0].length
    let j = i
    while (j < src.length && HTML_WS.test(src[j] as string)) j++
    if (src[j] !== '=') {
      attrs.push({ name: m[0].toLowerCase(), value: null })
      continue
    }
    j++
    while (j < src.length && HTML_WS.test(src[j] as string)) j++
    const q = src[j]
    if (q !== '"' && q !== "'") return null
    const e = src.indexOf(q, j + 1)
    if (e < 0) return null
    attrs.push({ name: m[0].toLowerCase(), value: src.slice(j + 1, e) })
    i = e + 1
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 読み手

const BLOCK_BREAK = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'table',
  'tr',
  'section',
  'article',
  'header',
  'footer',
  'figure',
  'figcaption',
  'dt',
  'dd',
  'address',
])
const SKIP_ALL = new Set([
  'script',
  'style',
  'head',
  'title',
  'template',
  'noscript',
  'svg',
  'math',
  'textarea',
  'select',
  'iframe',
  'object',
])
const LOSSY_DROP = new Set(['img', 'picture', 'video', 'audio', 'canvas', 'table'])
const VOID = new Set([
  'br',
  'img',
  'hr',
  'input',
  'meta',
  'link',
  'source',
  'wbr',
  'area',
  'base',
  'col',
  'embed',
  'param',
  'track',
])

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** 参照は6つと数字の形だけ戻す。ほかの名前つきは字のまま。 */
export function decodeClipboardText(s: string): string {
  return s.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] === '#') {
      const n =
        body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '�'
      return String.fromCodePoint(n)
    }
    return NAMED[body] ?? all
  })
}

/**
 * 開いている要素と、そこまでの積み上げた状態（親の状態から作るので、字やタグを読むたびに並びをなめない＝時間は長さに比例）。
 * `b`・`i` は内側で決まった値が勝つ（`<strong><span style="font-weight:normal">` は太字でない）。`c` はコードの印。
 */
interface Open {
  name: string
  b: boolean
  i: boolean
  c: boolean
  /** いちばん内の `a` の URL。 */
  a: string | null
  /** `pre` の中か。 */
  pre: boolean
  /** 読み飛ばす要素（`script`・`svg` など）の中か。 */
  skip: boolean
  /** リストの深さと、いちばん内のリストが `ol` か。 */
  list: number
  /** いちばん内のリストの要素が `li` の中（`<li><p>…</p></li>` の `p` は、項目を割らずに `br` でつなぐ）。 */
  inLi: boolean
  ord: boolean
}

const ROOT: Open = {
  name: '',
  b: false,
  i: false,
  c: false,
  a: null,
  pre: false,
  skip: false,
  list: 0,
  ord: false,
  inLi: false,
}

function styleOf(raw: string): { bold: boolean | null; italic: boolean | null } {
  let bold: boolean | null = null
  let italic: boolean | null = null
  const w = /font-weight\s*:\s*([a-z0-9]+)/i.exec(raw)
  if (w) {
    const v = (w[1] as string).toLowerCase()
    if (v === 'bold' || v === 'bolder' || (/^\d+$/.test(v) && Number(v) >= 500)) bold = true
    else if (v === 'normal' || v === 'lighter' || (/^\d+$/.test(v) && Number(v) < 500)) bold = false
  }
  const s = /font-style\s*:\s*([a-z]+)/i.exec(raw)
  if (s) {
    const v = (s[1] as string).toLowerCase()
    if (v === 'italic' || v === 'oblique') italic = true
    else if (v === 'normal') italic = false
  }
  return { bold, italic }
}

/** 開きタグの `style`・`href` を、厳しく読めた時だけ読む（読めなければ書式を落とすだけ）。 */
function attrsOf(src: string, at: number): { style: string; href: string | null } {
  const attrs = strictAttrs(src, at)
  if (!attrs) return { style: '', href: null }
  const get = (n: string) => {
    const v = attrs.find((a) => a.name === n)?.value
    return v == null ? null : decodeClipboardText(v)
  }
  return { style: get('style') ?? '', href: get('href') }
}

/** 貼る形（`paste` の中身）か、今のまま（null: `paste` を送らない）。 */
export function readClipboard(html: string | null, plain: string | null): PasteBody | null {
  let body: PasteBody | null = null
  if (html !== null && html.length <= PASTE_READ_LIMITS.html) body = readHtml(html)
  // HTML が上限を越えたら、文字だけに切り替えず over を送る（8.5 の 11 の (3)）
  if (body?.over) return body
  if (!body || body.blocks.length === 0) {
    // 深すぎて読まなかった HTML は、文字だけにして lossy（書式が消えたことを知らせる）
    const deep = body?.lossy === true
    body = readPlain(plain ?? '')
    if (deep && !body.over) body = { ...body, lossy: true }
  }
  if (body.over) return body
  if (body.blocks.length === 0) return null
  // 今のまま: 印も br も無い1ブロックで、文字に `*`・`_`・`` ` ``・`://` が無い
  if (body.blocks.length === 1 && !hasMarks(body.blocks)) {
    const t = body.blocks[0]!.inl.map((x) => (isBr(x) ? '' : x.t)).join('')
    if (!/[*_`]|:\/\//.test(t)) return null
  }
  return body
}

function readPlain(plain: string): PasteBody {
  const blocks: PasteBlock[] = plain
    .split(/\r\n|\r|\n/)
    .map((l) => cleanText(l).trim())
    .filter((l) => l !== '')
    .map((t) => ({ k: 'p' as const, inl: [{ t }] }))
  return limit({ plain: true, lossy: false, over: false, blocks })
}

function limit(b: PasteBody): PasteBody {
  let chars = 0
  for (const x of b.blocks) for (const y of x.inl) if (!isBr(y)) chars += y.t.length
  if (
    b.blocks.length > PASTE_READ_LIMITS.blocks ||
    b.blocks.some((x) => x.inl.length > PASTE_READ_LIMITS.inlines) ||
    chars > PASTE_READ_LIMITS.chars
  )
    return { plain: b.plain, lossy: b.lossy, over: true, blocks: [] }
  return b
}

function readHtml(full: string): PasteBody | null {
  let html = full
  const s = full.indexOf('<!--StartFragment-->')
  const e = full.indexOf('<!--EndFragment-->')
  if (s >= 0 && e > s) html = full.slice(s + '<!--StartFragment-->'.length, e)
  const blocks: PasteBlock[] = []
  let lossy = false
  let cur: PasteBlock = { k: 'p', inl: [] }
  const stack: Open[] = []
  // 名前ごとの、並びの中の位置（閉じタグの相手を、並びをなめずに探す）
  const at = new Map<string, number[]>()
  let deep = false
  const flush = (next: PasteBlock = { k: 'p', inl: [] }) => {
    blocks.push(cur)
    cur = next
  }
  /** 塊の切れ目。項目の中なら、同じ項目に `br` でつなぐ（頭と末の `br` は後で落ちる）。 */
  const brk = (inLi: boolean) => {
    if (!inLi) return flush()
    const last = cur.inl[cur.inl.length - 1]
    if (last && !isBr(last)) cur.inl.push({ br: true })
  }
  const top = () => stack[stack.length - 1] ?? ROOT
  const skipping = () => top().skip
  const open = (o: Open) => {
    stack.push(o)
    const l = at.get(o.name)
    if (l) l.push(stack.length - 1)
    else at.set(o.name, [stack.length - 1])
  }
  /** 並びを k の長さまで切る（外した物を、名前ごとの位置からも外す。1つの要素は1度しか外れない）。 */
  const cut = (k: number) => {
    while (stack.length > k) {
      const o = stack.pop()!
      at.get(o.name)!.pop()
    }
  }
  const push = (t: string) => {
    if (t === '') return
    const m = top()
    const item: TextInline = { t }
    if (m.b) item.b = true
    if (m.i) item.i = true
    if (m.c) item.c = true
    if (m.a !== null) item.a = m.a
    const prev = cur.inl[cur.inl.length - 1]
    if (prev && !isBr(prev) && prev.b === item.b && prev.i === item.i && prev.c === item.c && prev.a === item.a) {
      prev.t += t
    } else cur.inl.push(item)
  }
  /** 親の状態を受け継いだ、読み飛ばす要素の中の印（中身は読まない）。 */
  const hidden = (name: string): Open => ({ ...top(), name, skip: true })
  walk(
    html,
    (start, end, foreign) => {
      if (foreign || skipping()) return undefined
      const raw = decodeClipboardText(html.slice(start, end))
      if (top().pre) {
        const lines = raw.split(/\r\n|\r|\n/)
        lines.forEach((l, n) => {
          if (n > 0) brk(top().inLi)
          push(cleanText(l))
        })
      } else push(raw.replace(/[ \t\n\r\f]+/g, ' '))
      return undefined
    },
    (t) => {
      const name = t.name
      if (name === '') return undefined
      if (t.closing) {
        const l = at.get(name)
        const k = l?.length ? l[l.length - 1]! : -1
        if (k < 0) return undefined
        const wasSkip = skipping()
        cut(k)
        if (wasSkip && !skipping()) return undefined
        if (skipping()) return undefined
        if (BLOCK_BREAK.has(name)) brk(top().inLi)
        else if (name === 'li' || name === 'ul' || name === 'ol') flush()
        if (name === 'td' || name === 'th') push(' ')
        return undefined
      }
      const opens = !VOID.has(name) && !t.selfClose && t.rawEnd === undefined
      if (opens && stack.length >= PASTE_DEPTH_MAX) {
        deep = true
        return true
      }
      if (skipping()) {
        if (opens) open(hidden(name))
        return undefined
      }
      if (SKIP_ALL.has(name)) {
        if (name === 'svg' || name === 'math' || name === 'iframe' || name === 'object') lossy = true
        if (t.rawEnd === undefined && !t.selfClose) open(hidden(name))
        return undefined
      }
      if (LOSSY_DROP.has(name)) lossy = true
      if (name === 'br') {
        cur.inl.push({ br: true })
        return undefined
      }
      if (VOID.has(name) || t.rawEnd !== undefined) return undefined
      const p = top()
      const { style, href } = attrsOf(html, t.start)
      const st = styleOf(style)
      const isList = name === 'ul' || name === 'ol'
      const o: Open = {
        name,
        // 内側で決まった値が勝つ
        b: name === 'strong' || name === 'b' ? st.bold !== false : (st.bold ?? p.b),
        i: name === 'em' || name === 'i' ? st.italic !== false : (st.italic ?? p.i),
        c: p.c || name === 'code',
        a: p.a,
        pre: p.pre || name === 'pre',
        skip: false,
        list: p.list + (isList ? 1 : 0),
        ord: isList ? name === 'ol' : p.ord,
        inLi: name === 'li' ? true : isList ? false : p.inLi,
      }
      if (name === 'a' && href !== null) {
        // 枠の側でも、決まりを通るリンクだけ送る（本体の `validatePaste` がもう一度確かめる）
        const url = safeSlideLink(href)
        o.a = url
        if (!url) lossy = true
      }
      if (name === 'li') {
        const depth = p.list
        const lvl = depth >= 2 ? 2 : 1
        if (depth > 2) lossy = true
        const blk: PasteBlock = { k: 'li', lvl, ord: p.ord, inl: [] }
        if (depth === 0) {
          delete blk.lvl
          delete blk.ord
        }
        flush(blk)
      } else if (isList) {
        flush()
      } else if (BLOCK_BREAK.has(name)) {
        brk(p.inLi)
      }
      if (!t.selfClose) open(o)
      return undefined
    },
  )
  // 深すぎる: HTML は読まない（呼ぶ側が文字だけに切り替えて lossy にする）
  if (deep) return { plain: false, lossy: true, over: false, blocks: [] }
  flush()
  const out: PasteBlock[] = []
  for (const b of blocks) {
    const inl = tidy(b.inl)
    if (inl.length === 0) continue
    out.push({ ...b, inl })
  }
  return limit({ plain: false, lossy, over: false, blocks: out })
}

/** 頭と末の空白・`br` を落とし、空白を1つに、隣どうしの同じ印をまとめる。 */
function tidy(inl: PasteInline[]): PasteInline[] {
  const out: PasteInline[] = []
  for (const x of inl) {
    if (isBr(x)) {
      out.push(x)
      continue
    }
    const prev = out[out.length - 1]
    let t = cleanText(x.t)
    if ((!prev || isBr(prev) || / $/.test(prev.t)) && t.startsWith(' ')) t = t.replace(/^ +/, '')
    if (t === '') continue
    if (prev && !isBr(prev) && prev.b === x.b && prev.i === x.i && prev.c === x.c && prev.a === x.a) prev.t += t
    else out.push({ ...x, t })
  }
  while (out.length && (isBr(out[0]!) || (out[0] as TextInline).t.trim() === '')) out.shift()
  while (out.length && (isBr(out[out.length - 1]!) || (out[out.length - 1] as TextInline).t.trim() === '')) out.pop()
  if (out.length) {
    const f = out[0] as TextInline
    f.t = f.t.replace(/^ +/, '')
    const l = out[out.length - 1] as TextInline
    l.t = l.t.replace(/ +$/, '')
  }
  return out.filter((x) => isBr(x) || x.t !== '')
}
