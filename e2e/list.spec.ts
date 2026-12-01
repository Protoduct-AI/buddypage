import { expect, type Locator, type Page, test } from '@playwright/test'
import { type FakeTrash, installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 一覧・ごみ箱の画面（T1-5b）を、本物の Chromium で、キーボードだけで動かす。
// 画面は本物（wrangler dev が配るビルド済みの束）。/api だけを fixtures/list-api.ts が答える。
// 見本と並べる写真は、`LIST_SCREENSHOTS=<置き場>` を付けて回したときだけ撮る。

// 画面の言葉は日本語で確かめる（ブラウザーの言葉で決まるため）。
test.use({ locale: 'ja-JP' })

/** Tab だけで、目当ての所まで進む（マウスを使わない）。 */
async function tabTo(page: Page, target: Locator, { back = false, max = 80 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(
    `Tab で届かなかった: ${target} / 今の焦点: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}`,
  )
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

test('keyboard only: create a document, open one, move one to the trash, and restore it', async ({ page }) => {
  const problems = watchErrors(page)
  const store = await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()

  // 最初の Tab は「中身へ飛ぶ」。
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: '中身へ飛ぶ' })).toBeFocused()

  // 作る: タイルの「文書」まで Tab で進み、Enter。すぐ空の文書が開く。
  await tabTo(page, page.getByRole('button', { name: /^文書/ }))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/d\/new-doc$/)
  expect(store.calls.find((c) => c.method === 'POST' && c.path === '/api/artifacts')?.key).toBeTruthy()

  // 開く: 一覧に戻り、カードの題まで Tab で進み、Enter。
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await tabTo(page, page.getByRole('link', { name: '見積もりの下書き' }))
  // 焦点の輪（U-C_17）: カード全体に 3px の輪が出る。
  const card = page.locator('article', { has: page.getByRole('link', { name: '見積もりの下書き' }) })
  await expect(card).toHaveCSS('outline-width', '3px')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/d\/d-quote$/)

  // ごみ箱へ: カードの「⋯」まで Tab で進み、Enter でメニュー、End で「ごみ箱へ」、Enter。
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: '見積もりの下書き のメニュー' }))
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const trashItem = menu.getByRole('menuitem', { name: 'ごみ箱へ' })
  // 「ごみ箱へ」はメニューのいちばん下。End で動く（↑↓ でも動ける）。
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await expect(trashItem).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toHaveCount(0)
  expect(store.trash.map((x) => x.id)).toEqual(['d-quote'])

  // 押した「⋯」は行ごと消えたので、焦点は一覧の欄へ（body に落とさない。T2b-4 の R21 の直しから）。
  await expect(page.locator('#results')).toBeFocused()
  // 戻す: 左のメニューの「ごみ箱」へ Shift+Tab で戻り、Enter。「（題） を戻す」で Enter。
  await tabTo(page, page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: 'ごみ箱' }), {
    back: true,
  })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/trash$/)
  await expect(page.getByRole('heading', { level: 1, name: 'ごみ箱' })).toBeVisible()
  // 持ち主向けの「完全に消す」も並ぶ（SPEC v04 10.2a。下の別のテストで確かめる）。
  await expect(page.getByRole('button', { name: '見積もりの下書き を完全に消す' })).toBeVisible()
  await tabTo(page, page.getByRole('button', { name: '見積もりの下書き を戻す' }))
  await page.keyboard.press('Enter')
  await expect(page.getByText('「見積もりの下書き」を戻しました')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'ごみ箱は空です' })).toBeVisible()

  // 戻したあとは、焦点が題に戻る。そこから Shift+Tab で左のメニューの「一覧」へ。
  await expect(page.getByRole('heading', { level: 1, name: 'ごみ箱' })).toBeFocused()
  await tabTo(page, page.getByRole('navigation', { name: 'メニュー' }).getByRole('link', { name: '一覧' }), {
    back: true,
  })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  expect(problems).toEqual([])
})

