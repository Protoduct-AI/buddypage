// スライドの並びの操作と、その取り消し（TL-4。SPEC v07 5.5 の L8 (2)）。DOM を使わない（テストで直に回す）。
//
// 操作は `@app/slides` の関数（足す・消す・動かす・型を替える・複製）だけで書く。部屋の決まり（何を断るか）は変えない。
//
// 取り消しは、この画面が行った操作だけを、この画面が持つ（ほかの人の操作は戻さない）。
// - **消したスライドは、消す前にこの画面が持っていた中身（型と、隠れた欄も含む全部の欄）から、同じ所へ足し直す**。消した印は
//   人の更新では消せないので（部屋が断る。L8 (2)）、**新しい ID になる**。取り消しの履歴の中の古い ID は、新しい ID に読み替える。
// - 戻る中身は「消す前に、この画面に届いていた分」。消す直前に届いていた、ほかの人の打った文は戻る。消した後に、ほかの人が
//   そのスライドへ打った文は戻らない（部屋が掃除で消す。5.2・L8 (3)）。
// - 動かす・型を替えるの取り消しは、そのスライドが生きていれば戻す。消されていれば（ほかの人が消した）、その履歴は捨てる。
// - HTML のスライド（TG-5）も同じ操作で扱う（足す・複製・動かす・消す・取り消し）。写しはソース（`html:<ID>`）と、発表者ノート・
//   章も持つ。型を替える操作は、型のスライドだけ（HTML ⇄ 型の切り替えはしない。v02 の 4.1）。
import type { DocNode } from '@app/editor'
import { stripIds } from '@app/editor'
import {
  type AnySlideView,
  HTML_SLIDE_STARTER,
  htmlRootName,
  isHtmlLayout,
  NOTES_SLOT,
  readAllSlides,
  readSlideHtml,
  type SlideLayout,
  SLOT_NAMES,
  slotRootName,
  addSlide,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  type LayoutName,
  MAX_SLIDES,
  moveSlide,
  readSlotNodes,
  SlidesError,
  type SlotName,
  setLayout,
} from '@app/slides'
import * as Y from 'yjs'

/** この画面が書く取引の印（ほかの人の取引と分ける。エディターの取り消しにも入らない）。 */
export const DECK_ORIGIN = { name: 'slides-deck' } as const

/** 消す前の1枚の写し。 */
export interface SlideSnapshot {
  layout: SlideLayout
  slots: Partial<Record<SlotName, DocNode[]>>
  /** HTML のスライドのソース（TG-5）。 */
  html?: string
  /** 発表者ノート（中身があるときだけ）。 */
  notes?: DocNode[]
  /** 章の名前（このスライドから章が始まるときだけ）。 */
  chapter?: string
  /** 消したときの、前のスライドの ID（先頭なら null）。 */
  after: string | null
  /** 消したときの、前にあったスライドの ID（近い順）。前のスライドも消えていたら、生きている中でいちばん近いものの後ろへ。 */
  before: string[]
  /** 消したときの並びの番号（0から）。 */
  index: number
  /** 消したスライドの ID（足し直したら、新しい ID に読み替える）。 */
  deletedId?: string
}

export type DeckOp =
  /**
   * `layout: 'html'` は HTML のスライド（TG-5）。ソースは `html`（見本。TJ-12）、無ければ始めの形（`HTML_SLIDE_STARTER`）。
   */
  | { type: 'add'; layout: LayoutName | 'html'; after: string | null | undefined; html?: string }
  | { type: 'duplicate'; id: string }
  /**
   * `since`: 足した・複製した・足し直したスライドの取り消しで使う。足した時の文書の状態（クライアント → 次の時刻）。その後に、
   * ほかの人がそのスライドの欄へ書いていたら、消さずに `changed`（ほかの人の文を知らせ無しに消さない。レビュー TL-4 の軽1）。
   */
  | { type: 'delete'; id: string; since?: Map<number, number> }
  | { type: 'restore'; snapshot: SlideSnapshot }
  /** `expect`: 取り消しのとき、今の順の印がこれ（自分が動かした値）のままなら戻す。ほかの人が後で動かしていたら戻さない。 */
  | { type: 'move'; id: string; after: string | null; expect?: string }
  /** `expect`: 取り消しのとき、今の型がこれ（自分が替えた型）のままなら戻す。 */
  | { type: 'layout'; id: string; layout: LayoutName; expect?: LayoutName }

export interface DeckResult {
  /** 行った後に選ぶスライド（足したもの、動かしたもの。消したときは隣）。 */
  select: string | null
  /** 取り消すための操作。 */
  inverse: DeckOp
}

