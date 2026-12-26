// TG-2: HTML のスライドの部屋（SPEC_slides_ext_v02 5.1〜5.5、9.2 の H10）。合わない更新を断る／消すと根が空になる／改訂番号／
// 読む口／復元・複製でソースとテーマが戻る／版 2 の名乗りの画面は書けない（門。room-slides-gate.test.ts と同じ作り）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import {
  addSlide,
  createDeck,
  DECK_CSS_KEY,
  DECK_KEY,
  deckKv,
  DEFAULT_THEME,
  deleteSlide,
  duplicateSlide,
  htmlRootName,
  readAllSlides,
  readChapters,
  readDeckCss,
  readSlideHtml,
  readSlotNodes,
  readTheme,
  setDeckCss,
  setChapter,
  setLayout,
  setSlideHtml,
  setSlotNodes,
  slideHtmlText,
  slideKey,
  slidesKv,
  slotRoot,
  writeTheme,
} from '@app/slides'
import { docModel } from '@app/editor'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb } from '../test/harness'
import { HTML_OPEN_LIMITS, HTML_TUNING } from '../test/html-gate'
import { slidesCleanupUpdate } from './cleanup'
import { slideImageRefs, slidesFreshStartUpdate, slidesRestoreUpdate } from './content'
import { HTML_LIMITS } from './html-check'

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

// HTML の動きを見る部屋は版 4（M2。M3 から本番の版）。版 3（notes。門が閉じた版）で断ることは、下の「a room at rules version 3」で見る。
async function setup(tuning: Partial<RoomTuning> = {}) {
  tuning = { ...HTML_TUNING, ...tuning }
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string, opts: { rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'slides', ...opts })
  return { ...cast, db, id, harness, connect, tuning }
}

const refused = (c: FakeClient) =>
  c.rejections().map((r) => (r.reason === 'content' ? (r as { detail?: string }).detail : r.reason))
const roomDoc = (h: RoomHarness) => h.room.document
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })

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
  return (await res.json()) as Record<string, unknown>
}

/** 1人がつながり、型のスライド1枚と HTML のスライド1枚を作った所。 */
async function deckWithHtml(tuning: Partial<RoomTuning> = {}) {
  const s = await setup(tuning)
  const a = await s.connect(s.owner)
  const ids = createDeck(a.doc, [
    { layout: 'content', slots: { title: [para('One') as never] } },
    { layout: 'html', html: '<h1>Big</h1><p>body</p>' },
  ])
  await s.harness.settle()
  return { ...s, a, ids }
}

describe('HTML slides are accepted', () => {
  test('a deck with a layout slide and an HTML slide; source, theme and CSS land in the room', async () => {
    const { harness, a, ids } = await deckWithHtml()
    expect(refused(a)).toEqual([])
    expect(readAllSlides(roomDoc(harness)).map((s) => s.layout)).toEqual(['content', 'html'])
    expect(readSlideHtml(roomDoc(harness), ids[1]!)).toBe('<h1>Big</h1><p>body</p>')
    writeTheme(a.doc, { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors, accent: '#1a56db' }, space: 'roomy' }, [
      'colors',
      'space',
    ])
    setDeckCss(a.doc, 'h1 { letter-spacing: -0.02em }')
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readTheme(roomDoc(harness)).colors.accent).toBe('#1a56db')
    expect(readTheme(roomDoc(harness)).space).toBe('roomy')
    expect(readDeckCss(roomDoc(harness))).toBe('h1 { letter-spacing: -0.02em }')
  })

  test('typing into the source (many small edits) is accepted', async () => {
    const { harness, a, ids } = await deckWithHtml()
    const t = slideHtmlText(a.doc, ids[1]!)
    t.insert(7, '!')
    t.insert(8, '?')
    t.delete(0, 1)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readSlideHtml(roomDoc(harness), ids[1]!)).toBe('h1>Big!?</h1><p>body</p>')
  })
})

