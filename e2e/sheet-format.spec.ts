// TS-5: シートの画面の書式・列の幅・行と列・シートのタブ（本物の部屋・D1・本物の CSP。2つ目のサーバー。SPEC v07 6.6 の
// TS-5 の行の判定）。
//   - 行を入れるのと、下のセルに式を書くのが同時でも、式がずれない（画面で）
//   - 列を消すのと動かすのが同時なら、消すが勝つ
//   - 通貨と日付が、S4 の形で出る（数の形の7つ、小数の桁）
//   - キーボードだけで、行を入れる・シートを移る（帯の「行と列」、Ctrl+Alt+=、Alt+↓）
//   - 書式・列の幅が相手の画面に出る。タブ（足す・名前・並べ替え・消す。消す窓は Esc で何もせずタブへ焦点が戻る）
//   - 写真（広い・狭い、明るい・暗い）
import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ timeout: 180_000 })

type Values = (string | number | boolean | null)[][]

async function createSheet(page: Page, sheets: { name?: string; values?: Values }[], title = '書式の試し') {
  const res = await api<{ id: string }>(page, 'POST', '/api/sheets', { title, sheets })
  expect(res.status, JSON.stringify(res.json).slice(0, 500)).toBe(201)
  return res.json.id
}

interface ReadCell {
  cell: string
  format?: Record<string, unknown>
  value?: string
  input?: string
  formula?: string
  style?: Record<string, unknown>
}
async function readSheet(page: Page, id: string, range: string, sheet?: string) {
  const q = `range=${range}&values=both${sheet ? `&sheet=${encodeURIComponent(sheet)}` : ''}`
  const res = await api<{
    cells: ReadCell[]
    sheets: { name: string }[]
    sheet: { column_widths?: Record<string, number> }
  }>(page, 'GET', `/api/sheets/${id}?${q}`)
  expect(res.status).toBe(200)
  return res.json
}

const grid = (page: Page) => page.getByTestId('sheet-grid')
const cell = (page: Page, a1: string) => grid(page).locator(`[data-cell="${a1}"]`)
const input = (page: Page) => page.getByTestId('sheet-input')
const colHead = (page: Page, col: string) => grid(page).locator(`[data-col-head="${col}"]`)

async function openSheet(side: Side, id: string) {
  await side.page.goto(`${REAL}/t/${id}`)
  await expect(grid(side.page)).toBeVisible({ timeout: 30_000 })
  await expect(side.page.getByTestId('sheet-calc-status')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
}

async function pick(page: Page, a1: string) {
  await cell(page, a1).click()
  await expect(input(page)).toBeFocused()
}

/** `offline` の人は、切っていた間の「読み込めなかった」だけを除いて見る（setOffline の間の要求）。 */
async function done(...sides: (Side & { offline?: true })[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    const problems = s.offline ? s.problems.filter((p) => !p.includes('net::ERR_INTERNET_DISCONNECTED')) : s.problems
    expect(problems, 'no page errors and no CSP violations').toEqual([])
  }
  for (const s of sides) await s.context.close()
}

async function two(
  browser: Parameters<typeof signIn>[0],
  values: Values,
  more: { name?: string; values?: Values }[] = [],
) {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await createSheet(ume.page, [{ name: 'Data', values }, ...more])
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)
  return { ume, haruka, id }
}

