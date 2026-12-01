import { expect, type Page, test } from '@playwright/test'
import { PRODUCT } from '../packages/shared/src/product'
import { installFrameApi } from './fixtures/artifact-api'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 見た目と名前の確定（T1-12）を、本物の Chromium で確かめる。
// - 既定の見た目が C（<html data-theme="u-c">）。画面に出る名前が PRODUCT.name（今の値は product.ts）。
// - 書体は自分の所（/fonts/）から読み、外の配布元へは取りに行かない。CSP の font-src は 'self' のまま。
// - リンクの既定は、まわりの文字の色を継ぐ。文章の中のリンク（`link`）は、リンクの色と下線。
// - 窓の後ろの幕は、トークン（--color-scrim）の色。
// 見本と並べる写真は、`LOOK_SCREENSHOTS=<置き場>` を付けたときだけ撮る。

test.use({ locale: 'ja-JP' })

// 名前は1か所の設定から読む（名前を直に書かない決まり。scripts/check-names.ts）。
const NAME = PRODUCT.name

function watch(page: Page) {
  const problems: string[] = []
  const requests: { url: string; type: string }[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('request', (req) => requests.push({ url: req.url(), type: req.resourceType() }))
  return { problems, requests }
}

test('default look is C, the product name is shown, and the fonts come from our own origin without loosening the CSP', async ({
  page,
  baseURL,
}) => {
  const { problems, requests } = watch(page)
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  const response = await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()

  // 見た目と名前。
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'u-c')
  await expect(page).toHaveTitle(NAME)
  await expect(page.getByRole('navigation', { name: 'メニュー' }).getByText(NAME, { exact: true })).toBeVisible()
  await expect(page.locator('[data-slot="brand-mark"]').first()).toBeVisible()

  // CSP は緩めていない（書体は 'self' だけ）。
  const csp = response?.headers()['content-security-policy'] ?? ''
  expect(csp).toMatch(/(^|; )font-src 'self'(;|$)/)
  expect(csp).toMatch(/(^|; )style-src 'self' 'unsafe-inline'(;|$)/)

  // 書体が読み込まれた（英数字は Inter、日本語は Noto Sans JP）。
  await page.evaluate(() => document.fonts.ready)
  const loaded = await page.evaluate(() =>
    [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replaceAll(/["']/g, '')),
  )
  expect(loaded).toContain('Inter')
  expect(loaded).toContain('Noto Sans JP')
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Inter"?,/)

  // 書体の要求は全部 /fonts/ の下、ほかの要求も全部、自分の所だけ。
  const origin = new URL(baseURL ?? '').origin
  const fonts = requests.filter((r) => r.type === 'font')
  expect(fonts.length).toBeGreaterThan(0)
  for (const r of fonts) expect(r.url.startsWith(`${origin}/fonts/`)).toBe(true)
  expect(fonts.some((r) => r.url.includes('/fonts/v1/inter/'))).toBe(true)
  expect(fonts.some((r) => r.url.includes('/fonts/v1/noto-sans-jp/'))).toBe(true)
  for (const r of requests) if (!r.url.startsWith('data:')) expect(new URL(r.url).origin).toBe(origin)
  // 日本語は、画面に出た字を含むファイルだけを読む（124 ファイルの全部は読まない）。
  expect(fonts.filter((r) => r.url.includes('/fonts/v1/noto-sans-jp/')).length).toBeLessThan(60)
  expect(problems).toEqual([])
})

test('the icon is served from our own origin', async ({ page, request }) => {
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg')
  const svg = await request.get('/favicon.svg')
  expect(svg.status()).toBe(200)
  expect(svg.headers()['content-type']).toContain('image/svg+xml')
  const png = await request.get('/apple-touch-icon.png')
  expect(png.status()).toBe(200)
  expect(png.headers()['content-type']).toContain('image/png')
  const font = await request.get('/fonts/v1/inter/inter-latin-wght-normal.woff2')
  expect(font.status()).toBe(200)
  expect(font.headers()['content-type']).toContain('font/woff2')
})

test('links inherit the text colour by default; a link in running text uses the link colour and an underline', async ({
  page,
}) => {
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  const title = page.getByRole('link', { name: '見積もりの下書き' })
  await expect(title).toBeVisible()
  // 題のリンクは、画面ごとの上書き無しで、まわりの文字の色（黒）になる。
  await expect(title).toHaveCSS('color', 'rgb(13, 13, 13)')
  await page.evaluate(() => {
    const p = document.createElement('p')
    p.innerHTML = '文の中の <a class="link" href="#x" id="inline-link">リンク</a>'
    document.querySelector('main')?.append(p)
  })
  const inline = page.locator('#inline-link')
  await expect(inline).toHaveCSS('color', 'rgb(21, 88, 176)')
  await expect(inline).toHaveCSS('text-decoration-line', 'underline')
})

test('the scrim behind a dialog comes from the token', async ({ page }) => {
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await page.getByRole('button', { name: 'フォルダを作る' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.4)')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)')
})

test('the public link screen and the consent screen show the product name', async ({ page }) => {
  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1, name: PUBLIC_VIEW.title })).toBeVisible()
  await expect(page.locator('header').getByText(NAME, { exact: true })).toBeVisible()

  await page.addInitScript((data) => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.getElementById('oauth-consent-data')) return
      const el = document.createElement('script')
      el.type = 'application/json'
      el.id = 'oauth-consent-data'
      el.textContent = JSON.stringify(data)
      document.head.appendChild(el)
    })
  }, CONSENT_VIEW)
  await page.goto('/consent')
  await expect(page.locator('[data-slot="consent"]')).toContainText(NAME)
  await expect(page).toHaveTitle(NAME)
})

test('screenshots next to the mockups (only with LOOK_SCREENSHOTS)', async ({ page }) => {
  const dir = process.env.LOOK_SCREENSHOTS
  test.skip(!dir, 'LOOK_SCREENSHOTS が無いときは撮らない')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await shot('T1-12_01_一覧_明るい')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('T1-12_12_一覧_暗い')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))

  await page.unrouteAll()
  await installFrameApi(page)
  await page.goto('/d/d-report')
  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' }).getByText('はるか')).toBeVisible()
  await shot('T1-12_10_共有のメニュー')
  await page.keyboard.press('Escape')

  await page.unrouteAll()
  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await shot('T1-12_20_公開リンク')
})

const PUBLIC_VIEW = {
  title: '在庫しらべの報告（11月）',
  kind: 'doc',
  content: {
    type: 'text',
    text: '3つの店の在庫を、2週間かけて数えました。帳簿と実際の数が合わない品は、全体の1割ほどでした。\n\nずれの多くは、入荷した日に帳簿へ入れていないことが原因です。',
  },
  savedAt: new Date(Date.now() - 22 * 60_000).toISOString(),
  expiresAt: null,
  notice: 'unverified_user_content',
}

const CONSENT_VIEW = {
  kind: 'consent',
  handle: 'handle-e2e',
  client: { name: 'Claude Code', domain: null },
  redirectHost: '127.0.0.1',
  redirectIsLoopback: true,
  scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
  person: { name: 'はるか', email: 'haruka@example.com' },
  expiresAt: Date.now() + 600_000,
}
