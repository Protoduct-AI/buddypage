// スライドの枠の中で文字を直す（TG-6。SPEC_slides_ext_v02 の 4.3 の 3〜5・8、v03 の 6.2）を、本物の workerd の中身の
// Worker で動かす（Chromium・Firefox）。本体の代わりは e2e/host-server.ts。写しは本体と同じ `annotateAdjust`（@app/shared）。
// 書き戻し（Yjs）は本体の単体テスト（packages/web/src/slides/html/write-back.test.ts）。ここは枠が送る知らせだけを見る。
import { expect, type Frame, type Page, test } from '@playwright/test'
import { annotateAdjust } from '../../shared/src/html-runs'
import {
  keyNoneMessage,
  newNonce,
  parseSlideFrameMessage,
  type SlideFrameMessage,
  slideFrameUrl,
  textStartMessage,
} from '../src/slide/protocol'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
const APP = `http://localhost:${8795 + SHIFT}`

interface Watch {
  requests: string[]
  csp: string[]
}

const VIOLATION_WATCH = () => {
  const w = window as unknown as { __csp?: string[] }
  w.__csp = []
  document.addEventListener('securitypolicyviolation', (e) => w.__csp?.push(`${e.effectiveDirective} ${e.blockedURI}`))
}

async function openHost(page: Page): Promise<Watch> {
  const watch: Watch = { requests: [], csp: [] }
  page.on('request', (r) => watch.requests.push(r.url()))
  page.on('console', (m) => {
    const text = m.text()
    if (!/Content[- ]Security[- ]Policy|Refused to/i.test(text) || text.includes('FaviconLoader')) return
    watch.csp.push(text)
  })
  await page.addInitScript(VIOLATION_WATCH)
  await page.goto(`${APP}/`)
  return watch
}

