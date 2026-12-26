// 並びの操作と取り消し（deck.ts。SPEC v07 5.5 の L8 (2)、5.2 の「取り消しで戻るのは、消した人が消した分だけ（推測。TL-4 で
// 確かめる）」）。2つの画面は、2つの Y.Doc を更新でつないで作る。
import { describe, expect, test } from 'bun:test'
import { parseMarkdown, textOf } from '@app/editor'
import {
  addSlide,
  createDeck,
  HTML_SLIDE_STARTER,
  NOTES_SLOT,
  readAllSlides,
  readSlideHtml,
  setChapter,
  setSlideHtml,
  deletedSlideIds,
  filledSlots,
  readSlides,
  readSlotNodes,
  setLayout,
  setSlotNodes,
  slotRoot,
} from '@app/slides'
import * as Y from 'yjs'
import { applyDeckOp, DeckHistory } from './deck'

const md = (s: string) => parseMarkdown(s)
const text = (doc: Y.Doc, id: string, slot: 'title' | 'body' | 'body2' = 'title') =>
  readSlotNodes(doc, id, slot).map(textOf).join('\n')
const order = (doc: Y.Doc) => readSlides(doc).map((s) => text(doc, s.id))

function deck(titles: string[]) {
  const doc = new Y.Doc()
  const ids = createDeck(
    doc,
    titles.map((title) => ({ layout: 'content' as const, slots: { title: md(title) } })),
  )
  return { doc, ids }
}

/** 2つの画面（更新を、つないだまま互いに送る。`hold` の間は送らない）。 */
function pair(titles: string[]) {
  const a = deck(titles)
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc))
  const link = { on: true, queueA: [] as Uint8Array[], queueB: [] as Uint8Array[] }
  a.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'peer') return
    if (link.on) Y.applyUpdate(b, u, 'peer')
    else link.queueA.push(u)
  })
  b.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'peer') return
    if (link.on) Y.applyUpdate(a.doc, u, 'peer')
    else link.queueB.push(u)
  })
  const reconnect = () => {
    link.on = true
    for (const u of link.queueA.splice(0)) Y.applyUpdate(b, u, 'peer')
    for (const u of link.queueB.splice(0)) Y.applyUpdate(a.doc, u, 'peer')
  }
  return { a: a.doc, b, ids: a.ids, link, reconnect }
}

