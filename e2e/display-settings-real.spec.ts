import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'

// 段2a 波2の小さな直し。本物の Worker（D1・部屋。手元の workerd、2つ目のサーバー 8798）での確かめ。偽の API は使わない。
// 1. 設定の画面の「表示」で「道具のボタンに名前を出す」をオンにすると、その人の設定として D1 に残り（読み込み直しても
//    オン）、文書の道具の帯に名前の文字が出る。オフに戻すと絵だけ。
// 2. チェックリストの箱の読み上げの名前が、画面の言葉（日本語）になる。
// 3. Esc で隠した浮く帯は、写す（Ctrl/⌘+C）では戻らない。

import { keepFormatBarOpen } from './fixtures/doc-api'
import { REAL } from './fixtures/ports'
const OWNER = { email: 'ume@local.invalid', name: 'うめ' }

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function signIn(browser: Browser): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  await keepFormatBarOpen(context)
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/status of (403|404)\b/.test(msg.text())) problems.push(msg.text())
  })
  await page.goto(
    `${REAL}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

async function newDoc(page: Page, title: string): Promise<string> {
  const created = await page.evaluate(async (title) => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  }, title)
  expect(created.status).toBe(201)
  return created.json.id
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: '文書の道具' })
const labelsSwitch = (page: Page) =>
  page.getByRole('region', { name: '表示' }).getByRole('switch', { name: '道具のボタンに名前を出す' })

test('the tool-name setting is kept per person in D1 and the document toolbar follows it', async ({ browser }) => {
  const owner = await signIn(browser)
  const { page } = owner
  await page.goto(`${REAL}/settings`)
  // R1: 「表示」は初めに開く「自分」のタブにある（本物の API でも、タブの並びが出る）。
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  await expect(tabs.getByRole('link', { name: '自分', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(labelsSwitch(page)).toHaveAttribute('aria-checked', 'false')
  await labelsSwitch(page).click()
  await expect(labelsSwitch(page)).toHaveAttribute('aria-checked', 'true')
  // 読み込み直しても残る（サーバーに保存した）。
  await page.reload()
  await expect(labelsSwitch(page)).toHaveAttribute('aria-checked', 'true')

  const id = await newDoc(page, '名前の帯')
  await page.goto(`${REAL}/d/${id}`)
  await expect(body(page)).toBeEditable()
  await expect(toolbar(page).getByRole('button', { name: '太字' })).toHaveText('太字')

  // オフに戻すと、絵だけ（名前は読み上げにだけ）。
  await page.goto(`${REAL}/settings`)
  await labelsSwitch(page).click()
  await expect(labelsSwitch(page)).toHaveAttribute('aria-checked', 'false')
  await page.goto(`${REAL}/d/${id}`)
  await expect(body(page)).toBeEditable()
  const bold = toolbar(page).getByRole('button', { name: '太字' })
  await expect(bold).toHaveText('')
  await expect(bold).toHaveAttribute('aria-label', '太字')
  expect(owner.problems).toEqual([])
  await owner.context.close()
})

test('checklist boxes are named in Japanese; copy does not bring back the hidden selection toolbar', async ({
  browser,
}) => {
  const owner = await signIn(browser)
  const { page } = owner
  const id = await newDoc(page, 'チェックの名前')
  await page.goto(`${REAL}/d/${id}`)
  await expect(body(page)).toBeEditable()
  await body(page).click()
  await toolbar(page).getByRole('button', { name: 'チェックリスト' }).click()
  await page.keyboard.type('牛乳を買う')
  const box = body(page).locator('input[type="checkbox"]')
  await expect(box).toHaveAttribute('aria-label', '未完了: 牛乳を買う')
  await box.check()
  await expect(box).toHaveAttribute('aria-label', '完了: 牛乳を買う')

  // 文字を選ぶと浮く帯。Esc で隠し、写す（Ctrl/⌘+C）を押しても戻らない。Shift+← で選び直すと戻る。
  const bubble = page.getByRole('toolbar', { name: '選んだ文字の道具' })
  await body(page).click()
  await page.keyboard.press('End')
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft')
  await expect(bubble).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bubble).toBeHidden()
  await page.keyboard.press('ControlOrMeta+c')
  await page.waitForTimeout(150)
  await expect(bubble).toBeHidden()
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(bubble).toBeVisible()
  expect(owner.problems).toEqual([])
  await owner.context.close()
})
