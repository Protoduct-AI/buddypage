// スライドへの更新の確かめ（TL-2。SPEC v07 5.2・5.5 の L1〜L6、3b 章 V6）。rules.ts が呼ぶ。
//
// **欄は文書のタブ**（`body:<スライドの ID>-<欄>`）。だから、欄の中身は文書の検査（doc/check/items.ts の `scanUpdate`）を
// **触らずに呼ぶ**。呼ぶための口（`DocScanPort`）で差し替えるのは3つだけ:
//   - タブに書けるかは、タブの一覧の代わりに、タブの ID の形（`parseSlotTabId`）で決める。
//   - タブの一覧 `tabs` は、だれにも書かせない（スライドは使わない）。
//   - スライドのマップ（根の配列 `slides`）の項目は、ここの `checkMapItem` が見る（場所の求め方は文書の検査のものを使う）。
// 文書の決まりの上に、**当てた後の写し（probe）で**、欄の狭め・欄の字数・枚数・マップの決まりを見る（`slidesProbeCheck`）。
// 当てた後に見る理由: スライドを足すのと欄に書くのは同じ更新になる（`createDeck`・`addSlide`）。当てる前の文書で「マップに
// 無いスライドの欄」と見ると、正しい作成を断ってしまう（TL-1 のレビューの申し送り）。
//
// **断らないもの**（正しい人の画面の文書を、丸ごと捨てさせないため。TL-1 の申し送り）:
//   - 消したスライド（`:x` あり）の欄への書き込み。同時に消された人の打ち込み。受けて、見えないまま置き、部屋が片づける
//     （cleanup.ts）。保留にはしない（ひとりでに解けない保留は、保留の上限を埋め、時間で片づくまで残るため）。
//   - 型が見せていない欄（隠れた欄）への書き込み。型を替えるのと同時に打っていた人のため。字数の上限は掛かる（L6）。
//   - 消したスライドの `:o`・`:l`（同時に動かした・型を替えた人）。見えない残りになり、部屋が片づける。
// **断るもの**: 欄の決まりに無い部品・書式、欄の中の生の改行、マップのどのスライドにも当たらない欄、マップの項目の形と値、
// 1つの更新で同じキーを2つ足すこと、枚数の上限を越える足し方、字数の上限を越える足し方、人の更新が `:x` を消すこと・
// 消した印なしにスライドのキーを消すこと。断る理由の名前には中身を入れない。

import { BODY_PREFIX } from '@app/editor'
import {
  checkSlideEntry,
  isSlideId,
  MAX_SLIDES,
  MAX_SLOT_CHARS,
  parseSlideKey,
  parseSlotTabId,
  readSlides,
  readSlotNodes,
  SLIDES_KEY,
  SLOT_KIND,
  type SlotName,
  slideKey,
  slidesKv,
  slotAllowsChild,
  slotAllowsMark,
  slotChars,
} from '@app/slides'
import type { YKV } from '@app/ykv'
import * as Y from 'yjs'
import { type ClockRange, type HeldRange, heldItems, landed, valuesInRange } from '../room/held-rollback'
import type { DocScanPort } from '../doc/check/items'

/** だれの更新か（room/validate.ts の UpdateSource と同じ）。 */
export type SlidesSource = 'person' | 'room'

export interface SlidesLimits {
  /** 生きたスライドの数（`@app/slides` の `MAX_SLIDES`）。 */
  slides: number
  /** 1つの欄の字数（隠れた欄にも掛かる。L6）。 */
  slotChars: number
}

export const SLIDES_LIMITS: SlidesLimits = { slides: MAX_SLIDES, slotChars: MAX_SLOT_CHARS }

// Yjs の中身の種類の番号（`content.getRef()`）。
const REF = { deleted: 1, json: 2, binary: 3, string: 4, embed: 5, format: 6, type: 7, any: 8, doc: 9 } as const

/** マップの根がまだ無ければ null（**根を作らない**）。 */
export function existingSlidesKv(doc: Y.Doc): YKV<unknown> | null {
  return doc.share.has(SLIDES_KEY) ? slidesKv(doc) : null
}

