// スライドのマップの操作（足す、動かす、型を替える、消す、複製する）と、同時の書き込みの決まり。
import { describe, expect, test } from 'bun:test'
import { countStructs, slowRead } from '@app/ykv'
import * as Y from 'yjs'
import { checkDeck } from '../src/check'
import { parseSlotTabId, slotTabId } from '../src/ids'
import { MAX_SLIDES } from '../src/limits'
import { writeSlotMarkdown } from '../src/markdown'
import {
  addSlide,
  checkSlideEntry,
  clearOrphanSlots,
  createDeck,
  deletedSlideIds,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  moveSlide,
  orphanKeys,
  orphanSlots,
  parseSlideKey,
  readSlides,
  readSlotNodes,
  setLayout,
  setSlotNodes,
  SlidesError,
  slidesKv,
  slideKey,
  slotRoot,
} from '../src/yjs'
import { Net } from './helpers/net'
import { ATTACH, B, bullets, image, item, para, rng, t } from './helpers/nodes'

const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
}
const ids = (doc: Y.Doc) => readSlides(doc).map((s) => s.id)

describe('操作', () => {
  test('作る・足す・動かす: 並びは順の印で決まり、番号は1から', () => {
    const doc = new Y.Doc()
    const [a, b, c] = createDeck(doc, [
      { layout: 'title', slots: { title: [para(t('表紙'))] } },
      { layout: 'content' },
      { layout: 'section' },
    ])
    expect(ids(doc)).toEqual([a!, b!, c!])
    expect(readSlides(doc).map((s) => s.number)).toEqual([1, 2, 3])
    const d = addSlide(doc, { layout: 'content' }, { after: a! })
    expect(ids(doc)).toEqual([a!, d, b!, c!])
    const e = addSlide(doc, { layout: 'content' }, { after: null })
    expect(ids(doc)[0]).toBe(e)
    moveSlide(doc, e, c!)
    expect(ids(doc)).toEqual([a!, d, b!, c!, e])
    moveSlide(doc, c!, null)
    expect(ids(doc)).toEqual([c!, a!, d, b!, e])
    expect(() => moveSlide(doc, a!, a!)).toThrow(SlidesError)
    expect(() => moveSlide(doc, a!, 'lNOPE000000')).toThrow(/no slide/)
  })

  test('欄の中身は文書のタブ（根の断片 body:<スライドの ID>-<欄>）', () => {
    const doc = new Y.Doc()
    const id = addSlide(doc, {
      layout: 'content',
      slots: { title: [para(t('題'))], body: [bullets(item(para(t('a'))))] },
    })
    expect(doc.share.has(`body:${id}-title`)).toBe(true)
    expect(slotTabId(id, 'body')).toBe(`${id}-body`)
    expect(parseSlotTabId(`${id}-body`)).toEqual({ slideId: id, slot: 'body' })
    expect(parseSlotTabId(`${id}-notes`)).toEqual({ slideId: id, slot: 'notes' })
    expect(parseSlotTabId(`${id}-speaker`)).toBeNull()
    expect(parseSlotTabId('t1234567')).toBeNull()
    expect(writeSlotMarkdown(readSlotNodes(doc, id, 'body'))).toBe('- a')
    expect(filledSlots(doc, id)).toEqual(['title', 'body'])
  })

  test('型を替えても欄の中身は消えない（隠れるだけ。戻すと出る）。two_column の左は body', () => {
    const doc = new Y.Doc()
    const id = addSlide(doc, {
      layout: 'image_left',
      slots: { title: [para(t('題'))], image: [image(ATTACH, '図')], body: [para(t('本文'))] },
    })
    setLayout(doc, id, 'two_column')
    expect(readSlides(doc)[0]!.layout).toBe('two_column')
    expect(readSlotNodes(doc, id, 'image').length).toBe(1)
    expect(writeSlotMarkdown(readSlotNodes(doc, id, 'body'))).toBe('本文')
    setLayout(doc, id, 'image_left')
    expect(readSlotNodes(doc, id, 'image')[0]!.attrs?.attachment).toBe(ATTACH)
    expect(() => setLayout(doc, id, 'freeform' as never)).toThrow(/unknown layout/)
  })

  test('消す: 消した印を書き、順の印と型を消し、欄のタブを空にする（根は残る）', () => {
    const doc = new Y.Doc()
    const [a, b] = createDeck(doc, [
      { layout: 'content', slots: { title: [para(t('残す'))] } },
      { layout: 'content', slots: { title: [para(t('消す'))], body: [para(t('本文'))] } },
    ])
    deleteSlide(doc, b!)
    expect(ids(doc)).toEqual([a!])
    expect(deletedSlideIds(doc)).toEqual([b!])
    expect(slidesKv(doc).has(slideKey(b!, 'o'))).toBe(false)
    expect(slidesKv(doc).has(slideKey(b!, 'l'))).toBe(false)
    expect(slidesKv(doc).get(slideKey(b!, 'x'))).toBe(true)
    expect(doc.share.has(`body:${b}-body`)).toBe(true)
    expect(slotRoot(doc, b!, 'body').length).toBe(0)
    expect(() => deleteSlide(doc, b!)).toThrow(/no slide/)
    expect(checkDeck(doc)).toEqual([])
  })

  test('複製: すぐ後ろに置き、欄の中身（隠れた欄も）を、新しいブロックの ID で写す', () => {
    const doc = new Y.Doc()
    const a = addSlide(doc, {
      layout: 'image_right',
      slots: { title: [para(t('題'))], body: [bullets(item(para(t('一', B)), bullets(item(para(t('二'))))))] },
    })
    setSlotNodes(doc, a, 'image', [image(ATTACH)])
    setLayout(doc, a, 'content') // image は隠れる
    const z = addSlide(doc, { layout: 'section' })
    const c = duplicateSlide(doc, a)
    expect(ids(doc)).toEqual([a, c, z])
    expect(readSlides(doc)[1]!.layout).toBe('content')
    for (const slot of ['title', 'body', 'image'] as const) {
      expect(writeSlotMarkdown(readSlotNodes(doc, c, slot))).toBe(writeSlotMarkdown(readSlotNodes(doc, a, slot)))
    }
    expect(checkDeck(doc)).toEqual([])
    const bid = (n: { attrs?: Record<string, unknown> }) => n.attrs?.id
    expect(bid(readSlotNodes(doc, c, 'body')[0]!)).not.toBe(bid(readSlotNodes(doc, a, 'body')[0]!))
  })

  test(`上限: 生きたスライドは ${MAX_SLIDES} 枚まで（消すとまた足せる）`, () => {
    const doc = new Y.Doc()
    const all = createDeck(
      doc,
      Array.from({ length: MAX_SLIDES }, () => ({ layout: 'section' as const })),
    )
    expect(() => addSlide(doc, { layout: 'content' })).toThrow(/at most 200/)
    expect(() =>
      createDeck(
        new Y.Doc(),
        Array.from({ length: MAX_SLIDES + 1 }, () => ({ layout: 'title' as const })),
      ),
    ).toThrow(SlidesError)
    deleteSlide(doc, all[0]!)
    addSlide(doc, { layout: 'content' })
    expect(readSlides(doc).length).toBe(MAX_SLIDES)
  })

  test('項目の決まり（部屋の検査が項目ごとに使う）: キーの形と、キーごとの値の形', () => {
    expect(parseSlideKey('lAbcdefghij:o')).toEqual({ slideId: 'lAbcdefghij', field: 'o' })
    expect(parseSlideKey('lAbcdefghij:z')).toBeNull()
    expect(parseSlideKey('sAbcdefghij:o')).toBeNull()
    expect(checkSlideEntry('lAbcdefghij:o', 'a0')).toBeNull()
    expect(checkSlideEntry('lAbcdefghij:o', 'a0 ')).toBe('bad order key')
    expect(checkSlideEntry('lAbcdefghij:o', 'x'.repeat(65))).toBe('bad order key')
    expect(checkSlideEntry('lAbcdefghij:l', { layout: 'content' })).toBeNull()
    expect(checkSlideEntry('lAbcdefghij:l', { layout: 'content', extra: 1 })).toBe('bad layout')
    expect(checkSlideEntry('lAbcdefghij:l', { layout: 'html' })).toBe('bad layout')
    expect(checkSlideEntry('lAbcdefghij:x', true)).toBeNull()
    expect(checkSlideEntry('lAbcdefghij:x', false)).toBe('deleted mark must be true')
    expect(checkSlideEntry('../etc:o', 'a0')).toBe('bad slide key')
  })
})

