// スライドへのエージェントの書き込みの計画（TL-3。SPEC v07 5.3・5.5）。部屋の `#editSlides` が、await をはさまずに呼ぶ。
//
// 流れ（ボードの board/ops/plan.ts、文書の doc/ops/engine.ts と同じ考え）:
//   1. 形を確かめる（request.ts）。
//   2. 今の部屋の文書で照らす（**名指ししたスライド・欄だけ**。3章「改訂番号」）:
//        - スライドが生きているか。`:x` があれば「そのスライドは消された」（`slide_deleted`。L8 の (2): 取り消しで足し直した
//          スライドは新しい ID なので、古い ID は消された扱い）。どこにも無ければ `slide_not_found`。
//        - set_slot は欄の番号、set_layout はスライドの番号、delete_slide はスライドと全部の欄の番号が、`base_version` より
//          後に変わっていたら断る（`slot_changed`・`slide_changed`。人が今打っている欄への書き込みは、ここで断られる）。
//          ほかのスライド・欄の変化は見ない（人が別の欄を打っていても、通る）。
//   3. 写し（scratch）の上で、順に当てる。並び・型・消す・複製は `@app/slides` の関数。欄の書き込みは、**中身のある、前から
//      ある欄なら、文書のエンジン（DocEngine）をタブ＝欄で呼び、ブロックの違う所だけを書く**（変わらないブロックは Yjs の上で
//      同じもののまま。同じ種類のブロックは文字の違う所だけ。入れ直すブロックに後から届いた人の文字は、文書と同じく部屋が
//      救う。TL-1 の申し送り）。人が触っているブロックを入れ直す書き込みは `block_busy`。空の欄と、この依頼で足した
//      スライドの欄は、丸ごと書く。
//   4. 写しの上の全部の更新を1つにまとめて返す（部屋が「確かめる → 保存する → 当てる → 配る」。全部成功か全部失敗）。
//   下見（承認の画面）: スライドごとに「どの欄が、何から何に」（Markdown の文字）と、型・並びの変化。承認に結びつける
//   番号（名指ししたスライド・欄、足す・動かす先のスライド）。

import { type DocNode, docModel, stripIds } from '@app/editor'
import {
  addSlide,
  createDeck,
  deletedSlideIds,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  fitSlide,
  type LayoutName,
  type NewSlide,
  type Random,
  readSlides,
  readSlotNodes,
  SLIDES_KEY,
  SLOT_NAMES,
  type SlotName,
  SlidesError,
  setLayout,
  setSlotNodes,
  moveSlide,
  slidesKv,
  slotRootName,
  slotsOf,
  slotTabId,
  writeSlotMarkdown,
} from '@app/slides'
import * as Y from 'yjs'
import { makeScratch, type Op as DocOp } from '../../doc/ops/engine'
import type { DocSession } from '../../doc/ops/session'
import {
  type NewSlideInput,
  parseNewSlots,
  parseSlot,
  readCreateSlides,
  readSlidesOps,
  type SlidesOp,
  type SlidesProblem,
  type SlotNote,
} from './request'

export type RevOf = (id: string) => number | null

export interface SlidesPlanContext {
  /** 今の改訂番号。 */
  version: number
  /** スライドの ID か欄のタブの ID の、最後の改訂番号（部屋の kv。まだ無ければ null）。 */
  revOf: RevOf
  /** 文書の土台（エンジン、ブロックの番号、人が触っているか）。スライドの部屋にも作られる（TL-2）。 */
  session: DocSession | null
  /** 下見では、人が触っているかを見ない（実行の時に見る）。 */
  ignoreBusy?: boolean
  random?: Random
}

export interface SlidesOpResult {
  op: number
  /** 書いたスライド（足す・複製は新しい ID）。 */
  slide: string
  slot?: SlotName
  /** 何も変わらなかった。 */
  unchanged?: true
  /** 黙って変えたこと（題の `# ` を外した、など。L5）。 */
  notes?: { slot: SlotName; notes: SlotNote[]; slide?: string }[]
  /** 作る（slides_create）: 並びの順のスライドの ID。 */
  slides?: string[]
}

