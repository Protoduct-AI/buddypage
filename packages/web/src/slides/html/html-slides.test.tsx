// TG-5: HTML のスライドの直す画面（並びの縮んだ絵・ソースの欄・型の帯・ノート・知らせ）と、絵の部品（view.tsx）。
// 枠そのものの受け渡しは frame.test.ts、本物の枠は e2e/slides-html.spec.ts。ここでは中身のオリジンを「無い」にして、
// 枠を立てずに画面の作りを見る（枠の失敗の出し方は、枠の部品を差し替えて見る）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import { HTML_SLIDE_STARTER, readAllSlides, readSlideHtml, setSlideHtml } from '@app/slides'
import { parseMarkdown } from '@app/editor'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { setContentOriginForTest } from '@/doc/diagram/render'
import { fakeRooms } from '@/doc/testing'
import { frameServer, info, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { frames, renderSlides, seedDeck } from '../testing'
import { countHtmlSlides } from '../export'
import { publicLook } from './look'
import type { SlideFrame, SlideFrameEvents, SlideFrameInput } from './frame'
import { HtmlSlideView, QUIET_WAIT_MS, setSlideFrameMountForTest } from './view'
import { Presenter } from '../present/presenter'
import type { PictureSlide } from '../present/picture'

beforeEach(() => {
  setLocale('ja')
  setContentOriginForTest(null)
  localStorage.removeItem('bp.slides.showSource')
})
afterEach(() => {
  cleanup()
  setContentOriginForTest(undefined)
  setSlideFrameMountForTest(undefined)
})

const md = (s: string) => parseMarkdown(s)
const slidesInfo = () => info({ id: 'l1', kind: 'slides', title: '' })
const rail = () => screen.getByRole('listbox', { name: 'スライドの並び' })
const options = () => within(rail()).getAllByRole('option')
const HTML = '<section><h1>売上の山</h1><p>前の年より 2 割</p></section>'

async function open(role: 'owner' | 'viewer' = 'owner', rules: number = SLIDES_RULES.html) {
  const rooms = fakeRooms()
  const artifact = role === 'owner' ? slidesInfo() : withRole('viewer', { id: 'l1', kind: 'slides', title: '' })
  await renderSlides(frameServer({ artifact }), rooms.factory)
  const room = rooms.last
  const ids = await seedDeck(room, [
    { layout: 'title', slots: { title: md('表紙') } },
    { layout: 'html', html: HTML, notes: md('話すこと') },
  ])
  await room.connect(role, role === 'owner', rules)
  await frames()
  return { rooms, room, ids }
}

/** HTML の欄を開く（既定は隠す。押すと開き、このブラウザーで覚える）。 */
async function showSource() {
  const toggle = screen.getByRole('button', { name: 'HTML を見る' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => {
    fireEvent.click(toggle)
  })
  await frames()
  expect(screen.getByRole('button', { name: 'HTML を隠す' }).getAttribute('aria-expanded')).toBe('true')
}

async function key(el: Element, k: string, init: Partial<KeyboardEventInit> = {}) {
  await act(async () => {
    fireEvent.keyDown(el, { key: k, ...init })
  })
  await frames()
}

describe('HTML slides in the edit screen', () => {
  test('asks for the HTML rules only up to the room (names the target, may go up to html_only)', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: slidesInfo() }), rooms.factory)
    expect(rooms.last.options.rulesVersion).toBe(SLIDES_RULES_TARGET)
    expect((rooms.last.options as { rulesUpTo?: number }).rulesUpTo).toBe(SLIDES_RULES.html_only)
  })

  test('the rail shows an HTML slide as a picture without a badge; the source is hidden until asked; notes and the no-origin notice', async () => {
    const { room, ids } = await open()
    expect(options()[1]!.getAttribute('aria-label')).toBe('2 枚め、HTML: 売上の山')
    // 並びは絵だけ（「HTML」の印は出さない。枠を立てられない所では、文字の縮んだ絵）。
    expect(within(options()[1]!).queryByText('HTML')).toBeNull()
    expect(within(options()[1]!).getByText('売上の山')).toBeTruthy()
    await key(rail(), 'ArrowDown')
    // ソースは主役でないので、既定は隠す。
    expect(screen.queryByRole('textbox', { name: 'スライド 2 の HTML' })).toBeNull()
    await showSource()
    const source = screen.getByRole('textbox', { name: 'スライド 2 の HTML' }) as HTMLTextAreaElement
    expect(source.value).toBe(HTML)
    expect(source.readOnly).toBe(false)
    // 中身のオリジンが無い: 描かずに理由と、題・本文の行を出す。
    expect(screen.getByTestId('slide-html-no-origin').textContent).toContain(
      'このスライドを描けません（中身の場所に届きません）',
    )
    expect(screen.getByTestId('slide-html').textContent).toContain('売上の山')
    expect(screen.getByTestId('slide-html').textContent).toContain('前の年より 2 割')
    // ノートの欄は HTML のスライドにも出る。
    expect(screen.getByRole('textbox', { name: '2 枚めの発表者ノート' })).toBeTruthy()
    // 型の帯: HTML のスライドは型を替えられない。
    const layoutTool = screen.getByRole('button', { name: 'HTML（型は変えられません）' })
    expect(layoutTool.getAttribute('aria-disabled') === 'true' || layoutTool.hasAttribute('disabled')).toBe(true)
    // 読み上げ: 「n 枚め: 題」。
    expect(document.body.textContent).toContain('2 枚め: 売上の山')
    // 打つと部屋の HTML に入る。
    await act(async () => {
      source.focus()
      source.value = `${HTML}<p>足した</p>`
      source.setSelectionRange(source.value.length, source.value.length)
      fireEvent.input(source)
    })
    await frames()
    expect(readSlideHtml(room.doc, ids[1]!)).toBe(`${HTML}<p>足した</p>`)
    // 相手（エージェント）の書き込みは欄に写る。
    await act(async () => {
      setSlideHtml(room.doc, ids[1]!, '<h1>直した</h1>', 'remote')
    })
    await frames()
    expect(source.value).toBe('<h1>直した</h1>')
    expect(options()[1]!.getAttribute('aria-label')).toBe('2 枚め、HTML: 直した')
    expect(unnamedButtons()).toEqual([])
  })

  test('Tab indents in the source; Esc then Tab leaves; Esc twice goes back to the rail', async () => {
    const { room, ids } = await open()
    await key(rail(), 'ArrowDown')
    await showSource()
    const source = screen.getByRole('textbox', { name: 'スライド 2 の HTML' }) as HTMLTextAreaElement
    await act(async () => {
      source.focus()
      source.setSelectionRange(0, 0)
    })
    await key(source, 'Tab')
    expect(readSlideHtml(room.doc, ids[1]!)).toBe(`  ${HTML}`)
    await key(source, 'Escape')
    await key(source, 'Escape')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('2 枚め、HTML: 売上の山')
  })

  test('viewers read the source but cannot change it', async () => {
    await open('viewer')
    await key(rail(), 'ArrowDown')
    await showSource()
    const source = screen.getByRole('textbox', { name: 'スライド 2 の HTML' }) as HTMLTextAreaElement
    expect(source.readOnly).toBe(true)
  })

  test('the source toggle keeps focus when pressed (viewers too: the button is not rebuilt)', async () => {
    for (const role of ['viewer', 'owner'] as const) {
      await open(role)
      await key(rail(), 'ArrowDown')
      for (const [from, to] of [
        ['HTML を見る', 'HTML を隠す'],
        ['HTML を隠す', 'HTML を見る'],
      ] as const) {
        const toggle = screen.getByRole('button', { name: from })
        await act(async () => {
          toggle.focus()
          fireEvent.click(toggle)
        })
        await frames()
        expect(document.activeElement).toBe(toggle)
        expect(toggle.getAttribute('aria-label') ?? toggle.textContent).toContain(to)
      }
      cleanup()
    }
  })

  test('the add menu has HTML last only when the room has HTML slides on', async () => {
    const on = await open()
    const add = screen.getByRole('button', { name: 'スライドを足す' })
    await act(async () => {
      fireEvent.pointerDown(add, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    await frames()
    const items = screen.getAllByRole('menuitem')
    expect(items.at(-1)?.textContent).toBe('HTML')
    await act(async () => {
      fireEvent.click(items.at(-1)!)
    })
    await frames()
    // 今のスライド（1枚め）の後ろに、ひな形が入る。
    const all = readAllSlides(on.room.doc)
    expect(all.map((s) => s.layout)).toEqual(['title', 'html', 'html'])
    expect(readSlideHtml(on.room.doc, all[1]!.id)).toBe(HTML_SLIDE_STARTER)
    cleanup()
    // 門が閉じた部屋（版3: M3 の前、または戻したあと）では出さない。
    await open('owner', SLIDES_RULES.notes)
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'スライドを足す' }), { button: 0, pointerType: 'mouse' })
    })
    await frames()
    expect(screen.queryByTestId('slides-add-html')).toBeNull()
  })

  test('counts HTML slides for the PDF (HTML slides are not printed yet)', async () => {
    const { room } = await open()
    expect(countHtmlSlides(room.doc)).toEqual({ html: 1, layout: 1 })
  })
})

