// スライドの道具（TL-3。SPEC v07 5.3・5.5）の依頼の形と、欄の Markdown の読み方。本体（Worker の道具。作る前の確かめ）と
// 部屋（`#editSlides`。実際に書く前の確かめ）の両方が使う（決まりを2つに書かない）。
//
//   操作（slides_edit の ops）:
//     add_slide        { after?: ID | null, layout, slots?: { 欄: Markdown } }  after を省くと最後、null は先頭
//     set_slot         { slide, slot, markdown }                             欄を丸ごと書く（空の文字は空にする）
//     set_layout       { slide, layout }                                     欄の中身は消さない（隠れるだけ。L3）
//     move_slide       { slide, after: ID | null }
//     delete_slide     { slide }
//     duplicate_slide  { slide }                                             すぐ後ろに写す（隠れた欄も、ノートも写す）
//     set_notes        { slide, markdown }                                   発表者ノートを丸ごと書く（TQ-11。空の文字は空に）
//     set_chapter      { slide, title | null }                               このスライドから章を始める・名前を替える・外す
//   add_slide も notes?・chapter? を取る（TQ-11）。
//   HTML のスライド（TG-3。SPEC_slides_ext_v02 7.2）。M2 では、決まりの版が html（4）より前なら `html_not_enabled` で断る:
//     add_slide        { after?, layout: 'html', html, notes?, chapter? }   欄（slots）は付けない
//     set_html         { slide, html }                                       ソースを丸ごと書く（元にした番号が違えば断る）
//     replace_html     { slide, find, replace }                              `find` がソースにちょうど1か所でなければ失敗
//     set_theme        { theme }                                             書いたキーだけ替える（null は既定に戻す）
//     set_css          { css }                                               共通の CSS を丸ごと書く
//   作る（slides_create の中身）: { slides: [{ layout, slots?, notes?, chapter? } | { layout: 'html', html, notes?, chapter? }],
//     theme?, css? }
//
// **L5**: 題・副題（`line` の欄）の先頭の `# `（見出し1つだけ）は外して読み、外したことを答えに書く。ほかの書式は断る。
// **TQ-11**: 題・副題の先頭の `1. `・`2) `・`- `・`+ `・`* ` は、箇条書きではなく文字として読む（「1. 売上の中身」を断らない）。
//   読み返すと `1\. 売上の中身` のように印の前に `\` が付く（Markdown として同じ文字）。本文の表とグラフ（TQ-10 の持ち方）は
//   ここで開ける（`stored` の決まりで読む）。

import type { DocNode, ReadNote } from '@app/editor'
import {
  checkTheme,
  describeThemeProblem,
  HTML_LAYOUT,
  isHtmlLayout,
  isLayoutName,
  isChapterTitle,
  isSlideId,
  isSlotName,
  LAYOUT_NAMES,
  type LayoutName,
  MAX_CHAPTER_CHARS,
  MAX_DECK_CSS_BYTES,
  MAX_DECK_HTML_BYTES,
  MAX_HTML_BYTES,
  MAX_SLIDES,
  NOTES_SLOT,
  readSlotMarkdown,
  SLOT_NAMES,
  type SlotName,
  slotsOf,
  TAB_KIND,
  type TabSlot,
  type ThemePatch,
  utf8Bytes,
} from '@app/slides'

/** 1つの依頼の操作の数の上限。 */
export const SLIDES_EDIT_MAX_OPS = 100
/** 1つの依頼の Markdown の合計（文字）。文書の doc_edit と同じ。 */
export const SLIDES_EDIT_MAX_CHARS = 200_000
/** 1つの依頼の HTML・CSS の文字の合計（UTF-8。`html`・`find`・`replace`・`css`）。デッキのソースの合計の上限と同じ（TG-3）。 */
export const SLIDES_EDIT_MAX_HTML_BYTES = MAX_DECK_HTML_BYTES

export const SLIDES_OP_NAMES = [
  'add_slide',
  'set_slot',
  'set_layout',
  'move_slide',
  'delete_slide',
  'duplicate_slide',
  'set_notes',
  'set_chapter',
  'set_html',
  'replace_html',
  'set_theme',
  'set_css',
] as const
export type SlidesOpName = (typeof SLIDES_OP_NAMES)[number]

export type SlidesOp =
  | {
      op: 'add_slide'
      after?: string | null
      layout: LayoutName
      slots?: Partial<Record<SlotName, string>>
      notes?: string
      chapter?: string
    }
  | { op: 'add_slide'; after?: string | null; layout: 'html'; html: string; notes?: string; chapter?: string }
  | { op: 'set_slot'; slide: string; slot: SlotName; markdown: string }
  | { op: 'set_layout'; slide: string; layout: LayoutName }
  | { op: 'move_slide'; slide: string; after: string | null }
  | { op: 'delete_slide'; slide: string }
  | { op: 'duplicate_slide'; slide: string }
  | { op: 'set_notes'; slide: string; markdown: string }
  | { op: 'set_chapter'; slide: string; title: string | null }
  | { op: 'set_html'; slide: string; html: string }
  | { op: 'replace_html'; slide: string; find: string; replace: string }
  | { op: 'set_theme'; theme: ThemePatch }
  | { op: 'set_css'; css: string }