/** 承認の画面の行（スライド1枚）。文字は Markdown（画面は文字として出す）。 */
export interface SlideChangeRow {
  slide: string
  change: 'add' | 'edit' | 'move' | 'delete'
  /** 書いた後の並びの番号（消すときは消す前の番号）。 */
  number: number
  layout: LayoutName
  /** 型が変わったときの前の型。 */
  layoutBefore?: LayoutName
  /** 並びの位置が変わった。 */
  moved?: true
  /**
   * 変わった欄（足す・消すは、中身のある欄の全部）。型が見せていない欄（隠れた欄）も出す（`hidden`。承認する人が、見えない
   * 欄の変化も見られるように）。空の欄は null。
   */
  slots: { name: SlotName; before: string | null; after: string | null; hidden?: true }[]
}

export interface SlidesSummary {
  added: number
  edited: number
  moved: number
  deleted: number
}

export interface SlotWarning {
  slide: string
  slot: SlotName
  warning: 'overflow'
}

export type SlidesPlan =
  | {
      ok: true
      /** 部屋に当てる更新（何も変わらなければ null）。 */
      update: Uint8Array | null
      results: SlidesOpResult[]
      changes: SlideChangeRow[]
      summary: SlidesSummary
      /** 承認に結びつける ID（スライドの ID と欄のタブの ID）。 */
      bound: string[]
      warnings: SlotWarning[]
    }
  | {
      ok: false
      status: 404 | 409 | 413 | 422
      error: 'conflict' | 'busy' | 'invalid' | 'deck_full' | 'too_large' | 'not_found'
      message: string
      fix: string
      problems: SlidesProblem[]
    }

const CONFLICT = new Set(['slide_changed', 'slot_changed', 'slide_deleted'])

function failWith(problems: SlidesProblem[]): Extract<SlidesPlan, { ok: false }> {
  const p = problems.slice(0, 50)
  if (p.some((x) => x.reason === 'block_busy')) {
    return {
      ok: false,
      status: 409,
      error: 'busy',
      message: 'A person is typing in a block this change would rewrite. Nothing was written.',
      fix: 'Wait for "retry_after_ms" and send it again, or change only the words without changing the block type.',
      problems: p,
    }
  }
  if (p.some((x) => CONFLICT.has(x.reason))) {
    const gone = p.some((x) => x.reason === 'slide_deleted')
    return {
      ok: false,
      status: 409,
      error: 'conflict',
      message: gone
        ? 'A slide you named was deleted (a slide brought back by undo gets a new id). Nothing was written.'
        : 'A slide or slot you named changed after "base_version" (a person may be editing it). Nothing was written.',
      fix: 'Read the deck again with slides_read and send the change with the new ids and version.',
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'too_many_slides')) {
    return {
      ok: false,
      status: 413,
      error: 'deck_full',
      message: 'The deck would have more slides than it can hold. Nothing was written.',
      fix: 'Delete slides you no longer need, or start a new deck.',
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'too_long')) {
    return {
      ok: false,
      status: 413,
      error: 'too_large',
      message: 'A slot or the request is too long. Nothing was written.',
      fix: 'Write less in each slot, or split the request.',
      problems: p,
    }
  }
  if (p.every((x) => x.reason === 'slide_not_found')) {
    return {
      ok: false,
      status: 404,
      error: 'not_found',
      message: 'A slide you named is not in this deck. Nothing was written.',
      fix: 'Read the deck with slides_read and use the ids it returns.',
      problems: p,
    }
  }
  return {
    ok: false,
    status: 422,
    error: 'invalid',
    message: 'The change does not apply. Nothing was written.',
    fix: 'Fix the parts named in problems and send it again. "allowed" lists what a slot can hold.',
    problems: p,
  }
}

// ---------------------------------------------------------------------------------------------
// 欄の書き込み（ブロックの違う所だけ）
// ---------------------------------------------------------------------------------------------

const keyOf = (node: DocNode) => JSON.stringify(stripIds([node])[0])
const mdOf = (nodes: DocNode[]) => writeSlotMarkdown(stripIds(nodes))

