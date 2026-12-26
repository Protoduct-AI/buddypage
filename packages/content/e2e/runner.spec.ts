// 中身の Worker を本物の workerd（`wrangler dev`）で立て、ブラウザーで runner を動かす（TP-1。Chromium・Firefox）。
// 本体の画面の代わり（作り物の本体のオリジン）は、e2e/host-server.ts。枠の扱い（新しい枠、1回だけ渡す）は、
// SPEC v07 4.1 の形を、テストの中で最小に書いたもの（本物は TP-4）。破ろうとする一覧の全部は TP-5。
import { expect, type Page, test } from '@playwright/test'
import { type FrameMessage, newNonce, parseFrameMessage, runnerUrl } from '../src/protocol'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
/** runner の frame-ancestors に入れた、作り物の本体（playwright.config.ts の webServer と同じ値）。 */
const APP = `http://localhost:${8795 + SHIFT}`
/** frame-ancestors に入れた、もう1つの本体（本物の本体の Worker。文書の図の枠。T2b-12）。 */
const REAL_APP = `http://127.0.0.1:${8797 + SHIFT}`
const REAL_APP_2 = `http://127.0.0.1:${8798 + SHIFT}`
/** frame-ancestors に入れた、3つ目の本物の本体（HTML のスライドの枠。TG-5）。 */
const REAL_APP_3 = `http://127.0.0.1:${8799 + SHIFT}`
/** frame-ancestors に入れていない、ほかのサイト（同じ作り物のサーバーの、別の番号）。 */
const OTHER = `http://localhost:${8794 + SHIFT}`

/** 本体役の殻を開く（host-server.ts。殻の CSP の frame-src は、中身のオリジン1つだけ）。 */
async function openHost(page: Page, origin = APP) {
  await page.goto(`${origin}/`)
}

/**
 * 新しい枠を作り、`ready` を待って、形とソースを1回だけ渡す。届いた知らせ（parseFrameMessage を通したもの）を貯める。
 * `deliverTwice` なら、もう1通渡してみる（runner が捨てることを見る）。
 */
async function mount(
  page: Page,
  format: string,
  source: string,
  opts: { deliverTwice?: string } = {},
): Promise<{ nonce: string; frameName: string }> {
  const nonce = newNonce()
  const frameName = `f${nonce.slice(0, 8)}`
  await page.evaluate(
    ({ url, nonce, format, source, frameName, second }) => {
      const w = window as unknown as { __msgs: unknown[]; __ready: number }
      w.__msgs = []
      w.__ready = 0
      const iframe = document.createElement('iframe')
      iframe.name = frameName
      iframe.setAttribute('sandbox', 'allow-scripts')
      iframe.setAttribute('allow', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.style.width = '800px'
      iframe.style.height = '600px'
      iframe.src = url
      let delivered = false
      window.addEventListener('message', (e) => {
        if (e.source !== iframe.contentWindow || e.origin !== 'null') return
        w.__msgs.push(e.data)
        const d = e.data as { type?: string; nonce?: string }
        if (d?.type === 'ready' && d.nonce === nonce && !delivered) {
          delivered = true
          w.__ready++
          iframe.contentWindow?.postMessage({ type: 'render', nonce, format, source }, '*')
          if (second !== null) iframe.contentWindow?.postMessage({ type: 'render', nonce, format, source: second }, '*')
        }
      })
      document.body.append(iframe)
    },
    { url: runnerUrl(CONTENT, nonce), nonce, format, source, frameName, second: opts.deliverTwice ?? null },
  )
  return { nonce, frameName }
}

async function messages(page: Page, nonce: string): Promise<FrameMessage[]> {
  const raw = (await page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)) as unknown[]
  return raw.map((d) => parseFrameMessage(d, nonce)).filter((m): m is FrameMessage => m !== null)
}

async function waitFor(page: Page, nonce: string, type: FrameMessage['type'], timeout = 15_000) {
  await expect.poll(async () => (await messages(page, nonce)).some((m) => m.type === type), { timeout }).toBe(true)
  return messages(page, nonce)
}

const frame = (page: Page, name: string) => page.frame({ name })

