import { expect, type Page, test } from '@playwright/test'

// 承認の画面（T1-8b）を、本物の Chromium で開く。
// - 画面は本物（wrangler dev が配るビルド済みの束と、静的ファイルの安全のヘッダー）。
// - 手元の wrangler dev にはログインが無く、本物の /api は門で断られるので、/api/approvals だけをここで答える
//   （答えの形は packages/api の routes/approvals.ts。中身は架空の例）。
// - ほかのサイトに埋め込まれない（X-Frame-Options・frame-ancestors）、ほかのサイトから押させられない（本物の
//   Worker が、よそのオリジンの POST を 403 で断る）ことを、本物のサーバーで見る。
// 見本と並べる写真は、`APPROVAL_SCREENSHOT=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

const HASH = 'c'.repeat(64)
const approval = (state = 'pending') => ({
  id: 'ap-e2e',
  state,
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'doc-1', title: '来期の計画', kind: 'doc' },
  requester: { via: 'oauth', agentName: 'Helper Agent', onBehalfOf: 'うめ' },
  change: {
    kind: 'add',
    subject: { type: 'link', name: null, email: null, shortId: null, outsider: true },
    after: { role: 'viewer', version: 'current', expiresAt: '2026-12-31T14:59:00.000Z' },
  },
  baseMetaRev: 3,
  currentMetaRev: 3,
  changeHash: HASH,
  createdAt: '2026-11-25T01:00:00.000Z',
  expiresAt: '2026-11-26T01:00:00.000Z',
  decidedAt: null,
})

async function fakeApprovalApi(page: Page) {
  const posts: { path: string; body: unknown }[] = []
  await page.route('**/api/approvals/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET') return route.fulfill({ json: { approval: approval() } })
    posts.push({ path, body: req.postDataJSON() })
    if (path.endsWith('/approve')) {
      return route.fulfill({
        json: { approval: approval('approved'), url: 'https://app.example.com/s/abc', metaRev: 4 },
      })
    }
    return route.fulfill({ json: { approval: approval('rejected') } })
  })
  return posts
}

test('keyboard only: read what would widen, then approve; the link is shown once with a named copy button', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  const posts = await fakeApprovalApi(page)
  const response = await page.goto('/approvals/ap-e2e')
  // 静的ファイルとして配る画面にも、埋め込みを禁じるヘッダーが付く。
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'")

  const screen = page.locator('[data-slot="approval"]')
  await expect(screen.locator('h1')).toHaveText('エージェントが共有を広げようとしています')
  await expect(screen.locator('h1')).toBeFocused()
  await expect(screen.locator('[data-slot="requester"]')).toContainText('Helper Agent（うめ 経由）')
  await expect(screen.locator('[data-slot="subject"] dd')).toContainText('リンクを知っている全員（公開）')
  await expect(screen.locator('[data-slot="role"] dd')).toHaveText('閲覧')
  await expect(screen.locator('[data-slot="version"] dd')).toHaveText('承認した時点の中身を版にして固定')
  await expect(screen.locator('[data-slot="expires"] dd')).toContainText('2026')
  if (process.env.APPROVAL_SCREENSHOT) await page.screenshot({ path: process.env.APPROVAL_SCREENSHOT, fullPage: true })

  // Tab だけで「断る」→「承認する」。Enter で承認する。
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '断る' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '承認する' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(screen.locator('h1')).toHaveText('承認しました')
  expect(posts).toEqual([{ path: '/api/approvals/ap-e2e/approve', body: { changeHash: HASH } }])
  await expect(screen.locator('[data-slot="link"]')).toContainText('https://app.example.com/s/abc')
  await expect(page.getByRole('button', { name: 'リンクをコピー' })).toBeVisible()
  if (process.env.APPROVAL_SCREENSHOT) {
    await page.screenshot({ path: process.env.APPROVAL_SCREENSHOT.replace(/\.png$/, '_承認後.png'), fullPage: true })
  }
  expect(problems).toEqual([])
})

test('keyboard only: decline', async ({ page }) => {
  const posts = await fakeApprovalApi(page)
  await page.goto('/approvals/ap-e2e')
  await expect(page.locator('h1')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await expect(page.locator('h1')).toHaveText('断りました')
  expect(posts.map((p) => p.path)).toEqual(['/api/approvals/ap-e2e/reject'])
})

test('another site cannot frame the screen, and cannot make the browser approve (the real worker answers 403)', async ({
  page,
  baseURL,
}) => {
  // 承認の画面を枠に入れるページ（Playwright が答える。DENY と frame-ancestors 'none' は、同じオリジンからの
  // 埋め込みも拒む。よそのオリジンの枠は、Chromium が手元のアドレスへの読み込みそのものを止めることがあり、
  // ヘッダーの確かめにならないため、同じオリジンで確かめる）。
  const foreign = (baseURL ?? '').replace('127.0.0.1', 'localhost')
  await fakeApprovalApi(page)
  await page.route(`${baseURL}/frame-test`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><iframe id="f" src="${baseURL}/approvals/ap-e2e" width="600" height="400"></iframe>`,
    }),
  )
  const framed = page.waitForResponse((r) => r.url() === `${baseURL}/approvals/ap-e2e`)
  await page.goto(`${baseURL}/frame-test`)
  // 画面の HTML は届いている（ヘッダーで拒まれた、を確かめるため）。
  expect((await framed).status()).toBe(200)
  const child = page.frames().find((f) => f !== page.mainFrame())
  expect(child).toBeTruthy()
  // goto は、枠の読み込みが終わるまで待つ（load）。拒まれた枠には、画面の HTML（#root）が無い。
  expect(await child?.locator('#root').count()).toBe(0)

  // よそのオリジンからの書き換え（Cookie つきでも）は、本物の Worker が断る。
  for (const action of ['approve', 'reject']) {
    const res = await page.request.post(`${baseURL}/api/approvals/ap-e2e/${action}`, {
      headers: { Origin: foreign, 'Content-Type': 'application/json', Cookie: 'app_session=x' },
      data: { changeHash: HASH },
    })
    expect(res.status()).toBe(403)
    expect((await res.json()).error).toBe('csrf')
  }
})