function outsideRequests(watch: Watch): string[] {
  return watch.requests.filter((u) => {
    if (u.startsWith('blob:') || u.startsWith('data:')) return false
    if (u === `${APP}/` || u.startsWith(`${APP}/?`) || u === `${APP}/favicon.ico`) return false
    if (!u.startsWith(`${CONTENT}/`)) return true
    const path = new URL(u).pathname
    return !(path === '/slide.html' || /^\/lib\/slide\.[0-9a-f]{16}\.js$/.test(path) || /^\/fonts\/v\d+\//.test(path))
  })
}

async function mount(page: Page) {
  const nonce = newNonce()
  const name = `slide${nonce.slice(0, 8)}`
  await page.evaluate(
    ({ url, name }) => {
      const w = window as unknown as { __msgs: unknown[]; __frame: HTMLIFrameElement }
      w.__msgs = []
      const iframe = document.createElement('iframe')
      iframe.name = name
      iframe.title = 'Slide'
      iframe.setAttribute('sandbox', 'allow-scripts')
      iframe.setAttribute('allow', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.setAttribute('style', 'width:1280px;height:720px;border:0')
      window.addEventListener('message', (e) => {
        if (e.source !== iframe.contentWindow || e.origin !== 'null') return
        w.__msgs.push(e.data)
      })
      iframe.src = url
      w.__frame = iframe
      document.body.append(iframe)
    },
    { url: slideFrameUrl(CONTENT, nonce), name },
  )
  await waitFor(page, nonce, (m) => m.type === 'ready')
  const frame = page.frame({ name })
  if (!frame) throw new Error('no frame')
  return { nonce, frame }
}

async function messages(page: Page, nonce: string): Promise<SlideFrameMessage[]> {
  const raw = (await page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)) as unknown[]
  return raw.map((d) => parseSlideFrameMessage(d, nonce)).filter((m): m is SlideFrameMessage => m !== null)
}

async function waitFor(page: Page, nonce: string, pred: (m: SlideFrameMessage) => boolean, timeout = 15_000) {
  await expect.poll(async () => (await messages(page, nonce)).some(pred), { timeout }).toBe(true)
  return (await messages(page, nonce)).filter(pred)
}

async function post(page: Page, msg: unknown) {
  await page.evaluate((m) => {
    ;(window as unknown as { __frame: HTMLIFrameElement }).__frame.contentWindow?.postMessage(m, '*')
  }, msg)
}

/** adjust で描いて、`rendered` と最初の `layout` を待つ。区間の番号は `runs` の添え字。 */
async function draw(page: Page, nonce: string, src: string, seq = 1) {
  const marked = annotateAdjust(src, seq)
  await post(page, { type: 'slide', nonce, seq, mode: 'adjust', html: marked.html, css: '', vars: {}, images: [] })
  await waitFor(page, nonce, (m) => m.type === 'rendered' && m.seq === seq)
  await waitFor(page, nonce, (m) => m.type === 'layout' && m.seq === seq)
  const runOf = (text: string, nth = 0) => {
    const i = marked.runs.map((r, k) => (r.text === text ? k : -1)).filter((k) => k >= 0)[nth]
    if (i === undefined) throw new Error(`no run ${text}`)
    return i
  }
  return { runOf }
}

const marksById = (frame: Frame) =>
  frame.evaluate(() => {
    const out: Record<string, number> = {}
    for (const e of Array.from(document.querySelectorAll('[id][data-bp-el]')))
      out[e.id] = Number(e.getAttribute('data-bp-el'))
    return out
  })

type TextMsg = Extract<SlideFrameMessage, { type: 'text' }>
const texts = async (page: Page, nonce: string) =>
  (await messages(page, nonce)).filter((m): m is TextMsg => m.type === 'text')
const kinds = async (page: Page, nonce: string) =>
  (await messages(page, nonce))
    .filter((m) => m.type !== 'ready' && m.type !== 'rendered' && m.type !== 'sel')
    .map((m) => (m.type === 'busy' ? `busy:${m.on}` : m.type === 'key' ? `key:${m.key}` : m.type))

/** 要素の中の、Range の位置へ（文字の節の何字め）。 */
async function caret(frame: Frame, id: string, nth: number, offset: number) {
  await frame.evaluate(
    ({ id, nth, offset }) => {
      const el = document.getElementById(id) as HTMLElement
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const list: Text[] = []
      for (let n = w.nextNode(); n; n = w.nextNode()) if ((n as Text).data.trim() !== '') list.push(n as Text)
      const t = list[nth] as Text
      const r = document.createRange()
      r.setStart(t, offset < 0 ? t.data.length : offset)
      r.collapse(true)
      const sel = getSelection() as Selection
      sel.removeAllRanges()
      sel.addRange(r)
    },
    { id, nth, offset },
  )
}

const SRC = [
  '<div id="root" style="position:absolute;left:0;top:0;width:1280px;height:720px">',
  '<h1 id="title" style="margin:0;font-size:48px">Hello &amp; world</h1>',
  '<ul id="list" style="font-size:32px"><li id="one">One</li><li id="two">Two</li></ul>',
  '<p id="mixed" style="font-size:32px">Big <b id="bold">bold</b> end</p>',
  '<table><tr><td id="c1">はい</td><td id="c2">はい</td></tr></table>',
  '</div>',
].join('')

test.describe('枠の中で文字を直す（TG-6）', () => {
  test('打つ → 300 ms でまとめて text、busy の on・off。Esc で残りをすぐ送り text_end。直している間は layout を送らない', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, frame } = await mount(page)
    const { runOf } = await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    const layoutsBefore = (await messages(page, nonce)).filter((m) => m.type === 'layout').length
    await post(page, textStartMessage(nonce, 1, ids.title ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('title')
    await caret(frame, 'title', 0, -1)
    await page.keyboard.type('!!')
    const [first] = await waitFor(page, nonce, (m) => m.type === 'text')
    // 2字は1通にまとまる（打鍵の間は 300 ms より短い）。前の文字は、描いた時の文字（参照を解いたもの）。
    expect(first).toMatchObject({
      seq: 1,
      run: runOf('Hello & world'),
      before: 'Hello & world',
      after: 'Hello & world!!',
    })
    await page.keyboard.type('?')
    await page.keyboard.press('Escape')
    await waitFor(page, nonce, (m) => m.type === 'text_end')
    const list = await texts(page, nonce)
    // Esc は、300 ms を待たずに送る。前の文字は、最後に送った文字。
    expect(list.map((m) => [m.before, m.after])).toEqual([
      ['Hello & world', 'Hello & world!!'],
      ['Hello & world!!', 'Hello & world!!?'],
    ])
    const order = await kinds(page, nonce)
    expect(order.slice(order.indexOf('busy:true'))).toEqual([
      'busy:true',
      'text',
      'busy:false',
      'busy:true',
      'text',
      'busy:false',
      'text_end',
      'layout',
    ])
    // 直している間に layout は無く、終わった後に1回。
    expect((await messages(page, nonce)).filter((m) => m.type === 'layout').length).toBe(layoutsBefore + 1)
    expect(await frame.evaluate(() => document.querySelectorAll('[contenteditable]').length)).toBe(0)
    expect(watch.csp).toEqual([])
    expect(await frame.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([])
    expect(outsideRequests(watch)).toEqual([])
  })

  test('要素をまたぐ消しは断る。改行・書式は、枠では直さず本体へ key で知らせる（TJ-9b）。区間の中の消しは通る', async ({
    page,
  }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const { runOf } = await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    const html = () => frame.evaluate(() => (document.getElementById('list') as HTMLElement).innerHTML)
    await post(page, textStartMessage(nonce, 1, ids.list ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('list')
    const start = await html()
    // 2つめの項目の頭で Backspace、1つめの末尾で Delete、改行・書式: 枠の DOM は変えず、key を送る。
    // 本体の代わりに key_none を返して、待ちを解く。
    const press = async (k: string, name: string) => {
      const n = (await messages(page, nonce)).filter((m) => m.type === 'key' && m.key === name).length
      await page.keyboard.press(k)
      await expect
        .poll(async () => (await messages(page, nonce)).filter((m) => m.type === 'key' && m.key === name).length)
        .toBe(n + 1)
      await post(page, keyNoneMessage(nonce, 1))
    }
    // ul の中の項目をまたぐ消しは、枠の端ではない（中の別の区間に当たる）ので、key も送らずに断る。
    await caret(frame, 'list', 1, 0)
    await page.keyboard.press('Backspace')
    await caret(frame, 'list', 0, -1)
    await page.keyboard.press('Delete')
    expect((await messages(page, nonce)).some((m) => m.type === 'key')).toBe(false)
    await press('Enter', 'enter')
    await press('Shift+Enter', 'shift_enter')
    await press('ControlOrMeta+b', 'bold')
    expect(await html()).toBe(start)
    // 区間の中の消しは通る。
    await page.keyboard.press('Backspace')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === 'On')
    await page.keyboard.type('e')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === 'One')
    expect((await texts(page, nonce)).map((m) => [m.run, m.before, m.after])).toEqual([
      [runOf('One'), 'One', 'On'],
      [runOf('One'), 'On', 'One'],
    ])
    // 300 ms の内に消して足して元と同じ: 何も送らない。
    await page.keyboard.press('Backspace')
    await page.keyboard.type('e')
    await page.waitForTimeout(600)
    expect((await texts(page, nonce)).length).toBe(2)
    await page.keyboard.press('Escape')
    await waitFor(page, nonce, (m) => m.type === 'text_end')
  })

  test('全部消して打ち直す（描き直すまでは、同じ区間に入る）。崩れたら送らずに終わる', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const { runOf } = await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    await post(page, textStartMessage(nonce, 1, ids.c2 ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('c2')
    await caret(frame, 'c2', 0, -1)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === '')
    await page.keyboard.type('Yes')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === 'Yes')
    const ended = (await messages(page, nonce)).some((m) => m.type === 'text_end')
    expect(ended).toBe(false)
    // 全部を選んで打つ（印の前からの範囲も、同じ区間に入る）。
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Z')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === 'Z')
    // 単語ごとの消し（その単語だけ。前の空白は残す）。
    // 空白は打った時の書式（TJ-9d の rule）の合図なので、そこで 'Z ' が先に送られる。
    await page.keyboard.type(' ok')
    await waitFor(page, nonce, (m) => m.type === 'text' && m.after === 'Z ok')
    await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace')
    await expect.poll(async () => (await texts(page, nonce)).at(-1)?.after).toBe('Z ')
    expect(await frame.evaluate(() => document.querySelectorAll('#c2 *, #c1 *').length)).toBeLessThanOrEqual(1)
    const list = await texts(page, nonce)
    expect(new Set(list.map((m) => m.run))).toEqual(new Set([runOf('はい', 1)]))
    expect(list.map((m) => m.after)).toEqual(['', 'Yes', 'Z', 'Z ', 'Z ok', 'Z '])
    expect(await frame.evaluate(() => (document.getElementById('c1') as HTMLElement).textContent)).toBe('はい')

    // 骨組みが崩れた（Firefox で beforeinput の無い変更の代わりに、枠の中で節を外す）: 送らずに text_end。
    const sent = list.length
    await frame.evaluate(() => {
      const el = document.getElementById('c2') as HTMLElement
      el.append(document.createElement('span'))
      ;(el.firstChild as ChildNode).after(document.createTextNode('zz'))
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    })
    await waitFor(page, nonce, (m) => m.type === 'text_end')
    expect((await texts(page, nonce)).length).toBe(sent)
    expect(await frame.evaluate(() => document.querySelectorAll('[contenteditable]').length)).toBe(0)
  })

  test('input の無いまま骨組みが崩れても、Esc・取り消しのキーで送らない', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    const breakSilently = () =>
      frame.evaluate(() => {
        const el = document.getElementById('c2') as HTMLElement
        ;(el.firstChild as ChildNode).after(document.createTextNode('zz'), document.createElement('span'))
      })
    // Esc（残りを送って終わる道）。
    await post(page, textStartMessage(nonce, 1, ids.c2 ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('c2')
    await breakSilently()
    await page.keyboard.press('Escape')
    await waitFor(page, nonce, (m) => m.type === 'text_end')
    expect(await texts(page, nonce)).toEqual([])
    // 取り消しのキー（残りを送ってから本体へ知らせる道）。描き直して、もう一度。
    await draw(page, nonce, SRC, 2)
    const ids2 = await marksById(frame)
    await post(page, textStartMessage(nonce, 2, ids2.c2 ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('c2')
    await breakSilently()
    await page.keyboard.press('ControlOrMeta+z')
    await waitFor(page, nonce, (m) => m.type === 'text_end' && m.seq === 2)
    expect(await texts(page, nonce)).toEqual([])
    expect((await messages(page, nonce)).some((m) => m.type === 'key')).toBe(false)
  })

  test('貼り付け: 書式・改行のあるものは本体へ（枠では入れない）、1行の素の文字は枠で入れる。取り消し・やり直しのキーは、残りを送ってから本体へ知らせる', async ({
    page,
    browserName,
  }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    await post(page, textStartMessage(nonce, 1, ids.bold ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('bold')
    await caret(frame, 'bold', 0, -1)
    // 作り物の貼り付け（Firefox は ClipboardEvent の clipboardData を捨てるので、Chromium だけで中身を確かめる）。
    const paste = (plain: string, html: string | null) =>
      frame.evaluate(
        ({ plain, html }) => {
          const dt = new DataTransfer()
          dt.setData('text/plain', plain)
          if (html !== null) dt.setData('text/html', html)
          const el = document.getElementById('bold') as HTMLElement
          const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
          const carried = ev.clipboardData?.getData('text/plain') === plain
          el.dispatchEvent(ev)
          return { carried, prevented: ev.defaultPrevented }
        },
        { plain, html },
      )
    // 改行・書式のあるもの（TJ-9d から、書式を残す貼り付け）: 本体へ paste を送り、枠の文字は変えない。
    const formatted = await paste(' A\r\nB\nC', '<i>x</i>')
    expect(formatted.prevented).toBe(true)
    if (browserName === 'chromium') expect(formatted.carried).toBe(true)
    if (formatted.carried) {
      await waitFor(page, nonce, (m) => m.type === 'paste')
      // 本体が描き直さない時の合図（待ちを解く）。
      await post(page, keyNoneMessage(nonce, 1))
    }
    expect(await frame.evaluate(() => (document.getElementById('bold') as HTMLElement).textContent)).toBe('bold')
    // 1行の素の文字は、今のまま枠で入れる。
    const plain = await paste(' A', null)
    expect(plain.prevented).toBe(true)
    const word = plain.carried ? 'bold A' : 'bold'
    await expect
      .poll(() => frame.evaluate(() => (document.getElementById('bold') as HTMLElement).textContent))
      .toBe(word)
    expect(await frame.evaluate(() => document.querySelectorAll('#bold i, #bold br').length)).toBe(0)
    await page.keyboard.type('!')
    await page.keyboard.press('ControlOrMeta+z')
    await waitFor(page, nonce, (m) => m.type === 'key')
    const order = await kinds(page, nonce)
    // 取り消しの前に、打った分を送る（本体は、受けた順に入れてから戻す）。
    expect(order.slice(order.lastIndexOf('text'))).toEqual(['text', 'busy:false', 'key:undo'])
    expect((await texts(page, nonce)).at(-1)).toMatchObject({ before: 'bold', after: `${word}!` })
    // 枠の中では戻さない。
    expect(await frame.evaluate(() => (document.getElementById('bold') as HTMLElement).textContent)).toBe(`${word}!`)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await waitFor(page, nonce, (m) => m.type === 'key' && m.key === 'redo')
    // 焦点が外れたら終わる。
    await frame.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await waitFor(page, nonce, (m) => m.type === 'text_end')
  })

  test('日本語入力: 変換中は送らず busy を on、確定で送る（Chromium の IME の道）', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'CDP の日本語入力は Chromium だけ（Firefox は手で1回。SPEC v02 の S4）')
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const { runOf } = await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    await post(page, textStartMessage(nonce, 1, ids.c1 ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('c1')
    await caret(frame, 'c1', 0, -1)
    const cdp = await page.context().newCDPSession(page)
    for (const r of ['に', 'にほ', 'にほん'])
      await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await page.waitForTimeout(600)
    expect((await texts(page, nonce)).length).toBe(0)
    expect(await kinds(page, nonce)).toContain('busy:true')
    await cdp.send('Input.insertText', { text: '日本' })
    await waitFor(page, nonce, (m) => m.type === 'text')
    expect(await texts(page, nonce)).toEqual([
      { type: 'text', nonce, seq: 1, run: runOf('はい', 0), before: 'はい', after: 'はい日本' },
    ])
    await expect.poll(async () => (await kinds(page, nonce)).at(-1)).toBe('busy:false')
  })

  test('直せない要素の text_start でも text_end を返す（本体は描き直しを止めて待っている）', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await draw(page, nonce, SRC)
    await post(page, textStartMessage(nonce, 1, 399))
    await waitFor(page, nonce, (m) => m.type === 'text_end' && m.seq === 1)
    expect(await frame.evaluate(() => document.querySelectorAll('[contenteditable]').length)).toBe(0)
  })

  test('次の描きが来たら、知らせずにやめる（古い描きの text は送らない）', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await draw(page, nonce, SRC)
    const ids = await marksById(frame)
    await post(page, textStartMessage(nonce, 1, ids.title ?? 0))
    await expect.poll(() => frame.evaluate(() => document.activeElement?.id)).toBe('title')
    await caret(frame, 'title', 0, -1)
    await page.keyboard.type('x')
    await draw(page, nonce, SRC, 2)
    await page.waitForTimeout(500)
    const after = (await messages(page, nonce)).filter((m) => 'seq' in m && m.seq === 1 && m.type !== 'layout')
    expect(after.filter((m) => m.type === 'text' || m.type === 'text_end')).toEqual([])
  })
})
