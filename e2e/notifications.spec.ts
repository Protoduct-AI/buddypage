import { expect, type Locator, type Page, test } from '@playwright/test'
import { type FakeNotice, installListApi, sampleItems } from './fixtures/list-api'

// アプリの中の知らせ（T2b-1）を、本物の Chromium で、キーボードだけで動かす。
// 画面は本物（wrangler dev が配るビルド済みの束）。/api だけを fixtures/list-api.ts が答える。
// 判定の言葉: 左のメニューの印（読んでいない数）。キーボードだけで開ける・選べる・Esc で閉じて元のボタンへ戻る。
// 選ぶと既読にして、元の画面（文書）へ行く。狭い幅では、上の帯に印が出る。すべて既読にできる。
// 写真は、`NOTICES_SCREENSHOTS=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

const SHOTS = process.env.NOTICES_SCREENSHOTS
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function samples(): FakeNotice[] {
  return [
    {
      id: 'n-question',
      type: 'question.asked',
      createdAt: ago(4),
      read: false,
      done: false,
      artifact: { id: 'd-report', kind: 'doc', title: '在庫しらべの報告（11月）' },
      approvalId: null,
    },
    {
      id: 'n-approval',
      type: 'approval.requested',
      createdAt: ago(35),
      read: false,
      done: false,
      artifact: { id: 'd-report', kind: 'doc', title: '在庫しらべの報告（11月）' },
      approvalId: 'ap-1',
    },
    {
      id: 'n-reply',
      type: 'agent.replied',
      createdAt: ago(60 * 26),
      read: true,
      done: false,
      artifact: { id: 'b-retro', kind: 'board', title: 'ふりかえりボード' },
      approvalId: null,
    },
  ]
}

async function tabTo(page: Page, target: Locator, { max = 80 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(`Tab で届かなかった: ${target}`)
}

/** 開く動きが終わってから撮る（途中は半透明）。 */
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCSS('opacity', '1')
  await page.screenshot({ path: `${SHOTS}/${name}` })
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

test('keyboard only: the badge shows the unread count; open the list, pick a notice, it is read and the document opens', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const store = await installListApi(page, { items: sampleItems(), notices: samples() })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'メニュー' })
  const bell = nav.getByRole('button', { name: 'お知らせ（未読 2 件）' })
  await expect(bell).toBeVisible()
  await expect(bell.locator('[data-slot="notice-count"]')).toHaveText('2')

  // Tab で「お知らせ」まで進み、Enter で開く。焦点は一覧の中へ移る。
  await tabTo(page, bell)
  await page.keyboard.press('Enter')
  const list = page.getByRole('list', { name: 'お知らせ' })
  await expect(list).toBeVisible()
  const links = list.getByRole('link')
  await expect(links).toHaveCount(3)
  await expect(links.nth(0)).toContainText('エージェントが質問しています')
  await expect(links.nth(0)).toContainText('在庫しらべの報告（11月）')
  await expect(links.nth(1)).toHaveAttribute('href', '/approvals/ap-1')
  await expect(links.nth(2)).toHaveAttribute('href', '/b/b-retro')
  // 開いてすぐの焦点は、一覧の箱（「すべて既読にする」ではない。Enter の押し間違いで全部を既読にしない）。
  await expect(page.getByRole('dialog', { name: 'お知らせ' })).toBeFocused()
  await shot(page, 'T2b-1_お知らせの一覧.png')

  // Esc で閉じると、焦点は「お知らせ」のボタンに戻る。
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(bell).toBeFocused()

  // もう一度開き、Tab で最初の知らせへ進んで Enter: 既読にして、文書を開く。
  await page.keyboard.press('Enter')
  await expect(list).toBeVisible()
  await tabTo(page, links.nth(0), { max: 10 })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/d\/d-report$/)
  await expect
    .poll(() => store.calls.some((c) => c.method === 'POST' && c.path === '/api/notifications/n-question/read'))
    .toBe(true)
  expect(store.notices.find((n) => n.id === 'n-question')?.read).toBe(true)

  // 一覧に戻ると、数が1つ減っている。
  await page.goto('/')
  await expect(nav.getByRole('button', { name: 'お知らせ（未読 1 件）' })).toBeVisible()
  expect(problems).toEqual([])
})

test('narrow screen: the badge is on the top bar; "mark all as read" clears it', async ({ page }) => {
  const problems = watchErrors(page)
  await page.setViewportSize({ width: 600, height: 800 })
  const store = await installListApi(page, { items: sampleItems(), notices: samples() })
  await page.goto('/')
  const bell = page.getByRole('button', { name: 'お知らせ（未読 2 件）' })
  await expect(bell).toBeVisible()
  await tabTo(page, bell)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('list', { name: 'お知らせ' })).toBeVisible()
  await shot(page, 'T2b-1_狭い幅.png')
  await tabTo(page, page.getByRole('button', { name: 'すべて既読にする' }), { max: 10 })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'すべて既読にする' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'お知らせ', exact: true })).toBeVisible()
  expect(store.calls.filter((c) => c.path === '/api/notifications/read-all')).toHaveLength(1)
  expect(store.notices.every((n) => n.read)).toBe(true)
  expect(problems).toEqual([])
})

test('nothing to show: the list says so, and there is no badge', async ({ page }) => {
  const problems = watchErrors(page)
  await installListApi(page, { items: sampleItems(), notices: [] })
  await page.goto('/')
  const bell = page.getByRole('navigation', { name: 'メニュー' }).getByRole('button', { name: 'お知らせ', exact: true })
  await expect(bell).toBeVisible()
  await expect(bell.locator('[data-slot="notice-count"]')).toHaveCount(0)
  await bell.click()
  await expect(page.getByText('お知らせはありません')).toBeVisible()
  expect(problems).toEqual([])
})
