// HTML のスライドのソースを、タグの切れ目で読む（SPEC_slides_ext_v03 5.1・6.2・8.2・10.4。TJ-1）。
//
// **木を作らない。HTML として解釈・実行しない。** 部屋・道具（サーバー）と画面のどちらでも動く（DOM を使わない）。
//
// - 歩き（`walkHtml`）: タグ・注釈・`<style>` などの生の文字・`<bp-chart>` の中を読み分ける。文字の区間（html-runs）と、
//   開きタグの印・範囲・書き戻しが、同じ歩きを使う（2つの読みがずれないため）。
// - 印（`markTags`・`annotateAdjust`）: 枠へ渡す写しの開きタグに `data-bp-el="<番号>"` を付ける。**保存しない**（5.1）。
//   書いた人の書いた `data-bp-el` は写しから落とす（J3）。
// - 書き戻し（`planTagEdit`）: 開きタグの `style` の宣言を丸ごと入れ替える差を作る（8.2）。入れる前に、入れた後のソースを
//   読み直して形を確かめる。位置の追い方（Yjs の相対位置）は画面の仕事（TJ-4）。ここは今のソースと、頭 `<`・末尾 `>` の
//   今の位置だけを受ける。
// - 範囲（`elementRange`・`planRemove`・`planDuplicate`）: 開きタグ〜閉じタグを、釣り合いを厳しく数えて求める。
// - 残りかす（`findResidue`）: 同時に消すと書くが重なってタグの外に残った、自分の入れた文字を見分ける（8.2・10.4 の c5・c9）。
//
// 読み方は HTML の決まりの近似。**守りには使わない**（守りは枠の CSP と sandbox）。書き戻しは、読みが怪しい所では行わない。

import { declText, isAdjustDecl, parseStyleDecls, adjustPx, type StyleDecl } from './html-style'
import { isAttachmentSrc, safeSlideLink } from './slide-link'

/** 中身を文字の区間・タグにしない要素（閉じタグまで飛ぶ）。`bp-chart` の中はグラフの文（TJ-3）。 */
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

/** 閉じタグを持たない要素。 */
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
  'param',
])

/** 印を付けない要素（見えない・選んでも直せない）。 */
const NO_MARK = new Set([
  'html',
  'head',
  'body',
  'style',
  'script',
  'template',
  'title',
  'meta',
  'link',
  'base',
  'noscript',
  'br',
  'wbr',
  'source',
  'track',
  'param',
])

/** タグ1つの読み（名前・閉じか・自分で閉じるか・終わりの位置）。 */
export interface HtmlTag {
  name: string
  closing: boolean
  selfClose: boolean
  /** `<` から `>` の次まで。 */
  start: number
  end: number
  /** `svg`・`math` の中のタグか（`svg`・`math` の開きタグそのものは false）。 */
  foreign: boolean
  /** 中身を飛ばす要素（`<style>`・`<bp-chart>` など。SVG の外）の、閉じタグの後の位置（閉じていなければソースの終わり）。 */
  rawEnd?: number
  /** 中身を飛ばす要素が、閉じタグで閉じているか。 */
  rawClosed?: boolean
}

/** `</name` の閉じタグ（`<` と `>` の次）。無い・`>` で閉じていなければ null。 */
function findCloseTag(src: string, from: number, name: string): { start: number; end: number } | null {
  const re = new RegExp(`</${name.replace(/[^a-z0-9-]/g, '')}(?=[\\t\\n\\f\\r />]|$)`, 'ig')
  re.lastIndex = from
  const m = re.exec(src)
  if (!m) return null
  const e = src.indexOf('>', m.index)
  return e < 0 ? null : { start: m.index, end: e + 1 }
}

/** `</name` から閉じタグの終わり（`>` の次）。無ければソースの終わり。 */
export function closeOf(src: string, from: number, name: string): number {
  return findCloseTag(src, from, name)?.end ?? src.length
}

function readTag(src: string, i: number, foreign: boolean): HtmlTag {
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
  return { name, closing, selfClose, start: i, end: j < src.length ? j + 1 : src.length, foreign }
}

