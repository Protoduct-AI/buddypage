// TL-5: スライドを見せる画面（presenter.tsx）、1枚の絵（picture.tsx）、公開リンクの並び（public.ts）、直す画面の「発表する」。
// 全画面と本物の部屋・公開リンクの通しは、e2e/slides-present.spec.ts で見る。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { type DocNode, parseMarkdown } from '@app/editor'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import * as Y from 'yjs'
import { createDeck, setLayout, setSlotNodes } from '@app/slides'
import { setLocale } from '@/i18n'
import { fakeRooms } from '@/doc/testing'
import { frameServer, info, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { SlideThumb } from '../canvas'
import { outsideHref } from '../render'
import { frames, renderSlides, seedDeck } from '../testing'
import { liveSlides } from './live'
import { oneLine, type PictureSlide, pictureSlots, SlidePicture } from './picture'
import { LeaveConfirm, leaveTarget } from './leave'
import { Presenter } from './presenter'
import { publicSlides } from './public'
import { publicImageSource } from '@/shell/public'

beforeEach(() => setLocale('ja'))
afterEach(() => cleanup())

const md = (s: string) => parseMarkdown(s) as DocNode[]
const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const slideOf = (layout: string, slots: Record<string, DocNode[]>, key = layout): PictureSlide => ({
  key,
  layout,
  slots: new Map(Object.entries(slots)),
})
const noImages = () => null

async function key(el: Element, k: string, init: Partial<KeyboardEventInit> = {}) {
  await act(async () => {
    fireEvent.keyDown(el, { key: k, ...init })
  })
}

describe('one slide picture', () => {
  test('a title with two paragraphs is drawn on one line (the room does not count paragraphs)', () => {
    expect(oneLine([para('前半'), para('後半')])).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '前半' },
          { type: 'text', text: ' ' },
          { type: 'text', text: '後半' },
        ],
      },
    ])
    const one = [para('一つ')]
    expect(oneLine(one)).toBe(one)
    const slots = pictureSlots(slideOf('content', { title: [para('A'), para('B')], body: md('本文') }))
    expect(slots.map((s) => s.place.slot)).toEqual(['title', 'body'])
    expect(slots[0]!.nodes).toHaveLength(1)
  })

  test('draws only the slots the layout shows; an unknown layout draws an empty paper', () => {
    render(
      <SlidePicture
        slide={slideOf('content', { title: [para('題')], body: [para('本文')], body2: [para('SECRET')] })}
        width={640}
        imageSrc={noImages}
      />,
    )
    const pic = screen.getByTestId('slide-picture')
    expect(pic.getAttribute('aria-hidden')).toBe('true')
    expect(pic.textContent).toContain('題')
    expect(pic.textContent).not.toContain('SECRET')
    cleanup()
    render(<SlidePicture slide={slideOf('nope', { title: [para('x')] })} width={640} imageSrc={noImages} />)
    expect(screen.getByTestId('slide-picture').textContent).toBe('')
  })

  test('the same boxes, sizes and text as the edit screen’s picture (SlideThumb) for the same content', () => {
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [
      { layout: 'image_right', slots: { title: md('同じ絵'), body: md('- 一つめ\n- **二つめ**'), image: [] } },
    ])
    const slide = liveSlides(doc)[0]!
    // 縮めた絵は、1280×720 で組んで変形で縮める（TL-6a の B1）。中の箱は、見せる画面の 1280 の幅の絵と同じ。
    render(
      <div data-testid="picture">
        <SlidePicture slide={slide} width={1280} imageSrc={noImages} />
      </div>,
    )
    const boxes = (sel: string) =>
      [...screen.getByTestId(sel).querySelectorAll<HTMLElement>('.slide-box')].map((b) => [
        b.getAttribute('style'),
        b.innerHTML,
      ])
    const full = boxes('picture')
    cleanup()
    for (const width of [168, 640, 1280]) {
      render(
        <div data-testid="thumb">
          <SlideThumb doc={doc} slide={{ id: id!, layout: 'image_right' }} artifactId="l1" width={width} />
        </div>,
      )
      expect(boxes('thumb')).toEqual(full)
      const outer = screen.getByTestId('thumb').firstElementChild as HTMLElement
      expect(outer.style.width).toBe(`${width}px`)
      expect(outer.style.height).toBe(`${(width * 720) / 1280}px`)
      const sheet = outer.firstElementChild as HTMLElement
      expect(sheet.style.transform).toBe(`scale(${width / 1280})`)
      expect(sheet.style.width).toBe('1280px')
      cleanup()
    }
    doc.destroy()
  })

  test('an image uses the given route; without one, or when it fails to load, it shows the alt text', async () => {
    const id = 'a'.repeat(32)
    // 公開リンクの画像は、答えの署名の道（T2b-8。shell/public の publicImageSource）。
    const signed = '/s/~/f/v1.0a1b2c3d.AAAA.BBBB'
    const images = publicImageSource(
      {
        title: null,
        kind: 'slides',
        content: { type: 'slides', slides: [] },
        files: { [id]: signed },
        filesExpireAt: null,
        savedAt: '2026-11-24T07:40:00.000Z',
        expiresAt: null,
        notice: 'unverified_user_content',
      },
      { form: 'hash', token: 'tok_1' },
    )
    expect(images(id.toUpperCase())).toBe(signed)
    expect(images('not-an-id')).toBeNull()
    const image = [{ type: 'image', attrs: { attachment: id, alt: '図' } }] as DocNode[]
    const asked: string[] = []
    const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
    render(
      <SlidePicture
        slide={slideOf('image_left', { image })}
        width={640}
        imageSrc={(a) => {
          asked.push(a)
          return GIF
        }}
      />,
    )
    expect(asked[0]).toBe(id)
    const img = screen.getByTestId('slide-picture').querySelector('img')
    if (img) {
      expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
      await act(async () => {
        fireEvent.error(img)
      })
    }
    expect(screen.getByTestId('slide-picture').textContent).toBe('［画像: 図］')
    cleanup()
    render(<SlidePicture slide={slideOf('image_left', { image })} width={640} imageSrc={noImages} />)
    expect(screen.getByTestId('slide-picture').textContent).toBe('［画像: 図］')
  })
})

