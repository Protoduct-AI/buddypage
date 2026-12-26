// TL-2: スライドの部屋（検査、断られた接続だけが止まる、上限、消したスライドと隠れた欄への書き込み、片づけ、改訂番号、読む口、
// 欄の中の文書の守り）。SPEC v07 5章 TL-2 の行、5.5 の L1〜L6、3b 章 V6。版・復元・写しの部屋は slides-versions.test.ts。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type DocNode, docModel } from '@app/editor'
import { SLIDES_RULES_TARGET } from '@app/shared'
import {
  addSlide,
  createDeck,
  deleteSlide,
  duplicateSlide,
  moveSlide,
  readChapters,
  readSlides,
  readSlotNodes,
  setChapter,
  setLayout,
  setSlotNodes,
  slideKey,
  slidesKv,
  slotRoot,
  slotRootName,
  type TabSlot,
} from '@app/slides'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { countStructs } from '../room/structs'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb } from '../test/harness'
import { slidesCleanupUpdate } from './cleanup'
import { publicSlides } from '../routes/public'
import { slidesRules } from './rules'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string, opts: { doc?: Y.Doc; rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'slides', ...opts })
  return { ...cast, db, id, harness, connect }
}

const para = (text: string, marks?: DocNode['marks']): DocNode => ({
  type: 'paragraph',
  content: text ? [marks ? { type: 'text', text, marks } : { type: 'text', text }] : [],
})
const bullets = (...items: string[]): DocNode => ({
  type: 'bulletList',
  content: items.map((t) => ({ type: 'listItem', content: [para(t)] })),
})

/** rows 行 × cols 列の表（TQ-10）。 */
const table = (rows: number, cols: number): DocNode => ({
  type: 'table',
  content: Array.from({ length: rows }, (_, r) => ({
    type: 'tableRow',
    content: Array.from({ length: cols }, (_, c) => ({ type: 'tableCell', content: [para(`${r}-${c}`)] })),
  })),
})
/** ```chart の塊（TQ-10）。 */
const chart = (text: string): DocNode => ({
  type: 'codeBlock',
  attrs: { language: 'chart' },
  content: [{ type: 'text', text }],
})

/** 欄の見える文字（段落ごとに改行）。 */
const slotText = (doc: Y.Doc, slideId: string, slot: TabSlot) => {
  const walk = (n: DocNode): string => (typeof n.text === 'string' ? n.text : (n.content ?? []).map(walk).join(''))
  return readSlotNodes(doc, slideId, slot).map(walk).join('\n')
}
const deck = (doc: Y.Doc) => readSlides(doc).map((s) => `${s.id}:${s.layout}`)
const roomDoc = (h: RoomHarness) => h.room.document

