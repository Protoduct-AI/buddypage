// スライドの中身を、部屋の文書・版の写しから読む所と、部屋が作る更新（TL-2。SPEC v07 5.2・5.5）。
//
//   readSlidesState       部屋の読むだけの口（`GET /internal/read`）の中身: 生きたスライド（並びの順）、型が見せている欄の中身、
//                         隠れていて中身のある欄の名前、スライドごと・欄ごとの最後の改訂番号。**隠れた欄の中身と、消したスライドの
//                         中身は返さない**（L3・L4。道具 TL-3 と公開リンク TL-5 は、ここから選べばよい）。発表者ノートと章（TQ-10）は
//                         欄と別の所（`notes`・`chapter`）に置く。**公開リンクはノートを返さない**（`slots` だけを選ぶ）。
//   SlidesRevWatch        更新を当てる間に、勝つ値が変わったスライドのキーと、中身が変わった欄を拾う（改訂番号を書くため）。
//   slidesRestoreUpdate   版への復元の更新。
//   slidesFreshStartUpdate 複製したばかりの写しを、生きたスライドだけから始める更新（消したスライドの印と根を引き継がない）。
//   slideImageRefs        中身が指している画像の添付の ID（版の添付の行。欄の根を見る。文書はタブの一覧から見る）。

import { BODY_PREFIX, type DocNode, isAttachmentId } from '@app/editor'
import { htmlAttachmentIds, slideHtmlTitle } from '@app/shared'
import {
  DECK_CSS_KEY,
  DECK_KEY,
  deckKv,
  filledSlots,
  NOTES_SLOT,
  htmlRootName,
  isHtmlLayout,
  parseHtmlRootName,
  parseSlideKey,
  parseSlotTabId,
  readAllSlides,
  readDeckCss,
  readSlideHtml,
  setDeckCss,
  setSlideHtml,
  type SlideLayout,
  type Theme,
  THEME_KEYS,
  themePatchOf,
  readSlotNodes,
  SLIDES_KEY,
  SLOT_KIND,
  type SlotKind,
  type SlotName,
  setSlotNodes,
  slideKey,
  slidesKv,
  slotRootName,
  slotsOf,
  slotTabId,
  TAB_SLOTS,
} from '@app/slides'
import type { YKV } from '@app/ykv'
import * as Y from 'yjs'
import { revertUpdate } from '../room/snapshot'
import { convertedVersionBytes } from './convert'
import { ATTACHMENT_REF_RE } from '../lib/attachments'

/** 部屋の保存（kv）に置く、スライドごと・欄ごとの最後の改訂番号の鍵の頭。後ろはスライドの ID か、欄のタブの ID。 */
export const KV_SLIDES_REV = 'slides.rev:'
/** デッキ（テーマと共通の CSS）の最後の改訂番号の鍵（TG-2。SPEC_slides_ext 5.1）。 */
export const KV_SLIDES_DECK_REV = 'slides.rev.deck'

export interface SlotState {
  name: SlotName
  kind: SlotKind
  /** 最後に中身が変わった改訂番号（まだ書いたことが無ければ 0）。 */
  rev: number
  /** 中身（保存してあるとおりの素の JSON。ブロックの ID つき）。 */
  nodes: DocNode[]
}

export interface SlideState {
  id: string
  /** 並びの番号（1から）。 */
  number: number
  /** 型の名前。`html` は HTML のスライド（欄は空、`html` にソース。TG-2）。 */
  layout: SlideLayout
  /** 順の印（並べ替えの手がかり。画面と道具が使う）。 */
  order: string
  /** 最後に順の印・型が変わった改訂番号。 */
  rev: number
  /** 型が見せている欄（型の並びの順）。 */
  slots: SlotState[]
  /** 型が見せていない欄のうち、中身のあるもの（名前だけ。中身は返さない）。 */
  hidden: SlotName[]
  /** 発表者ノート（TQ-10。開ける人に返す。公開リンクには出さない）。 */
  notes: { rev: number; nodes: DocNode[] }
  /** 章の名前（このスライドから章が始まるときだけ。無ければ null）。 */
  chapter: string | null
  /** HTML のスライドだけ: ソース（文字のまま。人の書いたもの）と、そこから取った題（5.4）。 */
  html?: string
  title?: string
}

export interface SlidesState {
  slides: SlideState[]
  /** 消したスライドの数。 */
  deleted: number
  /** テーマのうち、既定と違うキーだけ（何も決めていなければ空。TG-2）。 */
  theme: Partial<Theme>
  /** 共通の CSS（無ければ空）。 */
  css: string
  /** テーマ・共通の CSS の最後の改訂番号（まだ無ければ 0）。 */
  deckRev: number
}

