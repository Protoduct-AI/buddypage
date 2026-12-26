// TG-6: HTML のスライドの文字を、その場で直す（SPEC_slides_ext_v02 4.3、v03 の TG-6）。本物の Worker・部屋・中身の Worker の枠で。
// 3つ目のサーバー（e2e/fixtures/convert-worker.mjs）だけが HTML のスライドを足せる（slides-html-real.spec.ts と同じ）。
// TJ-4 から、覆いは要素を選ぶ・動かす覆い（overlay.tsx）。1回押す・Tab で選び、二度押し・Enter・F2 で文字を直す。
//   - キーボードだけ: ソースの欄から Shift+Tab で覆い → Tab で選ぶ → Enter で直し始める → 打つ → Esc で確定（覆いへ戻る）
//     → Ctrl/⌘+Z で取り消し、Shift を足してやり直し。どれもソースに戻る
//   - 押して直す: 二度押した点の文字を直し始め、外を押すと終わる
//   - ほかの人の直し: 打っている間は描き直さず「ほかの人が直しました」。Esc で描き直し、両方の直しが残る
//   - 枠の守り: CSP の違反 0、外への通信 0、画面のエラー 0
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'ume@local.invalid', name: 'うめ' }
const SRC = '<h1>Hello</h1>\n<p>World</p>'

interface Side {
  context: BrowserContext
  page: Page
  problems: string[]
  outside: string[]
}