async function read(h: RoomHarness, id: string, userId: string) {
  const res = await h.state.event(
    () =>
      h.room.fetch(
        new Request(`http://room${ROOM_PATH.read}`, {
          method: 'GET',
          headers: { [ROOM_HEADER.name]: id, [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: 'slides' },
        }),
      ),
    { reply: true },
  )
  await h.settle()
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** 2人がつながり、1人が3枚のデッキを作った所。 */
async function twoPeople(tuning: Partial<RoomTuning> = {}) {
  const s = await setup(tuning)
  const a = await s.connect(s.owner)
  const b = await s.connect(s.editor)
  const ids = createDeck(a.doc, [
    { layout: 'title', slots: { title: [para('Deck')], subtitle: [para('Sub')] } },
    { layout: 'content', slots: { title: [para('One')], body: [bullets('a', 'b')] } },
    { layout: 'two_column', slots: { title: [para('Two')], body: [para('L')], body2: [para('R')] } },
  ])
  await s.harness.settle()
  return { ...s, a, b, ids }
}

/** その接続が断られた（中身の決まりで）。 */
const refused = (c: FakeClient) => c.rejections().map((r) => r.reason)

describe('writing slides', () => {
  test('an editor makes a deck; the other person sees the same slides; the room keeps them; rules version is the slides one', async () => {
    const { harness, a, b, ids } = await twoPeople()
    expect(a.hello()).toMatchObject({ kind: 'slides', canEdit: true, rulesVersion: SLIDES_RULES_TARGET, rulesOk: true })
    expect(a.rejections()).toEqual([])
    expect(deck(b.doc)).toEqual(deck(a.doc))
    expect(deck(roomDoc(harness))).toEqual([`${ids[0]}:title`, `${ids[1]}:content`, `${ids[2]}:two_column`])
    expect(slotText(roomDoc(harness), ids[2]!, 'body2')).toBe('R')
    // ふつうの編集: 動かす、型を替える、足す、複製、欄に打つ、消す。どれも断られない。
    moveSlide(b.doc, ids[0]!, ids[2]!)
    setLayout(a.doc, ids[1]!, 'image_left')
    const added = addSlide(b.doc, { layout: 'section', slots: { title: [para('Part 2')] } })
    const copy = duplicateSlide(a.doc, ids[2]!)
    slotRoot(b.doc, ids[1]!, 'body').insert(0, [])
    ;(slotRoot(a.doc, ids[2]!, 'body').get(0) as Y.XmlElement).insert(0, [new Y.XmlText('more ')])
    await harness.settle()
    deleteSlide(b.doc, added)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    expect(deck(roomDoc(harness))).toEqual(deck(a.doc))
    expect(deck(roomDoc(harness))).toEqual(deck(b.doc))
    // 同時に、b は ids[0] を ids[2] の後ろへ動かし、a は ids[2] を複製した（すぐ後ろ）。どちらも ids[2] の後ろで、その2つの
    // 間の順は順の印の乱数で決まる（どちらでも、全員で同じ）。
    const order = readSlides(roomDoc(harness)).map((s) => s.id)
    expect(order.slice(0, 2)).toEqual([ids[1], ids[2]])
    expect(order.slice(2).sort()).toEqual([copy, ids[0]!].sort())
  })

  test('an image slot takes one image (a document image node); a body slot takes bold, italic, code, links and line breaks', async () => {
    const { harness, a, ids } = await twoPeople()
    setLayout(a.doc, ids[1]!, 'image_left')
    setSlotNodes(a.doc, ids[1]!, 'image', [{ type: 'image', attrs: { attachment: 'a'.repeat(32), alt: 'chart' } }])
    setSlotNodes(a.doc, ids[1]!, 'body', [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'b', marks: [{ type: 'bold' }] },
          { type: 'text', text: 'i', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'c', marks: [{ type: 'code' }] },
          { type: 'text', text: 'l', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
          { type: 'hardBreak' },
          { type: 'text', text: 'next' },
        ],
      },
      { type: 'orderedList', content: [{ type: 'listItem', content: [para('1'), bullets('1a')] }] },
    ])
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readSlotNodes(roomDoc(harness), ids[1]!, 'image').map((n) => n.type)).toEqual(['image'])
    expect(slotText(roomDoc(harness), ids[1]!, 'body')).toBe('biclnext\n11a')
  })

  test('an image in an image slot cannot carry a caption (TE-1, S8); the caption attribute alone is refused', async () => {
    const { harness, a, ids } = await twoPeople()
    setLayout(a.doc, ids[1]!, 'image_left')
    setSlotNodes(a.doc, ids[1]!, 'image', [{ type: 'image', attrs: { attachment: 'a'.repeat(32), alt: 'chart' } }])
    await harness.settle()
    expect(refused(a)).toEqual([])
    const image = slotRoot(a.doc, ids[1]!, 'image').get(0) as Y.XmlElement
    image.setAttribute('caption', '説明' as never)
    await harness.settle()
    expect(refused(a)).toEqual(['content'])
    expect(readSlotNodes(roomDoc(harness), ids[1]!, 'image')[0]?.attrs?.caption ?? null).toBeNull()
  })

  test('viewers cannot write; a screen on another rules version cannot either', async () => {
    const { harness, viewer, owner, connect } = await setup()
    const v = await connect(viewer)
    // 前の版の画面は、門（TG-1。room-slides-gate.test.ts）で、中身を受けずに閉じる。後の版の画面（デプロイの間）は
    // 読むだけでつながり、書き込みは rules-mismatch で断る。
    const old = await connect(owner, { rules: SLIDES_RULES_TARGET - 1 })
    const ahead = await connect(owner, { rules: SLIDES_RULES_TARGET + 1 })
    expect(v.hello()).toMatchObject({ canEdit: false })
    expect(old.hello()).toMatchObject({ canEdit: false, rulesOk: false })
    expect(old.closeCode).not.toBeNull()
    expect(ahead.hello()).toMatchObject({ canEdit: false, rulesOk: false })
    createDeck(v.doc, [{ layout: 'content' }])
    createDeck(old.doc, [{ layout: 'content' }])
    createDeck(ahead.doc, [{ layout: 'content' }])
    await harness.settle()
    expect(refused(v)).toEqual(['read-only'])
    expect(refused(ahead)).toEqual(['rules-mismatch'])
    expect(readSlides(roomDoc(harness))).toEqual([])
  })
})