/** 古いブロックの並びを新しい並びにする、文書のエンジンの操作（LCS で、同じブロックはそのまま残す）。大きすぎれば null。 */
export function blockOps(oldBlocks: { id: string; node: DocNode }[], fresh: DocNode[]): DocOp[] | null {
  const n = oldBlocks.length
  const m = fresh.length
  if (n * m > 250_000) return null
  const a = oldBlocks.map((b) => keyOf(b.node))
  const b = fresh.map(keyOf)
  // LCS の表（後ろから）。
  const t: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!)
    }
  }
  const ops: DocOp[] = []
  let anchor: string | null = null
  let i = 0
  let j = 0
  let gapOld: number[] = []
  let gapNew: number[] = []
  const flush = () => {
    const k = Math.min(gapOld.length, gapNew.length)
    for (let x = 0; x < k; x++) {
      const id = oldBlocks[gapOld[x]!]!.id
      ops.push({ op: 'replace_block', id, markdown: mdOf([fresh[gapNew[x]!]!]) })
      anchor = id
    }
    for (let x = k; x < gapOld.length; x++) ops.push({ op: 'delete_block', id: oldBlocks[gapOld[x]!]!.id })
    if (gapNew.length > k) {
      ops.push({ op: 'insert_after', after: anchor, markdown: mdOf(gapNew.slice(k).map((y) => fresh[y]!)) })
    }
    gapOld = []
    gapNew = []
  }
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush()
      anchor = oldBlocks[i]!.id
      i++
      j++
    } else if (j >= m || (i < n && t[i + 1]![j]! >= t[i]![j + 1]!)) {
      gapOld.push(i++)
    } else {
      gapNew.push(j++)
    }
  }
  flush()
  return ops
}

const sameNodes = (x: DocNode[], y: DocNode[]) => JSON.stringify(stripIds(x)) === JSON.stringify(stripIds(y))

type SlotWrite = { ok: true; changed: boolean } | { ok: false; problem: Omit<SlidesProblem, 'op'> }

/** 写しの上で、欄を `nodes` にする。 */
function writeSlot(
  scratch: Y.Doc,
  slideId: string,
  slot: SlotName,
  nodes: DocNode[],
  wholesale: boolean,
  ctx: SlidesPlanContext,
): SlotWrite {
  const current = readSlotNodes(scratch, slideId, slot)
  if (sameNodes(current, nodes)) return { ok: true, changed: false }
  const tab = slotTabId(slideId, slot)
  const session = ctx.session
  if (!wholesale && current.length > 0 && session) {
    const root = docModel.root(scratch, tab)
    const oldBlocks = docModel
      .blocks(root)
      .map((b) => ({ id: docModel.blockId(b), node: docModel.toNode(b) }))
      .filter((b): b is { id: string; node: DocNode } => b.id !== null)
    const ops = oldBlocks.length === docModel.blocks(root).length ? blockOps(oldBlocks, nodes) : null
    if (ops && ops.length > 0) {
      const busy = ctx.ignoreBusy ? () => null : (id: string) => session.busy(id)
      const plan = session.engine.plan(
        scratch,
        { base_version: ctx.version, tab, ops },
        { version: ctx.version, tracker: session.tracker, busy, tabIds: [tab] },
      )
      if (!plan.ok) {
        const busyP = plan.problems.find((p) => p.reason === 'block_busy')
        if (busyP) {
          return {
            ok: false,
            problem: {
              reason: 'block_busy',
              slide: slideId,
              slot,
              ...(busyP.retry_after_ms !== undefined ? { retry_after_ms: busyP.retry_after_ms } : {}),
              detail: busyP.detail ?? 'a person is typing in this slot',
            },
          }
        }
        // ほかの失敗（ID の重なりの手当て前など）は、丸ごと書く形に倒す（中身は同じになる）。
      } else {
        for (const step of plan.steps) Y.applyUpdate(scratch, step.update)
        if (sameNodes(readSlotNodes(scratch, slideId, slot), nodes)) return { ok: true, changed: true }
        // Markdown の往復で形がずれた（隣り合うリストがまとまる、など）: 残りを丸ごと書いて、中身をそろえる。
      }
    }
  }
  setSlotNodes(scratch, slideId, slot, nodes)
  return { ok: true, changed: true }
}