describe('deck operations', () => {
  test('an HTML slide can be added with its own source (a template, TJ-12); undo removes it, redo brings the source back', () => {
    const { doc, ids } = deck(['一'])
    const h = new DeckHistory(doc)
    const added = h.run({ type: 'add', layout: 'html', html: '<section><h1>見本</h1></section>', after: ids[0] })
    if (!('select' in added)) throw new Error('not added')
    expect(readAllSlides(doc).map((s) => s.layout)).toEqual(['content', 'html'])
    expect(readSlideHtml(doc, added.select!)).toBe('<section><h1>見本</h1></section>')
    h.undo()
    expect(readAllSlides(doc).map((s) => s.layout)).toEqual(['content'])
    h.redo()
    const again = readAllSlides(doc)[1]!
    expect(readSlideHtml(doc, again.id)).toBe('<section><h1>見本</h1></section>')
    // 書かなければ、今までどおりのひな形。
    h.run({ type: 'add', layout: 'html', after: undefined })
    expect(readSlideHtml(doc, readAllSlides(doc).at(-1)!.id)).toBe(HTML_SLIDE_STARTER)
  })

  test('add, duplicate, move, layout and delete, each undone and redone', () => {
    const { doc, ids } = deck(['一', '二', '三'])
    const h = new DeckHistory(doc)
    const added = h.run({ type: 'add', layout: 'section', after: ids[0] })
    expect('select' in added && added.select).toBeTruthy()
    expect(readSlides(doc).map((s) => s.layout)).toEqual(['content', 'section', 'content', 'content'])
    h.run({ type: 'duplicate', id: ids[2]! })
    expect(order(doc)).toEqual(['一', '', '二', '三', '三'])
    h.run({ type: 'move', id: ids[0]!, after: ids[2]! })
    expect(order(doc)).toEqual(['', '二', '三', '一', '三'])
    h.run({ type: 'layout', id: ids[1]!, layout: 'two_column' })
    h.run({ type: 'delete', id: ids[2]! })
    expect(order(doc)).toEqual(['', '二', '一', '三'])

    h.undo() // 消したのを戻す（前にあった「二」の後ろ）
    expect(order(doc)).toEqual(['', '二', '三', '一', '三'])
    h.undo() // 型を戻す
    expect(readSlides(doc).find((s) => s.id === ids[1])?.layout).toBe('content')
    h.undo() // 動かしたのを戻す
    expect(order(doc)).toEqual(['一', '', '二', '三', '三'])
    h.undo() // 複製を戻す
    h.undo() // 足したのを戻す
    expect(order(doc)).toEqual(['一', '二', '三'])
    expect(h.canUndo).toBe(false)

    h.redo()
    h.redo()
    expect(order(doc)).toEqual(['一', '', '二', '三', '三'])
    expect(h.canRedo).toBe(true)
  })

  test('undoing a delete adds the slide back with a new ID, all its fields (hidden ones too), in the same place', () => {
    const { doc, ids } = deck(['一', '二', '三'])
    setSlotNodes(doc, ids[1]!, 'body2', md('右の本文'))
    setSlotNodes(doc, ids[1]!, 'body', md('左の本文'))
    const h = new DeckHistory(doc)
    h.run({ type: 'delete', id: ids[1]! })
    expect(deletedSlideIds(doc)).toContain(ids[1]!)
    const r = h.undo()
    expect(r && 'select' in r).toBe(true)
    const back = readSlides(doc)[1]!
    expect(back.id).not.toBe(ids[1])
    expect(text(doc, back.id)).toBe('二')
    expect(text(doc, back.id, 'body')).toBe('左の本文')
    expect(text(doc, back.id, 'body2')).toBe('右の本文') // content の型では隠れている欄も戻る
    expect(filledSlots(doc, back.id).sort()).toEqual(['body', 'body2', 'title'])
    // 消した印は残る（人の更新では消せない）。
    expect(deletedSlideIds(doc)).toContain(ids[1]!)
  })

  test('older history that named the deleted slide follows it to its new ID', () => {
    const { doc, ids } = deck(['一', '二'])
    const h = new DeckHistory(doc)
    h.run({ type: 'layout', id: ids[1]!, layout: 'section' })
    h.run({ type: 'delete', id: ids[1]! })
    h.undo() // 足し直す（新しい ID）
    h.undo() // 型を戻す: 新しい ID のスライドに効く
    expect(readSlides(doc).map((s) => s.layout)).toEqual(['content', 'content'])
  })

  test('a restored slide whose neighbour is gone goes after the nearest earlier slide still there', () => {
    const { doc, ids } = deck(['一', '二', '三', '四'])
    const h = new DeckHistory(doc)
    h.run({ type: 'delete', id: ids[2]! })
    applyDeckOp(doc, { type: 'delete', id: ids[1]! }) // 前のスライドを、ほかの操作で消す
    h.undo()
    expect(order(doc)).toEqual(['一', '三', '四'])
  })

  test('history for a slide someone else deleted is dropped, and the next undo still works', () => {
    const { a, b, ids } = pair(['一', '二', '三'])
    const h = new DeckHistory(a)
    h.run({ type: 'layout', id: ids[0]!, layout: 'section' })
    h.run({ type: 'move', id: ids[2]!, after: null })
    expect(order(a)).toEqual(['三', '一', '二'])
    new DeckHistory(b).run({ type: 'delete', id: ids[2]! }) // ほかの人が「三」を消す
    expect(order(a)).toEqual(['一', '二'])
    h.undo() // 動かしたのは戻せない（消された）→ 捨てて、型を戻す
    expect(readSlides(a)[0]?.layout).toBe('content')
    expect(order(b)).toEqual(['一', '二'])
  })

  test('the 200-slide limit refuses add, duplicate and restore', () => {
    const doc = new Y.Doc()
    createDeck(
      doc,
      Array.from({ length: 200 }, () => ({ layout: 'section' as const })),
    )
    const h = new DeckHistory(doc)
    const first = readSlides(doc)[0]!.id
    expect(h.run({ type: 'add', layout: 'content', after: undefined })).toEqual({ failed: 'too_many_slides' })
    expect(h.run({ type: 'duplicate', id: first })).toEqual({ failed: 'too_many_slides' })
    h.run({ type: 'delete', id: first })
    h.run({ type: 'add', layout: 'content', after: undefined })
    // 取り消し（足したのを消す）→ 取り消し（消したのを戻す）は、上限の内なので通る。
    h.undo()
    h.undo()
    expect(readSlides(doc)).toHaveLength(200)
  })
})

