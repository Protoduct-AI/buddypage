// TG-1: HTML のスライド・テーマ・テーマを通した型の表（SPEC_slides_ext_v01 5.1〜5.3、5.5）。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { checkDeck } from '../src/check'
import { fitSlot } from '../src/fit'
import { DECK_CSS_KEY, htmlRootName, readDeckCss, readSlideHtml, setDeckCss, setSlideHtml } from '../src/html'
import { LAYOUT_NAMES, LAYOUTS, layoutFor } from '../src/layouts'
import { readSlotMarkdown } from '../src/markdown'
import {
  checkTheme,
  contrastRatio,
  DECK_KEY,
  DEFAULT_THEME,
  deckKv,
  describeThemeProblem,
  formatRatio,
  readTheme,
  type Theme,
  themePatchOf,
  themeVars,
  writeTheme,
} from '../src/theme'
import {
  addSlide,
  checkSlideEntry,
  createDeck,
  deleteSlide,
  duplicateSlide,
  moveSlide,
  orphanHtml,
  readAllSlides,
  readSlides,
  setLayout,
  setSlotNodes,
  SlidesError,
  slideKey,
  slidesKv,
} from '../src/yjs'
import rules2 from './helpers/layouts-rules2.json'

describe('layoutFor (the layout table through the theme)', () => {
  test('the default theme gives exactly the table of rules version 2 (main 0490fc6f)', () => {
    expect(JSON.parse(JSON.stringify(LAYOUTS))).toEqual(rules2)
    for (const name of LAYOUT_NAMES) {
      expect(layoutFor(name)).toBe(LAYOUTS[name])
      expect(JSON.parse(JSON.stringify(layoutFor(name, DEFAULT_THEME)))).toEqual(
        (rules2 as Record<string, unknown>)[name],
      )
    }
  })

  test('space moves the margins; scale changes the font size steps', () => {
    const roomy = layoutFor('content', { ...DEFAULT_THEME, space: 'roomy' })
    expect(roomy.slots[0]!.box).toEqual({ x: 96, y: 72, w: 1088, h: 104 })
    expect(roomy.slots[1]!.box).toEqual({ x: 96, y: 200, w: 1088, h: 448 })
    const compact = layoutFor('two_column', { ...DEFAULT_THEME, space: 'compact' })
    expect(compact.slots[1]!.box.x).toBe(48)
    expect(compact.slots[2]!.box.x + compact.slots[2]!.box.w).toBe(1280 - 48)
    const large = layoutFor('content', { ...DEFAULT_THEME, fonts: { ...DEFAULT_THEME.fonts, scale: 'large' } })
    expect(large.slots[1]!.fontSizes).toEqual([32, 27, 23])
    const small = layoutFor('title', { ...DEFAULT_THEME, fonts: { ...DEFAULT_THEME.fonts, scale: 'small' } })
    expect(small.slots[0]!.fontSizes).toEqual([56, 49, 42])
  })

  test('every box stays on the 1280 x 720 canvas for every space and scale', () => {
    for (const space of ['compact', 'normal', 'roomy'] as const)
      for (const scale of ['small', 'normal', 'large'] as const)
        for (const name of LAYOUT_NAMES)
          for (const s of layoutFor(name, { ...DEFAULT_THEME, space, fonts: { ...DEFAULT_THEME.fonts, scale } })
            .slots) {
            expect(s.box.x).toBeGreaterThanOrEqual(0)
            expect(s.box.y).toBeGreaterThanOrEqual(0)
            expect(s.box.x + s.box.w).toBeLessThanOrEqual(1280)
            expect(s.box.y + s.box.h).toBeLessThanOrEqual(720)
            expect(s.box.w).toBeGreaterThan(0)
            expect(s.box.h).toBeGreaterThan(0)
          }
  })

  test('the html layout has no slots', () => {
    expect(layoutFor('html').slots).toEqual([])
  })

  test('the overflow estimate uses the same table (a large scale overflows sooner)', () => {
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [{ layout: 'content' }])
    const nodes = readSlotMarkdown('text', Array.from({ length: 12 }, (_, i) => `- 行 ${i}`).join('\n')).nodes
    setSlotNodes(doc, id!, 'body', nodes)
    const normal = fitSlot('content', 'body', nodes)!
    const large = fitSlot('content', 'body', nodes, {
      ...DEFAULT_THEME,
      fonts: { ...DEFAULT_THEME.fonts, scale: 'large' },
    })!
    expect([28, 24, 20]).toContain(normal.fontSize)
    expect([32, 27, 23]).toContain(large.fontSize)
    expect(large.boxHeight).toBe(normal.boxHeight)
    const roomy = fitSlot('content', 'body', nodes, { ...DEFAULT_THEME, space: 'roomy' })!
    expect(roomy.boxHeight).toBe(448)
  })
})

