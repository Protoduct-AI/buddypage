// TC-8（SPEC v08 の A8）: 前の版を見るのを、ボード・スライド・シート・ページにも広げた。本物の Worker（本物の部屋・D1。
// 2つ目のサーバー）と、ページは本物の中身の Worker（4つ目のサーバー）。
// 判定:
// - 各種類で、版の履歴の「見る」→ 紙の場所に、その版の中身が読むだけで出る（今の中身ではない）。編集の画面は隠れる。
// - ページの版は、中身のオリジンの枠の中でだけ動く（本体の画面に、ソースが入らない。枠は中身のオリジン）。
// - 戻す答えの `beforeRestore`（戻す直前の中身の版）を、どの種類の部屋も答える。画面の「元に戻す」は、その版へ戻す。
// 写真は `TC8_SHOTS=<置き場>` を付けたときだけ撮る（広い・狭い、明るい・暗い）。
import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, REAL, type Side, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })
test.setTimeout(150_000)

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
const shots = process.env.TC8_SHOTS
const WIDE = { width: 1280, height: 860 }
const NARROW = { width: 390, height: 844 }

const viewer = (page: Page) => page.locator('[data-slot="version-viewer"]')

async function saveVersion(page: Page, id: string): Promise<number> {
  const res = await api<{ versionNo: number }>(page, 'POST', `/api/artifacts/${id}/versions`, {})
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.versionNo
}

async function openHistory(page: Page) {
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: '版の履歴' }).click()
  const panel = page.getByRole('complementary', { name: '版の履歴' })
  await expect(panel.getByText('版 1').first()).toBeVisible({ timeout: 15_000 })
  return panel
}

async function viewVersion(page: Page, no: number) {
  const panel = await openHistory(page)
  await panel.getByRole('button', { name: new RegExp(`^版 ${no}（.+）を見る$`) }).click()
  await expect(viewer(page)).toBeVisible()
  await expect(viewer(page).getByRole('heading', { level: 1 })).toContainText(`版 ${no}`)
  await expect(viewer(page).locator('[data-slot="version-body"]')).toBeVisible({ timeout: 20_000 })
  // 読むだけ: 版の画面に、書き換えられる欄が無い。
  await expect(viewer(page).locator('textarea, [contenteditable="true"]')).toHaveCount(0)
}

async function shot(side: Side, name: string) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await side.page.screenshot({ path: `${shots}/${name}.png` })
}

async function darkShot(side: Side, name: string) {
  if (!shots) return
  await side.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await side.page.waitForTimeout(300)
  await shot(side, name)
  await side.page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
}

function done(side: Side, allowed: string[] = [], expected: RegExp | null = null) {
  expect(
    side.external.filter((u) => !allowed.some((a) => u.startsWith(a))),
    'no traffic to other origins',
  ).toEqual([])
  expect(side.problems.filter((m) => expected === null || !expected.test(m))).toEqual([])
}

/** 戻す答えに、戻す直前の中身の版が入る（どの種類の部屋も）。 */
async function restoreAnswers(page: Page, id: string, to: number, expectedBefore: number) {
  const res = await api<{ versionNo: number; beforeRestore: number | null }>(
    page,
    'POST',
    `/api/artifacts/${id}/versions/${to}/restore`,
    {},
  )
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  expect(res.json.beforeRestore).toBe(expectedBefore)
  expect(res.json.versionNo).toBeGreaterThan(expectedBefore)
}