// SPEC v07 5.2「取り消しで戻るのは、消した人が消した分だけ（推測。TL-4 で確かめて、そのとおり画面に書く）」の確かめ。
describe('what undoing a delete brings back (checked for 5.2)', () => {
  test('only the person who deleted can bring it back; the others have nothing to undo', () => {
    const { a, b, ids } = pair(['一', '二'])
    const ha = new DeckHistory(a)
    const hb = new DeckHistory(b)
    ha.run({ type: 'delete', id: ids[1]! })
    expect(hb.undo()).toBeNull()
    expect(order(b)).toEqual(['一'])
    ha.undo()
    expect(order(b)).toEqual(['一', '二'])
  })

  test('words someone else typed before the delete reached the deleter come back; words typed after do not', () => {
    const { a, b, ids, link, reconnect } = pair(['一', '二'])
    // はるか（b）が「二」の本文に打つ。うめ（a）に届く。
    b.transact(() => setSlotNodes(b, ids[1]!, 'body', md('届いた文')))
    expect(text(a, ids[1]!, 'body')).toBe('届いた文')
    // 切れている間に、うめが消し、はるかが続きを打つ（同時）。
    link.on = false
    const ha = new DeckHistory(a)
    ha.run({ type: 'delete', id: ids[1]! })
    const root = slotRoot(b, ids[1]!, 'body')
    b.transact(() => {
      const para = root.get(0) as Y.XmlElement
      ;(para.get(0) as Y.XmlText).insert(4, '（後から）')
    })
    reconnect()
    // 消すほうが勝つ（5.2）。はるかにも消えて見える。
    expect(order(b)).toEqual(['一'])
    // うめが戻す: うめの画面に届いていた分（「届いた文」）だけが戻る。後から打った分は戻らない。
    ha.undo()
    const back = readSlides(a)[1]!
    expect(text(a, back.id, 'body')).toBe('届いた文')
    expect(text(b, back.id, 'body')).toBe('届いた文')
  })

  test('a layout change made by someone else on the deleted slide is not what comes back', () => {
    const { a, b, ids } = pair(['一', '二'])
    const ha = new DeckHistory(a)
    ha.run({ type: 'delete', id: ids[1]! })
    setLayout(a, readSlides(a)[0]!.id, 'section') // 無関係な変更
    ha.undo()
    expect(readSlides(b).map((s) => s.layout)).toEqual(['section', 'content'])
  })
})

// SPEC v07 L9 (7): 並べ替え・型の取り消しは、今の値が自分の変えた値のままのときだけ戻す。
describe('undo does not roll back what someone else changed later', () => {
  test('layout: someone changed it after me → skipped with "changed"; the next undo still works', () => {
    const { a, b, ids } = pair(['一', '二'])
    const h = new DeckHistory(a)
    h.run({ type: 'move', id: ids[1]!, after: null })
    h.run({ type: 'layout', id: ids[0]!, layout: 'section' })
    setLayout(b, ids[0]!, 'two_column') // ほかの人が後で替える
    expect(h.undo()).toEqual({ failed: 'changed' })
    expect(readSlides(a).find((s) => s.id === ids[0])?.layout).toBe('two_column')
    h.undo() // 並べ替えは、自分の値のままなので戻る
    expect(order(a)).toEqual(['一', '二'])
  })

  test('move: someone moved the same slide after me → skipped', () => {
    const { a, b, ids } = pair(['一', '二', '三'])
    const h = new DeckHistory(a)
    h.run({ type: 'move', id: ids[2]!, after: null })
    expect(order(a)).toEqual(['三', '一', '二'])
    applyDeckOp(b, { type: 'move', id: ids[2]!, after: ids[0]! }) // ほかの人が動かし直す
    expect(order(a)).toEqual(['一', '三', '二'])
    expect(h.undo()).toEqual({ failed: 'changed' })
    expect(order(a)).toEqual(['一', '三', '二'])
  })

  test('unchanged values are undone and redone as usual', () => {
    const { doc, ids } = deck(['一', '二'])
    const h = new DeckHistory(doc)
    h.run({ type: 'layout', id: ids[0]!, layout: 'section' })
    h.undo()
    expect(readSlides(doc)[0]?.layout).toBe('content')
    h.redo()
    expect(readSlides(doc)[0]?.layout).toBe('section')
  })
})