test.describe('runner（本物の wrangler dev）', () => {
  test('HTML: インラインのスクリプトと onclick が動き、描けたら rendered（高さつき）', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(
      page,
      'html',
      `<!doctype html><html><head><style>h1{color:rgb(1,2,3)}</style></head><body><h1 id="t">x</h1>
       <button id="b" onclick="this.textContent='clicked'">b</button>
       <script>document.getElementById('t').textContent = 'hello ' + (1 + 1)</script></body></html>`,
    )
    const msgs = await waitFor(page, nonce, 'rendered')
    expect(msgs.filter((m) => m.type === 'ready')).toHaveLength(1)
    const rendered = msgs.find((m) => m.type === 'rendered')
    expect(rendered?.type === 'rendered' && rendered.height).toBeGreaterThan(0)
    const f = frame(page, frameName)
    await expect(f?.locator('#t') ?? page.locator('#none')).toHaveText('hello 2')
    await f?.locator('#b').click()
    await expect(f?.locator('#b') ?? page.locator('#none')).toHaveText('clicked')
    expect(msgs.filter((m) => m.type === 'error')).toEqual([])
  })

  test('React: 既定の書き出しの部品を描く（JSX・TypeScript・useState）', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(
      page,
      'react',
      `import { useState } from 'react'
       type P = { start?: number }
       export default function App({ start = 1 }: P) {
         const [n, setN] = useState<number>(start)
         return <button id="c" onClick={() => setN(n + 1)}>count {n}</button>
       }`,
    )
    await waitFor(page, nonce, 'rendered')
    const f = frame(page, frameName)
    await expect(f?.locator('#c') ?? page.locator('#none')).toHaveText('count 1')
    await f?.locator('#c').click()
    await expect(f?.locator('#c') ?? page.locator('#none')).toHaveText('count 2')
    expect((await messages(page, nonce)).filter((m) => m.type === 'error')).toEqual([])
  })

  test('React: 渡していない部品を読むと、エラーを知らせる', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(page, 'react', `import x from 'lodash'\nexport default () => <p>{x}</p>`)
    const msgs = await waitFor(page, nonce, 'error')
    expect(msgs.find((m) => m.type === 'error')).toMatchObject({ message: expect.stringContaining('lodash') })
  })

  test('SVG を描く', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(
      page,
      'svg',
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect id="r" width="100" height="50" fill="red"/></svg>',
    )
    await waitFor(page, nonce, 'rendered')
    await expect(frame(page, frameName)?.locator('#r') ?? page.locator('#none')).toHaveCount(1)
  })

  const DIAGRAMS: [string, string][] = [
    ['flowchart', 'flowchart TD\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n  B -->|no| A'],
    ['sequence', 'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi'],
    ['class', 'classDiagram\n  Animal <|-- Duck\n  Animal : +int age\n  Duck : +swim()'],
    ['state', 'stateDiagram-v2\n  [*] --> Still\n  Still --> Moving\n  Moving --> [*]'],
    [
      'gantt',
      'gantt\n  dateFormat YYYY-MM-DD\n  title Plan\n  section A\n  Task1 :a1, 2026-01-01, 3d\n  Task2 :after a1, 2d',
    ],
    ['pie', 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85'],
    ['er', 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE_ITEM : contains'],
  ]
  for (const [name, source] of DIAGRAMS) {
    test(`Mermaid: ${name} を描く（ELK を抜いた束で）`, async ({ page }) => {
      await openHost(page)
      const { nonce, frameName } = await mount(page, 'mermaid', source)
      const msgs = await waitFor(page, nonce, 'rendered', 30_000)
      expect(msgs.filter((m) => m.type === 'error')).toEqual([])
      const svg = frame(page, frameName)?.locator('#diagram svg') ?? page.locator('#none')
      await expect(svg).toHaveCount(1)
      const box = await svg.boundingBox()
      expect(box?.width ?? 0).toBeGreaterThan(20)
    })
  }

  test('Mermaid: ELK の配置を頼んでも、ELK は入っていないので dagre で描く', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(
      page,
      'mermaid',
      '---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A --> B',
    )
    const msgs = await waitFor(page, nonce, 'rendered', 30_000)
    expect(msgs.filter((m) => m.type === 'error')).toEqual([])
    await expect(frame(page, frameName)?.locator('#diagram svg') ?? page.locator('#none')).toHaveCount(1)
  })

  test('Mermaid: 書き間違いは、エラーを知らせる（rendered も来る）', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(page, 'mermaid', 'flowchart TD\n  A -->')
    await waitFor(page, nonce, 'error', 30_000)
    await waitFor(page, nonce, 'rendered')
  })

  test('2通目の render は捨てる（同じ枠には1回だけ）', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(page, 'html', '<p id="p">first</p>', {
      deliverTwice: '<p id="p">second</p>',
    })
    await waitFor(page, nonce, 'rendered')
    await page.waitForTimeout(300)
    await expect(frame(page, frameName)?.locator('#p') ?? page.locator('#none')).toHaveText('first')
  })

  test('ページのコードが # を変えても、印は変わらない。外のリンクは open_link、中の # はそのまま', async ({ page }) => {
    await openHost(page)
    const { nonce, frameName } = await mount(
      page,
      'html',
      `<a id="ext" href="https://example.org/path?q=1">ext</a> <a id="js" href="javascript:void 0">js</a>
       <a id="hash" href="#sec">hash</a> <a id="self" href="/runner.html">self</a>
       <svg width="50" height="20"><a id="svg" href="https://example.net/s"><text y="15">svg</text></a></svg>
       <p id="sec">sec</p><script>location.hash = 'deadbeef'</script>`,
    )
    await waitFor(page, nonce, 'rendered')
    const f = frame(page, frameName)
    await f?.locator('#hash').click()
    await f?.locator('#js').click()
    await f?.locator('#self').click()
    await f?.locator('#ext').click()
    await f?.locator('#svg text').click()
    await expect.poll(async () => (await messages(page, nonce)).filter((m) => m.type === 'open_link').length).toBe(2)
    const links = (await messages(page, nonce)).filter((m) => m.type === 'open_link')
    expect(links).toEqual([
      { type: 'open_link', nonce, url: 'https://example.org/path?q=1' },
      { type: 'open_link', nonce, url: 'https://example.net/s' },
    ])
    // 枠は移動していない（同じ枠の中のまま）。
    await expect(f?.locator('#sec') ?? page.locator('#none')).toHaveCount(1)
  })

  test('枠の中から、外へも中身のオリジンへも読めない（connect-src none）。不透明なオリジン', async ({ page }) => {
    await openHost(page)
    const { nonce } = await mount(
      page,
      'html',
      `<script>
        const out = []
        out.push('origin=' + self.origin)
        try { document.cookie; out.push('cookie=readable') } catch (e) { out.push('cookie=blocked') }
        try { localStorage.length; out.push('ls=readable') } catch (e) { out.push('ls=blocked') }
        fetch('${CONTENT}/runner.html').then(() => out.push('fetch=ok'), () => out.push('fetch=blocked'))
          .finally(() => { throw new Error('probe ' + out.join(' ')) })
      </script>`,
    )
    await expect
      .poll(async () => (await messages(page, nonce)).find((m) => m.type === 'error' && m.message.includes('probe')))
      .toBeTruthy()
    const probe = (await messages(page, nonce)).find((m) => m.type === 'error' && m.message.includes('probe'))
    expect(probe?.type === 'error' && probe.message).toContain('origin=null')
    expect(probe?.type === 'error' && probe.message).toContain('cookie=blocked')
    expect(probe?.type === 'error' && probe.message).toContain('ls=blocked')
    expect(probe?.type === 'error' && probe.message).toContain('fetch=blocked')
  })

  test('runner を直に開くと、中身は渡されず、不透明なオリジン', async ({ page }) => {
    await page.goto(runnerUrl(CONTENT, newNonce()))
    await expect(page.locator('#bp-empty')).toHaveText('中身は渡されていません。')
    expect(await page.evaluate(() => self.origin)).toBe('null')
  })

  test('frame-ancestors に無いサイトの枠では、runner が読み込まれない（ready が来ない）', async ({ page }) => {
    // ほかのサイトの殻（CSP なし）。
    const nonce = newNonce()
    await page.goto(`${OTHER}/x`)
    await page.evaluate(
      ({ url }) => {
        const w = window as unknown as { __msgs: unknown[] }
        w.__msgs = []
        window.addEventListener('message', (e) => w.__msgs.push(e.data))
        const iframe = document.createElement('iframe')
        iframe.setAttribute('sandbox', 'allow-scripts')
        iframe.src = url
        document.body.append(iframe)
      },
      { url: runnerUrl(CONTENT, nonce) },
    )
    await page.waitForTimeout(2_000)
    expect(await messages(page, nonce)).toEqual([])
    // 対照: 本体からは描ける。
    await openHost(page)
    const ok = await mount(page, 'html', '<p>ok</p>')
    await waitFor(page, ok.nonce, 'rendered')
  })
})

