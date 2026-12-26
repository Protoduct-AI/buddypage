// スライドの部屋の検査（room/validate.ts の `ContentRules`。TL-2。SPEC v07 5.2・5.5、3b 章 V6）。
//
//   check       当てる前。文書の検査（doc/check/items.ts の `scanUpdate`）を、スライドの口（check.ts の `slidesPort`）で呼ぶ。
//               欄の中身には文書の決まりがそのまま掛かり、マップの項目は `checkMapItem` が見る。確かめられない項目があれば保留
//               （文書と同じ印 `doc.unresolved@…`。部屋の保留の片づけも、そのまま効く）。当てた後の写しで、欄の狭め・字数・
//               枚数・マップの決まりを見る（`probeCheck` → `slidesProbeCheck`）。
//   afterApply  当てた後。(1) 保留ごとに、その範囲の項目が当たったかを見る。当たっていれば、文書の決まりと欄の決まりで確かめ、
//               合わない項目と、上限（枚数・字数）を越えた分を消す更新（打ち消し）を返す。(2) 打ち消しが無ければ、片づけ
//               （cleanup.ts）。片づけだけの回は `tidy`（中身の変更として数えない。最後に直した人も動かさない。R16）。

import * as Y from 'yjs'
import { checkStoredRange, scanUpdate } from '../doc/check/items'
import { decodeHold, encodeHold, MAX_UNRESOLVED_CLIENTS } from '../doc/check/rules'
import { type ClockRange, clockLookup, heldItems, takeBackUpdate, valuesInRange } from '../room/held-rollback'
import type { AfterApplyInput, AfterApplyResult, CheckInput, ContentRules, RulesVerdict } from '../room/validate'
import {
  checkStoredSlotRange,
  existingSlidesKv,
  htmlAllowed,
  isHalfSlide,
  locate,
  type MapScan,
  newMapScan,
  rootNameMap,
  SLIDES_LIMITS,
  type SlidesLimits,
  slideIdsOfItems,
  slidesPort,
  slidesProbeCheck,
  isOrphanChapter,
  slotLength,
  slotLimit,
  slotShape,
} from './check'
import { slidesCleanupUpdate } from './cleanup'
import { deckHtmlBytes, HTML_LIMITS, htmlBytes, layoutIsHtml, themeContrastRule } from './html-check'
import { BODY_PREFIX } from '@app/editor'
import {
  DECK_CSS_KEY,
  DECK_KEY,
  filledSlots,
  isHtmlLayout,
  parseHtmlRootName,
  parseSlideKey,
  readAllSlides,
  readSlideHtml,
  SLIDES_KEY,
  slotTabId,
} from '@app/slides'

export function slidesRules(limits: SlidesLimits = SLIDES_LIMITS): ContentRules {
  return {
    check({ decoded, doc, source }: CheckInput): RulesVerdict {
      const scan: MapScan = newMapScan()
      const d = decoded as unknown as {
        structs: unknown[]
        ds: { clients: Map<number, { clock: number; len: number }[]> }
      }
      const result = scanUpdate(
        d as never,
        doc,
        source,
        slidesPort(scan, d.ds.clients, htmlAllowed(limits), limits.htmlOnly === true),
      )
      if (result.reject !== null) return { verdict: 'reject', rule: result.reject }
      if (scan.reject !== null) return { verdict: 'reject', rule: scan.reject }
      const probeCheck = (probe: Y.Doc) => slidesProbeCheck(probe, doc, d, source, limits, scan)
      if (result.unresolved.size === 0) return { verdict: 'accept', probeCheck }
      if (result.unresolved.size > MAX_UNRESOLVED_CLIENTS)
        return { verdict: 'reject', rule: 'slides.unresolved-too-wide' }
      // 保留の中の `:l` の値は、当たるまで根が分からないので、ここで中身のキーを見て、今あるスライドの型と比べる（TG-2
      // レビュー1。当たった後には、消された前の値が残らず、比べられない）。
      const kindRule = heldLayoutKindRule(d.structs, doc)
      if (kindRule !== null) return { verdict: 'reject', rule: kindRule }
      return { verdict: 'hold', rule: encodeHold(result.unresolved), probeCheck }
    },

    afterApply({ update, doc, held }: AfterApplyInput): AfterApplyResult | undefined {
      const holds = held.length > 0 ? afterApplyHolds(doc, held, limits) : null
      if (holds?.undo) return { updates: [holds.undo], resolved: holds.resolved }
      // 触ったスライド: この更新の項目と、いま当たった保留の項目。
      const touched = slideIdsOfItems(doc, itemsOf(update))
      for (const id of holds?.landedSlides ?? []) touched.add(id)
      const cleanup = slidesCleanupUpdate(doc, touched)
      if (!holds && !cleanup) return undefined
      return {
        updates: cleanup ? [cleanup] : [],
        resolved: holds?.resolved ?? [],
        ...(cleanup ? { tidy: true } : {}),
      }
    },
  }
}

