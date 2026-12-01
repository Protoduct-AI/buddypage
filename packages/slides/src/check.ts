// デッキまるごとの検査（SPEC v07 5.2・TL-1 の「検査」）。読むだけ。部屋（TL-2）は、更新の項目ごとの検査に
// `checkSlideEntry`・`slotAllowsChild`・`slotAllowsMark` を使い、版に戻す・作る前の確かめに、これを使う。
//
// 見ること: スライドの配列の項目の形、生きたスライドの数、欄の中身（欄の決まり）、マップのどのスライドにも当たらない
// 欄のタブ、欄のタブを通したブロックの ID の重なり（文書と同じく、デッキ全体で重ならないこと）。

import { BODY_PREFIX, scanIds } from '@app/editor'
import { isEntry } from '@app/ykv'
import type * as Y from 'yjs'
import { parseSlotTabId, slotTabId } from './ids'
import { SLOT_KIND, type SlotName } from './layouts'
import { MAX_SLIDES } from './limits'
import { checkSlotNodes, type SlotProblem } from './slot'
import {
  checkSlideEntry,
  deletedSlideIds,
  filledSlots,
  parseSlideKey,
  readSlides,
  readSlotNodes,
  SLIDES_KEY,
} from './yjs'

export type DeckProblemReason = 'bad_entry' | 'too_many_slides' | 'slot' | 'unknown_tab' | 'duplicate_id'

export interface DeckProblem {
  reason: DeckProblemReason
  detail: string
  slideId?: string
  slot?: SlotName
  /** 欄の中身の問題（reason が slot のとき）。 */
  problems?: SlotProblem[]
}

export function checkDeck(doc: Y.Doc): DeckProblem[] {
  const out: DeckProblem[] = []
  const add = (p: DeckProblem) => {
    if (out.length < 100) out.push(p)
  }
  const known = new Set<string>()
  if (doc.share.has(SLIDES_KEY)) {
    // 届いただけの根は、型がまだ決まっていない。配列として読めなければ（ほかの型で使われていれば）断る。
    let arr: Y.Array<unknown> | null = null
    try {
      arr = doc.getArray<unknown>(SLIDES_KEY)
    } catch {
      arr = null
    }
    if (!arr) {
      add({ reason: 'bad_entry', detail: 'slides is not an array' })
      return out
    } else {
      arr.toArray().forEach((e, i) => {
        if (!isEntry(e)) {
          add({ reason: 'bad_entry', detail: `item ${i} is not a { key, val } entry` })
          return
        }
        const problem = checkSlideEntry(e.key, e.val)
        if (problem) add({ reason: 'bad_entry', detail: `item ${i}: ${problem}` })
        const k = parseSlideKey(e.key)
        if (k) known.add(k.slideId)
      })
    }
  }
  const slides = readSlides(doc)
  if (slides.length > MAX_SLIDES)
    add({ reason: 'too_many_slides', detail: `${slides.length} slides; the limit is ${MAX_SLIDES}` })
  const tabs: string[] = []
  for (const s of slides) {
    for (const slot of filledSlots(doc, s.id)) {
      tabs.push(slotTabId(s.id, slot))
      const problems = checkSlotNodes(SLOT_KIND[slot], readSlotNodes(doc, s.id, slot))
      if (problems.length)
        add({ reason: 'slot', detail: `${slot}: ${problems[0]!.detail}`, slideId: s.id, slot, problems })
    }
  }
  // 消したスライドの欄は空のはず（同時に打っていた人の文が残ることはある。見えないので、ここでは数えない）。
  const gone = new Set(deletedSlideIds(doc))
  for (const name of [...doc.share.keys()]) {
    if (!name.startsWith(BODY_PREFIX)) continue
    const tab = parseSlotTabId(name.slice(BODY_PREFIX.length))
    if (tab && (known.has(tab.slideId) || gone.has(tab.slideId))) continue
    // 届いただけの根は、型がまだ決まっていない。文書の本文の根と同じく、断片として読む。
    let empty = false
    try {
      empty = doc.getXmlFragment(name).length === 0
    } catch {
      empty = false
    }
    if (!empty) add({ reason: 'unknown_tab', detail: `${name.slice(0, 80)} is not a slot of a slide in the deck` })
  }
  const scan = scanIds(doc, tabs)
  for (const id of scan.duplicates.slice(0, 20)) add({ reason: 'duplicate_id', detail: `block id ${id} is used twice` })
  return out
}
