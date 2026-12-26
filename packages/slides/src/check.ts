// デッキまるごとの検査（SPEC v07 5.2・TL-1 の「検査」）。読むだけ。部屋（TL-2）は、更新の項目ごとの検査に
// `checkSlideEntry`・`slotAllowsStoredChild`・`slotAllowsMark` を使い、版に戻す・作る前の確かめに、これを使う。
//
// 見ること: スライドの配列の項目の形、生きたスライドの数、欄の中身（欄の決まり）、マップのどのスライドにも当たらない
// 欄のタブ、欄のタブを通したブロックの ID の重なり（文書と同じく、デッキ全体で重ならないこと）。

import { BODY_PREFIX, scanIds } from '@app/editor'
import { isEntry } from '@app/ykv'
import * as Y from 'yjs'
import { parseSlotTabId, slotTabId } from './ids'
import { DECK_CSS_KEY, HTML_PREFIX, parseHtmlRootName, readDeckCss, readSlideHtml, utf8Bytes } from './html'
import { isHtmlLayout, NOTES_SLOT, SLOT_KIND, type TabSlot } from './layouts'
import { MAX_DECK_CSS_BYTES, MAX_DECK_HTML_BYTES, MAX_HTML_BYTES, MAX_SLIDES } from './limits'
import { checkDeckEntry, contrastProblems, DECK_KEY, deckKv, describeThemeProblem } from './theme'
import { checkSlotNodes, type SlotProblem } from './slot'
import {
  checkSlideEntry,
  deletedSlideIds,
  filledSlots,
  parseSlideKey,
  readAllSlides,
  readSlotNodes,
  SLIDES_KEY,
} from './yjs'

export type DeckProblemReason =
  | 'bad_entry'
  | 'too_many_slides'
  | 'slot'
  | 'unknown_tab'
  | 'duplicate_id'
  | 'html'
  | 'theme'

export interface DeckProblem {
  reason: DeckProblemReason
  detail: string
  slideId?: string
  slot?: TabSlot
  /** 欄の中身の問題（reason が slot のとき）。 */
  problems?: SlotProblem[]
}

/**
 * `html`: 決まりの版 4（M2。`htmlSlidesEnabled` が真のときだけ部屋が渡す）。HTML のスライドの型、根 `html:<ID>`・`deck`・`deck:css` を許し、確かめる。
 * 書かなければ版 2（HTML の型と新しい根は、問題として出す）。
 */
