import { expect, test } from '@playwright/test'
import { installListApi } from './fixtures/list-api'

// ログアウトの導線（直し H。T1-2a の追加の直し）。セルフホスト（Cloudflare Access）の配置で、左下の「自分」の
// メニューの「ログアウト」から、Access のログアウトの道（アプリのホストの `/cdn-cgi/access/logout`）へ移る。
// 出典: https://developers.cloudflare.com/cloudflare-one/identity/users/session-management/
//
// 手元の wrangler dev には Access が無いので、ログアウトの道は、ここで手元の答えにする（中身は見ない）。
// `/api/config` は本物の Worker（LOGIN_PROVIDER は access）に聞く（手元の答えの道具が通す）。一覧の /api は手元の答え。

test('keyboard only: My menu → Sign out goes to the Access logout path on the app’s own host', async ({ page }) => {
  await installListApi(page)
  const logout: string[] = []
  await page.route('**/cdn-cgi/access/logout**', (route) => {
    logout.push(route.request().url())
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<title>logged out</title><h1>logged out</h1>',
    })
  })

  await page.goto('/')
  await expect(page.locator('main h1')).toBeVisible()

  const me = page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'My menu' })
  await me.focus()
  await page.keyboard.press('Enter')
  const item = page.getByRole('menuitem', { name: 'Sign out' })
  await expect(item).toBeVisible()
  // 最後の項目へ（キーボードだけ）。
  await page.keyboard.press('End')
  await expect(item).toBeFocused()
  await page.keyboard.press('Enter')

  await page.waitForURL('**/cdn-cgi/access/logout')
  expect(new URL(page.url()).origin).toBe(new URL(test.info().project.use.baseURL as string).origin)
  expect(logout.map((url) => new URL(url).pathname)).toEqual(['/cdn-cgi/access/logout'])
})