describe('updates outside the slide rules are refused; only that connection stops (the same way as documents)', () => {
  const cases: [string, (c: FakeClient, ids: string[]) => void, string][] = [
    [
      'an unknown layout',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 'l'), { layout: 'free' }),
      'slides.bad-value',
    ],
    [
      'a layout record with another field',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 'l'), { layout: 'title', x: 1 }),
      'slides.bad-value',
    ],
    [
      'a deleted mark that is not true',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 'x'), false),
      'slides.bad-value',
    ],
    [
      'an order key that is too long',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 'o'), 'a'.repeat(65)),
      'slides.bad-value',
    ],
    ['a key that is not a slide key', (c) => slidesKv(c.doc).set('l123', { layout: 'title' }), 'slides.bad-key'],
    [
      'an item that is not a { key, val } entry',
      (c) => c.doc.getArray('slides').push([{ key: 'x', val: 1, more: 2 }]),
      'slides.bad-entry',
    ],
    ['a nested map in the slide map', (c) => c.doc.getArray('slides').push([new Y.Map()]), 'slides.content-type'],
    [
      'a heading in a body slot (documents allow it, slides do not)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'H' }] },
        ]),
      'slides.slot-part',
    ],
    [
      'a table in a title slot (TQ-10: tables are for body slots only)',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'title'), 1, [table(1, 1)]),
      'slides.slot-part',
    ],
    [
      'a table with 9 rows in a body slot (TQ-10: 8 rows at most)',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [table(9, 2)]),
      'slides.slot-shape',
    ],
    [
      'a table with 6 columns in a body slot (TQ-10: 5 columns at most)',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [table(2, 6)]),
      'slides.slot-shape',
    ],
    [
      'a second chart in the same body slot (TQ-10: one chart per slot)',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [chart('a,1'), chart('b,2')]),
      'slides.slot-shape',
    ],
    [
      'a code block with another language (TQ-10: only ```chart)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'x' }] },
        ]),
      'slides.slot-attr',
    ],
    [
      'a code block with no language (TQ-10: only ```chart)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'x' }] },
        ]),
      'slides.slot-shape',
    ],
    [
      'an image in the notes (TQ-10: notes are text only)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'notes'), 0, [
          { type: 'image', attrs: { attachment: 'a'.repeat(32) } },
        ]),
      'slides.slot-part',
    ],
    [
      'a table in the notes',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'notes'), 0, [table(1, 1)]),
      'slides.slot-part',
    ],
    [
      'a line break in the notes',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'notes'), 0, [
          { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }] },
        ]),
      'slides.slot-part',
    ],
    [
      'a chapter title that is blank',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 's'), { title: '  ' }),
      'slides.bad-value',
    ],
    [
      'a chapter record with another field',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 's'), { title: 'Part', x: 1 }),
      'slides.bad-value',
    ],
    [
      'a chapter title over 80 characters',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 's'), { title: 'a'.repeat(81) }),
      'slides.bad-value',
    ],
    [
      'a chapter for a slide that is not in the map',
      (c) => slidesKv(c.doc).set(slideKey('lAAAAAAAAAA', 's'), { title: 'Part' }),
      'slides.orphan-chapter',
    ],
    [
      'a list nested three levels',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [
                  para('1'),
                  { type: 'bulletList', content: [{ type: 'listItem', content: [para('2'), bullets('3')] }] },
                ],
              },
            ],
          },
        ]),
      'slides.slot-part',
    ],
    [
      'a list in a title slot',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'title'), 1, [bullets('x')]),
      'slides.slot-part',
    ],
    [
      'a callout in a body slot (TE-1: documents allow it, slides do not)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          { type: 'callout', attrs: { kind: 'note' }, content: [para('x')] },
        ]),
      'slides.slot-part',
    ],
    [
      'a gallery in a body slot (TE-1)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          {
            type: 'gallery',
            attrs: { columns: null },
            content: [{ type: 'image', attrs: { attachment: 'a'.repeat(32) } }],
          },
        ]),
      'slides.slot-part',
    ],
    [
      'bold in a title slot',
      (c, ids) =>
        ((slotRoot(c.doc, ids[1]!, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'B', { bold: {} }),
      'slides.slot-mark',
    ],
    [
      'strikethrough in a body slot',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [para('s', [{ type: 'strike' }])]),
      'slides.slot-mark',
    ],
    [
      'a raw newline in slot text',
      (c, ids) => ((slotRoot(c.doc, ids[1]!, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'a\nb'),
      'slides.slot-newline',
    ],
    [
      'text in an image slot',
      (c, ids) => setSlotNodes(c.doc, ids[1]!, 'image', [para('not an image')]),
      'slides.slot-part',
    ],
    [
      'an unsafe link in a body slot (the document rule)',
      (c, ids) =>
        docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [
          para('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
        ]),
      'doc.unsafe-url',
    ],
    [
      'a slot of a slide that is not in the map',
      (c) => c.doc.getXmlFragment('body:lAAAAAAAAAA-body').insert(0, [new Y.XmlElement('paragraph')]),
      'slides.unknown-tab',
    ],
    [
      'a slot with an unknown slot name',
      (c, ids) => c.doc.getXmlFragment(`body:${ids[1]}-speaker`).insert(0, [new Y.XmlElement('paragraph')]),
      'doc.unknown-tab',
    ],
    [
      'a document tab',
      (c) => c.doc.getXmlFragment('body:main').insert(0, [new Y.XmlElement('paragraph')]),
      'doc.unknown-tab',
    ],
    ['the document tab list', (c) => c.doc.getArray('tabs').push([new Y.Map()]), 'doc.tabs-room-only'],
    ['the stage 1 text field', (c) => c.doc.getText('body').insert(0, 'x'), 'doc.legacy-root'],
    ['another root', (c) => c.doc.getMap('cells').set('A1', 1), 'doc.unknown-root'],
  ]
  for (const [label, write, rule] of cases) {
    test(label, async () => {
      const { harness, a, b, ids } = await twoPeople()
      const before = Y.encodeStateVector(roomDoc(harness))
      write(a, ids)
      await harness.settle()
      expect(a.rejections()).toEqual([{ type: 'write-rejected', reason: 'content', detail: rule }])
      // 部屋は何も当てていない。
      expect(Y.encodeStateVector(roomDoc(harness))).toEqual(before)
      // ほかの人は、そのまま続けられる。
      moveSlide(b.doc, ids[0]!, ids[2]!)
      await harness.settle()
      expect(refused(b)).toEqual([])
      expect(readSlides(roomDoc(harness)).map((s) => s.id)).toEqual([ids[1], ids[2], ids[0]])
    })
  }

  test('one update that writes the same key twice is refused (a correct screen writes it once)', async () => {
    const { harness, a, ids } = await twoPeople()
    a.doc.getArray('slides').push([
      { key: slideKey(ids[1]!, 'o'), val: 'Zz' },
      { key: slideKey(ids[1]!, 'o'), val: 'Zy' },
    ])
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: 'slides.duplicate-key' })
  })

  test('a person may not remove the deleted mark, or remove a slide key without deleting the slide', async () => {
    for (const [write, rule] of [
      [
        (c: FakeClient, ids: string[]) => slidesKv(c.doc).deleteMany([slideKey(ids[1]!, 'x')]),
        'slides.deleted-mark-removed',
      ],
      [(c: FakeClient, ids: string[]) => slidesKv(c.doc).deleteMany([slideKey(ids[0]!, 'o')]), 'slides.key-removed'],
      [(c: FakeClient, ids: string[]) => slidesKv(c.doc).deleteMany([slideKey(ids[0]!, 'l')]), 'slides.key-removed'],
    ] as const) {
      const { harness, a, b, ids } = await twoPeople()
      deleteSlide(b.doc, ids[1]!)
      await harness.settle()
      write(a, ids)
      await harness.settle()
      expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: rule })
      expect(slidesKv(roomDoc(harness)).get(slideKey(ids[1]!, 'x'))).toBe(true)
      expect(readSlides(roomDoc(harness)).map((s) => s.id)).toEqual([ids[0], ids[2]])
    }
  })
})

