// PDF の枠（TD-3。SPEC_files_v02 の 8.3、S4 の枠の分）を、本物の workerd（`wrangler dev`）の中身の Worker で動かす
// （Chromium・Firefox。WebKit は、ほかのブラウザーのテストと同じく回さない。この Mac では Playwright の WebKit が落ちる）。
// 本体の画面の代わりは e2e/host-server.ts（殻の CSP は `default-src 'none'; frame-src <中身>; script-src 'none'`）。
// 枠の扱い（新しい枠、`load` の後に `open` を1回、transfer）は、本体の受け口（packages/web/src/doc/files/pdf-frame-host.ts）と
// 同じ形を、テストの中で最小に書いたもの。
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { type ConsoleMessage, expect, type Frame, type Page, test } from '@playwright/test'
import { pdfjsAssetPaths } from '../src/pdf/files'
import { newNonce, type PdfFrameMessage, parsePdfFrameMessage, pdfFrameUrl } from '../src/pdf/protocol'
import { brokenPdf, manyPagesPdf, passwordPdf, standardFontsPdf } from './pdf/pdf-writer'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
/** frame-ancestors に入れた、作り物の本体（playwright.config.ts の webServer と同じ値）。 */
const APP = `http://localhost:${8795 + SHIFT}`
/** frame-ancestors に入れていない、ほかのサイト。 */
const OTHER = `http://localhost:${8794 + SHIFT}`

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, 'pdf', 'fixtures', name)))

interface Watch {
  requests: string[]
  /** CSP の違反の知らせ（コンソール。枠・blob: の Worker・本体役のどれから出たものも）。 */
  csp: string[]
}

/**
 * どの枠にも、読み込みの前に入れる見張り（テストの道具。Playwright の init script は CSP に掛からない）:
 * - 文書の `securitypolicyviolation` を数える。
 * - 枠が作る Worker の中の違反も数える。Worker の中の違反は Worker の大域に出て、文書にもコンソールの知らせにも来ない
 *   （Playwright は、閉じた枠の Worker のコンソールを拾わなかった）。そこで Worker の blob: の中身の頭に見張りを足し
 *   （`Blob` を包む）、Worker は違反を、最初に受け取る専用の MessagePort で文書へ返す（その知らせは pdf.js に渡さない。
 *   `Worker` を包んで送る）。束の中身は変えない（`importScripts` の前に見張りを置くだけ）。
 */
const VIOLATION_WATCH = () => {
  const w = window as unknown as { __csp?: string[] }
  w.__csp = []
  const push = (v: string) => w.__csp?.push(v)
  document.addEventListener('securitypolicyviolation', (e) => push(`${e.effectiveDirective} ${e.blockedURI}`))
  const Native = window.Worker
  const watch = `self.addEventListener('message', function f(e) {
      if (e.data && e.data.__cspPort) {
        self.__cspPort = e.data.__cspPort; e.stopImmediatePropagation(); self.removeEventListener('message', f);
        (self.__cspEarly || []).forEach(function (v) { self.__cspPort.postMessage(v) });
      }
    });
    self.addEventListener('securitypolicyviolation', function (e) {
      var v = 'worker ' + e.effectiveDirective + ' ' + e.blockedURI;
      if (self.__cspPort) self.__cspPort.postMessage(v); else (self.__cspEarly = self.__cspEarly || []).push(v);
    });\n`
  // 枠が作る Worker の中身（text/javascript の Blob。frame.ts では `importScripts(…)` の1行）の頭に、見張りを足す。
  // 元の blob: を importScripts し直すことはできない（script-src に blob: は無い）ので、Blob を作る所で足す。
  const NativeBlob = window.Blob
  class WatchedBlob extends NativeBlob {
    constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
      super(opts?.type === 'text/javascript' ? [watch, ...(parts ?? [])] : parts, opts)
    }
  }
  window.Blob = WatchedBlob as typeof Blob
  class Watched extends Native {
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts)
      if (!String(url).startsWith('blob:')) return
      const ch = new MessageChannel()
      ch.port1.onmessage = (e) => push(String(e.data))
      super.postMessage({ __cspPort: ch.port2 }, [ch.port2])
    }
  }
  window.Worker = Watched as typeof Worker
}