/** 配列の1項目の形（`{ key, val }` だけの、ふつうのオブジェクト）。合わなければ断る決まりの名前。 */
function entryRule(entry: unknown): string | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'slides.bad-entry'
  const proto = Object.getPrototypeOf(entry)
  if (proto !== Object.prototype && proto !== null) return 'slides.bad-entry'
  const keys = Object.keys(entry)
  if (keys.length !== 2 || !Object.hasOwn(entry, 'key') || !Object.hasOwn(entry, 'val')) return 'slides.bad-entry'
  const { key, val } = entry as { key: unknown; val: unknown }
  if (parseSlideKey(key) === null) return 'slides.bad-key'
  return checkSlideEntry(key, val) === null ? null : 'slides.bad-value'
}

/** マップの項目1つ（場所は根 `slides` と分かっている）。当てる前と、保留の確かめの両方で使う。 */
export function checkMapItem(content: Y.Item['content'], key: string | null): string | null {
  const ref = content.getRef()
  if (ref === REF.deleted) return null
  if (ref !== REF.any) return 'slides.content-type'
  if (key !== null) return 'slides.not-array-entry'
  for (const entry of (content as Y.ContentAny).arr) {
    const rule = entryRule(entry)
    if (rule !== null) return rule
  }
  return null
}

/** 1つの更新を確かめる間に、マップの項目から集めたもの。 */
export interface MapScan {
  /** 断る決まりの名前（1つの更新で同じキーを2つ足す）。 */
  reject: string | null
  /** この更新が足す生きた項目のキー（場所の分かったもの）。 */
  written: Set<string>
}

/** 消す印を、利用者ごとに [始め, 終わり) の並びにまとめる。 */
function mergeRanges(ds: Map<number, { clock: number; len: number }[]>): Map<number, [number, number][]> {
  const out = new Map<number, [number, number][]>()
  for (const [client, ranges] of ds) {
    const sorted = ranges
      .filter((r) => r.len > 0)
      .map((r): [number, number] => [r.clock, r.clock + r.len])
      .sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const r of sorted) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push(r)
    }
    out.set(client, merged)
  }
  return out
}

function inRanges(merged: Map<number, [number, number][]>, client: number, clock: number): boolean {
  const list = merged.get(client)
  if (!list) return false
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = list[mid]!
    if (clock < r[0]) hi = mid - 1
    else if (clock >= r[1]) lo = mid + 1
    else return true
  }
  return false
}

/** 欄のタブに書けるか（形だけ。マップにあるかは、当てた後の写しで見る）。 */
export const isSlotTab = (tabId: string): boolean => parseSlotTabId(tabId) !== null

/**
 * 当てる前の検査の口（文書の検査に渡す）。`scan` に、マップの項目から集めたものを足す。保留の確かめ（`checkStoredRange`）には
 * `scan` なしで渡す（項目の値だけを見る）。
 */
export function slidesPort(
  scan: MapScan | null,
  ds: Map<number, { clock: number; len: number }[]> | null,
): DocScanPort {
  const own = ds ? mergeRanges(ds) : null
  return {
    tabAllowed: isSlotTab,
    noTabsList: true,
    foreign: {
      root: SLIDES_KEY,
      check(item, key, content) {
        const rule = checkMapItem(content, key)
        if (rule !== null || !scan || content.getRef() !== REF.any) return rule
        // 当てる前（`scan` あり）は、中身は項目の中身そのもの（番号は項目の始まりから数える）。
        const arr = (content as Y.ContentAny).arr
        for (let i = 0; i < arr.length; i++) {
          if (own && inRanges(own, item.id.client, item.id.clock + i)) continue
          const k = (arr[i] as { key: string }).key
          // 1つの更新で、同じキーの生きた項目を2つ足さない（ボードと同じ。正しい画面の `setMany` は、前に足した項目を消す）。
          if (scan.written.has(k)) {
            scan.reject ??= 'slides.duplicate-key'
            return 'slides.duplicate-key'
          }
          scan.written.add(k)
        }
        return null
      },
    },
  }
}