// コードレビュー TL-4 の1往復め（軽1）: 足した・複製したスライドの取り消しで、その後にほかの人が打った文を黙って消さない。
describe('undoing an add does not silently delete what someone else wrote on it', () => {
  test('someone typed on the slide I added → skipped with "changed"; my own typing does not block it', () => {
    const { a, b } = pair(['一'])
    const h = new DeckHistory(a)
    const r = h.run({ type: 'add', layout: 'content', after: undefined })
    const added = 'select' in r ? r.select! : ''
    // 自分が題を打つだけなら、取り消せる。
    setSlotNodes(a, added, 'title', md('自分の題'))
    expect(h.undo()).toMatchObject({ inverse: { type: 'restore' } })
    h.redo() // 足し直す（新しい ID）
    const again = readSlides(a)[1]!.id
    setSlotNodes(b, again, 'body', md('はるかの文')) // ほかの人が打つ
    expect(h.undo()).toEqual({ failed: 'changed' })
    expect(readSlides(a)).toHaveLength(2)
    expect(text(a, again, 'body')).toBe('はるかの文')
  })

  test('the same for a duplicated slide', () => {
    const { a, b, ids } = pair(['一'])
    const h = new DeckHistory(a)
    const r = h.run({ type: 'duplicate', id: ids[0]! })
    const copy = 'select' in r ? r.select! : ''
    setSlotNodes(b, copy, 'title', md('はるかが直した'))
    expect(h.undo()).toEqual({ failed: 'changed' })
    expect(readSlides(a)).toHaveLength(2)
  })
})

// TG-5: HTML のスライドも、同じ操作と取り消しで扱う。
describe('HTML slides in the deck operations', () => {
  const kinds = (doc: Y.Doc) => readAllSlides(doc).map((s) => s.layout)

  test('add (starter), duplicate, move, delete and undo all work; undoing a delete brings back the source, notes and chapter', () => {
    const { doc, ids } = deck(['一', '二'])
    const h = new DeckHistory(doc)
    const r = h.run({ type: 'add', layout: 'html', after: ids[0] })
    const html = 'select' in r ? r.select! : ''
    expect(kinds(doc)).toEqual(['content', 'html', 'content'])
    expect(readSlideHtml(doc, html)).toBe(HTML_SLIDE_STARTER)
    setSlideHtml(doc, html, '<h1>表</h1>')
    setSlotNodes(doc, html, NOTES_SLOT, md('話すこと'))
    setChapter(doc, html, '第一章')
    h.run({ type: 'duplicate', id: html })
    expect(kinds(doc)).toEqual(['content', 'html', 'html', 'content'])
    expect(readSlideHtml(doc, readAllSlides(doc)[2]!.id)).toBe('<h1>表</h1>')
    h.run({ type: 'move', id: html, after: ids[1]! })
    expect(readAllSlides(doc).at(-1)!.id).toBe(html)
    h.run({ type: 'delete', id: html })
    expect(kinds(doc)).toEqual(['content', 'html', 'content'])
    h.undo()
    const back = readAllSlides(doc).at(-1)!
    expect(back.layout).toBe('html')
    expect(back.id).not.toBe(html)
    expect(readSlideHtml(doc, back.id)).toBe('<h1>表</h1>')
    expect(readSlotNodes(doc, back.id, NOTES_SLOT).map(textOf).join('')).toBe('話すこと')
    expect(back.chapter).toBe('第一章')
  })

  test('the layout of an HTML slide is not changed', () => {
    const doc = new Y.Doc()
    const id = addSlide(doc, { layout: 'html', html: '<p>x</p>' })
    expect(applyDeckOp(doc, { type: 'layout', id, layout: 'content' })).toEqual({ failed: 'gone' })
    expect(readAllSlides(doc)[0]!.layout).toBe('html')
  })

  test('undoing an add is skipped when someone else edited the HTML source after it', () => {
    const { a, b } = pair(['一'])
    const h = new DeckHistory(a)
    const r = h.run({ type: 'add', layout: 'html', after: undefined })
    const added = 'select' in r ? r.select! : ''
    setSlideHtml(b, added, '<h1>はるかの表</h1>')
    expect(h.undo()).toEqual({ failed: 'changed' })
    expect(readAllSlides(a)).toHaveLength(2)
  })
})