describe('limits are applied by the room, in order (L6)', () => {
  test('slides: adding over the limit is refused; two people adding the last slide at the same time: the room takes one', async () => {
    const { harness, a, b } = await twoPeople({ maxSlides: 4 })
    addSlide(a.doc, { layout: 'content' })
    addSlide(b.doc, { layout: 'content' })
    await harness.settle()
    expect(readSlides(roomDoc(harness)).length).toBe(4)
    expect([refused(a), refused(b)].flat()).toEqual(['content'])
    const loser = refused(a).length ? a : b
    expect(loser.rejections()[0]).toMatchObject({ detail: 'slides.too-many-slides' })
    // 動かす・型を替える・消すは、上限ちょうどでも通る。
    const winner = loser === a ? b : a
    const [first, second] = readSlides(winner.doc)
    moveSlide(winner.doc, first!.id, second!.id)
    setLayout(winner.doc, first!.id, 'section')
    deleteSlide(winner.doc, second!.id)
    await harness.settle()
    expect(refused(winner)).toEqual([])
    expect(readSlides(roomDoc(harness)).length).toBe(3)
  })

  test('a deck made over the limit in one update is refused', async () => {
    const { harness, owner, connect } = await setup({ maxSlides: 3 })
    const a = await connect(owner)
    createDeck(a.doc, [{ layout: 'content' }, { layout: 'content' }, { layout: 'content' }, { layout: 'content' }])
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ detail: 'slides.too-many-slides' })
    expect(readSlides(roomDoc(harness))).toEqual([])
  })

  test('slot characters: typing past the limit is refused, also in a hidden slot; deleting from a full slot is fine', async () => {
    const { harness, a, b, ids } = await twoPeople({ maxSlotChars: 10 })
    const title = (c: FakeClient, id: string) =>
      (slotRoot(c.doc, id, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText
    title(a, ids[1]!).insert(3, '1234567') // 'One' + 7 = 10
    await harness.settle()
    expect(refused(a)).toEqual([])
    title(b, ids[1]!).delete(0, 1)
    await harness.settle()
    expect(refused(b)).toEqual([])
    title(a, ids[1]!).insert(0, 'xy') // 11
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ detail: 'slides.slot-too-long' })
    // 隠れた欄（content の型が見せない body2）にも掛かる。
    const c = await (async () => {
      const s = harness
      return s.connect(b.userId, { kind: 'slides' })
    })()
    setSlotNodes(c.doc, ids[1]!, 'body2', [para('12345678901')])
    await harness.settle()
    expect(c.rejections()[0]).toMatchObject({ detail: 'slides.slot-too-long' })
  })
})