/** 型に属さない、スライドごとの欄（TQ-11）。HTML のスライドにも付く（M2）。 */
interface NewSlideExtras {
  /** 発表者ノート（Markdown。TQ-11）。 */
  notes?: string
  /** このスライドから始める章の名前（TQ-11）。 */
  chapter?: string
}

export type NewSlideInput =
  | (NewSlideExtras & {
      layout: LayoutName
      slots?: Partial<Record<SlotName, string>>
    })
  | (NewSlideExtras & { layout: 'html'; html: string })

/** 作る中身（slides_create）。テーマと共通の CSS はデッキに1つ（TG-3）。 */
export interface CreateInput {
  slides: NewSlideInput[]
  theme?: ThemePatch
  css?: string
}

/** 断る理由（答えの `problems[].reason`）。 */
export type SlidesReason =
  | 'bad_request'
  | 'base_version_in_future'
  | 'slide_not_found'
  | 'slide_deleted'
  | 'slide_changed'
  | 'slot_changed'
  | 'slot_not_in_layout'
  | 'slot_not_allowed'
  | 'too_many_slides'
  | 'too_long'
  | 'block_busy'
  | 'not_empty'
  // HTML のスライド・テーマ・共通の CSS（TG-3）
  | 'layout_kind_change'
  | 'slot_on_html_slide'
  | 'not_html_slide'
  | 'find_not_found'
  | 'find_ambiguous'
  | 'theme_invalid'
  | 'theme_contrast'
  | 'deck_changed'
  // M2（SPEC_slides_ext_v03 5.4）: 部屋の版が 4 より前は、HTML のスライド・テーマ・共通の CSS を書かない
  | 'html_not_enabled'
  // TJ-11（SPEC_slides_ext_v03 7.7）: 版 5（M4）の後は、型と欄の形（型の枚・`slots`・`set_slot`・`set_layout`）を断る
  | 'layout_removed'
  // TJ-3: `<bp-chart>` が描けない・1枚の数が上限を越える
  | 'chart_invalid'

export interface SlidesProblem {
  /** 何番目の操作か（0から）。依頼の全体なら -1。作るときは何番目のスライドか（`slide_index`）。 */
  op: number
  reason: SlidesReason
  slide?: string
  /** 欄（ノートは `notes`）。 */
  slot?: TabSlot
  slide_index?: number
  /** そのスライド・欄が最後に変わった改訂番号。 */
  changed_at_version?: number
  /** 使える部品（slot_not_allowed のとき）。 */
  allowed?: string
  /** 型が見せる欄（slot_not_in_layout のとき）。 */
  layout_slots?: SlotName[]
  retry_after_ms?: number
  /** `find` が見つかった数（find_ambiguous のとき）。 */
  count?: number
  /** 濃さの比が足りない色の組（theme_contrast のとき。比は小数1桁で切り捨て）。 */
  pair?: { fg: string; bg: string; ratio: number; min: number }
  detail?: string
}

/** 答えに添える、黙って変えたことの知らせ。 */
export type SlotNote = 'heading_marker_removed' | ReadNote

export type SlotParse =
  | { ok: true; nodes: DocNode[]; notes: SlotNote[] }
  | { ok: false; reason: 'slot_not_allowed' | 'too_long' | 'bad_request'; detail: string; allowed: string }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 章の名前の誤りの説明。 */
export const CHAPTER_RULE = `a chapter title is 1 to ${MAX_CHAPTER_CHARS} characters of plain text on one line`

/**
 * 題の欄の、先頭の箇条書き・番号の印を文字にする（TQ-11）: `1. 売上` → `1\. 売上`、`- 項目` → `\- 項目`。題は1行の文字
 * だけなので、印は箇条書きの意味を持てない（前は「numbered list is not allowed」で断っていた）。
 */
function escapeListMarker(text: string): string {
  return text
    .replace(/^([ \t]{0,3})(\d{1,9})([.)])(?=[ \t]|$)/, '$1$2\\$3')
    .replace(/^([ \t]{0,3})([-+*])(?=[ \t]|$)/, '$1\\$2')
}