/** 更新の中の項目（形だけ読む）。 */
function itemsOf(update: Uint8Array): Y.Item[] {
  try {
    return Y.decodeUpdate(update).structs.filter((s): s is Y.Item => s instanceof Y.Item)
  } catch {
    return []
  }
}

interface HoldsOutcome {
  resolved: number[]
  undo: Uint8Array | null
  /** 当たった保留の項目があるスライド（片づけを見る）。 */
  landedSlides: string[]
}

/** 保留の確かめ（文書の rules.ts の afterApply と同じ形に、欄の決まりと上限を足した）。 */
function afterApplyHolds(doc: Y.Doc, held: AfterApplyInput['held'], limits: SlidesLimits): HoldsOutcome | null {
  const resolved: number[] = []
  /** 消す番号（範囲の中だけ）。 */
  const bad: ClockRange[] = []
  const landed: { client: number; range: { from: number; to: number } }[] = []
  const landedSlots = new Map<string, { slideId: string; slot: Parameters<typeof slotTabId>[1] }>()
  let landedMapKeys = false
  const landedIds = new Set<string>()
  const htmlParts: { root: string; part: ClockRange }[] = []
  const port = slidesPort(null, null, htmlAllowed(limits), limits.htmlOnly === true)
  for (const hold of held) {
    const ranges = decodeHold(hold.rule)
    if (!ranges) {
      resolved.push(hold.seq)
      continue
    }
    let pending = false
    const found: ClockRange[] = []
    const slots: { slideId: string; slot: Parameters<typeof slotTabId>[1] }[] = []
    const ids: string[] = []
    const parts: { root: string; part: ClockRange }[] = []
    let keys = false
    for (const [client, range] of ranges) {
      // 保留の項目は、人の更新か部屋の更新かを覚えていない。人の決まり（狭いほう）で確かめる（文書と同じ）。
      const docBad = checkStoredRange(doc, client, range, 'person', port)
      const slotBad = docBad === null ? null : checkStoredSlotRange(doc, client, range, limits.htmlOnly === true)
      if (docBad === null || slotBad === null) {
        pending = true
        break
      }
      // どちらも、範囲の中の番号だけ（まとめられた項目の、範囲の外の受けた分を消さない。room/held-rollback.ts）。
      found.push(...docBad, ...slotBad.bad)
      slots.push(...slotBad.slots)
      parts.push(...slotBad.htmlParts)
      for (const k of slotBad.mapKeys) {
        const parsed = parseSlideKey(k)
        if (!parsed) continue
        ids.push(parsed.slideId)
        if (parsed.field !== 'x' && parsed.field !== 's') keys = true
      }
    }
    if (pending) continue
    bad.push(...found)
    for (const [client, range] of ranges) landed.push({ client, range })
    for (const s of slots) landedSlots.set(slotTabId(s.slideId, s.slot), s)
    for (const s of slots) landedIds.add(s.slideId)
    for (const id of ids) landedIds.add(id)
    for (const p of parts) {
      htmlParts.push(p)
      const id = parseHtmlRootName(p.root)
      if (id !== null) landedIds.add(id)
    }
    if (keys) landedMapKeys = true
    resolved.push(hold.seq)
  }
  if (resolved.length === 0) return null
  // 上限: 保留の項目が当たって越えたら、当たった分を消す（数えずに入った分だけ。ボードと同じ）。
  const overSlots = new Set<string>()
  for (const [tab, s] of landedSlots) {
    if (slotLength(doc, s.slideId, s.slot) > slotLimit(limits, s.slot)) overSlots.add(tab)
    // 表の大きさ・グラフの数（TQ-10）。保留の項目が当たって越えたら、その欄の当たった分を消す（字数と同じく、当てる前と
    // 比べない。前から越えていた欄は当てる前の検査が増やさせないので、ここに来るのは当たった分で越えたときだけ）。
    else if (slotShape(doc, s.slideId, s.slot) > 0) overSlots.add(tab)
  }
  const overSlides = landedMapKeys && readAllSlides(doc).length > limits.slides
  // HTML のスライドの根（TG-2）: 当たって上限を越えた根・合計、濃さの比が足りなくなったテーマは、当たった分を消す。
  const html = limits.html ?? HTML_LIMITS
  const overTotal = htmlParts.some((p) => p.root !== DECK_KEY) && deckHtmlBytes(doc) > html.total
  const badTheme = htmlParts.some((p) => p.root === DECK_KEY) && themeContrastRule(doc) !== null
  for (const p of htmlParts) {
    if (p.root === DECK_KEY) {
      if (badTheme) bad.push(p.part)
      continue
    }
    const max = p.root === DECK_CSS_KEY ? html.css : html.html
    if (overTotal || htmlBytes(doc, p.root) > max) bad.push(p.part)
  }
  // 型の入れ替え（型のスライド↔HTML。TG-2 レビュー1）: 当たった `:l` の値ごとに、同じキーの生きた値のうち保留でないものと
  // 種類を比べ、違えば当たった値を消す（当てる前の検査は、隣待ちの値を見られない）。
  const kvL = existingSlidesKv(doc)
  const inLanded = (id: Y.ID) =>
    landed.some(({ client, range }) => client === id.client && id.clock >= range.from && id.clock <= range.to)
  const roots1 = rootNameMap(doc)
  for (const { client, range } of landed) {
    for (const { item, part } of heldItems(doc, client, range)) {
      if (locate(item, roots1)?.root !== SLIDES_KEY) continue
      for (const { clock, value } of valuesInRange(item, part)) {
        const e = value as { key?: unknown; val?: unknown } | null
        const k = parseSlideKey(e?.key)
        if (k?.field !== 'l' || !kvL) continue
        const kind = isHtmlLayout((e?.val as { layout?: unknown } | null)?.layout)
        let mixed = kvL.liveIds(e?.key as string).some((other) => {
          if (inLanded(other)) return false
          const v = liveValueAt(doc, other) as { val?: { layout?: unknown } } | undefined
          return v !== undefined && isHtmlLayout(v.val?.layout) !== kind
        })
        // 前の値が分からないとき（同じ人の前の更新で消えた）も、隠れる中身ができるなら消す。
        if (!mixed) {
          mixed = kind ? filledSlots(doc, k.slideId).length > 0 : readSlideHtml(doc, k.slideId).length > 0
        }
        if (mixed) bad.push({ client, from: clock, to: clock })
      }
    }
  }
  // 保留の項目が当たって、半分のスライドができた: そのスライドの当たった項目を消す（当てる前の検査と同じ決まり）。
  const kv = existingSlidesKv(doc)
  const half = new Set([...landedIds].filter((id) => isHalfSlide(kv, id) || isOrphanChapter(kv, id)))
  // 悪い値として消すマップの値のスライドも、半分のスライドと同じに扱う（TF-1。値1つずつ消すので、同じスライドの
  // もう片方のキーが残って、半分のスライドになるのを防ぐ）。
  const roots0 = rootNameMap(doc)
  const isBad = clockLookup(bad)
  for (const { client, range } of landed) {
    for (const { item, part } of heldItems(doc, client, range)) {
      if (locate(item, roots0)?.root !== SLIDES_KEY) continue
      for (const { clock, value } of valuesInRange(item, part)) {
        if (!isBad(client, clock)) continue
        const k = parseSlideKey((value as { key?: unknown } | null)?.key)
        if (k) half.add(k.slideId)
      }
    }
  }
  if (overSlots.size > 0 || overSlides || half.size > 0) {
    const roots = rootNameMap(doc)
    for (const { client, range } of landed) {
      for (const { item: s, part } of heldItems(doc, client, range)) {
        const loc = locate(s, roots)
        if (!loc) continue
        if (loc.root === SLIDES_KEY) {
          // 項目の値ごとに（まとめられた項目の中で、範囲の中の値だけ）。
          for (const { clock, value } of valuesInRange(s, range)) {
            const k = parseSlideKey((value as { key?: unknown } | null)?.key)
            if (overSlides || (k && half.has(k.slideId))) bad.push({ client, from: clock, to: clock })
          }
        } else if (loc.root.startsWith(BODY_PREFIX) && overSlots.has(loc.root.slice(BODY_PREFIX.length))) {
          bad.push(part)
        }
      }
    }
  }
  return { resolved, undo: takeBackUpdate(doc, bad), landedSlides: [...landedIds] }
}

