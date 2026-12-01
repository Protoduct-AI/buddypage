// スライドの持ち方（SPEC v07 5.2・3b 章 V6）。正は Yjs。
//
//   doc.getArray('slides')     `@app/ykv` の配列の形。キーはスライドごとに3つ:
//                                `<ID>:o` → 順の印（文字）
//                                `<ID>:l` → { layout: 型の名前 }
//                                `<ID>:x` → true（消した印。一度書いたら消さない）
//   doc.get('body:<ID>-<欄>')  欄1つ＝文書のタブ1つ（根の断片。Y.XmlFragment。y-tiptap と同じ形）。欄のタブの ID は
//                              スライドの ID と欄の名前で決まる（ids.ts の頭）。
//
// - **配列の形（`@app/ykv`）にした理由**（TL-1 で測った。報告の3章）: マップの形は、並べ替え・型の変更のたびに構造が1つ
//   残る（1人が20枚を1万回並べ替えて +9,484）。配列の形は、1人が続けて書くと残らない（+59）。2人が10回ずつ交互に書いても
//   +1,054（マップは +9,508）。1回ごとに交互に書くときは、どちらも約1万で同じ。ボードとシートと同じ形なので、部屋の検査も
//   同じ作り（`{ key, val }` の項目だけ、1つの更新で同じキーを2つ足さない、など）が使える。
// - **順の印と型を別のキーにする**: 同時に、ある人が並べ替え、別の人が型を替えても、どちらも残る（1つの値にすると、片方が
//   古い値に戻る。シートの値と数の形を分けたのと同じ）。
// - **消した印は別のキー**（`:x`）: 順の印に「消した」を入れると、同時に動かした人の書き込みが勝って生き返る（シートの
//   試作で見つかったこと）。消すと、`:x` を書き、`:o` と `:l` を消し、欄のタブを空にする。**消すのと直すのが同時なら、
//   消すほうが残る**（5.2）。そのとき同時に動かした人の `:o` は、`:x` の下で見えない残りになる（`orphanKeys`。部屋が掃除する）。
//   同時に欄の根へ足された段落も残る（`orphanSlots`。部屋が `clearOrphanSlots` で空にする）。`:x` は消させない（部屋が断る。TL-2）。
// - スライドが生きている ⇔ `:o` が正しい印、`:l` が正しい型、`:x` が無い。読む側は、壊れた値を読み飛ばす（落ちない）。
// - 欄の中身は文書のタブなので、文書の守り（文字を救う表、日本語入力の保留、本文の検査）がそのまま効く（TL-2）。
// - Yjs は 13.6.33 に固定（`@app/ykv` が内側の口に頼るため）。

import { assignIds, BODY_PREFIX, type DocNode, docModel, stripIds, tabBody } from '@app/editor'
import { YKV } from '@app/ykv'
import type * as Y from 'yjs'
import { cryptoRandom, isSlideId, newSlideId, type Random, slotTabId } from './ids'
import { isLayoutName, type LayoutName, SLOT_NAMES, type SlotName } from './layouts'
import { MAX_SLIDES } from './limits'
import { compareOrder, isOrderKey, keyBetween, keysBetween } from './order'

/** スライドのマップの配列の名前（根）。 */
export const SLIDES_KEY = 'slides'

export const SLIDE_FIELDS = ['o', 'l', 'x'] as const
export type SlideField = (typeof SLIDE_FIELDS)[number]

/** `:l` の値。 */
export interface LayoutRecord {
  layout: LayoutName
}

export function slidesKv(doc: Y.Doc): YKV<unknown> {
  return YKV.root<unknown>(doc, SLIDES_KEY)
}

export function slideKey(slideId: string, field: SlideField): string {
  return `${slideId}:${field}`
}

/** キーを分ける。形が違えば null。 */
export function parseSlideKey(key: unknown): { slideId: string; field: SlideField } | null {
  if (typeof key !== 'string' || key.length !== 13 || key[11] !== ':') return null
  const slideId = key.slice(0, 11)
  const field = key[12] as SlideField
  return isSlideId(slideId) && (SLIDE_FIELDS as readonly string[]).includes(field) ? { slideId, field } : null
}

