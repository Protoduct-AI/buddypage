// TJ-4: HTML のスライドの要素を、画面で選ぶ・動かす・大きさを変える（SPEC_slides_ext_v03 の 4.1〜4.3・5.2・10.2）。
// 本物の Worker・部屋・中身の Worker の枠で（slides-inplace-real.spec.ts と同じ 3つ目のサーバー）。
//   - キーボードだけ（S2 の前半）: Shift+Tab で覆い → Tab で選ぶ → Enter で子へ → 矢印で動かす → Alt+矢印で幅 → Shift+Enter で親
//     → 取り消し。続けて押したキーは 300ms 静かになってから1回だけ書く。読み上げの文。
//   - 書き戻し1: 80px 引いたら 80px（途中の動きが積み上がらない）。flex の横並びの子の幅は `flex: none` で、入れた数になる。
//     「親を選ぶ」でカードまで上がれる。`position: absolute` は書かない。
//   - 2つの画面で同時に動かす: 両方の書き戻しがソースに残る。
//   - 360〜1920px の絵（動かす前後）。札の濃さ・焦点の輪・取っ手の大きさ（WCAG 2.2）。
//   - 枠の守り: CSP の違反 0、外への通信 0、画面のエラー 0
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'ume@local.invalid', name: 'うめ' }
const SRC = [
  '<div style="display: flex; gap: 24px; padding: 64px">',
  '<div style="padding: 24px; border: 2px solid #333"><h2>Alpha</h2><p>first</p></div>',
  '<div style="padding: 24px; border: 2px solid #333"><h2>Beta</h2><p>second</p></div>',
  '</div>',
].join('\n')
const SHOTS = join(process.cwd(), 'test-results', 'tj4-shots')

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

/** ソースの開きタグの `style`（n 番めの div）。 */
async function divStyle(page: Page, n: number): Promise<string> {
  const src = await source(page, 2).inputValue()
  return [...src.matchAll(/<div style="([^"]*)"/g)][n]?.[1] ?? ''
}

async function shown(page: Page) {
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
}

/** 試しのデッキを作り、2枚めに HTML のスライドを足して SRC を入れる。 */
async function makeDeck(page: Page): Promise<string> {
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '【試し】要素を動かす', slides: [{ layout: 'title', slots: { title: '表紙' } }] }),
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
  await expect(frame(page).locator('body')).toContainText('second', { timeout: 15_000 })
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
  for (let i = 0; i < 10; i++) {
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

/** 枠の中の要素の見えている箱（スライドの座標）。 */
/** 枠の中の要素の箱。描き直しの途中（新しい文書がまだ並べていない: 箱が 0）は、並ぶまで待つ。 */
async function rectIn(page: Page, selector: string, nth = 0) {
  const read = () =>
    frame(page)
      .locator(selector)
      .nth(nth)
      .evaluate((el) => {
        const b = el.getBoundingClientRect()
        return { x: b.x, y: b.y, w: b.width, h: b.height }
      })
  let r = await read()
  for (let i = 0; i < 50 && r.w === 0 && r.h === 0; i++) {
    await page.waitForTimeout(100)
    r = await read()
  }
  return r
}

/** 箱の上の余白の点（取っ手の当たる所の外。押すと箱そのもの）。 */
const inPadding = (r: { x: number; y: number; w: number }) => ({ x: r.x + r.w / 4, y: r.y + 14 })

/** スライドの座標を、画面の座標に直す。 */
async function toScreen(page: Page, x: number, y: number) {
  const b = await layer(page).boundingBox()
  if (!b) throw new Error('no layer')
  const s = b.width / 1280
  return { x: b.x + x * s, y: b.y + y * s, s }
}

/** 押して、`steps` 回に分けて (dx, dy)（スライドの座標）引いて離す。 */
async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number, steps = 10) {
  const a = await toScreen(page, from.x, from.y)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  for (let i = 1; i <= steps; i++) await page.mouse.move(a.x + (dx * a.s * i) / steps, a.y + (dy * a.s * i) / steps)
  await page.mouse.up()
}

/** インラインの `translate` の2つの数（無ければ [0, 0]）。 */
function translateOf(style: string): [number, number] {
  const m = style.match(/translate: (-?[\d.]+)px (-?[\d.]+)px/)
  return m ? [Number(m[1]), Number(m[2])] : [0, 0]
}
const near = (a: [number, number], b: [number, number], tol: number) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol

function check(side: Side) {
  expect(side.problems).toEqual([])
  expect(side.outside).toEqual([])
}

test('キーボードだけで、選ぶ・子へ・動かす・幅・親へ・取り消しができ、続けたキーは1回で書く（S2 の前半）', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page)

  await backToLayer(page)
  await expect(layer(page)).toHaveAttribute('aria-label', /Tab で選び/)
  await selectFirst(page)
  await expect(name(page)).toHaveText('箱「Alpha first Beta second」')
  await expect(say(page)).toContainText('箱「Alpha first Beta second」を選びました。X 0、Y 0、幅 1280')

  // Enter で最初の子（カード）へ。文字を直さない（中に直の文字が無い）。
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('箱「Alpha first」')
  await expect(layer(page)).not.toHaveAttribute('data-editing', 'true')

  // Shift+→ を2回、↓ を1回。300ms 静かになってから1回だけ書く（途中ではソースは変わらない）。
  const before = await source(page, 2).inputValue()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('ArrowDown')
  expect(await source(page, 2).inputValue()).toBe(before)
  await expect.poll(() => divStyle(page, 1)).toBe('padding: 24px; border: 2px solid #333; translate: 20px 1px;')
  await expect(say(page)).toHaveText('箱「Alpha first」、X 84、Y 65')
  await expect
    .poll(() =>
      frame(page)
        .locator('div > div')
        .first()
        .evaluate((el) => getComputedStyle(el).translate),
    )
    .toBe('20px 1px')

  // Alt+Shift+→ で幅を 10px 広げる。flex の横並びの子なので flex: none も書く。
  const w0 = (await rectIn(page, 'div > div')).w
  await page.keyboard.press('Alt+Shift+ArrowRight')
  await expect.poll(() => divStyle(page, 1)).toContain(`width: ${Math.round(w0 + 10)}px`)
  const style = await divStyle(page, 1)
  expect(style).toContain('box-sizing: border-box')
  expect(style).toContain('flex: none')
  expect(style).not.toContain('position')

  // Shift+Enter で親、Tab で次（親の中の最初の子 = カード）。Esc で選びを外し、もう一度で並びへ。
  await page.keyboard.press('Shift+Enter')
  await expect(name(page)).toHaveText('箱「Alpha first Beta second」')
  await page.keyboard.press('Tab')
  await expect(name(page)).toHaveText('箱「Alpha first」')

  // 取り消し: 新しい方から1回ずつ。
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => divStyle(page, 1)).toBe('padding: 24px; border: 2px solid #333; translate: 20px 1px;')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue(SRC)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(() => divStyle(page, 1)).toContain('translate: 20px 1px')

  await layer(page).focus()
  await page.keyboard.press('Escape')
  await expect(selBox(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(option(page, 2)).toBeFocused()
  check(owner)
  await owner.context.close()
})