describe('updates outside the HTML slide rules are refused; only that connection stops', () => {
  const cases: [string, (c: FakeClient, ids: string[]) => void, string][] = [
    [
      'formatting in the source',
      (c, ids) => slideHtmlText(c.doc, ids[1]!).format(0, 3, { bold: true }),
      'slides.html-format',
    ],
    ['an embed in the source', (c, ids) => slideHtmlText(c.doc, ids[1]!).insertEmbed(0, { x: 1 }), 'doc.content-type'],
    ['a map in place of the source', (c) => c.doc.getMap('html:lZZZZZZZZZZ').set('a', 1), 'slides.html-shape'],
    [
      'a source for an unknown slide',
      (c) => c.doc.getText(htmlRootName('lZZZZZZZZZZ')).insert(0, '<p>x</p>'),
      'slides.unknown-html',
    ],
    ['a source under a malformed root name', (c) => c.doc.getText('html:nope').insert(0, 'x'), 'slides.html-root'],
    [
      'a source for a layout slide',
      (c, ids) => c.doc.getText(htmlRootName(ids[0]!)).insert(0, '<p>x</p>'),
      'slides.html-on-layout-slide',
    ],
    [
      'a slot of an HTML slide',
      (c, ids) => docModel.insert(slotRoot(c.doc, ids[1]!, 'body'), 0, [para('x') as never]),
      'slides.slot-on-html',
    ],
    ['text in the theme', (c) => c.doc.getText('deck').insert(0, 'x'), 'slides.deck-content'],
    ['an unknown theme key', (c) => deckKv(c.doc).set('font', 'serif'), 'slides.deck-value'],
    [
      'an uppercase color',
      (c) => deckKv(c.doc).set('colors', { ...DEFAULT_THEME.colors, bg: '#FFFFFF' }),
      'slides.deck-value',
    ],
    [
      'a color pair below 4.5:1',
      (c) => deckKv(c.doc).set('colors', { ...DEFAULT_THEME.colors, text: '#999999' }),
      'slides.theme-contrast',
    ],
    [
      'formatting in the deck CSS',
      (c) => c.doc.getText(DECK_CSS_KEY).insert(0, 'a', { bold: true }),
      'slides.html-format',
    ],
    [
      'a layout slide turned into an HTML slide',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[0]!, 'l'), { layout: 'html' }),
      'slides.layout-kind',
    ],
    [
      'an HTML slide turned into a layout slide',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[1]!, 'l'), { layout: 'content' }),
      'slides.layout-kind',
    ],
  ]
  for (const [name, write, rule] of cases) {
    test(name, async () => {
      const { harness, a, ids, editor, connect } = await deckWithHtml()
      const b = await connect(editor)
      const before = Y.encodeStateAsUpdate(roomDoc(harness))
      write(b, ids)
      await harness.settle()
      expect(refused(b)).toEqual([rule])
      expect(refused(a)).toEqual([])
      expect(Y.encodeStateAsUpdate(roomDoc(harness))).toEqual(before)
    })
  }

  test('setLayout refuses to cross the kinds on the screen too', async () => {
    const { a, ids } = await deckWithHtml()
    expect(() => setLayout(a.doc, ids[1]!, 'content')).toThrow()
  })
})

describe('sizes (5.2): growing past a limit is refused; shrinking from above is accepted', () => {
  const small = { slides: 200, slotChars: 20_000, html: { html: 64, css: 32, total: 100 }, htmlEnabled: true }

  test('one slide source', async () => {
    const { harness, a, ids } = await deckWithHtml({ maxSlides: 200 } as Partial<RoomTuning>)
    void harness
    void a
    void ids
    // 部屋の上限は rules の引数で替える（tuning は枚数と字数だけ）。ここは関数を直に呼ぶ。
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(small)
    const doc = new Y.Doc()
    const id = createDeck(doc, [{ layout: 'html', html: '<p>x</p>' }])[0]!
    const grow = (d: Y.Doc) => slideHtmlText(d, id).insert(0, 'y'.repeat(80))
    const verdict = checkOne(rules, doc, grow)
    expect(verdict).toBe('slides.html-too-long')
  })

  test('the deck CSS and the deck total', async () => {
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(small)
    const doc = new Y.Doc()
    const [x, y] = createDeck(doc, [
      { layout: 'html', html: 'a'.repeat(60) },
      { layout: 'html', html: 'b'.repeat(30) },
    ])
    expect(checkOne(rules, doc, (d) => setDeckCss(d, 'c'.repeat(40)))).toBe('slides.css-too-long')
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, y!).insert(0, 'b'.repeat(20)))).toBe(
      'slides.deck-html-too-long',
    )
    void x
  })

  test('a source or deck already over a limit: shrinking is accepted, growing is refused (TG-2 review 1)', async () => {
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(small)
    // 1枚の上限（64）を越えた所から
    const one = new Y.Doc()
    const [big] = createDeck(one, [{ layout: 'html', html: 'a'.repeat(80) }])
    expect(checkOne(rules, one, (d) => slideHtmlText(d, big!).delete(0, 5))).toBe(null)
    // 置き換えで縮める（項目を持つ更新なので、大きさの検査を通る。TG-2 レビュー2往復め、任意2）
    const shrink1 = (d: Y.Doc) =>
      d.transact(() => {
        slideHtmlText(d, big!).delete(0, 10)
        slideHtmlText(d, big!).insert(0, 'z')
      })
    expect(checkOne(rules, one, shrink1)).toBe(null)
    expect(checkOne(rules, one, (d) => slideHtmlText(d, big!).insert(0, 'a'))).toBe('slides.html-too-long')
    // 合計の上限（100）を越えた所から（どちらの1枚も上限の中）
    const deck = new Y.Doc()
    const [x, y] = createDeck(deck, [
      { layout: 'html', html: 'a'.repeat(60) },
      { layout: 'html', html: 'b'.repeat(60) },
    ])
    expect(checkOne(rules, deck, (d) => slideHtmlText(d, x!).delete(0, 10))).toBe(null)
    const shrink2 = (d: Y.Doc) =>
      d.transact(() => {
        slideHtmlText(d, x!).delete(0, 10)
        slideHtmlText(d, x!).insert(0, 'z')
      })
    expect(checkOne(rules, deck, shrink2)).toBe(null)
    // 1枚は増えるが、合計は減る（合計の「前より増えたか」を通る）
    const shift = (d: Y.Doc) =>
      d.transact(() => {
        slideHtmlText(d, x!).delete(0, 10)
        slideHtmlText(d, y!).insert(0, 'b')
      })
    expect(checkOne(rules, deck, shift)).toBe(null)
    expect(checkOne(rules, deck, (d) => slideHtmlText(d, y!).insert(0, 'b'))).toBe('slides.deck-html-too-long')
    // CSS の上限（32）を越えた所から
    const css = new Y.Doc()
    createDeck(css, [{ layout: 'html', html: '<p>x</p>' }])
    setDeckCss(css, 'c'.repeat(40))
    expect(checkOne(rules, css, (d) => d.getText(DECK_CSS_KEY).delete(0, 4))).toBe(null)
    expect(checkOne(rules, css, (d) => d.getText(DECK_CSS_KEY).insert(0, 'c'))).toBe('slides.css-too-long')
  })

  test('a nested type or an embed in a source, and the same deck key twice in one update, are refused', async () => {
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [{ layout: 'html', html: '<p>x</p>' }])
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, id!).insertEmbed(0, new Y.Map()))).toBe('slides.html-content')
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, id!).insertEmbed(0, { a: 1 }))).toBe('doc.content-type')
    const twice = checkOne(rules, doc, (d) =>
      d.getArray(DECK_KEY).push([
        { key: 'radius', val: 'none' },
        { key: 'radius', val: 'round' },
      ]),
    )
    expect(twice).toBe('slides.duplicate-key')
  })

  test('HTML slides count toward the slide limit in the room', async () => {
    const { harness, a } = await deckWithHtml({ maxSlides: 2 } as Partial<RoomTuning>)
    const before = Y.encodeStateAsUpdate(roomDoc(harness))
    const b = a
    addSlide(b.doc, { layout: 'html', html: '<p>3</p>' })
    await harness.settle()
    expect(refused(b)).toEqual(['slides.too-many-slides'])
    expect(Y.encodeStateAsUpdate(roomDoc(harness))).toEqual(before)
  })

  test('the default limits are the spec values', () => {
    expect(HTML_LIMITS).toEqual({ html: 256 * 1024, css: 64 * 1024, total: 4 * 1024 * 1024 })
  })
})

