// TC-2: 「軽くする」（世代替え）を、本物の部屋・D1・画面で（SPEC v07 6.5 と TS-2c の判定、v08 5章の TC-2）。
//   - シート: 2人がセルを打ち続けている最中に、編集の人が「軽くする」。打った分が全部残り、2人の画面と部屋が同じ。
//     入れ替えの後、構造は今の中身の数の近く。入れ替えの前の版が、版の一覧にある。
//   - ボード: 2人が四角を描いている最中に軽くする。描いた分が全部残り、2人の部屋の中身が同じ。
//   - 画面の「軽くする」のボタン（構造が 8 割の知らせの中）は、編集の人に出て、押すと世代が進み、中身はそのまま。
// 部屋の側（番号・冪等の印の持ち越し、古い世代を断る、自動のきっかけ、版に戻す）は packages/api/src/room/room-compact.test.ts、
// 画面の当て直し（届く途中の書き込み、行・列の出し入れを捨てる）は packages/web/src/lib/room-provider-rebase.test.ts。
import { expect, type Page, test } from '@playwright/test'
import { api, createBoard, drawRect, HARUKA, openBoard, REAL, type Side, share, shape, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ timeout: 180_000 })

const grid = (page: Page) => page.getByTestId('sheet-grid')
const cell = (page: Page, a1: string) => grid(page).locator(`[data-cell="${a1}"]`)
const input = (page: Page) => page.getByTestId('sheet-input')

async function openSheet(side: Side, id: string) {
  await side.page.goto(`${REAL}/t/${id}`)
  await expect(grid(side.page)).toBeVisible({ timeout: 30_000 })
}

async function typeInto(page: Page, a1: string, text: string) {
  await cell(page, a1).click()
  await expect(input(page)).toBeFocused()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems, 'no page errors and no CSP violations').toEqual([])
  }
  for (const s of sides) await s.context.close()
}

interface CompactAnswer {
  ok: boolean
  generation: number
  structsBefore: number
  structsAfter: number
  versionNo: number | null
}

test('sheet: two people keep typing while an editor compacts; every typed cell stays, both screens and the room agree', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const res = await api<{ id: string }>(ume.page, 'POST', '/api/sheets', {
    title: '軽くする試し',
    sheets: [{ name: 'S', values: [['a', 'b', 'c']] }],
  })
  expect(res.status).toBe(201)
  const id = res.json.id
  await share(ume.page, id, HARUKA, 'editor')
  await openSheet(ume, id)
  await openSheet(haruka, id)
  // 記録を増やす（同じセルを2人が代わる代わる書く）。
  for (let i = 0; i < 6; i++) {
    await typeInto(ume.page, 'A2', `u${i}`)
    await typeInto(haruka.page, 'A2', `h${i}`)
  }
  await expect(cell(ume.page, 'A2')).toHaveText('h5')

  // 2人が打ち続ける。途中で、うめが「軽くする」（画面の道と同じ経路）。
  const umeCells = ['C3', 'C4', 'C5', 'C6', 'C7', 'C8']
  const harukaCells = ['D3', 'D4', 'D5', 'D6', 'D7', 'D8']
  let answer: { status: number; json: CompactAnswer } | null = null
  await Promise.all([
    (async () => {
      for (const [i, a1] of umeCells.entries()) {
        await typeInto(ume.page, a1, `ume-${i}`)
        if (i === 2) answer = await api<CompactAnswer>(ume.page, 'POST', `/api/artifacts/${id}/compact`)
      }
    })(),
    (async () => {
      for (const [i, a1] of harukaCells.entries()) await typeInto(haruka.page, a1, `haruka-${i}`)
    })(),
  ])
  const got = answer as { status: number; json: CompactAnswer } | null
  expect(got?.status, JSON.stringify(got?.json)).toBe(200)
  expect(got!.json.generation).toBe(1)
  expect(got!.json.structsAfter).toBeLessThan(got!.json.structsBefore)
  expect(typeof got!.json.versionNo).toBe('number')

  // 打った分が全部、2人の画面と部屋（sheet_read と同じ経路）にある。
  for (const s of [ume, haruka]) {
    for (const [i, a1] of umeCells.entries()) await expect(cell(s.page, a1)).toHaveText(`ume-${i}`, { timeout: 15_000 })
    for (const [i, a1] of harukaCells.entries())
      await expect(cell(s.page, a1)).toHaveText(`haruka-${i}`, { timeout: 15_000 })
  }
  const read = await api<{ cells: { cell: string; input?: string; value?: string }[] }>(
    ume.page,
    'GET',
    `/api/sheets/${id}?range=A1:D8&values=both`,
  )
  const room = new Map(read.json.cells.map((c) => [c.cell, c.value ?? c.input]))
  for (const [i, a1] of umeCells.entries()) expect(room.get(a1)).toBe(`ume-${i}`)
  for (const [i, a1] of harukaCells.entries()) expect(room.get(a1)).toBe(`haruka-${i}`)
  expect(room.get('A2')).toBe('h5')
  // 入れ替えの後も、2人とも打てる。
  await typeInto(haruka.page, 'E1', 'after')
  await expect(cell(ume.page, 'E1')).toHaveText('after')
  // 入れ替えの前の版が、版の一覧にある。
  const list = await api<{ items: { versionNo: number }[] }>(ume.page, 'GET', `/api/artifacts/${id}/versions`)
  expect(list.json.items.map((v) => v.versionNo)).toContain(got!.json.versionNo)
  await done(ume, haruka)
})

test('board: two people keep drawing while the board is compacted; every rectangle stays and both rooms agree', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await createBoard(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openBoard(ume, id)
  await openBoard(haruka, id)
  const live = (s: Side) => s.room().elements()
  const rects = (s: Side) => live(s).filter((e) => e.type === 'rectangle').length
  let answer: { status: number; json: CompactAnswer } | null = null
  // 描く場所は、描く部品の真ん中あたり（左の端は、画面の部品の下になる）。1つ描くたびに、自分の部屋に届くまで待つ。
  await Promise.all([
    (async () => {
      for (let i = 0; i < 3; i++) {
        const before = rects(ume)
        await drawRect(ume.page, { x: 360 + i * 160, y: 240 }, { x: 460 + i * 160, y: 320 })
        await expect.poll(() => rects(ume), { timeout: 15_000 }).toBeGreaterThan(before)
        if (i === 0) answer = await api<CompactAnswer>(ume.page, 'POST', `/api/artifacts/${id}/compact`)
      }
    })(),
    (async () => {
      for (let i = 0; i < 3; i++) {
        const before = rects(haruka)
        await drawRect(haruka.page, { x: 360 + i * 160, y: 480 }, { x: 460 + i * 160, y: 560 })
        await expect.poll(() => rects(haruka), { timeout: 15_000 }).toBeGreaterThan(before)
      }
    })(),
  ])
  const got = answer as { status: number; json: CompactAnswer } | null
  expect(got?.status, JSON.stringify(got?.json)).toBe(200)
  expect(got!.json.generation).toBe(1)
  await expect.poll(() => live(ume).filter((e) => e.type === 'rectangle').length, { timeout: 15_000 }).toBe(6)
  await expect.poll(() => live(haruka).filter((e) => e.type === 'rectangle').length, { timeout: 15_000 }).toBe(6)
  await expect
    .poll(() => JSON.stringify(shape(live(ume))) === JSON.stringify(shape(live(haruka))), { timeout: 15_000 })
    .toBe(true)
  await done(ume, haruka)
})
