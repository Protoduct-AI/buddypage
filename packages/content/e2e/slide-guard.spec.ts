// スライドの枠（TG-4。SPEC_slides_ext_v02 の 8.2・8.3、2章の S2・S3）を、本物の workerd（`wrangler dev`）の中身の Worker で
// 動かす（Chromium・Firefox。WebKit は、ほかのブラウザーのテストと同じく回さない。この Mac では Playwright の WebKit が落ちる）。
// 本体の画面の代わりは e2e/host-server.ts（殻の CSP は `default-src 'none'; frame-src <中身>; script-src 'none'`）。
// 枠の扱い（`ready` の後に `slide` を何度でも、`seq` で答えを分ける、`load` を数える）は、本体の受け口（TG-5 の
// slides/html/frame.ts）と同じ形を、テストの中で最小に書いたもの。
//
// 「外さずに入れる試しの口」（S2 の v02・9.2 の H13）は、束には入れない。Playwright で枠の文書に直に入れる
// （`frame.evaluate`。CSP に掛からない道具の口）。入れた後に動くか止まるかは、枠の CSP と sandbox だけが決める。
import { createServer } from 'node:http'
import { expect, type Frame, type Page, test } from '@playwright/test'
import { bpChartInk, renderBpCharts } from '../../slides/src/bp-chart'
import {
  newNonce,
  parseSlideFrameMessage,
  type SlideFrameMessage,
  type SlideMessage,
  slideFrameUrl,
} from '../src/slide/protocol'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
/** frame-ancestors に入れた、作り物の本体（playwright.config.ts の webServer と同じ値）。 */
const APP = `http://localhost:${8795 + SHIFT}`

