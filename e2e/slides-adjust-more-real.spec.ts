// TJ-5: HTML のスライドの微調整その2（SPEC_slides_ext_v03 の 4.3〜4.5・5.2・10.2 の TJ-5 の行）。本物の Worker・部屋・
// 中身の Worker の枠で（slides-adjust-real.spec.ts と同じ組み立て）。
//   - キーボードだけ（S2 の残り）: 色・文字の大きさ・複製（Ctrl/⌘+D）・消す（Delete）・足す（上の帯のメニュー）・順。
//     どの操作の後も、流れの中の要素に `position: absolute` が増えない（足した要素だけが持つ）。
//   - 一番外に足した四角を「一番後ろへ」しても見えている（地の色の無いデッキ。0 より下の順の知らせが出て、選びが残る）。
//   - 360px の絵と、色の見本・順のボタンの大きさ（24 px 以上）、焦点の輪の濃さ（3 以上）、知らせの文の濃さ（4.5 以上）。
//   - 枠の守り: CSP の違反 0、外への通信 0、画面のエラー 0
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'ume@local.invalid', name: 'うめ' }
// 一番外の入れ物に地の色を付けない（スライドの地の色は body。0 より下の順でも、その後ろには隠れない）。入れ物はスライドの
// 全体を覆う（足した四角と重なるので「一番後ろへ」が押せる。重ならない相手との順は変えない）。
const SRC = '<div style="padding: 64px; min-height: 592px"><h2>Alpha</h2><p>first</p></div>'
const SHOTS = join(process.cwd(), 'test-results', 'tj5-shots')
const absCount = (s: string) => s.match(/position\s*:\s*absolute/g)?.length ?? 0

interface Side {
  context: BrowserContext
  page: Page
  problems: string[]
  outside: string[]
}

async function signIn(browser: Browser, width = 1280, height = 900): Promise<Side> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width, height } })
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
const selBox = (page: Page) => page.getByTestId('slide-adjust-box')
const name = (page: Page) => page.getByTestId('slide-adjust-name')
const say = (page: Page) => page.getByTestId('slide-adjust-say')
const frame = (page: Page) => page.frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')

async function shown(page: Page) {
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
}

/** 試しのデッキを作り、2枚めに HTML のスライドを足して SRC を入れる。 */
async function makeDeck(page: Page): Promise<string> {
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '【試し】要素の色・順・足す',
        slides: [{ layout: 'title', slots: { title: '表紙' } }],
      }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(created.status).toBe(201)
  await openDeck(page, created.json.id)
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  const items = page.getByRole('menuitem')
  await expect(items.last()).toHaveText('HTML')
  await items.last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await shown(page)
  await source(page, 2).fill(SRC)
  await expect(frame(page).locator('body')).toContainText('first', { timeout: 15_000 })
  await shown(page)
  return created.json.id
}

