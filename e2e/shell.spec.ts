import { expect, test } from '@playwright/test'
import { installListApi } from './fixtures/list-api'

// 骨組みの確かめ（T1-1）。画面の入口が、本物のブラウザーで開く。
// あとの作業は、このフォルダに <名前>.spec.ts を足す（例: room-tabs.spec.ts、empty-doc.spec.ts、empty-board.spec.ts）。

test('the app shell opens, applies the default theme, and loads without CSP or console errors', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  // 一覧（T1-5b）は /api を読む。手元の wrangler dev にはログインが無いので、/api は手元の答えにする。
  await installListApi(page)

  const response = await page.goto('/')
  expect(response?.status()).toBe(200)
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'")

  await expect(page.locator('main h1')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'u-c')
  expect(problems).toEqual([])
})

test('the design tokens reach the page: the default look is C (white ground, near-black text)', async ({ page }) => {
  await page.goto('/')
  const body = page.locator('body')
  await expect(body).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(body).toHaveCSS('color', 'rgb(13, 13, 13)')
})

test('every screen slot is filled (no placeholder left); an unknown path shows not-found', async ({ page }) => {
  // 一覧とごみ箱は T1-5b、文書・ボードの外枠と公開リンクは T1-6b、設定は T1-10、同意は T1-8a1、承認は T1-8b が
  // 埋めた（list・artifact-frame・settings・consent・approval の各 spec が中身を確かめる）。段1の差し込み口に、
  // 仮の表示はもう残っていない。
  await installListApi(page)
  for (const path of ['/', '/trash', '/settings', '/d/x', '/b/x', '/s/x']) {
    await page.goto(path)
    await expect(page.locator('main h1')).toBeVisible()
    await expect(page.locator('[data-slot="placeholder"]')).toHaveCount(0)
  }
  await page.goto('/no/such/page')
  await expect(page.locator('[data-slot="placeholder"]')).toHaveCount(0)
  await expect(page.getByRole('link')).toBeVisible()
})

// 直し C の 4: ブラウザーのテストのサーバーは、本体の移行を当てた D1 で動く。偽の応答で止めていない要求も、
// 500 の道（サーバーの記録の `unhandled error`）に入らない。無い公開リンクは、ふつうの「使えません」（404）。
test('the test server runs on the real schema: an unknown public link is a plain 404, not a server error', async ({
  request,
}) => {
  const res = await request.get('/s/x', { headers: { Accept: 'application/json' } })
  expect(res.status()).toBe(404)
  expect((await res.json()).error).toBe('not_found')
})

test('switching the theme attribute alone changes the look (tokens, not hard-coded values)', async ({ page }) => {
  await page.goto('/')
  const body = page.locator('body')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await expect(body).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-b'))
  await expect(body).toHaveCSS('background-color', 'rgb(244, 245, 247)')
})