export const slidesContentRules: ContentRules = slidesRules()

/**
 * 保留にする更新の中の `:l` の値（キーで見分ける）が、今あるスライドの型と種類が違えば `slides.layout-kind`。
 * 根の分からない項目も見るので、ほかの根に同じ形の値を置いた更新も断る（正しい画面は作らない）。
 */
function heldLayoutKindRule(structs: unknown[], doc: Y.Doc): string | null {
  const kv = existingSlidesKv(doc)
  if (!kv) return null
  for (const s of structs) {
    if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentAny)) continue
    for (const value of s.content.arr) {
      const e = value as { key?: unknown; val?: unknown } | null
      const k = parseSlideKey(e?.key)
      if (k?.field !== 'l') continue
      const was = layoutIsHtml(kv, k.slideId)
      if (was !== null && was !== isHtmlLayout((e?.val as { layout?: unknown } | null)?.layout))
        return 'slides.layout-kind'
    }
  }
  return null
}

/** 文書の中の、生きた配列の値1つ（番号で。まとめられた項目の中の位置を数える）。無ければ undefined。 */
function liveValueAt(doc: Y.Doc, id: Y.ID): unknown {
  let item: unknown
  try {
    item = Y.getItem(doc.store, id)
  } catch {
    return undefined
  }
  if (!(item instanceof Y.Item) || item.deleted || !(item.content instanceof Y.ContentAny)) return undefined
  return item.content.arr[id.clock - item.id.clock]
}