async function openDeck(page: Page, id: string, n = 1) {
  await page.goto(`${CONVERT}/l/${id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, n).click()
}

/** ソースの欄から Shift+Tab で覆いへ（間に調整の板がある）。 */
async function backToLayer(page: Page) {
  await source(page, 2).focus()
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Shift+Tab')
    if (await layer(page).evaluate((el) => el === document.activeElement)) return
  }
  throw new Error('覆いに届かない')
}

/** 箱が来るまで待って、Tab で最初の要素を選ぶ。 */
async function selectFirst(page: Page) {
  await expect
    .poll(async () => {
      await layer(page).focus()
      if ((await layer(page).getAttribute('data-selected')) !== null) await page.keyboard.press('Escape')
      await page.keyboard.press('Tab')
      return selBox(page).count()
    })
    .toBe(1)
}

/** ソースの欄から Shift+Tab で、板の `testId` の部品まで戻る（キーボードだけ）。 */
async function focusInPanel(page: Page, testId: string) {
  await source(page, 2).focus()
  const target = page.getByTestId(testId)
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Shift+Tab')
    if (await target.evaluate((el) => el === document.activeElement)) return
  }
  throw new Error(`板の ${testId} に届かない`)
}

/** 上の帯の「要素を足す」を開いて、`kind` を選ぶ（キーボードだけ。矢印は、焦点が項目に来てから押す）。 */
async function addByKeys(page: Page, kind: string) {
  const order = ['text', 'rect', 'circle', 'hline', 'vline', 'image', 'chart']
  const trigger = page.getByTestId('slides-html-add')
  await expect(trigger).toBeEnabled()
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(page.getByTestId('slides-html-add-text')).toBeFocused()
  for (let i = 1; i <= order.indexOf(kind); i++) {
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId(`slides-html-add-${order[i]}`)).toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toHaveCount(0)
}

function check(side: Side) {
  expect(side.problems).toEqual([])
  expect(side.outside).toEqual([])
}

/** 画面の点の、小さな四角の絵（色が変わったかを比べる）。 */
async function spot(page: Page, x: number, y: number) {
  const b = await layer(page).boundingBox()
  if (!b) throw new Error('no layer')
  const s = b.width / 1280
  return page.screenshot({ clip: { x: b.x + x * s - 4, y: b.y + y * s - 4, width: 8, height: 8 } })
}

test('キーボードだけで、色・文字の大きさ・複製・消す・足す・順ができ、流れの中の要素に absolute を書かない（S2 の残り）', async ({
  browser,
}) => {
  test.setTimeout(240_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page)
  const abs = async () => absCount(await source(page, 2).inputValue())

  await backToLayer(page)
  await selectFirst(page)
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('見出し「Alpha」')
  const h2 = frame(page).locator('h2')
  const color0 = await h2.evaluate((el) => getComputedStyle(el).color)

  // 色: テーマの色の見本を Enter で（既定のテーマの accent は文字の色と同じなので、muted を使う）。
  await focusInPanel(page, 'slide-adjust-swatch-color-muted')
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue(/<h2 style="color: var\(--bp-muted\);">Alpha<\/h2>/)
  await expect.poll(() => h2.evaluate((el) => getComputedStyle(el).color)).not.toBe(color0)
  await expect(name(page)).toHaveText('見出し「Alpha」')
  expect(await abs()).toBe(0)

  // 色の番号。
  await focusInPanel(page, 'slide-adjust-hex-background-color')
  await page.keyboard.type('#ffeeaa')
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue(/background-color: #ffeeaa;/)
  await expect.poll(() => h2.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 238, 170)')

  // 文字の大きさ。
  await focusInPanel(page, 'slide-adjust-font-size')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('48')
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue(/font-size: 48px;/)
  await expect.poll(() => h2.evaluate((el) => getComputedStyle(el).fontSize)).toBe('48px')
  expect(await abs()).toBe(0)

  // 複製（Ctrl/⌘+D）: 写しが選ばれる。消す（Delete）で戻る。
  await backToLayer(page)
  await expect(selBox(page)).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+d')
  await expect.poll(async () => (await source(page, 2).inputValue()).match(/<h2/g)?.length).toBe(2)
  await expect(say(page)).toContainText('複製しました')
  await expect(frame(page).locator('h2')).toHaveCount(2)
  await expect(selBox(page)).toHaveAttribute('data-el', '2')
  expect(await abs()).toBe(0)
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await source(page, 2).inputValue()).match(/<h2/g)?.length).toBe(1)
  await expect(frame(page).locator('h2')).toHaveCount(1)
  expect(await abs()).toBe(0)

  // 順（流れの中の段落を、見出しに重ねてから前へ）: position は relative だけ。
  await selectFirst(page)
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('見出し「Alpha」')
  await page.keyboard.press('Tab')
  await expect(name(page)).toHaveText('段落「first」')
  await page.keyboard.press('ControlOrMeta+]')
  await expect(say(page)).toContainText('もう端にあります')
  expect(await abs()).toBe(0)

  // 足す（上の帯のメニュー: 四角）。足した要素だけが absolute を持ち、選ばれる。
  const before = await source(page, 2).inputValue()
  await addByKeys(page, 'rect')
  await expect.poll(abs).toBe(1)
  await expect(source(page, 2)).toHaveValue(
    new RegExp(`^${before.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n<div style="position: absolute; left: 520px;`),
  )
  await expect(name(page)).toHaveText(/^箱/)
  await expect(layer(page)).toBeFocused()

  // 取り消しで、足す前へ。
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue(before)
  check(owner)
  await owner.context.close()
})