test('80px 引いたら 80px、flex の子の幅は flex: none で入れた数、「親を選ぶ」でカードへ（書き戻し1）', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page)

  // 見出しを1回押すと、一番深い要素（見出し）を選ぶ。「親を選ぶ」でカードへ。
  const h2 = await rectIn(page, 'h2')
  const p = await toScreen(page, h2.x + 10, h2.y + h2.h / 2)
  await page.mouse.click(p.x, p.y)
  await expect(name(page)).toHaveText('見出し「Alpha」')
  await page.getByTestId('slide-adjust-parent').click()
  await expect(name(page)).toHaveText('箱「Alpha first」')
  await expect(page.getByTestId('slide-adjust-current')).toHaveText('箱「Alpha first」')

  // カードを 10 回に分けて 80px 引く → 80px（途中の動きを足さない。足せば 80 の何倍にもなる）。
  // 引いた量は画面の px で、スライドの 1px より粗い（倍率 s なら 1/s）。その幅までの差は許す。
  const card = await rectIn(page, 'div > div')
  const { s } = await toScreen(page, 0, 0)
  const step = 1 / s + 1
  await drag(page, inPadding(card), 80, 0)
  await expect.poll(async () => near(translateOf(await divStyle(page, 1)), [80, 0], step)).toBe(true)
  const first = translateOf(await divStyle(page, 1))
  expect(await divStyle(page, 1)).toBe(`padding: 24px; border: 2px solid #333; translate: ${first[0]}px ${first[1]}px;`)
  await expect.poll(async () => (await rectIn(page, 'div > div')).x).toBeCloseTo(card.x + first[0], 0)
  // もう一度 80px → 160px（今の値から）。
  await drag(page, inPadding({ ...card, x: card.x + first[0] }), 80, 0)
  await expect.poll(async () => near(translateOf(await divStyle(page, 1)), [160, 0], 2 * step)).toBe(true)

  // 右の取っ手を 40px 引く: 幅 ≒ 元の幅 + 40、flex: none。枠の中の幅は、書いた数と同じ。
  // 取っ手は覆いの箱の上（描き直しの後、枠の箱と同じ所に来るのを待つ）。
  // 描き直しの後、覆いの箱が枠の箱と同じ所に来るまで、箱もその都度読み直す。
  let now = { x: 0, y: 0, w: 0, h: 0 }
  const e = page.getByTestId('resize-handle-e')
  await expect
    .poll(async () => {
      now = await rectIn(page, 'div > div')
      const b = await e.boundingBox()
      const at = await toScreen(page, now.x + now.w, now.y + now.h / 2)
      return b ? Math.hypot(b.x + b.width / 2 - at.x, b.y + b.height / 2 - at.y) < 2 : false
    })
    .toBe(true)
  await drag(page, { x: now.x + now.w, y: now.y + now.h / 2 }, 40, 0, 4)
  await expect.poll(async () => /width: /.test(await divStyle(page, 1))).toBe(true)
  const style = await divStyle(page, 1)
  const wrote = Number(style.match(/width: ([\d.]+)px/)?.[1])
  expect(Math.abs(wrote - (now.w + 40))).toBeLessThanOrEqual(step)
  expect(style).toContain('flex: none')
  expect(style).toContain('box-sizing: border-box')
  expect(style).not.toContain('position')
  await expect.poll(async () => (await rectIn(page, 'div > div')).w).toBeCloseTo(wrote, 0)

  // 板の数字の欄: Y に (今の y + 30) を入れて Enter → その位置へ。横は変わらない。
  const before = await rectIn(page, 'div > div')
  const tx = translateOf(await divStyle(page, 1))[0]
  // 数字の欄は畳んである（引きずりが主）。開いてから入れる。
  await page.getByTestId('slide-adjust-numbers').locator('summary').click()
  await page.getByTestId('slide-adjust-y').fill(String(Math.round(before.y) + 30))
  await page.getByTestId('slide-adjust-y').press('Enter')
  await expect
    .poll(async () => Math.abs((await rectIn(page, 'div > div')).y - (Math.round(before.y) + 30)))
    .toBeLessThan(0.6)
  expect(translateOf(await divStyle(page, 1))[0]).toBe(tx)

  // 揃え: 左に揃える → カードの左が 0。
  await page.getByTestId('slide-adjust-align-left').click()
  await expect.poll(async () => Math.round((await rectIn(page, 'div > div')).x)).toBe(0)
  check(owner)
  await owner.context.close()
})

test('2つの画面で同時に別の要素を動かすと、両方がソースに残る', async ({ browser }) => {
  test.setTimeout(180_000)
  const a = await signIn(browser)
  const id = await makeDeck(a.page)
  const b = await signIn(browser)
  await openDeck(b.page, id, 2)
  await expect(source(b.page, 2)).toHaveValue(SRC)
  await shown(b.page)

  // a はキーボードでカード、b は押して 2 つめの箱を、ほぼ同時に動かす。
  await selectFirst(a.page)
  await a.page.keyboard.press('Enter')
  await expect(name(a.page)).toHaveText('箱「Alpha first」')
  const beta = await rectIn(b.page, 'div > div', 1)
  await Promise.all([
    (async () => {
      for (let i = 0; i < 4; i++) await a.page.keyboard.press('Shift+ArrowDown')
    })(),
    (async () => {
      const p = inPadding(beta)
      const at = await toScreen(b.page, p.x, p.y)
      await b.page.mouse.click(at.x, at.y)
      await expect(name(b.page)).toHaveText('箱「Beta second」')
      await drag(b.page, p, 0, 50)
    })(),
  ])
  // 引いた量は画面の px の粗さ（1/s）まで違ってよい。両方の画面で、両方の直しが残る。
  const { s } = await toScreen(b.page, 0, 0)
  for (const side of [a, b]) {
    await expect.poll(() => divStyle(side.page, 1)).toContain('translate: 0px 40px;')
    await expect.poll(async () => near(translateOf(await divStyle(side.page, 2)), [0, 50], 1 / s + 1)).toBe(true)
  }
  expect(await divStyle(a.page, 2)).toBe(await divStyle(b.page, 2))
  check(a)
  check(b)
  await b.context.close()
  await a.context.close()
})