describe('同時の書き込み（2人）', () => {
  test('同じスライドを、ある人が動かし、別の人が型を替える: どちらも残る（キーを分けたため）', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const [x, y, z] = createDeck(a, [{ layout: 'content' }, { layout: 'content' }, { layout: 'content' }])
    sync(a, b)
    moveSlide(a, x!, z!)
    setLayout(b, x!, 'two_column')
    sync(a, b)
    for (const d of [a, b]) {
      expect(ids(d)).toEqual([y!, z!, x!])
      expect(readSlides(d)[2]!.layout).toBe('two_column')
    }
  })

  test('消すのと動かす・型を替える・欄を直すのが同時: 消すほうが残る。動かした人の印は、部屋が掃除する残りになる', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const [x, y] = createDeck(a, [{ layout: 'content', slots: { body: [para(t('元'))] } }, { layout: 'content' }])
    sync(a, b)
    deleteSlide(a, x!)
    moveSlide(b, x!, y!)
    setLayout(b, x!, 'section')
    slotRoot(b, x!, 'body').insert(0, [new Y.XmlElement('paragraph')])
    sync(a, b)
    for (const d of [a, b]) {
      expect(ids(d)).toEqual([y!])
      expect(orphanKeys(d).sort()).toEqual([slideKey(x!, 'l'), slideKey(x!, 'o')])
    }
    // 同時に打っていた人の文は、消したスライドの欄に残る（見えない）。5.2 のとおり、戻らない。
    expect(readSlides(b).some((s) => s.id === x)).toBe(false)
  })

  test('消すのと同時に欄の根へ足した段落は残る。orphanSlots に出て、部屋が clearOrphanSlots で空にすると全員から消える（レビュー 1往復め）', () => {
    const net = new Net(2)
    const a = net.peers[0]!.doc
    const b = net.peers[1]!.doc
    const [x] = createDeck(a, [{ layout: 'content', slots: { body: [para(t('元の本文'))] } }])
    net.flush()
    // b が Enter で段落を足す（根の終わりに新しい段落）。同時に a が消す。
    const p = new Y.XmlElement('paragraph')
    p.insert(0, [new Y.XmlText('b が足した段落（秘密のメモ）')])
    slotRoot(b, x!, 'body').push([p])
    deleteSlide(a, x!)
    net.flush()
    for (const d of [a, b]) {
      expect(readSlides(d)).toEqual([])
      expect(orphanKeys(d)).toEqual([])
      expect(readSlotNodes(d, x!, 'body').length).toBe(1)
      expect(orphanSlots(d)).toEqual([{ slideId: x!, slot: 'body' }])
    }
    // 部屋（ここでは a）が空にする。届けると、b の写しからも消える。
    expect(clearOrphanSlots(a, 'room')).toBe(1)
    net.flush()
    for (const d of [a, b]) {
      expect(readSlotNodes(d, x!, 'body')).toEqual([])
      expect(orphanSlots(d)).toEqual([])
      expect(JSON.stringify(Y.encodeStateAsUpdate(d)).length).toBeGreaterThan(0)
    }
    expect(clearOrphanSlots(a)).toBe(0)
  })

  test('2人が同時に同じ欄を作る型の変更をしても、欄のタブは1つ（ID が決まっているため、片方の文が宙に浮かない）', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const [x] = createDeck(a, [{ layout: 'content' }])
    sync(a, b)
    setLayout(a, x!, 'two_column')
    setLayout(b, x!, 'two_column')
    // 型を替えたそれぞれの画面で、右の欄に打つ
    slotRoot(a, x!, 'body2').insert(0, [new Y.XmlElement('paragraph')])
    slotRoot(b, x!, 'body2').insert(0, [new Y.XmlElement('paragraph')])
    sync(a, b)
    expect(slotRoot(a, x!, 'body2').length).toBe(2)
    expect(slotRoot(b, x!, 'body2').length).toBe(2)
  })

  test('2人が同時に同じスライドを動かす: 1枚のまま（重なりは並びで後ろが勝ち、全員同じ）', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const [x, y, z] = createDeck(a, [{ layout: 'content' }, { layout: 'content' }, { layout: 'content' }])
    sync(a, b)
    moveSlide(a, x!, y!)
    moveSlide(b, x!, z!)
    sync(a, b)
    expect(ids(a)).toEqual(ids(b))
    expect(ids(a).filter((i) => i === x).length).toBe(1)
    expect(ids(a).length).toBe(3)
    expect(slidesKv(a).get(slideKey(x!, 'o'))).toBe(slowRead<string>(a.getArray('slides')).get(slideKey(x!, 'o')))
  })

  test('2人が同じ所へ同時に足す: 印が重ならない（乱数の尾）。その間にまた足せる', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const [x, y] = createDeck(a, [{ layout: 'content' }, { layout: 'content' }])
    sync(a, b)
    const p = addSlide(a, { layout: 'section' }, { after: x!, random: rng(1) })
    const q = addSlide(b, { layout: 'section' }, { after: x!, random: rng(2) })
    sync(a, b)
    const list = readSlides(a)
    expect(
      list
        .map((s) => s.id)
        .slice(1, 3)
        .sort(),
    ).toEqual([p, q].sort())
    expect(new Set(list.map((s) => s.order)).size).toBe(4)
    const r = addSlide(a, { layout: 'content' }, { after: list[1]!.id })
    expect(ids(a)).toEqual([x!, list[1]!.id, r, list[2]!.id, y!])
  })
})

