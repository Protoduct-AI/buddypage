// 型の表、欄の決まり（節1つずつの口と、中身まるごとの口が食い違わないこと）、デッキの検査、順の印。
import { describe, expect, test } from 'bun:test'
import { allowedChildren, type DocNode, MARK_TYPES, NODE_TYPES } from '@app/editor'
import * as Y from 'yjs'
import { checkDeck } from '../src/check'
import { LAYOUT_NAMES, LAYOUTS, SLOT_KIND, SLOT_KINDS, SLOT_NAMES, slotsOf } from '../src/layouts'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '../src/limits'
import { compareOrder, isOrderKey, keyBetween, keysBetween } from '../src/order'
import { checkSlotNodes, slotAllowsChild, slotAllowsMark, slotMarkTypes, slotNodeTypes } from '../src/slot'
import { addSlide, createDeck, setSlotNodes, slidesKv, slotRoot } from '../src/yjs'
import { ATTACH, B, bullets, image, item, para, randomSlot, rng, t } from './helpers/nodes'

describe('型の表', () => {
  test('型は6つ。欄は 1280×720 の中にあり、重ならない。文字の段は大きい順', () => {
    expect([...LAYOUT_NAMES]).toEqual(['title', 'section', 'content', 'two_column', 'image_left', 'image_right'])
    for (const name of LAYOUT_NAMES) {
      const slots = LAYOUTS[name].slots
      for (const s of slots) {
        const b = s.box
        expect([name, s.slot, b.x >= 0 && b.y >= 0 && b.x + b.w <= SLIDE_WIDTH && b.y + b.h <= SLIDE_HEIGHT]).toEqual([
          name,
          s.slot,
          true,
        ])
        if (SLOT_KIND[s.slot] !== 'image') {
          expect(s.fontSizes.length).toBeGreaterThan(1)
          expect([...s.fontSizes].sort((a, b) => b - a)).toEqual([...s.fontSizes])
        }
      }
      for (let i = 0; i < slots.length; i++)
        for (let j = i + 1; j < slots.length; j++) {
          const a = slots[i]!.box
          const c = slots[j]!.box
          const overlap = a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h
          expect([name, slots[i]!.slot, slots[j]!.slot, overlap]).toEqual([name, slots[i]!.slot, slots[j]!.slot, false])
        }
      // 同じ欄を2回使わない
      expect(new Set(slotsOf(name)).size).toBe(slots.length)
    }
    expect(slotsOf('two_column')).toEqual(['title', 'body', 'body2'])
    expect(slotsOf('image_left')).toEqual(['title', 'image', 'body'])
    expect(slotsOf('image_right')).toEqual(['title', 'body', 'image'])
  })
})

