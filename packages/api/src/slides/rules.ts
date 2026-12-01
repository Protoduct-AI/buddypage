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
  isHalfSlide,
  locate,
  type MapScan,
  rootNameMap,
  SLIDES_LIMITS,
  type SlidesLimits,
  slideIdsOfItems,
  slidesPort,
  slidesProbeCheck,
  slotLength,
} from './check'
import { slidesCleanupUpdate } from './cleanup'
import { BODY_PREFIX } from '@app/editor'
import { parseSlideKey, readSlides, SLIDES_KEY, slotTabId } from '@app/slides'

export function slidesRules(limits: SlidesLimits = SLIDES_LIMITS): ContentRules {
  return {
    check({ decoded, doc, source }: CheckInput): RulesVerdict {
      const scan: MapScan = { reject: null, written: new Set() }
      const d = decoded as unknown as {
        structs: unknown[]
        ds: { clients: Map<number, { clock: number; len: number }[]> }
      }
      const result = scanUpdate(d as never, doc, source, slidesPort(scan, d.ds.clients))
      if (result.reject !== null) return { verdict: 'reject', rule: result.reject }
      if (scan.reject !== null) return { verdict: 'reject', rule: scan.reject }
      const probeCheck = (probe: Y.Doc) => slidesProbeCheck(probe, doc, d, source, limits, scan)
      if (result.unresolved.size === 0) return { verdict: 'accept', probeCheck }
      if (result.unresolved.size > MAX_UNRESOLVED_CLIENTS)
        return { verdict: 'reject', rule: 'slides.unresolved-too-wide' }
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
  const port = slidesPort(null, null)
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
    let keys = false
    for (const [client, range] of ranges) {
      // 保留の項目は、人の更新か部屋の更新かを覚えていない。人の決まり（狭いほう）で確かめる（文書と同じ）。
      const docBad = checkStoredRange(doc, client, range, 'person', port)
      const slotBad = docBad === null ? null : checkStoredSlotRange(doc, client, range)
      if (docBad === null || slotBad === null) {
        pending = true
        break
      }
      // どちらも、範囲の中の番号だけ（まとめられた項目の、範囲の外の受けた分を消さない。room/held-rollback.ts）。
      found.push(...docBad, ...slotBad.bad)
      slots.push(...slotBad.slots)
      for (const k of slotBad.mapKeys) {
        const parsed = parseSlideKey(k)
        if (!parsed) continue
        ids.push(parsed.slideId)
        if (parsed.field !== 'x') keys = true
      }
    }
    if (pending) continue
    bad.push(...found)
    for (const [client, range] of ranges) landed.push({ client, range })
    for (const s of slots) landedSlots.set(slotTabId(s.slideId, s.slot), s)
    for (const s of slots) landedIds.add(s.slideId)
    for (const id of ids) landedIds.add(id)
    if (keys) landedMapKeys = true
    resolved.push(hold.seq)
  }
  if (resolved.length === 0) return null
  // 上限: 保留の項目が当たって越えたら、当たった分を消す（数えずに入った分だけ。ボードと同じ）。
  const overSlots = new Set<string>()
  for (const [tab, s] of landedSlots) if (slotLength(doc, s.slideId, s.slot) > limits.slotChars) overSlots.add(tab)
  const overSlides = landedMapKeys && readSlides(doc).length > limits.slides
  // 保留の項目が当たって、半分のスライドができた: そのスライドの当たった項目を消す（当てる前の検査と同じ決まり）。
  const kv = existingSlidesKv(doc)
  const half = new Set([...landedIds].filter((id) => isHalfSlide(kv, id)))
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
