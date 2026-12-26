// 打ちながら書式に変わる（8.5 の 10）と、書式を残した貼り付け（8.5 の 11）の純粋な関数（TJ-9a。画面・枠は TJ-9d）。
//
// - planRule: 打った字 T を見て、リスト・印・リンクに変える計画（当たらなければ `none` ＝ `key_none`）。
// - 枠の側の読み手（クリップボードの HTML を、DOM を作らずに読む。J19）は、枠が `@app/shared` を読まないので
//   `packages/content/src/slide/paste-read.ts` に置く（TJ-9d）。
// - validatePaste: 本体の側。枠から来た貼る形を厳しく確かめる（J18）。1つでも外れたら知らせごと捨てる。
// - pasteTextRules: 貼った文字の決まり（`**字**` → 太字 など。リストには変えない）。
// - planPaste: 貼る形を、ソースに入れる差にする（①〜④）。
//
// 入れる文字は、本体が決まった表から作る（文字は `escapeRunText`、属性は `href` だけで `escapeAttr`）。

import { decodeRun, escapeRunText } from './html-runs'
import {
  planRuleList,
  type StructFail,
  structInternals,
  type StructOptions,
  type StructPlan,
  type StructResult,
  type StructSel,
} from './html-struct'
import { escapeAttr, readStrictOpenTag, type TagAnchor, type TextEdit } from './html-tags'
import { SLIDE_LINK_MAX, safeSlideLink } from './slide-link'

const {
  resolve,
  finish,
  chain,
  children,
  noAttrs,
  listCtx,
  textDiff,
  hasDirectText,
  isFail,
  fail,
  underAny,
  markAncestor,
} = structInternals

// ---------------------------------------------------------------------------------------------------------------------
// 打ちながら書式に変わる（8.5 の 10）

