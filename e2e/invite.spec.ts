import { expect, type Locator, type Page, test } from '@playwright/test'
import { installFrameApi } from './fixtures/artifact-api'

// 招待（TM-2）を、本物の Chromium で、キーボードだけで動かす。/api は偽物（fixtures/artifact-api.ts と、この中の route）。
// 写真は `INVITE_SHOTS=<置き場>` を付けたときだけ撮る（広い画面・狭い画面・暗い色）。

test.use({ locale: 'ja-JP' })
const SHOTS = process.env.INVITE_SHOTS

async function tabTo(page: Page, target: Locator, { max = 60 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(`Tab で届かなかった: ${target}`)
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

/** 暗い色にして写し、元の見た目に戻す。 */
async function darkShot(page: Page, path: string, fullPage = false) {
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  // 色の移り変わりが終わるまで待つ（途中を写すと、文字やボタンが薄く写る）。
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await page.waitForTimeout(400)
  await page.screenshot({ path, fullPage })
  await page.evaluate((v) => {
    if (v === null) document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', v)
  }, before)
}

test('keyboard only: invite by email from the share menu, see the link box, cancel the invitation', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const store = await installFrameApi(page)
  await page.goto('/d/d-report')
  const share = page.getByRole('button', { name: '共有', exact: true })
  await tabTo(page, share)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '共有' })
  await expect(dialog.getByRole('textbox', { name: '足す人のメールアドレス' })).toBeFocused()
  await page.keyboard.type('mio@example.com')
  await expect(dialog.getByRole('button', { name: '足す', exact: true })).toBeEnabled()
  await page.keyboard.press('Enter')
  const box = dialog.getByRole('region', { name: 'mio@example.com を招待しました' })
  await expect(box).toBeVisible()
  await expect(box.getByText('この配置では、メールは送られません。リンクをコピーして渡してください。')).toBeVisible()
  await expect(box.getByRole('textbox', { name: '招待のリンク' })).toHaveValue(/\/invite#/)
  await tabTo(page, box.getByRole('button', { name: 'リンクをコピー' }))
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/TM-2_01_共有の窓_招待.png` })
    await darkShot(page, `${SHOTS}/TM-2_02_共有の窓_招待_暗い色.png`)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${SHOTS}/TM-2_03_共有の窓_招待_狭い画面.png` })
    await page.setViewportSize({ width: 1280, height: 720 })
  }
  // 招待中の行のメニューへ、キーボードで。取り消すと行が消える。
  const row = dialog.getByRole('button', { name: 'mio@example.com への招待: 編集できる' })
  await tabTo(page, row)
  await page.keyboard.press('Enter')
  const cancel = page.getByRole('menuitem', { name: '招待を取り消す' })
  await expect(cancel).toBeVisible()
  for (let i = 0; i < 4 && !(await cancel.evaluate((n) => n === document.activeElement)); i++) {
    await page.keyboard.press('ArrowDown')
  }
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row).toHaveCount(0)
  expect(
    store.calls
      .filter((c) => c.method !== 'GET' && c.path !== '/api/notifications/mail')
      .map((c) => `${c.method} ${c.path}`),
  ).toEqual(['POST /api/artifacts/d-report/invitations', 'DELETE /api/invitations/inv-1'])
  expect(problems).toEqual([])
})

test('keyboard only: accept an invitation on /invite (the token stays after #, sent in the body)', async ({ page }) => {
  const problems = watchErrors(page)
  const posts: { path: string; body: unknown }[] = []
  const invitation = {
    id: 'inv-7',
    kind: 'artifact',
    role: 'editor',
    state: 'pending',
    invitedBy: { id: 'u-ume', name: 'うめ' },
    createdAt: '2026-11-28T00:00:00.000Z',
    expiresAt: '2026-12-12T00:00:00.000Z',
  }
  const target = { type: 'artifact', artifactId: 'd-report', artifactKind: 'doc', title: '在庫しらべの報告（11月）' }
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/config') return route.continue()
    // 開いた印（左のメニューの「最近使ったもの」）。本物は 204（routes/artifacts.ts）。
    if (route.request().method() === 'PUT' && /^\/api\/artifacts\/[^/]+\/opened$/.test(url.pathname)) {
      return route.fulfill({ status: 204 })
    }
    const body = route.request().postData()
    if (route.request().method() === 'POST') posts.push({ path: url.pathname, body: body ? JSON.parse(body) : null })
    if (url.pathname === '/api/invitations/mine') {
      return route.fulfill({
        json: { items: [{ ...invitation, id: 'inv-8', kind: 'org', role: 'member' }], emailVerified: true },
      })
    }
    if (url.pathname === '/api/invitations/open') return route.fulfill({ json: { invitation, target } })
    if (url.pathname === '/api/invitations/accept')
      return route.fulfill({ json: { accepted: true, again: false, target } })
    return route.fulfill({ status: 404, json: { error: 'not_found' } })
  })
  const token = 'Iv3_example-token-only-shown-once-k3f9a71xy'
  await page.goto(`/invite#${token}`)
  await expect(page.getByText('うめ さんから、「在庫しらべの報告（11月）」に招待されています。')).toBeVisible()
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/TM-2_04_招待を受ける画面.png`, fullPage: true })
    await darkShot(page, `${SHOTS}/TM-2_05_招待を受ける画面_暗い色.png`, true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${SHOTS}/TM-2_06_招待を受ける画面_狭い画面.png`, fullPage: true })
    await page.setViewportSize({ width: 1280, height: 720 })
  }
  await tabTo(page, page.getByRole('button', { name: '招待を受ける' }).first())
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: '招待を受けました。' })).toBeVisible()
  await expect(page.getByRole('link', { name: '開く' })).toHaveAttribute('href', '/d/d-report')
  expect(posts.map((p) => p.path)).toEqual(['/api/invitations/open', '/api/invitations/accept'])
  expect(posts.every((p) => JSON.stringify(p.body).includes(token))).toBe(true)
  expect(problems).toEqual([])
})