describe('switching HTML slides in the edit screen', () => {
  const DONE = { overflow: false, removed: { scripts: 0, external: 0, missing: 0 } }
  /** 舞台の枠だけを数える（並びの枠は別）。 */
  function fakeFrames() {
    const stage: { slide: string; events: SlideFrameEvents; disposed: boolean }[] = []
    setContentOriginForTest('https://content.example')
    setSlideFrameMountForTest((input: SlideFrameInput): SlideFrame => {
      const element = document.createElement('div') as unknown as HTMLIFrameElement
      input.parent.append(element)
      const box = input.parent.closest('[data-testid="slide-html"], [data-testid="slide-html-still"]')
      const entry = {
        slide: box?.closest('[data-stage-slide]')?.getAttribute('data-stage-slide') ?? '',
        events: input.events,
        disposed: false,
      }
      if (box) stage.push(entry)
      return {
        element,
        render() {},
        dispose() {
          entry.disposed = true
          element.remove()
        },
        get disposed() {
          return entry.disposed
        },
      }
    })
    const live = (slide: string) => stage.filter((f) => f.slide === slide && !f.disposed)
    return { live }
  }
  async function openTwo() {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: slidesInfo() }), rooms.factory)
    const room = rooms.last
    const ids = await seedDeck(room, [
      { layout: 'html', html: '<h1>一</h1>' },
      { layout: 'html', html: '<h1>二</h1>' },
      { layout: 'html', html: '<h1>三</h1>' },
    ])
    await room.connect('owner', true, SLIDES_RULES.html)
    await frames()
    return { room, ids }
  }
  const addButton = () => screen.getByTestId('slides-html-add')
  async function draw(f: { events: SlideFrameEvents } | undefined) {
    expect(f).toBeTruthy()
    await act(async () => {
      f!.events.onRendered?.(DONE)
    })
    await frames()
  }

  test('the add button forgets the old slide until the next one is drawn (adds never land on the slide you left)', async () => {
    const { live } = fakeFrames()
    const { room, ids } = await openTwo()
    const [a, b] = [ids[0]!, ids[1]!]
    await draw(live(a)[0])
    expect(addButton().getAttribute('aria-disabled')).toBeNull()
    // A から B へ。B がまだ描けていない間は、A が下に残り、「足す」は押せない。
    await key(rail(), 'ArrowDown')
    expect(screen.getByTestId('slide-html-still').closest('[data-stage-slide]')?.getAttribute('data-stage-slide')).toBe(
      a,
    )
    expect(addButton().getAttribute('aria-disabled')).toBe('true')
    const before = readSlideHtml(room.doc, a)
    await act(async () => {
      fireEvent.click(addButton())
    })
    await frames()
    expect(readSlideHtml(room.doc, a)).toBe(before)
    // B が描けたら、A は外れ、「足す」は B のものになる。
    await draw(live(b)[0])
    expect(screen.queryByTestId('slide-html-still')).toBeNull()
    expect(live(a)).toEqual([])
    expect(addButton().getAttribute('aria-disabled')).toBeNull()
  })

  test('the slide left behind: dropped after the next draw or after 3 s; quick switches keep the last drawn one', async () => {
    const { live } = fakeFrames()
    const { ids } = await openTwo()
    const [a, b, c] = [ids[0]!, ids[1]!, ids[2]!]
    const stillSlide = () =>
      screen.queryByTestId('slide-html-still')?.closest('[data-stage-slide]')?.getAttribute('data-stage-slide') ?? null
    await draw(live(a)[0])
    // A → B → C と速く替える: B は描けていないので、残すのは A のまま（何も無い絵を見せない）。
    await key(rail(), 'ArrowDown')
    await key(rail(), 'ArrowDown')
    expect(stillSlide()).toBe(a)
    expect(live(b)).toEqual([])
    // C が描けないままなら、3 秒で外す。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 3100))
    })
    expect(stillSlide()).toBeNull()
    // C → B → C（A→B→A の形）: C が描けていれば C を残し、戻っても同じ枠のまま。
    await draw(live(c)[0])
    const cFrame = live(c)[0]
    await key(rail(), 'ArrowUp')
    expect(stillSlide()).toBe(c)
    await key(rail(), 'ArrowDown')
    expect(stillSlide()).toBeNull()
    expect(live(c)[0]).toBe(cFrame!)
  })
})

