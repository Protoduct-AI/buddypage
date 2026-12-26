// TQ-13: スライドの PDF の書き出し（印刷）の単体テスト。1枚1ページ・隠れた欄とノートを出さない・画像の確かめ・紙は明るい・
// 片付け・公開リンクの帯に出ない（帯の項目は「…」の中。閲覧の人から）。紙の大きさと本物の印刷は e2e/slides-export-real.spec.ts。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type DocNode, parseMarkdown } from '@app/editor'
import { SLIDES_RULES } from '@app/shared'
import { createDeck, type NewSlide, setLayout } from '@app/slides'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { toast } from 'sonner'
import * as Y from 'yjs'
import { chartResult } from '@/doc/diagram/render'
import { setLocale } from '@/i18n'
import { fakeRooms } from '@/doc/testing'
import { frameServer, info, withRole } from '@/shell/topbar/testing'
import { frames, renderSlides, seedDeck } from '../testing'
import { startSlidesExport } from './index'
import {
  buildSlidesPrintRoot,
  paperTheme,
  PRINT_WIDTH,
  runSlidesPrint,
  SLIDES_PAGE_CSS,
  SLIDES_PAGE_STYLE_ATTR,
  SLIDES_PRINT_ATTR,
  SLIDES_PRINTING_CLASS,
} from './print'
import { liveSlides } from '../present/live'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  for (const old of document.querySelectorAll(`[${SLIDES_PRINT_ATTR}]`)) old.remove()
  document.body.classList.remove(SLIDES_PRINTING_CLASS)
  delete document.documentElement.dataset.theme
})

const md = (s: string) => parseMarkdown(s)
const IMG_OK = '0123456789abcdef0123456789abcdef'
const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
const IMG_BAD = 'fedcba9876543210fedcba9876543210'
const image = (id: string, alt: string) => [{ type: 'image', attrs: { attachment: id, alt } }] as DocNode[]

function deck(slides: NewSlide[]): Y.Doc {
  const doc = new Y.Doc()
  createDeck(doc, slides)
  return doc
}

function tenSlides(): NewSlide[] {
  return Array.from({ length: 10 }, (_, i) => ({
    layout: 'content' as const,
    slots: { title: md(`題 ${i + 1}`), body: md(`- 項目 ${i + 1}`) },
  }))
}

/** 印刷の窓の代わり: 呼ばれた時のページの様子を残し、afterprint を返す。 */
function fakeWin(after = true) {
  const seen: { title: string; pages: number; printing: boolean; html: string; pageCss: string[] }[] = []
  const win = Object.assign(new EventTarget(), {
    print() {
      const root = document.querySelector(`[${SLIDES_PRINT_ATTR}]`)
      seen.push({
        title: document.title,
        pages: root?.querySelectorAll('.slides-print-page').length ?? 0,
        printing: document.body.classList.contains(SLIDES_PRINTING_CLASS),
        html: root?.outerHTML ?? '',
        // 印刷の間だけ head の最後にある、名前なしの紙の大きさ。
        pageCss: [...document.head.querySelectorAll(`[${SLIDES_PAGE_STYLE_ATTR}]`)].map((el) => el.textContent ?? ''),
      })
      if (after) this.dispatchEvent(new Event('afterprint'))
    },
  }) as unknown as Window
  return { win, seen }
}