/** 題の欄の先頭の `# `（見出し1つだけ、1行だけ）を外す（L5）。外したら true。 */
function stripTitleHeading(markdown: string): { text: string; removed: boolean } {
  const m = /^#[ \t]+([^\n]*)$/.exec(markdown.replace(/^\n+|\n+$/g, ''))
  if (!m) return { text: markdown, removed: false }
  return { text: (m[1] as string).replace(/[ \t]+#*[ \t]*$/, ''), removed: true }
}

/**
 * 欄（ノートも）の Markdown を、欄の決まりで読む（使えない部品は断って、何が使えるかを返す）。決まりは持ち方の決まり
 * （`stored`。本文の表とグラフも通す。TQ-11）。
 */
export function parseSlot(slot: TabSlot, markdown: unknown): SlotParse {
  const kind = TAB_KIND[slot]
  if (typeof markdown !== 'string') {
    return {
      ok: false,
      reason: 'bad_request',
      detail: 'markdown must be text',
      allowed: readSlotMarkdown(kind, '', 'stored').allowed,
    }
  }
  const notes: SlotNote[] = []
  let text = markdown
  if (kind === 'line') {
    const t = stripTitleHeading(markdown)
    if (t.removed) {
      text = t.text
      notes.push('heading_marker_removed')
    }
    // 1行の題だけ（改行を含む題は、今までどおり断る）。
    const line = text.replace(/^\n+|\n+$/g, '')
    if (!/[\r\n]/.test(line)) text = escapeListMarker(line)
  }
  const read = readSlotMarkdown(kind, text, 'stored')
  for (const n of read.notes) if (!notes.includes(n)) notes.push(n)
  if (read.problems.length) {
    const tooLong = read.problems.find((p) => p.reason === 'too_long')
    const p = tooLong ?? read.problems[0]!
    return {
      ok: false,
      reason: tooLong ? 'too_long' : 'slot_not_allowed',
      detail: p.detail.slice(0, 200),
      allowed: read.allowed,
    }
  }
  return { ok: true, nodes: read.nodes, notes }
}

/**
 * テーマの書き換え（`set_theme`・作るときの `theme`）を確かめる（TG-3。SPEC_slides_ext_v02 5.3）。色の組は `colors` の
 * キーで丸ごと替わるので、濃さの比は書いた中身だけで決まる（`colors` を書かなければ、今の色は部屋の検査を通ったもの）。
 * 問題は、どの組が・いくつで・いくつ要るか（`describeThemeProblem` の文）を付けて返す。
 */
export function themeProblems(patch: unknown, where: Pick<SlidesProblem, 'op' | 'slide_index'>): SlidesProblem[] {
  if (!isRecord(patch))
    return [{ ...where, reason: 'theme_invalid', detail: 'theme must be an object (colors, fonts, space, radius)' }]
  const checked = checkTheme(patch)
  if (checked.ok) return []
  return checked.problems.map((p) =>
    p.reason === 'contrast'
      ? {
          ...where,
          reason: 'theme_contrast' as const,
          pair: { fg: p.fg, bg: p.bg, ratio: Math.floor(p.ratio * 10) / 10, min: p.min },
          detail: describeThemeProblem(p),
        }
      : { ...where, reason: 'theme_invalid' as const, detail: describeThemeProblem(p).slice(0, 200) },
  )
}

const kib = (n: number) => `${Math.round(n / 1024)} KiB`

/** ソース1枚・共通の CSS の大きさ（UTF-8）。越えていれば問題。 */
export function sourceTooLong(
  what: 'html' | 'css',
  text: string,
  where: Pick<SlidesProblem, 'op' | 'slide_index' | 'slide'>,
): SlidesProblem | null {
  const max = what === 'html' ? MAX_HTML_BYTES : MAX_DECK_CSS_BYTES
  const bytes = utf8Bytes(text)
  if (bytes <= max) return null
  return {
    ...where,
    reason: 'too_long',
    detail:
      what === 'html'
        ? `the source of one HTML slide may be up to ${kib(max)} (UTF-8); this one is ${bytes} bytes`
        : `the shared CSS may be up to ${kib(max)} (UTF-8); this one is ${bytes} bytes`,
  }
}

const LAYOUT_KIND_DETAIL =
  'a layout slide and an HTML slide cannot change into each other; add a new slide with add_slide and delete this one with delete_slide'

/** HTML を書く操作（M2。版 4 より前は `html_not_enabled`）。`add_slide` は `layout: "html"` のときだけ。 */
const HTML_OPS = new Set(['set_html', 'replace_html', 'set_theme', 'set_css'])

const HTML_NOT_ENABLED_DETAIL =
  'HTML slides, the deck theme and shared CSS are not available yet; use layouts (title, section, content, two_column, image_left, image_right)'

/**
 * HTML のスライド・テーマ・共通の CSS を書く部分（M2。SPEC_slides_ext_v03 5.4）。`html` が偽なら、その部分ごとに
 * `html_not_enabled` の問題を返す（形の確かめより先。真なら空）。`html` は `htmlSlidesEnabled(版)` で決めたもの。
 */
export function htmlNotEnabledProblems(
  raw: { ops?: unknown; slides?: unknown; theme?: unknown; css?: unknown },
  html: boolean,
): SlidesProblem[] {
  if (html) return []
  const out: SlidesProblem[] = []
  const no = (where: Pick<SlidesProblem, 'op' | 'slide_index'>) =>
    out.push({ ...where, reason: 'html_not_enabled', detail: HTML_NOT_ENABLED_DETAIL })
  if (Array.isArray(raw.ops)) {
    for (const [i, op] of raw.ops.entries()) {
      if (!isRecord(op)) continue
      if (typeof op.op === 'string' && HTML_OPS.has(op.op)) no({ op: i })
      else if (op.op === 'add_slide' && (isHtmlLayout(op.layout) || op.html !== undefined)) no({ op: i })
      else if (op.op === 'set_layout' && isHtmlLayout(op.layout)) no({ op: i })
    }
  }
  if (Array.isArray(raw.slides)) {
    for (const [i, sl] of raw.slides.entries()) {
      if (isRecord(sl) && (isHtmlLayout(sl.layout) || sl.html !== undefined)) no({ op: -1, slide_index: i })
    }
  }
  if (raw.theme !== undefined || raw.css !== undefined) no({ op: -1 })
  return out
}

/** 型の枚を足そうとした時の、次の手（7.7。英語）。 */
export const LAYOUT_REMOVED_ADD_DETAIL =
  'Layout slides were removed. Write the slide as HTML: {"html": "<div class=\\"slide\\">…</div>"}. Call get_guide for the slides rules and examples.'
/** `set_slot`・`set_layout` の次の手（7.7。英語）。 */
export const LAYOUT_REMOVED_EDIT_DETAIL =
  'This deck now uses HTML slides. Read the slide with slides_read, then change it with replace_html or set_html.'

/** 型の枚を足す形か（6つの型の名前、または `slots`）。`layout: "html"` と `layout` を省いた形は入らない。 */
function isLayoutSlideForm(x: Record<string, unknown>): boolean {
  return isLayoutName(x.layout) || x.slots !== undefined
}

/**
 * 型と欄の形（TJ-11。SPEC_slides_ext_v03 7.7）。`htmlOnly`（版 5。M4 の後）が真なら、作る枚の型・`add_slide` の型か
 * `slots`・`set_slot`・`set_layout` ごとに `layout_removed` の問題を返す（形の確かめ・知らない引数の断りより先。偽なら空）。
 */
export function layoutRemovedProblems(raw: { ops?: unknown; slides?: unknown }, htmlOnly: boolean): SlidesProblem[] {
  if (!htmlOnly) return []
  const out: SlidesProblem[] = []
  if (Array.isArray(raw.ops)) {
    for (const [i, op] of raw.ops.entries()) {
      if (!isRecord(op)) continue
      if (op.op === 'set_slot' || op.op === 'set_layout')
        out.push({ op: i, reason: 'layout_removed', detail: LAYOUT_REMOVED_EDIT_DETAIL })
      else if (op.op === 'add_slide' && isLayoutSlideForm(op))
        out.push({ op: i, reason: 'layout_removed', detail: LAYOUT_REMOVED_ADD_DETAIL })
    }
  }
  if (Array.isArray(raw.slides)) {
    for (const [i, sl] of raw.slides.entries()) {
      if (isRecord(sl) && isLayoutSlideForm(sl))
        out.push({ op: -1, slide_index: i, reason: 'layout_removed', detail: LAYOUT_REMOVED_ADD_DETAIL })
    }
  }
  return out
}

/** 形の確かめ（文書は見ない）。誤りを全部返す。正しければ型の付いた操作。`html`: HTML を書いてよいか（M2）。 */
export function readSlidesOps(raw: unknown, html: boolean): { ops: SlidesOp[] } | { problems: SlidesProblem[] } {
  const gate = htmlNotEnabledProblems({ ops: raw }, html)
  if (gate.length) return { problems: gate }
  const problems: SlidesProblem[] = []
  const bad = (op: number, detail: string, extra: Partial<SlidesProblem> = {}) =>
    problems.push({ op, reason: 'bad_request', detail, ...extra })
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SLIDES_EDIT_MAX_OPS) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: `ops must have 1 to ${SLIDES_EDIT_MAX_OPS} items` }] }
  }
  let total = 0
  let htmlTotal = 0
  const ops: SlidesOp[] = []
  const slideRef = (i: number, v: unknown, name: string): v is string => {
    if (isSlideId(v)) return true
    bad(i, `${name} must be a slide id from slides_read`)
    return false
  }
  const afterRef = (i: number, v: unknown): v is string | null => v === null || slideRef(i, v, 'after')
  const slotsOf_ = (i: number, v: unknown): Partial<Record<SlotName, string>> | null => {
    if (v === undefined) return {}
    if (!isRecord(v)) {
      bad(i, 'slots must be an object of slot name to Markdown')
      return null
    }
    const out: Partial<Record<SlotName, string>> = {}
    for (const [k, md] of Object.entries(v)) {
      if (!isSlotName(k)) {
        bad(i, `unknown slot ${k.slice(0, 40)}; slots are ${SLOT_NAMES.join(', ')}`)
        return null
      }
      if (typeof md !== 'string') {
        bad(i, `slots.${k} must be Markdown text`)
        return null
      }
      total += md.length
      out[k] = md
    }
    return out
  }
  const notesOf = (i: number, v: unknown, name: string): boolean => {
    if (v === undefined) return true
    if (typeof v !== 'string') {
      bad(i, `${name} must be Markdown text ("" empties the notes)`)
      return false
    }
    total += v.length
    return true
  }
  const chapterOf = (i: number, v: unknown, nullable: boolean): boolean => {
    if (v === undefined || (nullable && v === null) || isChapterTitle(v)) return true
    bad(i, nullable ? `title: ${CHAPTER_RULE}, or null to remove the chapter` : `chapter: ${CHAPTER_RULE}`)
    return false
  }
  const layoutOf = (i: number, v: unknown): v is LayoutName => {
    if (isLayoutName(v)) return true
    bad(i, `layout must be one of ${LAYOUT_NAMES.join(', ')}, or html (add_slide only)`)
    return false
  }
  /** HTML・CSS の文字（上限は1枚・CSS ごと。依頼の合計も数える）。 */
  const sourceOf = (i: number, v: unknown, name: string, what: 'html' | 'css', slide?: string): v is string => {
    if (typeof v !== 'string') {
      bad(i, `${name} must be text`)
      return false
    }
    htmlTotal += utf8Bytes(v)
    const long = sourceTooLong(what, v, { op: i, ...(slide !== undefined ? { slide } : {}) })
    if (long) {
      problems.push(long)
      return false
    }
    return true
  }
  const ALLOWED_KEYS: Record<string, string[]> = {
    add_slide: ['op', 'after', 'layout', 'slots', 'html', 'notes', 'chapter'],
    set_slot: ['op', 'slide', 'slot', 'markdown'],
    set_layout: ['op', 'slide', 'layout'],
    move_slide: ['op', 'slide', 'after'],
    delete_slide: ['op', 'slide'],
    duplicate_slide: ['op', 'slide'],
    set_notes: ['op', 'slide', 'markdown'],
    set_chapter: ['op', 'slide', 'title'],
    set_html: ['op', 'slide', 'html'],
    replace_html: ['op', 'slide', 'find', 'replace'],
    set_theme: ['op', 'theme'],
    set_css: ['op', 'css'],
  }
  /** 1つの操作を読む（誤りは `bad` に書いて null）。 */
  const readOp = (r: unknown, i: number): SlidesOp | null => {
    if (!isRecord(r) || typeof r.op !== 'string') {
      bad(i, 'each op must be an object with "op"')
      return null
    }
    const keys = ALLOWED_KEYS[r.op]
    if (!keys) {
      bad(i, `op must be one of ${SLIDES_OP_NAMES.join(', ')}`)
      return null
    }
    const extra = Object.keys(r).find((k) => !keys.includes(k))
    if (extra !== undefined) {
      bad(i, `${r.op} does not take "${extra.slice(0, 40)}"`)
      return null
    }
    switch (r.op) {
      case 'add_slide': {
        if (r.after !== undefined && !afterRef(i, r.after)) return null
        const after = r.after !== undefined ? { after: r.after as string | null } : {}
        if (isHtmlLayout(r.layout)) {
          // HTML のスライド: 欄は無い。ソースだけ（7.1・7.2）。
          if (r.slots !== undefined) {
            bad(i, 'an HTML slide has no slots; put the content in "html"')
            return null
          }
          if (r.html === undefined) {
            bad(i, 'add_slide with layout html needs "html" (the body content of the slide)')
            return null
          }
          if (!sourceOf(i, r.html, 'html', 'html')) return null
          if (!notesOf(i, r.notes, 'notes') || !chapterOf(i, r.chapter, false)) return null
          return { op: 'add_slide', ...after, layout: HTML_LAYOUT, html: r.html, ...extrasOf(r) }
        }
        if (r.html !== undefined) {
          bad(i, '"html" is only for layout html; a layout slide takes "slots"')
          return null
        }
        if (!layoutOf(i, r.layout)) return null
        const slots = slotsOf_(i, r.slots)
        if (!slots) return null
        if (!notesOf(i, r.notes, 'notes') || !chapterOf(i, r.chapter, false)) return null
        return { op: 'add_slide', ...after, layout: r.layout, slots, ...extrasOf(r) }
      }
      case 'set_notes':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (r.markdown === undefined) {
          bad(i, 'set_notes needs "markdown" ("" empties the notes)')
          return null
        }
        if (!notesOf(i, r.markdown, 'markdown')) return null
        return { op: 'set_notes', slide: r.slide, markdown: r.markdown as string }
      case 'set_chapter':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (r.title === undefined) {
          bad(i, 'set_chapter needs "title" (null removes the chapter)')
          return null
        }
        if (!chapterOf(i, r.title, true)) return null
        return { op: 'set_chapter', slide: r.slide, title: r.title as string | null }
      case 'set_slot':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (!isSlotName(r.slot)) {
          bad(i, `slot must be one of ${SLOT_NAMES.join(', ')}`)
          return null
        }
        if (typeof r.markdown !== 'string') {
          bad(i, 'markdown must be text ("" empties the slot)')
          return null
        }
        total += r.markdown.length
        return { op: 'set_slot', slide: r.slide, slot: r.slot, markdown: r.markdown }
      case 'set_layout':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (isHtmlLayout(r.layout)) {
          problems.push({ op: i, reason: 'layout_kind_change', slide: r.slide, detail: LAYOUT_KIND_DETAIL })
          return null
        }
        if (!layoutOf(i, r.layout)) return null
        return { op: 'set_layout', slide: r.slide, layout: r.layout }
      case 'move_slide':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (r.after === undefined) {
          bad(i, 'move_slide needs "after" (a slide id, or null for the start)')
          return null
        }
        if (!afterRef(i, r.after)) return null
        return { op: 'move_slide', slide: r.slide, after: r.after }
      case 'set_html':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (!sourceOf(i, r.html, 'html', 'html', r.slide)) return null
        return { op: 'set_html', slide: r.slide, html: r.html }
      case 'replace_html':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (typeof r.find !== 'string' || r.find === '') {
          bad(i, 'find must be non-empty text that appears exactly once in the source')
          return null
        }
        if (!sourceOf(i, r.find, 'find', 'html', r.slide) || !sourceOf(i, r.replace, 'replace', 'html', r.slide))
          return null
        return { op: 'replace_html', slide: r.slide, find: r.find, replace: r.replace }
      case 'set_theme': {
        const found = themeProblems(r.theme, { op: i })
        if (found.length) {
          problems.push(...found)
          return null
        }
        return { op: 'set_theme', theme: r.theme as ThemePatch }
      }
      case 'set_css':
        if (!sourceOf(i, r.css, 'css', 'css')) return null
        return { op: 'set_css', css: r.css }
      default:
        if (!slideRef(i, r.slide, 'slide')) return null
        return { op: r.op as 'delete_slide' | 'duplicate_slide', slide: r.slide }
    }
  }
  for (const [i, r] of raw.entries()) {
    const op = readOp(r, i)
    if (op) ops.push(op)
  }
  if (total > SLIDES_EDIT_MAX_CHARS) {
    problems.push({
      op: -1,
      reason: 'too_long',
      detail: `one request may carry up to ${SLIDES_EDIT_MAX_CHARS} characters of Markdown (this one has ${total})`,
    })
  }
  if (htmlTotal > SLIDES_EDIT_MAX_HTML_BYTES) {
    problems.push({
      op: -1,
      reason: 'too_long',
      detail: `one request may carry up to ${kib(SLIDES_EDIT_MAX_HTML_BYTES)} of HTML and CSS (UTF-8; this one has ${htmlTotal} bytes)`,
    })
  }
  // 同じ依頼の中の重なり: 同じ欄（ノート・章も）に2回書く、消すスライドをほかの操作でも名指しする。
  const slotSeen = new Set<string>()
  const htmlSeen = new Set<string>()
  let cssSeen = false
  const deleted = new Map<string, number>()
  const TWICE: Partial<Record<SlidesOpName, string>> = {
    set_slot: 'the same slot is set twice in one request; send one set_slot per slot',
    set_notes: 'the same notes are set twice in one request; send one set_notes per slide',
    set_chapter: 'the same chapter is set twice in one request; send one set_chapter per slide',
  }
  ops.forEach((op, i) => {
    const key =
      op.op === 'set_slot'
        ? `${op.slide}-${op.slot}`
        : op.op === 'set_notes'
          ? `${op.slide}-${NOTES_SLOT}`
          : op.op === 'set_chapter'
            ? `${op.slide}:s`
            : null
    if (key !== null) {
      if (slotSeen.has(key)) bad(i, TWICE[op.op] as string)
      slotSeen.add(key)
    }
    if (op.op === 'set_html') {
      if (htmlSeen.has(op.slide)) bad(i, 'the same slide gets set_html twice in one request; send one')
      htmlSeen.add(op.slide)
    }
    if (op.op === 'set_css') {
      if (cssSeen) bad(i, 'set_css appears twice in one request; send one')
      cssSeen = true
    }
    if (op.op === 'delete_slide') deleted.set(op.slide, i)
  })
  ops.forEach((op, i) => {
    const named: string[] = []
    if ('slide' in op) named.push(op.slide)
    if ('after' in op && typeof op.after === 'string') named.push(op.after)
    for (const id of named) {
      const at = deleted.get(id)
      if (at !== undefined && at !== i) {
        problems.push({
          op: i,
          reason: 'bad_request',
          slide: id,
          detail: `op ${at} deletes this slide in the same request; do not name it in other operations`,
        })
        break
      }
    }
  })
  return problems.length ? { problems } : { ops }
}