describe('HtmlSlideView failure states', () => {
  test('not live: only the static picture (no frame)', () => {
    render(
      <HtmlSlideView
        html={HTML}
        look={publicLook(undefined, undefined)}
        imageSrc={() => null}
        width={640}
        label="スライド 1: 売上の山"
        live={false}
        origin="https://content.example"
      />,
    )
    expect(screen.getByTestId('slide-html').getAttribute('data-phase')).toBe('static')
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.getByTestId('slide-html').textContent).toContain('売上の山')
  })

  test('a frame that fails shows 「描けませんでした」 and 「もう一度」 mounts a new one', async () => {
    const mounts: SlideFrameEvents[] = []
    const mount = (input: SlideFrameInput): SlideFrame => {
      // happy-dom は iframe を読み込めないので、ただの箱で代える。
      const element = document.createElement('div') as unknown as HTMLIFrameElement
      input.parent.append(element)
      mounts.push(input.events)
      let disposed = false
      return {
        element,
        render() {},
        dispose() {
          disposed = true
          element.remove()
        },
        get disposed() {
          return disposed
        },
      }
    }
    render(
      <HtmlSlideView
        html={HTML}
        look={publicLook(undefined, undefined)}
        imageSrc={() => null}
        width={640}
        label="スライド 1: 売上の山"
        origin="https://content.example"
        mount={mount}
      />,
    )
    await act(async () => {})
    expect(mounts).toHaveLength(1)
    await act(async () => {
      mounts[0]!.onFailed?.('unresponsive')
    })
    expect(screen.getByRole('alert').textContent).toContain('描けませんでした')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'もう一度' }))
    })
    expect(mounts).toHaveLength(2)
    await act(async () => {
      mounts[1]!.onRendered?.({ overflow: false, removed: { scripts: 0, external: 0, missing: 0 } })
    })
    expect(screen.getByTestId('slide-html').getAttribute('data-phase')).toBe('shown')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('quiet: while loading, no text stand-in and no paper (the picture underneath stays); after the wait, the stand-in', async () => {
    const mounts: SlideFrameEvents[] = []
    const mount = (input: SlideFrameInput): SlideFrame => {
      const element = document.createElement('div') as unknown as HTMLIFrameElement
      input.parent.append(element)
      mounts.push(input.events)
      return { element, render() {}, dispose() {}, disposed: false } as unknown as SlideFrame
    }
    const view = (
      <HtmlSlideView
        html={HTML}
        look={publicLook(undefined, undefined)}
        imageSrc={() => null}
        width={640}
        label="スライド 1: 売上の山"
        origin="https://content.example"
        mount={mount}
        quiet
      />
    )
    render(view)
    await act(async () => {})
    const box = screen.getByTestId('slide-html')
    expect(box.hasAttribute('data-quiet')).toBe(true)
    expect(box.style.background).toBe('transparent')
    expect(box.textContent).not.toContain('売上の山')
    await act(async () => {
      await new Promise((r) => setTimeout(r, QUIET_WAIT_MS + 50))
    })
    expect(box.hasAttribute('data-quiet')).toBe(false)
    expect(box.textContent).toContain('売上の山')
    await act(async () => {
      mounts[0]!.onRendered?.({ overflow: false, removed: { scripts: 0, external: 0, missing: 0 } })
    })
    expect(box.getAttribute('data-phase')).toBe('shown')
    expect(box.textContent).not.toContain('売上の山')
  })
})

