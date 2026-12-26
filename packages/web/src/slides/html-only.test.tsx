// TJ-12: 型のスライドをやめた後（決まりの版 5）の直す画面。型を選ぶ所が無く、足すのは見本だけ。移し替えたデッキの知らせは
// 1度だけ。変えられなかったデッキは、写しを HTML に変えて読むだけで見せる。版 4 の画面は今までどおり（slides.test.tsx）。
// 本物の部屋（移し替え・止める）は e2e/slides-html-only-real.spec.ts。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { parseMarkdown, textOf } from '@app/editor'
import { SLIDES_RULES } from '@app/shared'
import {
  createDeck,
  readAllSlides,
  readDeckCss,
  readSlideHtml,
  readSlotNodes,
  setDeckCss,
  STARTER_CSS,
  SLIDE_TEMPLATES,
  withLayoutCss,
} from '@app/slides'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import * as Y from 'yjs'
import { setLocale } from '@/i18n'
import { setContentOriginForTest } from '@/doc/diagram/render'
import { fakeRooms } from '@/doc/testing'
import { frameServer, info, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { convertedCopy, hasLiveLayoutSlides, htmlOnlyNewDeckBody, STARTER_CSS_HEAD, templateHtml } from './html-only'
import { frames, renderSlides, seedDeck } from './testing'

beforeEach(async () => {
  localStorage.clear()
  await setLocale('ja')
  setContentOriginForTest(null)
})
afterEach(() => {
  cleanup()
  setContentOriginForTest(undefined)
})

const md = (s: string) => parseMarkdown(s)
const HTML = '<section class="bp-l-title"><h1>売上の山</h1></section>'
const rail = () => screen.getByRole('listbox', { name: 'スライドの並び' })
const options = () => within(rail()).getAllByRole('option')

async function open(opts: { role?: 'owner' | 'viewer'; layout?: boolean; css?: string } = {}) {
  const role = opts.role ?? 'owner'
  const rooms = fakeRooms()
  const artifact =
    role === 'owner'
      ? info({ id: 'l1', kind: 'slides', title: '' })
      : withRole('viewer', { id: 'l1', kind: 'slides', title: '' })
  await renderSlides(frameServer({ artifact }), rooms.factory)
  const room = rooms.last
  const ids = await seedDeck(
    room,
    opts.layout
      ? [
          { layout: 'title', slots: { title: md('表紙の題'), subtitle: md('副題') }, notes: md('話すこと') },
          { layout: 'html', html: HTML },
        ]
      : [{ layout: 'html', html: HTML, notes: md('話すこと') }],
  )
  if (opts.css !== undefined) {
    const css = opts.css
    await act(async () => {
      room.doc.transact(() => setDeckCss(room.doc, css), 'remote')
    })
  }
  await room.connect(role, role === 'owner', SLIDES_RULES.html_only)
  await frames()
  return { rooms, room, ids }
}

async function openAddMenu() {
  await act(async () => {
    fireEvent.pointerDown(screen.getByRole('button', { name: 'スライドを足す' }), {
      button: 0,
      pointerType: 'mouse',
    })
  })
  await frames()
}

describe('templates and the converted copy (html-only.ts)', () => {
  test('a template carries the starter CSS only when the deck CSS has none', () => {
    const title = SLIDE_TEMPLATES.find((x) => x.name === 'title')!.html
    expect(templateHtml('title', STARTER_CSS)).toBe(title)
    expect(templateHtml('title', `${STARTER_CSS}\n.extra{}`)).toBe(title)
    const own = templateHtml('title', '.slide{color:red}')
    expect(own.startsWith('<style>\n/* Starter CSS.')).toBe(true)
    expect(own.endsWith(title)).toBe(true)
    expect(STARTER_CSS_HEAD.startsWith('/* Starter CSS.')).toBe(true)
  })

  test('a new deck after the switch is the title template with the starter CSS', () => {
    expect(htmlOnlyNewDeckBody()).toEqual({
      slides: [{ html: SLIDE_TEMPLATES.find((x) => x.name === 'title')!.html }],
      css: STARTER_CSS,
    })
  })

  test('the converted copy turns layout slides into HTML and leaves the room document as it was', () => {
    const doc = new Y.Doc()
    createDeck(doc, [
      { layout: 'title', slots: { title: md('表紙の題') }, notes: md('話すこと') },
      { layout: 'html', html: HTML },
    ])
    const before = Y.encodeStateAsUpdate(doc)
    expect(hasLiveLayoutSlides(doc)).toBe(true)
    const copy = convertedCopy(doc)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(hasLiveLayoutSlides(copy)).toBe(false)
    const slides = readAllSlides(copy)
    expect(slides.map((s) => s.layout)).toEqual(['html', 'html'])
    expect(readSlideHtml(copy, slides[0]!.id)).toContain('表紙の題')
    expect(readSlotNodes(copy, slides[0]!.id, 'title')).toEqual([])
    expect(readSlotNodes(copy, slides[0]!.id, 'notes').map(textOf).join('')).toBe('話すこと')
    expect(readDeckCss(copy)).toBe(withLayoutCss(''))
    // HTML だけのデッキは、そのままの写し（CSS も足さない）。
    const html = new Y.Doc()
    createDeck(html, [{ layout: 'html', html: HTML }])
    expect(readDeckCss(convertedCopy(html))).toBe('')
  })
})

describe('the edit screen after the switch (rules 5)', () => {
  test('no layout menu and no layout items: adding offers the templates, and a template is added after the slide', async () => {
    const { room } = await open({ css: STARTER_CSS })
    expect(screen.queryByRole('button', { name: /^レイアウト/ })).toBeNull()
    await openAddMenu()
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('足すスライドの見本')).toBeTruthy()
    const items = within(menu)
      .getAllByRole('menuitem')
      .map((el) => el.textContent)
    expect(items).toEqual(['表紙', '区切り', '箇条書き', '2段', '画像と文', '数字', 'グラフ', '表', '引用', '年表', '白紙'])
    expect(screen.queryByTestId('slides-add-html')).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByTestId('slides-add-template-kpi'))
    })
    await frames()
    const all = readAllSlides(room.doc)
    expect(all.map((s) => s.layout)).toEqual(['html', 'html'])
    // デッキに土台の CSS があるので、見本のソースそのまま。
    expect(readSlideHtml(room.doc, all[1]!.id)).toBe(SLIDE_TEMPLATES.find((x) => x.name === 'kpi')!.html)
    expect(options()).toHaveLength(2)
    expect(unnamedButtons()).toEqual([])
  })

  test('a template added to a deck without the starter CSS carries it in the slide; the deck CSS is not changed', async () => {
    const css = withLayoutCss('')
    const { room } = await open({ css })
    await openAddMenu()
    await act(async () => {
      fireEvent.click(screen.getByTestId('slides-add-template-bullets'))
    })
    await frames()
    const added = readAllSlides(room.doc)[1]!
    expect(readSlideHtml(room.doc, added.id).startsWith('<style>\n/* Starter CSS.')).toBe(true)
    expect(readDeckCss(room.doc)).toBe(css)
  })

  test('an empty deck adds the title template', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: info({ id: 'l1', kind: 'slides', title: '' }) }), rooms.factory)
    await rooms.last.connect('owner', true, SLIDES_RULES.html_only)
    await frames()
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('slides-empty')).getByRole('button', { name: 'スライドを足す' }))
    })
    await frames()
    const all = readAllSlides(rooms.last.doc)
    expect(all.map((s) => s.layout)).toEqual(['html'])
    expect(readSlideHtml(rooms.last.doc, all[0]!.id)).toContain('<style>')
  })

  test('a converted deck tells the editor once (this browser); a deck made in HTML does not', async () => {
    await open({ css: withLayoutCss('') })
    const notice = screen.getByTestId('slides-converted')
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain('このデッキは、HTML のスライドに変わりました。')
    expect(notice.textContent).toContain('版の履歴')
    await act(async () => {
      fireEvent.click(within(notice).getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByTestId('slides-converted')).toBeNull()
    cleanup()
    await open({ css: withLayoutCss('') })
    expect(screen.queryByTestId('slides-converted')).toBeNull()
    cleanup()
    localStorage.removeItem('bp.slides.converted.u-me.l1')
    await open({ css: STARTER_CSS })
    expect(screen.queryByTestId('slides-converted')).toBeNull()
  })

  test('a viewer of a converted deck is not told', async () => {
    await open({ role: 'viewer', css: withLayoutCss('') })
    expect(screen.queryByTestId('slides-converted')).toBeNull()
  })

  test('a deck that could not be converted opens read-only as HTML; the room document is not changed', async () => {
    const { room } = await open({ layout: true })
    const before = Y.encodeStateAsUpdate(room.doc)
    expect(screen.getByText(/HTML のスライドに変えられなかったので、読むだけで開いています/)).toBeTruthy()
    expect(screen.queryByRole('toolbar', { name: 'スライドの道具' })).toBeNull()
    expect(options().map((o) => o.getAttribute('aria-label'))).toEqual(['1 枚め、HTML: 表紙の題', '2 枚め、HTML: 売上の山'])
    expect(screen.getByText('読むだけで開いています。')).toBeTruthy()
    expect(screen.queryByTestId('slides-converted')).toBeNull()
    expect(Y.encodeStateAsUpdate(room.doc)).toEqual(before)
    expect(readAllSlides(room.doc).map((s) => s.layout)).toEqual(['title', 'html'])
  })

  test('the same layout deck under rules 4 stays editable with the layout tools', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: info({ id: 'l1', kind: 'slides', title: '' }) }), rooms.factory)
    await seedDeck(rooms.last, [{ layout: 'title', slots: { title: md('表紙の題') } }])
    await rooms.last.connect('owner', true, SLIDES_RULES.html)
    await frames()
    expect(screen.getByRole('toolbar', { name: 'スライドの道具' })).toBeTruthy()
    expect(screen.queryByText(/変えられなかった/)).toBeNull()
    expect(screen.getByRole('button', { name: /^レイアウト/ })).toBeTruthy()
  })
})