describe('欄の決まり', () => {
  test('欄の部品は、文書の決まりの部分集合（文書で置けないものを欄で許さない）', () => {
    for (const kind of SLOT_KINDS) {
      for (const n of slotNodeTypes(kind)) expect((NODE_TYPES as readonly string[]).includes(n)).toBe(true)
      for (const m of slotMarkTypes(kind)) expect((MARK_TYPES as readonly string[]).includes(m)).toBe(true)
      // どの親・子の組でも、欄が許すなら文書も許す
      const parents = [null, ...NODE_TYPES.filter((x) => x !== 'doc' && x !== 'text')]
      for (const parent of parents)
        for (const child of NODE_TYPES) {
          if (slotAllowsChild(kind, parent ? [parent] : [], child))
            expect([kind, parent, child, allowedChildren(parent)?.has(child)]).toEqual([kind, parent, child, true])
        }
    }
  })

  test('節1つずつの口: 種類ごとの許すもの・断るもの', () => {
    expect(slotAllowsChild('line', [], 'paragraph')).toBe(true)
    expect(slotAllowsChild('line', ['paragraph'], 'text')).toBe(true)
    expect(slotAllowsChild('line', ['paragraph'], 'hardBreak')).toBe(false)
    expect(slotAllowsChild('line', [], 'heading')).toBe(false)
    expect(slotAllowsChild('text', [], 'bulletList')).toBe(true)
    expect(slotAllowsChild('text', ['bulletList', 'listItem'], 'orderedList')).toBe(true)
    expect(slotAllowsChild('text', ['bulletList', 'listItem', 'orderedList', 'listItem'], 'bulletList')).toBe(false)
    expect(slotAllowsChild('text', ['bulletList', 'listItem', 'orderedList', 'listItem'], 'paragraph')).toBe(true)
    expect(slotAllowsChild('text', [], 'table')).toBe(false)
    expect(slotAllowsChild('text', [], 'image')).toBe(false)
    expect(slotAllowsChild('image', [], 'image')).toBe(true)
    expect(slotAllowsChild('image', [], 'paragraph')).toBe(false)
    expect(slotAllowsMark('text', 'bold')).toBe(true)
    expect(slotAllowsMark('text', 'bold--a1b2')).toBe(true) // y-tiptap の2つめの書式の名前
    expect(slotAllowsMark('text', 'strike')).toBe(false)
    expect(slotAllowsMark('line', 'bold')).toBe(false)
    expect(slotAllowsMark('image', 'link')).toBe(false)
  })

  test('でたらめな欄の中身: 中身まるごとの検査を通るものは、節1つずつの口でも全部通る（部屋と道具で食い違わない）', () => {
    const r = rng(3)
    for (let i = 0; i < 1500; i++) {
      const kind = SLOT_KINDS[i % 3]!
      const nodes = randomSlot(r, kind)
      expect([i, checkSlotNodes(kind, nodes)]).toEqual([i, []])
      const walk = (n: DocNode, anc: string[]) => {
        expect([i, anc, n.type, slotAllowsChild(kind, anc, n.type)]).toEqual([i, anc, n.type, true])
        for (const m of n.marks ?? []) expect(slotAllowsMark(kind, m.type)).toBe(true)
        for (const c of n.content ?? []) walk(c, [...anc, n.type])
      }
      for (const n of nodes) walk(n, [])
    }
  })

  test('欄の中身の検査: 文書の決まり（危ない URL、知らない属性）が先、その上に欄の狭め', () => {
    expect(checkSlotNodes('text', [para(t('a', { type: 'link', attrs: { href: 'javascript:x' } }))])[0]!.reason).toBe(
      'unsafe_url',
    )
    expect(checkSlotNodes('text', [{ type: 'paragraph', attrs: { onclick: 'x' } }])[0]!.reason).toBe('bad_attribute')
    // TE-1（S8）: 文書に足した部品と属性は、欄には入らない。
    const pic = { type: 'image', attrs: { attachment: 'a'.repeat(32), alt: null } }
    expect(checkSlotNodes('image', [pic])).toEqual([])
    expect(checkSlotNodes('image', [{ ...pic, attrs: { ...pic.attrs, caption: '説明' } }])[0]!.reason).toBe(
      'not_allowed',
    )
    expect(
      checkSlotNodes('text', [{ type: 'callout', attrs: { kind: 'note' }, content: [para(t('x'))] }])[0]!.reason,
    ).toBe('not_allowed')
    expect(checkSlotNodes('image', [{ type: 'gallery', attrs: { columns: null }, content: [pic] }])[0]!.reason).toBe(
      'not_allowed',
    )
    expect(checkSlotNodes('text', [{ type: 'script' }])[0]!.reason).toBe('schema')
    expect(checkSlotNodes('line', [para(t('a\nb'))])[0]!.detail).toMatch(/one line/)
    expect(checkSlotNodes('text', [para(t('a\nb'))])[0]!.detail).toMatch(/line break/)
    expect(checkSlotNodes('image', [image(ATTACH), image(ATTACH)]).map((p) => p.reason)).toEqual(['too_many'])
    expect(checkSlotNodes('image', [])).toEqual([])
    expect(checkSlotNodes('text', 'x' as never)[0]!.reason).toBe('schema')
  })
})