export function readSlidesState(
  doc: Y.Doc,
  revOf: (id: string) => number | null,
  deckRevOf: () => number | null = () => null,
): SlidesState {
  const slides = readAllSlides(doc)
  const out: SlideState[] = slides.map((s) => {
    if (isHtmlLayout(s.layout)) {
      const html = readSlideHtml(doc, s.id)
      return {
        id: s.id,
        number: s.number,
        layout: s.layout,
        order: s.order,
        rev: revOf(s.id) ?? 0,
        slots: [],
        hidden: [],
        notes: { rev: revOf(slotTabId(s.id, NOTES_SLOT)) ?? 0, nodes: readSlotNodes(doc, s.id, NOTES_SLOT) },
        chapter: s.chapter ?? null,
        html,
        title: slideHtmlTitle(html),
      }
    }
    const shown = slotsOf(s.layout)
    return {
      id: s.id,
      number: s.number,
      layout: s.layout,
      order: s.order,
      rev: revOf(s.id) ?? 0,
      slots: shown.map((name) => ({
        name,
        kind: SLOT_KIND[name],
        rev: revOf(slotTabId(s.id, name)) ?? 0,
        nodes: readSlotNodes(doc, s.id, name),
      })),
      hidden: filledSlots(doc, s.id).filter((name) => !shown.includes(name)),
      notes: { rev: revOf(slotTabId(s.id, NOTES_SLOT)) ?? 0, nodes: readSlotNodes(doc, s.id, NOTES_SLOT) },
      chapter: s.chapter ?? null,
    }
  })
  let deleted = 0
  if (doc.share.has(SLIDES_KEY)) {
    for (const key of slidesKv(doc).keys()) if (parseSlideKey(key)?.field === 'x') deleted++
  }
  return { slides: out, deleted, theme: themePatchOf(doc), css: readDeckCss(doc), deckRev: deckRevOf() ?? 0 }
}

function firstMapParent(t: Y.AbstractType<unknown>): unknown {
  for (const item of t._map.values()) return item.parent
  return undefined
}

/**
 * 更新を当てる間に、改訂番号を書くものを拾う（ボードの要素ごとの番号と同じ考え。T3a-2）。
 *   - スライド: `@app/ykv` の知らせで、勝つ値が変わったキーのスライド（負けた同時の書き込みと、重なりの片づけは拾わない）。
 *   - 欄: 取引で変わった型の根が、欄の根（`body:<スライドの ID>-<欄>`）のもの。
 * `stop` を必ず呼ぶ。
 */
export class SlidesRevWatch {
  readonly changed = new Set<string>()
  /** テーマか共通の CSS が変わった（TG-2）。 */
  deck = false
  readonly #doc: Y.Doc
  readonly #kv: YKV<unknown>
  readonly #onKeys = (changes: Map<string, unknown>) => {
    for (const key of changes.keys()) {
      const k = parseSlideKey(key)
      if (k) this.changed.add(k.slideId)
    }
  }
  readonly #onTx = (tr: Y.Transaction) => {
    if (tr.changed.size === 0) return
    let roots: Map<unknown, string> | null = null
    for (const type of tr.changed.keys()) {
      let t = type as Y.AbstractType<unknown>
      for (let guard = 0; t._item !== null && guard < 256; guard++) t = t._item.parent as Y.AbstractType<unknown>
      if (!roots) {
        roots = new Map()
        for (const [name, r] of this.#doc.share) roots.set(r, name)
      }
      // 更新で先に届いた根は、型の決まっていない仮の物で、同じ取引の中で（文書の追跡などが）本物の型に作り替えると、文書の
      // 根の表からは外れる（項目の親は、作り替えた型に付け替わる）。そのときは、項目の親から今の根を引く。
      const name = roots.get(t) ?? roots.get(t._start?.parent) ?? roots.get(firstMapParent(t))
      if (name === DECK_KEY || name === DECK_CSS_KEY) {
        this.deck = true
        continue
      }
      const htmlId = parseHtmlRootName(name)
      if (htmlId !== null) {
        this.changed.add(htmlId)
        continue
      }
      if (!name?.startsWith(BODY_PREFIX)) continue
      const tab = parseSlotTabId(name.slice(BODY_PREFIX.length))
      if (tab) this.changed.add(slotTabId(tab.slideId, tab.slot))
    }
  }

  constructor(doc: Y.Doc) {
    this.#doc = doc
    this.#kv = slidesKv(doc)
    this.#kv.observe(this.#onKeys)
    doc.on('afterTransaction', this.#onTx)
  }

  stop(): void {
    this.#kv.unobserve(this.#onKeys)
    this.#doc.off('afterTransaction', this.#onTx)
  }
}