test('a row inserted at the same moment as a formula is written below: the formula still points at the cells it meant', async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName === 'firefox',
    'Firefox の setOffline は開いている WebSocket を切らないので、2人の操作を「お互いを知らないまま」にできない（同時の決まりは Yjs の側で、ブラウザーに依らない。単体テストでも見ている）',
  )
  const { ume, haruka, id } = await two(browser, [[1], [2], [3]])
  // 同時（お互いの変更を知らないまま）にするため、はるかの接続を切っておく。はるかは A5 に「A1〜A3 の合計」を書き、うめは
  // A1 の上に行を入れる（Ctrl+Alt+=）。つなぎ直すと、はるかの式が部屋に届く。
  await haruka.context.setOffline(true)
  await pick(haruka.page, 'A5')
  await haruka.page.keyboard.type('=SUM(A1:A3)')
  await haruka.page.keyboard.press('Enter')
  await pick(ume.page, 'A1')
  await ume.page.keyboard.press('Control+Alt+Equal')
  await expect(cell(ume.page, 'A2')).toHaveText('1')
  await haruka.context.setOffline(false)
  for (const page of [ume.page, haruka.page]) {
    await expect(cell(page, 'A2')).toHaveText('1')
    await expect(cell(page, 'A6')).toHaveText('6')
  }
  const r = await readSheet(ume.page, id, 'A1:A6')
  const a6 = r.cells.find((c) => c.cell === 'A6')
  expect(a6?.formula).toBe('=SUM(A2:A4)')
  await done(ume, { ...haruka, offline: true })
})

test('deleting a column and moving the same column at the same moment: the delete wins on both screens', async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName === 'firefox',
    'Firefox の setOffline は開いている WebSocket を切らないので、2人の操作を「お互いを知らないまま」にできない（同時の決まりは Yjs の側で、ブラウザーに依らない。単体テストでも見ている）',
  )
  const { ume, haruka, id } = await two(browser, [['a', 'target', 'c', 'd']])
  // 同時（お互いの変更を知らないまま）にするため、はるかの接続を切っておく。うめは B 列を消し、はるかは B 列を右へ動かす。
  await haruka.context.setOffline(true)
  for (const [side, action] of [
    [ume, 'delete-cols'],
    [haruka, 'move-right'],
  ] as const) {
    await colHead(side.page, 'B').click({ button: 'right' })
    await side.page.getByTestId('sheet-point-menu').locator(`[data-action="${action}"]`).click()
  }
  await expect(cell(haruka.page, 'C1')).toHaveText('target')
  await haruka.context.setOffline(false)
  for (const page of [ume.page, haruka.page]) {
    await expect(cell(page, 'A1')).toHaveText('a')
    await expect(cell(page, 'B1')).toHaveText('c')
    await expect(cell(page, 'C1')).toHaveText('d')
    await expect(grid(page).getByText('target')).toHaveCount(0)
  }
  const r = await readSheet(ume.page, id, 'A1:E1')
  expect(r.cells.map((c) => c.value ?? c.input)).toEqual(['a', 'c', 'd'])
  await done(ume, { ...haruka, offline: true })
})

test('number formats show in the S4 shapes: currency, date, time, percent, decimals; the other screen sees them', async ({
  browser,
}) => {
  const { ume, haruka, id } = await two(browser, [[1000], [46354], [0.4375], [0.4321], ['2026/11/26 10:30']])
  const choose = async (a1: string, kind: string) => {
    await pick(ume.page, a1)
    await ume.page.getByTestId('sheet-toolbar').locator('[data-tool="numfmt"]').click()
    await ume.page.locator(`[data-numfmt="${kind}"]`).click()
    // 閉じる動き（約 0.2 秒）が終わるのを待つ（その間に同じメニューを開き直すと、Radix は開かない）。
    await expect(ume.page.getByRole('menu')).toHaveCount(0)
  }
  await choose('A1', 'currency')
  await choose('A2', 'date')
  await choose('A3', 'time')
  await choose('A4', 'percent')
  for (const page of [ume.page, haruka.page]) {
    await expect(cell(page, 'A1')).toHaveText('¥1,000')
    await expect(cell(page, 'A2')).toHaveText('2026/11/28')
    await expect(cell(page, 'A3')).toHaveText('10:30')
    await expect(cell(page, 'A4')).toHaveText('43%')
    await expect(cell(page, 'A5')).toHaveText('2026/11/26 10:30')
  }
  // 小数の桁（帯の「増やす」）。
  await pick(ume.page, 'A4')
  await ume.page.getByTestId('sheet-toolbar').locator('[data-tool="decimals-more"]').click()
  await expect(cell(haruka.page, 'A4')).toHaveText('43.2%')
  // 数の形のボタンに、今の形が出る（読み上げの名前も）。
  await pick(ume.page, 'A1')
  await expect(ume.page.locator('[data-tool="numfmt"]')).toHaveAccessibleName(/通貨/)
  const r = await readSheet(ume.page, id, 'A1:A4')
  // この試験のサーバーには計算の Worker が無いので、道具は値ではなく、入力と数の形を返す（TS-3 の決め (a)）。
  expect(r.cells.map((c) => `${c.format?.kind}/${c.format?.decimals ?? '-'}`)).toEqual([
    'currency/0',
    'date/-',
    'time/-',
    'percent/1',
  ])
  await done(ume, haruka)
})