/** 部屋の検査だけを1回（当てる前と、当てた後の写し）。断る名前か null。 */
function checkOne(
  rules: ReturnType<typeof import('./rules').slidesRules>,
  base: Y.Doc,
  write: (d: Y.Doc) => void,
): string | null {
  const client = new Y.Doc()
  Y.applyUpdate(client, Y.encodeStateAsUpdate(base))
  const sv = Y.encodeStateVector(client)
  write(client)
  const update = Y.encodeStateAsUpdate(client, sv)
  const verdict = rules.check({ decoded: Y.decodeUpdate(update) as never, doc: base, source: 'person' } as never)
  if (verdict.verdict === 'reject') return verdict.rule
  const probe = new Y.Doc({ gc: false })
  Y.applyUpdate(probe, Y.encodeStateAsUpdate(base))
  Y.applyUpdate(probe, update)
  return verdict.probeCheck?.(probe) ?? null
}

describe('<bp-chart> in the room (TJ-3): only the count limit is enforced; text being typed is accepted', () => {
  const chart = '<bp-chart w="640" h="360">k,v\na,1\nb,2\n</bp-chart>'

  test('adding a ninth <bp-chart> is refused; going down from above is accepted', async () => {
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [{ layout: 'html', html: chart.repeat(8) }])
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, id!).insert(0, '<p>x</p>'))).toBe(null)
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, id!).insert(0, chart))).toBe('slides.too-many-charts')
    // 上限を越えた所から1つ消すのは通す（数が減る）。
    const over = new Y.Doc()
    const [o] = createDeck(over, [{ layout: 'html', html: chart.repeat(10) }])
    expect(checkOne(rules, over, (d) => slideHtmlText(d, o!).delete(0, chart.length))).toBe(null)
    expect(checkOne(rules, over, (d) => slideHtmlText(d, o!).insert(0, ' '))).toBe(null)
  })

  test('an unreadable or half-typed chart is accepted (the screen shows its text)', async () => {
    const { slidesRules } = await import('./rules')
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [{ layout: 'html', html: '<p>x</p>' }])
    expect(checkOne(rules, doc, (d) => slideHtmlText(d, id!).insert(8, '<bp-chart w="5">type: rad'))).toBe(null)
  })

  test('a person types a chart through the room', async () => {
    const { harness, a, ids } = await deckWithHtml()
    for (const ch of chart) slideHtmlText(a.doc, ids[1]!).insert(slideHtmlText(a.doc, ids[1]!).length, ch)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readSlideHtml(roomDoc(harness), ids[1]!)).toContain(chart)
  })
})