// ---------------------------------------------------------------------------------------------
// 下見の行
// ---------------------------------------------------------------------------------------------

interface SlotSnap {
  /** 中身（Markdown。空の欄は null）。 */
  md: string | null
  /** 型が見せていない欄（中身は残る。L3）。 */
  hidden: boolean
}

interface SlideSnap {
  number: number
  layout: LayoutName
  order: string
  slots: Map<SlotName, SlotSnap>
}

/**
 * 下見の材料: スライドごとに、型が見せる欄と、**型が見せていなくても中身のある欄（隠れた欄）**の全部（レビュー1往復めの中:
 * 1つの依頼の中で型を替えて隠れた欄へ書き、型を戻すと、見せる欄だけの下見では承認する人に見えないまま書けた）。
 */
function snapOf(doc: Y.Doc, ids: Set<string>): Map<string, SlideSnap> {
  const out = new Map<string, SlideSnap>()
  for (const s of readSlides(doc)) {
    if (!ids.has(s.id)) continue
    const shown = slotsOf(s.layout)
    const filled = filledSlots(doc, s.id)
    const slots = new Map<SlotName, SlotSnap>()
    for (const name of SLOT_NAMES) {
      if (!shown.includes(name) && !filled.includes(name)) continue
      const md = mdOf(readSlotNodes(doc, s.id, name))
      slots.set(name, { md: md === '' ? null : md, hidden: !shown.includes(name) })
    }
    out.set(s.id, { number: s.number, layout: s.layout, order: s.order, slots })
  }
  return out
}

type SlotRow = SlideChangeRow['slots'][number]

const slotRow = (name: SlotName, before: string | null, after: string | null, hidden: boolean): SlotRow => ({
  name,
  before,
  after,
  ...(hidden ? { hidden: true as const } : {}),
})

function changeRows(before: Map<string, SlideSnap>, after: Map<string, SlideSnap>, ids: string[]): SlideChangeRow[] {
  const rows: SlideChangeRow[] = []
  for (const id of ids) {
    const b = before.get(id)
    const a = after.get(id)
    if (!b && !a) continue
    if (!b && a) {
      rows.push({
        slide: id,
        change: 'add',
        number: a.number,
        layout: a.layout,
        slots: [...a.slots].filter(([, v]) => v.md !== null).map(([name, v]) => slotRow(name, null, v.md, v.hidden)),
      })
      continue
    }
    if (b && !a) {
      rows.push({
        slide: id,
        change: 'delete',
        number: b.number,
        layout: b.layout,
        slots: [...b.slots].filter(([, v]) => v.md !== null).map(([name, v]) => slotRow(name, v.md, null, v.hidden)),
      })
      continue
    }
    const x = b as SlideSnap
    const y = a as SlideSnap
    const slots = SLOT_NAMES.filter((n) => x.slots.has(n) || y.slots.has(n))
      .map((name) => {
        const was = x.slots.get(name)
        const now = y.slots.get(name)
        // 隠れているかは、書いた後の型で（後に無ければ前の型で）。
        return slotRow(name, was?.md ?? null, now?.md ?? null, now ? now.hidden : (was?.hidden ?? false))
      })
      .filter((r) => r.before !== r.after)
    const moved = x.order !== y.order
    const layoutChanged = x.layout !== y.layout
    if (!moved && !layoutChanged && slots.length === 0) continue
    rows.push({
      slide: id,
      change: layoutChanged || slots.length > 0 ? 'edit' : 'move',
      number: y.number,
      layout: y.layout,
      ...(layoutChanged ? { layoutBefore: x.layout } : {}),
      ...(moved ? { moved: true as const } : {}),
      slots,
    })
  }
  return rows.sort((p, q) => p.number - q.number || (p.change === 'delete' ? -1 : 1))
}

// ---------------------------------------------------------------------------------------------
// 計画
// ---------------------------------------------------------------------------------------------

function liveIds(doc: Y.Doc): Set<string> {
  return new Set(readSlides(doc).map((s) => s.id))
}