async function signIn(browser: Browser): Promise<Side> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  // HTML の欄は既定で隠れる。この回では開いておく（欄を使うテストのため）。
  await context.addInitScript(() => {
    // 子の枠（sandbox、オリジン無し）では localStorage を読めない。上の画面だけで入れる。
    if (window !== window.top) return
    localStorage.setItem('bp.slides.showSource', '1')
  })
  const page = await context.newPage()
  const problems: string[] = []
  const outside: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    const text = msg.text()
    // CSP の違反は、警告でも数える。
    if (/Content[- ]Security[- ]Policy|Content-Security-Policy/i.test(text)) problems.push(text)
    if (msg.type() !== 'error' || /status of (403|404|409)\b/.test(text)) return
    if (/downloadable font: download failed .* status=2152398850 /.test(text)) return
    problems.push(text)
  })
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') outside.push(req.url())
  })
  await page.goto(
    `${CONVERT}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems, outside }
}

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const source = (page: Page, n: number) => page.getByRole('textbox', { name: `スライド ${n} の HTML` })
const stageView = (page: Page) => page.getByTestId('slides-html-stage').getByTestId('slide-html')
const layer = (page: Page) => page.getByTestId('slide-adjust')
const frameText = (page: Page) =>
  page.frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe').locator('body')

async function addHtml(page: Page) {
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  const items = page.getByRole('menuitem')
  await expect(items.last()).toHaveText('HTML')
  await items.last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

async function shown(page: Page) {
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
}

/** 箱が来るまで待って、最初の要素（見出し）を Tab で選ぶ（描いた後の layout）。 */
async function boxesReady(page: Page) {
  await expect(layer(page)).toBeVisible()
  await expect
    .poll(async () => {
      await layer(page).focus()
      if ((await layer(page).getAttribute('data-selected')) !== null) await page.keyboard.press('Escape')
      await page.keyboard.press('Tab')
      return page.getByTestId('slide-adjust-box').count()
    })
    .toBe(1)
  await expect(layer(page)).toBeFocused()
}

/** ソースの欄から Shift+Tab で覆いへ（間に調整の板がある）。 */
async function backToLayer(page: Page, n: number) {
  await source(page, n).focus()
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab')
    if (await layer(page).evaluate((el) => el === document.activeElement)) return
  }
  throw new Error('覆いに届かない')
}

test('キーボードだけで、文字をその場で直して確定・取り消し・やり直しができ、ソースに戻る', async ({ browser }) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '【試し】その場で直す', slides: [{ layout: 'title', slots: { title: '表紙' } }] }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(created.status).toBe(201)
  await page.goto(`${CONVERT}/l/${created.json.id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, 1).click()
  await addHtml(page)
  await shown(page)
  await source(page, 2).fill(SRC)
  await expect(frameText(page)).toContainText('World', { timeout: 15_000 })
  await shown(page)

  // ソースの欄から Shift+Tab で覆いへ（キーボードだけ）。
  await backToLayer(page, 2)
  await expect(layer(page)).toBeFocused()
  await expect(layer(page)).toHaveAttribute('aria-label', /Tab で選び/)

  // Tab で選ぶ（1つめ = 見出し）→ Enter で直し始める → 打つ → Esc で確定。
  await boxesReady(page)
  await page.keyboard.press('Enter')
  await expect(layer(page)).toHaveAttribute('data-editing', 'true')
  await page.keyboard.type('!')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!</h1>\n<p>World</p>')
  await page.keyboard.press('Escape')
  await expect(layer(page)).not.toHaveAttribute('data-editing', 'true')
  await expect(layer(page)).toBeFocused()
  await expect(frameText(page)).toContainText('Hello!')

  // 次の要素（本文）へ Tab で動いて直す。
  await boxesReady(page)
  await page.keyboard.press('Tab')
  await page.keyboard.press('F2')
  await expect(layer(page)).toHaveAttribute('data-editing', 'true')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('D!')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!</h1>\n<p>WorlD!</p>')
  await page.keyboard.press('Escape')
  await expect(layer(page)).toBeFocused()

  // 取り消し（覆いのキー）: その場の直しだけを、新しい方から戻す。描き直す。
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!</h1>\n<p>World</p>')
  await expect(frameText(page)).toContainText('World')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue(SRC)
  await expect(frameText(page)).not.toContainText('Hello!')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!</h1>\n<p>World</p>')

  // 直している間の取り消し（枠の中のキー）: 枠は戻さず本体が戻して描き直す。
  await boxesReady(page)
  await page.keyboard.press('Enter')
  await page.keyboard.type('?')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!?</h1>\n<p>World</p>')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue('<h1>Hello!</h1>\n<p>World</p>')
  await expect(layer(page)).not.toHaveAttribute('data-editing', 'true')

  // Esc は選びを外し、何も選んでいなければ、覆いから並びへ出る。
  await layer(page).focus()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('slide-adjust-box')).toHaveCount(0)
  await expect(layer(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(layer(page)).not.toBeFocused()
  await expect(option(page, 2)).toBeFocused()

  // 押して直す: 本文の上を二度押すと、その要素を直し始める。外（ソースの欄）を押すと終わる。
  const box = await layer(page).boundingBox()
  if (!box) throw new Error('no layer')
  // 本文の箱（スライドの座標。枠の中で測る）を、覆いの上の点に直す（枠は変形で縮めている）。
  const r = await frameText(page)
    .getByText('World')
    .evaluate((el) => {
      const b = el.getBoundingClientRect()
      return { x: b.x, y: b.y, h: b.height }
    })
  const s = box.width / 1280
  await page.mouse.click(box.x + (r.x + 30) * s, box.y + (r.y + r.h / 2) * s)
  await expect(page.getByTestId('slide-adjust-name')).toContainText('段落')
  await page.mouse.dblclick(box.x + (r.x + 30) * s, box.y + (r.y + r.h / 2) * s)
  await expect(layer(page)).toHaveAttribute('data-editing', 'true')
  await page.keyboard.type('s')
  await expect(source(page, 2)).toHaveValue(/<p>[^<]*s[^<]*<\/p>/)
  await source(page, 2).click()
  await expect(layer(page)).not.toHaveAttribute('data-editing', 'true')
  const afterClick = await source(page, 2).inputValue()
  expect(afterClick).toContain('<h1>Hello!</h1>')
  expect(afterClick.match(/<p>([^<]*)<\/p>/)?.[1]?.replace('s', '')).toBe('World')

  // ほかの人の直し: 打っている間は描き直さず、印を出す。Esc で描き直し、両方の直しが残る。
  const other = await signIn(browser)
  await other.page.goto(`${CONVERT}/l/${created.json.id}`)
  await expect(rail(other.page)).toBeVisible({ timeout: 20_000 })
  await option(other.page, 2).click()
  await expect(source(other.page, 2)).toHaveValue(afterClick)

  await layer(page).focus()
  await boxesReady(page)
  await page.keyboard.press('Enter')
  await expect(layer(page)).toHaveAttribute('data-editing', 'true')
  await page.keyboard.type('A')
  await expect(source(other.page, 2)).toHaveValue(afterClick.replace('Hello!', 'Hello!A'))
  await source(other.page, 2).press('ControlOrMeta+End')
  await other.page.keyboard.type('\n<p>Other</p>')
  await expect(page.getByTestId('slide-html-inplace-others')).toHaveText('ほかの人が直しました')
  // 打ち続けても、枠は描き直さない（打った文字は残り、相手の行はまだ出ない）。
  await page.keyboard.type('B')
  await expect(source(page, 2)).toHaveValue(`${afterClick.replace('Hello!', 'Hello!AB')}\n<p>Other</p>`)
  await expect(frameText(page)).not.toContainText('Other')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('slide-html-inplace-others')).toHaveCount(0)
  await expect(frameText(page)).toContainText('Other')
  await expect(frameText(page)).toContainText('Hello!AB')
  await expect(source(other.page, 2)).toHaveValue(`${afterClick.replace('Hello!', 'Hello!AB')}\n<p>Other</p>`)

  expect(owner.problems).toEqual([])
  expect(owner.outside).toEqual([])
  expect(other.problems).toEqual([])
  expect(other.outside).toEqual([])
  await other.context.close()
  await owner.context.close()
})