/** CSP の違反の知らせか（Chromium・Firefox の文の形）。 */
const isCspMessage = (text: string) => /Content[- ]Security[- ]Policy|Refused to/i.test(text)

/**
 * 本体役を開き、ページ（枠と Worker を含む）が出した要求と、CSP の違反の知らせを貯める。
 * Firefox は、本体役の殻（テストの道具。CSP は default-src 'none'）の favicon をブラウザー自身（FaviconLoader）が取りに行き、
 * 殻の CSP がそれを止めた知らせをページのコンソールに出す（TD-3 の初回の失敗の原因。枠とは関わりない）。その1つだけを除く。
 */
async function openHost(page: Page, origin = APP, path = '/'): Promise<Watch> {
  const watch: Watch = { requests: [], csp: [] }
  page.on('request', (r) => watch.requests.push(r.url()))
  const onConsole = (m: ConsoleMessage) => {
    const text = m.text()
    if (!isCspMessage(text)) return
    if (text.includes('FaviconLoader') && text.includes(`${origin}/favicon.ico`)) return
    watch.csp.push(text)
  }
  page.on('console', onConsole)
  page.on('worker', (w) => w.on('console', onConsole))
  await page.addInitScript(VIOLATION_WATCH)
  await page.goto(`${origin}${path}`)
  return watch
}

/**
 * 違反の全部: コンソールの知らせと、PDF の枠（本体役の殻の中の枠）の文書と、その Worker で起きた違反。本体役の殻そのもの
 * （テストの道具）の違反は数えない（Firefox は殻の favicon の違反を、殻の文書の `securitypolicyviolation` にも出す）。
 */
async function violations(page: Page, watch: Watch): Promise<string[]> {
  const inFrames: string[] = []
  for (const f of page.frames().filter((x) => x !== page.mainFrame())) {
    const got = await f.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? null).catch(() => null)
    if (got === null) inFrames.push(`no violation watch in frame ${f.url()}`)
    else inFrames.push(...got)
  }
  return [...watch.csp, ...inFrames]
}