export function isLayoutRecord(v: unknown): v is LayoutRecord {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  const keys = Object.keys(v)
  return keys.length === 1 && keys[0] === 'layout' && isLayoutName((v as LayoutRecord).layout)
}

/**
 * 項目1つの値が、そのキーの決まりに合うか（部屋の検査が、項目ごとに使う。TL-2）。問題が無ければ null。
 */
export function checkSlideEntry(key: unknown, val: unknown): string | null {
  const k = parseSlideKey(key)
  if (!k) return 'bad slide key'
  if (k.field === 'o') return isOrderKey(val) ? null : 'bad order key'
  if (k.field === 'l') return isLayoutRecord(val) ? null : 'bad layout'
  return val === true ? null : 'deleted mark must be true'
}

/** 欄の中身の根の名前（`body:<タブの ID>`）。 */
export function slotRootName(slideId: string, slot: SlotName): string {
  return `${BODY_PREFIX}${slotTabId(slideId, slot)}`
}

/** 欄の中身の根（無ければ作る）。 */
export function slotRoot(doc: Y.Doc, slideId: string, slot: SlotName): Y.XmlFragment {
  return tabBody(doc, slotTabId(slideId, slot))
}

export interface SlideView {
  id: string
  layout: LayoutName
  order: string
  /** 並びの番号（1から）。 */
  number: number
}

interface Parts {
  o?: string
  l?: LayoutRecord
  x?: boolean
}

function collect(doc: Y.Doc): Map<string, Parts> {
  const by = new Map<string, Parts>()
  for (const [key, val] of slidesKv(doc).entries()) {
    const k = parseSlideKey(key)
    if (!k) continue
    const p = by.get(k.slideId) ?? {}
    if (k.field === 'o' && isOrderKey(val)) p.o = val
    else if (k.field === 'l' && isLayoutRecord(val)) p.l = val
    else if (k.field === 'x' && val === true) p.x = true
    by.set(k.slideId, p)
  }
  return by
}

/** 生きたスライドを、並びの順に。 */
export function readSlides(doc: Y.Doc): SlideView[] {
  const out: Omit<SlideView, 'number'>[] = []
  for (const [id, p] of collect(doc)) {
    if (p.x || p.o === undefined || p.l === undefined) continue
    out.push({ id, layout: p.l.layout, order: p.o })
  }
  out.sort((a, b) => compareOrder(a.order, a.id, b.order, b.id))
  return out.map((s, i) => ({ ...s, number: i + 1 }))
}

/** 消したスライドの ID の全部（`:x` のあるもの）。 */
export function deletedSlideIds(doc: Y.Doc): string[] {
  return [...collect(doc)].filter(([, p]) => p.x).map(([id]) => id)
}

/**
 * 部屋が掃除してよい生きた項目のキー: 消したスライドの `:o`・`:l`（同時に動かした人が書いたもの）。
 * 消すのは部屋だけ（`@app/ykv` の決まり: 画面は片づけない）。
 */
export function orphanKeys(doc: Y.Doc): string[] {
  const out: string[] = []
  for (const [id, p] of collect(doc)) {
    if (!p.x) continue
    for (const f of ['o', 'l'] as const) if (slidesKv(doc).has(slideKey(id, f))) out.push(slideKey(id, f))
  }
  return out
}

/**
 * 部屋が空にしてよい欄: 消したスライドの欄で、中身が残っているもの。`deleteSlide` は欄を範囲で消すので、同時にほかの人が
 * 欄の根に足した段落（例: Enter で足した段落）は残る（レビュー 1往復めの指摘）。見えないが、全員の文書と版の写しに残るので、
 * 部屋が `clearOrphanSlots` で空にする（TL-2）。
 */
export function orphanSlots(doc: Y.Doc): { slideId: string; slot: SlotName }[] {
  const out: { slideId: string; slot: SlotName }[] = []
  for (const id of deletedSlideIds(doc)) {
    for (const slot of SLOT_NAMES) {
      if (doc.share.has(slotRootName(id, slot)) && slotRoot(doc, id, slot).length) out.push({ slideId: id, slot })
    }
  }
  return out
}