/** T に当てる形。今の型の欄（Tiptap 3.35.0）の入力の決まりと同じ。 */
export const RULE_PATTERNS = {
  BULLET: /^\s*([-+*])\s$/,
  ORDERED_ONE: /^1\.\s$/,
  BOLD_STAR: /(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/,
  BOLD_UNDER: /(?:^|\s)(__(?!\s+__)((?:[^_]+))__(?!\s+__))$/,
  ITALIC_STAR: /(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))$/,
  ITALIC_UNDER: /(?:^|\s)(_(?!\s+_)((?:[^_]+))_(?!\s+_))$/,
  CODE_TICK: /(^|[^`])`([^`]+)`(?!`)$/,
} as const

const CODE_LIKE = new Set(['code', 'pre', 'svg', 'math'])
const LINK_BLOCKERS = new Set(['a', 'code', 'pre', 'svg', 'math'])

type RuleMark = { re: RegExp; kind: 'bold' | 'italic' | 'code'; sym: number; tag: string }
const RULE_MARKS: readonly RuleMark[] = [
  { re: RULE_PATTERNS.BOLD_STAR, kind: 'bold', sym: 2, tag: 'strong' },
  { re: RULE_PATTERNS.BOLD_UNDER, kind: 'bold', sym: 2, tag: 'strong' },
  { re: RULE_PATTERNS.ITALIC_STAR, kind: 'italic', sym: 1, tag: 'em' },
  { re: RULE_PATTERNS.ITALIC_UNDER, kind: 'italic', sym: 1, tag: 'em' },
  { re: RULE_PATTERNS.CODE_TICK, kind: 'code', sym: 1, tag: 'code' },
]

/**
 * 打ちながらの書式（`key: 'rule'`）。選びに幅がある時・当たらない時は `none`（枠へ `key_none`）。表を上から見て、当たった
 * 最初の1つを行う。
 */
export function planRule(src: string, anchor: TagAnchor, sel: StructSel): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null || c.from === null || c.to === null) return fail('none')
  if (c.from !== c.to) return fail('none')
  const text = c.run.text ?? ''
  const T = text.slice(0, sel.to).replace(/ /g, ' ')
  const E = c.nodes[c.e]!
  const at = (offset: number) => {
    const d = decodeRun(src.slice(c.run!.start, c.run!.end))
    return d ? c.run!.start + (d.map[offset] as number) : null
  }

  // リスト（`- `・`1. `）: カーソルの区間が、E の最初の中身
  const bullet = RULE_PATTERNS.BULLET.test(T)
  const ordered = !bullet && RULE_PATTERNS.ORDERED_ONE.test(T)
  if ((bullet || ordered) && c.run.start === E.openEnd && c.runParent === c.e) {
    const r = planRuleList(src, anchor, sel, { from: c.run.start, to: c.to }, bullet ? 'ul' : 'ol')
    if (r.ok) return r
  }

  // 印（`**字**`・`*字*`・`` `字` ``）
  if (!underAny(c, CODE_LIKE, c.e)) {
    for (const m of RULE_MARKS) {
      const hit = m.re.exec(T)
      if (!hit) continue
      const whole = m.kind === 'code' ? `\`${hit[2]}\`` : (hit[1] as string)
      const s = m.kind === 'code' ? hit.index + (hit[1] as string).length : hit.index + hit[0].length - whole.length
      const e = T.length
      if (markAncestor(c, m.kind) >= 0) return fail('none')
      const a0 = at(s)
      const a1 = at(s + m.sym)
      const b0 = at(e - m.sym)
      const b1 = at(e)
      if (a0 === null || a1 === null || b0 === null || b1 === null) return fail('none')
      const symbols = whole.slice(0, m.sym) + whole.slice(whole.length - m.sym)
      // 消すのは記号の字そのもの（参照で書かれた記号は変えない）
      if (src.slice(a0, a1) + src.slice(b0, b1) !== symbols) return fail('none')
      const edits: TextEdit[] = [
        { from: a0, to: a1, insert: `<${m.tag}>` },
        { from: b0, to: b1, insert: `</${m.tag}>` },
      ]
      const r = finish(src, 'rule_mark', edits, E, { caret: { src: b1, after: true }, text: 'any' })
      if (!r.ok) return r
      // (iii) の読み替え: 前の文字から、消した記号を除いた物と同じ
      const d = textDiff(src, r.next, edits)
      if (!d || d.deleted !== symbols || d.inserted !== '') return fail('check')
      return r
    }
  }

  // URL と空白
  if (/ $/.test(T) && !underAny(c, LINK_BLOCKERS, c.e)) {
    const word = /(\S+) $/.exec(T)
    if (word && /^https?:\/\//i.test(word[1] as string)) {
      const url = safeSlideLink(word[1] as string)
      const ws = word.index
      const we = word.index + (word[1] as string).length
      const p0 = at(ws)
      const p1 = at(we)
      if (url && p0 !== null && p1 !== null) {
        const edits: TextEdit[] = [
          { from: p0, to: p0, insert: `<a href="${escapeAttr(url)}">` },
          { from: p1, to: p1, insert: '</a>' },
        ]
        const r = finish(src, 'rule_link', edits, E, { caret: { src: c.to }, text: 'same' })
        if (!r.ok) return r
        const tag = readStrictOpenTag(r.next, r.inserted[0]!.from)
        const v = tag?.attrs.find((x) => x.name === 'href')?.value
        if (tag?.name !== 'a' || v == null || decodeRun(v)?.text !== url) return fail('check')
        return r
      }
    }
  }
  return fail('none')
}

// ---------------------------------------------------------------------------------------------------------------------
// 貼る形（8.5 の 11 の (2)）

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

/** 上限（仮。8.5 の 11 の (3)）。 */
export const PASTE_LIMITS = {
  blocks: 200,
  inlines: 200,
  chars: 65_536,
  href: SLIDE_LINK_MAX,
  /** これを越える `text/html` は読まずに `text/plain` を使う。 */
  html: 1_048_576,
} as const

const isBr = (x: PasteInline): x is { br: true } => 'br' in x

/** 制御の字・改行・タブを空白に（`t` の決まり）。 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御の字を空白に直すための式
const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ')

// ---------------------------------------------------------------------------------------------------------------------
// 本体の確かめ（J18）

export type PasteCheck =
  | { ok: true; over: true }
  | { ok: true; over: false; plain: boolean; lossy: boolean; blocks: PasteBlock[] }
  | { ok: false; why: string }

const own = (o: object, k: string) => Object.hasOwn(o, k)
const keysOnly = (o: object, allowed: readonly string[]) => Object.keys(o).every((k) => allowed.includes(k))
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/**
 * 枠から来た `paste` を確かめる（信用しないデータ）。`type`・`seq` は呼ぶ側が先に確かめる（ここでは鍵として許すだけ）。
 * 外れたら `ok: false`（知らせごと捨てる）。`a` が決まりを通らなければ、その印だけ落として `lossy`。
 */
export function validatePaste(msg: unknown): PasteCheck {
  const no = (why: string): PasteCheck => ({ ok: false, why })
  if (!isObj(msg)) return no('shape')
  if (!keysOnly(msg, ['type', 'seq', 'plain', 'lossy', 'over', 'blocks'])) return no('key')
  if (own(msg, 'type') && msg.type !== 'paste') return no('type')
  const { plain, lossy, over, blocks } = msg
  if (typeof plain !== 'boolean' || typeof lossy !== 'boolean' || typeof over !== 'boolean') return no('flag')
  if (!Array.isArray(blocks)) return no('blocks')
  if (over) return blocks.length === 0 ? { ok: true, over: true } : no('over_blocks')
  if (blocks.length < 1 || blocks.length > PASTE_LIMITS.blocks) return no('blocks_count')
  let chars = 0
  let dropped = false
  const out: PasteBlock[] = []
  for (const b of blocks) {
    if (!isObj(b) || !keysOnly(b, ['k', 'lvl', 'ord', 'inl'])) return no('block_key')
    if (b.k !== 'p' && b.k !== 'li') return no('block_k')
    if (own(b, 'lvl') && b.lvl !== 1 && b.lvl !== 2) return no('block_lvl')
    if (own(b, 'ord') && typeof b.ord !== 'boolean') return no('block_ord')
    if (b.k === 'p' && (own(b, 'lvl') || own(b, 'ord'))) return no('block_p_list')
    if (!Array.isArray(b.inl) || b.inl.length > PASTE_LIMITS.inlines) return no('block_inl')
    const inl: PasteInline[] = []
    for (const x of b.inl) {
      if (!isObj(x)) return no('inline')
      if (own(x, 'br')) {
        if (!keysOnly(x, ['br']) || x.br !== true) return no('inline_br')
        inl.push({ br: true })
        continue
      }
      if (!keysOnly(x, ['t', 'b', 'i', 'c', 'a'])) return no('inline_key')
      if (typeof x.t !== 'string' || x.t.length < 1) return no('inline_t')
      for (const f of ['b', 'i', 'c'] as const) if (own(x, f) && x[f] !== true) return no(`inline_${f}`)
      if (own(x, 'a') && typeof x.a !== 'string') return no('inline_a')
      chars += x.t.length
      if (chars > PASTE_LIMITS.chars) return no('chars')
      const item: { t: string; b?: true; i?: true; c?: true; a?: string } = { t: cleanText(x.t) }
      if (x.b === true) item.b = true
      if (x.i === true) item.i = true
      if (x.c === true) item.c = true
      if (typeof x.a === 'string') {
        const url = x.a.length <= PASTE_LIMITS.href ? safeSlideLink(x.a) : null
        if (url) item.a = url
        else dropped = true
      }
      inl.push(item)
    }
    const blk: PasteBlock = { k: b.k, inl }
    if (b.k === 'li') {
      if (b.lvl === 1 || b.lvl === 2) blk.lvl = b.lvl
      if (typeof b.ord === 'boolean') blk.ord = b.ord
    }
    out.push(blk)
  }
  return { ok: true, over: false, plain, lossy: lossy || dropped, blocks: out }
}

// ---------------------------------------------------------------------------------------------------------------------
// 貼った文字の決まり（8.5 の 11 の (5)。10 の形の、末の `$` を外した物）

type TextInline = { t: string; b?: true; i?: true; c?: true; a?: string }

const TEXT_RULES: ReadonlyArray<{ re: RegExp; mark: 'b' | 'i' | 'c'; code?: true }> = [
  { re: /(?:^|\s)(\*\*(?!\s+\*\*)([^*]+)\*\*(?!\s+\*\*))/g, mark: 'b' },
  { re: /(?:^|\s)(__(?!\s+__)([^_]+)__(?!\s+__))/g, mark: 'b' },
  { re: /(?:^|\s)(\*(?!\s+\*)([^*]+)\*(?!\s+\*))/g, mark: 'i' },
  { re: /(?:^|\s)(_(?!\s+_)([^_]+)_(?!\s+_))/g, mark: 'i' },
  { re: /(^|[^`])`([^`]+)`(?!`)/g, mark: 'c', code: true },
]

function splitByRule(x: TextInline, rule: (typeof TEXT_RULES)[number]): TextInline[] {
  if (x.c) return [x]
  const out: TextInline[] = []
  const base = (t: string): TextInline => ({ ...x, t })
  let last = 0
  rule.re.lastIndex = 0
  for (let m = rule.re.exec(x.t); m; m = rule.re.exec(x.t)) {
    const whole = rule.code ? `\`${m[2]}\`` : (m[1] as string)
    const s = rule.code ? m.index + (m[1] as string).length : m.index + m[0].length - whole.length
    const inner = m[2] as string
    if (s > last) out.push(base(x.t.slice(last, s)))
    const marked: TextInline = { ...x, t: inner }
    marked[rule.mark] = true
    out.push(marked)
    last = s + whole.length
    // 頭の1字（空白・記号の前の字）を次の当たりで使えるように、次は末から
    rule.re.lastIndex = last
  }
  if (last === 0) return [x]
  if (last < x.t.length) out.push(base(x.t.slice(last)))
  return out
}

function splitUrls(x: TextInline): TextInline[] {
  if (x.c || x.a !== undefined) return [x]
  const out: TextInline[] = []
  const re = /(^|\s)(https?:\/\/\S+)/gi
  let last = 0
  for (let m = re.exec(x.t); m; m = re.exec(x.t)) {
    // 全角の句読点・閉じ括弧から後ろ（`https://a.jp/x。次へ` の「。次へ」）と、末の半角の句読点・閉じ括弧はリンクにしない
    let word = (m[2] as string).replace(/[」』）】。、！？][\s\S]*$/u, '')
    // 末の `)`・`]` は、URL の中の開き括弧と数が合わない時だけ外す（`…/Foo_(bar)` は切らない）
    for (;;) {
      const w = word.replace(/[.,;:!?]+$/, '')
      const last = w[w.length - 1]
      const pair = last === ')' ? '(' : last === ']' ? '[' : null
      if (pair && w.split(last).length > w.split(pair).length) word = w.slice(0, -1)
      else {
        word = w
        break
      }
    }
    if (!/^https?:\/\/[^/]/i.test(word)) continue
    const url = safeSlideLink(word)
    if (!url) continue
    const s = m.index + (m[1] as string).length
    if (s > last) out.push({ ...x, t: x.t.slice(last, s) })
    out.push({ ...x, t: word, a: url })
    last = s + word.length
  }
  if (last === 0) return [x]
  if (last < x.t.length) out.push({ ...x, t: x.t.slice(last) })
  return out
}

/** `c` の付いていない `t` に、貼った文字の決まりを当てる（リストには変えない）。 */
export function pasteTextRules(blocks: readonly PasteBlock[]): PasteBlock[] {
  return blocks.map((b) => {
    let items: PasteInline[] = b.inl
    for (const rule of TEXT_RULES) {
      items = items.flatMap((x): PasteInline[] => (isBr(x) ? [x] : splitByRule(x, rule)))
    }
    items = items.flatMap((x): PasteInline[] => (isBr(x) ? [x] : splitUrls(x)))
    return { ...b, inl: items.filter((x) => isBr(x) || x.t.length > 0) }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// 当て方（8.5 の 11 の (5)）

/** 貼った後のカーソルの印（中身に入らない字。`validatePaste` で制御の字は空白になる）。 */
const CARET = '\u0000'

interface Skip {
  b: boolean
  i: boolean
  c: boolean
  a: boolean
  /** `code`・`pre`・`svg`・`math` の中: 文字だけ。 */
  plain: boolean
  /** 貼る側のリンクを落とした（すでに `a` の中）。落としたら lossy にする。 */
  lost?: boolean
}

/** 中身の HTML と、その中の文字（後の確かめの (iii) に使う）。 */
function inlineHtml(inl: readonly PasteInline[], skip: Skip): { html: string; text: string } {
  let html = ''
  let text = ''
  for (const x of inl) {
    if (isBr(x)) {
      if (skip.plain) {
        html += ' '
        text += ' '
      } else html += '<br>'
      continue
    }
    const t = escapeRunText(cleanText(x.t))
    text += t
    if (skip.plain) {
      html += t
      continue
    }
    let h = t
    if (x.c && !skip.c) h = `<code>${h}</code>`
    if (x.i && !skip.i) h = `<em>${h}</em>`
    if (x.b && !skip.b) h = `<strong>${h}</strong>`
    if (x.a !== undefined) {
      const url = skip.a ? null : safeSlideLink(x.a)
      if (url) h = `<a href="${escapeAttr(url)}">${h}</a>`
      else skip.lost = true
    }
    html += h
  }
  return { html, text }
}

const hasMarks = (blocks: readonly PasteBlock[]) =>
  blocks.some((b) => b.inl.some((x) => isBr(x) || x.b || x.i || x.c || x.a !== undefined))

/** ③ のリストの作り方。続いた項目（`li`）を、`<ul>`・`<ol>` に。文字の末の位置（カーソル用）に CARET を置ける。 */
function listsHtml(items: readonly PasteBlock[], skip: Skip, caretAtEnd: boolean): { html: string; text: string } {
  // 1段め: ord が変われば別のリスト。2段め: 直前の1段めの末に入れ子で
  type L1 = { ord: boolean; items: Array<{ inl: PasteInline[]; sub: { ord: boolean; items: PasteInline[][] } | null }> }
  const lists: L1[] = []
  for (const b of items) {
    const ord = b.ord === true
    const l1 = lists[lists.length - 1]
    const prev = l1?.items[l1.items.length - 1]
    if (b.lvl === 2 && prev) {
      if (!prev.sub) prev.sub = { ord, items: [] }
      prev.sub.items.push(b.inl)
      continue
    }
    if (!l1 || l1.ord !== ord) lists.push({ ord, items: [{ inl: b.inl, sub: null }] })
    else l1.items.push({ inl: b.inl, sub: null })
  }
  let html = ''
  let text = ''
  lists.forEach((l, li) => {
    const tag = l.ord ? 'ol' : 'ul'
    html += `<${tag}>`
    l.items.forEach((it, ii) => {
      const lastItem = li === lists.length - 1 && ii === l.items.length - 1
      const h = inlineHtml(it.inl, skip)
      html += `<li>${h.html}`
      text += h.text
      if (it.sub) {
        const st = it.sub.ord ? 'ol' : 'ul'
        html += `<${st}>`
        it.sub.items.forEach((s, si) => {
          const sh = inlineHtml(s, skip)
          html += `<li>${sh.html}${caretAtEnd && lastItem && si === it.sub!.items.length - 1 ? CARET : ''}</li>`
          text += sh.text
        })
        html += `</${st}>`
      } else if (caretAtEnd && lastItem) html += CARET
      html += '</li>'
    })
    html += `</${tag}>`
  })
  return { html, text }
}

export type PastePlan = StructPlan & { lossy: boolean; case: 1 | 2 | 3 | 4 }

/**
 * 貼る（`validatePaste` を通した blocks）。選びに幅があれば、その文字を消して置き換える（`paste_replace`）。
 * `rules`: 貼った文字の決まりを当てるか（既定は当てる）。
 */
export function planPaste(
  src: string,
  anchor: TagAnchor,
  sel: StructSel,
  blocksIn: readonly PasteBlock[],
  opts: StructOptions & { rules?: boolean } = {},
): PastePlan | StructFail {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null || c.from === null || c.to === null) return fail('cross_runs')
  if (blocksIn.length === 0) return fail('none')
  const blocks = opts.rules === false ? blocksIn.map((b) => ({ ...b })) : pasteTextRules(blocksIn)
  const from = c.from
  const to = c.to
  const op = from < to ? 'paste_replace' : 'paste'
  const E = c.nodes[c.e]!
  const all = chain(c.nodes, c.runParent)
  const plainOnly = all.some((k) => CODE_LIKE.has(c.nodes[k]!.name))
  const skip: Skip = {
    b: markAncestor(c, 'bold') >= 0,
    i: markAncestor(c, 'italic') >= 0,
    c: markAncestor(c, 'code') >= 0,
    a: all.some((k) => c.nodes[k]!.name === 'a'),
    plain: plainOnly,
  }
  const selText = src.slice(from, to)

  const done = (
    kase: 1 | 2 | 3 | 4,
    edits: TextEdit[],
    scope: { start: number; end: number },
    expectText: string,
    lossy: boolean,
    lists: boolean,
  ): PastePlan | StructFail => {
    // CARET を外して、カーソルの位置を出す
    let caretAt: { edit: number; k: number } | null = null
    const clean = edits.map((e, n) => {
      const k = e.insert.indexOf(CARET)
      if (k < 0) return e
      caretAt = { edit: n, k }
      return { ...e, insert: e.insert.slice(0, k) + e.insert.slice(k + 1) }
    })
    let caret: { next: number } | { src: number; after: boolean }
    if (caretAt) {
      const { edit, k } = caretAt as { edit: number; k: number }
      const e = clean[edit]!
      // その差の頭の、当てた後の位置 + k
      let d = 0
      for (const o of clean) if (o !== e && o.from < e.from) d += o.insert.length - (o.to - o.from)
      caret = { next: e.from + d + k }
    } else caret = { src: to, after: true }
    const r = finish(src, op, clean, scope, { caret, text: 'any', lists })
    if (!r.ok) return r
    // (iii) の読み替え: 前の文字から選びを除き、貼った文字を足した物と同じ
    const d = textDiff(src, r.next, clean)
    if (!d || d.deleted !== selText || d.inserted !== expectText) return fail('check')
    return { ...r, lossy: lossy || skip.lost === true, case: kase }
  }

  const one = (inl: readonly PasteInline[]) => inlineHtml(inl, skip)
  const lossyLevel = blocks.some((b) => b.lvl === 2)

  // ① 1つだけ
  if (blocks.length === 1) {
    const h = one(blocks[0]!.inl)
    return done(1, [{ from, to, insert: h.html + CARET }], E, h.text, plainOnly && hasMarks(blocks), false)
  }

  // 文字だけの所（code・pre・svg・math の中）: ブロックは空白でつなぐ
  if (plainOnly) {
    const parts = blocks.map((b) => one(b.inl))
    const html = parts.map((p) => p.html).join(' ')
    const text = parts.map((p) => p.text).join(' ')
    return done(4, [{ from, to, insert: html + CARET }], E, text, true, false)
  }

  // ② 項目の中
  const L = listCtx(c, opts)
  if (!isFail(L)) {
    const rp = c.nodes[c.runParent]!
    let sep: string | null = null
    if (c.runParent === L.li) sep = '</li><li>'
    else if (
      rp.name === 'p' &&
      rp.parent === L.li &&
      noAttrs(src, rp) &&
      children(c.nodes, L.li)[0] === c.runParent &&
      !hasDirectText(src, c.nodes, L.li)
    )
      sep = '</p></li><li><p>'
    if (sep !== null) {
      const parts = blocks.map((b) => one(b.inl))
      const html = parts.map((p) => p.html).join(sep)
      const text = parts.map((p) => p.text).join('')
      const listOrd = c.nodes[L.list]!.name === 'ol'
      const lossy = lossyLevel || blocks.some((b) => b.k === 'li' && (b.ord === true) !== listOrd)
      return done(2, [{ from, to, insert: html + CARET }], c.nodes[L.outer]!, text, lossy, true)
    }
  }

  // ③ 段落の中
  const parentIsLi = E.parent >= 0 && c.nodes[E.parent]!.name === 'li'
  if (E.name === 'p' && noAttrs(src, E) && !parentIsLi && c.runParent === c.e) {
    // 続いた項目を1つの塊に
    type Seg = { k: 'p'; b: PasteBlock } | { k: 'list'; items: PasteBlock[] }
    const segs: Seg[] = []
    for (const b of blocks) {
      const last = segs[segs.length - 1]
      if (b.k === 'li') {
        if (last?.k === 'list') last.items.push(b)
        else segs.push({ k: 'list', items: [b] })
      } else segs.push({ k: 'p', b })
    }
    const firstEmpty = src.slice(E.openEnd, from).trim() === ''
    const lastEmpty = src.slice(to, E.closeStart).trim() === ''
    const edits: TextEdit[] = []
    let before = ''
    let beforeText = ''
    let after = ''
    let afterText = ''
    // 前半が空で最初がリスト → E の前へ。後半が空で最後がリスト → E の後ろへ（空の <p></p> を作らない）
    let head = 0
    let tail = segs.length
    if (firstEmpty && segs[0]?.k === 'list') {
      const h = listsHtml(segs[0].items, skip, segs.length === 1)
      before = h.html
      beforeText = h.text
      head = 1
    }
    if (lastEmpty && tail > head && segs[tail - 1]?.k === 'list') {
      const s = segs[tail - 1] as { k: 'list'; items: PasteBlock[] }
      const h = listsHtml(s.items, skip, true)
      after = h.html
      afterText = h.text
      tail--
    }
    let mid = ''
    let midText = ''
    let open = true
    for (let n = head; n < tail; n++) {
      const s = segs[n]!
      const isLastSeg = n === segs.length - 1
      if (s.k === 'p') {
        const h = one(s.b.inl)
        if (n === head) mid += h.html
        else {
          if (open) mid += '</p>'
          mid += `<p>${h.html}`
        }
        if (isLastSeg) mid += CARET
        midText += h.text
        open = true
      } else {
        if (open) mid += '</p>'
        const h = listsHtml(s.items, skip, isLastSeg)
        mid += h.html
        midText += h.text
        open = false
      }
    }
    if (!open) mid += '<p>'
    if (before) edits.push({ from: E.start, to: E.start, insert: before })
    if (mid !== '' || from < to) edits.push({ from, to, insert: mid })
    if (after) edits.push({ from: E.end, to: E.end, insert: after })
    const parent = E.parent >= 0 ? c.nodes[E.parent]! : { start: 0, end: src.length }
    return done(3, edits, parent, beforeText + midText + afterText, false, true)
  }

  // ④ ほか: 全部を <br> でつないで ① と同じに
  const parts = blocks.map((b) => one(b.inl))
  const html = parts.map((p) => p.html).join('<br>')
  const text = parts.map((p) => p.text).join('')
  return done(4, [{ from, to, insert: html + CARET }], E, text, true, false)
}