/**
 * スライドを、古い版（Yjs の状態）の中身に戻す更新を作る。戻すものが無ければ null。`current` は読むだけ。
 *
 * 文書と同じ `revertUpdate`（版の後の変更を全部取り消す）を使い、1つだけ足す: **版の後に足したスライドは、キーを消すのでは
 * なく、消した印 `:x` を書いて消す**（`revertUpdate` だけだと、キーの無いスライドになり、その欄に打っていた人の更新が
 * 「マップに無い欄」として断られ、画面の文書を捨てさせる。消したスライドの欄への書き込みなら、受けて片づける）。
 * 版の後に消したスライドは、`:x` を取り消して、同じ ID で生き返る（部屋の復元だけが `:x` を消せる。人の更新は消せない）。
 * 隠れた欄も、版のとおりに戻る。
 */
/** 版 5 の復元で、版の型のスライドを HTML へ移し替えられなかった（TJ-10。理由の名前だけ持つ）。 */
export class SlidesRestoreConvertError extends Error {
  constructor(readonly convertCause: string) {
    super(`the version's slides could not be moved to HTML (${convertCause})`)
    this.name = 'SlidesRestoreConvertError'
  }
}

export function slidesRestoreUpdate(
  current: Y.Doc,
  old: Uint8Array,
  opts: {
    crossGeneration?: boolean
    /**
     * 型のスライドを閉じた部屋（版 5。TJ-10）か。そうなら、型のスライドがある版は、写しで HTML へ移し替えてから中身で戻す
     * （型のスライドのまま戻さない。SPEC_slides_ext_v03 5.5「戻す」）。移し替えられなければ `SlidesRestoreConvertError`。
     */
    htmlOnly?: boolean
  } = {},
): Uint8Array | null {
  if (opts.htmlOnly) {
    const converted = convertedVersionBytes(old)
    if (!converted.ok) throw new SlidesRestoreConvertError(converted.cause)
    if (converted.converted) return slidesValueRestoreUpdate(current, converted.bytes)
  }
  // 「軽くする」（TC-2）の前の世代の版は、今の文書と歴史を分け合わない（今の文書は、サーバーの番号で書き直した別の項目）。
  // 取り消し（`revertUpdate`）は、版の文書に今の差分を足して作るので、番号が重なると壊れる。中身で戻す。
  if (opts.crossGeneration || !sharesHistory(current, old)) return slidesValueRestoreUpdate(current, old)
  const revert = revertUpdate(current, old)
  const scratch = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(current))
    const before = Y.encodeStateVector(current)
    if (revert) Y.applyUpdate(scratch, revert)
    const alive = new Set(readAllSlides(scratch).map((s) => s.id))
    const kv = slidesKv(scratch)
    const gone: string[] = []
    for (const s of readAllSlides(current)) {
      if (alive.has(s.id)) continue
      if (!kv.has(slideKey(s.id, 'x'))) gone.push(s.id)
    }
    if (gone.length > 0) {
      scratch.transact(() => {
        kv.setMany(gone.map((id) => [slideKey(id, 'x'), true] as const))
        // 残りのキー（版の後に足した `:o`・`:l`・`:s` は取り消しで消えている）と欄は、部屋の片づけの決まりと同じに空にする。
        kv.deleteMany(
          gone.flatMap((id) => [slideKey(id, 'o'), slideKey(id, 'l'), slideKey(id, 's')].filter((k) => kv.has(k))),
        )
        for (const id of gone) {
          for (const slot of TAB_SLOTS) {
            const name = slotRootName(id, slot)
            if (!scratch.share.has(name)) continue
            const root = scratch.getXmlFragment(name)
            if (root.length) root.delete(0, root.length)
          }
          clearHtml(scratch, id)
        }
      })
    }
    if (!revert && gone.length === 0) return null
    return Y.encodeStateAsUpdate(scratch, before)
  } finally {
    scratch.destroy()
  }
}

/** 版の文書が、今の文書の過去か（版の状態ベクトルが、今の状態ベクトルに含まれる）。 */
function sharesHistory(current: Y.Doc, old: Uint8Array): boolean {
  const have = Y.decodeStateVector(Y.encodeStateVector(current))
  for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(old))) {
    if ((have.get(client) ?? 0) < clock) return false
  }
  return true
}

