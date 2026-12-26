// TQ-10: 発表者ノート・本文の表とグラフ・章（SPEC_parity_v01 5.1）。
import { describe, expect, test } from 'bun:test'
import type { DocNode } from '@app/editor'
import * as Y from 'yjs'
import { checkDeck } from '../src/check'
import { parseSlotTabId, slotTabId } from '../src/ids'
import { NOTES_SLOT, SLOT_NAMES, TAB_KIND, TAB_SLOTS } from '../src/layouts'
import { MAX_CHAPTER_CHARS, MAX_NOTES_CHARS } from '../src/limits'
import { checkSlotNodes, slotAllowsChild, slotAllowsStoredChild, slotShapeOver, tableSize } from '../src/slot'
import {
  addSlide,
  checkSlideEntry,
  createDeck,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  orphanKeys,
  orphanSlots,
  readChapters,
  readSlides,
  readSlotNodes,
  setChapter,
  SlidesError,
  slidesKv,
  slideKey,
} from '../src/yjs'
import { B, bullets, item, L, para, t } from './helpers/nodes'

const cell = (s: string, type = 'tableCell'): DocNode => ({ type, content: [para(t(s))] })
const row = (...cells: DocNode[]): DocNode => ({ type: 'tableRow', content: cells })
const table = (rows: number, cols: number): DocNode => ({
  type: 'table',
  content: Array.from({ length: rows }, (_, r) =>
    row(...Array.from({ length: cols }, (_, c) => cell(`${r}-${c}`, r === 0 ? 'tableHeader' : 'tableCell'))),
  ),
})
const chart = (body = 'x,v\nA,1', language: string | null = 'chart'): DocNode => ({
  type: 'codeBlock',
  attrs: { language },
  content: [{ type: 'text', text: body }],
})

describe('発表者ノート', () => {
  test('ノートは欄と同じ形のタブ（body:<ID>-notes）。型が見せる欄には入らない', () => {
    expect(TAB_SLOTS).toEqual([...SLOT_NAMES, 'notes'])
    expect(TAB_KIND.notes).toBe('notes')
    expect((SLOT_NAMES as readonly string[]).includes('notes')).toBe(false)
    const doc = new Y.Doc()
    const id = addSlide(doc, { layout: 'content', notes: [para(t('ここで間を置く'))] })
    expect(doc.share.has(`body:${id}-notes`)).toBe(true)
    expect(slotTabId(id, NOTES_SLOT)).toBe(`${id}-notes`)
    expect(parseSlotTabId(`${id}-notes`)).toEqual({ slideId: id, slot: 'notes' })
    expect(readSlotNodes(doc, id, 'notes').length).toBe(1)
    expect(filledSlots(doc, id)).toEqual([])
    expect(checkDeck(doc)).toEqual([])
  })

  test('ノートの決まり: 段落・箇条書き（2段）・太字・斜体・リンクだけ。画像・表・グラフ・改行の節・コードは断る', () => {
    expect(checkSlotNodes('notes', [para(t('a', B)), bullets(item(para(t('b', L('https://example.com')))))])).toEqual(
      [],
    )
    expect(slotAllowsStoredChild('notes', [], 'image')).toBe(false)
    expect(slotAllowsStoredChild('notes', [], 'table')).toBe(false)
    expect(slotAllowsStoredChild('notes', [], 'codeBlock')).toBe(false)
    expect(slotAllowsStoredChild('notes', ['paragraph'], 'hardBreak')).toBe(false)
    expect(checkSlotNodes('notes', [chart()]).length).toBeGreaterThan(0)
    expect(checkSlotNodes('notes', [para(t('a\nb'))]).map((p) => p.reason)).toEqual(['not_allowed'])
    expect(checkSlotNodes('notes', [para(t('あ'.repeat(MAX_NOTES_CHARS)))])).toEqual([])
    expect(checkSlotNodes('notes', [para(t('あ'.repeat(MAX_NOTES_CHARS + 1)))]).map((p) => p.reason)).toEqual([
      'too_long',
    ])
  })

  test('消すとノートも空になり、複製するとノートも写る', () => {
    const doc = new Y.Doc()
    const a = addSlide(doc, { layout: 'content', notes: [para(t('n'))] })
    const b = duplicateSlide(doc, a)
    expect(readSlotNodes(doc, b, 'notes').map((n) => n.content?.[0]?.text)).toEqual(['n'])
    // 写したノートのブロックの ID は新しい（デッキ全体で重ならない）。
    expect(checkDeck(doc)).toEqual([])
    deleteSlide(doc, a)
    expect(readSlotNodes(doc, a, 'notes')).toEqual([])
    expect(orphanSlots(doc)).toEqual([])
  })
})