/**
 * ソースを、文字の区間・タグの順にたどる（注釈・`<!…>`・`<?…>`・生の文字の中身は飛ばす）。
 * どちらも true を返すと、そこで読むのをやめる。`empty` を立てると、タグの間の空の切れ目も `onRun` に渡す。
 */
export function walkHtml(
  src: string,
  onRun: (start: number, end: number, foreign: boolean) => boolean | undefined,
  onTag?: (t: HtmlTag) => boolean | undefined,
  empty = false,
) {
  let i = 0
  let textStart = 0
  let foreign = 0
  let stop = false
  const flush = (end: number) => {
    if (!stop && (end > textStart || (empty && end === textStart))) stop = onRun(textStart, end, foreign > 0) === true
  }
  while (!stop && i < src.length) {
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
      i++ // 素の `<` は文字
      continue
    }
    if (next === '/' && !/[a-zA-Z]/.test(src[i + 2] ?? '')) {
      // `</` の後が名前でない: HTML の決まりでコメント扱い
      flush(i)
      const e = src.indexOf('>', i)
      i = e < 0 ? src.length : e + 1
      textStart = i
      continue
    }
    flush(i)
    const tag = readTag(src, i, foreign > 0)
    if (!tag.closing && RAW_TEXT.has(tag.name) && foreign === 0) {
      const close = findCloseTag(src, tag.end, tag.name)
      tag.rawEnd = close?.end ?? src.length
      tag.rawClosed = close !== null
    }
    if (stop || onTag?.(tag) === true) return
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

/** 全部のタグ（出てきた順）。 */
export function htmlTags(src: string): HtmlTag[] {
  const out: HtmlTag[] = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      out.push(t)
      return undefined
    },
  )
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// 厳しい読み（書き戻しの前に。属性の値は引用符つきだけ）

/** 属性1つ。位置はソースの中。 */
export interface TagAttr {
  /** 名前（小文字）。 */
  name: string
  /** 前の空白の頭（消す時はここから `end` まで）。 */
  lead: number
  /** 名前の頭。 */
  start: number
  /** 値の終わりの引用符の次（値が無ければ名前の終わり）。 */
  end: number
  /** 値（書いたまま。参照は解かない）。値の無い属性は null。 */
  value: string | null
  /** 値の中身の位置（引用符の内側）。 */
  valueStart: number
  valueEnd: number
}

export interface StrictTag {
  name: string
  start: number
  end: number
  /** 名前の終わり（` style="…"` を足す所）。 */
  nameEnd: number
  /** 属性の後、`/>` か `>` の頭（属性を足す所）。 */
  attrsEnd: number
  attrs: TagAttr[]
  selfClose: boolean
}

/** HTML の空白（5字だけ。NBSP などは名前の一部）。厳しい読みはこれで区切る。 */
const HTML_WS = /[ \t\n\f\r]/
const ATTR_NAME = /[^ \t\n\f\r"'<>/=]+/y

/** 開きタグを厳しく読む（`at` は `<`）。値の無い属性と、引用符つきの値だけを受ける。読めなければ null。 */
export function readStrictOpenTag(src: string, at: number): StrictTag | null {
  const nameM = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[ \t\n\f\r/>])/.exec(src.slice(at, at + 80))
  if (!nameM) return null
  const name = (nameM[1] as string).toLowerCase()
  const nameEnd = at + nameM[0].length
  const attrs: TagAttr[] = []
  let i = nameEnd
  for (;;) {
    const lead = i
    while (i < src.length && HTML_WS.test(src[i] as string)) i++
    if (i >= src.length) return null
    const c = src[i]
    if (c === '>') return { name, start: at, end: i + 1, nameEnd, attrsEnd: lead, attrs, selfClose: false }
    if (c === '/') {
      if (src[i + 1] !== '>') return null
      return { name, start: at, end: i + 2, nameEnd, attrsEnd: lead, attrs, selfClose: true }
    }
    if (i === lead) return null // 属性の前に空白が要る
    ATTR_NAME.lastIndex = i
    const m = ATTR_NAME.exec(src)
    if (!m) return null
    const start = i
    i += m[0].length
    let j = i
    while (j < src.length && HTML_WS.test(src[j] as string)) j++
    if (src[j] !== '=') {
      attrs.push({ name: m[0].toLowerCase(), lead, start, end: i, value: null, valueStart: i, valueEnd: i })
      continue
    }
    j++
    while (j < src.length && HTML_WS.test(src[j] as string)) j++
    const q = src[j]
    if (q !== '"' && q !== "'") return null // 引用符の無い値は読まない
    const e = src.indexOf(q, j + 1)
    if (e < 0) return null
    attrs.push({
      name: m[0].toLowerCase(),
      lead,
      start,
      end: e + 1,
      value: src.slice(j + 1, e),
      valueStart: j + 1,
      valueEnd: e,
    })
    i = e + 1
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 印（枠へ渡す写しだけ）

/** 印を付けた開きタグ。番号 = この並びの添え字。 */
export interface MarkedTag {
  el: number
  name: string
  start: number
  end: number
}

/** 印を付ける開きタグ（出てきた順。番号 = 添え字）。`svg`・`math` の中は付けない（塊で選ぶ）。 */
export function markedTags(src: string): MarkedTag[] {
  const out: MarkedTag[] = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (!t.closing && !t.foreign && t.name !== '' && !NO_MARK.has(t.name))
        out.push({ el: out.length, name: t.name, start: t.start, end: t.end })
      return undefined
    },
  )
  return out
}