test('keyboard only: insert a row with Ctrl+Alt+= and from the toolbar menu, switch sheets with Alt+↓ and Alt+↑', async ({
  browser,
}) => {
  const { ume, haruka } = await two(browser, [['top'], ['next']], [{ name: 'Second', values: [['other sheet']] }])
  const page = ume.page
  await pick(page, 'A1')
  await page.keyboard.press('Control+Alt+Equal')
  await expect(cell(page, 'A2')).toHaveText('top')
  await expect(cell(haruka.page, 'A2')).toHaveText('top')
  // 帯へ（Alt+F10）→ 最後の道具「行と列」（End）→ Enter で開くと、最初の項目に焦点 → Enter で「上に1行を入れる」。
  await page.keyboard.press('Alt+F10')
  await page.keyboard.press('End')
  await expect(page.locator('[data-tool="lines"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('sheet-lines-menu').locator('[data-action="insert-above"]')).toBeFocused()
  await page.keyboard.press('Enter')
  // メニューが閉じたら、焦点は格子へ戻る。
  await expect(input(page)).toBeFocused()
  await expect(cell(page, 'A3')).toHaveText('top')
  // シートを移る。
  await page.keyboard.press('Alt+ArrowDown')
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveText('Second')
  await expect(cell(page, 'A1')).toHaveText('other sheet')
  await expect(input(page)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveText('Data')
  await done(ume, haruka)
})

test('styles and column widths reach the other screen; dragging a column edge and the width dialog both work', async ({
  browser,
}) => {
  const { ume, haruka, id } = await two(browser, [
    ['見出し', 'B'],
    [1, 2],
  ])
  await pick(ume.page, 'A1')
  await ume.page.keyboard.press('Control+B')
  const bar = ume.page.getByTestId('sheet-toolbar')
  await bar.locator('[data-tool="fill"]').click()
  await ume.page.locator('[data-color="yellow"]').click()
  await bar.locator('[data-tool="align-center"]').click()
  const a1 = cell(haruka.page, 'A1')
  await expect(a1).toHaveAttribute('data-style', 'styled')
  await expect(a1).toHaveClass(/font-semibold/)
  await expect(a1).toHaveClass(/text-center/)
  expect(await a1.evaluate((el) => (el as HTMLElement).style.background)).toContain('--color-sheet-yellow-fill')
  // 読み上げの説明にも、書式が言葉で入る。
  await pick(haruka.page, 'A1')
  await expect(haruka.page.getByTestId('sheet-announce')).toContainText('太字')
  // 列の幅: A の見出しの右の端を 100px 引く。
  const handle = grid(ume.page).locator('[data-testid="sheet-col-resize"][data-col="A"]')
  const box = (await handle.boundingBox())!
  const x0 = box.x + box.width / 2
  await ume.page.mouse.move(x0, box.y + box.height / 2)
  await ume.page.mouse.down()
  await ume.page.mouse.move(x0 + 100, box.y + box.height / 2, { steps: 5 })
  await ume.page.mouse.up()
  await expect.poll(async () => (await cell(haruka.page, 'A1').boundingBox())?.width).toBe(212)
  // 窓で B の幅を 300 に。閉じたら格子へ焦点が戻る。
  await pick(ume.page, 'B1')
  await bar.locator('[data-tool="lines"]').click()
  await ume.page.getByTestId('sheet-lines-menu').locator('[data-action="width"]').click()
  const dialog = ume.page.getByTestId('sheet-width-dialog')
  await dialog.getByRole('textbox').fill('300')
  await dialog.getByTestId('sheet-width-apply').click()
  await expect(input(ume.page)).toBeFocused()
  await expect.poll(async () => (await cell(haruka.page, 'B1').boundingBox())?.width).toBe(300)
  const r = await readSheet(ume.page, id, 'A1:B2')
  expect(r.sheet.column_widths).toEqual({ A: 212, B: 300 })
  expect(r.cells.find((c) => c.cell === 'A1')?.style).toEqual({ bold: true, fill_color: 'yellow', align: 'center' })
  // 取り消し（Ctrl+Z）は、自分の幅の変更から戻す。
  await ume.page.keyboard.press('Control+Z')
  await expect.poll(async () => (await cell(haruka.page, 'B1').boundingBox())?.width).toBe(112)
  await done(ume, haruka)
})

test('sheet tabs: add, rename, move, and the delete dialog (Esc does nothing and returns focus to the tab)', async ({
  browser,
}) => {
  const { ume, haruka, id } = await two(browser, [['x']])
  const page = ume.page
  await page.getByTestId('sheet-tab-add').click()
  // 足したシートは、使われていない「SheetN」の名前（ここでは Sheet1。今のシートは Data）。
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveText('Sheet1')
  // 名前（タブのダブルクリック）。使えない名前は窓の中で断る。
  await page.locator('[data-sheet-tab="Sheet1"]').dblclick()
  const rename = page.getByTestId('sheet-rename-dialog')
  await rename.getByRole('textbox').fill('a:b')
  await rename.getByTestId('sheet-rename-apply').click()
  await expect(rename.getByRole('alert')).toBeVisible()
  await rename.getByRole('textbox').fill('費用')
  await rename.getByTestId('sheet-rename-apply').click()
  await expect(page.locator('[data-sheet-tab="費用"]')).toBeVisible()
  // 並べ替え（タブの上で Alt+Shift+←）。
  await page.locator('[data-sheet-tab="費用"]').focus()
  await page.keyboard.press('Alt+Shift+ArrowLeft')
  await expect(haruka.page.locator('[role="tab"]')).toHaveText(['費用', 'Data'])
  // 消す: メニュー（Shift+F10）→ 消す… → Esc で、何もせず、タブへ焦点が戻る。
  await page.locator('[data-sheet-tab="費用"]').focus()
  await page.keyboard.press('Shift+F10')
  const del = page.locator('[role="menuitem"][data-action="delete"]')
  await expect(del).toBeVisible()
  await del.click()
  await expect(page.getByTestId('sheet-delete-dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('sheet-delete-dialog')).toHaveCount(0)
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toBeFocused()
  await expect(haruka.page.locator('[role="tab"]')).toHaveCount(2)
  // 今度は消す。最後の1枚は消せない（メニューの項目が使えない）。
  // 窓が閉じる動きの間は、画面が押しを受けない（Radix が body に pointer-events: none を付けている）。
  await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none')
  await page.getByTestId('sheet-tab-menu').click()
  await page.locator('[role="menuitem"][data-action="delete"]').click()
  await page.getByTestId('sheet-delete-confirm').click()
  await expect(haruka.page.locator('[role="tab"]')).toHaveText(['Data'])
  await page.getByTestId('sheet-tab-menu').click()
  await expect(page.locator('[role="menuitem"][data-action="delete"]')).toHaveAttribute('data-disabled', '')
  await page.keyboard.press('Escape')
  const r = await readSheet(ume.page, id, 'A1')
  expect(r.sheets.map((s) => s.name)).toEqual(['Data'])
  await done(ume, haruka)
})

test('at the sheet limit (20), the add button tells why and writes nothing; the connection keeps working', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const sheets = Array.from({ length: 20 }, (_, i) => ({ name: `S${i + 1}`, values: [[i]] }))
  const id = await createSheet(ume.page, sheets)
  await openSheet(ume, id)
  await ume.page.getByTestId('sheet-tab-add').click()
  await expect(ume.page.getByText('1つのファイルのシートは 20 枚までです。')).toBeVisible()
  await expect(ume.page.locator('[role="tab"]')).toHaveCount(20)
  // 部屋に断られていない（書き込みが続けられる）。
  await pick(ume.page, 'B1')
  await ume.page.keyboard.type('ok')
  await ume.page.keyboard.press('Enter')
  const r = await readSheet(ume.page, id, 'B1')
  expect(r.cells.find((c) => c.cell === 'B1')?.input ?? r.cells.find((c) => c.cell === 'B1')?.value).toBe('ok')
  await done(ume)
})

test('an error value shows a short reason under the formula bar and in the cell description', async ({ browser }) => {
  const { ume, haruka } = await two(browser, [[1, 0, '=A1/B1']])
  await pick(ume.page, 'C1')
  await expect(cell(ume.page, 'C1')).toHaveText('#DIV/0!')
  await expect(ume.page.getByTestId('sheet-error-hint')).toContainText('0 で割っています')
  await expect(ume.page.getByTestId('sheet-announce')).toContainText('0 で割っています')
  await done(ume, haruka)
})

test('photos for the report: styles, widths and tabs; wide and narrow, light and dark (Chromium only)', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '写真は1つのブラウザーで撮る')
  const ume = await signIn(browser, UME, { width: 1440, height: 900 })
  const values: Values = [
    ['品目', '数', '単価', '金額', '日付', '割合'],
    ['りんご', 12, '¥120', '=B2*C2', '2026/11/26', '=D2/D$5'],
    ['みかん', 30, '¥45', '=B3*C3', '2026/11/27', '=D3/D$5'],
    ['ぶどう', 4, '¥680', '=B4*C4', '2026/11/28', '=D4/D$5'],
    ['合計', '=SUM(B2:B4)', '', '=SUM(D2:D4)', '', '=B5/0'],
  ]
  const id = await createSheet(
    ume.page,
    [
      { name: '売上', values },
      { name: 'メモ', values: [['下書き']] },
    ],
    '売上の表',
  )
  const read = await api<{ version: number }>(ume.page, 'GET', `/api/sheets/${id}?range=A1`)
  const edit = await api(ume.page, 'POST', `/api/sheets/${id}/edit`, {
    base_version: read.json.version,
    ops: [
      { op: 'set_format', range: 'A1:F1', bold: true, fill_color: 'gray' },
      { op: 'set_format', range: 'A5:F5', bold: true },
      { op: 'set_format', range: 'D2:D5', number_format: 'currency', text_color: 'blue' },
      { op: 'set_format', range: 'F2:F4', number_format: 'percent', decimals: 1 },
      { op: 'set_format', range: 'B4', fill_color: 'yellow' },
      { op: 'set_format', range: 'A2:A4', text_color: 'green', align: 'center' },
      { op: 'set_column_width', columns: 'A', width: 160 },
      { op: 'set_column_width', columns: 'E', width: 140 },
    ],
  })
  expect(edit.status, JSON.stringify(edit.json).slice(0, 400)).toBe(200)
  await openSheet(ume, id)
  await pick(ume.page, 'F5')
  const dir = 'test-results/sheet-format-photos'
  mkdirSync(dir, { recursive: true })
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
  await done(ume)
})
