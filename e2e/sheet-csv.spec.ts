// TS-6: シートの CSV の取り込みと書き出し（本物の部屋・D1・本物の CSP。2つ目のサーバー。SPEC v07 6.6 の TS-6 の行と V9）。
//   - 編集の人が、上の帯の「…」から CSV を取り込む（新しいシート。`=` で始まる値は文字で、計算されない）。相手の画面にも出る
//   - Shift_JIS のファイルは断る（何も書かない。窓にそう書いてある）
//   - 「式として取り込む」を選ぶと計算される。外のブックを指す式は断る
//   - 閲覧の人が書き出す: 計算した値、守り（V9）の付いた文字。取り込みの項目は出ない。HTTP の書き出しの経路も同じ守り
//   - 写真（広い・狭い、明るい・暗い。Chromium だけ）
import { mkdirSync, readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ timeout: 180_000 })

const grid = (page: Page) => page.getByTestId('sheet-grid')
const cell = (page: Page, a1: string) => grid(page).locator(`[data-cell="${a1}"]`)

async function createSheet(page: Page, values: (string | number | null)[][], title = 'CSV の試し') {
  const res = await api<{ id: string }>(page, 'POST', '/api/sheets', { title, sheets: [{ name: 'Data', values }] })
  expect(res.status, JSON.stringify(res.json).slice(0, 500)).toBe(201)
  return res.json.id
}

async function openSheet(side: Side, id: string) {
  await side.page.goto(`${REAL}/t/${id}`)
  await expect(grid(side.page)).toBeVisible({ timeout: 30_000 })
  await expect(side.page.getByTestId('sheet-calc-status')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
}

async function more(page: Page, name: string) {
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  const item = page.getByRole('menuitem', { name })
  await expect(item).toBeEnabled()
  await item.click()
}

async function importFile(page: Page, name: string, body: Buffer, opts: { formulas?: boolean } = {}) {
  await more(page, 'CSV を取り込む…')
  const dialog = page.getByTestId('sheet-csv-dialog')
  await expect(dialog).toBeVisible()
  if (opts.formulas) await page.getByTestId('sheet-csv-formulas').check()
  await page.getByTestId('sheet-csv-file').setInputFiles({ name, mimeType: 'text/csv', buffer: body })
}

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems, 'no page errors and no CSP violations').toEqual([])
  }
  for (const s of sides) await s.context.close()
}

const utf8Bom = (s: string) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, 'utf8')])

test('an editor imports a CSV as a new sheet; "=" values stay text; Shift_JIS is refused; the other editor sees it', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await createSheet(ume.page, [['元のシート']])
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)

  // Shift_JIS（「名前,1」）: 断る。何も足さない。焦点は窓の中、Esc で閉じると「…」へ戻る。
  await importFile(ume.page, 'sjis.csv', Buffer.from([0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x31, 0x0a]))
  await expect(ume.page.getByTestId('sheet-csv-problem')).toContainText('UTF-8 として読めませんでした')
  await expect(ume.page.getByTestId('sheet-csv-dialog')).toContainText('Shift_JIS の CSV は、まだ読めません')
  await ume.page.keyboard.press('Escape')
  await expect(ume.page.getByTestId('sheet-csv-dialog')).toBeHidden()
  await expect(ume.page.getByRole('button', { name: 'そのほかの操作' })).toBeFocused()
  await expect(ume.page.getByRole('tab')).toHaveCount(1)

  const csv =
    '品名,数,式,金額\r\nりんご,3,=B2*2,"¥1,200"\r\nみかん,5,=WEBSERVICE("http://x"),¥800\r\n"改行\nあり",-2,\'=1+1,2026/11/26\r\n'
  await importFile(ume.page, '売上.csv', utf8Bom(csv))
  await expect(ume.page.getByTestId('sheet-csv-dialog')).toBeHidden()
  await expect(ume.page.getByRole('tab', { name: /売上/ })).toHaveAttribute('aria-selected', 'true')
  await expect(cell(ume.page, 'C2')).toHaveText('=B2*2')
  await expect(cell(ume.page, 'C3')).toHaveText('=WEBSERVICE("http://x")')
  await expect(cell(ume.page, 'C4')).toHaveText('=1+1')
  await expect(cell(ume.page, 'D2')).toHaveText('¥1,200')
  await expect(cell(ume.page, 'D4')).toHaveText('2026/11/26')
  // 相手の画面にも、新しいシートが出る。
  await haruka.page.getByRole('tab', { name: /売上/ }).click()
  await expect(cell(haruka.page, 'C2')).toHaveText('=B2*2')
  await expect(cell(haruka.page, 'B4')).toHaveText('-2')
  // 部屋の中身も文字（道具で読む）。
  const read = await api<{ cells: { cell: string; input?: string; formula?: string }[] }>(
    ume.page,
    'GET',
    `/api/sheets/${id}?sheet=${encodeURIComponent('売上')}&range=C2:C4&values=formulas`,
  )
  expect(read.json.cells.map((c) => [c.cell, c.input ?? null, c.formula ?? null])).toEqual([
    ['C2', '=B2*2', null],
    ['C3', '=WEBSERVICE("http://x")', null],
    ['C4', '=1+1', null],
  ])

  // 式として取り込む: 計算される。外のブックを指す式は断る（何も足さない）。
  await importFile(ume.page, 'bad.csv', Buffer.from('1,=[x.xlsx]Sheet1!A1\n'), { formulas: true })
  await expect(ume.page.getByTestId('sheet-csv-problem')).toContainText('1 行目・2 列目の式は取り込めません')
  await ume.page.keyboard.press('Escape')
  await expect(ume.page.getByRole('tab')).toHaveCount(2)
  await importFile(ume.page, 'calc.csv', Buffer.from('2,3,=A1*B1\n'), { formulas: true })
  await expect(ume.page.getByRole('tab', { name: /calc/ })).toHaveAttribute('aria-selected', 'true')
  await expect(cell(ume.page, 'C1')).toHaveText('6')
  await done(ume, haruka)
})