const MARK_ATTR = /([\t\n\f\r ]*)([^\t\n\f\r "'<>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r >]*))?/y

/** タグの中の `data-bp-el` 属性の位置（前の空白を含む）。緩く読む（書いた人の書いた印を落とすため）。 */
function bpElAttrs(src: string, t: HtmlTag): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const nameM = /^<\/?[a-zA-Z][^\t\n\f\r />]*/.exec(src.slice(t.start, t.start + 80))
  let i = t.start + (nameM?.[0].length ?? 1)
  const stop = src[t.end - 1] === '>' ? t.end - 1 : t.end
  while (i < stop) {
    MARK_ATTR.lastIndex = i
    const m = MARK_ATTR.exec(src)
    if (!m || m[0].length === 0) {
      i++
      continue
    }
    if ((m[2] as string).toLowerCase() === 'data-bp-el') out.push([i, Math.min(i + m[0].length, stop)])
    i += m[0].length
  }
  return out
}

/**
 * 枠へ渡す写し（adjust）: 開きタグに ` data-bp-el="<番号>"` を足し、書いた人の書いた `data-bp-el` を落とす。
 * `runs` を渡すと、文字の区間の印（`<!--bp:<seq>:<区間>-->`）も同じ写しに付ける（6.2 の adjust）。
 */
export function markTags(
  src: string,
  runMarks: ReadonlyArray<{ at: number; text: string }> = [],
): { html: string; tags: MarkedTag[] } {
  const tags = markedTags(src)
  const edits: Array<{ from: number; to: number; insert: string }> = []
  const marked = new Map(tags.map((t) => [t.start, t]))
  walkHtml(
    src,
    () => undefined,
    (t) => {
      for (const [from, to] of bpElAttrs(src, t)) edits.push({ from, to, insert: '' })
      const m = marked.get(t.start)
      if (m) {
        // 名前の長さはソースのまま（小文字にすると長さが変わる字がある）
        const at =
          t.start +
          (/^<[a-zA-Z][^\t\n\f\r />]*/.exec(src.slice(t.start, t.start + 80))?.[0].length ?? 1 + m.name.length)
        edits.push({ from: at, to: at, insert: ` data-bp-el="${m.el}"` })
      }
      return undefined
    },
  )
  for (const r of runMarks) edits.push({ from: r.at, to: r.at, insert: r.text })
  return { html: applyEdits(src, edits), tags }
}

// ---------------------------------------------------------------------------------------------------------------------
// 差の当て方

/** ソースの `[from, to)` を `insert` に替える差（位置は当てる前のソース）。 */
export interface TextEdit {
  from: number
  to: number
  insert: string
}

/** 差を当てる（重ならない差。順は問わない。同じ位置の挿入は並べた順）。 */
export function applyEdits(src: string, edits: readonly TextEdit[]): string {
  const sorted = edits.map((e, k) => ({ ...e, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)
  let out = ''
  let at = 0
  for (const e of sorted) {
    if (e.from < at) throw new Error('overlapping edits')
    out += src.slice(at, e.from) + e.insert
    at = e.to
  }
  return out + src.slice(at)
}

/**
 * 差を、位置で書く相手（Yjs の文字など）に、後ろから当てる（前の差の位置がずれないように）。同じ位置の挿入は、並べた順の
 * 文字になるよう逆の順に入れる。1回の取引の中で呼ぶ。
 */
export function applyEditsWith(
  edits: readonly TextEdit[],
  del: (from: number, length: number) => void,
  ins: (at: number, text: string) => void,
) {
  const sorted = edits.map((e, k) => ({ ...e, k })).sort((a, b) => b.from - a.from || b.to - a.to || b.k - a.k)
  for (const e of sorted) {
    if (e.to > e.from) del(e.from, e.to - e.from)
    if (e.insert !== '') ins(e.from, e.insert)
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 書き戻し（8.2）

/** 覚え: 開きタグの頭 `<` と末尾 `>` の今の位置（画面が Yjs の相対位置から直した数）と、覚えた時の名前。 */
export interface TagAnchor {
  head: number | null
  tail: number | null
  name: string
}

/** 覚えを作る（今のソースで、印 `el` の開きタグの頭と末尾）。 */
export function tagAnchorOf(src: string, el: number): TagAnchor | null {
  const t = markedTags(src)[el]
  if (!t || src[t.end - 1] !== '>') return null
  return { head: t.start, tail: t.end - 1, name: t.name }
}

/** 書き戻しで変えるもの。`null` は消す。 */
export interface TagChange {
  /** 宣言（5.2 の表のものだけ）。 */
  style?: Readonly<Record<string, string | null>>
  /**
   * 属性（`alt`、`<bp-chart>` の `w`・`h`、`img` の `src`、`a` の `href`）。値は素の文字（参照にするのはここ）。
   * 属性は丸ごと入れ替える（8.5 の 7）。
   */
  attrs?: Readonly<Record<string, string | null>>
}

export type TagEditFailure =
  /** 覚えが今のソースで読めない（つぶれた・相手が消した・別のタグになった。8.2 の 1・2） */
  | 'anchor'
  /** タグが厳しく読めない（引用符の無い値など。8.2 の 3） */
  | 'tag'
  /** `style` が小さな文法で読めない（8.2 の 4） */
  | 'style'
  /** 書いてよい宣言・属性でない（5.2） */
  | 'value'
  /** 入れた後の形が期待と違う */
  | 'check'

export type TagEditPlan =
  | {
      ok: true
      /** 1回の取引で当てる差（位置は今のソース）。 */
      edits: TextEdit[]
      /** 当てた後のソース。 */
      next: string
      /** 入れた文字の位置（当てた後のソース。残りかすの後始末に、頭と末尾を覚える）。 */
      inserted: Array<{ from: number; to: number; text: string }>
    }
  | { ok: false; reason: TagEditFailure }

/** 書いてよい属性と値の形。 */
const ATTR_OK: Readonly<Record<string, (tag: string, v: string) => boolean>> = {
  alt: (tag, v) => tag === 'img' && v.length <= 1000,
  w: (tag, v) => tag === 'bp-chart' && /^[1-9]\d{1,3}$/.test(v) && Number(v) >= 80 && Number(v) <= 1280,
  h: (tag, v) => tag === 'bp-chart' && /^[1-9]\d{1,3}$/.test(v) && Number(v) >= 60 && Number(v) <= 720,
  // TJ-9a（8.5 の 7）: `src` は `img` の添付だけ。`href` は `a` で、リンクの決まりを通り、通した結果と同じ文字だけ。
  src: (tag, v) => tag === 'img' && isAttachmentSrc(v),
  href: (tag, v) => tag === 'a' && safeSlideLink(v) === v,
}

/** 属性の値に入れる文字（`&`・`"`・`<`・`>` を参照に。5.2。`'` の引用符の値もあるので `'` も）。 */
export const escapeAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 覚えが今のソースの、生きた開きタグ1つを指すか（8.2 の 2）。指していればそのタグ。 */
function liveTag(src: string, a: TagAnchor): HtmlTag | null {
  const { head, tail } = a
  if (head === null || tail === null || !(head < tail)) return null
  if (src[head] !== '<' || src[tail] !== '>') return null
  let found: HtmlTag | null = null
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.start < head) return t.end > head ? true : undefined // 頭が、前のタグの中に入った
      if (t.start === head) found = t
      return true
    },
  )
  const t = found as HtmlTag | null
  if (!t || t.closing || t.foreign || NO_MARK.has(t.name) || t.end !== tail + 1 || t.name !== a.name) return null
  return t
}

/** 宣言の変え方を、宣言の並びに当てた結果（期待の並び。確かめに使う）。 */
function expectDecls(decls: Array<[string, string]>, set: Readonly<Record<string, string | null>>) {
  const out = decls.slice()
  for (const [name, value] of Object.entries(set)) {
    const idx = out.map((d, i) => (d[0] === name ? i : -1)).filter((i) => i >= 0)
    if (value === null) {
      for (const i of idx.reverse()) out.splice(i, 1)
    } else if (idx.length) {
      out[idx[idx.length - 1] as number] = [name, value]
      for (const i of idx.slice(0, -1).reverse()) out.splice(i, 1)
    } else out.push([name, value])
  }
  return out
}

/**
 * 開きタグの宣言・属性を書き換える差を作る（8.2）。入れる条件（覚え・厳しい読み・小さな文法・書いてよい値）が1つでも外れれば
 * 入れない。宣言は1つずつ、`名前: 値;` を丸ごと入れ替える（同じ名前が複数あれば最後を入れ替え、前を消す。無ければ値の末尾に
 * 足す）。`style` が無ければ名前の直後に ` style="…"` を足す。`style` が2つ以上あれば、最初の1つにまとめる（後ろの宣言の
 * うち、最初に無い名前だけを移す。HTML は2つめの `style` を丸ごと無視するので、移した宣言はここから効き始める。c4 で
 * 2人が足した宣言を両方残すため）。最後に、当てた後のソースを読み直して形を確かめる。
 */
export function planTagEdit(src: string, anchor: TagAnchor, change: TagChange): TagEditPlan {
  const set = change.style ?? {}
  const attrSet = change.attrs ?? {}
  const live = liveTag(src, anchor)
  if (!live) return { ok: false, reason: 'anchor' }
  const tag = readStrictOpenTag(src, live.start)
  if (!tag || tag.end !== live.end) return { ok: false, reason: 'tag' }
  for (const [n, v] of Object.entries(set)) if (v !== null && !isAdjustDecl(n, v)) return { ok: false, reason: 'value' }
  for (const [n, v] of Object.entries(attrSet)) {
    const ok = Object.hasOwn(ATTR_OK, n) ? ATTR_OK[n] : undefined
    if (!ok || (v !== null && !ok(tag.name, v)) || n === 'style') return { ok: false, reason: 'value' }
  }

  const styles = tag.attrs.filter((a) => a.name === 'style')
  const parsed: StyleDecl[][] = []
  for (const s of styles) {
    const d = parseStyleDecls(s.value ?? '')
    if (d === null || s.value === null) return { ok: false, reason: 'style' }
    parsed.push(d)
  }

  const edits: TextEdit[] = []
  const inserted: Array<{ at: number; text: string }> = []
  const insert = (at: number, text: string) => {
    if (text === '') return
    edits.push({ from: at, to: at, insert: text })
    inserted.push({ at, text })
  }
  const decls0: Array<[string, string]> = (parsed[0] ?? []).map((d) => [d.name, d.value])
  // 後ろの `style` から、最初に無い名前だけを移す（同じ名前は最初の方を残す。移したものは新しく効き始める）
  const moved: Array<[string, string]> = []
  for (const d of parsed.slice(1).flat())
    if (!decls0.some(([n]) => n === d.name) && !moved.some(([n]) => n === d.name)) moved.push([d.name, d.value])
  const expected = expectDecls([...decls0, ...moved], set)

  if (styles.length === 0) {
    const names = Object.entries(set).filter(([, v]) => v !== null)
    if (names.length > 0) insert(tag.nameEnd, ` style="${names.map(([n, v]) => declText(n, v as string)).join(' ')}"`)
  } else {
    const first = styles[0] as TagAttr
    const d0 = parsed[0] as StyleDecl[]
    const base = first.valueStart
    for (const s of styles.slice(1)) edits.push({ from: s.lead, to: s.end, insert: '' })
    // 足す宣言: 移す宣言（変えるものは変えた値で）と、最初に無い名前の新しい宣言
    const appended: Array<[string, string]> = []
    for (const [n, v] of moved) {
      if (Object.hasOwn(set, n)) {
        if (set[n] !== null) appended.push([n, set[n] as string])
      } else appended.push([n, v])
    }
    for (const [n, v] of Object.entries(set)) {
      const inFirst = d0.some((d) => d.name === n)
      if (!inFirst && v !== null && !appended.some(([m]) => m === n)) appended.push([n, v])
      if (!inFirst) continue
      const idx = d0.map((d, i) => (d.name === n ? i : -1)).filter((i) => i >= 0)
      const last = idx[idx.length - 1] as number
      for (const i of idx) {
        const d = d0[i] as StyleDecl
        if (i === last && v !== null) {
          const text = declText(n, v)
          edits.push({ from: base + d.start, to: base + d.end, insert: text })
          inserted.push({ at: base + d.start, text })
        } else {
          // 消す: 宣言と、その後ろの空白
          let to = base + d.end
          while (to < first.valueEnd && /\s/.test(src[to] as string)) to++
          edits.push({ from: base + d.start, to, insert: '' })
        }
      }
    }
    if (appended.length > 0) {
      const v = first.value as string
      const lastDecl = d0[d0.length - 1]
      const needSemi =
        lastDecl !== undefined && !lastDecl.closed && !edits.some((e) => e.from === base + lastDecl.start)
      const sep = v.trim() === '' || /\s$/.test(v) ? '' : ' '
      const body = appended.map(([n, x]) => declText(n, x)).join(' ')
      if (needSemi) {
        // `;` の無い最後の宣言の直後に、`;` と足す宣言を1つの差で入れる（`;` も入れた文字に含め、相手が要素を消したとき
        // 後始末で一緒に消えるように。c5・c9）。値の末尾の空白は宣言に含まれるので `;` の前に残る（CSS として正しい）。
        insert(base + (lastDecl as StyleDecl).end, `; ${body}`)
      } else insert(first.valueEnd, `${sep}${body}`)
    }
  }
  for (const [n, v] of Object.entries(attrSet)) {
    const hit = tag.attrs.filter((a) => a.name === n)
    const a = hit[0]
    if (v === null) {
      for (const h of hit) edits.push({ from: h.lead, to: h.end, insert: '' })
      continue
    }
    const text = `${n}="${escapeAttr(v)}"`
    if (a) {
      // 丸ごと入れ替える（名前の頭から値の閉じの引用符まで。8.5 の 7。値の中だけだと、2人が同時に替えた時に値が
      // つながる＝10.6 の d23）。同じ名前が2つ以上あれば、最初を入れ替えて、後ろを消す。前の空白も含めて入れ替える
      // （2人が同時に替えた時、`src="A" src="B"` と空白で分かれて並び、次に書く時に読める。空白が無いと読めない）。
      edits.push({ from: a.lead, to: a.end, insert: ` ${text}` })
      inserted.push({ at: a.lead, text: ` ${text}` })
      for (const h of hit.slice(1)) edits.push({ from: h.lead, to: h.end, insert: '' })
    } else insert(tag.attrsEnd, ` ${text}`)
  }

  if (edits.length === 0) return { ok: true, edits: [], next: src, inserted: [] }
  let next: string
  try {
    next = applyEdits(src, edits)
  } catch {
    return { ok: false, reason: 'check' }
  }
  if (!checkAfter(src, tag, next, expected, attrSet)) return { ok: false, reason: 'check' }
  return { ok: true, edits, next, inserted: insertedAfter(edits, inserted) }
}

/** 入れた文字の、当てた後の位置。 */
function insertedAfter(edits: readonly TextEdit[], ins: ReadonlyArray<{ at: number; text: string }>) {
  const sorted = edits.map((e, k) => ({ ...e, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)
  const out: Array<{ from: number; to: number; text: string }> = []
  let shift = 0
  for (const e of sorted) {
    if (e.insert !== '' && ins.some((x) => x.at === e.from && x.text === e.insert))
      out.push({ from: e.from + shift, to: e.from + shift + e.insert.length, text: e.insert })
    shift += e.insert.length - (e.to - e.from)
  }
  return out
}

/** 入れた後の形の確かめ: 同じ所に同じ名前の開きタグがあり、`style` 以外の属性が変わらず、`style` が期待の並び。 */
function checkAfter(
  src: string,
  before: StrictTag,
  next: string,
  expected: Array<[string, string]>,
  attrSet: Readonly<Record<string, string | null>>,
): boolean {
  const after = readStrictOpenTag(next, before.start)
  if (!after || after.name !== before.name || after.selfClose !== before.selfClose) return false
  // 歩きで、同じ所に開きタグとして読めるか（前の文字が変わっていないので、頭の位置は同じ）
  let seen: HtmlTag | null = null
  walkHtml(
    next,
    () => undefined,
    (t) => {
      if (t.start < before.start) return t.end > before.start ? true : undefined
      if (t.start === before.start) seen = t
      return true
    },
  )
  const t = seen as HtmlTag | null
  if (!t || t.closing || t.end !== after.end || t.name !== before.name) return false
  // タグの後ろのソースが変わっていない
  if (next.slice(after.end) !== src.slice(before.end)) return false
  const strip = (attrs: TagAttr[]) =>
    attrs.filter((a) => a.name !== 'style' && !Object.hasOwn(attrSet, a.name)).map((a) => `${a.name}=${a.value}`)
  if (strip(after.attrs).join('\n') !== strip(before.attrs).join('\n')) return false
  for (const [n, v] of Object.entries(attrSet)) {
    const hit = after.attrs.filter((a) => a.name === n)
    if (v === null ? hit.length !== 0 : hit.length !== 1 || hit[0]?.value !== escapeAttr(v)) return false
  }
  const styles = after.attrs.filter((a) => a.name === 'style')
  if (styles.length > 1) return false
  const got = styles[0] ? parseStyleDecls(styles[0].value ?? '') : []
  if (got === null) return false
  return JSON.stringify(got.map((d) => [d.name, d.value])) === JSON.stringify(expected)
}

// ---------------------------------------------------------------------------------------------------------------------
// 範囲（消す・複製。8.2）

export interface ElementRange {
  /** 開きタグの `<` から、閉じタグの `>` の次まで（閉じの無い要素は開きタグだけ）。 */
  start: number
  end: number
  /** 開きタグの終わり。 */
  openEnd: number
  /** 範囲の中の印の番号（自分を除く。木の順）。 */
  inside: number[]
}

/**
 * 範囲を、釣り合いを厳しく数えて求める（木は作らない）。閉じ忘れ・食い違い・HTML の `<div/>` のような読みの割れる形があれば
 * null（行わない）。
 */
export function elementRange(src: string, anchor: TagAnchor): ElementRange | null {
  const live = liveTag(src, anchor)
  if (!live) return null
  if (VOID.has(live.name) && !live.foreign) return { start: live.start, end: live.end, openEnd: live.end, inside: [] }
  if (live.selfClose) {
    if (live.name === 'svg' || live.name === 'math' || live.foreign)
      return { start: live.start, end: live.end, openEnd: live.end, inside: [] }
    return null
  }
  if (live.rawEnd !== undefined) {
    // 生の文字の要素（`<bp-chart>` など）: 閉じタグまで。閉じていなければ行わない
    if (!live.rawClosed) return null
    return { start: live.start, end: live.rawEnd, openEnd: live.end, inside: [] }
  }
  const marks = new Map(markedTags(src).map((m) => [m.start, m.el]))
  const stack: string[] = [live.name]
  const inside: number[] = []
  let end = -1
  let bad = false
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.start <= live.start) return undefined
      if (t.closing) {
        if (stack[stack.length - 1] !== t.name) {
          bad = true
          return true
        }
        stack.pop()
        if (stack.length === 0) {
          end = t.end
          return true
        }
        return undefined
      }
      const m = marks.get(t.start)
      if (m !== undefined) inside.push(m)
      if (t.rawEnd !== undefined) {
        if (!t.rawClosed) bad = true
        return bad ? true : undefined
      }
      if (t.foreign || t.name === 'svg' || t.name === 'math') {
        if (!t.selfClose) stack.push(t.name)
        return undefined
      }
      if (VOID.has(t.name)) return undefined
      if (t.selfClose) {
        bad = true // HTML の要素の `/>` は閉じにならない（読みが割れる）
        return true
      }
      stack.push(t.name)
      return undefined
    },
  )
  if (bad || end < 0 || src[end - 1] !== '>') return null
  return { start: live.start, end, openEnd: live.end, inside }
}

const sameList = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** 消す（枠の言う `inside` とソースの範囲の中の番号が同じ時だけ）。 */
export function planRemove(src: string, anchor: TagAnchor, inside: readonly number[]): TextEdit | null {
  const r = elementRange(src, anchor)
  if (!r || !sameList(r.inside, inside)) return null
  return { from: r.start, to: r.end, insert: '' }
}

/**
 * 複製: 閉じタグの直後に同じ文字を入れる。自由に置いた物（インラインの `style` に `position: absolute` と px の `left`・`top`）
 * は、写しの `left`・`top` を 16 px ずらす。照らしは消すと同じ。
 */
export function planDuplicate(src: string, anchor: TagAnchor, inside: readonly number[]): TextEdit | null {
  const r = elementRange(src, anchor)
  if (!r || !sameList(r.inside, inside)) return null
  let copy = src.slice(r.start, r.end)
  const tag = readStrictOpenTag(src, r.start)
  const styles = tag?.attrs.filter((a) => a.name === 'style') ?? []
  const decls = styles.length === 1 ? parseStyleDecls(styles[0]?.value ?? '') : null
  if (tag && decls) {
    const get = (n: string) => [...decls].reverse().find((d) => d.name === n)?.value
    const num = (v: string | undefined) => (v && /^-?\d+(\.\d+)?px$/.test(v) ? Number.parseFloat(v) : null)
    const l = num(get('left'))
    const t = num(get('top'))
    if (get('position') === 'absolute' && l !== null && t !== null) {
      const shifted = planTagEdit(
        copy,
        { head: 0, tail: tag.end - tag.start - 1, name: tag.name },
        { style: { left: adjustPx(l + 16), top: adjustPx(t + 16) } },
      )
      // ずらせない（範囲の外など）時は、ずらさずに写す
      if (shifted.ok) copy = shifted.next
    }
  }
  return { from: r.end, to: r.end, insert: copy }
}

// ---------------------------------------------------------------------------------------------------------------------
// 残りかす（8.2・9.4・10.4 の c5・c9）

/**
 * 自分が入れた文字（`text`。今の位置 `[from, to)`。画面が相対位置から直した数）が、生きた開きタグの中に無くなっていれば、
 * それを消す差を返す。まだタグの中・文字が変わった（ほかの人が触った）・位置が読めない時は null（触らない）。
 */
export function findResidue(
  src: string,
  piece: { from: number | null; to: number | null; text: string },
): TextEdit | null {
  const { from, to, text } = piece
  if (from === null || to === null || to - from !== text.length || src.slice(from, to) !== text) return null
  let inTag = false
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.end <= from) return undefined
      // 開きタグの名前の後〜 `>` の前に、丸ごと入っているか
      if (!t.closing && t.start < from && to < t.end && src[t.end - 1] === '>') inTag = true
      return true
    },
  )
  return inTag ? null : { from, to, insert: '' }
}