// SPEC v04 10.2a の小さな直し（付録B の A10）: ごみ箱の「完全に消す」。押す前に確かめの窓。
test('keyboard only: delete forever asks first; Esc sends nothing and returns focus; confirming removes the row', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const day = 86_400_000
  const store = await installListApi(page, {
    folders: [],
    trash: [
      {
        id: 'x1',
        kind: 'doc',
        title: '古い見積もり',
        deletedAt: new Date(Date.now() - 2 * day).toISOString(),
        purgeAt: new Date(Date.now() + 28 * day).toISOString(),
      },
      {
        id: 'x2',
        kind: 'board',
        title: '先月の案出し',
        deletedAt: new Date(Date.now() - 5 * day).toISOString(),
        purgeAt: new Date(Date.now() + 25 * day).toISOString(),
      },
    ],
  })
  await page.goto('/trash')
  await expect(page.getByRole('table')).toBeVisible()
  const purge = page.getByRole('button', { name: '古い見積もり を完全に消す' })
  await tabTo(page, purge)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByRole('heading', { name: '「古い見積もり」を完全に消しますか？' })).toBeVisible()
  await expect(dialog).toContainText('消えるまで時間がかかることがあります')
  // 破壊的な操作なので、開いたときの焦点は「やめる」（Radix の AlertDialog の既定）。
  await expect(dialog.getByRole('button', { name: 'やめる' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(purge).toBeFocused()
  expect(store.calls.filter((c) => c.method === 'DELETE')).toEqual([])

  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await tabTo(page, dialog.getByRole('button', { name: '完全に消す' }))
  await page.keyboard.press('Enter')
  await expect(
    page.getByText('「古い見積もり」を完全に消しています。消えるまで時間がかかることがあります。'),
  ).toBeVisible()
  await expect(page.getByRole('row', { name: /古い見積もり/ })).toHaveCount(0)
  await expect(page.getByRole('row', { name: /先月の案出し/ })).toBeVisible()
  const deletes = store.calls.filter((c) => c.method === 'DELETE')
  expect(deletes.map((c) => c.path)).toEqual(['/api/trash/x1'])
  expect(deletes[0].key).toBeTruthy()
  // 行が消えたので、焦点は表へ（body に落とさない）。
  await expect(page.locator('#trash-table')).toBeFocused()
  expect(problems).toEqual([])
})

test('keyboard only: the filter tabs move with the arrow keys and the view toggle is remembered', async ({ page }) => {
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await tabTo(page, page.getByRole('tab', { name: 'すべて' }))
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: '共有されたもの' })).toBeFocused()
  await expect(page.getByRole('tab', { name: '共有されたもの' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '打ち合わせの記録 11月20日' })).toBeVisible()

  await tabTo(page, page.getByRole('button', { name: 'リスト表示' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('table')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.getByRole('button', { name: 'リスト表示' })).toHaveAttribute('aria-pressed', 'true')
})

test('every icon-only button has a name, in the light, dark, and narrow screens', async ({ page }) => {
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  const check = async () => {
    await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button, a[href], [role="button"]'))
        .filter((el) => (el as HTMLElement).offsetParent !== null || el === document.activeElement)
        .filter((el) => !el.getAttribute('aria-label')?.trim() && !(el.textContent ?? '').trim())
        .map((el) => el.outerHTML.slice(0, 100)),
    )
    expect(unnamed).toEqual([])
  }
  await page.goto('/')
  await check()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await check()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('navigation', { name: 'メニュー' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'メニューを開く' })).toBeVisible()
  await expect(page.getByRole('button', { name: '新しく作る' })).toBeVisible()
  await check()
  // 狭い幅のメニューは、横から出す。Esc で閉じる。
  await page.getByRole('button', { name: 'メニューを開く' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('navigation', { name: 'メニュー' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('navigation', { name: 'メニュー' })).toBeHidden()
})

test('screenshots next to the mockups (only with LIST_SCREENSHOTS)', async ({ page }) => {
  const dir = process.env.LIST_SCREENSHOTS
  test.skip(!dir, 'LIST_SCREENSHOTS が無いときは撮らない')
  await page.setViewportSize({ width: 1440, height: 900 })
  // 色の移り変わり（120ms）の途中を撮らないよう、動きを止めて撮る。
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await shot('T1-5b_01_一覧_タイル')
  await tabTo(page, page.getByRole('button', { name: /^文書/ }))
  await shot('T1-5b_17_一覧_焦点の輪')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await page.locator(':focus').evaluate((node) => (node as HTMLElement).blur())
  await shot('T1-5b_12_一覧_暗い画面')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))
  await page.getByRole('button', { name: 'リスト表示' }).click()
  await expect(page.getByRole('table')).toBeVisible()
  await page.mouse.move(0, 0)
  await shot('T1-5b_02_一覧_リスト')
  await page.getByRole('button', { name: 'タイル表示' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.mouse.move(0, 0)
  await shot('T1-5b_13_一覧_スマホ幅')

  await page.unrouteAll()
  const trash: FakeTrash[] = [
    {
      id: 'x1',
      kind: 'doc',
      title: '古い見積もり',
      deletedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      purgeAt: new Date(Date.now() + 28 * 86_400_000).toISOString(),
    },
    {
      id: 'x2',
      kind: 'board',
      title: '先月の案出し',
      deletedAt: new Date(Date.now() - 28 * 86_400_000).toISOString(),
      purgeAt: new Date(Date.now() + 2 * 86_400_000 - 60_000).toISOString(),
    },
  ]
  await installListApi(page, { trash, folders: [] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'まだ何もありません' })).toBeVisible()
  await shot('T1-5b_03_一覧_空')
  await page.goto('/trash')
  await expect(page.getByRole('table')).toBeVisible()
  await shot('T1-5b_20_ごみ箱')
})
