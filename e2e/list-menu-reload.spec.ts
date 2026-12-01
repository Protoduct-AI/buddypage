import { expect, type Page, type Route, test } from '@playwright/test'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 一覧のカードのメニューが、開いている間に一覧が読み直されても、閉じない・押せる（T2b-4 の R21。SPEC v06 3a 章）。
// 前は、`e2e/t1-11-real.spec.ts` の「複製する」が時々 30 秒で切れていた（探す欄を空にした後の読み直しで、開いた
// メニューの行ごと作り直されていた）。ここでは、CPU を4倍に重くし、メニューを開いた直後に読み直しを起こして、
// 「複製する」を 30 回押す。1回でも押せなければ落ちる。待ちを長くしたり、やり直したりはしない（押すのは1回だけ、
// 決まりの待ち 5 秒）。
//
// 読み直しは2つの形を交互に起こす:
// (a) 同じ条件の読み直し: 1つ前の「複製する」の後の読み直しの答えを止めておき、メニューを開いてから答えを返す。
// (b) 条件が変わる読み直し: メニューを開いたまま、探す欄の値を（焦点を動かさずに）変える。少し後に読み直しが出る
//     ので、その答えを止めておき、メニューが開いているのを確かめてから返す。
// 一覧（すべて）・フォルダの中・共有されたもの、の3つの画面で同じことをする。ごみ箱の画面にはこの形のメニューが無い
// （行のボタンだけ。読み直しは、読めなかった後の「もう一度」だけ）ので、ここでは見ない。

test.use({ locale: 'ja-JP' })

const ROUNDS = 30

/** 一覧の読み直し（GET /api/artifacts）の答えを、止めたり返したりする。 */
async function gateList(page: Page) {
  let closed = false
  const held: Route[] = []
  await page.route(
    (url) => url.pathname === '/api/artifacts',
    async (route) => {
      if (route.request().method() !== 'GET' || !closed) return route.fallback()
      held.push(route)
    },
  )
  return {
    close: () => {
      closed = true
    },
    held: () => held.length,
    open: async () => {
      closed = false
      for (const route of held.splice(0)) await route.fallback()
    },
  }
}

/** 探す欄の値を、焦点を動かさずに変える（React の onChange が動く形で）。 */
async function setSearchQuietly(page: Page, value: string) {
  await page.evaluate((next) => {
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')
    if (!input) throw new Error('no search box')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, next)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
}

/** 描き直しが終わるまで（2回の描画）。 */
const frames = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

const SCREENS = [
  { name: 'すべて', path: '/', tab: null, id: 'd-quote', title: '見積もりの下書き', query: '見積' },
  {
    name: 'フォルダ',
    path: '/?folder=f-sample',
    tab: null,
    id: 'd-report',
    title: '在庫しらべの報告（11月）',
    query: '報告',
  },
  {
    name: '共有されたもの',
    path: '/',
    tab: '共有されたもの',
    id: 'd-meeting',
    title: '打ち合わせの記録 11月20日',
    query: '打ち合わせ',
  },
] as const

for (const screen of SCREENS) {
  test(`R21 (${screen.name}): the card menu stays open and "複製する" works ${ROUNDS} of ${ROUNDS} times while the list reloads, with the CPU 4x slower`, async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const store = await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
    const gate = await gateList(page)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })

    await page.goto(screen.path)
    if (screen.tab) await page.getByRole('tab', { name: screen.tab }).click()
    const card = page.locator('article', { has: page.locator(`a[href$="/d/${screen.id}"]`) })
    await expect(card).toBeVisible()
    const trigger = card.getByRole('button', { name: `${screen.title} のメニュー` })
    const menu = page.getByRole('menu')
    const duplicate = page.getByRole('menuitem', { name: '複製する' })
    const copies = () =>
      store.calls.filter((c) => c.method === 'POST' && c.path === `/api/artifacts/${screen.id}/duplicate`).length
    const listDone = () =>
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/artifacts' && r.request().method() === 'GET')

    const failed: number[] = []
    let searched = false
    for (let round = 0; round < ROUNDS; round++) {
      gate.close()
      if (round % 2 === 0) {
        // (a) 1つ前の複製の後の読み直しを止めておく。
        const prior = copies()
        await trigger.click()
        await duplicate.click()
        await expect.poll(copies).toBe(prior + 1)
      }
      // メニューを開く（読み直しの答えは、まだ返さない）。
      const before = copies()
      await trigger.click()
      await expect(menu).toBeVisible()
      if (round % 2 === 1) {
        // (b) 開いたまま、条件を変える（探す欄が入ってから少し後に、読み直しが出る）。
        searched = !searched
        await setSearchQuietly(page, searched ? screen.query : '')
      }
      await expect.poll(gate.held).toBeGreaterThan(0)
      try {
        // 読み直しが出た後も、メニューは開いたまま。答えを返し、描き直させてから押す。
        await expect(menu).toBeVisible({ timeout: 1_000 })
        const done = listDone()
        await gate.open()
        await done
        await frames(page)
        await duplicate.click({ timeout: 5_000 })
        await expect.poll(copies, { timeout: 5_000 }).toBe(before + 1)
      } catch {
        failed.push(round + 1)
        await gate.open()
        if (await menu.isVisible()) await page.keyboard.press('Escape')
      }
      await expect(menu).toBeHidden()
      // 次の回の前に、止めていない読み直し（押した後のもの）が終わるのを待つ。
      await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'false')
      await expect(card).toBeVisible()
    }
    console.log(
      `R21 ${screen.name}: ${ROUNDS - failed.length}/${ROUNDS} (failed rounds: ${failed.join(', ') || 'none'})`,
    )
    expect(failed).toEqual([])
  })
}