/** 新しい枠を作り、`load` の後にバイト列を transfer で1回だけ渡す。届いた知らせを貯める。 */
async function mount(page: Page, bytes: Uint8Array, content = CONTENT): Promise<{ nonce: string; name: string }> {
  const nonce = newNonce()
  const name = `pdf${nonce.slice(0, 8)}`
  await page.evaluate(
    ({ url, nonce, name, bytes }) => {
      const w = window as unknown as { __pdf: unknown[]; __after: number }
      w.__pdf = []
      w.__after = -1
      const iframe = document.createElement('iframe')
      iframe.name = name
      iframe.title = 'PDF: sample'
      iframe.setAttribute('sandbox', 'allow-scripts')
      iframe.setAttribute('allow', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.style.width = '800px'
      iframe.style.height = '600px'
      window.addEventListener('message', (e) => {
        if (e.source !== iframe.contentWindow || e.origin !== 'null') return
        w.__pdf.push(e.data)
      })
      let sent = false
      iframe.addEventListener('load', () => {
        if (sent) return
        sent = true
        const data = new Uint8Array(bytes).buffer
        iframe.contentWindow?.postMessage({ type: 'open', nonce, data }, '*', [data])
        w.__after = data.byteLength
      })
      iframe.src = url
      document.body.append(iframe)
    },
    { url: pdfFrameUrl(content, nonce), nonce, name, bytes: Array.from(bytes) },
  )
  return { nonce, name }
}

async function messages(page: Page, nonce: string): Promise<PdfFrameMessage[]> {
  const raw = (await page.evaluate(() => (window as unknown as { __pdf: unknown[] }).__pdf)) as unknown[]
  return raw.map((d) => parsePdfFrameMessage(d, nonce)).filter((m): m is PdfFrameMessage => m !== null)
}

async function waitFor(page: Page, nonce: string, pred: (m: PdfFrameMessage) => boolean, timeout = 20_000) {
  await expect.poll(async () => (await messages(page, nonce)).some(pred), { timeout }).toBe(true)
  return (await messages(page, nonce)).filter(pred)
}

const post = (page: Page, msg: unknown) =>
  page.evaluate((m) => {
    const f = document.querySelector('iframe')
    f?.contentWindow?.postMessage(m, '*')
  }, msg)

const frameOf = (page: Page, name: string): Frame => {
  const f = page.frame({ name })
  if (!f) throw new Error(`no frame ${name}`)
  return f
}

/** そのページを描き終わる（絵と字の層。frame.ts が `data-state` に drawn か failed を付ける）まで待つ。 */
async function drawn(frame: Frame, n: number, timeout = 20_000) {
  await frame.waitForSelector(`.page[data-page="${n}"][data-state]`, { state: 'attached', timeout })
}

/** 描き終わったページの、字の層の文字と、canvas の「白でない」割合（描き終わりを待ってから数える）。 */
async function pageState(frame: Frame, n: number) {
  await drawn(frame, n)
  return frame.evaluate((n) => {
    const holder = document.querySelector(`.page[data-page="${n}"]`)
    const canvas = holder?.querySelector('canvas') as HTMLCanvasElement | null
    let ink = 0
    if (canvas) {
      const ctx = canvas.getContext('2d')
      const { width, height } = canvas
      const data = ctx?.getImageData(0, 0, width, height).data
      if (data) {
        let dark = 0
        let count = 0
        const step = Math.max(1, Math.floor((width * height) / 40000))
        for (let i = 0; i < width * height; i += step) {
          const p = i * 4
          count++
          if ((data[p + 3] ?? 0) > 0 && ((data[p] ?? 255) < 200 || (data[p + 1] ?? 255) < 200)) dark++
        }
        ink = dark / count
      }
    }
    const state = (holder as HTMLElement | null)?.dataset.state ?? ''
    return { state, text: holder?.querySelector('.textLayer')?.textContent ?? '', ink }
  }, n)
}

/** 配る付属のファイルの道（一覧で固定。標準の書体は無い）。 */
const SERVED_ASSETS = new Set(pdfjsAssetPaths())

/** 要求が、本体役の殻と、中身のオリジンの決まった道（PDF の枠・束・一覧の付属のファイル）と blob: だけか。 */
function outsideRequests(watch: Watch, app = APP): string[] {
  return watch.requests.filter((u) => {
    if (u.startsWith('blob:')) return false
    if (u === `${app}/`) return false
    if (!u.startsWith(`${CONTENT}/`)) return true
    const path = new URL(u).pathname
    return !(path === '/pdf.html' || /^\/lib\/pdfjs(-worker)?\.[0-9a-f]{16}\.js$/.test(path) || SERVED_ASSETS.has(path))
  })
}

/**
 * 中身の Worker の前に立つ、手元の取り次ぎ（CORS のヘッダーが要ることの対照）。答えをそのまま返し、CSP の中の中身の
 * オリジンを取り次ぎのオリジンに書き換える（枠は自分の `<script src>` のオリジンを中身のオリジンとして使う）。`strip` の
 * 時だけ、/pdfjs/ の答えから `Access-Control-Allow-Origin` を外す（/pdfjs/ は覚えさせない）。Playwright の route.fulfill は CORS の依頼の答えに
 * このヘッダーを自分で足すので、対照には使えない。
 */
async function startRelay(): Promise<{
  origin: string
  strip: { on: boolean }
  seen: string[]
  close: () => Promise<void>
}> {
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
    // 2回の描きの間で、ブラウザーが覚えた cMap を使い回さないように（使い回すと、2回目は取りに来ない）。
    if (path.startsWith('/pdfjs/')) headers['cache-control'] = 'no-store'
    if (strip.on && path.startsWith('/pdfjs/')) delete headers['access-control-allow-origin']
    res.writeHead(up.status, headers)
    res.end(Buffer.from(await up.arrayBuffer()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  return { origin, strip, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const JA_TEXT = '書体を埋め込んでいない'

test.describe('PDF の枠（本物の wrangler dev）', () => {
  test('日本語・書体なし: 開けて ready、cMap で字が描け、字の層に日本語。渡したバイト列は本体の側で 0 バイト', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page, fixture('ja-noembed.pdf'))
    const [ready] = await waitFor(page, nonce, (m) => m.type === 'ready')
    expect(ready).toEqual({ type: 'ready', nonce, pages: 1 })
    expect(await page.evaluate(() => (window as unknown as { __after: number }).__after)).toBe(0)
    const frame = frameOf(page, name)
    const state = await pageState(frame, 1)
    expect(state.text).toContain(JA_TEXT)
    // cMap が読めないと、日本語は1字も描けない（canvas が空になる。TD-0 (1) の報告の 1.2。下の対照のテスト）。
    expect(state.ink).toBeGreaterThan(0.002)
    expect(await frame.evaluate(() => self.origin)).toBe('null')
    // 字の層の字は選べる。
    expect(
      await frame.evaluate(() => {
        const span = document.querySelector('.textLayer span')
        return span ? getComputedStyle(span).userSelect || getComputedStyle(span).webkitUserSelect : null
      }),
    ).toBe('text')
    // cMap は自分の /pdfjs/cmaps/ から取った。
    expect(watch.requests.some((u) => u.startsWith(`${CONTENT}/pdfjs/cmaps/`))).toBe(true)
    expect(outsideRequests(watch)).toEqual([])
    expect(await violations(page, watch)).toEqual([])
  })

  test('対照: /pdfjs/ の答えに Access-Control-Allow-Origin が無いと、日本語は1字も描けない（同じ取り次ぎで、有れば描ける）', async ({
    page,
  }) => {
    const relay = await startRelay()
    try {
      // 取り次ぎを、本体役の殻の frame-src に足す（host-server.ts の ?widen=）。
      await openHost(page, APP, `/?widen=${encodeURIComponent(relay.origin)}`)
      const draw = async () => {
        await page.evaluate(() => {
          for (const f of document.querySelectorAll('iframe')) f.remove()
        })
        const { nonce, name } = await mount(page, fixture('ja-noembed.pdf'), relay.origin)
        await waitFor(page, nonce, (m) => m.type === 'ready')
        return pageState(frameOf(page, name), 1)
      }
      relay.strip.on = true
      const without = await draw()
      expect(relay.seen.some((p) => p.startsWith('/pdfjs/cmaps/'))).toBe(true)
      // cMap が CORS で読めないと、字の形が1つも描けない（canvas が白のまま）。
      expect(without.ink).toBeLessThan(0.0005)
      // 同じ取り次ぎで、ヘッダーを戻せば描ける（取り次ぎそのものが描けなくしているのではない）。
      relay.strip.on = false
      const before = relay.seen.length
      const withCors = await draw()
      expect(relay.seen.slice(before).some((p) => p.startsWith('/pdfjs/cmaps/'))).toBe(true)
      expect(withCors.ink).toBeGreaterThan(0.002)
    } finally {
      await relay.close()
    }
  })

  test('スキャン: JPEG のページと JPEG 2000 のページ（wasm）が描ける', async ({ page }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page, fixture('scan.pdf'))
    await waitFor(page, nonce, (m) => m.type === 'ready' && m.pages === 2)
    const frame = frameOf(page, name)
    expect((await pageState(frame, 1)).ink).toBeGreaterThan(0.01)
    await post(page, { type: 'goto', nonce, page: 2 })
    await waitFor(page, nonce, (m) => m.type === 'page' && m.page === 2)
    expect((await pageState(frame, 2)).ink).toBeGreaterThan(0.01)
    expect(watch.requests).toContain(`${CONTENT}/pdfjs/wasm/openjpeg.wasm`)
    expect(outsideRequests(watch)).toEqual([])
    expect(await violations(page, watch)).toEqual([])
  })

  test('標準の書体（埋め込みなしの Helvetica・Times・Courier・Symbol・ZapfDingbats）: 書体を取りに行かず、違反なしで描ける', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page, standardFontsPdf())
    await waitFor(page, nonce, (m) => m.type === 'ready')
    const state = await pageState(frameOf(page, name), 1)
    for (const word of ['Helvetica sample', 'Times sample', 'Courier sample']) expect(state.text).toContain(word)
    expect(state.ink).toBeGreaterThan(0.001)
    expect(watch.requests.filter((u) => u.includes('standard_fonts') || /\.(ttf|pfb|otf|woff2?)$/.test(u))).toEqual([])
    expect(outsideRequests(watch)).toEqual([])
    expect(await violations(page, watch)).toEqual([])
  })

  test('100 ページ: 100 ページ目へ移れて描け、描くのは見えているページの前後だけ。拡大と幅に合わせる', async ({
    page,
  }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page, fixture('pages-100.pdf'))
    await waitFor(page, nonce, (m) => m.type === 'ready' && m.pages === 100)
    const [first] = await waitFor(page, nonce, (m) => m.type === 'page' && m.page === 1)
    const fit = first?.type === 'page' ? first.scale : 0
    expect(fit).toBeGreaterThan(0.25)
    const frame = frameOf(page, name)
    expect((await pageState(frame, 1)).text).toContain('Page 1 of 100')

    await post(page, { type: 'goto', nonce, page: 100 })
    await waitFor(page, nonce, (m) => m.type === 'page' && m.page === 100)
    const last = await pageState(frame, 100)
    expect(last.text).toContain('Page 100 of 100')
    expect(last.text).toContain('100 ページ目です。')
    expect(last.ink).toBeGreaterThan(0.001)
    // 1 ページ目の絵は、離れたので捨てた。描いてあるのは、100 ページ目の近くだけ。
    expect(await frame.evaluate(() => document.querySelectorAll('.page canvas').length)).toBeLessThanOrEqual(6)
    expect(await frame.evaluate(() => document.querySelector('.page[data-page="1"] canvas'))).toBeNull()

    await post(page, { type: 'zoom', nonce, scale: 2 })
    await waitFor(page, nonce, (m) => m.type === 'page' && m.scale === 2 && m.page === 100)
    expect(
      await frame.evaluate(() => (document.querySelector('.page[data-page="100"]') as HTMLElement).offsetWidth),
    ).toBe(Math.floor(595 * 2))
    await post(page, { type: 'fit', nonce })
    await waitFor(page, nonce, (m) => m.type === 'page' && Math.abs(m.scale - fit) < 1e-6)
    expect(outsideRequests(watch)).toEqual([])
    expect(await violations(page, watch)).toEqual([])
  })

  test('違反の見張りそのもの: 枠の文書の違反も、枠の blob: の Worker の中の違反も拾う', async ({ page }) => {
    const watch = await openHost(page)
    const { nonce, name } = await mount(page, fixture('ja-noembed.pdf'))
    await waitFor(page, nonce, (m) => m.type === 'ready')
    const frame = frameOf(page, name)
    expect(await violations(page, watch)).toEqual([])
    // 枠の文書: font-src 'none' に当たる読み込み。
    await frame.evaluate((url) => {
      void new FontFace('x', `url(${url})`).load().catch(() => {})
    }, `${CONTENT}/pdfjs/cmaps/H.bcmap`)
    // 枠の blob: の Worker: connect-src の外への fetch（要求は出ない。CSP が先に止める）。
    await frame.evaluate((url) => {
      const src = URL.createObjectURL(
        new Blob([`fetch(${JSON.stringify(url)}).catch(() => {})`], { type: 'text/javascript' }),
      )
      new Worker(src)
    }, `${APP}/blocked-by-connect-src`)
    await expect
      .poll(async () => {
        const v = (await violations(page, watch)).join('\n')
        return { font: /font-src|font/i.test(v), worker: v.includes('blocked-by-connect-src') }
      })
      .toEqual({ font: true, worker: true })
    expect(watch.requests.filter((u) => u.includes('blocked-by-connect-src'))).toEqual([])
  })

  test('開けないもの: パスワード付きは password、壊れたものは broken、2,000 ページを越えるものは too_many_pages', async ({
    page,
  }) => {
    await openHost(page)
    const cases: [Uint8Array, string][] = [
      [passwordPdf(), 'password'],
      [brokenPdf(), 'broken'],
      [manyPagesPdf(2001), 'too_many_pages'],
    ]
    for (const [bytes, reason] of cases) {
      await page.evaluate(() => {
        for (const f of document.querySelectorAll('iframe')) f.remove()
      })
      const { nonce } = await mount(page, bytes)
      const [err] = await waitFor(page, nonce, (m) => m.type === 'error')
      expect(err).toEqual({ type: 'error', nonce, reason })
      expect((await messages(page, nonce)).some((m) => m.type === 'ready')).toBe(false)
    }
    // 2,000 ページちょうどは開ける。
    await page.evaluate(() => {
      for (const f of document.querySelectorAll('iframe')) f.remove()
    })
    const { nonce } = await mount(page, manyPagesPdf(2000))
    await waitFor(page, nonce, (m) => m.type === 'ready' && m.pages === 2000)
  })

  test('Worker の束が読めないと no_worker（主の糸で解く逃げ道は無い）', async ({ page }) => {
    let blocked = 0
    await page.route(/\/lib\/pdfjs-worker\.[0-9a-f]{16}\.js$/, (route) => {
      blocked++
      return route.fulfill({ status: 404, body: 'Not found\n' })
    })
    await openHost(page)
    const { nonce } = await mount(page, fixture('ja-noembed.pdf'))
    const [err] = await waitFor(page, nonce, (m) => m.type === 'error')
    expect(err).toEqual({ type: 'error', nonce, reason: 'no_worker' })
    expect(blocked).toBeGreaterThan(0)
    expect((await messages(page, nonce)).some((m) => m.type === 'ready')).toBe(false)
  })

  test('印の違う知らせ・本体でない窓からの知らせは、枠が受けない', async ({ page }) => {
    await openHost(page)
    const nonce = newNonce()
    const name = 'pdfwrong'
    await page.evaluate(
      ({ url, other, name }) => {
        const w = window as unknown as { __pdf: unknown[] }
        w.__pdf = []
        const iframe = document.createElement('iframe')
        iframe.name = name
        iframe.setAttribute('sandbox', 'allow-scripts')
        window.addEventListener('message', (e) => {
          if (e.source === iframe.contentWindow) w.__pdf.push(e.data)
        })
        iframe.addEventListener('load', () => {
          const data = new TextEncoder().encode('%PDF-1.7\n').buffer
          // 印が違う。
          iframe.contentWindow?.postMessage({ type: 'open', nonce: other, data }, '*', [data])
        })
        iframe.src = url
        document.body.append(iframe)
      },
      { url: pdfFrameUrl(CONTENT, nonce), other: newNonce(), name },
    )
    await page.waitForTimeout(1_500)
    expect(await page.evaluate(() => (window as unknown as { __pdf: unknown[] }).__pdf)).toEqual([])
  })

  // レビュー1回目の必須2: 親でない窓（同じ本体のオリジンの兄弟の枠）が、正しい印の open を送っても、枠は開かない。
  // 対照: その後に親が送る open では開ける（兄弟の open で「開いた」ことにもなっていない）。
  test('親でない窓（兄弟の枠）から正しい印の open が来ても、ready を返さない。親からの open では開ける', async ({
    page,
  }) => {
    await openHost(page)
    const nonce = newNonce()
    const name = `pdf${nonce.slice(0, 8)}`
    const bytes = Array.from(fixture('ja-noembed.pdf'))
    await page.evaluate(
      ({ url, name }) => {
        const w = window as unknown as { __pdf: unknown[]; __loaded: boolean }
        w.__pdf = []
        w.__loaded = false
        // 兄弟の枠（about:blank。本体と同じオリジンで、http のオリジンから送れる）。
        const sibling = document.createElement('iframe')
        sibling.name = 'sibling'
        document.body.append(sibling)
        const iframe = document.createElement('iframe')
        iframe.name = name
        iframe.setAttribute('sandbox', 'allow-scripts')
        iframe.style.width = '800px'
        iframe.style.height = '600px'
        window.addEventListener('message', (e) => {
          if (e.source === iframe.contentWindow) w.__pdf.push(e.data)
        })
        iframe.addEventListener('load', () => {
          w.__loaded = true
        })
        iframe.src = url
        document.body.append(iframe)
      },
      { url: pdfFrameUrl(CONTENT, nonce), name },
    )
    await expect.poll(() => page.evaluate(() => (window as unknown as { __loaded: boolean }).__loaded)).toBe(true)
    const sibling = frameOf(page, 'sibling')
    // 兄弟の枠の中から、PDF の枠へ（e.source は兄弟の窓、e.origin は本体のオリジン）。
    expect(await sibling.evaluate(() => self.origin)).toBe(APP)
    await sibling.evaluate(
      ({ name, nonce, bytes }) => {
        const target = window.parent.frames[name as unknown as number] as Window
        const data = new Uint8Array(bytes).buffer
        target.postMessage({ type: 'open', nonce, data }, '*', [data])
      },
      { name, nonce, bytes },
    )
    await page.waitForTimeout(2_000)
    expect(await messages(page, nonce)).toEqual([])
    // 対照: 親からの open では開ける。
    await page.evaluate(
      ({ name, nonce, bytes }) => {
        const f = document.querySelector(`iframe[name="${name}"]`) as HTMLIFrameElement
        const data = new Uint8Array(bytes).buffer
        f.contentWindow?.postMessage({ type: 'open', nonce, data }, '*', [data])
      },
      { name, nonce, bytes },
    )
    await waitFor(page, nonce, (m) => m.type === 'ready')
  })

  test('frame-ancestors に無いサイトの枠では、PDF の枠が読み込まれない（答えが来ない）', async ({ page }) => {
    await openHost(page, OTHER)
    const { nonce } = await mount(page, fixture('ja-noembed.pdf'))
    await page.waitForTimeout(2_000)
    expect(await messages(page, nonce)).toEqual([])
    // 対照: 本体からは開ける。
    await openHost(page)
    const ok = await mount(page, fixture('ja-noembed.pdf'))
    await waitFor(page, ok.nonce, (m) => m.type === 'ready')
  })

  test('PDF の枠を直に開くと、不透明なオリジンで、何もしない', async ({ page }) => {
    await page.goto(pdfFrameUrl(CONTENT, newNonce()))
    expect(await page.evaluate(() => self.origin)).toBe('null')
    expect(await page.evaluate(() => document.querySelectorAll('.page').length)).toBe(0)
  })
})