describe('writes that are not refused (a correct screen is never told to discard; TL-1 hand-over)', () => {
  test('typing into a slide that someone deleted at the same time: kept invisible, then cleaned by the room; nobody is cut off', async () => {
    const { harness, a, b, ids } = await twoPeople()
    // 同時に: a は消す、b はその本文に段落を足して打つ（Enter で足した段落と、既にある段落への打ち込み）。
    deleteSlide(a.doc, ids[1]!)
    docModel.insert(slotRoot(b.doc, ids[1]!, 'body'), 1, [para('typed at the same time')])
    setSlotNodes(b.doc, ids[1]!, 'body2', [para('hidden too')])
    moveSlide(b.doc, ids[1]!, ids[2]!)
    setLayout(b.doc, ids[1]!, 'section')
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    // 消すのが勝つ。残りは部屋が片づけた（部屋にも、2人の手元にも、中身も `:o`・`:l` も残らない）。
    for (const doc of [roomDoc(harness), a.doc, b.doc]) {
      expect(readSlides(doc).map((s) => s.id)).toEqual([ids[0], ids[2]])
      expect(readSlotNodes(doc, ids[1]!, 'body')).toEqual([])
      expect(readSlotNodes(doc, ids[1]!, 'body2')).toEqual([])
      expect(slidesKv(doc).has(slideKey(ids[1]!, 'o'))).toBe(false)
      expect(slidesKv(doc).has(slideKey(ids[1]!, 'l'))).toBe(false)
      expect(slidesKv(doc).get(slideKey(ids[1]!, 'x'))).toBe(true)
    }
    expect(slidesCleanupUpdate(roomDoc(harness), ids)).toBeNull()
    // b は続けて書ける。続けて消したスライドに打っても断られず、片づく。
    ;(slotRoot(b.doc, ids[0]!, 'title').get(0) as Y.XmlElement).insert(0, [new Y.XmlText('!')])
    docModel.insert(slotRoot(b.doc, ids[1]!, 'body'), 0, [para('late')])
    await harness.settle()
    expect(refused(b)).toEqual([])
    expect(readSlotNodes(roomDoc(harness), ids[1]!, 'body')).toEqual([])
    expect(slotText(roomDoc(harness), ids[0]!, 'title')).toBe('!Deck')
  })

  test('writing a hidden slot while someone changes the layout: kept (hidden), comes back when the layout comes back', async () => {
    const { harness, a, b, ids } = await twoPeople()
    setLayout(a.doc, ids[2]!, 'content') // body2 が隠れる
    ;(slotRoot(b.doc, ids[2]!, 'body2').get(0) as Y.XmlElement).insert(0, [new Y.XmlText('R2 ')])
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    expect(slotText(roomDoc(harness), ids[2]!, 'body2')).toBe('R2 R')
    const state = (await read(harness, harness.room.name, a.userId)).body as {
      slides: { id: string; slots: { name: string }[]; hidden: string[] }[]
    }
    const slide = state.slides.find((s) => s.id === ids[2])!
    expect(slide.slots.map((s) => s.name)).toEqual(['title', 'body'])
    expect(slide.hidden).toEqual(['body2'])
    setLayout(b.doc, ids[2]!, 'two_column')
    await harness.settle()
    expect(slotText(b.doc, ids[2]!, 'body2')).toBe('R2 R')
  })

  test('two people move the same slide at the same time: one place wins everywhere; the room removes the losing item', async () => {
    const { harness, a, b, ids } = await twoPeople()
    moveSlide(a.doc, ids[0]!, ids[1]!)
    moveSlide(b.doc, ids[0]!, ids[2]!)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    expect(readSlides(a.doc).map((s) => s.id)).toEqual(readSlides(b.doc).map((s) => s.id))
    for (const doc of [roomDoc(harness), a.doc, b.doc]) expect(slidesKv(doc).duplicateKeys()).toEqual([])
  })

  test('the clean-up is a tidy-only change (R16): it does not count as a content change', () => {
    const doc = new Y.Doc()
    const ids = createDeck(doc, [{ layout: 'content', slots: { body: [para('x')] } }, { layout: 'content' }])
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    deleteSlide(doc, ids[0]!)
    docModel.insert(slotRoot(other, ids[0]!, 'body'), 1, [para('y')])
    const late = Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc))
    Y.applyUpdate(doc, late)
    const result = slidesRules().afterApply?.({ update: late, doc, source: 'person', rev: 3, seq: 3, held: [] })
    expect(result).toMatchObject({ tidy: true, resolved: [] })
    expect(result?.updates?.length).toBe(1)
    Y.applyUpdate(doc, result!.updates![0]!)
    expect(readSlotNodes(doc, ids[0]!, 'body')).toEqual([])
    // 片づけの更新は、消す印だけ（新しい項目を作らない）。
    expect(Y.decodeUpdate(result!.updates![0]!).structs).toEqual([])
  })
})

describe('TQ-10: speaker notes, tables and charts in a body slot, chapters', () => {
  test('notes, a table, a chart (with newlines) and a chapter written by a person are kept and answered by the read port; the public link has no notes', async () => {
    const { harness, a, b, ids, id } = await twoPeople()
    setSlotNodes(a.doc, ids[1]!, 'notes', [para('Say hello', [{ type: 'bold' }]), bullets('point 1', 'point 2')])
    setSlotNodes(b.doc, ids[2]!, 'body', [table(8, 5)])
    setSlotNodes(b.doc, ids[2]!, 'body2', [chart('Q1,10\nQ2,20\nQ3,15')])
    setChapter(a.doc, ids[1]!, 'Part 1')
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, b.doc]) {
      expect(slotText(doc, ids[1]!, 'notes')).toBe('Say hello\npoint 1point 2')
      expect(readSlotNodes(doc, ids[2]!, 'body').map((n) => n.type)).toEqual(['table'])
      expect(slotText(doc, ids[2]!, 'body2')).toBe('Q1,10\nQ2,20\nQ3,15')
      expect(readChapters(doc)).toEqual([{ title: 'Part 1', first_slide: ids[1], count: 2 }])
    }
    const body = (await read(harness, id, b.userId)).body as {
      slides: { id: string; notes: { rev: number; nodes: DocNode[] }; chapter: string | null; hidden: string[] }[]
    }
    const byId = new Map(body.slides.map((s) => [s.id, s]))
    expect(byId.get(ids[1]!)!.chapter).toBe('Part 1')
    expect(byId.get(ids[0]!)!.chapter).toBeNull()
    expect(byId.get(ids[1]!)!.notes.nodes.length).toBe(2)
    expect(byId.get(ids[1]!)!.notes.rev).toBeGreaterThan(0)
    // ノートは隠れた欄の名前にも出ない。
    expect(byId.get(ids[1]!)!.hidden).toEqual([])
    expect(byId.get(ids[0]!)!.notes).toEqual({ rev: 0, nodes: [] })
    // 公開リンクの中身には、ノートも章の名前も出ない。
    const pub = JSON.stringify(publicSlides(roomDoc(harness)))
    expect(pub).not.toContain('Say hello')
    expect(pub).not.toContain('Part 1')
    expect(pub).toContain('Q1,10')
  })

  test('notes: typing past 5,000 characters is refused; deleting from full notes is fine', async () => {
    const { harness, a, b, ids } = await twoPeople()
    setSlotNodes(a.doc, ids[1]!, 'notes', [para('x'.repeat(5000))])
    await harness.settle()
    expect(refused(a)).toEqual([])
    ;((slotRoot(b.doc, ids[1]!, 'notes').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 1)
    await harness.settle()
    expect(refused(b)).toEqual([])
    ;((slotRoot(a.doc, ids[1]!, 'notes').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'yy')
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ detail: 'slides.slot-too-long' })
  })

  test('a person may remove a chapter; deleting the first slide of a chapter moves the mark to the next slide in the same change', async () => {
    const { harness, a, b, ids } = await twoPeople()
    setChapter(a.doc, ids[0]!, 'Intro')
    setChapter(a.doc, ids[2]!, 'Body')
    await harness.settle()
    setChapter(b.doc, ids[2]!, null)
    deleteSlide(a.doc, ids[0]!)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, b.doc]) {
      expect(readChapters(doc)).toEqual([{ title: 'Intro', first_slide: ids[1], count: 2 }])
      expect(slidesKv(doc).has(slideKey(ids[0]!, 's'))).toBe(false)
    }
  })

  test('a chapter or notes written to a slide someone deleted at the same time: not refused; the room cleans them', async () => {
    const { harness, a, b, ids } = await twoPeople()
    setSlotNodes(a.doc, ids[1]!, 'notes', [para('old notes')])
    await harness.settle()
    deleteSlide(a.doc, ids[1]!)
    setChapter(b.doc, ids[1]!, 'Late')
    docModel.insert(slotRoot(b.doc, ids[1]!, 'notes'), 1, [para('typed at the same time')])
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, b.doc]) {
      expect(readSlotNodes(doc, ids[1]!, 'notes')).toEqual([])
      expect(slidesKv(doc).has(slideKey(ids[1]!, 's'))).toBe(false)
      expect(readChapters(doc)).toEqual([])
    }
    expect(slidesCleanupUpdate(roomDoc(harness), ids)).toBeNull()
  })
})