describe('slides print', () => {
  test('10 slides become 10 pages at the full slide size; the title names the file; afterwards everything is put back', async () => {
    const doc = deck(tenSlides())
    document.title = 'もとの題'
    const { win, seen } = fakeWin()
    const result = await runSlidesPrint({
      artifactId: 'l1',
      doc,
      title: '四半期の報告',
      win,
      loadImage: async () => true,
    })
    expect(result).toEqual({ file: '四半期の報告.pdf', pages: 10, skippedImages: 0, empty: false })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ title: '四半期の報告', pages: 10, printing: true })
    for (let i = 1; i <= 10; i++) expect(seen[0]!.html).toContain(`題 ${i}`)
    expect(seen[0]!.html).not.toContain('<script')
    expect(document.title).toBe('もとの題')
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).toBeNull()
    expect(document.body.classList.contains(SLIDES_PRINTING_CLASS)).toBe(false)
  })

  test('while printing, an unnamed page size is added last in head (for browsers that ignore the named page); removed afterwards', async () => {
    // 文書の印刷の A4（名前なし）が先にあっても、後に足すので、こちらが勝つ。
    const a4 = document.createElement('style')
    a4.textContent = '@media print { @page { size: A4 } }'
    document.head.append(a4)
    const { win, seen } = fakeWin(false)
    await runSlidesPrint({ artifactId: 'l1', doc: deck(tenSlides().slice(0, 1)), title: 'x', win })
    expect(seen[0]!.pageCss).toEqual([SLIDES_PAGE_CSS])
    expect(SLIDES_PAGE_CSS).toBe('@page { size: 13.333in 7.5in; margin: 0 }')
    const style = document.head.querySelector<HTMLStyleElement>(`[${SLIDES_PAGE_STYLE_ATTR}]`)!
    expect(style.media).toBe('print')
    expect(document.head.lastElementChild).toBe(style)
    // 二度めの印刷でも1つだけ。
    await runSlidesPrint({ artifactId: 'l1', doc: deck(tenSlides().slice(0, 1)), title: 'y', win })
    expect(document.head.querySelectorAll(`[${SLIDES_PAGE_STYLE_ATTR}]`)).toHaveLength(1)
    win.dispatchEvent(new Event('afterprint'))
    expect(document.head.querySelector(`[${SLIDES_PAGE_STYLE_ATTR}]`)).toBeNull()
    a4.remove()
  })

  test('moving to another deck while images load: nothing is printed and nothing is left behind', async () => {
    const doc = deck([{ layout: 'image_left', slots: { title: md('画像'), image: image(IMG_OK, '図A') } }])
    let current = true
    const { win, seen } = fakeWin()
    const result = await runSlidesPrint({
      artifactId: 'l1',
      doc,
      title: 'x',
      win,
      imageSrc: () => GIF,
      loadImage: async () => {
        current = false
        return true
      },
      isCurrent: () => current,
    })
    expect(result.cancelled).toBe(true)
    expect(seen).toHaveLength(0)
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).toBeNull()
    expect(document.head.querySelector(`[${SLIDES_PAGE_STYLE_ATTR}]`)).toBeNull()
  })

  test('an image whose drawing never finishes does not hold the print forever', async () => {
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = () => new Promise(() => {})
    const realTimeout = globalThis.setTimeout
    // 上限の時間（15 秒）を、すぐに来るようにする。
    globalThis.setTimeout = ((fn: () => void, ms?: number) =>
      realTimeout(fn, ms && ms >= 15_000 ? 0 : ms)) as typeof setTimeout
    try {
      const doc = deck([{ layout: 'image_left', slots: { title: md('画像'), image: image(IMG_OK, '図A') } }])
      const { win, seen } = fakeWin()
      const result = await runSlidesPrint({
        artifactId: 'l1',
        doc,
        title: 'x',
        win,
        imageSrc: () => GIF,
        loadImage: async () => true,
      })
      expect(result.pages).toBe(1)
      expect(seen).toHaveLength(1)
    } finally {
      HTMLImageElement.prototype.decode = decode
      globalThis.setTimeout = realTimeout
    }
  })

  test('each page draws the slide at 1280×720 (not scaled down)', () => {
    const doc = deck(tenSlides().slice(0, 2))
    const { root, react } = buildSlidesPrintRoot(liveSlides(doc), () => null)
    const pictures = root.querySelectorAll<HTMLElement>('[data-testid="slide-picture"]')
    expect(pictures).toHaveLength(2)
    for (const p of pictures) {
      expect(p.style.width).toBe(`${PRINT_WIDTH}px`)
      expect(p.style.height).toBe('720px')
    }
    expect(root.getAttribute('aria-hidden')).toBe('true')
    act(() => react.unmount())
  })

  test('only the slots the layout shows are printed (a hidden slot stays out); text is text, not HTML', async () => {
    const doc = deck([{ layout: 'two_column', slots: { title: md('二列'), body: md('左'), body2: md('右の欄') } }])
    // 型を変えると body2 は隠れる（中身は残る）。
    setLayout(doc, liveSlides(doc)[0]!.key, 'content')
    const { win, seen } = fakeWin()
    await runSlidesPrint({ artifactId: 'l1', doc, title: 'x', win })
    expect(seen[0]!.html).toContain('左')
    expect(seen[0]!.html).not.toContain('右の欄')

    const evil = deck([{ layout: 'content', slots: { title: md('<img src=x onerror=alert(1)>'), body: md('a') } }])
    const second = fakeWin()
    await runSlidesPrint({ artifactId: 'l1', doc: evil, title: 'x', win: second.win })
    expect(second.seen[0]!.html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(second.seen[0]!.html).not.toContain('<img src="x"')
  })

  test('images are checked first; an image that cannot be read becomes the alt text and is counted', async () => {
    const doc = deck([
      { layout: 'image_left', slots: { title: md('読める'), image: image(IMG_OK, '図A') } },
      { layout: 'image_right', slots: { title: md('読めない'), image: image(IMG_BAD, '図B') } },
    ])
    const asked: string[] = []
    const { win, seen } = fakeWin()
    const result = await runSlidesPrint({
      artifactId: 'l1',
      doc,
      title: 'x',
      win,
      imageSrc: (id) => (id === IMG_OK ? GIF : `/api/artifacts/l1/attachments/${id}`),
      loadImage: async (src) => {
        asked.push(src)
        return src === GIF
      },
    })
    expect(asked.sort()).toEqual([`/api/artifacts/l1/attachments/${IMG_BAD}`, GIF])
    expect(result.skippedImages).toBe(1)
    expect(seen[0]!.html).toContain(GIF)
    expect(seen[0]!.html).toContain('alt="図A"')
    expect(seen[0]!.html).not.toContain(`/api/artifacts/l1/attachments/${IMG_BAD}`)
    expect(seen[0]!.html).toContain('［画像: 図B］')
  })

  test('HTML slides are left out of the PDF for now (TG-5); the rest print', async () => {
    const { win, seen } = fakeWin()
    const result = await runSlidesPrint({
      artifactId: 'l1',
      doc: deck([
        { layout: 'content', slots: { title: md('型の題'), body: md('- 項目') } },
        { layout: 'html', html: '<h1>HTMLの題</h1>' },
      ]),
      title: 'まぜ',
      win,
      loadImage: async () => true,
    })
    expect(result.pages).toBe(1)
    expect(seen[0]!.html).toContain('型の題')
    expect(seen[0]!.html).not.toContain('HTMLの題')
  })

  test('an empty deck does not print', async () => {
    const { win, seen } = fakeWin()
    const result = await runSlidesPrint({ artifactId: 'l1', doc: deck([]), title: '空', win })
    expect(result.empty).toBe(true)
    expect(seen).toHaveLength(0)
  })

  test('the paper is light even when the screen is dark', async () => {
    expect(paperTheme('u-c-dark')).toBe('u-c')
    expect(paperTheme('u-c')).toBe('u-c')
    expect(paperTheme(undefined)).toBeUndefined()
    document.documentElement.dataset.theme = 'u-c-dark'
    const { win, seen } = fakeWin()
    await runSlidesPrint({ artifactId: 'l1', doc: deck(tenSlides().slice(0, 1)), title: 'x', win })
    expect(seen[0]!.html).toContain('data-theme="u-c"')
  })

  test('a table and a chart in the body print as a table and a light chart picture, the same renderer as presenting (TQ-12)', async () => {
    const source = 'type: bar\n月,数\n1月,120\n2月,150'
    const doc = deck([
      {
        layout: 'content',
        slots: {
          title: md('数'),
          body: md(`前の段落\n\n| 月 | 数 |\n| --- | --- |\n| 1月 | 120 |\n\n\`\`\`chart\n${source}\n\`\`\``),
        },
        notes: md('NOTE-SECRET'),
      },
    ])
    // 画面は暗い設定。紙のグラフは明るい色。
    localStorage.setItem('app:color-scheme', 'dark')
    try {
      const { win, seen } = fakeWin()
      await runSlidesPrint({ artifactId: 'l1', doc, title: 'x', win })
      const html = seen[0]!.html
      expect(html).toContain('<table class="slide-table">')
      expect(html).toContain('<th>')
      expect(html).not.toContain('NOTE-SECRET')
      const light = chartResult(source, 'light')
      const dark = chartResult(source, 'dark')
      if (!light.ok || !dark.ok) throw new Error('chart')
      expect(light.src).not.toBe(dark.src)
      const printed = /class="slide-chart"><img[^>]*src="([^"]+)"/.exec(html)?.[1]?.replaceAll('&amp;', '&')
      expect(printed).toBe(light.src)
      expect(html).not.toContain('```')
    } finally {
      localStorage.removeItem('app:color-scheme')
    }
  })

  test('a browser whose print() returns at once: kept until the person comes back; a second print cleans the first', async () => {
    document.title = 'もとの題'
    const { win } = fakeWin(false)
    const doc = deck(tenSlides().slice(0, 3))
    await runSlidesPrint({ artifactId: 'l1', doc, title: '一つめ', win })
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).not.toBeNull()
    expect(document.title).toBe('一つめ')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).toBeNull()
    expect(document.title).toBe('もとの題')
    await runSlidesPrint({ artifactId: 'l1', doc, title: '一つめ', win })
    await runSlidesPrint({ artifactId: 'l1', doc, title: '二つめ', win })
    expect(document.querySelectorAll(`[${SLIDES_PRINT_ATTR}]`)).toHaveLength(1)
    expect(document.title).toBe('二つめ')
    win.dispatchEvent(new Event('afterprint'))
    expect(document.title).toBe('もとの題')
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).toBeNull()
  })

  test('print.css: one slide per page at 13.333×7.5 in with no margin, on a named page (the doc A4 page does not apply)', () => {
    const css = readFileSync(join(import.meta.dir, 'print.css'), 'utf8')
    expect(css).toMatch(/@page slides\s*\{\s*size:\s*13\.333in 7\.5in;\s*margin:\s*0;/)
    expect(css).toMatch(/\.slides-print-page\s*\{[^}]*page:\s*slides;[^}]*width:\s*1280px;[^}]*height:\s*720px;/)
    expect(css).toMatch(/break-after:\s*page/)
    expect(css).toMatch(/print-color-adjust:\s*exact/)
    // 名前の無い @page を、ここには書かない（文書の印刷の紙を変えない。名前なしは、スライドの印刷の間だけ足す）。
    expect(css).not.toMatch(/@page\s*\{/)
  })
})

