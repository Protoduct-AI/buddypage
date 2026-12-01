// スライドの道具（TL-3。SPEC v07 5.3・5.5）の依頼の形と、欄の Markdown の読み方。本体（Worker の道具。作る前の確かめ）と
// 部屋（`#editSlides`。実際に書く前の確かめ）の両方が使う（決まりを2つに書かない）。
//
//   操作（slides_edit の ops）:
//     add_slide        { after?: ID | null, layout, slots?: { 欄: Markdown } }  after を省くと最後、null は先頭
//     set_slot         { slide, slot, markdown }                             欄を丸ごと書く（空の文字は空にする）
//     set_layout       { slide, layout }                                     欄の中身は消さない（隠れるだけ。L3）
//     move_slide       { slide, after: ID | null }
//     delete_slide     { slide }
//     duplicate_slide  { slide }                                             すぐ後ろに写す（隠れた欄も写す）
//   作る（slides_create の中身）: { slides: [{ layout, slots? }] }
//
// **L5**: 題・副題（`line` の欄）の先頭の `# `（見出し1つだけ）は外して読み、外したことを答えに書く。ほかの書式は断る。

import type { DocNode, ReadNote } from '@app/editor'
import {
  isLayoutName,
  isSlideId,
  isSlotName,
  LAYOUT_NAMES,
  type LayoutName,
  MAX_SLIDES,
  readSlotMarkdown,
  SLOT_KIND,
  SLOT_NAMES,
  type SlotName,
  slotsOf,
} from '@app/slides'

/** 1つの依頼の操作の数の上限。 */
export const SLIDES_EDIT_MAX_OPS = 100
/** 1つの依頼の Markdown の合計（文字）。文書の doc_edit と同じ。 */
export const SLIDES_EDIT_MAX_CHARS = 200_000

export const SLIDES_OP_NAMES = [
  'add_slide',
  'set_slot',
  'set_layout',
  'move_slide',
  'delete_slide',
  'duplicate_slide',
] as const
export type SlidesOpName = (typeof SLIDES_OP_NAMES)[number]

export type SlidesOp =
  | { op: 'add_slide'; after?: string | null; layout: LayoutName; slots?: Partial<Record<SlotName, string>> }
  | { op: 'set_slot'; slide: string; slot: SlotName; markdown: string }
  | { op: 'set_layout'; slide: string; layout: LayoutName }
  | { op: 'move_slide'; slide: string; after: string | null }
  | { op: 'delete_slide'; slide: string }
  | { op: 'duplicate_slide'; slide: string }