test('360〜1920px の絵（動かす前後）と、札の濃さ・焦点の輪・取っ手の大きさ（WCAG 2.2）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '絵は Chromium だけ')
  test.setTimeout(240_000)
  mkdirSync(SHOTS, { recursive: true })
  const owner = await signIn(browser)
  const id = await makeDeck(owner.page)
  // 持ち主の画面を開いたままにして、各幅の直しと取り消しが部屋へ届いたのを見てから閉じる（届く前に閉じると、次の幅が古いソースで始まる）。

  for (const [w, h] of [
    [360, 780],
    [768, 1024],
    [1280, 800],
    [1920, 1080],
  ] as const) {
    const side = await signIn(browser, w, h)
    const page = side.page
    await openDeck(page, id, 2)
    await shown(page)
    await expect(source(page, 2)).toHaveValue(SRC)
    await selectFirst(page)
    await page.keyboard.press('Enter')
    await expect(name(page)).toHaveText('箱「Alpha first」')
    await page.screenshot({ path: join(SHOTS, `${w}-before.png`), fullPage: true })
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(() => divStyle(page, 1)).toContain('translate:')
    await page.screenshot({ path: join(SHOTS, `${w}-after.png`), fullPage: true })
    await expect.poll(() => divStyle(owner.page, 1)).toContain('translate:')
    // 戻す（次の幅で同じ形から）。
    await expect(layer(page)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(source(page, 2)).toHaveValue(SRC)
    await expect(source(owner.page, 2)).toHaveValue(SRC)

    if (w === 1280) {
      const look = await page.evaluate(() => {
        const parse = (c: string) => {
          const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]
          return m.slice(0, 3)
        }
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
        const tag = document.querySelector('.slide-adjust-tag') as HTMLElement
        const t = getComputedStyle(tag)
        const box = getComputedStyle(document.querySelector('.slide-adjust-box') as HTMLElement)
        const layerEl = document.querySelector('[data-testid="slide-adjust"]') as HTMLElement
        const ring = getComputedStyle(layerEl)
        const paper = getComputedStyle(document.body).backgroundColor
        const handles = [...document.querySelectorAll('[data-handle]')].map((el) => el.getBoundingClientRect())
        const parent = document.querySelector('[data-testid="slide-adjust-parent"]')?.getBoundingClientRect()
        return {
          tag: ratio(t.color, t.backgroundColor),
          boxLine: ratio(box.outlineColor, paper),
          boxWidth: Number.parseFloat(box.outlineWidth),
          ringStyle: ring.outlineStyle,
          ringWidth: Number.parseFloat(ring.outlineWidth),
          ring: ratio(ring.outlineColor, paper),
          handles: handles.map((r) => Math.min(r.width, r.height)),
          parent: parent ? Math.min(parent.width, parent.height) : 0,
        }
      })
      expect(look.tag).toBeGreaterThanOrEqual(4.5)
      expect(look.boxLine).toBeGreaterThanOrEqual(3)
      expect(look.boxWidth).toBeGreaterThanOrEqual(2)
      expect(look.ringStyle).toBe('solid')
      expect(look.ringWidth).toBeGreaterThanOrEqual(2)
      expect(look.ring).toBeGreaterThanOrEqual(3)
      expect(look.handles).toHaveLength(8)
      for (const s of look.handles) expect(s).toBeGreaterThanOrEqual(24)
      expect(look.parent).toBeGreaterThanOrEqual(24)
    }
    check(side)
    await side.context.close()
  }
  check(owner)
  await owner.context.close()
})