describe('deleting an HTML slide empties its source; the room cleans text typed at the same time', () => {
  test('delete empties the root', async () => {
    const { harness, a, ids } = await deckWithHtml()
    deleteSlide(a.doc, ids[1]!)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readSlideHtml(roomDoc(harness), ids[1]!)).toBe('')
    expect(readAllSlides(roomDoc(harness)).map((s) => s.layout)).toEqual(['content'])
  })

  test('a person typing while the slide is deleted is accepted, then the room empties the source', async () => {
    const { harness, a, ids, editor, connect } = await deckWithHtml()
    const b = await connect(editor)
    // 同時に: a は消す、b はそのソースに打つ。
    deleteSlide(a.doc, ids[1]!)
    slideHtmlText(b.doc, ids[1]!).insert(4, 'late ')
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    for (const doc of [roomDoc(harness), a.doc, b.doc]) expect(readSlideHtml(doc, ids[1]!)).toBe('')
    expect(slidesCleanupUpdate(roomDoc(harness), [ids[1]!])).toBeNull()
  })
})

describe('the read endpoint and revisions', () => {
  test('HTML slides come back with their source and title; the deck with theme, CSS and its revision', async () => {
    const { harness, a, ids, id, owner } = await deckWithHtml()
    let body = await read(harness, id, owner)
    const slides = body.slides as Record<string, unknown>[]
    expect(slides[1]).toMatchObject({
      id: ids[1],
      layout: 'html',
      slots: [],
      hidden: [],
      html: '<h1>Big</h1><p>body</p>',
      title: 'Big',
    })
    expect(body).toMatchObject({ theme: {}, css: '', deckRev: 0 })
    const rev1 = slides[1]!.rev as number
    expect(rev1).toBeGreaterThan(0)
    slideHtmlText(a.doc, ids[1]!).insert(4, 'gest ')
    await harness.settle()
    body = await read(harness, id, owner)
    expect(((body.slides as Record<string, unknown>[])[1]!.rev as number) > rev1).toBe(true)
    expect(((body.slides as Record<string, unknown>[])[0]!.rev as number) <= rev1).toBe(true)
    writeTheme(a.doc, { ...DEFAULT_THEME, radius: 'none' }, ['radius'])
    setDeckCss(a.doc, 'p{}')
    await harness.settle()
    body = await read(harness, id, owner)
    expect(body).toMatchObject({ theme: { radius: 'none' }, css: 'p{}' })
    expect(body.deckRev as number).toBeGreaterThan(0)
  })
})

describe('restore, duplicate and fresh start carry the source, the theme and the CSS', () => {
  function made() {
    const doc = new Y.Doc({ gc: false })
    const ids = createDeck(doc, [
      { layout: 'content', slots: { title: [para('One') as never] } },
      { layout: 'html', html: '<h1>v1</h1>' },
    ])
    writeTheme(doc, { ...DEFAULT_THEME, space: 'compact' }, ['space'])
    setDeckCss(doc, 'h1{}')
    return { doc, ids }
  }

  test('restore (shared history) brings back the old source, theme and CSS, and deletes HTML slides added later', () => {
    const { doc, ids } = made()
    const old = Y.encodeStateAsUpdate(doc)
    setSlideHtml(doc, ids[1]!, '<h1>v2</h1>')
    writeTheme(doc, { ...DEFAULT_THEME, space: 'roomy' }, ['space'])
    setDeckCss(doc, '')
    const later = addSlide(doc, { layout: 'html', html: '<p>later</p>' })
    const update = slidesRestoreUpdate(doc, old)
    expect(update).not.toBeNull()
    Y.applyUpdate(doc, update!)
    expect(readSlideHtml(doc, ids[1]!)).toBe('<h1>v1</h1>')
    expect(readTheme(doc).space).toBe('compact')
    expect(readDeckCss(doc)).toBe('h1{}')
    expect(readAllSlides(doc).map((s) => s.id)).toEqual(ids)
    expect(slidesKv(doc).has(slideKey(later, 'x'))).toBe(true)
    expect(readSlideHtml(doc, later)).toBe('')
  })

  test('restore across a compaction (by value) does the same', () => {
    const { doc, ids } = made()
    const old = Y.encodeStateAsUpdate(doc)
    setSlideHtml(doc, ids[1]!, '<h1>v2</h1>')
    writeTheme(doc, DEFAULT_THEME, ['space'])
    setDeckCss(doc, 'x{}')
    const update = slidesRestoreUpdate(doc, old, { crossGeneration: true })
    Y.applyUpdate(doc, update!)
    expect(readSlideHtml(doc, ids[1]!)).toBe('<h1>v1</h1>')
    expect(readTheme(doc).space).toBe('compact')
    expect(readDeckCss(doc)).toBe('h1{}')
  })

  test('fresh start (a copy, a compaction) keeps HTML slides, theme and CSS; a deck with only a theme is kept too', () => {
    const { doc, ids } = made()
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, slidesFreshStartUpdate(Y.encodeStateAsUpdate(doc))!)
    expect(readAllSlides(fresh).map((s) => [s.id, s.layout])).toEqual([
      [ids[0], 'content'],
      [ids[1], 'html'],
    ])
    expect(readSlideHtml(fresh, ids[1]!)).toBe('<h1>v1</h1>')
    expect(readTheme(fresh).space).toBe('compact')
    expect(readDeckCss(fresh)).toBe('h1{}')
    const themeOnly = new Y.Doc()
    writeTheme(themeOnly, { ...DEFAULT_THEME, radius: 'soft' }, ['radius'])
    const f2 = new Y.Doc()
    Y.applyUpdate(f2, slidesFreshStartUpdate(Y.encodeStateAsUpdate(themeOnly))!)
    expect(readTheme(f2).radius).toBe('soft')
  })

  test('duplicate copies the source', () => {
    const { doc, ids } = made()
    const copy = duplicateSlide(doc, ids[1]!)
    expect(readSlideHtml(doc, copy)).toBe('<h1>v1</h1>')
  })

  test('image references include attachment: in sources and the deck CSS (32-hex form only)', () => {
    const { doc, ids } = made()
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    setSlideHtml(doc, ids[1]!, `<img src="attachment:${a}"><img src="attachment:not-an-id">`)
    setDeckCss(doc, `body{background:url(attachment:${b})}`)
    expect(slideImageRefs(doc)).toEqual([a, b])
  })
})