/** 読んだ notes・chapter（書いたものだけ。形は呼ぶ前に確かめておくこと）。 */
function extrasOf(r: Record<string, unknown>): { notes?: string; chapter?: string } {
  return {
    ...(typeof r.notes === 'string' ? { notes: r.notes } : {}),
    ...(typeof r.chapter === 'string' ? { chapter: r.chapter } : {}),
  }
}

const CREATE_KEYS = ['layout', 'slots', 'html', 'notes', 'chapter']

/** 作る中身の形の確かめ（`{ slides: [{ layout, slots?, notes?, chapter? } | { layout: 'html', html, notes?, chapter? }] }`）。 */
export function readCreateSlides(raw: unknown): { slides: NewSlideInput[] } | { problems: SlidesProblem[] } {
  const problems: SlidesProblem[] = []
  if (!Array.isArray(raw)) return { problems: [{ op: -1, reason: 'bad_request', detail: 'slides must be a list' }] }
  if (raw.length > MAX_SLIDES) {
    return {
      problems: [{ op: -1, reason: 'too_many_slides', detail: `a deck holds at most ${MAX_SLIDES} slides` }],
    }
  }
  const slides: NewSlideInput[] = []
  let total = 0
  let htmlTotal = 0
  /** 1枚を読む（誤りは problems に書いて null）。 */
  const readSlide = (r: unknown, i: number): NewSlideInput | null => {
    const bad = (detail: string) => {
      problems.push({ op: -1, slide_index: i, reason: 'bad_request', detail })
      return null
    }
    if (!isRecord(r)) return bad('each slide must be an object with "layout"')
    const extra = Object.keys(r).find((k) => !CREATE_KEYS.includes(k))
    if (extra !== undefined) return bad(`a slide does not take "${extra.slice(0, 40)}"`)
    if (isHtmlLayout(r.layout)) {
      if (r.slots !== undefined) return bad('an HTML slide has no slots; put the content in "html"')
      if (typeof r.html !== 'string') return bad('a slide with layout html needs "html" (text)')
      htmlTotal += utf8Bytes(r.html)
      const long = sourceTooLong('html', r.html, { op: -1, slide_index: i })
      if (long) {
        problems.push(long)
        return null
      }
      if (r.notes !== undefined && typeof r.notes !== 'string') return bad('notes must be Markdown text')
      if (r.chapter !== undefined && !isChapterTitle(r.chapter)) return bad(`chapter: ${CHAPTER_RULE}`)
      if (typeof r.notes === 'string') total += r.notes.length
      return { layout: HTML_LAYOUT, html: r.html, ...extrasOf(r) }
    }
    if (r.html !== undefined) return bad('"html" is only for layout html; a layout slide takes "slots"')
    if (!isLayoutName(r.layout)) return bad(`layout must be one of ${LAYOUT_NAMES.join(', ')}, or html`)
    const slots: Partial<Record<SlotName, string>> = {}
    if (r.slots !== undefined) {
      if (!isRecord(r.slots)) return bad('slots must be an object of slot name to Markdown')
      for (const [k, md] of Object.entries(r.slots)) {
        if (!isSlotName(k)) return bad(`unknown slot ${k.slice(0, 40)}; slots are ${SLOT_NAMES.join(', ')}`)
        if (typeof md !== 'string') return bad(`slots.${k} must be Markdown text`)
        total += md.length
        slots[k] = md
      }
    }
    if (r.notes !== undefined && typeof r.notes !== 'string') return bad('notes must be Markdown text')
    if (r.chapter !== undefined && !isChapterTitle(r.chapter)) return bad(`chapter: ${CHAPTER_RULE}`)
    if (typeof r.notes === 'string') total += r.notes.length
    return { layout: r.layout, slots, ...extrasOf(r) }
  }
  for (const [i, r] of raw.entries()) {
    const slide = readSlide(r, i)
    if (slide) slides.push(slide)
  }
  if (total > SLIDES_EDIT_MAX_CHARS) {
    problems.push({
      op: -1,
      reason: 'too_long',
      detail: `one request may carry up to ${SLIDES_EDIT_MAX_CHARS} characters of Markdown (this one has ${total})`,
    })
  }
  if (htmlTotal > SLIDES_EDIT_MAX_HTML_BYTES) {
    problems.push({
      op: -1,
      reason: 'too_long',
      detail: `one request may carry up to ${kib(SLIDES_EDIT_MAX_HTML_BYTES)} of HTML and CSS (UTF-8; this one has ${htmlTotal} bytes)`,
    })
  }
  return problems.length ? { problems } : { slides }
}