// ---------------------------------------------------------------------------------------------
// 当てた後の写しで見る
// ---------------------------------------------------------------------------------------------

/** 根の型 → 名前（1回の確かめの間だけ使う）。 */
export function rootNameMap(doc: Y.Doc): Map<unknown, string> {
  const out = new Map<unknown, string>()
  for (const [name, type] of doc.share) out.set(type, name)
  return out
}

/** 項目の場所: 入っている根の名前と、根から親までの節の種類。根に届かない（片づけられた）なら null。 */
export function locate(
  item: Y.Item,
  roots: Map<unknown, string>,
): { root: string; ancestors: string[]; parent: Y.AbstractType<unknown> } | null {
  const parent = item.parent as unknown
  if (!(parent instanceof Y.AbstractType)) return null
  const names: string[] = []
  let t: Y.AbstractType<unknown> = parent
  for (let guard = 0; t._item !== null; guard++) {
    if (guard > 256) return null
    if (t instanceof Y.XmlElement) names.push(t.nodeName)
    const up = t._item.parent as unknown
    if (!(up instanceof Y.AbstractType)) return null
    t = up
  }
  const root = roots.get(t)
  return root === undefined ? null : { root, ancestors: names.reverse(), parent }
}

/** 文書の中の、番号の項目（無い・まだ当たっていなければ null）。 */
export function storedItem(doc: Y.Doc, id: Y.ID): Y.Item | null {
  if (id.clock >= Y.getState(doc.store, id.client)) return null
  try {
    const s = Y.getItem(doc.store, id) as unknown
    return s instanceof Y.Item ? s : null
  } catch {
    return null
  }
}

/**
 * スライドの ID の欄に書けるか: 生きている（`:o` と `:l` の両方がある）か、消した（`:x` がある）か。`:o` だけ・`:l` だけの
 * 「半分のスライド」の欄には書かせない（数にも片づけにも入らないため。TL-2 レビュー1往復め）。
 */
function slideWritable(kv: YKV<unknown> | null, slideId: string): boolean {
  if (!kv) return false
  if (kv.has(slideKey(slideId, 'x'))) return true
  return kv.has(slideKey(slideId, 'o')) && kv.has(slideKey(slideId, 'l'))
}

/**
 * 半分のスライドか: `:x` が無く、`:o` と `:l` のどちらか一方だけを持つ。正しい画面と部屋は作らない（足すときは `:o` と `:l` を
 * 1つの更新で書き、消すときは `:x` を書き、`:o`・`:l` は `:x` を書くときだけ消せる）。
 */
export function isHalfSlide(kv: YKV<unknown> | null, slideId: string): boolean {
  if (!kv || kv.has(slideKey(slideId, 'x'))) return false
  return kv.has(slideKey(slideId, 'o')) !== kv.has(slideKey(slideId, 'l'))
}

/**
 * 欄の中の項目1つの中身（`content`）を、欄の決まりで確かめる。場所は `loc`。欄でなければ null を返す（呼ぶ側が決める）。
 * 文書の決まり（種類、属性、危ない URL、深さ）は、当てる前に文書の検査が見ている。ここは、その上の狭めだけ。
 */