describe('本文の表とグラフ', () => {
  test('本文（text）には表（5列・8行まで）とグラフ（chart のコードの塊を1つ）が入る。題・画像の欄には入らない', () => {
    expect(checkSlotNodes('text', [para(t('要点')), table(8, 5), chart()])).toEqual([])
    expect(slotAllowsStoredChild('line', [], 'table')).toBe(false)
    expect(slotAllowsStoredChild('image', [], 'codeBlock')).toBe(false)
    expect(slotAllowsStoredChild('text', ['bulletList', 'listItem'], 'table')).toBe(false)
    expect(slotAllowsStoredChild('text', ['table', 'tableRow', 'tableCell'], 'bulletList')).toBe(false)
    expect(slotAllowsStoredChild('text', ['table', 'tableRow', 'tableCell'], 'paragraph')).toBe(true)
  })

  test('大きすぎる表・2つめのグラフ・グラフでないコードの塊を断る', () => {
    expect(checkSlotNodes('text', [table(9, 2)]).map((p) => p.detail)).toEqual([
      expect.stringMatching(/at most 8 rows/),
    ])
    expect(checkSlotNodes('text', [table(2, 6)]).map((p) => p.detail)).toEqual([
      expect.stringMatching(/at most 5 columns/),
    ])
    expect(checkSlotNodes('text', [chart(), chart()]).map((p) => p.detail)).toEqual([
      expect.stringMatching(/at most 1 chart/),
    ])
    expect(checkSlotNodes('text', [chart('x', 'js')]).map((p) => p.detail)).toEqual([
      expect.stringMatching(/chart block/),
    ])
    expect(checkSlotNodes('text', [chart('x', null)]).map((p) => p.detail)).toEqual([
      expect.stringMatching(/chart block/),
    ])
    // 横に広げたセルは、広げた数だけの列と数える。
    const wide: DocNode = { type: 'table', content: [row({ ...cell('a'), attrs: { colspan: 6 } })] }
    expect(tableSize(wide)).toEqual({ rows: 1, cols: 6 })
    expect(slotShapeOver('text', [wide, chart(), chart()])).toBe(2)
    // 上の行から下りてくる縦の広がり（rowspan）が占める列も数える（コードレビュー TQ-10 の中）。5 + 5 = 10 列。
    const tall = (n: number) => Array.from({ length: n }, () => ({ ...cell('a'), attrs: { rowspan: 2 } }))
    const plain = (n: number) => Array.from({ length: n }, () => cell('b'))
    const stacked: DocNode = { type: 'table', content: [row(...tall(5)), row(...plain(5))] }
    expect(tableSize(stacked)).toEqual({ rows: 2, cols: 10 })
    expect(checkSlotNodes('text', [stacked]).map((p) => p.detail)).toEqual([expect.stringMatching(/at most 5 columns/)])
    // 収まる形（2行目のセルが広がりの右に並ぶ）は通る。
    const fits: DocNode = { type: 'table', content: [row(...tall(2), ...plain(3)), row(...plain(3))] }
    expect(tableSize(fits)).toEqual({ rows: 2, cols: 5 })
    expect(checkSlotNodes('text', [fits])).toEqual([])
    // 最後の行から下へはみ出す広がりは、行を増やす。大きな広がりでも数えるのは上限まで（重くならない）。
    const deep: DocNode = { type: 'table', content: [row({ ...cell('a'), attrs: { rowspan: 9 } })] }
    expect(tableSize(deep).rows).toBe(9)
    const huge: DocNode = { type: 'table', content: [row({ ...cell('a'), attrs: { rowspan: 100, colspan: 100 } })] }
    expect(tableSize(huge)).toEqual({ rows: 64, cols: 64 })
  })

  test('グラフの文は行で書ける（コードの塊の中だけ、生の改行を通す）', () => {
    expect(checkSlotNodes('text', [chart('type: bar\nmonth,Web\nJan,1')])).toEqual([])
    expect(checkSlotNodes('text', [para(t('a\nb'))]).length).toBe(1)
  })

  test('画面のエディターの狭めは、表とグラフをまだ作らせない（作る画面は TQ-12）。表の中の文字は直せる', () => {
    expect(slotAllowsChild('text', [], 'table')).toBe(false)
    expect(slotAllowsChild('text', [], 'codeBlock')).toBe(false)
    expect(slotAllowsChild('text', ['table', 'tableRow', 'tableCell', 'paragraph'], 'text')).toBe(true)
    expect(slotAllowsChild('text', ['table', 'tableRow', 'tableCell'], 'paragraph')).toBe(true)
    expect(slotAllowsChild('text', [], 'paragraph')).toBe(true)
  })
})