/**
 * 中身で戻す（TC-2。前の世代の版）: 版の生きたスライドの順の印・型・欄の中身（隠れた欄も）を書き、版に無い今のスライドは消した印で
 * 消す（`slidesRestoreUpdate` と同じ決まり）。版の後に消したスライドは、`:x` を消して同じ ID で生き返る（部屋の復元だけが消せる）。
 * 同じ中身の欄は書かない。
 */
function slidesValueRestoreUpdate(current: Y.Doc, old: Uint8Array): Uint8Array | null {
  const version = new Y.Doc()
  const scratch = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(version, old)
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(current))
    const before = Y.encodeStateVector(scratch)
    const want = readAllSlides(version)
    const wantIds = new Set(want.map((s) => s.id))
    const gone = readAllSlides(scratch).filter((s) => !wantIds.has(s.id))
    const kv = slidesKv(scratch)
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    scratch.transact(() => {
      for (const s of want) {
        const sets: [string, unknown][] = []
        if (kv.get(slideKey(s.id, 'o')) !== s.order) sets.push([slideKey(s.id, 'o'), s.order])
        if (!same(kv.get(slideKey(s.id, 'l')), { layout: s.layout }))
          sets.push([slideKey(s.id, 'l'), { layout: s.layout }])
        if (sets.length > 0) kv.setMany(sets)
        if (kv.has(slideKey(s.id, 'x'))) kv.deleteMany([slideKey(s.id, 'x')])
        // 章の印（TQ-10）も版のとおりに。HTML のスライドにも付く（M2）。
        if (s.chapter !== undefined) {
          if (!same(kv.get(slideKey(s.id, 's')), { title: s.chapter }))
            kv.set(slideKey(s.id, 's'), { title: s.chapter })
        } else if (kv.has(slideKey(s.id, 's'))) kv.deleteMany([slideKey(s.id, 's')])
        if (isHtmlLayout(s.layout)) {
          const html = readSlideHtml(version, s.id)
          if (html !== readSlideHtml(scratch, s.id)) setSlideHtml(scratch, s.id, html)
        }
        // HTML のスライドは欄を持たない（ノートだけ。TG-2・M2）。
        for (const slot of isHtmlLayout(s.layout) ? [NOTES_SLOT] : TAB_SLOTS) {
          const nodes = readSlotNodes(version, s.id, slot)
          if (same(nodes, readSlotNodes(scratch, s.id, slot))) continue
          if (nodes.length > 0) setSlotNodes(scratch, s.id, slot, nodes)
          else {
            const root = scratch.getXmlFragment(slotRootName(s.id, slot))
            if (root.length) root.delete(0, root.length)
          }
        }
      }
      if (gone.length > 0) {
        kv.setMany(gone.map((s) => [slideKey(s.id, 'x'), true] as const))
        kv.deleteMany(
          gone.flatMap((s) => [slideKey(s.id, 'o'), slideKey(s.id, 'l'), slideKey(s.id, 's')].filter((k) => kv.has(k))),
        )
        for (const s of gone) {
          for (const slot of TAB_SLOTS) {
            const name = slotRootName(s.id, slot)
            if (!scratch.share.has(name)) continue
            const root = scratch.getXmlFragment(name)
            if (root.length) root.delete(0, root.length)
          }
          clearHtml(scratch, s.id)
        }
      }
      // テーマと共通の CSS も、版のとおりに（TG-2）。
      copyDeck(version, scratch)
    })
    const update = Y.encodeStateAsUpdate(scratch, before)
    const decoded = Y.decodeUpdate(update)
    return decoded.structs.length > 0 || decoded.ds.clients.size > 0 ? update : null
  } finally {
    version.destroy()
    scratch.destroy()
  }
}

/**
 * 複製したばかりの写しを始める更新（ボードの `boardFreshStartUpdate` と同じ考え。R14）: 生きたスライドだけを、同じ ID・
 * 同じ順の印・同じ型・同じ欄の中身（隠れた欄も）・同じノートと章で書く。消したスライドの印と欄の根は引き継がない（構造の数を引き継がない）。
 * 生きたスライドが無ければ null（空のまま始める）。
 */