describe('the export item in the top bar', () => {
  const more = () => screen.getByRole('button', { name: 'そのほかの操作' })
  async function openMenu() {
    await act(async () => {
      fireEvent.pointerDown(more(), { button: 0, pointerType: 'mouse' })
    })
    await frames()
  }

  test('a viewer can print the deck to PDF from the “…” menu; the export code loads only on press', async () => {
    const rooms = fakeRooms()
    await renderSlides(
      frameServer({ artifact: withRole('viewer', { id: 'l1', kind: 'slides', title: '見本のデッキ' }) }),
      rooms.factory,
    )
    await seedDeck(rooms.last, tenSlides().slice(0, 4))
    await rooms.last.connect('viewer', false)
    await frames()
    await openMenu()
    const item = screen.getByRole('menuitem', { name: 'PDF に印刷する' })
    expect(item.getAttribute('aria-disabled')).not.toBe('true')
    const printed: number[] = []
    const original = window.print
    window.print = () => {
      printed.push(document.querySelectorAll('.slides-print-page').length)
      window.dispatchEvent(new Event('afterprint'))
    }
    try {
      await act(async () => {
        fireEvent.click(item)
      })
      await frames()
      for (let i = 0; i < 20 && printed.length === 0; i++) await frames()
    } finally {
      window.print = original
    }
    expect(printed).toEqual([4])
    expect(document.querySelector(`[${SLIDES_PRINT_ATTR}]`)).toBeNull()
  })

  test('the item is not offered for documents’ PDF in a deck, and is disabled before the room is read', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: info({ id: 'l1', kind: 'slides', title: '' }) }), rooms.factory)
    await openMenu()
    const item = screen.getByRole('menuitem', { name: 'PDF に印刷する' })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByRole('menuitem', { name: 'Word で書き出す' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Markdown で書き出す' })).toBeNull()
  })

  test('TG-5: a deck of only HTML slides cannot be printed (disabled, reason beside it); a mixed deck says how many are left out', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: info({ id: 'l1', kind: 'slides', title: 'HTML' }) }), rooms.factory)
    await seedDeck(rooms.last, [{ layout: 'html', html: '<h1>一</h1>' }])
    await rooms.last.connect('owner', true, SLIDES_RULES.html)
    await frames()
    await openMenu()
    const item = screen.getByRole('menuitem', { name: 'PDF に印刷する' })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    const reason = screen.getByTestId('slides-export-html-only')
    expect(item.getAttribute('aria-describedby')).toBe(reason.id)
    expect(reason.textContent).toBeTruthy()
    cleanup()
    // 型のスライドを1枚足すと押せて、印刷の前に「HTML のスライド 1 枚は…」と知らせる。
    const warned: string[] = []
    const original = toast.warning
    toast.warning = ((message: string) => {
      warned.push(message)
      return 0
    }) as typeof toast.warning
    const { win, seen } = fakeWin()
    const mixed = fakeRooms()
    try {
      await renderSlides(frameServer({ artifact: info({ id: 'l2', kind: 'slides', title: 'まぜ' }) }), mixed.factory, '/l/l2')
      await seedDeck(mixed.last, [
        { layout: 'content', slots: { title: md('型'), body: md('- a') } },
        { layout: 'html', html: '<h1>一</h1>' },
      ])
      await mixed.last.connect('owner', true, SLIDES_RULES.html)
      await frames()
      await act(async () => {
        await startSlidesExport('l2', 'pdf', win)
      })
    } finally {
      toast.warning = original
    }
    expect(warned).toEqual(['HTML のスライド 1 枚は、まだ PDF に出せません'])
    expect(seen).toHaveLength(1)
    expect(seen[0]!.pages).toBe(1)
  })

  test('pressing without a source says so (no print)', async () => {
    toast.dismiss()
    const { win, seen } = fakeWin()
    await startSlidesExport('nothing-here', 'pdf', win)
    expect(seen).toHaveLength(0)
  })
})
