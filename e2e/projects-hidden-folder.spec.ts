import { expect, type Page, test } from '@playwright/test'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// SPEC_projects T4a（6章）と v10 の切り替え（成功条件 28）。本物の Chromium で、束はビルド済みのもの。/api だけを fixtures が答える。
// - 切り替えが off（`projectsMode` が無い・on 以外）の間は、T4a の前の main と同じ見た目（「フォルダ」の言葉、平らな並び）。
//   読み込みの間も「プロジェクト」や T4a の部品は出ない。
// - 項目の folderId が /api/folders に無い（見えない置き場）とき、どちらの切り替えでも、行・カード・表・移す画面が壊れず、
//   置き場の名前もタグも出さず、その置き場への道を作らない。

test.use({ locale: 'ja-JP' })

function watchProblems(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'メニュー' }).first()

test('switch off: the screens look like main before T4a (folders, flat list, today wording), also while loading', async ({
  page,
}) => {
  const problems = watchProblems(page)
  const store = await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  // フォルダの一覧の答えを止めておき、読み込みの間の左のメニューを見る。
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let asked = false
  await page.route(
    (url) => url.pathname === '/api/folders',
    async (route) => {
      asked = true
      await held
      await route.fallback()
    },
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  // 読み込みの間は骨組みだけ（どちらの言葉も先に出さない）。
  await expect(nav(page).getByTestId('nav-skeleton')).toBeVisible()
  await expect(page.getByText('プロジェクト')).toHaveCount(0)
  expect(asked).toBe(true)
  release()

  // 左: 「フォルダ」「フォルダを作る」、フォルダは平らに。知らせは T1 のスターの分だけ。
  const menu = nav(page)
  await expect(menu.getByRole('link', { name: '見本の案件' })).toBeVisible()
  await expect(menu.getByRole('link', { name: '社内' })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'フォルダを作る' })).toBeVisible()
  await expect(menu.getByText('ピン留めは「スター」に名前が変わりました。')).toBeVisible()
  await expect(page.getByTestId('project-tag')).toHaveCount(0)
  await expect(page.getByText('プロジェクト')).toHaveCount(0)

  // 作る窓: 今の窓。
  await menu.getByRole('button', { name: 'フォルダを作る' }).click()
  const create = page.getByRole('dialog', { name: 'フォルダを作る' })
  await expect(create.getByLabel('フォルダの名前')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(create).toBeHidden()

  // 表: 列は「フォルダ」、置き場はそのフォルダの名前だけ。
  await page.getByRole('button', { name: 'リスト表示' }).click()
  await expect(page.getByRole('columnheader', { name: 'フォルダ' })).toBeVisible()
  const row = page.getByRole('row', { name: /見積もりの下書き/ })
  await expect(row.getByRole('cell', { name: '見本の案件', exact: true })).toBeVisible()

  // 移す: 今の文言と平らな並び。今の置き場が選んである。
  await page.getByRole('button', { name: '見積もりの下書き のメニュー' }).click()
  await page.getByRole('menuitem', { name: 'フォルダへ移す' }).click()
  const move = page.getByRole('dialog', { name: 'フォルダへ移す' })
  await expect(move.getByRole('radio')).toHaveCount(4)
  await expect(move.getByRole('radio', { name: 'フォルダなし' })).toBeVisible()
  await expect(move.getByRole('radio', { name: '見本の案件' })).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(move).toBeHidden()

  // フォルダの画面: 名前と中身だけ（道しるべ、中のフォルダ、「⋯」は無い）。
  await menu.getByRole('link', { name: '見本の案件' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '見本の案件' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '今いる場所' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'フォルダ' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '「見本の案件」のメニュー' })).toHaveCount(0)
  await expect(page.getByText('プロジェクト')).toHaveCount(0)

  expect(store.calls.some((call) => call.method !== 'GET' && call.path.startsWith('/api/folders'))).toBe(false)
  expect(problems).toEqual([])
})

for (const mode of ['off', 'on'] as const) {
  test(`switch ${mode}: an item in a folder the person cannot see looks like an item with no place, and nothing breaks`, async ({
    page,
  }) => {
    const on = mode === 'on'
    const problems = watchProblems(page)
    const items = sampleItems().map((item) => (item.id === 'd-quote' ? { ...item, folderId: 'f-hidden' } : item))
    const store = await installListApi(page, { items, folders: SAMPLE_FOLDERS, projectsMode: mode })
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
    await expect(nav(page).getByRole('heading', { name: on ? 'プロジェクト' : 'フォルダ' })).toBeVisible()

    // カード: 出る。タグは出ない。見えない置き場への道は無い。
    const card = page.locator('article', { has: page.getByRole('link', { name: '見積もりの下書き' }) })
    await expect(card).toBeVisible()
    await expect(card.getByTestId('project-tag')).toHaveCount(0)
    // 見える置き場の項目には、on のときだけタグが出る（比べるため）。
    const report = page.locator('article', { has: page.getByRole('link', { name: '在庫しらべの報告（11月）' }) })
    if (on) await expect(report.getByTestId('project-tag')).toHaveText(/見本の案件/)
    else await expect(report.getByTestId('project-tag')).toHaveCount(0)
    await expect(page.locator('a[href*="folder=f-hidden"]')).toHaveCount(0)

    // 表: 置き場の列は、置き場の無い項目と同じ言葉。
    await page.getByRole('button', { name: 'リスト表示' }).click()
    const row = page.getByRole('row', { name: /見積もりの下書き/ })
    await expect(row).toBeVisible()
    await expect(row.getByRole('cell', { name: on ? 'なし' : 'フォルダなし', exact: true })).toBeVisible()
    await expect(page.locator('a[href*="folder=f-hidden"]')).toHaveCount(0)

    // 移す画面: 開ける。何も選ばれていない。選ぶまで送れない（on は、今の置き場は出ないと言葉でも言う）。
    const moveName = on ? '移す' : 'フォルダへ移す'
    await page.getByRole('button', { name: '見積もりの下書き のメニュー' }).click()
    await page.getByRole('menuitem', { name: moveName }).click()
    const move = page.getByRole('dialog', { name: moveName })
    await expect(move).toBeVisible()
    await expect(move.getByText('今の置き場は、ここには出ません。')).toHaveCount(on ? 1 : 0)
    await expect(move.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(move.getByRole('button', { name: '移す' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(move).toBeHidden()
    expect(store.calls.some((call) => call.method === 'PATCH')).toBe(false)

    // 見えない置き場を道で開くと、「見つかりません」を出す（中身も名前も出さない）。
    await page.goto('/?folder=f-hidden')
    await expect(page.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: '見積もりの下書き' })).toHaveCount(0)

    expect(problems).toEqual([])
  })
}