export function slidesFreshStartUpdate(bytes: Uint8Array): Uint8Array | null {
  const version = new Y.Doc()
  const fresh = new Y.Doc()
  try {
    Y.applyUpdate(version, bytes)
    const slides = readAllSlides(version)
    if (slides.length === 0 && !hasDeck(version)) return null
    fresh.transact(() => {
      const kv = slidesKv(fresh)
      kv.setMany(
        slides.flatMap((s): [string, unknown][] => [
          [slideKey(s.id, 'o'), s.order],
          [slideKey(s.id, 'l'), { layout: s.layout }],
          ...(s.chapter !== undefined ? [[slideKey(s.id, 's'), { title: s.chapter }] as [string, unknown]] : []),
        ]),
      )
      for (const s of slides) {
        if (isHtmlLayout(s.layout)) {
          const html = readSlideHtml(version, s.id)
          if (html) setSlideHtml(fresh, s.id, html)
        } else {
          for (const slot of filledSlots(version, s.id))
            setSlotNodes(fresh, s.id, slot, readSlotNodes(version, s.id, slot))
        }
        const notes = readSlotNodes(version, s.id, NOTES_SLOT)
        if (notes.length) setSlotNodes(fresh, s.id, NOTES_SLOT, notes)
      }
      copyDeck(version, fresh)
    })
    return Y.encodeStateAsUpdate(fresh)
  } finally {
    version.destroy()
    fresh.destroy()
  }
}

/**
 * 中身が指している画像の添付の ID（重なりなし、出てきた順）。生きたスライドの、中身のある欄を全部（隠れた欄も。型を戻すと
 * 見えるため）。消したスライドは見ない。ハッシュから作った形（32桁）だけ（文書の `attachmentRefsIn` と同じ決まり）。
 */
export function slideImageRefs(doc: Y.Doc): string[] {
  const seen = new Set<string>()
  const walk = (nodes: readonly DocNode[]) => {
    for (const n of nodes) {
      if (n.type === 'image') {
        const ref = (n.attrs as { attachment?: unknown } | undefined)?.attachment
        if (typeof ref === 'string' && isAttachmentId(ref)) {
          const lower = ref.toLowerCase()
          if (ATTACHMENT_REF_RE.test(lower)) seen.add(lower)
        }
      }
      if (n.content) walk(n.content)
    }
  }
  for (const s of readAllSlides(doc)) {
    if (isHtmlLayout(s.layout)) {
      for (const id of htmlAttachmentIds(readSlideHtml(doc, s.id))) addHtmlRef(seen, id)
      continue
    }
    for (const slot of filledSlots(doc, s.id)) walk(readSlotNodes(doc, s.id, slot))
  }
  // 共通の CSS が指す画像（HTML のスライドの全部に効く。TG-2）。
  for (const id of htmlAttachmentIds(readDeckCss(doc))) addHtmlRef(seen, id)
  return [...seen]
}

/** HTML のソース・CSS の `attachment:<ID>`（32桁の形だけ。文書と同じ決まり）。 */
function addHtmlRef(seen: Set<string>, id: string): void {
  const lower = id.toLowerCase()
  if (isAttachmentId(lower) && ATTACHMENT_REF_RE.test(lower)) seen.add(lower)
}

/** 消したスライドの HTML のソースを空にする（根があれば）。 */
function clearHtml(doc: Y.Doc, slideId: string): void {
  const name = htmlRootName(slideId)
  if (!doc.share.has(name)) return
  const t = doc.getText(name)
  if (t.length) t.delete(0, t.length)
}

/** テーマか共通の CSS があるか。 */
function hasDeck(doc: Y.Doc): boolean {
  return Object.keys(themePatchOf(doc)).length > 0 || readDeckCss(doc) !== ''
}

/** 版（`from`）のテーマと共通の CSS を、`to` に書く（違う所だけ。既定のキーは消す）。呼ぶ側の取引の中で。 */
function copyDeck(from: Y.Doc, to: Y.Doc): void {
  const want = themePatchOf(from) as Record<string, unknown>
  if (to.share.has(DECK_KEY) || Object.keys(want).length > 0) {
    const kv = deckKv(to)
    const sets: [string, unknown][] = []
    const dels: string[] = []
    for (const k of THEME_KEYS) {
      const now = kv.get(k)
      if (want[k] === undefined) {
        if (now !== undefined) dels.push(k)
      } else if (JSON.stringify(now) !== JSON.stringify(want[k])) sets.push([k, want[k]])
    }
    if (dels.length) kv.deleteMany(dels)
    if (sets.length) kv.setMany(sets)
  }
  const css = readDeckCss(from)
  if (css !== readDeckCss(to)) setDeckCss(to, css)
}