test('board: an earlier version is shown read only on the canvas; the restore answer names the version before it', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const made = await api<{ id: string }>(p, 'POST', '/api/artifacts', { kind: 'board', title: '版のボード' })
  expect(made.status).toBe(201)
  const id = made.json.id
  const add = await api(p, 'POST', `/api/boards/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'add_unit', unit: { type: 'note', id: 'n1', text: '版1の付箋' } }],
  })
  expect(add.status, JSON.stringify(add.json)).toBe(200)
  const v1 = await saveVersion(p, id)
  const read = await api<{ version: number; outline: { notes: { id: string }[] } }>(p, 'GET', `/api/boards/${id}`)
  const del = await api(p, 'POST', `/api/boards/${id}/edit`, {
    base_version: read.json.version,
    ops: [{ op: 'delete', id: read.json.outline.notes[0]!.id }],
  })
  expect(del.status, JSON.stringify(del.json)).toBe(200)
  await saveVersion(p, id)

  await p.goto(`${REAL}/b/${id}`)
  await viewVersion(p, v1)
  const canvas = viewer(p).locator('[data-public-board]')
  await expect(canvas).toBeVisible({ timeout: 20_000 })
  // 版1の付箋の文字が、読むだけの絵に描かれている（Excalidraw の文字は canvas。要素の数で見る）。
  await expect.poll(async () => canvas.locator('canvas').count(), { timeout: 15_000 }).toBeGreaterThan(0)
  await shot(ume, 'TC-8_01_ボード_広い')
  await darkShot(ume, 'TC-8_02_ボード_暗い')
  await p.keyboard.press('Escape')
  await restoreAnswers(p, id, v1, 2)
  done(ume)
  await ume.context.close()
})

test('slides: an earlier version shows its slides (not today’s); undo after a restore goes to the version the room named', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const made = await api<{ id: string }>(p, 'POST', '/api/slides', {
    title: '版のスライド',
    slides: [
      { layout: 'title', slots: { title: '版1の表紙', subtitle: '副題' } },
      { layout: 'two_column', slots: { title: '二枚め', body: '左の本文', body2: '右の本文' } },
    ],
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const id = made.json.id
  const v1 = await saveVersion(p, id)
  const deck = await api<{ version: number; slides: { id: string }[] }>(p, 'GET', `/api/slides/${id}`)
  const edit = await api(p, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck.json.version,
    ops: [{ op: 'set_slot', slide: deck.json.slides[0]!.id, slot: 'title', markdown: '今の表紙' }],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  const v2 = await saveVersion(p, id)

  await p.goto(`${REAL}/l/${id}`)
  await viewVersion(p, v1)
  await expect(viewer(p).getByText('版1の表紙').first()).toBeVisible({ timeout: 20_000 })
  await expect(viewer(p).getByText('今の表紙')).toHaveCount(0)
  await shot(ume, 'TC-8_03_スライド_広い')

  // 版の画面から版1に戻す → 「元に戻す」は、部屋が答えた版（v2。戻す前に書きかけは無い）へ。
  const posted: string[] = []
  p.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/restore')) posted.push(new URL(req.url()).pathname)
  })
  await viewer(p).getByRole('button', { name: 'この版に戻す' }).click()
  const toast = p.locator('li', { has: p.getByText(`版 ${v1} に戻しました`) })
  await toast.getByRole('button', { name: '元に戻す' }).click()
  await expect
    .poll(() => posted)
    .toEqual([`/api/artifacts/${id}/versions/${v1}/restore`, `/api/artifacts/${id}/versions/${v2}/restore`])
  await expect
    .poll(async () => {
      const now = await api<{ slides: { slots: Record<string, unknown> }[] }>(p, 'GET', `/api/slides/${id}`)
      return JSON.stringify(now.json.slides[0]?.slots ?? {})
    })
    .toContain('今の表紙')
  done(ume)
  await ume.context.close()
})

test('sheet: an earlier version shows its values in the read-only grid', async ({ browser }) => {
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const made = await api<{ id: string }>(p, 'POST', '/api/sheets', {
    title: '版のシート',
    sheets: [
      {
        name: '表',
        values: [
          ['品名', '数'],
          ['りんご', '3'],
        ],
      },
    ],
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const id = made.json.id
  // TS-5: 版1の書式と列の幅（見出しを太字・黄の塗り、A 列を 200px）。版の後に書式を外す。
  const read0 = await api<{ version: number }>(p, 'GET', `/api/sheets/${id}?range=A1`)
  const styled = await api(p, 'POST', `/api/sheets/${id}/edit`, {
    base_version: read0.json.version,
    ops: [
      { op: 'set_format', range: 'A1:B1', bold: true, fill_color: 'yellow' },
      { op: 'set_column_width', columns: 'A', width: 200 },
    ],
  })
  expect(styled.status, JSON.stringify(styled.json)).toBe(200)
  const v1 = await saveVersion(p, id)
  const read = await api<{ version: number }>(p, 'GET', `/api/sheets/${id}?range=A1`)
  const edit = await api(p, 'POST', `/api/sheets/${id}/edit`, {
    base_version: read.json.version,
    ops: [
      { op: 'set_cells', range: 'A2', values: [['みかん', '9']] },
      { op: 'set_format', range: 'A1:B1', bold: false, fill_color: null },
      { op: 'set_column_width', columns: 'A', width: null },
    ],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  await saveVersion(p, id)

  await p.goto(`${REAL}/t/${id}`)
  await viewVersion(p, v1)
  const grid = viewer(p).getByTestId('public-sheet')
  await expect(grid).toBeVisible({ timeout: 20_000 })
  await expect(grid.getByText('りんご').first()).toBeVisible({ timeout: 20_000 })
  await expect(grid.getByText('みかん')).toHaveCount(0)
  // 版1の書式と列の幅で出る（今は外してある）。
  const head = grid.locator('[data-cell="A1"]')
  await expect(head).toHaveAttribute('data-style', 'styled')
  await expect(head).toHaveClass(/font-semibold/)
  expect(await head.evaluate((el) => (el as HTMLElement).style.background)).toContain('--color-sheet-yellow-fill')
  expect((await head.boundingBox())?.width).toBe(200)
  await shot(ume, 'TC-8_04_シート_広い')
  await p.keyboard.press('Escape')
  await restoreAnswers(p, id, v1, 2)
  done(ume)
  await ume.context.close()
})

test('page: an earlier version runs only in the content-origin frame, under the banner; never in the app page', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const made = await api<{ id: string }>(p, 'POST', '/api/pages', {
    title: '版のページ',
    format: 'html',
    source: '<h1 id="t">版1の見出し</h1><script>window.parent.__tc8 = 1</script>',
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const id = made.json.id
  const v1 = await saveVersion(p, id)
  const edit = await api(p, 'POST', `/api/pages/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'replace', find: '版1の見出し', replace: '今の見出し' }],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  await saveVersion(p, id)

  await p.goto(`${REAL}/p/${id}`)
  await viewVersion(p, v1)
  await expect(viewer(p).getByTestId('page-public-banner')).toBeVisible()
  const frame = viewer(p).locator('.page-stage iframe[data-page-frame]:not(.page-frame-pending)')
  await expect(frame).toHaveCount(1, { timeout: 20_000 })
  const src = await frame.getAttribute('src')
  expect(src?.startsWith(CONTENT)).toBe(true)
  await expect(
    viewer(p).frameLocator('.page-stage iframe[data-page-frame]:not(.page-frame-pending)').locator('#t'),
  ).toHaveText('版1の見出し', { timeout: 20_000 })
  // 本体の画面には、ソースが入らない。枠の中の script は、本体に届かない（別のオリジン）。
  expect(await p.content()).not.toContain('window.parent.__tc8')
  expect(await p.evaluate(() => (window as { __tc8?: number }).__tc8)).toBeUndefined()
  // 枠の script が本体に書こうとして、ブラウザーに断られた（別のオリジン）。その記録があることも見る。
  await expect
    .poll(
      () =>
        ume.problems.filter((m) => /Blocked a frame with origin "null" from accessing a cross-origin frame/.test(m))
          .length,
    )
    .toBeGreaterThan(0)
  await shot(ume, 'TC-8_05_ページ_広い')
  await darkShot(ume, 'TC-8_06_ページ_暗い')
  await p.keyboard.press('Escape')
  await restoreAnswers(p, id, v1, 2)
  done(ume, [CONTENT], /Blocked a frame with origin "null" from accessing a cross-origin frame/)
  await ume.context.close()
})

test('narrow screen: the version view hides the panel and fits; close brings the panel back', async ({ browser }) => {
  const ume = await signIn(browser, UME, NARROW)
  const p = ume.page
  const made = await api<{ id: string }>(p, 'POST', '/api/slides', {
    title: '狭い画面の版',
    slides: [{ layout: 'title', slots: { title: '狭い画面の表紙', subtitle: '副題' } }],
  })
  expect(made.status).toBe(201)
  const id = made.json.id
  const v1 = await saveVersion(p, id)
  await p.goto(`${REAL}/l/${id}`)
  await viewVersion(p, v1)
  await expect(p.getByRole('complementary', { name: '版の履歴' })).toBeHidden()
  await expect(viewer(p).getByText('狭い画面の表紙').first()).toBeVisible({ timeout: 20_000 })
  // 横にはみ出さない。
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await shot(ume, 'TC-8_07_スライド_狭い')
  await darkShot(ume, 'TC-8_08_スライド_狭い_暗い')
  await viewer(p).getByRole('button', { name: '閉じる' }).click()
  await expect(viewer(p)).toHaveCount(0)
  await expect(p.getByRole('complementary', { name: '版の履歴' })).toBeVisible()
  done(ume)
  await ume.context.close()
})