describe('contrast (WCAG 2.2)', () => {
  test('known ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5)
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5)
    expect(formatRatio(contrastRatio('#777777', '#ffffff'))).toBe('4.4')
  })

  test('the default theme passes', () => {
    expect(checkTheme({}).ok).toBe(true)
  })
})

describe('checkTheme', () => {
  const colors = { bg: '#101820', text: '#f2f2f2', muted: '#b0b8c0', accent: '#ffb000', onAccent: '#101820' }

  test('a dark theme with enough contrast is taken; colors are lowercased', () => {
    const r = checkTheme({ colors: { ...colors, bg: '#101820'.toUpperCase() } })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.theme.colors.bg).toBe('#101820')
  })

  test('low contrast pairs are refused with the pair, the ratio and what is needed', () => {
    const r = checkTheme({ colors: { ...colors, muted: '#404850', onAccent: '#ffffff' } })
    expect(r.ok).toBe(false)
    if (r.ok) return
    const pairs = r.problems.map((p) => (p.reason === 'contrast' ? `${p.fg}/${p.bg}/${p.min}` : p.reason))
    expect(pairs).toEqual(['muted/bg/4.5', 'onAccent/accent/4.5'])
    expect(describeThemeProblem(r.problems[0]!)).toMatch(
      /^muted on bg has a contrast ratio of \d+\.\d:1; it needs at least 4.5:1$/,
    )
  })

  test('the accent needs 3:1 on the background', () => {
    const r = checkTheme({ colors: { ...colors, accent: '#202830', onAccent: '#ffffff' } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems.some((p) => p.reason === 'contrast' && p.fg === 'accent' && p.min === 3)).toBe(true)
  })

  test('unknown keys, unknown values and bad colors are refused', () => {
    for (const bad of [
      { font: 'x' },
      { colors: { ...colors, bg: 'red' } },
      { colors: { ...colors, bg: '#fff' } },
      { colors: { ...colors, extra: '#000000' } },
      { colors: { bg: '#ffffff' } },
      { fonts: { heading: 'serif', body: 'sans', weight: 700, scale: 'normal' } },
      { fonts: { heading: 'sans', body: 'sans', weight: 600, scale: 'normal' } },
      { space: 'huge' },
      { radius: 12 },
      [],
      'x',
      null,
    ]) {
      expect(checkTheme(bad).ok).toBe(false)
    }
  })

  test('a patch is laid over the current theme; null puts a key back to the default', () => {
    const base: Theme = { ...DEFAULT_THEME, space: 'roomy', radius: 'none' }
    const r = checkTheme({ radius: null, space: 'compact' }, base)
    expect(r.ok && r.theme.radius).toBe('round')
    expect(r.ok && r.theme.space).toBe('compact')
  })
})

describe('theme in the deck', () => {
  test('write only the changed keys; a default value removes the key; read falls back on bad values', () => {
    const doc = new Y.Doc()
    const r = checkTheme({ space: 'roomy', radius: 'soft' })
    if (!r.ok) throw new Error('theme')
    writeTheme(doc, r.theme, ['space', 'radius'])
    expect(deckKv(doc).get('space')).toBe('roomy')
    expect(themePatchOf(doc)).toEqual({ space: 'roomy', radius: 'soft' })
    writeTheme(doc, { ...r.theme, radius: 'round' }, ['radius'])
    expect(deckKv(doc).has('radius')).toBe(false)
    // 壊れた値・比の足りない色は既定で描く
    deckKv(doc).set('fonts', { heading: 'serif' })
    deckKv(doc).set('colors', {
      bg: '#ffffff',
      text: '#eeeeee',
      muted: '#666666',
      accent: '#000000',
      onAccent: '#ffffff',
    })
    const t = readTheme(doc)
    expect(t.fonts).toEqual(DEFAULT_THEME.fonts)
    expect(t.colors).toEqual(DEFAULT_THEME.colors)
    expect(t.space).toBe('roomy')
  })

  test('two people changing colors and fonts at the same time keep both', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const c = checkTheme({
      colors: { bg: '#101820', text: '#f2f2f2', muted: '#b0b8c0', accent: '#ffb000', onAccent: '#101820' },
    })
    const f = checkTheme({ fonts: { heading: 'mono', body: 'sans', weight: 800, scale: 'large' } })
    if (!c.ok || !f.ok) throw new Error('theme')
    writeTheme(a, c.theme, ['colors'])
    writeTheme(b, f.theme, ['fonts'])
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(readTheme(a)).toEqual(readTheme(b))
    expect(readTheme(a).colors.bg).toBe('#101820')
    expect(readTheme(a).fonts.heading).toBe('mono')
  })

  test('CSS variables for HTML slides come only from checked values', () => {
    const v = themeVars(DEFAULT_THEME)
    expect(v).toMatchObject({
      '--bp-bg': '#ffffff',
      '--bp-space': '64px',
      '--bp-radius': '24px',
      '--bp-heading-weight': '700',
      '--bp-heading-font': 'var(--bp-font-sans)',
    })
    expect(
      themeVars({ ...DEFAULT_THEME, fonts: { ...DEFAULT_THEME.fonts, heading: 'mono' } })['--bp-heading-font'],
    ).toBe('var(--bp-font-mono)')
    const broken = { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors, bg: 'red;}body{x:y' } } as Theme
    expect(themeVars(broken)['--bp-bg']).toBe('#000000')
  })
})