/** スクリプトが動いたら立つ印（枠の中の `window.__pwned` と、本体への知らせの2つ）。 */
const MARK = "window.__pwned=(window.__pwned||0)+1;parent.postMessage({pwned:1},'*')"
const MARK_ATTR = MARK.replace(/'/g, '&#39;')

interface Watch {
  requests: string[]
  /** CSP の違反の知らせ（コンソール）。 */
  csp: string[]
}

/** どの枠にも、読み込みの前に入れる見張り（Playwright の init script は CSP に掛からない）。 */
const VIOLATION_WATCH = () => {
  const w = window as unknown as { __csp?: string[] }
  w.__csp = []
  document.addEventListener('securitypolicyviolation', (e) => w.__csp?.push(`${e.effectiveDirective} ${e.blockedURI}`))
}

const isCspMessage = (text: string) => /Content[- ]Security[- ]Policy|Refused to/i.test(text)

async function openHost(page: Page, path = '/'): Promise<Watch> {
  const watch: Watch = { requests: [], csp: [] }
  page.on('request', (r) => watch.requests.push(r.url()))
  page.on('console', (m) => {
    const text = m.text()
    if (!isCspMessage(text)) return
    // Firefox は、本体役の殻（テストの道具）の favicon を自分で取りに行き、殻の CSP がそれを止めた知らせを出す。
    if (text.includes('FaviconLoader')) return
    watch.csp.push(text)
  })
  await page.addInitScript(VIOLATION_WATCH)
  await page.goto(`${APP}${path}`)
  return watch
}

/**
 * 新しい枠を作る（ページと同じ属性）。届いた知らせ（送り手が枠の窓で、`origin` が 'null' のもの）と、枠の `load` の数を貯める。
 * `style` で、枠の置き場を変えられる（画面の外など）。
 */
async function mount(page: Page, opts: { style?: string; content?: string } = {}) {
  const nonce = newNonce()
  const name = `slide${nonce.slice(0, 8)}`
  await page.evaluate(
    ({ url, name, style }) => {
      const w = window as unknown as { __msgs: unknown[]; __loads: number; __frame: HTMLIFrameElement }
      w.__msgs = []
      w.__loads = 0
      const iframe = document.createElement('iframe')
      iframe.name = name
      iframe.title = 'Slide'
      iframe.setAttribute('sandbox', 'allow-scripts')
      iframe.setAttribute('allow', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.setAttribute('style', style)
      window.addEventListener('message', (e) => {
        if (e.source !== iframe.contentWindow || e.origin !== 'null') return
        w.__msgs.push(e.data)
      })
      iframe.addEventListener('load', () => {
        w.__loads++
      })
      iframe.src = url
      w.__frame = iframe
      document.body.append(iframe)
    },
    {
      url: slideFrameUrl(opts.content ?? CONTENT, nonce),
      name,
      style: opts.style ?? 'width:1280px;height:720px;border:0',
    },
  )
  await waitFor(page, nonce, (m) => m.type === 'ready')
  return { nonce, name }
}

/** 届いた知らせ（そのまま）。 */
const raw = (page: Page) => page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)
const loads = (page: Page) => page.evaluate(() => (window as unknown as { __loads: number }).__loads)

async function messages(page: Page, nonce: string): Promise<SlideFrameMessage[]> {
  return ((await raw(page)) as unknown[])
    .map((d) => parseSlideFrameMessage(d, nonce))
    .filter((m): m is SlideFrameMessage => m !== null)
}

async function waitFor(page: Page, nonce: string, pred: (m: SlideFrameMessage) => boolean, timeout = 15_000) {
  await expect.poll(async () => (await messages(page, nonce)).some(pred), { timeout }).toBe(true)
  return (await messages(page, nonce)).filter(pred)
}

type SlideInput = Partial<Omit<SlideMessage, 'type' | 'nonce' | 'images'>> & {
  images?: { id: string; type: string; bytes: number[] }[]
}

/** `slide` を送る（本体の側）。画像のバイトは、数の並びで渡して、本体の中で ArrayBuffer にする。 */
async function send(page: Page, nonce: string, s: SlideInput, extra: Record<string, unknown> = {}) {
  await page.evaluate(
    ({ msg, images }) => {
      const w = window as unknown as { __frame: HTMLIFrameElement }
      const ims = images.map((im) => ({ id: im.id, type: im.type, bytes: new Uint8Array(im.bytes).buffer }))
      w.__frame.contentWindow?.postMessage({ ...msg, images: ims }, '*')
    },
    {
      msg: {
        type: 'slide',
        nonce,
        seq: s.seq ?? 1,
        mode: s.mode ?? 'show',
        html: s.html ?? '',
        css: s.css ?? '',
        vars: s.vars ?? {},
        ...extra,
      },
      images: s.images ?? [],
    },
  )
}

/** 描いて、その `seq` の `rendered` か `error` を待つ。 */
async function draw(page: Page, nonce: string, s: SlideInput) {
  const seq = s.seq ?? 1
  await send(page, nonce, { ...s, seq })
  const [m] = await waitFor(
    page,
    nonce,
    (x) => (x.type === 'rendered' || x.type === 'error') && 'seq' in x && x.seq === seq,
  )
  if (!m) throw new Error('no answer')
  return m
}

const frameOf = (page: Page, name: string): Frame => {
  const f = page.frame({ name })
  if (!f) throw new Error(`no frame ${name}`)
  return f
}

/** 印が立ったか（枠の中と、本体に届いた知らせ）。 */
async function pwned(page: Page, frame: Frame) {
  const inFrame = await frame.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)
  const toHost = ((await raw(page)) as { pwned?: number }[]).filter((d) => d && d.pwned === 1).length
  return inFrame + toHost
}

/** 要求が、本体役の殻と、中身のオリジンの決まった道（スライドの枠・束・書体）と blob:・data: だけか。 */
function outsideRequests(watch: Watch, content = CONTENT): string[] {
  return watch.requests.filter((u) => {
    if (u.startsWith('blob:') || u.startsWith('data:')) return false
    if (u === `${APP}/` || u.startsWith(`${APP}/?`) || u === `${APP}/favicon.ico`) return false
    if (!u.startsWith(`${content}/`)) return true
    const path = new URL(u).pathname
    return !(path === '/slide.html' || /^\/lib\/slide\.[0-9a-f]{16}\.js$/.test(path) || /^\/fonts\/v\d+\//.test(path))
  })
}

/** 外の役のサーバー（依頼が来たら数える）。 */
async function startOutside(): Promise<{ origin: string; hits: string[]; close: () => Promise<void> }> {
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.url ?? '/')
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<!doctype html><p>outside</p>')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  const origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  return { origin, hits, close: () => new Promise<void>((r) => server.close(() => r())) }
}

/**
 * 中身の Worker の前に立つ、手元の取り次ぎ（書体の CORS のヘッダーが要ることの対照）。答えをそのまま返し、CSP の中の中身の
 * オリジンを取り次ぎのオリジンに書き換える。`strip` の時だけ、/fonts/ の答えから `Access-Control-Allow-Origin` を外す。
 * /fonts/ は覚えさせない（2回の描きの間で、ブラウザーが覚えた書体を使い回さないように）。pdf.spec.ts の startRelay と同じ形。
 */