/** 作る中身の全部（`{ slides, theme?, css? }`。TG-3）。部屋も本体も、これで読む。`html`: HTML を書いてよいか（M2）。 */
export function readCreate(raw: unknown, html: boolean): CreateInput | { problems: SlidesProblem[] } {
  if (!isRecord(raw) || Object.keys(raw).some((k) => k !== 'slides' && k !== 'theme' && k !== 'css')) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: 'create must be { slides, theme?, css? }' }] }
  }
  const gate = htmlNotEnabledProblems(raw, html)
  if (gate.length) return { problems: gate }
  const read = readCreateSlides(raw.slides ?? [])
  const problems = 'problems' in read ? [...read.problems] : []
  if (raw.theme !== undefined) problems.push(...themeProblems(raw.theme, { op: -1 }))
  if (raw.css !== undefined) {
    if (typeof raw.css !== 'string') problems.push({ op: -1, reason: 'bad_request', detail: 'css must be text' })
    else {
      const long = sourceTooLong('css', raw.css, { op: -1 })
      if (long) problems.push(long)
    }
  }
  // 1回の依頼の HTML と CSS の合計（API.md のとおり、CSS も数える。TG-3 レビュー11）。
  if (!problems.length && !('problems' in read) && typeof raw.css === 'string') {
    const total =
      read.slides.reduce((n, x) => n + ('html' in x && typeof x.html === 'string' ? utf8Bytes(x.html) : 0), 0) +
      utf8Bytes(raw.css)
    if (total > SLIDES_EDIT_MAX_HTML_BYTES)
      problems.push({
        op: -1,
        reason: 'too_long',
        detail: `one request may carry up to ${kib(SLIDES_EDIT_MAX_HTML_BYTES)} of HTML and CSS (UTF-8; this one has ${total} bytes)`,
      })
  }
  if (problems.length || 'problems' in read) return { problems }
  return {
    slides: read.slides,
    ...(raw.theme !== undefined ? { theme: raw.theme as ThemePatch } : {}),
    ...(raw.css !== undefined ? { css: raw.css as string } : {}),
  }
}

