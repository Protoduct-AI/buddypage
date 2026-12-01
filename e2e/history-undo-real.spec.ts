// T2b-3a（SPEC v06 R26）: 版に戻した後の「元に戻す」が、**戻す直前の中身**に戻る。本物の Worker（本物の部屋・D1。
// 2つ目のサーバー）に、2人（うめ・はるか）でつなぐ。
// 判定: A（うめ）が版の画面を開く → B（はるか）が本文を直す → A が古い版に戻す → A が「元に戻す」→ 中身が、戻す直前
// （B の直しを含む）と同じ。B の直しは、版として保存した分と、まだ版になっていない分の両方を作る（直す前の画面は、
// 開いたときの版に戻していたので、両方とも消えて見えた）。一覧の行から戻したときも同じ。
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, type Side, share, signIn, UME } from './fixtures/board'
import { editorText } from './fixtures/doc-api'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })

async function openDoc(side: Side, id: string) {
  await side.page.goto(`${REAL}/d/${id}`)
  await expect(body(side.page)).toBeEditable({ timeout: 20_000 })
}

async function typeAtEnd(page: Page, text: string) {
  await body(page).focus()
  // 全部を選んでから → で、本文の終わりへ（Mac の Chromium では Meta+End が終わりへ行かない）。
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.insertText(text)
}

async function saveVersion(page: Page, id: string) {
  const res = await api<{ versionNo: number }>(page, 'POST', `/api/artifacts/${id}/versions`, {})
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300)
  return res.json.versionNo
}

/** うめが文書を作り、版1（V1）と版2（V1+V2）を残す。はるかに編集を付け、2人で開く。 */
async function setup(ume: Side, haruka: Side, title: string) {
  const res = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title })
  expect(res.status).toBe(201)
  const id = res.json.id
  await share(ume.page, id, HARUKA, 'editor')
  await openDoc(ume, id)
  await typeAtEnd(ume.page, '版1の文。')
  await expect.poll(() => editorText(ume.page)).toBe('版1の文。')
  // 部屋に届いてから保存する（保存は部屋の中身を写す）。
  await ume.page.waitForTimeout(800)
  const v1 = await saveVersion(ume.page, id)
  await typeAtEnd(ume.page, '版2の文。')
  await ume.page.waitForTimeout(800)
  await saveVersion(ume.page, id)
  await openDoc(haruka, id)
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe('版1の文。版2の文。')
  return { id, v1 }
}

async function openHistory(page: Page) {
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: '版の履歴' }).click()
  const panel = page.getByRole('complementary', { name: '版の履歴' })
  await expect(panel.getByText('版 2').first()).toBeVisible()
  return panel
}

/** はるかが直す: 版として保存する分と、まだ版になっていない分。2人の中身がそろうのを待って返す。 */
async function harukaEdits(ume: Side, haruka: Side, id: string, umeEditorHidden: boolean) {
  await typeAtEnd(haruka.page, 'はるかの保存した直し。')
  await haruka.page.waitForTimeout(800)
  await saveVersion(haruka.page, id)
  await typeAtEnd(haruka.page, 'はるかのまだ版でない直し。')
  const expected = '版1の文。版2の文。はるかの保存した直し。はるかのまだ版でない直し。'
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe(expected)
  // うめの編集の画面が隠れていないときは、うめの側にも届いたことを見る。隠れているときは、部屋に届く間をとる。
  if (!umeEditorHidden) await expect.poll(() => editorText(ume.page), { timeout: 10_000 }).toBe(expected)
  else await haruka.page.waitForTimeout(1500)
  return expected
}

async function undoFromToast(page: Page, restoredText: string) {
  const toast = page.locator('li', { has: page.getByText(restoredText) })
  await toast.getByRole('button', { name: '元に戻す' }).click()
}

test('版の画面から戻した後の「元に戻す」は、戻す直前の中身（はるかの直しを含む）に戻る', async ({ browser }) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const { id, v1 } = await setup(ume, haruka, 'T2b-3a 版の画面')
  const panel = await openHistory(ume.page)
  await panel.getByRole('button', { name: new RegExp(`^版 ${v1}（.+）を見る$`) }).click()
  const viewer = ume.page.locator('[data-slot="version-viewer"]')
  await expect(viewer.getByText('版1の文。')).toBeVisible()

  const before = await harukaEdits(ume, haruka, id, true)

  await viewer.getByRole('button', { name: 'この版に戻す' }).click()
  await expect(ume.page.getByText(`版 ${v1} に戻しました`)).toBeVisible()
  await expect(viewer).toHaveCount(0)
  await expect.poll(() => editorText(ume.page), { timeout: 10_000 }).toBe('版1の文。')
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe('版1の文。')

  await undoFromToast(ume.page, `版 ${v1} に戻しました`)
  await expect.poll(() => editorText(ume.page), { timeout: 10_000 }).toBe(before)
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe(before)

  expect(ume.problems).toEqual([])
  expect(haruka.problems).toEqual([])
  await ume.context.close()
  await haruka.context.close()
})

test('一覧の行から戻した後の「元に戻す」も、戻す直前の中身に戻る', async ({ browser }) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const { id, v1 } = await setup(ume, haruka, 'T2b-3a 一覧の行')
  const panel = await openHistory(ume.page)

  const before = await harukaEdits(ume, haruka, id, false)

  await panel.getByRole('button', { name: new RegExp(`^版 ${v1}（.+）に戻す$`) }).click()
  await ume.page.getByRole('alertdialog').getByRole('button', { name: 'この版に戻す' }).click()
  await expect(ume.page.getByText(`版 ${v1} に戻しました`)).toBeVisible()
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe('版1の文。')

  await undoFromToast(ume.page, `版 ${v1} に戻しました`)
  await expect.poll(() => editorText(ume.page), { timeout: 10_000 }).toBe(before)
  await expect.poll(() => editorText(haruka.page), { timeout: 10_000 }).toBe(before)

  expect(ume.problems).toEqual([])
  expect(haruka.problems).toEqual([])
  await ume.context.close()
  await haruka.context.close()
})