describe('HTML slides in the deck', () => {
  test('add, read, duplicate and delete; typed callers do not see them', () => {
    const doc = new Y.Doc()
    const [a, h] = createDeck(doc, [{ layout: 'title' }, { layout: 'html', html: '<h1>題</h1>' }])
    expect(readAllSlides(doc).map((s) => [s.id, s.layout, s.number])).toEqual([
      [a, 'title', 1],
      [h, 'html', 2],
    ])
    expect(readSlides(doc).map((s) => s.id)).toEqual([a])
    expect(readSlideHtml(doc, h!)).toBe('<h1>題</h1>')
    const d = duplicateSlide(doc, h!)
    expect(readSlideHtml(doc, d)).toBe('<h1>題</h1>')
    expect(readAllSlides(doc).map((s) => s.id)).toEqual([a, h, d])
    deleteSlide(doc, h!)
    expect(readSlideHtml(doc, h!)).toBe('')
    expect(doc.share.has(htmlRootName(h!))).toBe(true)
    expect(readAllSlides(doc).map((s) => s.id)).toEqual([a, d])
  })

  test('an HTML slide takes no slots; a typed slide and an HTML slide cannot change into each other', () => {
    const doc = new Y.Doc()
    expect(() => addSlide(doc, { layout: 'html', html: 'x', slots: {} } as never)).toThrow(SlidesError)
    const h = addSlide(doc, { layout: 'html', html: '<p>x</p>' })
    expect(() => setLayout(doc, h, 'content')).toThrow(/cannot change/)
    const t = addSlide(doc, { layout: 'content' })
    expect(() => setLayout(doc, t, 'html' as never)).toThrow(SlidesError)
  })

  test('the slide count limit counts HTML slides', () => {
    const doc = new Y.Doc()
    createDeck(
      doc,
      Array.from({ length: 200 }, () => ({ layout: 'html' as const, html: '' })),
    )
    expect(() => addSlide(doc, { layout: 'content' })).toThrow(/at most 200/)
  })

  test('typing into the source of a slide that someone deletes at the same time leaves an orphan the room clears', () => {
    const a = new Y.Doc()
    const h = addSlide(a, { layout: 'html', html: '<p>x</p>' })
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    deleteSlide(a, h)
    setSlideHtml(b, h, '<p>x と 打った</p>')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    expect(orphanHtml(a)).toEqual([h])
  })

  test('setSlideHtml keeps the common prefix and suffix (a concurrent edit elsewhere survives)', () => {
    const a = new Y.Doc()
    const h = addSlide(a, { layout: 'html', html: '<h1>題</h1><p>本文</p>' })
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    setSlideHtml(a, h, '<h1>新しい題</h1><p>本文</p>')
    const t = b.getText(htmlRootName(h))
    t.insert(t.toString().indexOf('本文') + 2, '！')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    expect(readSlideHtml(a, h)).toBe('<h1>新しい題</h1><p>本文！</p>')
  })
})

