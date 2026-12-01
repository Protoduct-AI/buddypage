// T3b-1: ボードのコメント（本物の部屋・D1。SPEC v08 4章 T3b-1、W13）。ピン、要素・場所へのコメント、キーボードの道、
// 要素が消えたときの「位置の無いコメント」、閲覧の人には何も出ないこと。
// 写真は、`BOARD_COMMENT_SCREENSHOTS=<置き場>` を付けて回したときだけ撮る（広い画面・狭い画面・暗い画面）。
import { type Page, expect, test } from '@playwright/test'
import { HARUKA, MIO, REAL, UME, api, createBoard, openBoard, share, signIn, waitCanvas } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

const shots = process.env.BOARD_COMMENT_SCREENSHOTS

/** 付箋1枚を置いたボード。付箋の四角の ID と、ボードの ID。 */
async function boardWithNote(page: Page, text = '棚の番号を確かめる') {
  const id = await createBoard(page, 'コメントの試し')
  const edit = await api<{ version: number }>(page, 'POST', `/api/boards/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'add_unit', unit: { type: 'note', id: 'n1', text } }],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  const read = await api<{ outline: { notes: { id: string }[] } }>(page, 'GET', `/api/boards/${id}`)
  const note = read.json.outline.notes[0]?.id
  if (!note) throw new Error('no note')
  return { id, note }
}

const pins = (page: Page) => page.locator('[data-pin]')
const panel = (page: Page) => page.getByRole('complementary')

test('pins show where threads are; clicking an element or a spot comments there; a deleted element leaves a comment without a place', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const { id, note } = await boardWithNote(ume.page)
  const made = await api(ume.page, 'POST', `/api/artifacts/${id}/threads`, {
    body: 'API から付けた',
    anchor: { board: 1, element: note },
  })
  expect(made.status).toBe(201)
  await openBoard(ume, id)

  // ピン: 名前に件数・書いた人・本文の先頭。押すと右の欄でそのスレッドを開く。
  const first = ume.page.getByRole('button', { name: 'コメント 1 件: うめ「API から付けた」' })
  await expect(first).toBeVisible()
  await first.click()
  await expect(panel(ume.page).getByText('API から付けた')).toBeVisible()
  await expect(panel(ume.page).locator('[data-active]')).toHaveCount(1)

  // 要素を押してコメントする（ピンは要素の右上の角。その少し左下は付箋の中）。
  const pinBox = await first.boundingBox()
  if (!pinBox) throw new Error('no pin box')
  await ume.page.getByRole('button', { name: 'コメントを付ける' }).click()
  await expect(ume.page.getByRole('status').filter({ hasText: 'コメントを付ける要素か場所を押してください' })).toBeVisible()
  await ume.page.mouse.click(pinBox.x - 30, pinBox.y + pinBox.height + 20)
  const onElement = ume.page.getByRole('textbox', { name: '選んだ要素へのコメント' })
  await expect(onElement).toBeFocused()
  await expect(ume.page.getByTestId('comment-draft').getByText('棚の番号を確かめる')).toBeVisible()
  await onElement.fill('番号は3段目')
  await ume.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect(pins(ume.page)).toHaveCount(2)
  // 同じ要素の2つのピンは、重ならずに並ぶ。
  const [a, b] = [await pins(ume.page).nth(0).boundingBox(), await pins(ume.page).nth(1).boundingBox()]
  expect(Math.abs((a?.x ?? 0) - (b?.x ?? 0))).toBeGreaterThanOrEqual(32)

  // 何も無い所を押す: その場所へのコメント（写しは無い）。
  await ume.page.getByRole('button', { name: 'コメントを付ける' }).click()
  await ume.page.mouse.click(200, 600)
  const onPoint = ume.page.getByRole('textbox', { name: 'この場所へのコメント' })
  await expect(onPoint).toBeFocused()
  await onPoint.fill('ここに表を足す')
  await ume.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect(pins(ume.page)).toHaveCount(3)
  const spot = ume.page.getByRole('button', { name: 'コメント 1 件: うめ「ここに表を足す」' })
  const spotBox = await spot.boundingBox()
  // ピンの左下の角が、押した所。
  expect(Math.abs((spotBox?.x ?? 0) - 200)).toBeLessThan(3)
  expect(Math.abs((spotBox?.y ?? 0) + (spotBox?.height ?? 0) - 600)).toBeLessThan(3)

  // 選ぶ形は Esc でやめられる（何も書かない）。
  await ume.page.getByRole('button', { name: 'コメントを付ける' }).click()
  await ume.page.keyboard.press('Escape')
  await expect(ume.page.getByTestId('board-comment-picker')).toHaveCount(0)
  await expect(ume.page.getByRole('button', { name: 'コメントを付ける' })).toBeFocused()

  if (shots) {
    await ume.page.screenshot({ path: `${shots}/T3b-1_01_広い画面.png` })
    await ume.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${shots}/T3b-1_03_暗い画面.png` })
    await ume.page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  }

  // 付箋を消す: そのピンは消え、スレッドは右の欄に「位置の無いコメント」として残る。場所のピンは残る。
  const read = await api<{ version: number }>(ume.page, 'GET', `/api/boards/${id}`)
  const del = await api(ume.page, 'POST', `/api/boards/${id}/edit`, {
    base_version: read.json.version,
    ops: [{ op: 'delete', id: note }],
  })
  expect(del.status).toBe(200)
  await expect(pins(ume.page)).toHaveCount(1)
  await expect(panel(ume.page).getByText('位置の無いコメント（元の要素が消えました）')).toHaveCount(2)
  await expect(panel(ume.page).getByText('API から付けた')).toBeVisible()
  // 「ボードで見る」で、その場所のピンに焦点が移る。
  await panel(ume.page).getByRole('button', { name: 'ボードで見る' }).click()
  await expect(spot).toBeFocused()
  expect(ume.problems).toEqual([])
  expect(ume.external).toEqual([])
  await ume.context.close()
})

