import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, share, signIn, UME } from './fixtures/board'

// T2b-9: 文書のタブ（SPEC v08 3章 T2b-9）。本物の Worker（本物の部屋・D1・R2。2つ目のサーバー）で、2人の画面を開く。
// 持ち主は広い画面（タブは本文の左に縦）、編集の人は狭い画面（題の上に横）。足す・名前・選ぶ・打つ・並べ替える・消すを
// 画面から行い、相手の画面に届くことと、消したタブを見ていた人が残ったタブへ移ることを見る。キーボードだけの操作も。

const WIDE = { width: 1600, height: 900 }
const NARROW = { width: 1100, height: 900 }

const tabsNav = (page: Page) => page.getByRole('navigation', { name: '文書のタブ' })
const tab = (page: Page, name: string) => tabsNav(page).getByRole('button', { name, exact: true })
const body = (page: Page) => page.getByRole('textbox', { name: /^本文/ })

async function createDoc(page: Page, title: string): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/artifacts', { kind: 'doc', title })
  expect(res.status).toBe(201)
  return res.json.id
}

test('2人で: 足す・名前・打つ・並べ替える・消すが相手に届き、消したタブを見ていた人は残ったタブへ移る', async ({
  browser,
}) => {
  const owner = await signIn(browser, UME, WIDE)
  const editor = await signIn(browser, HARUKA, NARROW)
  const id = await createDoc(owner.page, 'タブの試し')
  await share(owner.page, id, HARUKA, 'editor')
  for (const side of [owner, editor]) {
    await side.page.goto(`${REAL}/d/${id}`)
    await expect(body(side.page)).toBeEditable()
  }
  // 前からの文書（タブ1つ）: そのまま開き、タブの欄に1つだけ。
  await expect(tabsNav(owner.page).locator('[data-tab-id]')).toHaveCount(1)
  await expect(tabsNav(owner.page)).toHaveAttribute('data-layout', 'side')
  await expect(tabsNav(editor.page)).toHaveAttribute('data-layout', 'strip')
  await body(owner.page).click()
  await owner.page.keyboard.type('一つめのタブの文')

  // 足す → すぐ名前を打てる。
  await tabsNav(owner.page).getByRole('button', { name: 'タブを足す' }).click()
  const name = owner.page.getByRole('textbox', { name: 'タブの名前' })
  await expect(name).toBeFocused()
  await name.fill('付録')
  await name.press('Enter')
  await expect(tab(owner.page, '付録')).toHaveAttribute('aria-current', 'true')
  await expect(tab(editor.page, '付録')).toBeVisible()
  await expect(body(owner.page)).toHaveAccessibleName('本文（付録）')

  // 相手が、そのタブに打つ → 持ち主の画面に出る。最初のタブの文は、そのまま。
  await tab(editor.page, '付録').click()
  await body(editor.page).click()
  await editor.page.keyboard.type('付録に打った')
  await expect(body(owner.page)).toContainText('付録に打った')
  await tab(owner.page, 'タブ 1').click()
  await expect(body(owner.page)).toContainText('一つめのタブの文')
  await expect(body(owner.page)).not.toContainText('付録に打った')

  // キーボードだけ: F2 で名前、Alt+Shift+上で並べ替え。
  await tab(owner.page, '付録').focus()
  await owner.page.keyboard.press('F2')
  await expect(name).toBeFocused()
  await owner.page.keyboard.press('ControlOrMeta+a')
  await owner.page.keyboard.type('付録 A')
  await owner.page.keyboard.press('Enter')
  await expect(tab(owner.page, '付録 A')).toBeFocused()
  await owner.page.keyboard.press('Alt+Shift+ArrowUp')
  await expect(tabsNav(editor.page).locator('[data-tab-id]').first()).toHaveText('付録 A')

  // 消す（メニュー → 確かめの窓）。見ていた相手は、残ったタブへ移る。
  await tab(owner.page, '付録 A').hover()
  await tabsNav(owner.page).getByRole('button', { name: '「付録 A」の操作' }).click()
  await owner.page.getByRole('menuitem', { name: '消す' }).click()
  const dialog = owner.page.getByRole('alertdialog')
  await expect(dialog).toContainText('版の履歴')
  await dialog.getByRole('button', { name: '消す' }).click()
  await expect(tabsNav(owner.page).locator('[data-tab-id]')).toHaveCount(1)
  await expect(tabsNav(editor.page).locator('[data-tab-id]')).toHaveCount(1)
  await expect(body(editor.page)).toContainText('一つめのタブの文')
  // 版の履歴に、消す前の版がある（中身は版から戻せる）。
  const versions = await api<{ items: unknown[] }>(owner.page, 'GET', `/api/artifacts/${id}/versions?limit=50`)
  expect(versions.status).toBe(200)
  expect(versions.json.items.length).toBeGreaterThan(0)

  if (process.env.DOC_TABS_SCREENSHOT) {
    await tabsNav(owner.page).getByRole('button', { name: 'タブを足す' }).click()
    await owner.page.getByRole('textbox', { name: 'タブの名前' }).press('Enter')
    await owner.page.screenshot({ path: `${process.env.DOC_TABS_SCREENSHOT}-wide.png` })
    await editor.page.screenshot({ path: `${process.env.DOC_TABS_SCREENSHOT}-narrow.png` })
  }
  expect(owner.problems).toEqual([])
  expect(editor.problems).toEqual([])
  expect([...owner.external, ...editor.external]).toEqual([])
  await owner.context.close()
  await editor.context.close()
})

test('閲覧の人: タブが2つ以上のときだけ欄が出て、選べるが、変えられない', async ({ browser }) => {
  const owner = await signIn(browser, UME, WIDE)
  const viewer = await signIn(browser, HARUKA, WIDE)
  const id = await createDoc(owner.page, '閲覧の試し')
  await share(owner.page, id, HARUKA, 'viewer')
  await viewer.page.goto(`${REAL}/d/${id}`)
  await expect(body(viewer.page)).toBeVisible()
  await expect(tabsNav(viewer.page)).toHaveCount(0)
  const read = await api<{ version: number }>(owner.page, 'GET', `/api/docs/${id}`)
  const add = await api(owner.page, 'POST', `/api/docs/${id}/edit`, {
    base_version: read.json.version,
    ops: [{ op: 'add_tab', title: '二つめ', markdown: '二つめの文' }],
  })
  expect(add.status).toBe(200)
  await expect(tab(viewer.page, '二つめ')).toBeVisible()
  await expect(tabsNav(viewer.page).getByRole('button', { name: 'タブを足す' })).toHaveCount(0)
  await tab(viewer.page, '二つめ').click()
  await expect(body(viewer.page)).toContainText('二つめの文')
  // 閲覧の人が経路を直に呼んでも、断られる。
  const tabs = (await api<{ tabs: { id: string }[] }>(viewer.page, 'GET', `/api/docs/${id}`)).json.tabs
  const denied = await api(viewer.page, 'POST', `/api/docs/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'delete_tab', tab: tabs[1]?.id }],
  })
  expect(denied.status).toBe(403)
  expect(viewer.problems).toEqual([])
  await owner.context.close()
  await viewer.context.close()
})