describe('checkDeck and the slide entry check by rules version', () => {
  const htmlDeck = () => {
    const doc = new Y.Doc()
    createDeck(doc, [{ layout: 'content' }, { layout: 'html', html: '<h1>題</h1>' }])
    setDeckCss(doc, 'h1{color:var(--bp-accent)}')
    const r = checkTheme({ space: 'roomy' })
    if (r.ok) writeTheme(doc, r.theme, ['space'])
    return doc
  }

  test('rules version 2 reports the HTML type and the new roots; version 3 takes them', () => {
    const doc = htmlDeck()
    const v2 = checkDeck(doc).map((p) => p.detail)
    expect(v2.some((d) => d.includes('bad layout'))).toBe(true)
    expect(v2.some((d) => d.startsWith('deck:css'))).toBe(true)
    expect(v2.some((d) => d.startsWith('deck belongs'))).toBe(true)
    expect(checkDeck(doc, { html: true })).toEqual([])
    const id = readAllSlides(doc)[1]!.id
    expect(checkSlideEntry(slideKey(id, 'l'), { layout: 'html' })).toBe('bad layout')
    expect(checkSlideEntry(slideKey(id, 'l'), { layout: 'html' }, { html: true })).toBeNull()
  })

  test('version 3: too large sources, a source on a typed slide, bad theme entries and low contrast are reported', () => {
    const doc = htmlDeck()
    const [typed, html] = readAllSlides(doc)
    setSlideHtml(doc, html!.id, `<p>${'あ'.repeat(90_000)}</p>`)
    setSlideHtml(doc, typed!.id, '<p>迷子</p>')
    setDeckCss(doc, `/*${'x'.repeat(70_000)}*/`)
    deckKv(doc).set('font', 'x')
    deckKv(doc).set('colors', {
      bg: '#ffffff',
      text: '#cccccc',
      muted: '#666666',
      accent: '#000000',
      onAccent: '#ffffff',
    })
    const details = checkDeck(doc, { html: true }).map((p) => `${p.reason}: ${p.detail}`)
    expect(details.some((d) => /^html: slide .*the source is \d+ bytes; the limit is 262144$/.test(d))).toBe(true)
    expect(details.some((d) => d.includes('is not an HTML slide'))).toBe(true)
    expect(details.some((d) => d.includes('the deck CSS is'))).toBe(true)
    expect(details.some((d) => d.includes('unknown deck key'))).toBe(true)
    expect(details.some((d) => d.includes('text on bg has a contrast ratio'))).toBe(true)
    void DECK_KEY
    void DECK_CSS_KEY
    expect(readDeckCss(doc).length).toBe(70_004)
  })
})

/**
 * S8 の「落ちるテスト」の持ち方の部分（SPEC_slides_ext_v01 5.5。TG-1 の最初）: 前の版の画面がする操作（型のスライドだけを
 * 知る操作: 足す・動かす・型を替える・消す・複製する・欄を書く）は、知らない型の行（HTML のスライド）と新しい根
 * （`html:<ID>`・`deck`・`deck:css`）を、1つも消さない・書き換えない。部屋の門（古い画面を閉じる）は
 * packages/api/src/slides/room-slides-gate.test.ts。
 */
describe('screens on rules version 2 do not remove what they do not know', () => {
  test('every typed operation leaves the HTML rows and the new roots as they were', () => {
    const doc = new Y.Doc()
    const [t1, h, t2] = createDeck(
      doc,
      [{ layout: 'title' }, { layout: 'html', html: '<h1>題</h1><p>本文</p>' }, { layout: 'content' }],
      {},
    )
    setDeckCss(doc, 'p{color:red}')
    const r = checkTheme({ radius: 'none' })
    if (r.ok) writeTheme(doc, r.theme, ['radius'])
    const snapshot = () => ({
      l: slidesKv(doc).get(slideKey(h!, 'l')),
      o: slidesKv(doc).get(slideKey(h!, 'o')),
      html: readSlideHtml(doc, h!),
      css: readDeckCss(doc),
      deck: deckKv(doc).get('radius'),
    })
    const before = snapshot()
    // 前の版の画面の操作（型のスライドの口だけ）
    const t3 = addSlide(doc, { layout: 'two_column' })
    moveSlide(doc, t3, null)
    moveSlide(doc, t1!, t2!)
    setLayout(doc, t2!, 'image_left')
    setSlotNodes(doc, t2!, 'title', readSlotMarkdown('line', '題').nodes)
    duplicateSlide(doc, t2!)
    deleteSlide(doc, t3)
    // 並びの印の詰め直し（画面は、知っている型のスライドだけを動かす）
    for (const s of readSlides(doc))
      moveSlide(doc, s.id, readSlides(doc).at(-1)!.id === s.id ? null : readSlides(doc).at(-1)!.id)
    expect(snapshot()).toEqual(before)
    expect(readAllSlides(doc).some((s) => s.id === h)).toBe(true)
  })
})

