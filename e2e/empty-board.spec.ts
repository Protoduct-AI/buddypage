// 空のボード（T1-9 で作り、T3a-5 で描く部品に替えた）。本物の部屋（2つ目のサーバー）で開く。
// 段1の「まっさらなボードです」と、自前のカーソルの札は、T3a-5 で Excalidraw の画面と名前つきカーソルに替わった（T3a-6 で、
// 空のボードの案内と下の浮く道具の帯を足した）。2人で
// 描く・カーソルの確かめは e2e/board-sync.spec.ts、読むだけの人は e2e/board-draw.spec.ts。
// 見本と並べる写真（暗い画面・スマホの幅）は、`BOARD_SCREENSHOTS=<置き場>` を付けたときだけ撮る。
import { expect, test } from '@playwright/test'
import { boardRegion, createBoard, openBoard, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })

test('an empty board opens with the drawing parts and the tools for its owner, nothing fetched from elsewhere', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page, '')
  await openBoard(ume, id)
  await expect(ume.page.getByRole('heading', { level: 1, name: '無題のボード' })).toBeAttached()
  // 道具は下の浮く帯（T3a-6。Excalidraw の上の帯は隠した）。空のボードの案内も出る。
  await expect(boardRegion(ume.page).getByRole('toolbar', { name: 'ボードの道具' })).toBeVisible()
  await expect(boardRegion(ume.page).getByRole('radio', { name: /矩形/ })).toHaveCount(0)
  await expect(boardRegion(ume.page).getByRole('heading', { name: 'まっさらなボードです' })).toBeVisible()
  expect(ume.room().elements()).toEqual([])
  expect(ume.external).toEqual([])
  expect(ume.problems).toEqual([])
  await ume.context.close()
})

test('the empty board in the dark theme and at phone width (screenshots only)', async ({ browser }) => {
  test.skip(!process.env.BOARD_SCREENSHOTS, '写真を撮るときだけ（BOARD_SCREENSHOTS）')
  const dir = process.env.BOARD_SCREENSHOTS
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await ume.page.screenshot({ path: `${dir}/T3a-5_07_空のボード.png` })
  await ume.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await ume.page.waitForTimeout(300)
  await ume.page.screenshot({ path: `${dir}/T3a-5_08_暗い画面.png` })
  await ume.context.close()
  const phone = await signIn(browser, UME, { width: 390, height: 844 })
  await openBoard(phone, id)
  await phone.page.screenshot({ path: `${dir}/T3a-5_09_スマホの幅.png` })
  await phone.context.close()
})