test.describe('中身の Worker の応答（本物の静的ファイルの層を通して）', () => {
  test('runner.html のヘッダー', async ({ request }) => {
    const res = await request.get(`${CONTENT}/runner.html`)
    expect(res.status()).toBe(200)
    const h = res.headers()
    expect(h['content-security-policy']).toBe(
      [
        'sandbox allow-scripts',
        "default-src 'none'",
        `script-src 'unsafe-inline' 'unsafe-eval' ${CONTENT}/lib/`,
        "style-src 'unsafe-inline'",
        'img-src data: blob:',
        'media-src data: blob:',
        `font-src ${CONTENT}/fonts/`,
        "connect-src 'none'",
        "frame-src 'none'",
        "worker-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        `frame-ancestors ${APP} ${REAL_APP} ${REAL_APP_2} ${REAL_APP_3}`,
      ].join('; '),
    )
    expect(h['x-content-type-options']).toBe('nosniff')
    expect(h['referrer-policy']).toBe('no-referrer')
    expect(h['x-dns-prefetch-control']).toBe('off')
    expect(h['cross-origin-opener-policy']).toBe('same-origin')
    // 検索よけ（SPEC_LP_v01 の TW-4）。
    expect(h['x-robots-tag']).toBe('noindex, nofollow')
    expect(h['permissions-policy']).toContain('camera=()')
    expect(h['content-type']).toBe('text/html; charset=utf-8')
    expect(h['set-cookie']).toBeUndefined()
  })
  test('決まったファイル以外は 404（静的ファイルの層が、別の答えを返さない）', async ({ request }) => {
    for (const path of ['/', '/runner', '/index.html', '/lib/', '/lib/react.js', '/build-meta.json', '/runner.html?x'])
      expect({ path, status: (await request.get(`${CONTENT}${path}`, { maxRedirects: 0 })).status() }).toEqual({
        path,
        status: 404,
      })
  })
})