/** スライドを指す ID の確かめ（今の部屋の文書で）。 */
function missing(id: string, live: Set<string>, gone: Set<string>, op: number): SlidesProblem | null {
  if (live.has(id)) return null
  return gone.has(id)
    ? {
        op,
        reason: 'slide_deleted',
        slide: id,
        detail: 'this slide was deleted; a slide brought back by undo has a new id (read the deck again)',
      }
    : { op, reason: 'slide_not_found', slide: id }
}

export function planSlidesEdit(doc: Y.Doc, body: Record<string, unknown>, ctx: SlidesPlanContext): SlidesPlan {
  if (body.create !== undefined) return planCreate(doc, body.create, ctx)
  const base = body.base_version
  if (!Number.isSafeInteger(base) || (base as number) < 0) {
    return failWith([{ op: -1, reason: 'bad_request', detail: 'base_version must be an integer of 0 or more' }])
  }
  const baseVersion = base as number
  if (baseVersion > ctx.version) return failWith([{ op: -1, reason: 'base_version_in_future' }])
  const read = readSlidesOps(body.ops)
  if ('problems' in read) return failWith(read.problems)
  const ops = read.ops

  // 2. 照らす（今の部屋の文書で。名指ししたものだけ）。
  const live = liveIds(doc)
  const gone = new Set(deletedSlideIds(doc))
  const problems: SlidesProblem[] = []
  const bound = new Set<string>()
  const changedAfter = (id: string) => {
    const r = ctx.revOf(id) ?? 0
    return r > baseVersion ? r : null
  }
  for (const [i, op] of ops.entries()) {
    const after = 'after' in op && typeof op.after === 'string' ? op.after : null
    if (after !== null) {
      const p = missing(after, live, gone, i)
      if (p) problems.push(p)
      else bound.add(after)
    }
    if (!('slide' in op)) continue
    const p = missing(op.slide, live, gone, i)
    if (p) {
      problems.push(p)
      continue
    }
    bound.add(op.slide)
    if (op.op === 'set_slot') {
      const tab = slotTabId(op.slide, op.slot)
      bound.add(tab)
      const r = changedAfter(tab)
      if (r !== null)
        problems.push({ op: i, reason: 'slot_changed', slide: op.slide, slot: op.slot, changed_at_version: r })
    } else if (op.op === 'set_layout') {
      const r = changedAfter(op.slide)
      if (r !== null) problems.push({ op: i, reason: 'slide_changed', slide: op.slide, changed_at_version: r })
    } else if (op.op === 'delete_slide') {
      const r = changedAfter(op.slide)
      if (r !== null) problems.push({ op: i, reason: 'slide_changed', slide: op.slide, changed_at_version: r })
      for (const slot of SLOT_NAMES) {
        const tab = slotTabId(op.slide, slot)
        if (!doc.share.has(slotRootName(op.slide, slot))) continue
        bound.add(tab)
        const rs = changedAfter(tab)
        if (rs !== null) problems.push({ op: i, reason: 'slot_changed', slide: op.slide, slot, changed_at_version: rs })
      }
    } else if (op.op === 'duplicate_slide') {
      // 写す中身は全部の欄（隠れた欄も）。空の欄も結びつける（承認の後に人が書いた中身を、見ないまま写さない。レビュー軽2）。
      for (const slot of SLOT_NAMES) bound.add(slotTabId(op.slide, slot))
    }
  }
  if (problems.length) return failWith(problems)

  // 3. 写しの上で当てる。
  const scratch = makeScratch(doc)
  const updates: Uint8Array[] = []
  scratch.on('update', (u: Uint8Array) => updates.push(u))
  const fresh = new Set<string>()
  const touched: string[] = []
  const touch = (id: string) => {
    if (!touched.includes(id)) touched.push(id)
  }
  const results: SlidesOpResult[] = []
  const random = ctx.random !== undefined ? { random: ctx.random } : {}
  try {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i] as SlidesOp
      const stop = (p: Omit<SlidesProblem, 'op'>) => failWith([{ op: i, ...p }])
      try {
        switch (op.op) {
          case 'add_slide': {
            const parsed = parseNewSlots(op.layout, op.slots ?? {}, { op: i })
            if ('problems' in parsed) return failWith(parsed.problems)
            const slide: NewSlide = { layout: op.layout, slots: parsed.nodes }
            const id = addSlide(scratch, slide, { ...(op.after !== undefined ? { after: op.after } : {}), ...random })
            fresh.add(id)
            touch(id)
            results.push({ op: i, slide: id, ...(parsed.notes.length ? { notes: parsed.notes } : {}) })
            break
          }
          case 'duplicate_slide': {
            const id = duplicateSlide(scratch, op.slide, random)
            fresh.add(id)
            touch(id)
            results.push({ op: i, slide: id })
            break
          }
          case 'set_layout': {
            const cur = readSlides(scratch).find((s) => s.id === op.slide)
            touch(op.slide)
            if (cur?.layout === op.layout) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            setLayout(scratch, op.slide, op.layout)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'move_slide': {
            if (op.after === op.slide)
              return stop({ reason: 'bad_request', slide: op.slide, detail: 'a slide cannot be placed after itself' })
            const list = readSlides(scratch)
            const at = list.findIndex((s) => s.id === op.slide)
            const prev = at > 0 ? (list[at - 1] as { id: string }).id : null
            touch(op.slide)
            if (prev === op.after) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            moveSlide(scratch, op.slide, op.after, random)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'delete_slide':
            deleteSlide(scratch, op.slide)
            touch(op.slide)
            results.push({ op: i, slide: op.slide })
            break
          case 'set_slot': {
            const cur = readSlides(scratch).find((s) => s.id === op.slide)
            if (!cur) return stop({ reason: 'slide_not_found', slide: op.slide })
            const shown = slotsOf(cur.layout)
            if (!shown.includes(op.slot)) {
              return stop({
                reason: 'slot_not_in_layout',
                slide: op.slide,
                slot: op.slot,
                layout_slots: shown,
                detail: `the ${cur.layout} layout shows ${shown.join(', ')}; change the layout first (set_layout)`,
              })
            }
            const parsed = parseSlot(op.slot, op.markdown)
            if (!parsed.ok) {
              return stop({
                reason: parsed.reason,
                slide: op.slide,
                slot: op.slot,
                detail: parsed.detail,
                allowed: parsed.allowed,
              })
            }
            const w = writeSlot(scratch, op.slide, op.slot, parsed.nodes, fresh.has(op.slide), ctx)
            if (!w.ok) return failWith([{ op: i, ...w.problem }])
            touch(op.slide)
            results.push({
              op: i,
              slide: op.slide,
              slot: op.slot,
              ...(w.changed ? {} : { unchanged: true as const }),
              ...(parsed.notes.length ? { notes: [{ slot: op.slot, notes: parsed.notes }] } : {}),
            })
            break
          }
        }
      } catch (err) {
        if (err instanceof SlidesError) {
          if (err.code === 'too_many_slides')
            return stop({ reason: 'too_many_slides', detail: err.message.slice(0, 200) })
          if (err.code === 'no_slide' || err.code === 'bad_position')
            return stop({ reason: 'slide_not_found', detail: err.message.slice(0, 200) })
          return stop({ reason: 'bad_request', detail: err.message.slice(0, 200) })
        }
        throw err
      }
    }
    return finish(doc, scratch, updates, results, touched, [...bound])
  } finally {
    scratch.destroy()
  }
}