test('a viewer exports the calculated values with the V9 guard; the HTTP export says the same; no import item', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await createSheet(ume.page, [
    ['名前', '数', '倍'],
    ['\'=HYPERLINK("http://evil")', 4, '=B2*2'],
    ["'+cmd|' /C calc'!A0", -5, "'-1+2"],
    ['¥1,000', '2026/11/26', "'\t=1"],
  ])
  await share(ume.page, id, HARUKA, 'viewer')
  await openSheet(haruka, id)
  await haruka.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await expect(haruka.page.getByRole('menuitem', { name: 'CSV を取り込む…' })).toHaveCount(0)
  await haruka.page.keyboard.press('Escape')
  const [dl] = await Promise.all([
    haruka.page.waitForEvent('download'),
    more(haruka.page, 'CSV で書き出す（このシート）'),
  ])
  expect(dl.suggestedFilename()).toBe('CSV の試し - Data.csv')
  const path = await dl.path()
  const text = readFileSync(path!, 'utf8')
  const expected =
    '﻿名前,数,倍\r\n' +
    '"\'=HYPERLINK(""http://evil"")",4,8\r\n' +
    "'+cmd|' /C calc'!A0,-5,'-1+2\r\n" +
    '"¥1,000",2026/11/26,\'\t=1\r\n'
  expect(text).toBe(expected)
  await expect(haruka.page.getByText('書き出しました: CSV の試し - Data.csv')).toBeVisible()
  // HTTP の書き出し（計算の Worker）も同じ字。
  const http = await haruka.page.evaluate(async (u) => {
    const r = await fetch(u)
    return { status: r.status, calc: r.headers.get('X-Sheet-Calculation'), text: await r.text() }
  }, `/api/sheets/${id}/export.csv`)
  expect(http.status).toBe(200)
  if (http.calc === 'ok') expect(http.text).toBe(expected)
  else expect(http.text).toContain("'=B2*2")
  await done(ume, haruka)
})

test('photos of the import dialog (wide and narrow, light and dark)', async ({ browser, browserName }) => {
  test.skip(browserName === 'firefox', 'photos are taken once, in Chromium')
  const ume = await signIn(browser, UME)
  const id = await createSheet(ume.page, [
    ['品名', '数', '金額'],
    ['りんご', 3, '¥1,200'],
  ])
  await openSheet(ume, id)
  const dir = 'test-results/sheet-csv-photos'
  mkdirSync(dir, { recursive: true })
  await more(ume.page, 'CSV を取り込む…')
  await expect(ume.page.getByTestId('sheet-csv-dialog')).toBeVisible()
  for (const scheme of ['light', 'dark'] as const) {
    await ume.page.evaluate(
      (s) => document.documentElement.setAttribute('data-theme', s === 'dark' ? 'u-c-dark' : 'u-c'),
      scheme,
    )
    await ume.page.setViewportSize({ width: 1440, height: 900 })
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${dir}/wide-${scheme}.png` })
    await ume.page.setViewportSize({ width: 390, height: 844 })
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${dir}/narrow-${scheme}.png` })
  }
  await ume.page.keyboard.press('Escape')
  await ume.page.setViewportSize({ width: 1440, height: 900 })
  await ume.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))
  await ume.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await expect(ume.page.getByRole('menuitem', { name: 'CSV を取り込む…' })).toBeVisible()
  await ume.page.screenshot({ path: `${dir}/menu-light.png` })
  await ume.page.keyboard.press('Escape')
  await done(ume)
})