/** too_many_slides: 枚数の上限。gone: スライドが消えている。changed: ほかの人が後で変えたので、戻さない（L9 (7)・レビューの軽1）。 */
export type DeckFailure = 'too_many_slides' | 'gone' | 'changed'

/** 1枚の写し（型と、中身のある欄の全部・HTML のソース・発表者ノート・章。ID は外す）。 */
export function snapshotOf(doc: Y.Doc, id: string): SlideSnapshot | null {
  const list = readAllSlides(doc)
  const index = list.findIndex((s) => s.id === id)
  if (index < 0) return null
  const cur = list[index]!
  const slots: Partial<Record<SlotName, DocNode[]>> = {}
  if (!isHtmlLayout(cur.layout))
    for (const slot of filledSlots(doc, id)) slots[slot] = stripIds(readSlotNodes(doc, id, slot))
  const notes = stripIds(readSlotNodes(doc, id, NOTES_SLOT))
  const before = list
    .slice(0, index)
    .map((x) => x.id)
    .reverse()
  return {
    layout: cur.layout,
    slots,
    ...(isHtmlLayout(cur.layout) ? { html: readSlideHtml(doc, id) } : {}),
    ...(notes.length ? { notes } : {}),
    ...(cur.chapter !== undefined ? { chapter: cur.chapter } : {}),
    after: before[0] ?? null,
    before,
    index,
  }
}

const stateOf = (doc: Y.Doc) => Y.decodeStateVector(Y.encodeStateVector(doc))

/** `since` の後に、ほかの人（自分の接続でない）が、そのスライドの欄へ字や段落を書いたか（消したかは数えない）。 */
export function othersWroteSince(doc: Y.Doc, slideId: string, since: Map<number, number>): boolean {
  const walk = (type: Y.AbstractType<unknown>): boolean => {
    let item = type._start
    while (item) {
      const { client, clock } = item.id
      if (client !== doc.clientID && clock + item.length > (since.get(client) ?? 0)) return true
      if (item.content instanceof Y.ContentType && walk(item.content.type as Y.AbstractType<unknown>)) return true
      item = item.right
    }
    return false
  }
  for (const slot of [...SLOT_NAMES, NOTES_SLOT]) {
    const name = slotRootName(slideId, slot)
    if (doc.share.has(name) && walk(doc.getXmlFragment(name) as unknown as Y.AbstractType<unknown>)) return true
  }
  // HTML のスライドのソース（TG-5）。
  const html = htmlRootName(slideId)
  if (doc.share.has(html) && walk(doc.getText(html) as unknown as Y.AbstractType<unknown>)) return true
  return false
}

const prevOf = (list: AnySlideView[], id: string): string | null => {
  const i = list.findIndex((s) => s.id === id)
  return i > 0 ? list[i - 1]!.id : null
}

/**
 * 操作を1つ行う。行えなければ（スライドが消えている、枚数の上限）失敗の理由。`remap` は、足し直して ID が替わった
 * スライドの読み替え（古い ID → 新しい ID）。
 */