describe('構造の数（持ち方の選び。報告の3章）', () => {
  test('1人が20枚を1万回並べ替えても、構造の数は増え続けない（マップの形は約1万）', () => {
    const doc = new Y.Doc()
    const list = createDeck(
      doc,
      Array.from({ length: 20 }, () => ({ layout: 'content' as const })),
    )
    const base = countStructs(doc)
    const r = rng(5)
    for (let i = 0; i < 10_000; i++) {
      const s = list[Math.floor(r() * 20)]!
      const others = list.filter((o) => o !== s)
      moveSlide(doc, s, r() < 0.1 ? null : others[Math.floor(r() * others.length)]!, { random: r })
    }
    expect(countStructs(doc) - base).toBeLessThan(200)
    expect(readSlides(doc).length).toBe(20)
  })

  test('1人が型を1万回替えても、構造の数は増え続けない', () => {
    const doc = new Y.Doc()
    const list = createDeck(
      doc,
      Array.from({ length: 20 }, () => ({ layout: 'content' as const })),
    )
    const base = countStructs(doc)
    const r = rng(9)
    const layouts = ['title', 'section', 'content', 'two_column', 'image_left', 'image_right'] as const
    for (let i = 0; i < 10_000; i++) setLayout(doc, list[Math.floor(r() * 20)]!, layouts[Math.floor(r() * 6)]!)
    expect(countStructs(doc) - base).toBeLessThan(200)
  })
})