describe('numbers: per slide and per slot (SPEC v07 3章)', () => {
  test('the read port answers live slides in order, shown slots with content, hidden slot names, and the last revision of each', async () => {
    const { harness, a, b, ids, id } = await twoPeople()
    const first = (await read(harness, id, a.userId)).body as {
      rev: number
      rulesVersion: number
      deleted: number
      slides: {
        id: string
        number: number
        layout: string
        rev: number
        slots: { name: string; rev: number; nodes: DocNode[] }[]
        hidden: string[]
      }[]
      capacity: unknown
    }
    expect(first.rulesVersion).toBe(SLIDES_RULES_TARGET)
    expect(first.slides.map((s) => [s.id, s.number, s.layout])).toEqual([
      [ids[0], 1, 'title'],
      [ids[1], 2, 'content'],
      [ids[2], 3, 'two_column'],
    ])
    const created = first.rev
    expect(
      first.slides.every((s) => s.rev === created && s.slots.every((x) => x.rev === (x.nodes.length ? created : 0))),
    ).toBe(true)
    // 1つの欄に打つ: その欄の番号だけが進む。
    ;((slotRoot(b.doc, ids[1]!, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, '#')
    await harness.settle()
    // 1つのスライドを動かす: そのスライドの番号だけが進む。
    moveSlide(a.doc, ids[2]!, null)
    await harness.settle()
    const second = (await read(harness, id, a.userId)).body as typeof first
    const byId = new Map(second.slides.map((s) => [s.id, s]))
    expect(second.slides.map((s) => s.id)).toEqual([ids[2], ids[0], ids[1]])
    expect(byId.get(ids[1]!)!.slots.find((x) => x.name === 'title')!.rev).toBe(created + 1)
    expect(byId.get(ids[1]!)!.slots.find((x) => x.name === 'body')!.rev).toBe(created)
    expect(byId.get(ids[1]!)!.rev).toBe(created)
    expect(byId.get(ids[2]!)!.rev).toBe(created + 2)
    expect(byId.get(ids[2]!)!.slots.every((x) => x.rev === created)).toBe(true)
    // 消したスライドは返さない（数だけ）。
    deleteSlide(a.doc, ids[0]!)
    await harness.settle()
    const third = (await read(harness, id, a.userId)).body as typeof first
    expect(third.slides.map((s) => s.id)).toEqual([ids[2], ids[1]])
    expect(third.deleted).toBe(1)
    expect(JSON.stringify(third)).not.toContain('Deck')
  })
})

describe('the document guards work inside a slot (3b 章 V6)', () => {
  test('text typed into a paragraph that another person re-created at the same time is rescued into the new paragraph', async () => {
    const { harness, a, b, ids } = await twoPeople()
    const body = (c: FakeClient) => slotRoot(c.doc, ids[2]!, 'body')
    const old = body(a).get(0) as Y.XmlElement
    const pid = old.getAttribute('id') as string
    // a: 段落を同じ ID のまま作り直す（画面のエディターが節を入れ替えるときの形）。
    a.doc.transact(() => {
      body(a).delete(0, 1)
      docModel.insert(body(a), 0, [{ type: 'paragraph', attrs: { id: pid }, content: [{ type: 'text', text: 'L' }] }])
    })
    // b: 同時に、古い段落に打つ。
    ;((body(b).get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(1, ' typed')
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, b.doc]) expect(slotText(doc, ids[2]!, 'body')).toBe('L typed')
  })

  test('an update that cannot be checked yet is held, not refused; when it lands, slot parts outside the rules are taken back out', async () => {
    const { harness, a, ids } = await twoPeople()
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(a.doc))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    docModel.insert(slotRoot(offline, ids[1]!, 'body'), 1, [para('first')])
    // 2つめ: 1つめの後ろに、本文の欄に置けない見出し（文書の決まりでは置ける）と、ふつうの段落。
    docModel.insert(slotRoot(offline, ids[1]!, 'body'), 2, [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'H' }] },
      para('second'),
    ])
    expect(updates.length).toBe(2)
    a.sendUpdate(updates[1]!) // 先に2つめ（隣が部屋に無い → 保留）
    await harness.settle()
    expect(refused(a)).toEqual([])
    a.sendUpdate(updates[0]!)
    await harness.settle()
    expect(refused(a)).toEqual([])
    const kinds = readSlotNodes(roomDoc(harness), ids[1]!, 'body').map((n) => n.type)
    expect(kinds).toEqual(['bulletList', 'paragraph', 'paragraph'])
    expect(slotText(roomDoc(harness), ids[1]!, 'body')).toBe('ab\nfirst\nsecond')
    offline.destroy()
  })
})