export function applyDeckOp(
  doc: Y.Doc,
  op: DeckOp,
  remap: Map<string, string> = new Map(),
): DeckResult | { failed: DeckFailure } {
  const real = (id: string) => {
    let at = id
    for (let i = 0; i < 1000 && remap.has(at); i++) at = remap.get(at)!
    return at
  }
  const list = readAllSlides(doc)
  const alive = (id: string | null) => id !== null && list.some((s) => s.id === id)
  try {
    switch (op.type) {
      case 'add': {
        if (list.length >= MAX_SLIDES) return { failed: 'too_many_slides' }
        // 後ろに置くスライドが消えていたら、最後に置く。
        const after = typeof op.after === 'string' ? (alive(real(op.after)) ? real(op.after) : undefined) : op.after
        const id = addSlide(
          doc,
          op.layout === 'html' ? { layout: 'html', html: op.html ?? HTML_SLIDE_STARTER } : { layout: op.layout },
          { after, origin: DECK_ORIGIN },
        )
        return { select: id, inverse: { type: 'delete', id, since: stateOf(doc) } }
      }
      case 'duplicate': {
        if (list.length >= MAX_SLIDES) return { failed: 'too_many_slides' }
        const src = real(op.id)
        if (!alive(src)) return { failed: 'gone' }
        const id = duplicateSlide(doc, src, { origin: DECK_ORIGIN })
        return { select: id, inverse: { type: 'delete', id, since: stateOf(doc) } }
      }
      case 'delete': {
        const id = real(op.id)
        const snapshot = snapshotOf(doc, id)
        if (!snapshot) return { failed: 'gone' }
        if (op.since && othersWroteSince(doc, id, op.since)) return { failed: 'changed' }
        deleteSlide(doc, id, { origin: DECK_ORIGIN })
        const next = list[snapshot.index + 1]?.id ?? list[snapshot.index - 1]?.id ?? null
        return { select: next, inverse: { type: 'restore', snapshot: { ...snapshot, deletedId: id } } }
      }
      case 'restore': {
        if (list.length >= MAX_SLIDES) return { failed: 'too_many_slides' }
        const s = op.snapshot
        // 前にあったスライドのうち、生きている中でいちばん近いものの後ろ（どれも無ければ先頭）。
        const after = s.before.map(real).find((id) => alive(id)) ?? null
        const extras = { ...(s.notes?.length ? { notes: s.notes } : {}), ...(s.chapter ? { chapter: s.chapter } : {}) }
        const id = addSlide(
          doc,
          isHtmlLayout(s.layout)
            ? { layout: 'html', html: s.html ?? '', ...extras }
            : { layout: s.layout, slots: s.slots, ...extras },
          { after, origin: DECK_ORIGIN },
        )
        if (s.deletedId) remap.set(s.deletedId, id)
        return { select: id, inverse: { type: 'delete', id, since: stateOf(doc) } }
      }
      case 'move': {
        const id = real(op.id)
        const cur = list.find((s) => s.id === id)
        if (!cur) return { failed: 'gone' }
        if (op.expect !== undefined && cur.order !== op.expect) return { failed: 'changed' }
        const before = prevOf(list, id)
        const target = op.after === null ? null : real(op.after)
        // 行き先の前のスライドが消えていたら、先頭へ（動かせないより、迷わない）。
        moveSlide(doc, id, target !== null && !alive(target) ? null : target, { origin: DECK_ORIGIN })
        const now = readAllSlides(doc).find((s) => s.id === id)?.order
        return { select: id, inverse: { type: 'move', id, after: before, ...(now ? { expect: now } : {}) } }
      }
      case 'layout': {
        const id = real(op.id)
        const cur = list.find((s) => s.id === id)
        if (!cur) return { failed: 'gone' }
        if (op.expect !== undefined && cur.layout !== op.expect) return { failed: 'changed' }
        // HTML のスライドの型は替えない（v02 の 4.1。部屋の関数も断る）。
        if (isHtmlLayout(cur.layout)) return { failed: 'gone' }
        setLayout(doc, id, op.layout, { origin: DECK_ORIGIN })
        return { select: id, inverse: { type: 'layout', id, layout: cur.layout, expect: op.layout } }
      }
    }
  } catch (err) {
    if (err instanceof SlidesError) return { failed: err.code === 'too_many_slides' ? 'too_many_slides' : 'gone' }
    throw err
  }
}

/** この画面の、スライドの操作の取り消しと、やり直し（1つのデッキ、1つの画面の間だけ）。 */
export class DeckHistory {
  private undos: DeckOp[] = []
  private redos: DeckOp[] = []
  readonly remap = new Map<string, string>()
  static readonly MAX = 100

  constructor(private readonly doc: Y.Doc) {}

  get canUndo() {
    return this.undos.length > 0
  }
  get canRedo() {
    return this.redos.length > 0
  }

  /** 操作を行い、取り消せるように覚える。 */
  run(op: DeckOp): DeckResult | { failed: DeckFailure } {
    const r = applyDeckOp(this.doc, op, this.remap)
    if ('failed' in r) return r
    this.undos.push(r.inverse)
    if (this.undos.length > DeckHistory.MAX) this.undos.shift()
    this.redos = []
    return r
  }

  /**
   * いちばん新しい操作を取り消す。行えない履歴（スライドがほかの人に消された）は捨てて、次を試す。ほかの人が後で変えた
   * 並び・型（`changed`）は、捨てて、そう答える（次は試さない。人が知らせを見てから、もう一度押す）。
   */
  undo(): DeckResult | { failed: DeckFailure } | null {
    return this.step(this.undos, this.redos)
  }

  redo(): DeckResult | { failed: DeckFailure } | null {
    return this.step(this.redos, this.undos)
  }

  private step(from: DeckOp[], to: DeckOp[]): DeckResult | { failed: DeckFailure } | null {
    while (from.length) {
      const op = from.pop()!
      const r = applyDeckOp(this.doc, op, this.remap)
      if ('failed' in r) {
        if (r.failed === 'too_many_slides') {
          from.push(op)
          return r
        }
        if (r.failed === 'changed') return r
        continue
      }
      to.push(r.inverse)
      return r
    }
    return null
  }
}