describe('the public answer as slides', () => {
  test('keeps the order and the slots; skips items of the wrong shape', () => {
    const slides = publicSlides([
      { layout: 'title', slots: [{ name: 'title', nodes: [para('表紙')] }] },
      null,
      { layout: 'content' },
      'x',
      {
        layout: 'content',
        slots: [
          { name: 'body', nodes: [para('本文')] },
          { name: 3, nodes: [] },
        ],
      },
    ])
    expect(slides.map((s) => [s.layout, [...s.slots.keys()]])).toEqual([
      ['title', ['title']],
      ['content', ['body']],
    ])
    expect(publicSlides({})).toEqual([])
  })
})

describe('the presenter', () => {
  const deck = [
    slideOf('title', { title: [para('表紙')] }, 'a'),
    slideOf('content', { title: [para('二枚め')], body: [para('本文')] }, 'b'),
    slideOf('section', { title: [para('区切り')] }, 'c'),
  ]
  function open(start = 0, slides = deck) {
    const closed: number[] = []
    const opener = document.createElement('button')
    opener.textContent = 'opener'
    document.body.append(opener)
    opener.focus()
    const view = render(
      <Presenter slides={slides} start={start} title="発表の試し" imageSrc={noImages} onClose={() => closed.push(1)} />,
    )
    const board = screen.getByRole('dialog', { name: '発表の試し の発表' })
    return { closed, opener, board, view }
  }
  const count = () => screen.getByTestId('slides-present-count').textContent
  const live = () => screen.getByTestId('slides-present-live').textContent

  test('opens as a modal dialog with focus inside, a count, and named buttons', () => {
    const { board } = open()
    expect(board.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement === board).toBe(true)
    expect(count()).toBe('1 / 3')
    expect(live()).toBe('1 / 3。1 枚め: 表紙')
    expect(unnamedButtons(board)).toEqual([])
    expect(within(board).getByRole('button', { name: '前のスライド' }).hasAttribute('disabled')).toBe(true)
  })

  test('→, Space, PageDown and Enter go forward; ←, Shift+Space, PageUp and Backspace go back; Home and End jump', async () => {
    const { board } = open()
    await key(board, 'ArrowRight')
    expect(count()).toBe('2 / 3')
    await key(board, ' ')
    expect(count()).toBe('3 / 3')
    await key(board, ' ', { shiftKey: true })
    expect(count()).toBe('2 / 3')
    await key(board, 'ArrowLeft')
    expect(count()).toBe('1 / 3')
    await key(board, 'ArrowLeft')
    expect(count()).toBe('1 / 3')
    await key(board, 'PageDown')
    await key(board, 'Enter')
    expect(count()).toBe('3 / 3')
    await key(board, 'Backspace')
    await key(board, 'PageUp')
    expect(count()).toBe('1 / 3')
    await key(board, 'End')
    expect(count()).toBe('3 / 3')
    await key(board, 'Home')
    expect(count()).toBe('1 / 3')
    // ほかのキー・修飾キーつきは、受けない。
    await key(board, 'ArrowRight', { ctrlKey: true })
    expect(count()).toBe('1 / 3')
  })

  test('past the last slide comes the end screen; Esc closes and focus goes back to where it was', async () => {
    const { board, closed, opener, view } = open(2)
    expect(count()).toBe('3 / 3')
    await key(board, 'ArrowRight')
    expect(screen.getByTestId('slides-present-end').textContent).toContain('スライドの終わりです')
    expect(live()).toBe('スライドの終わりです')
    expect(within(board).getByRole('button', { name: '次のスライド' }).hasAttribute('disabled')).toBe(true)
    await key(board, 'ArrowRight')
    expect(screen.getByTestId('slides-present-end')).toBeTruthy()
    await key(board, 'ArrowLeft')
    expect(count()).toBe('3 / 3')
    await key(board, 'Escape')
    expect(closed).toEqual([1])
    view.unmount()
    // 全画面を解いた後に戻す（解くのは待ち）ので、少し待つ。比べるのは真偽だけ（落ちた時に、要素の全部を書き出さない）。
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 50))
    })
    expect(document.activeElement === opener).toBe(true)
    opener.remove()
  })

  test('clicking the slide goes forward; the buttons work; Tab stays inside', async () => {
    const { board, closed } = open()
    await act(async () => {
      fireEvent.click(board.querySelector('.slides-present-hit')!)
    })
    expect(count()).toBe('2 / 3')
    await act(async () => {
      fireEvent.click(within(board).getByRole('button', { name: '前のスライド' }))
    })
    expect(count()).toBe('1 / 3')
    const close = within(board).getByRole('button', { name: '閉じる（Esc）' })
    close.focus()
    await key(close, 'Tab')
    expect(document.activeElement === board).toBe(true)
    await key(board, 'Tab', { shiftKey: true })
    expect(document.activeElement === close).toBe(true)
    // ボタンの上の Space・Enter は、ボタンを押す（次へは進まない）。
    await key(close, ' ')
    expect(count()).toBe('1 / 3')
    await act(async () => {
      fireEvent.click(close)
    })
    expect(closed).toEqual([1])
  })

  test('when the list shrinks while presenting (someone deleted slides), the number stays inside it', async () => {
    const { board, view } = open(2)
    view.rerender(
      <Presenter slides={deck.slice(0, 2)} start={2} title="発表の試し" imageSrc={noImages} onClose={() => {}} />,
    )
    expect(screen.getByTestId('slides-present-end')).toBeTruthy()
    await key(board, 'ArrowLeft')
    expect(count()).toBe('2 / 2')
  })
})