describe('half slides (TL-2 review round 1): a slide id with only :o or only :l and no :x', () => {
  for (const field of ['l', 'o'] as const) {
    test(`250 slide ids with only :${field} and 4,000 characters each in the body, in one update: refused; nothing lands`, async () => {
      const { harness, owner, connect } = await setup()
      const a = await connect(owner)
      createDeck(a.doc, [{ layout: 'title', slots: { title: [para('Cover')] } }])
      await harness.settle()
      const before = Y.encodeStateVector(roomDoc(harness))
      a.doc.transact(() => {
        for (let i = 0; i < 250; i++) {
          const id = `lZZ${String(i).padStart(8, '0')}`
          slidesKv(a.doc).set(slideKey(id, field), field === 'l' ? { layout: 'content' } : 'a0')
          setSlotNodes(a.doc, id, 'body', [para('x'.repeat(4000))])
        }
      })
      await harness.settle()
      // 欄の確かめが先に当たる（半分のスライドの欄には書けない）。
      expect(a.rejections()).toEqual([{ type: 'write-rejected', reason: 'content', detail: 'slides.unknown-tab' }])
      expect(Y.encodeStateVector(roomDoc(harness))).toEqual(before)
      expect(readSlides(roomDoc(harness)).length).toBe(1)
    })

    test(`only :${field} for a new slide id (no slot written): refused as a half slide`, async () => {
      const { harness, owner, connect } = await setup()
      const a = await connect(owner)
      createDeck(a.doc, [{ layout: 'title' }])
      await harness.settle()
      slidesKv(a.doc).set(slideKey('lHALF000001', field), field === 'l' ? { layout: 'content' } : 'a0')
      await harness.settle()
      expect(a.rejections()).toEqual([{ type: 'write-rejected', reason: 'content', detail: 'slides.half-slide' }])
      expect(slidesKv(roomDoc(harness)).has(slideKey('lHALF000001', field))).toBe(false)
    })
  }

  test('a held map item that makes a half slide when it lands is taken back out by the room; nobody is cut off', async () => {
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    createDeck(a.doc, [{ layout: 'title' }])
    await harness.settle()
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(a.doc))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    addSlide(offline, { layout: 'content' }) // 1つめ: ふつうのスライド
    slidesKv(offline).set(slideKey('lHALF000002', 'l'), { layout: 'content' }) // 2つめ: 半分（隣は1つめの項目）
    expect(updates.length).toBe(2)
    a.sendUpdate(updates[1]!) // 先に2つめ → 隣が部屋に無いので保留
    await harness.settle()
    expect(refused(a)).toEqual([])
    a.sendUpdate(updates[0]!)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readSlides(roomDoc(harness)).length).toBe(2)
    expect(slidesKv(roomDoc(harness)).has(slideKey('lHALF000002', 'l'))).toBe(false)
    offline.destroy()
  })

  test('a slot of a half slide that already exists cannot be written (the slot rule is "live or deleted")', async () => {
    // 部屋の文書に半分のスライドを直接置く（前の版の部屋など。今の決まりでは作れない）。
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    createDeck(a.doc, [{ layout: 'title', slots: { title: [para('Cover')] } }])
    await harness.settle()
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(roomDoc(harness)))
    const before = Y.encodeStateVector(doc)
    slidesKv(doc).set(slideKey('lHALF000000', 'l'), { layout: 'content' })
    const half = Y.encodeStateAsUpdate(doc, before)
    // 人の更新としても、部屋の更新としても断る。
    expect(harness.room.roomUpdate(half)).toEqual({ ok: false, reason: 'content', detail: 'slides.half-slide' })
    docModel.insert(slotRoot(a.doc, 'lHALF000000', 'body'), 0, [para('x')])
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: 'slides.unknown-tab' })
    doc.destroy()
  })
})

