// T2b-7: メンションと日付のチップを、本物の Worker（本物の部屋・D1。2つ目のサーバー）で通して確かめる。
// - 本文で `@` を打つと、その文書を見られる人だけが候補に出る（共有していない人は出ない。メールは出ない）。
// - 選ぶとチップになり、相手のアプリの中の知らせに「本文でメンションされました」が出る。日付のチップも入る。
// - コメントでも同じ。見られない人の ID を直に書くと、断られる。
// - 共有を外すと、その人のチップは名前を出さずに「見られない人」になり、その人の知らせも消える。
// 写真は test-results/t2b7-*.png（報告に使う）。
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, MIO, REAL, share, signIn, UME } from './fixtures/board'
import { editorText } from './fixtures/doc-api'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/t2b7-${name}.png` })
const chips = (page: Page, scope = '.doc-editor') =>
  page.evaluate((s) => [...document.querySelectorAll(`${s} .chip`)].map((n) => n.textContent), scope)

async function noticeTypes(page: Page) {
  const res = await api<{ items: { type: string }[] }>(page, 'GET', '/api/notifications')
  return res.json.items.map((n) => n.type).filter((t) => t.startsWith('mention.'))
}

test('本文とコメントのメンション、日付のチップ、知らせ、共有を外した後', async ({ browser }) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const mio = await signIn(browser, MIO)
  const created = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title: 'メンションの確かめ' })
  expect(created.status).toBe(201)
  const id = created.json.id
  await share(ume.page, id, HARUKA, 'commenter')

  await ume.page.goto(`${REAL}/d/${id}`)
  await expect(body(ume.page)).toBeEditable()
  await body(ume.page).focus()
  await ume.page.keyboard.type('確認をお願いします ')
  await ume.page.keyboard.type('@')
  const menu = ume.page.getByRole('listbox', { name: 'メンション・日付' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('option', { name: /はるか/ })).toBeVisible()
  // 共有していない人（みお）は、候補に出ない。メールも出ない。
  await expect(menu.getByRole('option', { name: /みお/ })).toHaveCount(0)
  await expect(menu).not.toContainText('@local.invalid')
  await shot(ume.page, '1-picker')
  await ume.page.keyboard.type('は')
  await expect(menu.getByRole('option', { name: /はるか/ })).toHaveAttribute('aria-selected', 'true')
  await ume.page.keyboard.press('Enter')
  await expect.poll(() => chips(ume.page)).toEqual(['@はるか'])
  // 日付のチップ（今日・明日の候補）。
  await ume.page.keyboard.type('締切は @')
  await menu.getByRole('option', { name: /明日/ }).click()
  await expect.poll(async () => (await chips(ume.page)).length).toBe(2)
  await shot(ume.page, '2-chips')
  // 文書には名前が入らない（ID だけ）: 部屋の中身を Markdown で読むと、名前は今の名前を読むときに入れたもの。
  // （ID だけを持つことは、packages/editor と packages/api のテストで見る。）
  expect(await editorText(ume.page)).toContain('確認をお願いします')

  // はるかに、本文のメンションの知らせ（部屋に届いてからサーバーが確かめる）。みおには無い。
  await expect.poll(() => noticeTypes(haruka.page), { timeout: 15_000 }).toEqual(['mention.body'])
  expect(await noticeTypes(mio.page)).toEqual([])
  await haruka.page.goto(`${REAL}/`)
  await haruka.page.getByRole('button', { name: /知らせ/ }).first().click()
  await expect(haruka.page.getByText('本文でメンションされました')).toBeVisible()
  await shot(haruka.page, '3-notice')

  // コメント: 候補はコメントを見られる人。送るとチップで出る。
  await ume.page.getByRole('button', { name: 'コメントの欄を出す' }).click()
  const box = ume.page.getByRole('textbox', { name: '全体へのコメント' })
  await box.click()
  await box.pressSequentially('@は')
  await ume.page.getByRole('option', { name: /はるか/ }).click()
  await box.pressSequentially('見てください')
  await ume.page.getByRole('complementary').getByRole('button', { name: '投稿する' }).click()
  await expect(ume.page.getByRole('complementary').locator('.chip-mention')).toHaveText('@はるか')
  await shot(ume.page, '4-comment')
  await expect.poll(() => noticeTypes(haruka.page), { timeout: 10_000 }).toContain('mention.comment')

  // 見られない人（みお）の ID を直に書くと、断られる。共有も広がらない。
  const mioId = (await api<{ user: { id: string } }>(mio.page, 'GET', '/api/me')).json.user?.id
  const forged = await api<{ error: string }>(ume.page, 'POST', `/api/artifacts/${id}/threads`, {
    body: `@[みお](person:${mioId ?? 'unknown'})`,
  })
  expect(forged.status).toBe(422)
  expect(forged.json.error).toBe('mention_not_allowed')
  // わざと断らせた 1件（コンソールの 422）は、画面の不具合ではないので除く。
  const at = ume.problems.findIndex((p) => /status of 422\b/.test(p))
  if (at >= 0) ume.problems.splice(at, 1)
  expect((await api(mio.page, 'GET', `/api/artifacts/${id}`)).status).toBe(404)

  // 共有を外すと、チップは「見られない人」、はるかの知らせは消える。
  const list = await api<{ items: { id: string; subject: { type: string; name?: string } }[] }>(
    ume.page,
    'GET',
    `/api/artifacts/${id}/shares`,
  )
  const shareId = list.json.items.find((s) => s.subject.type === 'user')?.id
  expect(shareId).toBeTruthy()
  const meta = await api<{ metaRev: number }>(ume.page, 'GET', `/api/artifacts/${id}`)
  expect((await api(ume.page, 'DELETE', `/api/shares/${shareId}?metaRev=${meta.json.metaRev}`)).status).toBeLessThan(300)
  await ume.page.reload()
  await expect.poll(() => chips(ume.page)).toContain('@見られない人')
  expect(await chips(ume.page)).not.toContain('@はるか')
  await ume.page.getByRole('button', { name: 'コメントの欄を出す' }).click()
  await expect(ume.page.getByRole('complementary').locator('.chip-mention')).toHaveText('@見られない人')
  await shot(ume.page, '5-unshared')
  await expect.poll(() => noticeTypes(haruka.page)).toEqual([])

  for (const side of [ume, haruka, mio]) expect(side.problems).toEqual([])
  for (const side of [ume, haruka, mio]) await side.context.close()
})