export function checkDeck(doc: Y.Doc, opts: { html?: boolean } = {}): DeckProblem[] {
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
        const problem = checkSlideEntry(e.key, e.val, { html: opts.html })
        if (problem) add({ reason: 'bad_entry', detail: `item ${i}: ${problem}` })
        const k = parseSlideKey(e.key)
        if (k) known.add(k.slideId)
      })
    }
  }
  const slides = readAllSlides(doc)
  if (slides.length > MAX_SLIDES)
    add({ reason: 'too_many_slides', detail: `${slides.length} slides; the limit is ${MAX_SLIDES}` })
  const tabs: string[] = []
  for (const s of slides) {
    if (isHtmlLayout(s.layout)) {
      if (!opts.html)
        add({ reason: 'bad_entry', detail: `slide ${s.id} is an HTML slide (rules version 4)`, slideId: s.id })
      // HTML のスライドの欄は空のはず（型の入れ替えは無い）。発表者ノートは型に属さないので、HTML のスライドにも付く（M2）。
      for (const slot of filledSlots(doc, s.id))
        add({ reason: 'slot', detail: `${slot}: an HTML slide has no slots`, slideId: s.id, slot })
    } else {
      for (const slot of filledSlots(doc, s.id)) {
        tabs.push(slotTabId(s.id, slot))
        const problems = checkSlotNodes(SLOT_KIND[slot], readSlotNodes(doc, s.id, slot))
        if (problems.length)
          add({ reason: 'slot', detail: `${slot}: ${problems[0]!.detail}`, slideId: s.id, slot, problems })
      }
    }
    // 発表者ノート（TQ-10）。
    const notes = readSlotNodes(doc, s.id, NOTES_SLOT)
    if (notes.length) {
      tabs.push(slotTabId(s.id, NOTES_SLOT))
      const problems = checkSlotNodes('notes', notes)
      if (problems.length)
        add({ reason: 'slot', detail: `notes: ${problems[0]!.detail}`, slideId: s.id, slot: NOTES_SLOT, problems })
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
  if (opts.html) checkHtmlParts(doc, known, gone, slides, add)
  else {
    for (const name of [...doc.share.keys()]) {
      if (name.startsWith(HTML_PREFIX) || name === DECK_KEY || name === DECK_CSS_KEY)
        add({ reason: 'bad_entry', detail: `${name.slice(0, 80)} belongs to rules version 4` })
    }
  }
  const scan = scanIds(doc, tabs)
  for (const id of scan.duplicates.slice(0, 20)) add({ reason: 'duplicate_id', detail: `block id ${id} is used twice` })
  return out
}

/** 決まりの版 4 の根: `html:<ID>`（文字、持ち主のスライド、大きさ）・`deck`（テーマの項目）・`deck:css`（文字、大きさ）。 */
function checkHtmlParts(
  doc: Y.Doc,
  known: Set<string>,
  gone: Set<string>,
  slides: { id: string; layout: string }[],
  add: (p: DeckProblem) => void,
): void {
  const htmlSlides = new Set(slides.filter((s) => isHtmlLayout(s.layout)).map((s) => s.id))
  let total = 0
  for (const name of [...doc.share.keys()]) {
    if (!name.startsWith(HTML_PREFIX)) continue
    const id = parseHtmlRootName(name)
    let text: string | null = null
    try {
      text = doc.getText(name).toString()
    } catch {
      text = null
    }
    if (id === null || text === null) {
      add({ reason: 'html', detail: `${name.slice(0, 80)} is not the source of a slide` })
      continue
    }
    if (!plainText(doc.getText(name))) {
      add({
        reason: 'html',
        detail: `${name} holds something other than plain text`,
        slideId: known.has(id) ? id : undefined,
      })
      continue
    }
    if (text === '') continue
    if (!htmlSlides.has(id)) {
      // 消したスライドの残り（同時に打っていた人の文字）は、部屋が片づける。数えない。
      if (gone.has(id)) continue
      add({
        reason: 'html',
        detail: `${name} has a source but slide ${id} is not an HTML slide`,
        slideId: known.has(id) ? id : undefined,
      })
      continue
    }
    const bytes = utf8Bytes(readSlideHtml(doc, id))
    total += bytes
    if (bytes > MAX_HTML_BYTES)
      add({
        reason: 'html',
        detail: `slide ${id}: the source is ${bytes} bytes; the limit is ${MAX_HTML_BYTES}`,
        slideId: id,
      })
  }
  if (doc.share.has(DECK_CSS_KEY)) {
    let ok = true
    try {
      doc.getText(DECK_CSS_KEY)
    } catch {
      ok = false
    }
    if (!ok || !plainText(doc.getText(DECK_CSS_KEY))) add({ reason: 'html', detail: 'deck:css is not plain text' })
    else {
      const bytes = utf8Bytes(readDeckCss(doc))
      total += bytes
      if (bytes > MAX_DECK_CSS_BYTES)
        add({ reason: 'html', detail: `the deck CSS is ${bytes} bytes; the limit is ${MAX_DECK_CSS_BYTES}` })
    }
  }
  if (total > MAX_DECK_HTML_BYTES)
    add({ reason: 'html', detail: `the HTML of the deck is ${total} bytes; the limit is ${MAX_DECK_HTML_BYTES}` })
  if (doc.share.has(DECK_KEY)) {
    let arr: Y.Array<unknown> | null = null
    try {
      arr = doc.getArray<unknown>(DECK_KEY)
    } catch {
      arr = null
    }
    if (!arr || liveKeys(arr)) {
      add({ reason: 'theme', detail: 'deck is not an array' })
      return
    }
    arr.toArray().forEach((e, i) => {
      if (!isEntry(e)) {
        add({ reason: 'theme', detail: `deck item ${i} is not a { key, val } entry` })
        return
      }
      const problem = checkDeckEntry(e.key, e.val)
      if (problem) add({ reason: 'theme', detail: `deck item ${i}: ${problem}` })
    })
    // 濃さの比は、重ねた後の色で（色のキーが生きている時だけ。無ければ既定で足りている）
    const colors = deckKv(doc).get('colors')
    if (colors !== undefined && checkDeckEntry('colors', colors) === null) {
      for (const p of contrastProblems(readThemeColors(colors)))
        add({ reason: 'theme', detail: describeThemeProblem(p) })
    }
  }
}

/** マップのキー（属性）が生きているか。付けてから消したキーは `_map` に消した項目として残るので数えない（TG-1 レビュー2往復め）。 */
const liveKeys = (t: { _map: Map<string, Y.Item> }) => [...t._map.values()].some((it) => !it.deleted)

const readThemeColors = (v: unknown) => v as Parameters<typeof contrastProblems>[0]

/**
 * 素の文字だけの根か（5.1）: 生きた項目が全部文字（埋め込み・書式・入れ子の型が無い）で、マップのキーも無い。`toString` は
 * 埋め込みを数えないので、これが無いと上限をすり抜ける（TG-1 レビュー3）。
 */
function plainText(t: Y.Text): boolean {
  if (liveKeys(t)) return false
  for (let n = t._start; n !== null; n = n.right) {
    if (n.deleted) continue
    if (!(n.content instanceof Y.ContentString)) return false
  }
  return true
}