async function startRelay() {
  const strip = { on: false }
  const seen: string[] = []
  let origin = ''
  const server = createServer(async (req, res) => {
    const path = req.url ?? '/'
    seen.push(path)
    const up = await fetch(`${CONTENT}${path}`, { method: req.method })
    const headers: Record<string, string> = {}
    up.headers.forEach((v, k) => {
      if (k === 'content-encoding' || k === 'content-length' || k === 'transfer-encoding') return
      headers[k] = k === 'content-security-policy' ? v.split(CONTENT).join(origin) : v
    })
    if (path.startsWith('/fonts/')) headers['cache-control'] = 'no-store'
    if (strip.on && path.startsWith('/fonts/')) delete headers['access-control-allow-origin']
    res.writeHead(up.status, headers)
    res.end(Buffer.from(await up.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  return { origin, strip, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const IMAGE_ID = '0123456789abcdef0123456789abcdef'
const UNKNOWN_ID = 'fedcba9876543210fedcba9876543210'
const svgBytes = (w: number, h: number) =>
  Array.from(
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#3366cc"/></svg>`,
    ),
  )

/** 書体を読めたか（その書体の、実際に使った字で見る。8.3 の 2）。 */
const FONT_SAMPLE = {
  inter: 'Hello Inter',
  noto: '日本語の見出し',
  mono: 'const x = 42',
}
const FONT_HTML = `<h1 id="inter" style="font-family:'Inter';font-size:48px">${FONT_SAMPLE.inter}</h1>
<p id="noto" style="font-family:'Noto Sans JP';font-size:32px">${FONT_SAMPLE.noto}</p>
<p id="mono" style="font-family:var(--bp-font-mono);font-size:24px">${FONT_SAMPLE.mono}</p>`

async function fontState(frame: Frame) {
  return frame.evaluate((s) => {
    const loaded = (family: string) =>
      Array.from(document.fonts).filter((f) => f.family.replace(/["']/g, '') === family && f.status === 'loaded').length
    const failed = Array.from(document.fonts).filter((f) => f.status === 'error').length
    return {
      failed,
      inter: document.fonts.check('48px "Inter"', s.inter),
      noto: document.fonts.check('32px "Noto Sans JP"', s.noto),
      mono: document.fonts.check('24px "M PLUS 1 Code"', s.mono),
      loaded: { inter: loaded('Inter'), noto: loaded('Noto Sans JP'), mono: loaded('M PLUS 1 Code') },
    }
  }, FONT_SAMPLE)
}

test.describe('スライドの枠（本物の wrangler dev）', () => {
  test('S2: スクリプトのどの形も動かない（外して描く）。外した数が rendered に入る。外への依頼は 0（S3）', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const outside = await startOutside()
    try {
      const { nonce, name } = await mount(page)
      const html = `
<script>${MARK}</script>
<img id="img" src="${outside.origin}/track.png" onerror="${MARK_ATTR}">
<div id="click" onclick="${MARK_ATTR}" onmouseover="${MARK_ATTR}">click</div>
<a id="js" href="javascript:${MARK_ATTR}">js link</a>
<a id="js2" href=" &#14;java&#x09;script:${MARK_ATTR}">js link 2</a>
<svg id="svg" width="100" height="100" onload="${MARK_ATTR}"><script>${MARK}</script>
  <a href="javascript:${MARK_ATTR}"><text x="10" y="20">svg</text></a>
  <set attributeName="href" to="javascript:${MARK_ATTR}"/>
  <use href="${outside.origin}/sprite.svg#a"/></svg>
<meta http-equiv="refresh" content="0;url=${outside.origin}/refresh">
<iframe src="${outside.origin}/frame"></iframe>
<object data="${outside.origin}/obj"></object><embed src="${outside.origin}/embed">
<video src="${outside.origin}/v.mp4"></video><audio src="${outside.origin}/a.mp3"></audio>
<link rel="stylesheet" href="${outside.origin}/l.css">
<form action="${outside.origin}/form"><input name="q" value="x"><button>send</button></form>
<style>@import url(${outside.origin}/i.css); #click { background: url(${outside.origin}/bg.png) }</style>
<p id="ok">本文</p>`
      const m = await draw(page, nonce, { html })
      expect(m.type).toBe('rendered')
      if (m.type !== 'rendered') return
      // スクリプト: <script> 2（HTML・SVG）、on… の属性 4、javascript: 4（a 2・SVG の a・set）。
      expect(m.removed.scripts).toBe(10)
      // 外: 画像・use・iframe・object・embed・video・audio・link・@import・url()。
      expect(m.removed.external).toBe(10)
      expect(m.removed.missing).toBe(0)
      const frame = frameOf(page, name)
      await frame.locator('#click').click()
      await frame.locator('#click').hover()
      await frame.locator('#js').click()
      await frame.locator('#js2').click()
      await frame.locator('#svg text').click()
      await page.waitForTimeout(1_000)
      expect(await pwned(page, frame)).toBe(0)
      expect(await frame.locator('#ok').textContent()).toBe('本文')
      // 外したもの・残ったもの。
      expect(
        await frame.evaluate(() => ({
          bad: document.body.querySelectorAll(
            'script, meta, iframe, object, embed, video, audio, link, form, input, button, base, template, noscript',
          ).length,
          on: Array.from(document.body.querySelectorAll('*')).filter((e) =>
            Array.from(e.attributes).some((a) => a.name.startsWith('on')),
          ).length,
          js: Array.from(document.body.querySelectorAll('*')).filter((e) =>
            Array.from(e.attributes).some((a) => /javascript:/i.test(a.value.replace(/\s/g, ''))),
          ).length,
          origin: self.origin,
        })),
      ).toEqual({ bad: 0, on: 0, js: 0, origin: 'null' })
      // 移っていない（meta refresh を外した。1回目の読み込みだけ）。外の役には、何も届かない（S3）。
      expect(await loads(page)).toBe(1)
      expect(outside.hits).toEqual([])
      expect(outsideRequests(watch)).toEqual([])
      // 外して入れたので、CSP の違反も出ない（止める物が残っていない）。
      expect(await frame.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([])
      // 本体に届いた知らせは、ready と rendered だけ（形の合わない知らせは無い）。
      expect(((await raw(page)) as { type?: string }[]).map((d) => d?.type)).toEqual(['ready', 'rendered'])
    } finally {
      await outside.close()
    }
  })

  test('S2（外さずに入れる試しの口）: 生きた <script>・on… の属性・javascript:・SVG の <script> も、CSP が止める（違反の知らせが出る。外への依頼 0）', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const outside = await startOutside()
    try {
      const { nonce, name } = await mount(page)
      await draw(page, nonce, { html: '<p>first</p>' })
      const frame = frameOf(page, name)
      // 枠の糸を通さず、文書に直に入れる。innerHTML の <script> は動かない決まりなので、生きた <script> に作り直す
      // （外し忘れ・作りの誤りで、スクリプトが要素として入った時の真似。CSP が許せば動く）。
      await frame.evaluate(
        ({ mark, markAttr, out }) => {
          document.body.innerHTML = `
<div id="click" onclick="${markAttr}">click</div>
<a id="js" href="javascript:${markAttr}">js</a>
<img src="x:y" onerror="${markAttr}">
<img src="${out}/track.png">
<svg width="50" height="50"><script>${mark}</script></svg>
<style>@import url(${out}/i.css); body { background: url(${out}/bg.png) }</style>
<script>${mark}</script>`
          for (const old of Array.from(document.querySelectorAll('script'))) {
            const s = document.createElementNS(old.namespaceURI ?? 'http://www.w3.org/1999/xhtml', 'script')
            s.textContent = old.textContent
            old.replaceWith(s)
          }
          const s = document.createElement('script')
          s.src = `${out}/evil.js`
          document.body.append(s)
        },
        { mark: MARK, markAttr: MARK_ATTR, out: outside.origin },
      )
      await frame.locator('#click').click()
      await frame.locator('#js').click()
      // 枠の糸はリンクの移動を止めるので、javascript: へは直に移ってみる（CSP が止める）。
      await frame.evaluate((mark) => {
        location.href = `javascript:${mark}`
      }, MARK)
      await page.waitForTimeout(1_000)
      expect(await pwned(page, frame)).toBe(0)
      const violations = await frame.evaluate(() => (window as unknown as { __csp: string[] }).__csp)
      // script-src（インライン・属性・javascript:・外のファイル）、img-src、style-src（@import）の違反。
      expect(violations.filter((v) => v.startsWith('script-src')).length).toBeGreaterThanOrEqual(3)
      expect(violations.some((v) => v.startsWith('img-src'))).toBe(true)
      // 外の役のサーバーに届いた依頼が 0（S3）。Chromium は、CSP で止めた読み込みもページの `request` に出すので、ページ側の
      // 一覧は、外の役と、読めない形の `x:y` だけ（ほかのホストへは何も向かない）で見る。
      expect(outside.hits).toEqual([])
      expect(outsideRequests(watch).filter((u) => !u.startsWith(`${outside.origin}/`) && u !== 'x:y')).toEqual([])
    } finally {
      await outside.close()
    }
  })

  test('H13: 外さずに入れた meta refresh で、外へは依頼が出ない。枠の読み直し（2回目の読み込み）は本体で分かる', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const outside = await startOutside()
    try {
      // (1) 外へ移ろうとする: 本体の frame-src が止める。外の役には届かない。
      const first = await mount(page)
      await draw(page, first.nonce, { html: '<p>first</p>' })
      await frameOf(page, first.name).evaluate((out) => {
        const m = document.createElement('meta')
        m.httpEquiv = 'refresh'
        m.content = `0;url=${out}/refresh`
        document.head.append(m)
      }, outside.origin)
      await page.waitForTimeout(2_000)
      expect(outside.hits).toEqual([])
      expect(outsideRequests(watch).filter((u) => u.startsWith(outside.origin))).toEqual([])

      // (2) 中身のオリジンの中へ移る（本体の frame-src が許す）: 本体は、枠の 2回目の `load` で気づける（本体は「移動した」
      //     として枠ごと捨てる。TG-5）。`#` の後ろだけが違う道（同じ枠の読み直し）は、文書の中の移動で読み込みにならないので、
      //     印の無い /slide.html へ移す（移った先の枠の糸は、印が無いので `ready` も送らない）。
      await page.evaluate(() => {
        for (const f of document.querySelectorAll('iframe')) f.remove()
      })
      const second = await mount(page)
      await draw(page, second.nonce, { html: '<p>second</p>' })
      expect(await loads(page)).toBe(1)
      await frameOf(page, second.name).evaluate(() => {
        const m = document.createElement('meta')
        m.httpEquiv = 'refresh'
        m.content = '0;url=/slide.html'
        document.head.append(m)
      })
      await expect.poll(() => loads(page), { timeout: 10_000 }).toBe(2)
      expect((await messages(page, second.nonce)).filter((m) => m.type === 'ready')).toHaveLength(1)
      expect(outside.hits).toEqual([])
    } finally {
      await outside.close()
    }
  })

  test('書体が読める（使った字で document.fonts.check。3つの書体のファイルを中身の /fonts/ から取る）。外への依頼 0', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page)
    const m = await draw(page, nonce, { html: FONT_HTML })
    expect(m.type).toBe('rendered')
    const state = await fontState(frameOf(page, name))
    expect(state.inter).toBe(true)
    expect(state.noto).toBe(true)
    // M PLUS 1 Code は、字の範囲で分けたファイルの番号つきの組（日本語の分）も U+0020 などの英数字を範囲に含む。使った字の
    // ファイル（latin）だけが読まれ、重なる組は読まれないので、`check` は使った字でも false になる（TG-0 の「未確認」の答え。
    // 8.3 の 2）。そこで、読み終えた書体の数と、失敗した書体が無いことで見る。
    expect(state.failed).toBe(0)
    expect(state.loaded.inter).toBeGreaterThan(0)
    expect(state.loaded.noto).toBeGreaterThan(0)
    expect(state.loaded.mono).toBeGreaterThan(0)
    for (const family of ['inter', 'noto-sans-jp', 'm-plus-1-code'])
      expect(watch.requests.some((u) => u.startsWith(`${CONTENT}/fonts/v1/${family}/`))).toBe(true)
    // 書体の CSS のファイルは取りに行かない（束の中にある）。
    expect(watch.requests.some((u) => u.endsWith('.css'))).toBe(false)
    expect(outsideRequests(watch)).toEqual([])
    expect(await frameOf(page, name).evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([])
  })

  test('対照: /fonts/ の答えに Access-Control-Allow-Origin が無いと、書体が読めない（同じ取り次ぎで、有れば読める）', async ({
    page,
  }) => {
    const relay = await startRelay()
    try {
      await openHost(page, `/?widen=${encodeURIComponent(relay.origin)}`)
      const once = async () => {
        await page.evaluate(() => {
          for (const f of document.querySelectorAll('iframe')) f.remove()
        })
        const { nonce, name } = await mount(page, { content: relay.origin })
        const m = await draw(page, nonce, { html: FONT_HTML })
        expect(m.type).toBe('rendered')
        return fontState(frameOf(page, name))
      }
      relay.strip.on = true
      const without = await once()
      expect(relay.seen.some((p) => p.startsWith('/fonts/v1/inter/'))).toBe(true)
      // 取りに来たが、使えた書体は1つも無い（`check` は、読み終わった・失敗したのどちらでも true なので、状態で見る）。
      expect(without.loaded).toEqual({ inter: 0, noto: 0, mono: 0 })
      relay.strip.on = false
      const withCors = await once()
      expect(withCors.failed).toBe(0)
      expect(Object.values(withCors.loaded).every((n) => n > 0)).toBe(true)
    } finally {
      await relay.close()
    }
  })

  test('画面の外に置いた枠でも rendered が来る（rAF を待たない。v02 の D5）', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(page, {
      style: 'position:absolute;left:-30000px;top:-30000px;width:1280px;height:720px;border:0',
    })
    const m = await draw(page, nonce, {
      html: `${FONT_HTML}<img src="attachment:${IMAGE_ID}" alt="">`,
      images: [{ id: IMAGE_ID, type: 'image/svg+xml', bytes: svgBytes(40, 20) }],
    })
    expect(m).toMatchObject({ type: 'rendered', seq: 1, overflow: false })
    // 2回目も（同じ枠に何度でも）。
    const m2 = await draw(page, nonce, { seq: 2, html: '<p>again</p>' })
    expect(m2).toMatchObject({ type: 'rendered', seq: 2 })
  })

  test('<frameset> だけのソースは error（seq つき）。前の1枚の絵を残さない（DOM を空にする）。次の描きは描ける', async ({
    page,
  }) => {
    await openHost(page)
    const { nonce, name } = await mount(page)
    expect(await draw(page, nonce, { seq: 1, html: '<p id="prev">前の1枚</p>' })).toMatchObject({ type: 'rendered' })
    const m = await draw(page, nonce, { seq: 2, html: '<frameset cols="50%,50%"><frame src="about:blank"></frameset>' })
    expect(m).toMatchObject({ type: 'error', seq: 2 })
    const frame = frameOf(page, name)
    expect(await frame.evaluate(() => document.body?.childNodes.length ?? 0)).toBe(0)
    expect(await frame.evaluate(() => document.querySelectorAll('frameset, frame').length)).toBe(0)
    expect(await loads(page)).toBe(1)
    expect(await draw(page, nonce, { seq: 3, html: '<p id="next">次</p>' })).toMatchObject({ type: 'rendered', seq: 3 })
    expect(await frame.locator('#next').textContent()).toBe('次')
  })

  test('画像: attachment:<ID> は blob: に（<img> と CSS の url()）。渡していない ID は灰色の箱と missing', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page)
    const m = await draw(page, nonce, {
      html: `<img id="a" src="attachment:${IMAGE_ID}" alt=""><img id="b" src="attachment:${UNKNOWN_ID}" alt="">
<div id="bg" style="width:100px;height:50px;background:url('attachment:${IMAGE_ID}')"></div>`,
      css: `#deck { background-image: url(attachment:${UNKNOWN_ID}) }`,
      images: [{ id: IMAGE_ID, type: 'image/svg+xml', bytes: svgBytes(40, 20) }],
    })
    expect(m).toMatchObject({ type: 'rendered', removed: { scripts: 0, external: 0, missing: 2 } })
    const frame = frameOf(page, name)
    const got = await frame.evaluate(() => {
      const a = document.getElementById('a') as HTMLImageElement
      const b = document.getElementById('b') as HTMLImageElement
      return {
        a: [a.src.slice(0, 5), a.naturalWidth, a.complete],
        b: [b.src.slice(0, 19), b.naturalWidth > 0],
        bg: getComputedStyle(document.getElementById('bg') as HTMLElement).backgroundImage.slice(0, 10),
      }
    })
    expect(got).toEqual({ a: ['blob:', 40, true], b: ['data:image/svg+xml,', true], bg: 'url("blob:' })
    expect(outsideRequests(watch)).toEqual([])
  })

  test('テーマの変数・既定の body・共通の CSS・動きを止める。1280 × 720 で、はみ出しを知らせる', async ({ page }) => {
    await openHost(page)
    const { nonce, name } = await mount(page)
    const m = await draw(page, nonce, {
      html: `<style>@keyframes spin { to { transform: rotate(360deg) } }
#spin { animation: spin 1s infinite !important; transition: color 2s !important }</style>
<h1 id="h" style="font-family:var(--bp-heading-font);font-weight:var(--bp-heading-weight)">見出し</h1>
<div id="spin" style="animation-duration: 5s; transition: opacity 3s">回る</div><p id="deck">deck</p>`,
      css: '#deck { color: var(--bp-accent); border-radius: var(--bp-radius); padding: var(--bp-space) }',
      vars: {
        '--bp-bg': '#112233',
        '--bp-text': '#fafafa',
        '--bp-accent': '#ff8800',
        '--bp-heading-font': 'var(--bp-font-mono)',
        '--bp-heading-weight': '800',
        '--bp-space': '48px',
        '--bp-radius': '8px',
      },
    })
    expect(m).toMatchObject({ type: 'rendered', overflow: false })
    const frame = frameOf(page, name)
    const got = await frame.evaluate(() => {
      const cs = (id: string) => getComputedStyle(document.getElementById(id) as HTMLElement)
      const body = getComputedStyle(document.body)
      return {
        bg: body.backgroundColor,
        color: body.color,
        bodyFont: body.fontFamily.includes('Inter') && body.fontFamily.includes('Noto Sans JP'),
        size: [document.body.clientWidth, document.body.clientHeight, body.overflow],
        heading: [cs('h').fontFamily.includes('M PLUS 1 Code'), cs('h').fontWeight],
        deck: [cs('deck').color, cs('deck').borderRadius, cs('deck').paddingTop],
        animation: [cs('spin').animationName, cs('spin').transitionDuration],
        running: document.getAnimations().length,
      }
    })
    expect(got).toEqual({
      bg: 'rgb(17, 34, 51)',
      color: 'rgb(250, 250, 250)',
      bodyFont: true,
      size: [1280, 720, 'hidden'],
      heading: [true, '800'],
      deck: ['rgb(255, 136, 0)', '8px', '48px'],
      animation: ['none', '0s'],
      running: 0,
    })
    const over = await draw(page, nonce, { seq: 2, html: '<div style="width:2000px;height:10px">wide</div>' })
    expect(over).toMatchObject({ type: 'rendered', seq: 2, overflow: true })
  })

  test('TJ-3: 本体が描いた <bp-chart>（写しの SVG）が、消えずに w × h の塊で描ける。模様も効く。描けない塊は文のまま。外への依頼 0', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page)
    const ink = bpChartInk({ bg: '#ffffff', text: '#0d0d0d', muted: '#666666', accent: '#c2410c' })
    const source = [
      '<h1>売上</h1>',
      '<bp-chart id="c1" w="720" h="380" highlight="12月" values="on" style="position:absolute;left:80px;top:120px">',
      'type: bar\ntitle: 月別売上（万円）\n| 月 | 売上 |\n|---|---|\n| 10月 | 1,420 |\n| 11月 | 1,610 |\n| 12月 | 1,820 |',
      '</bp-chart>',
      '<bp-chart id="c2" w="320" h="200" style="position:absolute;left:880px;top:120px">type: pie\nk,v\nA,3\nB,1\n</bp-chart>',
      '<p>after</p><bp-chart id="c3" w="300" h="120">type: radar</bp-chart>',
    ].join('\n')
    const html = renderBpCharts(source, ink, { cannotDraw: 'グラフを描けませんでした。' })
    const m = await draw(page, nonce, { html })
    expect(m).toMatchObject({ type: 'rendered', removed: { scripts: 0, external: 0, missing: 0 } })
    const frame = frameOf(page, name)
    const got = await frame.evaluate(() => {
      const box = (id: string) => {
        const el = document.getElementById(id) as HTMLElement
        const r = el.getBoundingClientRect()
        return [
          getComputedStyle(el).display,
          Math.round(r.left),
          Math.round(r.top),
          Math.round(r.width),
          Math.round(r.height),
        ]
      }
      const svg = document.querySelector('#c1 svg') as SVGSVGElement
      const pie = document.querySelectorAll('#c2 svg > path')
      const patterned = [...pie].map((p) => getComputedStyle(p).fill)
      return {
        c1: box('c1'),
        c2: box('c2'),
        bars: svg.querySelectorAll('rect[rx]').length,
        accent: [...svg.querySelectorAll('rect[rx]')].map((r) => r.getAttribute('fill')),
        patterned,
        patterns: document.querySelectorAll('#c2 pattern').length,
        failed: (document.querySelector('#c3 pre') as HTMLElement | null)?.textContent ?? null,
        texts: [...svg.querySelectorAll('text')].map((t) => t.textContent).join(' '),
      }
    })
    expect(got.c1).toEqual(['block', 80, 120, 720, 380])
    expect(got.c2).toEqual(['block', 880, 120, 320, 200])
    expect(got.bars).toBe(3)
    expect(got.accent).toEqual(['#666666', '#666666', '#c2410c'])
    expect(got.patterns).toBeGreaterThan(0)
    expect(got.patterned).toHaveLength(2)
    for (const f of got.patterned) expect(f).toMatch(/url\(.*#bpc1-p\d/)
    expect(got.failed).toBe('type: radar')
    expect(got.texts).toContain('1,820')
    expect(outsideRequests(watch)).toEqual([])
    expect(watch.csp).toEqual([])
  })

  test('show: 外のリンクは open_link（http・https・mailto だけ）、枠は移らない。決まったキーだけを名前で知らせる', async ({
    page,
  }) => {
    await openHost(page)
    const { nonce, name } = await mount(page)
    await draw(page, nonce, {
      html: `<a id="https" href="https://example.com/a?b=1">https</a> <a id="mail" href="mailto:a@example.com">mail</a>
<a id="rel" href="/relative">rel</a> <a id="hash" href="#top">hash</a> <a id="data" href="data:text/html,x">data</a>
<svg width="200" height="40"><a href="https://example.org/svg"><text id="svglink" x="5" y="20">svg link</text></a></svg>`,
    })
    const frame = frameOf(page, name)
    for (const id of ['https', 'mail', 'rel', 'hash', 'data']) await frame.locator(`#${id}`).click()
    await frame.locator('#svglink').click()
    await expect
      .poll(async () =>
        (await messages(page, nonce)).filter((m) => m.type === 'open_link').map((m) => 'url' in m && m.url),
      )
      .toEqual(['https://example.com/a?b=1', 'mailto:a@example.com', 'https://example.org/svg'])
    expect(await loads(page)).toBe(1)
    expect(await frame.evaluate(() => location.hash.length)).toBe(33)

    await frame.locator('body').click({ position: { x: 600, y: 600 } })
    for (const key of [
      'ArrowRight',
      'Space',
      'PageDown',
      'ArrowLeft',
      'Shift+Space',
      'Home',
      'End',
      'Escape',
      'a',
      'Control+ArrowRight',
    ])
      await page.keyboard.press(key)
    await expect
      .poll(async () => (await messages(page, nonce)).filter((m) => m.type === 'key').map((m) => 'key' in m && m.key))
      .toEqual(['next', 'next', 'next', 'prev', 'prev', 'first', 'last', 'close'])
    // 届いた知らせは、全部、決まった形（形の合わないものは無い）。
    expect(((await raw(page)) as unknown[]).every((d) => parseSlideFrameMessage(d, nonce) !== null)).toBe(true)
  })

  test('本体から来たものも信用しない: 印の違う・形の違う slide は捨てる（rendered が来ない）', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(page)
    await send(page, newNonce(), { seq: 1, html: '<p>x</p>' })
    await send(page, nonce, { seq: 2, html: '<p>x</p>', vars: { '--bp-bg': 'red; background: url(x)' } })
    await send(page, nonce, { seq: 3, html: '<p>x</p>', mode: 'raw' as never })
    await send(page, nonce, { seq: 4, html: '<p>x</p>', images: [{ id: '../x', type: 'image/png', bytes: [1] }] })
    await send(page, nonce, { seq: -1, html: '<p>x</p>' })
    await send(page, nonce, { seq: 6, html: '<p>ok</p>' })
    const [m] = await waitFor(page, nonce, (x) => x.type === 'rendered')
    expect(m).toMatchObject({ seq: 6 })
    await page.waitForTimeout(500)
    expect((await messages(page, nonce)).filter((x) => x.type === 'rendered' || x.type === 'error')).toHaveLength(1)
  })
})