describe('L8: more cases for deleted slides (SPEC v07 5.5 L8)', () => {
  test('(b) a screen that was offline with unsent text in a slide someone deleted reconnects: not refused, nobody else sees it, cleaned', async () => {
    const { harness, a, b, ids, editor } = await twoPeople()
    // b の画面が切れる。切れている間に打つ（送られない）。
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(b.doc))
    await harness.drop(b)
    ;((slotRoot(offline, ids[1]!, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'unsent ')
    docModel.insert(slotRoot(offline, ids[1]!, 'body'), 1, [para('unsent paragraph')])
    // その間に、a がそのスライドを消す。
    deleteSlide(a.doc, ids[1]!)
    await harness.settle()
    // b が手元の文書を持ってつなぎ直す。
    const back = await harness.connect(editor, { kind: 'slides', doc: offline })
    await harness.settle()
    expect(refused(back)).toEqual([])
    expect(refused(a)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, back.doc]) {
      expect(readSlides(doc).map((s) => s.id)).toEqual([ids[0], ids[2]])
      expect(readSlotNodes(doc, ids[1]!, 'title')).toEqual([])
      expect(readSlotNodes(doc, ids[1]!, 'body')).toEqual([])
    }
    expect(JSON.stringify(Y.encodeStateAsUpdate(a.doc))).not.toContain('unsent')
    // 部屋は止まっていない: 2人とも続けて書ける。
    addSlide(back.doc, { layout: 'content' })
    moveSlide(a.doc, ids[2]!, null)
    await harness.settle()
    expect(refused(back)).toEqual([])
    expect(refused(a)).toEqual([])
    expect(readSlides(roomDoc(harness)).length).toBe(3)
  })

  test('(c) one update that touches all 200 slides (deleted while another person typed into every one): the clean-up does not stall the room', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    const ids = createDeck(
      a.doc,
      Array.from({ length: 200 }, (_, i) => ({
        layout: 'two_column' as const,
        slots: { title: [para(`T${i}`)], body: [bullets('a', 'b', 'c')], body2: [para('R')] },
      })),
    )
    await harness.settle()
    expect(readSlides(roomDoc(harness)).length).toBe(200)
    // 同時に: a は全部を1つの取引で消す。b は全部の本文に段落を足す（1つの取引）。
    a.doc.transact(() => {
      for (const id of ids) deleteSlide(a.doc, id)
    })
    b.doc.transact(() => {
      for (const id of ids) docModel.insert(slotRoot(b.doc, id, 'body'), 1, [para('typed')])
    })
    const t0 = performance.now()
    await harness.settle()
    const ms = performance.now() - t0
    const t1 = performance.now()
    const cleanup = slidesCleanupUpdate(roomDoc(harness), ids)
    const scanMs = performance.now() - t1
    console.log(
      `L8 (c): delivering both updates and cleaning 200 slides took ${ms.toFixed(0)} ms; a clean-up scan of 200 deleted slides ${scanMs.toFixed(1)} ms`,
    )
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    expect(cleanup).toBeNull()
    for (const doc of [roomDoc(harness), a.doc, b.doc]) {
      expect(readSlides(doc)).toEqual([])
      expect(ids.every((id) => readSlotNodes(doc, id, 'body').length === 0)).toBe(true)
    }
    // 時間は報告に書く（ゆるい天井だけ見る。重い機械でも落ちないように）。
    expect(ms).toBeLessThan(20_000)
    // 止まっていない。
    addSlide(b.doc, { layout: 'content' })
    await harness.settle()
    expect(readSlides(roomDoc(harness)).length).toBe(1)
  }, 60_000)
})

describe('V6: creating and deleting slides many times', () => {
  test('1,000 rounds of making a slide with a title and three bullets and deleting it: the room stays well under its limits', async () => {
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    createDeck(a.doc, [{ layout: 'title', slots: { title: [para('Keep')] } }])
    await harness.settle()
    const structs0 = countStructs(roomDoc(harness))
    const bytes0 = Y.encodeStateAsUpdate(roomDoc(harness)).byteLength
    const roots0 = roomDoc(harness).share.size
    const ROUNDS = 1000
    for (let i = 0; i < ROUNDS; i++) {
      const id = addSlide(a.doc, {
        layout: 'content',
        slots: { title: [para(`Slide ${i}`)], body: [bullets('one', 'two', 'three')] },
      })
      deleteSlide(a.doc, id)
      if (i % 50 === 49) await harness.settle()
    }
    await harness.settle()
    expect(refused(a)).toEqual([])
    const doc = roomDoc(harness)
    const structs = countStructs(doc) - structs0
    const bytes = Y.encodeStateAsUpdate(doc).byteLength - bytes0
    const roots = doc.share.size - roots0
    const look = await harness.room.look()
    // 報告に書く数（SPEC 3b 章 V6）。
    console.log(
      `V6 measure: ${ROUNDS} rounds → structs +${structs} (${((structs / 150_000) * 100).toFixed(1)}% of 150,000), ` +
        `state +${(bytes / 1024).toFixed(0)} KiB (${((bytes / (5 * 1024 * 1024)) * 100).toFixed(1)}% of 5 MiB), ` +
        `stored ${((look.store.snapshotBytes + look.store.updateBytes) / 1024).toFixed(0)} KiB, roots +${roots}`,
    )
    expect(readSlides(doc).length).toBe(1)
    expect(structs).toBeLessThan(150_000 * 0.1)
    expect(bytes).toBeLessThan(5 * 1024 * 1024 * 0.05)
  }, 60_000)
})

describe('rules version and kind', () => {
  test('slot roots are named after the slide and slot', () => {
    expect(slotRootName('lAAAAAAAAAA', 'body2')).toBe('body:lAAAAAAAAAA-body2')
  })
})