/** `orphanSlots` の欄を全部空にする（1つの取引）。空にした欄の数を返す。部屋だけが呼ぶ（画面は片づけない）。 */
export function clearOrphanSlots(doc: Y.Doc, origin?: unknown): number {
  const slots = orphanSlots(doc)
  if (slots.length === 0) return 0
  doc.transact(() => {
    for (const { slideId, slot } of slots) {
      const root = slotRoot(doc, slideId, slot)
      root.delete(0, root.length)
    }
  }, origin)
  return slots.length
}

export type SlidesErrorCode = 'no_slide' | 'too_many_slides' | 'bad_layout' | 'bad_slot' | 'bad_position'

export class SlidesError extends Error {
  readonly code: SlidesErrorCode
  constructor(code: SlidesErrorCode, message: string) {
    super(message)
    this.name = 'SlidesError'
    this.code = code
  }
}

function must(doc: Y.Doc, slideId: string): SlideView {
  const s = readSlides(doc).find((x) => x.id === slideId)
  if (!s) throw new SlidesError('no_slide', `no slide ${String(slideId).slice(0, 40)}`)
  return s
}

/** 欄の中身（保存してあるとおりの素の JSON）。欄の根が無ければ空。 */
export function readSlotNodes(doc: Y.Doc, slideId: string, slot: SlotName): DocNode[] {
  if (!doc.share.has(slotRootName(slideId, slot))) return []
  return docModel.blocks(slotRoot(doc, slideId, slot)).map((b) => docModel.toNode(b))
}

/** 中身のある欄（型が見せていない欄も）。 */
export function filledSlots(doc: Y.Doc, slideId: string): SlotName[] {
  return SLOT_NAMES.filter((slot) => doc.share.has(slotRootName(slideId, slot)) && slotRoot(doc, slideId, slot).length)
}

/**
 * 欄の中身を丸ごと置き換える。中身は、呼ぶ側が欄の決まりで確かめておくこと（`checkSlotNodes`）。ID の無い節には ID を付ける。
 * 人が打っている欄を小さな差分で直すのは、部屋の文書の仕組み（TL-3 で、`doc/` を呼ぶ）。これは作る・複製する時用。
 */
export function setSlotNodes(doc: Y.Doc, slideId: string, slot: SlotName, nodes: readonly DocNode[]): void {
  if (!(SLOT_NAMES as readonly string[]).includes(slot)) throw new SlidesError('bad_slot', `no slot ${slot}`)
  doc.transact(() => {
    const root = slotRoot(doc, slideId, slot)
    if (root.length) root.delete(0, root.length)
    docModel.insert(root, 0, assignIds(nodes as DocNode[]))
  })
}

export interface NewSlide {
  layout: LayoutName
  /** 欄の名前 → 中身。書かない欄は空。 */
  slots?: Partial<Record<SlotName, readonly DocNode[]>>
}

/** 位置: `after` のスライドの後ろ（null は先頭。undefined は最後）。 */
function neighbours(doc: Y.Doc, after: string | null | undefined, skip?: string): [string | null, string | null] {
  const list = readSlides(doc).filter((s) => s.id !== skip)
  if (after === undefined) return [list[list.length - 1]?.order ?? null, null]
  if (after === null) return [null, list[0]?.order ?? null]
  const i = list.findIndex((s) => s.id === after)
  if (i < 0) throw new SlidesError('bad_position', `no slide ${String(after).slice(0, 40)} to place after`)
  return [list[i]!.order, list[i + 1]?.order ?? null]
}

function writeSlide(doc: Y.Doc, id: string, order: string, slide: NewSlide): void {
  if (!isLayoutName(slide.layout)) throw new SlidesError('bad_layout', `unknown layout ${String(slide.layout)}`)
  slidesKv(doc).setMany([
    [slideKey(id, 'o'), order],
    [slideKey(id, 'l'), { layout: slide.layout }],
  ])
  for (const [slot, nodes] of Object.entries(slide.slots ?? {}) as [SlotName, DocNode[]][]) {
    if (!(SLOT_NAMES as readonly string[]).includes(slot)) throw new SlidesError('bad_slot', `no slot ${slot}`)
    if (nodes.length) setSlotNodes(doc, id, slot, nodes)
  }
}