describe('the rules version gate (S8)', () => {
  test('production speaks rules version 4 (html): HTML slides are open (M3)', () => {
    expect(SLIDES_RULES_TARGET).toBe(SLIDES_RULES.html)
    expect(SLIDES_RULES.html).toBe(4)
  })

  test('a room at version 4 closes screens on versions 3 and 2', async () => {
    const { harness, editor, connect } = await deckWithHtml()
    for (const rules of [SLIDES_RULES.notes, SLIDES_RULES.deck]) {
      const old = await connect(editor, { rules })
      expect(old.hello()).toMatchObject({ rulesOk: false, canEdit: false })
      expect(old.closeCode).not.toBeNull()
      expect(readAllSlides(old.doc)).toEqual([])
    }
    void harness
  })

  test('a screen on rules version 2 is closed before it gets the deck, and writes nothing', async () => {
    const { harness, editor, connect } = await deckWithHtml()
    const before = Y.encodeStateAsUpdate(roomDoc(harness))
    const old = await connect(editor, { rules: SLIDES_RULES.deck })
    expect(old.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    expect(old.closeCode).not.toBeNull()
    expect(readAllSlides(old.doc)).toEqual([])
    createDeck(old.doc, [{ layout: 'content' }])
    await harness.settle()
    expect(Y.encodeStateAsUpdate(roomDoc(harness))).toEqual(before)
  })
})

describe('M2: notes and chapters attach to HTML slides (rules version 4)', () => {
  const notesText = (doc: Y.Doc, id: string) =>
    JSON.stringify(readSlotNodes(doc, id, 'notes')).match(/"text":"([^"]*)"/)?.[1]
  function made() {
    const doc = new Y.Doc({ gc: false })
    const ids = createDeck(doc, [
      { layout: 'content', slots: { title: [para('One') as never] } },
      { layout: 'html', html: '<h1>v1</h1>', notes: [para('Say v1') as never], chapter: 'Numbers' },
    ])
    return { doc, ids }
  }

  test('create, read and the chapter list see the notes and chapter of an HTML slide', () => {
    const { doc, ids } = made()
    expect(notesText(doc, ids[1]!)).toBe('Say v1')
    expect(readAllSlides(doc)[1]).toMatchObject({ layout: 'html', chapter: 'Numbers' })
    expect(readChapters(doc)).toEqual([{ title: 'Numbers', first_slide: ids[1], count: 1 }])
  })

  test('duplicate copies the source, notes and chapter mark of an HTML slide', () => {
    const { doc, ids } = made()
    const copy = duplicateSlide(doc, ids[1]!)
    expect(readSlideHtml(doc, copy)).toBe('<h1>v1</h1>')
    expect(notesText(doc, copy)).toBe('Say v1')
  })

  test('delete takes the notes and chapter with the slide', () => {
    const { doc, ids } = made()
    deleteSlide(doc, ids[1]!)
    expect(readAllSlides(doc).map((s) => s.id)).toEqual([ids[0]])
    expect(readChapters(doc)).toEqual([])
  })

  test('restore (shared history and by value) and fresh start bring back the notes and chapter of an HTML slide', () => {
    for (const crossGeneration of [false, true]) {
      const { doc, ids } = made()
      const old = Y.encodeStateAsUpdate(doc)
      setSlotNodes(doc, ids[1]!, 'notes', [para('Changed') as never])
      setChapter(doc, ids[1]!, null)
      expect(notesText(doc, ids[1]!)).toBe('Changed')
      expect(readAllSlides(doc)[1]!.chapter).toBeUndefined()
      const update = slidesRestoreUpdate(doc, old, { crossGeneration })
      Y.applyUpdate(doc, update!)
      expect(notesText(doc, ids[1]!)).toBe('Say v1')
      expect(readAllSlides(doc)[1]).toMatchObject({ chapter: 'Numbers' })
    }
    const { doc, ids } = made()
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, slidesFreshStartUpdate(Y.encodeStateAsUpdate(doc))!)
    expect(notesText(fresh, ids[1]!)).toBe('Say v1')
    expect(readAllSlides(fresh)[1]).toMatchObject({ layout: 'html', chapter: 'Numbers' })
  })

  test('the room accepts notes and a chapter typed onto an HTML slide', async () => {
    const { harness, a, ids } = await deckWithHtml()
    docModel.insert(slotRoot(a.doc, ids[1]!, 'notes' as never), 0, [para('Say it') as never])
    slidesKv(a.doc).set(slideKey(ids[1]!, 's'), { title: 'Part 2' })
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(notesText(roomDoc(harness), ids[1]!)).toBe('Say it')
    expect(readAllSlides(roomDoc(harness))[1]).toMatchObject({ layout: 'html', chapter: 'Part 2' })
  })
})