describe('present from the edit screen (owner and viewer)', () => {
  for (const role of ['owner', 'viewer'] as const) {
    test(`${role}: “発表する” opens the presenter at the current slide, drawn from the room; hidden slots are not drawn`, async () => {
      const rooms = fakeRooms()
      const artifact =
        role === 'owner'
          ? info({ id: 'l1', kind: 'slides', title: 'デッキ' })
          : withRole('viewer', { id: 'l1', kind: 'slides', title: 'デッキ' })
      await renderSlides(frameServer({ artifact }), rooms.factory)
      const room = rooms.last
      const ids = await seedDeck(room, [
        { layout: 'title', slots: { title: md('表紙') } },
        { layout: 'two_column', slots: { title: md('二枚め'), body: md('左'), body2: md('HIDDEN-RIGHT') } },
      ])
      await room.connect(role, role === 'owner')
      await frames()
      // 2枚めの型を替えて、右の欄を隠す（中身は残る）。
      await act(async () => {
        room.doc.transact(() => setLayout(room.doc, ids[1]!, 'content'), 'remote')
      })
      await frames()
      const rail = screen.getByRole('listbox', { name: 'スライドの並び' })
      await act(async () => {
        fireEvent.click(within(rail).getAllByRole('option')[1]!)
      })
      await frames()
      await act(async () => {
        fireEvent.click(screen.getByTestId('slides-present-open'))
      })
      const board = screen.getByRole('dialog', { name: 'デッキ の発表' })
      expect(screen.getByTestId('slides-present-count').textContent).toBe('2 / 2')
      expect(board.textContent).toContain('二枚め')
      expect(board.textContent).not.toContain('HIDDEN-RIGHT')
      // 見せている間の部屋の変化も映る。
      await act(async () => {
        room.doc.transact(() => setSlotNodes(room.doc, ids[1]!, 'title', md('変わった題')), 'remote')
      })
      await frames()
      expect(board.textContent).toContain('変わった題')
      await key(board, 'Escape')
      expect(screen.queryByTestId('slides-present')).toBeNull()
    })
  }
})