function finish(
  doc: Y.Doc,
  scratch: Y.Doc,
  updates: Uint8Array[],
  results: SlidesOpResult[],
  touched: string[],
  bound: string[],
): Extract<SlidesPlan, { ok: true }> {
  const ids = new Set(touched)
  const changes = changeRows(snapOf(doc, ids), snapOf(scratch, ids), touched)
  const summary: SlidesSummary = { added: 0, edited: 0, moved: 0, deleted: 0 }
  for (const c of changes) {
    if (c.change === 'add') summary.added++
    else if (c.change === 'delete') summary.deleted++
    else if (c.change === 'move') summary.moved++
    else summary.edited++
  }
  const warnings: SlotWarning[] = []
  for (const s of readSlides(scratch)) {
    if (!ids.has(s.id)) continue
    for (const f of fitSlide(scratch, s))
      if (f.overflow) warnings.push({ slide: s.id, slot: f.slot, warning: 'overflow' })
  }
  const update = changes.length === 0 || updates.length === 0 ? null : Y.mergeUpdates(updates)
  return { ok: true, update, results, changes, summary, bound, warnings }
}

function planCreate(doc: Y.Doc, raw: unknown, ctx: SlidesPlanContext): SlidesPlan {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).some((k) => k !== 'slides')) {
    return failWith([{ op: -1, reason: 'bad_request', detail: 'create must be { slides: [...] }' }])
  }
  const read = readCreateSlides((raw as { slides?: unknown }).slides ?? [])
  if ('problems' in read) return failWith(read.problems)
  // 空のデッキにだけ作る（同じ依頼の送り直し・承認の後に人が足していたら、作らない）。
  if (doc.share.has(SLIDES_KEY) && slidesKv(doc).size > 0) {
    return failWith([
      { op: -1, reason: 'not_empty', detail: 'the deck already has slides; use slides_edit (add_slide)' },
    ])
  }
  const parsed = parseCreate(read.slides)
  if ('problems' in parsed) return failWith(parsed.problems)
  const scratch = makeScratch(doc)
  const updates: Uint8Array[] = []
  scratch.on('update', (u: Uint8Array) => updates.push(u))
  try {
    const ids = createDeck(scratch, parsed.slides, ctx.random !== undefined ? { random: ctx.random } : {})
    const notes = parsed.notes.flatMap((n) =>
      ids[n.index] ? [{ slide: ids[n.index] as string, slot: n.slot, notes: n.notes }] : [],
    )
    const results: SlidesOpResult[] = [
      {
        op: 0,
        slide: ids[0] ?? '',
        slides: ids,
        ...(notes.length ? { notes } : {}),
      },
    ]
    return finish(doc, scratch, updates, results, ids, [])
  } catch (err) {
    if (err instanceof SlidesError && err.code === 'too_many_slides') {
      return failWith([{ op: -1, reason: 'too_many_slides', detail: err.message.slice(0, 200) }])
    }
    throw err
  } finally {
    scratch.destroy()
  }
}