describe('TG-1 review 1 (slides)', () => {
  test('replaceText keeps surrogate pairs whole, seen through Y.Text on another screen', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    a.on('update', (u: Uint8Array) => Y.applyUpdate(b, u))
    const id = createDeck(a, [{ layout: 'html', html: '<p>😀</p>' }])[0]!
    setSlideHtml(a, id, '<p>😁</p>')
    expect(readSlideHtml(a, id)).toBe('<p>😁</p>')
    expect(readSlideHtml(b, id)).toBe('<p>😁</p>')
    setDeckCss(a, 'a{content:"😀"}')
    setDeckCss(a, 'a{content:"😁"}')
    expect(readDeckCss(b)).toBe('a{content:"😁"}')
  })

  test('checkDeck (rules 3) refuses roots that are not plain text, and a deck that is not an array', () => {
    const base = () => {
      const doc = new Y.Doc()
      const id = createDeck(doc, [{ layout: 'html', html: '<p>x</p>' }])[0]!
      return { doc, id }
    }
    const probs = (doc: Y.Doc) => checkDeck(doc, { html: true }).map((p) => p.reason)
    let { doc, id } = base()
    doc.getText(htmlRootName(id)).insertEmbed(0, { big: 'x'.repeat(300_000) })
    expect(probs(doc)).toContain('html')
    ;({ doc, id } = base())
    doc.getText(htmlRootName(id)).format(0, 1, { bold: true })
    expect(probs(doc)).toContain('html')
    // マップのキーは Y.Map でしか作れないので、別の根で見る
    const m = new Y.Doc()
    createDeck(m, [{ layout: 'html', html: '' }])
    m.getMap(DECK_CSS_KEY).set('a', 1)
    expect(probs(m)).toContain('html')
    const d = new Y.Doc()
    d.getMap(DECK_KEY).set('colors', 1)
    expect(probs(d)).toContain('theme')
    const e = new Y.Doc()
    e.getText(DECK_CSS_KEY).insertEmbed(0, { a: 1 })
    expect(probs(e)).toContain('html')
  })

  test('replacing a pair that shares its high half keeps both halves (😀 D83D DE00 → 🨀 D83E DE00)', () => {
    const doc = new Y.Doc()
    const id = createDeck(doc, [{ layout: 'html', html: 'a😀b' }])[0]!
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    setSlideHtml(doc, id, 'a🨀b')
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    expect(readSlideHtml(doc, id)).toBe('a🨀b')
    expect(readSlideHtml(other, id)).toBe('a🨀b')
    setSlideHtml(doc, id, 'a😀b')
    expect(readSlideHtml(doc, id)).toBe('a😀b')
  })

  test('checkDeck: a key set and then removed (through an update) does not lock the deck; a live key is refused', () => {
    const probs = (doc: Y.Doc) => checkDeck(doc, { html: true }).map((p) => p.reason)
    for (const [root, reason] of [
      [DECK_CSS_KEY, 'html'],
      [DECK_KEY, 'theme'],
    ] as const) {
      const c = new Y.Doc()
      createDeck(c, [{ layout: 'html', html: '<p>x</p>' }])
      c.getMap(root).set('a', 1)
      c.getMap(root).delete('a')
      const t = new Y.Doc()
      Y.applyUpdate(t, Y.encodeStateAsUpdate(c))
      expect(probs(t)).toEqual([])
      const live = new Y.Doc()
      createDeck(live, [{ layout: 'html', html: '<p>x</p>' }])
      live.getMap(root).set('a', 1)
      const u = new Y.Doc()
      Y.applyUpdate(u, Y.encodeStateAsUpdate(live))
      expect(probs(u)).toContain(reason)
    }
  })

  test('contrast boundary: #777777 on white is below 4.5:1, #767676 passes; 3-digit colors are refused', () => {
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5)
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(checkTheme({ colors: { ...DEFAULT_THEME.colors, muted: '#777777' } }).ok).toBe(false)
    expect(checkTheme({ colors: { ...DEFAULT_THEME.colors, muted: '#767676' } }).ok).toBe(true)
    expect(checkTheme({ colors: { ...DEFAULT_THEME.colors, bg: '#fff' } }).ok).toBe(false)
  })

  test('layoutFor ignores unchecked theme values', () => {
    const bad = { space: '__proto__', fonts: { scale: 'constructor' } } as unknown as Theme
    expect(JSON.parse(JSON.stringify(layoutFor('content', bad)))).toEqual(JSON.parse(JSON.stringify(LAYOUTS.content)))
  })
})