export interface NewSlideInput {
  layout: LayoutName
  slots?: Partial<Record<SlotName, string>>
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

export interface SlidesProblem {
  /** 何番目の操作か（0から）。依頼の全体なら -1。作るときは何番目のスライドか（`slide_index`）。 */
  op: number
  reason: SlidesReason
  slide?: string
  slot?: SlotName
  slide_index?: number
  /** そのスライド・欄が最後に変わった改訂番号。 */
  changed_at_version?: number
  /** 使える部品（slot_not_allowed のとき）。 */
  allowed?: string
  /** 型が見せる欄（slot_not_in_layout のとき）。 */
  layout_slots?: SlotName[]
  retry_after_ms?: number
  detail?: string
}

/** 答えに添える、黙って変えたことの知らせ。 */
export type SlotNote = 'heading_marker_removed' | ReadNote

export type SlotParse =
  | { ok: true; nodes: DocNode[]; notes: SlotNote[] }
  | { ok: false; reason: 'slot_not_allowed' | 'too_long' | 'bad_request'; detail: string; allowed: string }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 題の欄の先頭の `# `（見出し1つだけ、1行だけ）を外す（L5）。外したら true。 */
function stripTitleHeading(markdown: string): { text: string; removed: boolean } {
  const m = /^#[ \t]+([^\n]*)$/.exec(markdown.replace(/^\n+|\n+$/g, ''))
  if (!m) return { text: markdown, removed: false }
  return { text: (m[1] as string).replace(/[ \t]+#*[ \t]*$/, ''), removed: true }
}

/** 欄の Markdown を、欄の決まりで読む（使えない部品は断って、何が使えるかを返す）。 */
export function parseSlot(slot: SlotName, markdown: unknown): SlotParse {
  const kind = SLOT_KIND[slot]
  if (typeof markdown !== 'string') {
    return {
      ok: false,
      reason: 'bad_request',
      detail: 'markdown must be text',
      allowed: readSlotMarkdown(kind, '').allowed,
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
  }
  const read = readSlotMarkdown(kind, text)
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

/** 形の確かめ（文書は見ない）。誤りを全部返す。正しければ型の付いた操作。 */
export function readSlidesOps(raw: unknown): { ops: SlidesOp[] } | { problems: SlidesProblem[] } {
  const problems: SlidesProblem[] = []
  const bad = (op: number, detail: string, extra: Partial<SlidesProblem> = {}) =>
    problems.push({ op, reason: 'bad_request', detail, ...extra })
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SLIDES_EDIT_MAX_OPS) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: `ops must have 1 to ${SLIDES_EDIT_MAX_OPS} items` }] }
  }
  let total = 0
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
  const layoutOf = (i: number, v: unknown): v is LayoutName => {
    if (isLayoutName(v)) return true
    bad(i, `layout must be one of ${LAYOUT_NAMES.join(', ')}`)
    return false
  }
  const ALLOWED_KEYS: Record<string, string[]> = {
    add_slide: ['op', 'after', 'layout', 'slots'],
    set_slot: ['op', 'slide', 'slot', 'markdown'],
    set_layout: ['op', 'slide', 'layout'],
    move_slide: ['op', 'slide', 'after'],
    delete_slide: ['op', 'slide'],
    duplicate_slide: ['op', 'slide'],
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
        if (!layoutOf(i, r.layout)) return null
        const slots = slotsOf_(i, r.slots)
        if (!slots) return null
        return {
          op: 'add_slide',
          ...(r.after !== undefined ? { after: r.after as string | null } : {}),
          layout: r.layout,
          slots,
        }
      }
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
        if (!slideRef(i, r.slide, 'slide') || !layoutOf(i, r.layout)) return null
        return { op: 'set_layout', slide: r.slide, layout: r.layout }
      case 'move_slide':
        if (!slideRef(i, r.slide, 'slide')) return null
        if (r.after === undefined) {
          bad(i, 'move_slide needs "after" (a slide id, or null for the start)')
          return null
        }
        if (!afterRef(i, r.after)) return null
        return { op: 'move_slide', slide: r.slide, after: r.after }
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
  // 同じ依頼の中の重なり: 同じ欄に2回書く、消すスライドをほかの操作でも名指しする。
  const slotSeen = new Set<string>()
  const deleted = new Map<string, number>()
  ops.forEach((op, i) => {
    if (op.op === 'set_slot') {
      const key = `${op.slide}-${op.slot}`
      if (slotSeen.has(key)) bad(i, 'the same slot is set twice in one request; send one set_slot per slot')
      slotSeen.add(key)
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

/** 作る中身の形の確かめ（`{ slides: [{ layout, slots? }] }`）。 */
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
  /** 1枚を読む（誤りは problems に書いて null）。 */
  const readSlide = (r: unknown, i: number): NewSlideInput | null => {
    const bad = (detail: string) => {
      problems.push({ op: -1, slide_index: i, reason: 'bad_request', detail })
      return null
    }
    if (!isRecord(r)) return bad('each slide must be an object with "layout"')
    const extra = Object.keys(r).find((k) => k !== 'layout' && k !== 'slots')
    if (extra !== undefined) return bad(`a slide does not take "${extra.slice(0, 40)}"`)
    if (!isLayoutName(r.layout)) return bad(`layout must be one of ${LAYOUT_NAMES.join(', ')}`)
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
    return { layout: r.layout, slots }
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
  return problems.length ? { problems } : { slides }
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