describe('M2: a room at rules version 3 (notes: before M3, or after rolling back) refuses HTML slides, the theme and CSS', () => {
  async function production() {
    const s = await setup({ slidesRules: SLIDES_RULES.notes })
    const a = await s.connect(s.owner)
    const ids = createDeck(a.doc, [{ layout: 'content', slots: { title: [para('One') as never] } }])
    await s.harness.settle()
    expect(refused(a)).toEqual([])
    return { ...s, a, ids }
  }
  const cases: [string, (c: FakeClient, ids: string[]) => void][] = [
    ['a new HTML slide', (c) => addSlide(c.doc, { layout: 'html', html: '<h1>A</h1>' })],
    ['an HTML layout entry by hand', (c) => slidesKv(c.doc).set(slideKey('lZZZZZZZZZZ', 'l'), { layout: 'html' })],
    ['a source next to a layout slide', (c, ids) => c.doc.getText(htmlRootName(ids[0]!)).insert(0, '<p>x</p>')],
    [
      'a layout slide turned into an HTML slide',
      (c, ids) => slidesKv(c.doc).set(slideKey(ids[0]!, 'l'), { layout: 'html' }),
    ],
    ['a theme', (c) => writeTheme(c.doc, { ...DEFAULT_THEME, space: 'roomy' }, ['space'])],
    ['a theme key by hand', (c) => deckKv(c.doc).set('radius', 'none')],
    ['shared CSS', (c) => setDeckCss(c.doc, 'h1 { margin: 0 }')],
  ]
  for (const [name, write] of cases) {
    test(`${name}: refused with slides.html-not-enabled, the room is unchanged`, async () => {
      const { harness, ids, editor, connect } = await production()
      const b = await connect(editor)
      expect(b.hello()).toMatchObject({ rulesOk: true, canEdit: true })
      const before = Y.encodeStateAsUpdate(roomDoc(harness))
      write(b, ids)
      await harness.settle()
      expect(refused(b)).toEqual(['slides.html-not-enabled'])
      expect(Y.encodeStateAsUpdate(roomDoc(harness))).toEqual(before)
    })
  }

  test('layout slides, notes and chapters still work at rules version 3', async () => {
    const { harness, a, ids } = await production()
    addSlide(a.doc, { layout: 'section', slots: { title: [para('Two') as never] } })
    docModel.insert(slotRoot(a.doc, ids[0]!, 'notes' as never), 0, [para('Say hi') as never])
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readAllSlides(roomDoc(harness)).map((s) => s.layout)).toEqual(['content', 'section'])
  })
})

describe('the public link answer (6.1)', () => {
  test('HTML slides are text; the deck brings its theme and CSS; images in the source and CSS are visible attachments', async () => {
    const { publicSlides, publicDeck, contentImageRefs } = await import('../routes/public')
    const doc = new Y.Doc()
    const a = 'c'.repeat(32)
    const b = 'd'.repeat(32)
    createDeck(doc, [
      { layout: 'content', slots: { title: [para('One') as never] } },
      { layout: 'html', html: `<h1>Hi &amp; bye</h1><img src="attachment:${a}">` },
    ])
    writeTheme(doc, { ...DEFAULT_THEME, radius: 'none' }, ['radius'])
    setDeckCss(doc, `body{background:url("attachment:${b}")}`)
    const slides = publicSlides(doc)
    expect(slides[1]).toEqual({
      layout: 'html',
      html: `<h1>Hi &amp; bye</h1><img src="attachment:${a}">`,
      title: 'Hi & bye',
    })
    const deck = publicDeck(doc)
    expect(deck).toEqual({ theme: { radius: 'none' }, css: `body{background:url("attachment:${b}")}` })
    expect(contentImageRefs({ type: 'slides', slides, ...deck })).toEqual([a, b])
  })

  test('a deck without HTML slides does not answer its CSS or the images the CSS points to (R2)', async () => {
    const { publicSlides, publicDeck, contentImageRefs } = await import('../routes/public')
    const doc = new Y.Doc()
    const b = 'e'.repeat(32)
    createDeck(doc, [{ layout: 'content', slots: { title: [para('One') as never] } }])
    setDeckCss(doc, `body{background:url(attachment:${b})}`)
    const deck = publicDeck(doc)
    expect(deck.css).toBe('')
    expect(contentImageRefs({ type: 'slides', slides: publicSlides(doc), ...deck })).toEqual([])
  })
})