describe('the public link page for a deck', () => {
  test('shows every slide as a picture, “最初から発表する”, and opens the presenter; images use the link route', async () => {
    const { renderFrame } = await import('@/shell/topbar/testing')
    const id = 'b'.repeat(32)
    const server = frameServer({
      publicView: {
        title: '公開のデッキ',
        kind: 'slides',
        content: {
          type: 'slides',
          slides: [
            {
              layout: 'title',
              slots: [
                { name: 'title', nodes: [para('表紙')] },
                { name: 'subtitle', nodes: [] },
              ],
            },
            {
              layout: 'image_right',
              slots: [
                { name: 'title', nodes: [para('画像')] },
                { name: 'body', nodes: [para('横')] },
                { name: 'image', nodes: [{ type: 'image', attrs: { attachment: id, alt: '写真' } }] },
              ],
            },
          ],
        },
        savedAt: '2026-11-24T07:40:00.000Z',
        expiresAt: null,
        notice: 'unverified_user_content',
      },
    })
    await renderFrame(server, '/s/tok_deck')
    expect(await screen.findByRole('heading', { level: 1, name: '公開のデッキ' })).toBeTruthy()
    const section = await screen.findByRole('region', { name: 'スライド（読むだけ）' })
    await frames()
    const pictures = section.querySelectorAll('[data-testid="slide-picture"]')
    expect(pictures.length).toBe(2)
    expect(section.textContent).toContain('1 / 2')
    const src = section.querySelector('img')?.getAttribute('src')
    // 前のサーバーの答え（files が無い）で、古い形のリンクだけ、印の道に落ちる（T2b-8）。
    if (src) expect(src).toBe(`/s/tok_deck/attachments/${id}`)
    expect(unnamedButtons(section)).toEqual([])
    await act(async () => {
      fireEvent.click(
        within(section).getByRole('button', { name: '2 枚め: 画像（全画面で見せます（このスライドから））' }),
      )
    })
    expect(screen.getByTestId('slides-present-count').textContent).toBe('2 / 2')
    await key(screen.getByRole('dialog'), 'Escape')
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: '最初から発表する' }))
    })
    expect(screen.getByTestId('slides-present-count').textContent).toBe('1 / 2')
  })

  test('an empty deck says so', async () => {
    const { renderFrame } = await import('@/shell/topbar/testing')
    const server = frameServer({
      publicView: {
        title: null,
        kind: 'slides',
        content: { type: 'slides', slides: [] },
        savedAt: '2026-11-24T07:40:00.000Z',
        expiresAt: null,
        notice: 'unverified_user_content',
      },
    })
    await renderFrame(server, '/s/tok_empty')
    expect(await screen.findByRole('heading', { level: 1, name: '共有されたスライド' })).toBeTruthy()
    expect(await screen.findByText('このスライドには、まだ1枚もありません。')).toBeTruthy()
  })
})