describe('デッキの検査', () => {
  test('正しいデッキは問題なし', () => {
    const doc = new Y.Doc()
    createDeck(doc, [
      { layout: 'title', slots: { title: [para(t('題'))], subtitle: [para(t('副題'))] } },
      { layout: 'content', slots: { body: [bullets(item(para(t('a', B))))] } },
      { layout: 'image_left', slots: { image: [image(ATTACH, '図')] } },
    ])
    expect(checkDeck(doc)).toEqual([])
  })

  test('壊れた項目、欄の決まりに合わない中身、デッキにない欄のタブ、ID の重なりを見つける', () => {
    const doc = new Y.Doc()
    const a = addSlide(doc, { layout: 'content', slots: { body: [para(t('x'))] } })
    const b = addSlide(doc, { layout: 'content', slots: { body: [para(t('y'))] } })
    slidesKv(doc).set('lAbcdefghij:l', { layout: 'html' })
    doc.getArray('slides').push(['not an entry'])
    // 欄の決まりの外（見出し）を、部屋を通さずに入れた
    setSlotNodes(doc, a, 'title', [{ type: 'heading', attrs: { level: 1 }, content: [t('見出し')] }])
    // デッキにないスライドの欄のタブ
    slotRoot(doc, 'lZZZZZZZZZZ', 'body').insert(0, [new Y.XmlElement('paragraph')])
    // 文書のタブの形の根（スライドの欄ではない）
    doc.getXmlFragment('body:t1234567').insert(0, [new Y.XmlElement('paragraph')])
    // 2枚の欄で同じブロックの ID
    const id = (slotRoot(doc, a, 'body').get(0) as Y.XmlElement).getAttribute('id')!
    ;(slotRoot(doc, b, 'body').get(0) as Y.XmlElement).setAttribute('id', id)
    const reasons = checkDeck(doc).map((p) => p.reason)
    expect(reasons.filter((r) => r === 'bad_entry').length).toBe(2)
    expect(reasons).toContain('slot')
    expect(reasons.filter((r) => r === 'unknown_tab').length).toBe(2)
    expect(reasons).toContain('duplicate_id')
    const slot = checkDeck(doc).find((p) => p.reason === 'slot')!
    expect(slot.slideId).toBe(a)
    expect(slot.slot).toBe('title')
    expect(slot.problems![0]!.detail).toMatch(/heading is not allowed in a line slot/)
  })

  test('届いただけの根（型の決まっていない根）も読める', () => {
    const a = new Y.Doc()
    createDeck(a, [{ layout: 'content', slots: { body: [para(t('x'))] } }])
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(checkDeck(b)).toEqual([])
  })

  test('欄の名前は5つで、種類は型によらない', () => {
    expect([...SLOT_NAMES]).toEqual(['title', 'subtitle', 'body', 'body2', 'image'])
    expect(SLOT_KIND).toEqual({ title: 'line', subtitle: 'line', body: 'text', body2: 'text', image: 'image' })
  })
})

describe('順の印', () => {
  test('間に入れられる。何度も同じ所へ入れても並びが保たれ、形の検査を通る', () => {
    const r = rng(4)
    let lo: string | null = null
    const hi = keyBetween(null, null, r)
    for (let i = 0; i < 200; i++) {
      const k = keyBetween(lo, hi, r)
      expect(isOrderKey(k)).toBe(true)
      if (lo) expect(lo < k).toBe(true)
      expect(k < hi).toBe(true)
      lo = k
    }
    const ks = keysBetween(null, null, 50, r)
    expect([...ks].sort()).toEqual(ks)
    expect(isOrderKey('')).toBe(false)
    expect(isOrderKey('a0-')).toBe(false)
    expect(isOrderKey('a00')).toBe(false) // 0 で終わる小数は fractional-indexing が読まない
    expect(compareOrder('a0', 'lB', 'a0', 'lA')).toBe(1)
  })
})