/** スライドを足す（`after` の後ろ。undefined は最後）。新しい ID を返す。 */
export function addSlide(
  doc: Y.Doc,
  slide: NewSlide,
  opts: { after?: string | null; random?: Random; origin?: unknown } = {},
): string {
  const random = opts.random ?? cryptoRandom
  let id = ''
  doc.transact(() => {
    if (readSlides(doc).length >= MAX_SLIDES)
      throw new SlidesError('too_many_slides', `a deck holds at most ${MAX_SLIDES} slides`)
    const [a, b] = neighbours(doc, opts.after)
    id = newSlideId(random)
    writeSlide(doc, id, keyBetween(a, b, random), slide)
  }, opts.origin)
  return id
}

/** 空の文書に、スライドを並べて作る（作る道具 `slides_create`）。ID を並びの順に返す。 */
export function createDeck(
  doc: Y.Doc,
  slides: readonly NewSlide[],
  opts: { random?: Random; origin?: unknown } = {},
): string[] {
  const random = opts.random ?? cryptoRandom
  if (slides.length > MAX_SLIDES) throw new SlidesError('too_many_slides', `a deck holds at most ${MAX_SLIDES} slides`)
  const ids: string[] = []
  doc.transact(() => {
    const [a] = neighbours(doc, undefined)
    const keys = keysBetween(a, null, slides.length, random)
    slides.forEach((s, i) => {
      const id = newSlideId(random)
      writeSlide(doc, id, keys[i]!, s)
      ids.push(id)
    })
  }, opts.origin)
  return ids
}

/** スライドを `after` の後ろへ動かす（null は先頭）。 */
export function moveSlide(
  doc: Y.Doc,
  slideId: string,
  after: string | null,
  opts: { random?: Random; origin?: unknown } = {},
): void {
  must(doc, slideId)
  if (after === slideId) throw new SlidesError('bad_position', 'a slide cannot be placed after itself')
  const [a, b] = neighbours(doc, after, slideId)
  slidesKv(doc).set(slideKey(slideId, 'o'), keyBetween(a, b, opts.random ?? cryptoRandom), opts.origin)
}

/** 型を替える。欄の中身は消さない（型が見せない欄は隠れる）。 */
export function setLayout(doc: Y.Doc, slideId: string, layout: LayoutName, opts: { origin?: unknown } = {}): void {
  must(doc, slideId)
  if (!isLayoutName(layout)) throw new SlidesError('bad_layout', `unknown layout ${String(layout)}`)
  slidesKv(doc).set(slideKey(slideId, 'l'), { layout }, opts.origin)
}

/** スライドを消す: 消した印を書き、順の印と型を消し、欄のタブを空にする（根は Yjs の決まりで残る）。 */
export function deleteSlide(doc: Y.Doc, slideId: string, opts: { origin?: unknown } = {}): void {
  must(doc, slideId)
  doc.transact(() => {
    const kv = slidesKv(doc)
    kv.set(slideKey(slideId, 'x'), true)
    kv.deleteMany([slideKey(slideId, 'o'), slideKey(slideId, 'l')])
    for (const slot of SLOT_NAMES) {
      if (!doc.share.has(slotRootName(slideId, slot))) continue
      const root = slotRoot(doc, slideId, slot)
      if (root.length) root.delete(0, root.length)
    }
  }, opts.origin)
}

/** スライドを複製して、すぐ後ろに置く（欄の中身は、型が見せない欄も写す。ID は新しく付ける）。新しい ID を返す。 */
export function duplicateSlide(doc: Y.Doc, slideId: string, opts: { random?: Random; origin?: unknown } = {}): string {
  const src = must(doc, slideId)
  const slots: Partial<Record<SlotName, DocNode[]>> = {}
  for (const slot of filledSlots(doc, slideId)) slots[slot] = stripIds(readSlotNodes(doc, slideId, slot))
  return addSlide(doc, { layout: src.layout, slots }, { after: slideId, ...opts })
}