// TL-6a の Q10（仮。本人の答え待ち）: 見せる画面と公開リンクの画面のリンク。押せるのは http・https だけ。新しいタブで、
// noopener・noreferrer。公開リンクの画面は、外へ出る前に確かめる。縮めた絵と、onLink を渡さない絵は、押せない文字。
describe('links in the presented and public slides (TL-6a Q10)', () => {
  const linked = (href: string, text = 'リンク'): DocNode[] => [
    { type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }] },
  ]
  const opened: unknown[][] = []
  const realOpen = window.open
  beforeEach(() => {
    opened.length = 0
    window.open = ((...args: unknown[]) => {
      opened.push(args)
      return null
    }) as typeof window.open
  })
  afterEach(() => {
    window.open = realOpen
  })

  test('only http and https become links, opened in a new tab with noopener and noreferrer; nothing else does', () => {
    const bad = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:x',
      'mailto:a@example.com',
      '#heading',
      '//evil.example',
      '/relative',
      'https:/one-slash',
      'ftp://example.com',
      // 行き先をごまかせる形（TL-6a のレビュー (1)）。
      'https://google.com@evil.com/',
      'https://user:pass@example.com/',
      'https://example.com/\u202Emoc.live',
      'https://example.com/a\u2066b',
      'https://exa\u200Emple.com/',
    ]
    const nodes = [...linked('https://example.com/a?b=1', '良い'), ...bad.flatMap((h, i) => linked(h, `悪い${i}`))]
    render(
      <SlidePicture
        slide={slideOf('content', { title: [para('題')], body: nodes })}
        width={640}
        imageSrc={noImages}
        links={{ onLink: () => {} }}
      />,
    )
    const links = screen.getByTestId('slide-picture').querySelectorAll('a')
    expect(links.length).toBe(1)
    const a = links[0] as HTMLAnchorElement
    expect(a.getAttribute('href')).toBe('https://example.com/a?b=1')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toContain('noopener')
    expect(a.getAttribute('rel')).toContain('noreferrer')
    expect(a.getAttribute('tabindex')).toBe('-1')
    for (let i = 0; i < bad.length; i++) expect(screen.getByTestId('slide-picture').textContent).toContain(`悪い${i}`)
  })

  test('a lookalike host opens and is shown as Punycode; the confirm shows the host on its own line', () => {
    expect(outsideHref('https://\u0430pple.com/x')).toBe('https://xn--pple-43d.com/x')
    expect(outsideHref('HTTPS://Example.COM')).toBe('https://example.com/')
    expect(leaveTarget('https://xn--pple-43d.com/x')).toEqual({
      host: 'xn--pple-43d.com',
      full: 'https://xn--pple-43d.com/x',
    })
    expect(leaveTarget('https://a.example/\u202Ex').full).toBe('https://a.example/[U+202E]x')
    render(<LeaveConfirm href="https://xn--pple-43d.com/x" onDone={() => {}} />)
    expect(screen.getByTestId('slides-leave-host').textContent).toBe('xn--pple-43d.com')
    expect(screen.getByTestId('slides-leave-url').textContent).toBe('https://xn--pple-43d.com/x')
  })

  test('the public page draws links without href (no context menu, long press or drag past the confirm)', () => {
    render(
      <SlidePicture
        slide={slideOf('content', { title: [para('題')], body: linked('https://example.com/') })}
        width={640}
        imageSrc={noImages}
        links={{ onLink: () => {}, bare: true }}
      />,
    )
    const pic = screen.getByTestId('slide-picture')
    expect(pic.querySelector('a')).toBeNull()
    expect(pic.querySelector('[href]')).toBeNull()
    const live = pic.querySelector('.slide-link-live') as HTMLElement
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    live.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
  })

  test('pressing the dark area outside the confirm cancels it and does not move focus to the presenter', async () => {
    let done = 0
    render(<LeaveConfirm href="https://example.com/" onDone={() => done++} />)
    const outside = screen.getByTestId('slides-leave')
    const inside = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    screen.getByTestId('slides-leave-url').dispatchEvent(inside)
    expect(inside.defaultPrevented).toBe(true)
    expect(done).toBe(0)
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      outside.dispatchEvent(press)
    })
    expect(press.defaultPrevented).toBe(true)
    expect(done).toBe(1)
  })

  test('without onLink (and in the rail thumbnail) a link stays text', () => {
    render(
      <SlidePicture
        slide={slideOf('content', { title: [para('題')], body: linked('https://example.com') })}
        width={640}
        imageSrc={noImages}
      />,
    )
    expect(screen.getByTestId('slide-picture').querySelector('a')).toBeNull()
    cleanup()
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [
      { layout: 'content', slots: { title: md('題'), body: md('[x](https://example.com)') } },
    ])
    const { container } = render(
      <SlideThumb doc={doc} slide={{ id: id!, layout: 'content' }} artifactId="l1" width={168} />,
    )
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('.slide-link')?.textContent).toBe('x')
    doc.destroy()
  })

  const deck = [
    slideOf('content', { title: [para('一枚め')], body: linked('https://example.com/x') }, 'a'),
    slideOf('title', { title: [para('二枚め')] }, 'b'),
  ]

  test('presenting from the edit screen: a click opens a new tab at once and does not go to the next slide', async () => {
    render(<Presenter slides={deck} start={0} title="試し" imageSrc={noImages} onClose={() => {}} />)
    const link = screen.getByTestId('slides-present').querySelector('a') as HTMLAnchorElement
    await act(async () => {
      fireEvent.click(link)
    })
    expect(opened).toEqual([['https://example.com/x', '_blank', 'noopener,noreferrer']])
    expect(screen.getByTestId('slides-present-count').textContent).toBe('1 / 2')
    expect(screen.queryByTestId('slides-leave')).toBeNull()
    // 真ん中のボタンの押しも、同じ道（新しいタブ）。
    await act(async () => {
      fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })
    expect(opened.length).toBe(2)
  })

  test('presenting a public link: a click asks first; Esc cancels without closing the presenter; "open" opens a new tab', async () => {
    // 前のテストの見せる画面が閉じた後の焦点の戻し（次の描きの時）を、先に済ませる。
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
    const closed: number[] = []
    render(
      <Presenter
        slides={deck}
        start={0}
        title="試し"
        imageSrc={noImages}
        confirmLinks
        onClose={() => closed.push(1)}
      />,
    )
    expect(screen.getByTestId('slides-present').querySelector('a')).toBeNull()
    const link = screen.getByTestId('slides-present').querySelector('.slide-link-live') as HTMLElement
    await act(async () => {
      fireEvent.click(link)
    })
    expect(opened).toEqual([])
    expect(screen.getByRole('alertdialog', { name: '外のページを開きます' })).toBeTruthy()
    expect(screen.getByTestId('slides-leave-host').textContent).toBe('example.com')
    expect(screen.getByTestId('slides-leave-url').textContent).toBe('https://example.com/x')
    const focused = () =>
      document.activeElement?.closest('[role="alertdialog"]') ? document.activeElement?.textContent : null
    expect(focused()).toBe('やめる')
    // Tab は2つのボタンの間を回る。Enter と → は、発表に届かない。
    await key(document.activeElement as Element, 'Tab')
    expect(focused()).toBe('新しいタブで開く')
    await key(document.activeElement as Element, 'Tab')
    expect(focused()).toBe('やめる')
    await key(document.activeElement as Element, 'ArrowRight')
    expect(screen.getByTestId('slides-present-count').textContent).toBe('1 / 2')
    await key(document.activeElement as Element, 'Escape')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(closed).toEqual([])
    expect(opened).toEqual([])
    expect(document.activeElement === screen.getByTestId('slides-present')).toBe(true)
    await act(async () => {
      fireEvent.click(link)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '新しいタブで開く' }))
    })
    expect(opened).toEqual([['https://example.com/x', '_blank', 'noopener,noreferrer']])
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByTestId('slides-present-count').textContent).toBe('1 / 2')
  })
})