describe('held text in an HTML source (its left neighbour has not arrived yet)', () => {
  test('a held insert that lands over the source limit is taken back; the accepted text stays', async () => {
    const { slidesRules } = await import('./rules')
    const { SLIDES_LIMITS } = await import('./check')
    const room = new Y.Doc()
    const id = createDeck(room, [{ layout: 'html', html: '<p>x</p>' }])[0]!
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    slideHtmlText(offline, id).insert(4, 'abc')
    slideHtmlText(offline, id).insert(7, 'defghijklmnop')
    const rules = slidesRules({ ...SLIDES_LIMITS, html: { html: 16, css: 16, total: 1000 }, htmlEnabled: true })
    const held = rules.check({
      update: updates[1]!,
      decoded: Y.decodeUpdate(updates[1]!),
      doc: room,
      source: 'person',
    } as never)
    expect(held).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(room, updates[1]!)
    Y.applyUpdate(room, updates[0]!)
    const after = rules.afterApply?.({
      update: updates[0]!,
      doc: room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: (held as { rule: string }).rule, rev: 2 }],
    } as never)
    expect(after?.resolved).toEqual([2])
    Y.applyUpdate(room, after!.updates[0]!)
    expect(readSlideHtml(room, id)).toBe('<p>xabc</p>')
  })

  test('a held theme change that lands below the contrast is taken back', async () => {
    const { slidesRules } = await import('./rules')
    const room = new Y.Doc()
    createDeck(room, [{ layout: 'html', html: '<p>x</p>' }])
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    deckKv(offline).set('radius', 'none')
    deckKv(offline).set('colors', { ...DEFAULT_THEME.colors, text: '#999999' })
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const held = rules.check({
      update: updates[1]!,
      decoded: Y.decodeUpdate(updates[1]!),
      doc: room,
      source: 'person',
    } as never)
    expect(held).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(room, updates[1]!)
    Y.applyUpdate(room, updates[0]!)
    const after = rules.afterApply?.({
      update: updates[0]!,
      doc: room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: (held as { rule: string }).rule, rev: 2 }],
    } as never)
    expect(after?.resolved).toEqual([2])
    for (const u of after?.updates ?? []) Y.applyUpdate(room, u)
    // readTheme は比の足りない色を既定に戻して返すので、部屋に残った値を直に見る（TG-2 レビュー2往復め、任意1）
    expect(after?.updates.length).toBe(1)
    expect(JSON.stringify(deckKv(room).get('colors') ?? null)).not.toContain('#999999')
    expect(readTheme(room).radius).toBe('none')
  })

  // 保留を通らない（左の要らない根の書き込み）。当てる前の検査が断ることを確かめる。
  test('an insert into the source of a layout slide is refused', async () => {
    const { slidesRules } = await import('./rules')
    const room = new Y.Doc()
    const [layoutId, htmlId] = createDeck(room, [{ layout: 'content' }, { layout: 'html', html: '<p>x</p>' }])
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    // 同じ利用者の2つの更新: 1つめは HTML のスライドへ（受ける）、2つめは型のスライドの名で根を作る（左が無いので保留に
    // ならない形もあるが、ここは直に afterApply の確かめを呼ぶ）
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    slideHtmlText(offline, htmlId!).insert(0, 'a')
    offline.getText(htmlRootName(layoutId!)).insert(0, 'bad')
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const verdict = rules.check({
      update: updates[1]!,
      decoded: Y.decodeUpdate(updates[1]!),
      doc: room,
      source: 'person',
    } as never)
    expect(
      verdict.verdict === 'reject'
        ? verdict.rule
        : verdict.probeCheck?.(
            (() => {
              const p = new Y.Doc({ gc: false })
              Y.applyUpdate(p, Y.encodeStateAsUpdate(room))
              Y.applyUpdate(p, updates[0]!)
              Y.applyUpdate(p, updates[1]!)
              return p
            })(),
          ),
    ).toBe('slides.html-on-layout-slide')
  })
})