function slotItemRule(
  content: Y.Item['content'],
  parentSub: string | null,
  loc: { root: string; ancestors: string[]; parent: Y.AbstractType<unknown> },
  kv: YKV<unknown> | null,
): { rule: string | null; slot: { slideId: string; slot: SlotName } | null } {
  if (!loc.root.startsWith(BODY_PREFIX)) {
    // 欄でもマップでもない根（文書の検査が、当てる前に断っている。ここに来たら断る）。
    return { rule: loc.root === SLIDES_KEY ? null : 'slides.unknown-root', slot: null }
  }
  const tab = parseSlotTabId(loc.root.slice(BODY_PREFIX.length))
  if (!tab) return { rule: 'slides.unknown-tab', slot: null }
  // マップが指していないタブ（V6）。生きているか消したスライドの欄だけ（消したスライドは `:x` が残る）。
  if (!slideWritable(kv, tab.slideId)) return { rule: 'slides.unknown-tab', slot: tab }
  const ref = content.getRef()
  if (ref === REF.deleted) return { rule: null, slot: tab }
  // 属性（節の属性・書式の値）は、文書の決まりが見た。欄では狭めない。
  if (parentSub !== null) return { rule: null, slot: tab }
  const kind = SLOT_KIND[tab.slot]
  if (ref === REF.type) {
    const type = (content as Y.ContentType).type
    const child = type instanceof Y.XmlElement ? type.nodeName : type instanceof Y.XmlText ? 'text' : null
    if (child === null) return { rule: 'slides.slot-part', slot: tab }
    return { rule: slotAllowsChild(kind, loc.ancestors, child) ? null : 'slides.slot-part', slot: tab }
  }
  if (ref === REF.string) {
    const text = (content as Y.ContentString).str
    // 欄の文字に生の改行は入れない（段落の中の改行は hardBreak の節。`checkSlotNodes` と同じ決まり）。
    return { rule: /[\r\n]/.test(text) ? 'slides.slot-newline' : null, slot: tab }
  }
  if (ref === REF.format) {
    const format = content as Y.ContentFormat
    if (format.value === null || format.value === undefined) return { rule: null, slot: tab }
    return { rule: slotAllowsMark(kind, format.key) ? null : 'slides.slot-mark', slot: tab }
  }
  return { rule: 'slides.slot-part', slot: tab }
}

/** 欄の字数（欄の根が無ければ 0。根を作らない）。 */
export function slotLength(doc: Y.Doc, slideId: string, slot: SlotName): number {
  return slotChars(readSlotNodes(doc, slideId, slot))
}

const slotKey = (t: { slideId: string; slot: SlotName }) => `${t.slideId}-${t.slot}`

/**
 * 更新を当てた後の写し（probe）で確かめる。`doc` は当てる前の部屋の文書（読むだけ）。`decoded` はこの更新。
 * 断る決まりの名前を返す（通るなら null）。写しにまだ当たっていない項目（隣を待つ。保留）は見ない（rules.ts の afterApply が、
 * 当たった後に `checkStoredSlotRange` で見る）。
 */
export function slidesProbeCheck(
  probe: Y.Doc,
  doc: Y.Doc,
  decoded: { structs: unknown[]; ds: { clients: Map<number, { clock: number; len: number }[]> } },
  source: SlidesSource,
  limits: SlidesLimits,
  scan: MapScan,
): string | null {
  const roots = rootNameMap(probe)
  const probeKv = existingSlidesKv(probe)
  const touched = new Map<string, { slideId: string; slot: SlotName }>()
  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item)) continue
    const at = storedItem(probe, s.id)
    if (!at) continue // まだ当たっていない（保留）
    const loc = locate(at, roots)
    if (!loc) continue // 片づけられた親の下（Yjs が捨てる）
    if (loc.root === SLIDES_KEY) continue // マップの項目は、当てる前に見た
    // 属性の名前は、当たった項目から読む（隣を運ぶ項目は、更新の中では名前を持たない）。中身は更新の項目から（写しの中では
    // 分かれていることがある）。
    const { rule, slot } = slotItemRule(s.content, at.parentSub, loc, probeKv)
    if (rule !== null) return rule
    if (slot && s.content.getRef() !== REF.deleted) touched.set(slotKey(slot), slot)
  }
  // 欄の字数（L6。隠れた欄にも掛かる）。字を増やした欄だけ断る（上限を越えた欄から消すのは通す）。
  for (const t of touched.values()) {
    const after = slotLength(probe, t.slideId, t.slot)
    if (after > limits.slotChars && after > slotLength(doc, t.slideId, t.slot)) return 'slides.slot-too-long'
  }
  // 半分のスライド（`:x` が無く、`:o` か `:l` の片方だけ）を作る更新は断る（人の更新も部屋の更新も。正しい更新は作らない）。
  // 作らせると、枚数に数えられず、欄を書けて、片づけにも入らない（TL-2 レビュー1往復め）。
  for (const key of scan.written) {
    const k = parseSlideKey(key)
    if (k && isHalfSlide(probeKv, k.slideId)) return 'slides.half-slide'
  }
  // 枚数（L6）。今は生きていないスライドのキーを書く更新だけ数える（動かす・型を替えるだけなら数えない）。
  if (scan.written.size > 0) {
    const live = new Set(readSlides(doc).map((x) => x.id))
    let adds = false
    for (const key of scan.written) {
      const k = parseSlideKey(key)
      if (k && k.field !== 'x' && !live.has(k.slideId)) adds = true
    }
    if (adds && readSlides(probe).length > limits.slides) return 'slides.too-many-slides'
  }
  // 人の更新は、`:x` を消せない。スライドのキー（`:o`・`:l`）は、同じスライドに `:x` を書くとき（消す）だけ消せる。
  if (source === 'person' && decoded.ds.clients.size > 0) {
    const before = existingSlidesKv(doc)
    if (before) {
      for (const key of before.keys()) {
        if (probeKv?.has(key)) continue
        const k = parseSlideKey(key)
        if (!k) continue
        if (k.field === 'x') return 'slides.deleted-mark-removed'
        if (!probeKv?.has(slideKey(k.slideId, 'x'))) return 'slides.key-removed'
      }
    }
  }
  return null
}

