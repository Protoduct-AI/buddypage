// TJ-12: 型のスライドをやめた後（スライドの決まりの版 5）の直す画面。手元の本物の Worker（e2e/fixtures/convert-worker.mjs）で、
// 型のデッキの部屋だけを版 5 にして開く（部屋が開くときに HTML に移す。本番と同じ道）。本番の行き先は 4 のまま。
//   1. 型のデッキが、直せる HTML のスライドで開く。移したことの知らせは 1度だけ（読み直すと出ない）
//   2. 型を選ぶ所が無い（型のメニュー・足すメニューの型・HTML のひな形が無く、見本だけ）。見本を足せる
//   3. 幅 360 の絵（知らせつき）と、知らせの文字・閉じるボタンの焦点の輪のコントラスト（WCAG 2.2: 文字 4.5、輪 3）
// 変えられなかったデッキ（読むだけ）は、型の決まりの中では作れないので、単体のテスト（slides/html-only.test.tsx）で見る。
//   回し方: `E2E_PORT_SHIFT=<数> bun run test:browser -- e2e/slides-html-only-real.spec.ts --project chromium`
import { mkdirSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'kaede@local.invalid', name: 'かえで' }
const SHOTS = process.env.TJ12_SHOTS ?? 'test-results/tj12'

async function signIn(browser: Browser, width: number) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width, height: 780 } })
  // HTML の欄は既定で隠れる。この回では開いておく（欄を使うテストのため）。
  await context.addInitScript(() => {
    // 子の枠（sandbox、オリジン無し）では localStorage を読めない。上の画面だけで入れる。
    if (window !== window.top) return
    localStorage.setItem('bp.slides.showSource', '1')
  })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  await page.goto(
    `${CONVERT}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

async function api<T>(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p as string, {
        method: m as string,
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: b === undefined ? undefined : JSON.stringify(b),
      })
      return { status: res.status, json: (await res.json()) as unknown }
    },
    [method, path, body] as const,
  ) as Promise<{ status: number; json: T }>
}

async function setRules(page: Page, id: string, v: 4 | 5) {
  const set = await page.request.post(`${CONVERT}/__fixture/slides/${id}?v=${v}`)
  expect(set.status()).toBe(200)
  const restart = await page.request.post(`${CONVERT}/__fixture/restart/${id}`)
  expect(restart.status()).toBe(200)
  await page.waitForTimeout(300)
}

/** 型のデッキ（表紙・題と本文、ノートつき）を作り、部屋を版 5 にする。 */
async function layoutDeckOnRules5(page: Page): Promise<string> {
  const created = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'TJ-12 型のデッキ',
    slides: [
      { layout: 'title', slots: { title: '四半期の報告', subtitle: '2026 年 12 月' } },
      { layout: 'content', slots: { title: '振り返り', body: '- 売上は 2 割増\n- 新しい客が 30 社' } },
    ],
  })
  expect(created.status, JSON.stringify(created.json)).toBe(201)
  const id = created.json.id
  const deck = (await api<{ version: number; slides: { id: string }[] }>(page, 'GET', `/api/slides/${id}`)).json
  const notes = await api(page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck.version,
    ops: [{ op: 'set_notes', slide: deck.slides[1]!.id, markdown: '話す人のメモ' }],
  })
  expect(notes.status, JSON.stringify(notes.json)).toBe(200)
  await setRules(page, id, 5)
  return id
}

/** 文字の色と、その後ろの地の色（透けていれば親をたどる）。WCAG のコントラスト比。 */
async function contrastOf(page: Page, selector: string): Promise<{ text: number; ring: number | null }> {
  return page.evaluate((sel) => {
    const parse = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (!m) return null
      const p = m[1]!
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number)
      return [p[0]!, p[1]!, p[2]!, p[3] ?? 1]
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
    }
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return (x! + 0.05) / (y! + 0.05)
    }
    const bgOf = (start: Element | null): number[] => {
      for (let el = start; el; el = el.parentElement) {
        const c = parse(getComputedStyle(el).backgroundColor)
        if (c && c[3] > 0.5) return c.slice(0, 3)
      }
      return [255, 255, 255]
    }
    const el = document.querySelector(sel) as HTMLElement
    const s = getComputedStyle(el)
    const text = ratio(parse(s.color)!.slice(0, 3), bgOf(el))
    const active = document.activeElement as HTMLElement | null
    let ring: number | null = null
    if (active) {
      const a = getComputedStyle(active)
      const color =
        a.outlineStyle !== 'none' && Number.parseFloat(a.outlineWidth) > 0
          ? parse(a.outlineColor)
          : a.boxShadow !== 'none'
            ? parse(a.boxShadow)
            : null
      // 輪は部品の外側に描くので、部品の親の地と比べる。
      if (color) ring = ratio(color.slice(0, 3), bgOf(active.parentElement))
    }
    return { text, ring }
  }, selector)
}

test('a layout deck opens as editable HTML slides on rules 5; the notice shows once; no layout choice anywhere; 360 px', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  mkdirSync(SHOTS, { recursive: true })
  const { context, page, problems } = await signIn(browser, 360)
  const id = await layoutDeckOnRules5(page)
  await page.goto(`${CONVERT}/l/${id}`)
  const rail = page.getByRole('listbox', { name: 'スライドの並び' })
  await expect(rail.getByRole('option')).toHaveCount(2)
  // 移したので、どちらも HTML のスライド。
  await expect(rail.getByRole('option').nth(0)).toHaveAttribute('aria-label', /^1 枚め、HTML: /)
  await expect(rail.getByRole('option').nth(1)).toHaveAttribute('aria-label', /^2 枚め、HTML: /)
  const notice = page.getByTestId('slides-converted')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('このデッキは、HTML のスライドに変わりました。')
  await expect(page.getByText('読むだけで開いています。')).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/360_converted.png`, fullPage: false })
  // 幅 360 で、横にはみ出さない。
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)

  // 知らせの文字のコントラストと、キーボードで閉じるボタンに来た時の輪。
  await notice.getByRole('button', { name: '閉じる' }).focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(notice.getByRole('button', { name: '閉じる' })).toBeFocused()
  expect(await notice.getByRole('button', { name: '閉じる' }).evaluate((el) => el.matches(':focus-visible'))).toBe(true)
  const look = await contrastOf(page, '[data-testid="slides-converted"] p')
  expect(look.text).toBeGreaterThanOrEqual(4.5)
  expect(look.ring).not.toBeNull()
  expect(look.ring!).toBeGreaterThanOrEqual(3)
  await page.keyboard.press('Enter')
  await expect(notice).toHaveCount(0)

  // 型を選ぶ所が無い: 型のメニューが無く、足すメニューは見本だけ。
  await expect(page.getByRole('button', { name: /^レイアウト/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('足すスライドの見本')).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveCount(11)
  await expect(page.getByTestId('slides-add-html')).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: '題と本文' })).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/360_templates.png`, fullPage: false })
  await page.getByTestId('slides-add-template-kpi').click()
  await expect(rail.getByRole('option')).toHaveCount(3)

  // 移したスライドは、直せる（ソースの欄が読むだけでない）。ノートも残っている。
  // 見本は今のスライド（1枚め）の後ろに入るので、移した「振り返り」は 3 枚め。
  await rail.getByRole('option').nth(2).click()
  const source = page.getByRole('textbox', { name: 'スライド 3 の HTML' })
  await expect(source).toBeVisible()
  await expect(source).toHaveJSProperty('readOnly', false)
  await expect(source).toHaveValue(/振り返り/)
  await expect(page.getByRole('textbox', { name: /ノート/ }).first()).toContainText('話す人のメモ')

  // 読み直しても、知らせは出ない（1度だけ）。
  await page.reload()
  await expect(rail.getByRole('option')).toHaveCount(3)
  await expect(page.getByTestId('slides-converted')).toHaveCount(0)

  // 部屋の中身（API）も、型のスライドが無い。
  const after = (await api<{ slides: { layout: string }[] }>(page, 'GET', `/api/slides/${id}`)).json
  expect(after.slides.map((s) => s.layout)).toEqual(['html', 'html', 'html'])
  expect(problems).toEqual([])
  await context.close()
})

test('1280 px: the converted deck and the template menu (for the report)', async ({ browser }) => {
  test.setTimeout(90_000)
  mkdirSync(SHOTS, { recursive: true })
  const { context, page } = await signIn(browser, 1280)
  const id = await layoutDeckOnRules5(page)
  await page.goto(`${CONVERT}/l/${id}`)
  await expect(page.getByTestId('slides-converted')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/1280_converted.png` })
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(11)
  await page.screenshot({ path: `${SHOTS}/1280_templates.png` })
  await context.close()
})