/** 欄の中身を読む（足す・作るスライドの欄）。型が見せない欄に書くのは断る。問題があれば返す。 */
export function parseNewSlots(
  layout: LayoutName,
  slots: Partial<Record<SlotName, string>>,
  where: Pick<SlidesProblem, 'op' | 'slide_index'>,
):
  | { nodes: Partial<Record<SlotName, DocNode[]>>; notes: { slot: SlotName; notes: SlotNote[] }[] }
  | { problems: SlidesProblem[] } {
  const problems: SlidesProblem[] = []
  const nodes: Partial<Record<SlotName, DocNode[]>> = {}
  const notes: { slot: SlotName; notes: SlotNote[] }[] = []
  const shown = slotsOf(layout)
  for (const [slot, md] of Object.entries(slots) as [SlotName, string][]) {
    if (!shown.includes(slot)) {
      problems.push({
        ...where,
        reason: 'slot_not_in_layout',
        slot,
        layout_slots: shown,
        detail: `the ${layout} layout has no ${slot} slot`,
      })
      continue
    }
    const p = parseSlot(slot, md)
    if (!p.ok) {
      problems.push({ ...where, reason: p.reason, slot, detail: p.detail, allowed: p.allowed })
      continue
    }
    if (p.nodes.length) nodes[slot] = p.nodes
    if (p.notes.length) notes.push({ slot, notes: p.notes })
  }
  return problems.length ? { problems } : { nodes, notes }
}

/** 発表者ノートの Markdown を読む（足す・作るスライドと set_notes）。問題があれば返す。 */
export function parseNotes(
  markdown: string,
  where: Pick<SlidesProblem, 'op' | 'slide_index' | 'slide'>,
): { nodes: DocNode[]; notes: SlotNote[] } | { problems: SlidesProblem[] } {
  const p = parseSlot(NOTES_SLOT, markdown)
  if (!p.ok)
    return { problems: [{ ...where, reason: p.reason, slot: NOTES_SLOT, detail: p.detail, allowed: p.allowed }] }
  return { nodes: p.nodes, notes: p.notes }
}