describe('章', () => {
  test('章の印は章の最初のスライドの :s。章は次の印まで。最初の印より前はどの章にも入らない', () => {
    const doc = new Y.Doc()
    const [a, b, c, d] = createDeck(doc, [
      { layout: 'title' },
      { layout: 'section', chapter: '背景' },
      { layout: 'content' },
      { layout: 'section', chapter: '提案' },
    ])
    expect(readSlides(doc).map((s) => s.chapter)).toEqual([undefined, '背景', undefined, '提案'])
    expect(readChapters(doc)).toEqual([
      { title: '背景', first_slide: b!, count: 2 },
      { title: '提案', first_slide: d!, count: 1 },
    ])
    setChapter(doc, a!, '表紙')
    setChapter(doc, b!, null)
    expect(readChapters(doc)).toEqual([
      { title: '表紙', first_slide: a!, count: 3 },
      { title: '提案', first_slide: d!, count: 1 },
    ])
    expect(c).toBeDefined()
    expect(checkDeck(doc)).toEqual([])
  })

  test(`章の名前は 1〜${MAX_CHAPTER_CHARS} 字の1行`, () => {
    const doc = new Y.Doc()
    const a = addSlide(doc, { layout: 'content' })
    setChapter(doc, a, 'あ'.repeat(MAX_CHAPTER_CHARS))
    for (const bad of ['', '  ', 'a\nb', 'あ'.repeat(MAX_CHAPTER_CHARS + 1), 'a\u0000']) {
      expect(() => setChapter(doc, a, bad)).toThrow(SlidesError)
    }
    expect(() => addSlide(doc, { layout: 'content', chapter: '' })).toThrow(/chapter title/)
    expect(checkSlideEntry(slideKey(a, 's'), { title: '章' })).toBeNull()
    expect(checkSlideEntry(slideKey(a, 's'), { title: '' })).not.toBeNull()
    expect(checkSlideEntry(slideKey(a, 's'), { title: '章', x: 1 })).not.toBeNull()
    expect(checkSlideEntry(slideKey(a, 's'), '章')).not.toBeNull()
  })

  test('複製しても章の印は写さない', () => {
    const doc = new Y.Doc()
    const a = addSlide(doc, { layout: 'section', chapter: '背景' })
    const b = duplicateSlide(doc, a)
    expect(readSlides(doc).find((s) => s.id === b)?.chapter).toBeUndefined()
    expect(readChapters(doc)).toEqual([{ title: '背景', first_slide: a, count: 2 }])
  })

  test('印のあるスライドを消すと、同じ取引で印を次のスライドへ移す。次に印があれば捨てる。最後なら捨てる', () => {
    const doc = new Y.Doc()
    const [a, b, c, d] = createDeck(doc, [
      { layout: 'section', chapter: '一' },
      { layout: 'content' },
      { layout: 'section', chapter: '二' },
      { layout: 'content', chapter: '三' },
    ])
    let txns = 0
    doc.on('afterTransaction', () => txns++)
    deleteSlide(doc, a!)
    expect(txns).toBe(1)
    expect(readChapters(doc)).toEqual([
      { title: '一', first_slide: b!, count: 1 },
      { title: '二', first_slide: c!, count: 1 },
      { title: '三', first_slide: d!, count: 1 },
    ])
    deleteSlide(doc, b!)
    expect(readChapters(doc).map((x) => x.title)).toEqual(['二', '三'])
    deleteSlide(doc, d!)
    expect(readChapters(doc).map((x) => x.title)).toEqual(['二'])
    // 消したスライドの :s は残らない。
    for (const id of [a!, b!, d!]) expect(slidesKv(doc).has(slideKey(id, 's'))).toBe(false)
  })

  test('消すのと同時に章を付けた人の :s は、消したスライドの見えない残りになり、部屋が掃除する', () => {
    const one = new Y.Doc()
    const a = addSlide(one, { layout: 'content' })
    const two = new Y.Doc()
    Y.applyUpdate(two, Y.encodeStateAsUpdate(one))
    deleteSlide(one, a)
    setChapter(two, a, '同時')
    Y.applyUpdate(one, Y.encodeStateAsUpdate(two))
    expect(readSlides(one)).toEqual([])
    expect(orphanKeys(one)).toEqual([slideKey(a, 's')])
  })
})