test.describe('PDF の枠の応答（本物の静的ファイルの層を通して）', () => {
  test('pdf.html の CSP は確定の並び（eval なし、connect-src は自分の /pdfjs/ だけ、font-src なし、worker-src は blob: だけ、frame-ancestors は本体だけ）', async ({
    request,
  }) => {
    const res = await request.get(`${CONTENT}/pdf.html`)
    expect(res.status()).toBe(200)
    const csp = res.headers()['content-security-policy'] ?? ''
    expect(csp.split('; ')).toEqual([
      'sandbox allow-scripts',
      "default-src 'none'",
      `script-src ${CONTENT}/lib/ 'wasm-unsafe-eval'`,
      "style-src 'unsafe-inline'",
      "font-src 'none'",
      `connect-src ${CONTENT}/pdfjs/`,
      'worker-src blob:',
      `frame-ancestors ${APP} http://127.0.0.1:${8797 + SHIFT} http://127.0.0.1:${8798 + SHIFT} http://127.0.0.1:${8799 + SHIFT}`,
      "form-action 'none'",
      "base-uri 'none'",
    ])
    expect(csp).not.toContain("'unsafe-eval'")
    expect(res.headers()['access-control-allow-origin']).toBeUndefined()
  })
  test('/pdfjs/ の付属のファイルは CORS を開く（*）。配らないと決めたものは 404', async ({ request }) => {
    for (const path of ['/pdfjs/cmaps/UniJIS-UCS2-H.bcmap', '/pdfjs/wasm/openjpeg.wasm']) {
      const res = await request.get(`${CONTENT}${path}`, { headers: { Origin: 'null' } })
      expect({ path, status: res.status() }).toEqual({ path, status: 200 })
      expect(res.headers()['access-control-allow-origin']).toBe('*')
      expect(res.headers()['cross-origin-resource-policy']).toBe('cross-origin')
    }
    const wasm = await request.get(`${CONTENT}/pdfjs/wasm/openjpeg.wasm`)
    expect(wasm.headers()['content-type']).toBe('application/wasm')
    for (const path of [
      '/pdfjs/wasm/quickjs-eval.wasm',
      '/pdfjs/wasm/openjpeg_nowasm_fallback.js',
      '/pdfjs/cmaps/LICENSE',
      '/pdfjs/standard_fonts/LICENSE_FOXIT',
      '/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
      '/pdfjs/standard_fonts/FoxitSymbol.pfb',
      '/pdfjs/',
      '/pdfjs/iccs/CGATS001Compat-v2-micro.icc',
    ])
      expect({ path, status: (await request.get(`${CONTENT}${path}`)).status() }).toEqual({ path, status: 404 })
  })
})