describe('a held layout change across kinds (TG-2 review 1)', () => {
  test('a held update that turns a layout slide into an HTML slide is refused before it is held', async () => {
    const { slidesRules } = await import('./rules')
    const room = new Y.Doc()
    const [layoutId, htmlId] = createDeck(room, [
      { layout: 'content', slots: { title: [para('One') as never] } },
      { layout: 'html', html: '<p>x</p>' },
    ])
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    // 1つめは配列に書く（同じ型のまま）。2つめの値の左が1つめなので、2つめは保留になる形。
    slidesKv(offline).set(slideKey(htmlId!, 'l'), { layout: 'html' })
    slidesKv(offline).set(slideKey(layoutId!, 'l'), { layout: 'html' })
    const verdict = slidesRules(HTML_OPEN_LIMITS).check({
      update: updates[1]!,
      decoded: Y.decodeUpdate(updates[1]!),
      doc: room,
      source: 'person',
    } as never)
    expect(verdict).toMatchObject({ verdict: 'reject', rule: 'slides.layout-kind' })
  })

  test('a held kind change of a slide that arrives with the missing update is taken back when it lands', async () => {
    const { slidesRules } = await import('./rules')
    const room = new Y.Doc()
    createDeck(room, [{ layout: 'html', html: '<p>x</p>' }])
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    // 1つめ: 型のスライドを作り、題を書く（部屋にまだ届かない）。2つめ: そのスライドを HTML に替える（左が無く保留）。
    const id = addSlide(offline, { layout: 'content', slots: { title: [para('Kept') as never] } })
    slidesKv(offline).set(slideKey(id, 'l'), { layout: 'html' })
    expect(updates).toHaveLength(2)
    const rules = slidesRules(HTML_OPEN_LIMITS)
    const held = rules.check({
      update: updates[1]!,
      decoded: Y.decodeUpdate(updates[1]!),
      doc: room,
      source: 'person',
    } as never)
    expect(held).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(room, updates[1]!)
    Y.applyUpdate(room, updates[0]!)
    const after = rules.afterApply?.({
      update: updates[0]!,
      doc: room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: (held as { rule: string }).rule, rev: 2 }],
    } as never)
    expect(after?.resolved).toEqual([2])
    for (const u of after?.updates ?? []) Y.applyUpdate(room, u)
    expect(readAllSlides(room).some((s) => s.id === id && s.layout === 'html')).toBe(false)
  })
})

// M3 の戻し方（CHANGELOG・報告）: 版 4 で HTML のスライドが入った後に、前のコード（版 3。TJ-6 の本番）へ戻した時。
describe('M3 rollback: a deck with HTML slides when the room goes back to rules version 3', () => {
  test('a version 3 screen opens it with every slide; layout edits work; HTML writes are refused and change nothing', async () => {
    const { harness, ids, editor, connect, tuning } = await deckWithHtml()
    setDeckCss(harness.clients[0]!.doc, 'h1 { margin: 0 }')
    await harness.settle()
    // 前のコードへ戻す = 部屋の版が 3 になる（部屋は中身に版を持たない。版はコードの定数から）。
    ;(tuning as Record<string, unknown>).slidesRules = SLIDES_RULES.notes
    const b = await connect(editor, { rules: SLIDES_RULES.notes })
    expect(b.hello()).toMatchObject({ rulesVersion: SLIDES_RULES.notes, rulesOk: true, canEdit: true })
    expect(readAllSlides(b.doc).map((x) => x.layout)).toEqual(['content', 'html'])
    expect(readSlideHtml(b.doc, ids[1]!)).toBe('<h1>Big</h1><p>body</p>')
    expect(readDeckCss(b.doc)).toBe('h1 { margin: 0 }')
    // 型のスライドとノートは直せる。
    docModel.insert(slotRoot(b.doc, ids[0]!, 'notes' as never), 0, [para('Say hi') as never])
    addSlide(b.doc, { layout: 'section', slots: { title: [para('Two') as never] } })
    await harness.settle()
    expect(refused(b)).toEqual([])
    // HTML のソースは断る（中身は残る）。
    const before = Y.encodeStateAsUpdate(roomDoc(harness))
    slideHtmlText(b.doc, ids[1]!).insert(0, '!')
    await harness.settle()
    expect(refused(b)).toEqual(['slides.html-not-enabled'])
    expect(Y.encodeStateAsUpdate(roomDoc(harness))).toEqual(before)
    expect(readSlideHtml(roomDoc(harness), ids[1]!)).toBe('<h1>Big</h1><p>body</p>')
  })

  test('a screen still on the M3 bundle (version 4) is ahead of the room: it reads only and is not given edits', async () => {
    const { editor, connect, tuning } = await deckWithHtml()
    ;(tuning as Record<string, unknown>).slidesRules = SLIDES_RULES.notes
    const ahead = await connect(editor, { rules: SLIDES_RULES.html })
    expect(ahead.hello()).toMatchObject({ rulesVersion: SLIDES_RULES.notes, rulesOk: false, canEdit: false })
  })
})