describe('links on the public page list (TL-6a Q10)', () => {
  test('a link in the list asks before leaving, does not start presenting, and focus goes back to that slide', async () => {
    const opened: unknown[][] = []
    const realOpen = window.open
    window.open = ((...args: unknown[]) => {
      opened.push(args)
      return null
    }) as typeof window.open
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
    try {
      const { default: PublicDeck } = await import('./public-deck')
      render(
        <PublicDeck
          images={() => null}
          title="公開"
          slides={[
            { layout: 'title', slots: [{ name: 'title', nodes: [para('表紙')] }] },
            {
              layout: 'content',
              slots: [
                { name: 'title', nodes: [para('二枚め')] },
                {
                  name: 'body',
                  nodes: [
                    {
                      type: 'paragraph',
                      content: [
                        {
                          type: 'text',
                          text: '外',
                          marks: [{ type: 'link', attrs: { href: 'https://example.com/p' } }],
                        },
                        { type: 'text', text: '悪', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
                      ],
                    },
                  ],
                },
              ],
            },
          ]}
        />,
      )
      const section = screen.getByTestId('public-slides')
      expect(section.querySelector('a')).toBeNull()
      const links = section.querySelectorAll('.slide-link-live')
      expect(links.length).toBe(1)
      expect(unnamedButtons(section)).toEqual([])
      await act(async () => {
        fireEvent.click(links[0] as Element)
      })
      expect(screen.queryByTestId('slides-present')).toBeNull()
      expect(opened).toEqual([])
      expect(screen.getByTestId('slides-leave-url').textContent).toBe('https://example.com/p')
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '新しいタブで開く' }))
      })
      expect(opened).toEqual([['https://example.com/p', '_blank', 'noopener,noreferrer']])
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(document.activeElement?.getAttribute('aria-label')).toBe(
        '2 枚め: 二枚め（全画面で見せます（このスライドから））',
      )
      // 1枚を押すと発表する（重ねたボタン）。
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '2 枚め: 二枚め（全画面で見せます（このスライドから））' }))
      })
      expect(screen.getByTestId('slides-present-count').textContent).toBe('2 / 2')
    } finally {
      window.open = realOpen
    }
  })
})
