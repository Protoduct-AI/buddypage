// スライドの枠の微調整（adjust。SPEC_slides_ext_v03 の 4.1・5.2・6.2、TJ-2）を、本物の workerd の中身の Worker で動かす
// （Chromium・Firefox）。本体の代わりは e2e/host-server.ts。写しは本体と同じ `annotateAdjust`（@app/shared）で作る。
// 本体の受け口（TJ-4）はまだ無いので、送る・受けるはテストの中で最小に書く（slide-guard.spec.ts と同じ形）。
import { expect, type Frame, type Page, test } from '@playwright/test'
import { annotateAdjust } from '../../shared/src/html-runs'
import { bpChartInk, renderBpCharts } from '../../slides/src/bp-chart'
import {
  type ElBox,
  hitRequest,
  newNonce,
  parseSlideFrameMessage,
  previewMessage,
  type SlideFrameMessage,
  type SlidePreviewSet,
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

/** 本体役の殻と、中身のオリジンの決まった道（枠・束・書体）と blob:・data: のほかへの要求。 */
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

/** 本体から枠へ1通（`'*'` 宛て。受け手が送り手と印を確かめる）。 */
async function post(page: Page, msg: unknown) {
  await page.evaluate((m) => {
    ;(window as unknown as { __frame: HTMLIFrameElement }).__frame.contentWindow?.postMessage(m, '*')
  }, msg)
}

type Layout = Extract<SlideFrameMessage, { type: 'layout' }>
const layouts = async (page: Page, nonce: string, seq: number) =>
  (await messages(page, nonce)).filter((m): m is Layout => m.type === 'layout' && m.seq === seq)

/** adjust で描いて、`rendered` と最初の `layout` を待つ。写しは本体と同じ作り方。 */
async function drawAdjust(page: Page, nonce: string, src: string, seq = 1, css = '') {
  // 印はグラフを描く前のソースに付ける（TJ-1 からの引き継ぎ。描いた SVG の中には印を付けない）。
  const marked = annotateAdjust(src, seq)
  const tags = marked.tags
  const html = renderBpCharts(marked.html, INK, { cannotDraw: 'グラフを描けませんでした。' })
  await post(page, { type: 'slide', nonce, seq, mode: 'adjust', html, css, vars: {}, images: [] })
  await waitFor(page, nonce, (m) => m.type === 'rendered' && m.seq === seq)
  const [first] = await waitFor(page, nonce, (m) => m.type === 'layout' && m.seq === seq)
  return { tags, layout: first as Layout }
}

/** 枠の中の id → 印の番号。 */
const marksById = (frame: Frame) =>
  frame.evaluate(() => {
    const out: Record<string, number> = {}
    for (const e of Array.from(document.querySelectorAll('[id][data-bp-el]')))
      out[e.id] = Number(e.getAttribute('data-bp-el'))
    return out
  })

const boxOf = (items: ElBox[], el: number | undefined) => {
  const b = items.find((x) => x.el === el)
  if (!b) throw new Error(`no box ${el}`)
  return b
}

const INK = bpChartInk({ bg: '#ffffff', text: '#0d0d0d', muted: '#666666', accent: '#c2410c' })

const SRC = [
  '<div id="root" style="position:absolute;left:0;top:0;width:1280px;height:720px">',
  '<div id="row" style="display:flex;width:600px;height:100px;position:absolute;left:40px;top:40px">',
  '<p id="a" style="margin:0;width:200px;height:100px;color:#ff0000;background:rgb(0 0 255 / 50%)">Alpha</p>',
  '<p id="b" style="margin:0;width:200px;height:100px;flex:1 1 auto">Beta</p>',
  '</div>',
  '<div id="holder" style="position:absolute;left:40px;top:200px;width:300px;height:200px">',
  '<section id="plain" style="width:200px;height:100px"><i id="abs" style="position:absolute;left:0;top:0;width:10px;height:10px"></i></section>',
  '</div>',
  '<div id="scaled" style="position:absolute;left:700px;top:200px;width:400px;height:200px;transform:scale(0.5);transform-origin:0 0">',
  '<b id="inner" style="display:block;width:100px;height:50px;translate:12px 3px">in</b>',
  '</div>',
  '<div id="turned" style="position:absolute;left:700px;top:500px;width:100px;height:100px;rotate:10deg"><span id="leaf">x</span></div>',
  '<bp-chart id="chart" w="200" h="100" style="position:absolute;left:400px;top:500px">type: bar\nk,v\nA,1\nB,2\n</bp-chart>',
  '</div>',
].join('')

test.describe('枠の微調整（adjust）', () => {
  test('描いた後に layout: 印つきの要素の箱（親子・並び方・拡大・translate・色・anch・bp-chart の塊）', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, frame } = await mount(page)
    const { tags, layout } = await drawAdjust(page, nonce, SRC)
    const ids = await marksById(frame)
    // 印は、本体の写しの開きタグと同じ数・同じ番号（svg の中は付けない）。
    expect(layout.items.map((x) => x.el).sort((p, q) => p - q)).toEqual(tags.map((t) => t.el))
    const items = layout.items
    const a = boxOf(items, ids.a)
    expect(a).toMatchObject({ up: ids.row, n: 1, pf: 'row', d: 'block', txt: true, c: '#ff0000', bg: '#0000ff80' })
    expect(a).toMatchObject({ x: 40, y: 40, w: 200, h: 100, lw: 200, lh: 100, sx: 1, sy: 1, tr: [0, 0], pos: 'static' })
    expect(boxOf(items, ids.row).inside).toEqual([ids.a, ids.b])
    expect(boxOf(items, ids.root).up).toBeNull()
    // 中に、基準を持たない absolute の子がある（translate を足すと子が飛ぶ）。親が基準なら飛ばない。
    expect(boxOf(items, ids.plain).anch).toBe(true)
    expect(boxOf(items, ids.holder).anch).toBe(false)
    expect(boxOf(items, ids.abs).pos).toBe('absolute')
    // 拡大の中: 見えている箱は半分、並びの大きさはそのまま。translate は px 2つ。
    const inner = boxOf(items, ids.inner)
    expect(inner).toMatchObject({ sx: 0.5, sy: 0.5, lw: 100, lh: 50, w: 50, h: 25, tr: [12, 3] })
    // 回転の中は、拡大を言わない（0）。
    expect(boxOf(items, ids.leaf)).toMatchObject({ sx: 0, sy: 0, d: 'inline' })
    // bp-chart は塊（0b。BASE_CSS の bp-chart{display:block}）。
    expect(boxOf(items, ids.chart)).toMatchObject({ d: 'block', w: 200, h: 100 })
    // グラフの SVG は描けていて、その中に印は無い。
    expect(
      await frame.evaluate(() => [
        document.querySelectorAll('#chart svg').length,
        document.querySelectorAll('#chart [data-bp-el]').length,
      ]),
    ).toEqual([1, 0])
    expect(await frame.evaluate(() => getComputedStyle(document.querySelector('bp-chart') as Element).display)).toBe(
      'block',
    )
    expect(watch.csp).toEqual([])
    expect(await frame.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([])
    expect(outsideRequests(watch)).toEqual([])
  })

  test('祖先の拡大: 行列と scale・zoom を掛ける。裏返し・180 度・ゆがみ・個別の回転は 0。小さい祖先でもちょうど', async ({
    page,
  }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const wrap = (id: string, style: string) =>
      `<div style="position:absolute;left:100px;top:100px;width:400px;height:300px;transform-origin:0 0;${style}"><b id="${id}" style="display:block;width:40px;height:20px">x</b></div>`
    const src = [
      wrap('half', 'transform:scale(0.5)'),
      // 幅 10.5px の親を通す（offsetWidth の丸めに左右されない）。
      '<div style="position:absolute;left:600px;top:100px;width:400px;height:300px;transform-origin:0 0;transform:scale(0.5)">' +
        '<div style="width:10.5px;height:10.5px"><b id="small" style="display:block;width:40px;height:20px">x</b></div></div>',
      wrap('both', 'transform:scale(2,0.5);scale:1.5'),
      wrap('flipx', 'transform:scaleX(-1)'),
      wrap('r180', 'transform:rotate(180deg)'),
      wrap('negscale', 'scale:-1 1'),
      wrap('skew', 'transform:skewX(10deg)'),
      wrap('rot', 'rotate:90deg'),
      wrap('three', 'transform:rotateY(20deg)'),
    ].join('')
    const { layout } = await drawAdjust(page, nonce, src)
    const ids = await marksById(frame)
    const s = (id: string) => {
      const b = boxOf(layout.items, ids[id])
      return [b.sx, b.sy]
    }
    expect(s('half')).toEqual([0.5, 0.5])
    expect(s('small')).toEqual([0.5, 0.5])
    expect(s('both')).toEqual([3, 0.75])
    for (const id of ['flipx', 'r180', 'negscale', 'skew', 'rot', 'three'])
      expect({ id, s: s(id) }).toEqual({ id, s: [0, 0] })
  })

  test('anch: 箱の無い absolute の子と、content-visibility の中の子は数えない', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const src = [
      '<section id="none" style="width:100px;height:50px"><i style="position:absolute;display:none"></i></section>',
      '<section id="deep" style="width:100px;height:50px"><div style="display:none"><i style="position:absolute;width:5px;height:5px"></i></div></section>',
      '<section id="cv" style="width:100px;height:50px"><div style="content-visibility:auto;width:50px;height:20px"><i style="position:absolute;width:5px;height:5px"></i></div></section>',
      '<section id="fixed" style="position:relative;width:100px;height:50px"><i style="position:fixed;width:5px;height:5px"></i></section>',
    ].join('')
    const { layout } = await drawAdjust(page, nonce, src)
    const ids = await marksById(frame)
    expect(boxOf(layout.items, ids.none).anch).toBe(false)
    expect(boxOf(layout.items, ids.deep).anch).toBe(false)
    expect(boxOf(layout.items, ids.cv).anch).toBe(false)
    // relative は absolute の基準だが、fixed の基準ではない（translate を足すと、fixed の子が飛ぶ）。
    expect(boxOf(layout.items, ids.fixed).anch).toBe(true)
  })

  test('hit: 押した点から上へ、深い方から。外れた点は空', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await drawAdjust(page, nonce, SRC)
    const ids = await marksById(frame)
    await post(page, hitRequest(nonce, 1, 5, 60, 60))
    const [h] = await waitFor(page, nonce, (m) => m.type === 'hit' && m.id === 5)
    expect(h).toEqual({ type: 'hit', nonce, seq: 1, id: 5, els: [ids.a, ids.row, ids.root] })
    // svg の中を押しても、印つきの塊（bp-chart）から。
    await post(page, hitRequest(nonce, 1, 6, 450, 550))
    const [h2] = await waitFor(page, nonce, (m) => m.type === 'hit' && m.id === 6)
    expect(h2).toMatchObject({ els: [ids.chart, ids.root] })
  })

  test('preview: 当てた量は重ならない。大きさは border-box と flex:none。null で元の style に戻る。layout は間引く', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, frame } = await mount(page)
    const { layout } = await drawAdjust(page, nonce, SRC)
    const ids = await marksById(frame)
    const a0 = boxOf(layout.items, ids.a)
    const send = (el: number | null, set?: SlidePreviewSet) => post(page, previewMessage(nonce, 1, el, set))
    const last = async () => (await layouts(page, nonce, 1)).at(-1) as Layout

    await send(ids.a ?? 0, { translate: [10, 20] })
    await expect.poll(async () => boxOf((await last()).items, ids.a).x).toBe(a0.x + 10)
    // 2回目は、元からの量（足し算にならない）。
    await send(ids.a ?? 0, { translate: [30, 5] })
    await expect.poll(async () => boxOf((await last()).items, ids.a).y).toBe(a0.y + 5)
    expect(boxOf((await last()).items, ids.a)).toMatchObject({ x: a0.x + 30, tr: [30, 5] })

    const cssOf = () =>
      frame.evaluate((el) => (document.querySelector(`[data-bp-el="${el}"]`) as HTMLElement).style.cssText, ids.b)
    const bCss = await cssOf()
    // flex の横並びの中で幅: flex:none と border-box（b は flex:1 だが、当てた幅のとおり）。
    await send(ids.b ?? 0, { width: 120 })
    await expect.poll(async () => boxOf((await last()).items, ids.b).w).toBe(120)
    expect(
      await frame.evaluate((el) => {
        const e = document.querySelector(`[data-bp-el="${el}"]`) as HTMLElement
        // flex: none は、ブラウザーが 0 0 auto と書き直す。
        return [e.style.flexGrow, e.style.flexShrink, e.style.flexBasis, e.style.boxSizing, e.style.width]
      }, ids.b),
    ).toEqual(['0', '0', 'auto', 'border-box', '120px'])
    // 別の要素に移ると、前の要素の仮の見た目は外れる（元の style の値に戻る）。
    expect(boxOf((await last()).items, ids.a).x).toBe(a0.x)
    await send(null)
    await expect.poll(async () => boxOf((await last()).items, ids.b).w).toBe(boxOf(layout.items, ids.b).w)
    expect(await cssOf()).toBe(bCss)

    // 間引き: 続けて 20 通でも、layout は 100 ms に1回まで（最後の量は必ず届く）。
    const before = (await layouts(page, nonce, 1)).length
    const t0 = Date.now()
    for (let i = 1; i <= 20; i++) await send(ids.a ?? 0, { translate: [i, 0] })
    const elapsed = Date.now() - t0
    await expect.poll(async () => boxOf((await last()).items, ids.a).tr).toEqual([20, 0])
    const sent = (await layouts(page, nonce, 1)).length - before
    expect(sent).toBeLessThanOrEqual(Math.ceil(elapsed / 100) + 2)
    expect(watch.csp).toEqual([])
    expect(outsideRequests(watch)).toEqual([])
  })

  test('箱が全部 0×0 の時（枠が見えない間に描いた）、枠が大きさを持ったら layout を送り直す（TJ-4 の引き継ぎ）', async ({
    page,
  }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    const setDisplay = (d: string) =>
      page.evaluate((v) => {
        ;(window as unknown as { __frame: HTMLIFrameElement }).__frame.style.display = v
      }, d)
    await setDisplay('none')
    const { layout } = await drawAdjust(page, nonce, SRC)
    const ids = await marksById(frame)
    expect(boxOf(layout.items, ids.a)).toMatchObject({ x: 0, y: 0, w: 0, h: 0 })
    // 本体の測り直し（preview）が無くても、枠だけで送り直す。
    await setDisplay('block')
    await expect
      .poll(async () => boxOf(((await layouts(page, nonce, 1)).at(-1) as Layout).items, ids.a))
      .toMatchObject({ x: 40, y: 40, w: 200, h: 100 })
    // 測れた後は、同じ大きさのままなら送らない。
    const n = (await layouts(page, nonce, 1)).length
    await page.waitForTimeout(300)
    expect((await layouts(page, nonce, 1)).length).toBe(n)
  })

  test('text_start: その要素だけ打てる。Esc か焦点が外れたら text_end', async ({ page }) => {
    await openHost(page)
    const { nonce, frame } = await mount(page)
    await drawAdjust(page, nonce, SRC)
    const ids = await marksById(frame)
    const editable = () =>
      frame.evaluate(() => Array.from(document.querySelectorAll('[contenteditable]'), (e) => e.id).join(','))
    await post(page, textStartMessage(nonce, 1, ids.a ?? 0, 60, 60))
    await expect.poll(editable).toBe('a')
    expect(await frame.evaluate(() => document.activeElement?.id)).toBe('a')
    await page.keyboard.press('Escape')
    await waitFor(page, nonce, (m) => m.type === 'text_end' && m.seq === 1)
    expect(await editable()).toBe('')
    // 焦点が外れても終わる。
    await post(page, textStartMessage(nonce, 1, ids.b ?? 0))
    await expect.poll(editable).toBe('b')
    await frame.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await expect.poll(async () => (await messages(page, nonce)).filter((m) => m.type === 'text_end').length).toBe(2)
    expect(await editable()).toBe('')
    // 打った文字を本体へ渡すのは TG-6（ここでは送らない）。
    expect((await messages(page, nonce)).filter((m) => m.type === 'text').length).toBe(0)
  })

  test('adjust でない描き・古い seq・401 個め以降は、答えない', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(page)
    // edit の描きでは、adjust の1通を捨てる（layout も出さない）。
    const { html } = annotateAdjust(SRC, 1)
    await post(page, { type: 'slide', nonce, seq: 1, mode: 'edit', html, css: '', vars: {}, images: [] })
    await waitFor(page, nonce, (m) => m.type === 'rendered' && m.seq === 1)
    await post(page, hitRequest(nonce, 1, 1, 60, 60))
    // 次の描き（adjust）。古い seq の hit は答えない。今の seq は答える。
    await drawAdjust(page, nonce, SRC, 2)
    await post(page, hitRequest(nonce, 1, 2, 60, 60))
    await post(page, hitRequest(nonce, 2, 3, 60, 60))
    await waitFor(page, nonce, (m) => m.type === 'hit' && m.id === 3)
    const hits = (await messages(page, nonce)).filter((m) => m.type === 'hit')
    expect(hits.map((m) => (m.type === 'hit' ? m.id : -1))).toEqual([3])
    expect((await layouts(page, nonce, 1)).length).toBe(0)

    // 401 個め以降の要素は、箱も hit も言わない。
    const many = `<div id="wrap">${Array.from({ length: 410 }, (_, i) => `<i id="e${i}" style="display:block;height:1px"></i>`).join('')}</div>`
    const { layout } = await drawAdjust(page, nonce, many, 3)
    expect(layout.items.length).toBe(400)
    expect(Math.max(...layout.items.map((x) => x.el))).toBe(399)
    expect(boxOf(layout.items, 0).inside.length).toBe(401)
  })
})