describe('presenting HTML slides', () => {
  const html = (key: string, title: string): PictureSlide => ({
    key,
    layout: 'html',
    slots: new Map(),
    html: `<h1>${title}</h1>`,
  })

  test('the current HTML slide and the next one are drawn (the next one hidden and inert); the count reads the title', async () => {
    render(
      <Presenter
        slides={[html('a', '一枚め'), html('b', '二枚め'), html('c', '三枚め')]}
        start={0}
        title="試し"
        imageSrc={() => null}
        onClose={() => {}}
      />,
    )
    const board = screen.getByRole('dialog', { name: '試し の発表' })
    const views = within(board).getAllByTestId('slide-html')
    expect(views).toHaveLength(2)
    const hidden = board.querySelector('.slides-present-prerender') as HTMLElement
    expect(hidden.getAttribute('aria-hidden')).toBe('true')
    expect(hidden.hasAttribute('inert')).toBe(true)
    expect(hidden.textContent).toContain('二枚め')
    expect(screen.getByTestId('slides-present-live').textContent).toBe('1 / 3。1 枚め: 一枚め')
    await act(async () => {
      fireEvent.keyDown(board, { key: 'ArrowRight' })
    })
    expect(screen.getByTestId('slides-present-live').textContent).toBe('2 / 3。2 枚め: 二枚め')
    expect(within(board).getAllByTestId('slide-html')).toHaveLength(2)
    await act(async () => {
      fireEvent.keyDown(board, { key: 'End' })
    })
    // 最後の1枚: 次は無いので、描くのは1つ。
    expect(within(board).getAllByTestId('slide-html')).toHaveLength(1)
  })
})