/** 作る中身の欄を読む（本体の道具も、作る前に使う）。 */
export function parseCreate(
  slides: NewSlideInput[],
):
  | { slides: NewSlide[]; notes: { index: number; slot: SlotName; notes: SlotNote[] }[] }
  | { problems: SlidesProblem[] } {
  const out: NewSlide[] = []
  const notes: { index: number; slot: SlotName; notes: SlotNote[] }[] = []
  const problems: SlidesProblem[] = []
  for (const [index, s] of slides.entries()) {
    const p = parseNewSlots(s.layout, s.slots ?? {}, { op: -1, slide_index: index })
    if ('problems' in p) {
      problems.push(...p.problems)
      continue
    }
    out.push({ layout: s.layout, slots: p.nodes })
    for (const n of p.notes) notes.push({ index, ...n })
  }
  return problems.length ? { problems } : { slides: out, notes }
}

/** 承認の後、実行の前の確かめ: 結びつけた番号が今と違う・スライドが生きていないものを返す。空なら実行してよい。 */
export function staleSlides(
  doc: Y.Doc,
  expected: readonly (readonly [string, number])[],
  revOf: RevOf,
): { id: string; changed_at_version: number | null }[] {
  const live = liveIds(doc)
  const out: { id: string; changed_at_version: number | null }[] = []
  for (const [id, ver] of expected) {
    const rev = revOf(id) ?? 0
    // 欄のタブの ID は `<スライドの ID>-<欄>`。スライドが生きていることも見る。
    const slideId = id.includes('-') ? id.slice(0, id.lastIndexOf('-')) : id
    if (!live.has(slideId) || rev !== ver) out.push({ id, changed_at_version: revOf(id) })
  }
  return out
}

export function boundSlideRevs(ids: readonly string[], revOf: RevOf): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of ids) out[id] = revOf(id) ?? 0
  return out
}