/**
 * 当たった後の文書で、項目（番号の範囲）を欄の決まりで確かめる（保留の確かめ。文書の決まりは `checkStoredRange` が見る）。
 * まだ当たっていなければ null。当たっていれば、決まりに合わない項目の番号と、範囲の項目が入った欄を返す。
 */
export function checkStoredSlotRange(
  doc: Y.Doc,
  client: number,
  range: HeldRange,
): { bad: ClockRange[]; slots: { slideId: string; slot: SlotName }[]; mapKeys: string[] } | null {
  if (!landed(doc, client, range)) return null
  const roots = rootNameMap(doc)
  const kv = existingSlidesKv(doc)
  const bad: ClockRange[] = []
  const slots = new Map<string, { slideId: string; slot: SlotName }>()
  const mapKeys: string[] = []
  for (const { item: s, part } of heldItems(doc, client, range)) {
    const loc = locate(s, roots)
    if (!loc) continue
    if (loc.root === SLIDES_KEY) {
      // 範囲の中の値のキーだけ（まとめられた項目の、範囲の外の受けた値は、当たった分に数えない。TF-1）。
      for (const { value } of valuesInRange(s, range)) {
        const key = (value as { key?: unknown } | null)?.key
        if (typeof key === 'string') mapKeys.push(key)
      }
      continue
    }
    const { rule, slot } = slotItemRule(s.content, s.parentSub, loc, kv)
    if (rule !== null) bad.push(part)
    else if (slot) slots.set(slotKey(slot), slot)
  }
  return { bad, slots: [...slots.values()], mapKeys }
}

/** 項目の番号から、それが入っているスライドの ID（マップの項目ならキーのスライド、欄の中ならその欄のスライド）。 */
export function slideIdsOfItems(doc: Y.Doc, items: Iterable<Y.Item>): Set<string> {
  const roots = rootNameMap(doc)
  const out = new Set<string>()
  for (const it of items) {
    const at = storedItem(doc, it.id)
    if (!at) continue
    const loc = locate(at, roots)
    if (!loc) continue
    if (loc.root === SLIDES_KEY) {
      if (it.content.getRef() !== REF.any) continue
      for (const e of (it.content as Y.ContentAny).arr) {
        const k = parseSlideKey((e as { key?: unknown } | null)?.key)
        if (k) out.add(k.slideId)
      }
    } else if (loc.root.startsWith(BODY_PREFIX)) {
      const tab = parseSlotTabId(loc.root.slice(BODY_PREFIX.length))
      if (tab && isSlideId(tab.slideId)) out.add(tab.slideId)
    }
  }
  return out
}