test('一番外に足した四角を「一番後ろへ」しても見えている。0 より下の順の知らせが出て、選びが残り、取り消しで戻る', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page)
  const plain = await spot(page, 640, 360)

  await addByKeys(page, 'rect')
  await expect(frame(page).locator('div[style*="left: 520px"]')).toHaveCount(1)
  const added = await source(page, 2).inputValue()
  await page.keyboard.press('Escape')
  await expect(selBox(page)).toHaveCount(0)
  await expect.poll(async () => (await spot(page, 640, 360)).equals(plain)).toBe(false)
  const front = await spot(page, 640, 360)

  // 四角を選び直して「一番後ろへ」（相手は一番外の入れ物。地の色が無い）。
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab')
    if ((await name(page).textContent()) === '箱') break
  }
  await expect(name(page)).toHaveText('箱')
  await focusInPanel(page, 'slide-adjust-order-back')
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue(/left: 520px;[^"]*z-index: -1;/)
  // absolute の要素には relative を足さない。
  expect(absCount(await source(page, 2).inputValue())).toBe(1)
  expect((await source(page, 2).inputValue()).includes('position: relative')).toBe(false)
  await expect(page.getByTestId('slide-adjust-behind')).toContainText('隠れることがあります')
  await expect(page.getByTestId('slide-adjust-panel-note')).toContainText('順の指定を消す')
  await expect(name(page)).toHaveText('箱')
  await expect
    .poll(() =>
      frame(page)
        .locator('div[style*="left: 520px"]')
        .evaluate((el) => getComputedStyle(el).zIndex),
    )
    .toBe('-1')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  await expect(selBox(page)).toHaveCount(0)
  await expect.poll(async () => (await spot(page, 640, 360)).equals(front)).toBe(true)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue(added)
  check(owner)
  await owner.context.close()
})

test('360px の絵と、色の見本・順のボタンの大きさ、焦点の輪と知らせの文の濃さ（WCAG 2.2）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '絵は Chromium だけ')
  test.setTimeout(180_000)
  mkdirSync(SHOTS, { recursive: true })
  const owner = await signIn(browser)
  const id = await makeDeck(owner.page)
  await owner.context.close()

  const side = await signIn(browser, 360, 780)
  const page = side.page
  await openDeck(page, id, 2)
  await shown(page)
  await selectFirst(page)
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('見出し「Alpha」')
  await focusInPanel(page, 'slide-adjust-swatch-color-accent')
  await page.screenshot({ path: join(SHOTS, '360-panel.png'), fullPage: true })
  const look = await page.evaluate(() => {
    const parse = (c: string) => (c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]).slice(0, 3)
    const lum = (c: string) => {
      const [r, g, b] = parse(c).map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number)
    }
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]
      return (x + 0.05) / (y + 0.05)
    }
    const bgOf = (el: Element | null): string => {
      for (let e = el; e; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor
        if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c
      }
      return 'rgb(255, 255, 255)'
    }
    const sizes = (sel: string) =>
      [...document.querySelectorAll(sel)].map((el) => {
        const r = el.getBoundingClientRect()
        return Math.min(r.width, r.height)
      })
    const focused = document.activeElement as HTMLElement
    const ring = getComputedStyle(focused)
    const legend = document.querySelector('[data-testid="slide-adjust-colors"] legend') as HTMLElement
    return {
      swatches: sizes('.slide-adjust-swatch'),
      buttons: sizes(
        '[data-testid^="slide-adjust-order-"], [data-testid^="slide-adjust-clear-"], [data-testid="slide-adjust-duplicate"], [data-testid="slide-adjust-remove"]',
      ),
      add: sizes('[data-testid="slides-html-add"]'),
      ringWidth: Number.parseFloat(ring.outlineWidth),
      ring: ratio(ring.outlineColor, bgOf(focused.parentElement)),
      legend: ratio(getComputedStyle(legend).color, bgOf(legend)),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
  expect(look.swatches.length).toBe(15)
  for (const s of [...look.swatches, ...look.buttons, ...look.add]) expect(s).toBeGreaterThanOrEqual(24)
  expect(look.buttons.length).toBe(10)
  expect(look.ringWidth).toBeGreaterThanOrEqual(2)
  expect(look.ring).toBeGreaterThanOrEqual(3)
  expect(look.legend).toBeGreaterThanOrEqual(4.5)
  expect(look.overflow).toBeLessThanOrEqual(0)
  check(side)
  await side.context.close()
})