test('keyboard only: Tab reaches the comment button and the pins; Enter comments in the middle of the view; Ctrl+Alt+M on a selected element', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const { id, note } = await boardWithNote(ume.page)
  await openBoard(ume, id)
  const add = ume.page.getByRole('button', { name: 'コメントを付ける' })
  await add.focus()
  await ume.page.keyboard.press('Enter')
  const onPoint = ume.page.getByRole('textbox', { name: 'この場所へのコメント' })
  await expect(onPoint).toBeFocused()
  await ume.page.keyboard.type('真ん中へ')
  await ume.page.keyboard.press('Tab')
  await ume.page.keyboard.press('Tab')
  await expect(ume.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' })).toBeFocused()
  await ume.page.keyboard.press('Enter')
  await expect(pins(ume.page)).toHaveCount(1)
  const threads = await api<{ threads: { anchor: { point?: { x: number; y: number } } }[] }>(
    ume.page,
    'GET',
    `/api/artifacts/${id}/threads`,
  )
  expect(threads.json.threads[0]?.anchor.point).toBeDefined()
  // ピンにも Tab で届き、Enter で欄のそのスレッドを開く。
  await ume.page.getByRole('button', { name: 'コメントを閉じる' }).click()
  const pin = ume.page.getByRole('button', { name: 'コメント 1 件: うめ「真ん中へ」' })
  await pin.focus()
  await expect(pin).toBeFocused()
  await ume.page.keyboard.press('Enter')
  await expect(panel(ume.page).locator('[data-active]')).toHaveCount(1)
  await ume.page.getByRole('button', { name: 'コメントを閉じる' }).click()

  // 付箋を選んで Ctrl+Alt+M: その要素へのコメント。付箋の場所は、その付箋のピン（右上の角）から。
  await api(ume.page, 'POST', `/api/artifacts/${id}/threads`, { body: '付箋へ', anchor: { board: 1, element: note } })
  const notePin = ume.page.getByRole('button', { name: 'コメント 1 件: うめ「付箋へ」' })
  await expect(notePin).toBeVisible({ timeout: 70_000 })
  const box = await notePin.boundingBox()
  if (!box) throw new Error('no pin box')
  await ume.page.mouse.click(box.x - 30, box.y + box.height + 20)
  await ume.page.keyboard.press('Control+Alt+KeyM')
  await expect(ume.page.getByRole('textbox', { name: '選んだ要素へのコメント' })).toBeFocused()
  await expect(ume.page.getByTestId('comment-draft').getByText('棚の番号を確かめる')).toBeVisible()
  expect(ume.problems).toEqual([])
  await ume.context.close()
})

test('a commenter sees the pins and can comment; a viewer sees no pins, no button and no comments', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA)
  const mio = await signIn(browser, MIO)
  const ume = await signIn(browser, UME)
  const { id, note } = await boardWithNote(ume.page)
  await api(ume.page, 'POST', `/api/artifacts/${id}/threads`, {
    body: '見えるか',
    anchor: { board: 1, element: note },
  })
  await share(ume.page, id, HARUKA, 'commenter')
  await share(ume.page, id, MIO, 'viewer')

  await openBoard(haruka, id)
  await expect(pins(haruka.page)).toHaveCount(1)
  await haruka.page.getByRole('button', { name: 'コメントを付ける' }).click()
  await haruka.page.mouse.click(300, 650)
  await haruka.page.getByRole('textbox', { name: 'この場所へのコメント' }).fill('コメントの人から')
  await haruka.page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect(pins(haruka.page)).toHaveCount(2)

  await mio.page.goto(`${REAL}/b/${id}`)
  await waitCanvas(mio.page)
  await expect(mio.page.getByText('読むだけ')).toBeVisible()
  await expect(pins(mio.page)).toHaveCount(0)
  await expect(mio.page.getByRole('button', { name: 'コメントを付ける' })).toHaveCount(0)
  await expect(mio.page.getByRole('button', { name: 'コメントの欄を出す' })).toHaveCount(0)
  const list = await api(mio.page, 'GET', `/api/artifacts/${id}/threads`)
  expect(list.status).toBe(404)

  if (shots) {
    const phone = await signIn(browser, UME, { width: 390, height: 844 })
    await openBoard(phone, id)
    await phone.page.screenshot({ path: `${shots}/T3b-1_02_狭い画面.png` })
    await phone.page.getByRole('button', { name: /コメント 1 件: うめ/ }).click()
    await expect(panel(phone.page).getByText('見えるか')).toBeVisible()
    await phone.page.screenshot({ path: `${shots}/T3b-1_04_狭い画面の欄.png` })
    await phone.context.close()
  }
  for (const side of [haruka, mio, ume]) {
    expect(side.problems).toEqual([])
    await side.context.close()
  }
})
