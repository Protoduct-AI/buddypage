// 一覧と左のメニューの「すぐ出る」と「古いものを残さない」（メモリの控え lib/memo.ts）、メニューの開閉。
import { expect, type Page, test } from '@playwright/test'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

const TITLE = '週の報告 11月第4週'
const card = (page: Page) => page.locator('#results').getByRole('link', { name: TITLE })
const menu = (page: Page) => page.getByRole('navigation', { name: 'メニュー' })

test.use({ locale: 'ja-JP' })

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
})

/** 一覧とメニューの答えを、離すまで止める。 */
async function hold(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((done) => {
    release = done
  })
  await page.route(/\/api\/(artifacts\?|folders)/, async (route) => {
    await gate
    await route.fallback()
  })
  return release
}

test('資料から戻ると、答えを待たずに前の一覧とメニューが出る', async ({ page }) => {
  await page.goto('/')
  await expect(menu(page).getByRole('link', { name: '社内', exact: true })).toBeVisible()
  await card(page).click()
  await page.waitForURL('**/d/d-weekly')
  const release = await hold(page)
  await page.goBack()
  await expect(card(page)).toBeVisible()
  await expect(menu(page).getByRole('link', { name: '社内', exact: true })).toBeVisible()
  await expect(page.getByTestId('nav-skeleton')).toHaveCount(0)
  release()
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'false')
  await expect(card(page)).toBeVisible()
})

test('控えを出した後、見られなくなったものは読み直しで消える', async ({ page }) => {
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await card(page).click()
  await page.waitForURL('**/d/d-weekly')
  await page.route(/\/api\/artifacts\?/, (route) => route.fulfill({ json: { items: [], nextCursor: null, orgs: [] } }))
  await page.goBack()
  await expect(card(page)).toHaveCount(0)
})

test('書き換えの後は、別のタブの控えを使わない', async ({ page }) => {
  await page.goto('/')
  const tab = (name: string) => page.getByRole('main').getByText(name, { exact: true }).first()
  await expect(card(page)).toBeVisible()
  await tab('自分のもの').click()
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'false')
  // 画面の口を通る書き換え（ごみ箱へ）。
  await page
    .locator('#results')
    .getByRole('button', { name: /操作|メニュー/ })
    .first()
    .click()
  await page.getByRole('menuitem', { name: /ごみ箱/ }).click()
  await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'false')
  const release = await hold(page)
  await tab('すべて').click()
  await expect(page.locator('#results').getByRole('status')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  release()
})

test('初めの読み込みは骨組みを出し、「フォルダはまだありません」を先に出さない', async ({ page }) => {
  const release = await hold(page)
  await page.goto('/')
  await expect(page.getByTestId('nav-skeleton').first()).toBeVisible()
  await expect(page.getByText('フォルダはまだありません')).toHaveCount(0)
  release()
  await expect(menu(page).getByRole('link', { name: '社内', exact: true })).toBeVisible()
  await expect(page.getByTestId('nav-skeleton')).toHaveCount(0)
})

test('メニューの開閉: なめらかに動き、焦点が移り、読み直しても畳んだまま。隠れたメニューは押せない', async ({
  page,
}) => {
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await menu(page).getByRole('button', { name: 'メニューを閉じる' }).press('Enter')
  const open = page.getByRole('button', { name: 'メニューを開く' })
  await expect(open).toBeFocused()
  await expect(menu(page)).toHaveCount(0)
  await expect.poll(() => page.locator('#main').evaluate((el) => el.getBoundingClientRect().left)).toBe(0)
  await page.keyboard.press('Shift+Tab')
  expect(await page.evaluate(() => document.activeElement?.closest('nav') === null)).toBe(true)
  await page.reload()
  await expect(card(page)).toBeVisible()
  await expect(menu(page)).toHaveCount(0)
  await open.press('Enter')
  await expect(menu(page).getByRole('button', { name: 'メニューを閉じる' })).toBeFocused()
  await expect(open).toBeHidden()
  // 横に送る帯が出ない。
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

/** スターの付いたものが左のメニューに出ていて、資料を開いた所まで進める。 */
async function openedDoc(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('nav-starred-heading')).toBeVisible()
  await card(page).click()
  await page.waitForURL('**/d/d-weekly')
}

test('戻る前に別の人になっていたら、前の人の一覧もメニューも残さない', async ({ page }) => {
  await openedDoc(page)
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: { user: { id: 'someone-else', name: '別の人', email: 'b@example.com', avatarUrl: null }, memberships: [] },
    }),
  )
  await hold(page) // 新しい人の答えは、まだ来ない。
  await page.goBack()
  await expect(page.getByTestId('nav-skeleton').first()).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByTestId('nav-starred-heading')).toHaveCount(0)
  await expect(menu(page).getByRole('link', { name: '社内', exact: true })).toHaveCount(0)
})

for (const status of [401, 403, 502]) {
  test(`戻った後に ${status} で断られたら、控えから出したものも下げる`, async ({ page }) => {
    await openedDoc(page)
    await page.route(/\/api\/(me$|artifacts\?|folders|org\/limits)/, (route) =>
      route.fulfill({ status, json: { error: 'refused' } }),
    )
    await page.goBack()
    await expect(page.getByTestId('nav-starred-heading')).toHaveCount(0)
    await expect(card(page)).toHaveCount(0)
    await expect(menu(page).getByRole('link', { name: '社内', exact: true })).toHaveCount(0)
    // 名前とメールも（「自分のメニュー」に出る）。
    await menu(page).getByRole('button', { name: '自分のメニュー' }).click()
    await expect(page.getByRole('menuitem', { name: 'ログアウト' })).toBeVisible()
    await expect(page.getByText('me@example.com')).toHaveCount(0)
  })
}

test('組織を切り替えた直後、前の組織のスターとフォルダを出さない', async ({ page }) => {
  let currentOrgId = 'P'
  const orgs = [
    { id: 'P', name: 'うめ', kind: 'personal', role: 'owner' },
    { id: 'T', name: '営業チーム', kind: 'team', role: 'member' },
  ]
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        user: { id: 'u-me', name: 'うめ', email: 'me@example.com', avatarUrl: null },
        memberships: [],
        orgs,
        currentOrgId,
        teams: true,
      },
    }),
  )
  await page.route('**/api/me/current-org', (route) => {
    currentOrgId = 'T'
    return route.fulfill({ json: { currentOrgId } })
  })
  await page.goto('/')
  await expect(page.getByTestId('nav-starred-heading')).toBeVisible()
  await hold(page)
  await menu(page)
    .getByRole('button', { name: /組織を切り替える/ })
    .click()
  await page.getByRole('menuitemradio', { name: /営業チーム/ }).click()
  await expect(page.getByTestId('nav-skeleton').first()).toBeVisible()
  await expect(page.getByTestId('nav-starred-heading')).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
})
