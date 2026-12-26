// TG-5: HTML のスライド（SPEC_slides_ext_v02 4.1・4.2、v03）を、本物の Worker・本物の部屋・本物の中身の Worker の枠で確かめる。
// 3つ目のサーバー（e2e/fixtures/convert-worker.mjs）は、スライドの部屋が HTML を開いた版（SLIDES_RULES.html）を名乗る。
// 本番の既定（notes）は変えない。HTML のスライドは、このサーバーでだけ足せる（MCP と API は、本番と同じく閉じたまま）。
//   - 直す画面: 足す（最後に「HTML」）、ソースの欄（打つと 800 ms 後に描き直す）、知らせ、型の帯は替えられない、ノートの欄
//   - S1（の画面の側）: 広い面の色・300 px の数字・1280 × 720 いっぱいの表の3枚が、直す画面・見せる画面・公開リンクで出る
//   - S9: 直す画面で同時に生きている枠は 3 つまで。見せる画面は 2 つまで（今と次）
//   - S10: 見せる画面で、枠に焦点があっても、次・前・最初・最後・閉じるが効く。Tab で枠から出られる
//   - PDF: まぜのデッキは「HTML のスライド n 枚は、まだ PDF に出せません」。全部 HTML なら押せず、理由が横に出る
//   - 公開リンク: 「利用者が作ったもの」の帯と組織の名前。HTML のスライドが描ける
//   - 軽い見張り（axe の代わり。この木に axe は入っていない）: 名前の無いボタン・枠が無い、文字の濃さ（明るい・暗い）
//   - 写真（Chromium だけ）: 360・768・1280・1920 px、明るい・暗い。test-results/tg5/
import { mkdirSync } from 'node:fs'
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'ume@local.invalid', name: 'うめ' }
const SHOTS = 'test-results/tg5'

/** S1 の3枚（TG-0 の s01-color・s02-number・s03-table の写し。テストの材料）。 */
const S1_COLOR = `<style>
  .bg { position: absolute; inset: 0; background: linear-gradient(135deg, #0b5cff, #00b894); }
  h1 { position: absolute; left: 80px; bottom: 80px; margin: 0; color: #fff; font-size: 64px; }
</style>
<div class="bg"></div>
<h1>広い面の色</h1>`
const S1_NUMBER = `<style>
  .n { position: absolute; inset: 0; display: grid; place-items: center; }
  b { font-size: 300px; line-height: 1; font-family: var(--bp-heading-font); }
  p { position: absolute; bottom: 60px; width: 100%; text-align: center; margin: 0; font-size: 32px; }
</style>
<h1 style="position:absolute;left:-9999px">300 px の数字</h1>
<div class="n"><b>42%</b></div>
<p>前の年より伸びた</p>`
const S1_TABLE = `<style>
  table { position: absolute; inset: 0; width: 1280px; height: 720px; border-collapse: collapse; font-size: 22px; }
  th, td { border: 1px solid currentColor; padding: 8px 12px; text-align: left; }
</style>
<table><caption style="position:absolute;left:-9999px">いっぱいの表</caption>
<tr><th>月</th><th>売上</th><th>人</th><th>メモ</th></tr>
${Array.from({ length: 12 }, (_, i) => `<tr><td>${i + 1} 月</td><td>${(i + 1) * 120}</td><td>${i + 3}</td><td>行 ${i + 1}</td></tr>`).join('\n')}
</table>`

interface Side {
  context: BrowserContext
  page: Page
  problems: string[]
}

async function signIn(browser: Browser, viewport = { width: 1280, height: 900 }): Promise<Side> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport })
  // HTML の欄は既定で隠れる。この回では開いておく（欄を使うテストのため）。
  await context.addInitScript(() => {
    // 子の枠（sandbox、オリジン無し）では localStorage を読めない。上の画面だけで入れる。
    if (window !== window.top) return
    localStorage.setItem('bp.slides.showSource', '1')
  })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() !== 'error' || /status of (403|404|409)\b/.test(msg.text())) return
    if (/downloadable font: download failed .* status=2152398850 /.test(msg.text())) return
    problems.push(msg.text())
  })
  await page.goto(
    `${CONVERT}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

async function api<T = unknown>(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let json: unknown = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json }
    },
    { method, path, body },
  ) as Promise<{ status: number; json: T }>
}

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const source = (page: Page, n: number) => page.getByRole('textbox', { name: `スライド ${n} の HTML` })
const stageView = (page: Page) => page.getByTestId('slides-html-stage').getByTestId('slide-html')
const liveFrames = (page: Page) => page.locator('iframe[data-slide-frame]').count()

/** 「スライドを足す」→「HTML」。足したスライドが選ばれる。閉じる動きが終わるまで待つ（動きの途中で押し直すと、Radix が開き直さない）。 */
async function addHtml(page: Page) {
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  const items = page.getByRole('menuitem')
  await expect(items.last()).toHaveText('HTML')
  await items.last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** 今の HTML のスライドのソースを、まるごと入れ替える。描き直すまで待つ。 */
async function setSource(page: Page, n: number, html: string) {
  const box = source(page, n)
  await box.fill(html)
  await expect
    .poll(
      async () => {
        const v = stageView(page)
        return `${await v.getAttribute('data-phase')}${(await v.getAttribute('data-failure')) ?? ''}`
      },
      { timeout: 15_000 },
    )
    .toBe('shown')
}

/**
 * 明るい・暗い画面に切り替える（アプリの設定と同じ: 保存して `<html data-theme>` を替え、知らせる）。
 * アプリは OS の設定（prefers-color-scheme）を見ないので、emulateMedia では替わらない。
 */
async function setScheme(page: Page, scheme: 'light' | 'dark') {
  await page.evaluate((scheme) => {
    localStorage.setItem('app:color-scheme', scheme)
    const root = document.documentElement
    const base = (root.getAttribute('data-theme') ?? 'u-c').replace(/-dark$/, '')
    root.setAttribute('data-theme', scheme === 'dark' ? `${base}-dark` : base)
    window.dispatchEvent(new Event('app:color-scheme:change'))
  }, scheme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', scheme === 'dark' ? /-dark$/ : /^(?!.*-dark$)/)
}

/** 名前の無い操作の部品と、名前の無い枠（axe の button-name・frame-title の代わり）。 */
async function unnamed(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = []
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    for (const el of document.querySelectorAll('button, [role="button"], a[href], iframe, textarea, [role="option"]')) {
      if (!visible(el) || el.closest('[aria-hidden="true"]')) continue
      const labelled = el.getAttribute('aria-labelledby')
      const name =
        el.getAttribute('aria-label') ||
        (labelled ? document.getElementById(labelled)?.textContent : '') ||
        el.getAttribute('title') ||
        (el.textContent ?? '').trim()
      if (!name) out.push(el.outerHTML.slice(0, 120))
    }
    return out
  })
}

/** 新しく足した部品の文字の濃さ（WCAG 2.2 の 4.5:1。axe の color-contrast の代わり）。足りない所を返す。 */
async function lowContrast(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const parse = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (m) {
        const [r, g, b, a = '1'] = m[1]!.split(/[ ,/]+/).filter(Boolean)
        return [Number(r), Number(g), Number(b), Number(a)]
      }
      const s = c.match(/color\(srgb ([^)]+)\)/)
      if (s) {
        const [r, g, b, , a] = s[1]!.split(/\s+/)
        return [Number(r) * 255, Number(g) * 255, Number(b) * 255, a === undefined ? 1 : Number(a)]
      }
      return null
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const x = v / 255
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
    }
    const background = (el: Element | null): number[] => {
      // 透けた背景は、下の色と混ぜる（いちばん下は白か黒の地）。
      const stack: [number, number, number, number][] = []
      for (let at = el; at; at = at.parentElement) {
        const c = parse(getComputedStyle(at).backgroundColor)
        if (c && c[3] > 0) {
          stack.push(c)
          if (c[3] >= 1) break
        }
      }
      let base = document.documentElement.dataset.theme?.includes('dark') ? [0, 0, 0] : [255, 255, 255]
      for (const c of stack.reverse()) base = base.map((v, i) => v * (1 - c[3]) + c[i]! * c[3])
      return base
    }
    const out: string[] = []
    for (const root of document.querySelectorAll(selector)) {
      for (const el of root.querySelectorAll('*')) {
        if (el.closest('[aria-hidden="true"], .sr-only, iframe')) continue
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())
        if (!own) continue
        const r = (el as HTMLElement).getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        const fg = parse(getComputedStyle(el).color)
        if (!fg) continue
        const bg = background(el)
        const mixed = fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i]! * (1 - fg[3]))
        const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x) as [number, number]
        const ratio = (a + 0.05) / (b + 0.05)
        if (ratio < 4.5) out.push(`${ratio.toFixed(2)} ${(el.textContent ?? '').trim().slice(0, 40)}`)
      }
    }
    return out
  }, selector)
}

test('直す画面・見せる画面・PDF・公開リンクで、HTML のスライドが使える（S1・S9・S10）', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(240_000)
  mkdirSync(SHOTS, { recursive: true })
  const owner = await signIn(browser)
  const page = owner.page
  const created = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'HTML の見本',
    slides: [{ layout: 'title', slots: { title: '表紙', subtitle: 'TG-5' } }],
  })
  expect(created.status, JSON.stringify(created.json)).toBe(201)
  const id = created.json.id
  await page.goto(`${CONVERT}/l/${id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })

  // 足す: 最後に「HTML」。ひな形が入り、選ばれる。型の帯は替えられない。
  await option(page, 1).click()
  await addHtml(page)
  await expect(option(page, 2)).toHaveAttribute('aria-label', '2 枚め、HTML: Title')
  await expect(option(page, 2)).toHaveAttribute('aria-selected', 'true')
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'HTML（型は変えられません）' })).toBeDisabled()
  await expect(page.getByRole('textbox', { name: '2 枚めの発表者ノート' })).toBeVisible()

  // S1 の3枚。枠の名前は「スライド n: 題」。
  await setSource(page, 2, S1_COLOR)
  await expect(option(page, 2)).toHaveAttribute('aria-label', '2 枚め、HTML: 広い面の色')
  await expect(page.locator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')).toHaveAttribute(
    'title',
    'スライド 2: 広い面の色',
  )
  await addHtml(page)
  await setSource(page, 3, S1_NUMBER)
  await addHtml(page)
  await setSource(page, 4, S1_TABLE)
  await expect(option(page, 4)).toHaveAttribute('aria-label', '4 枚め、HTML: いっぱいの表')

  // 知らせ: スクリプトと外の画像は、描く前に外され、数が出る。
  await option(page, 3).click()
  await setSource(
    page,
    3,
    `${S1_NUMBER}<script>document.body.dataset.x = 1</script><img src="https://example.com/a.png" alt="外">`,
  )
  const notices = page.getByTestId('slide-html-notices')
  await expect(notices).toContainText('スクリプトは動きません（1 個）')
  await expect(notices).toContainText('外の画像・書体は出ません（1 個）')
  await setSource(page, 3, S1_NUMBER)
  await expect(notices).toHaveCount(0)

  // <bp-chart>（TJ-3）: 本体がテーマの色の SVG にして枠へ渡し、本物の枠の中に絵として出る。ソースは変わらない。
  await setSource(page, 3, `${S1_NUMBER}<bp-chart w="640" h="360" highlight="b">k,v\na,1\nb,2\n</bp-chart>`)
  const chart = page
    .frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')
    .locator('bp-chart svg')
  await expect(chart).toHaveCount(1)
  await expect(chart).toBeVisible()
  // 棒（テーマの accent の塗り）が描かれている。
  expect(await chart.locator('rect[fill]').count()).toBeGreaterThan(1)
  expect((await chart.boundingBox())?.width ?? 0).toBeGreaterThan(50)
  await expect(source(page, 3)).toHaveValue(/<bp-chart w="640" h="360" highlight="b">k,v\na,1\nb,2\n<\/bp-chart>/)
  await setSource(page, 3, S1_NUMBER)

  // S9: 直す画面の大きな画面で生きている枠は 3 つまで（今のスライドと、描き終わるまで下に残す前のスライド）。
  // 並びの縮んだ絵は、本人の頼み（2026-12-15「描画したものが見えてる状態にして」）で、見えている所の分だけ枠で描く。
  for (let n = 1; n <= 4; n++) {
    await option(page, n).click()
    expect(
      await page.locator('[data-testid="slides-html-stage"] iframe[data-slide-frame]').count(),
    ).toBeLessThanOrEqual(3)
    expect(await page.locator('[data-testid="slides-rail"] iframe[data-slide-frame]').count()).toBeLessThanOrEqual(4)
  }

  // キーボードだけ: 並び → ↓ で HTML のスライド → ソースの欄へ（Enter）→ Esc を2回で並びへ戻る。
  await option(page, 1).click()
  await page.keyboard.press('ArrowDown')
  await expect(option(page, 2)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toBeFocused()
  // Tab は字下げ（欄から出ない）。
  await page.keyboard.press('Tab')
  await expect(source(page, 2)).toBeFocused()
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(option(page, 2)).toBeFocused()
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })

  expect(await unnamed(page)).toEqual([])
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(page, scheme)
    expect([scheme, await lowContrast(page, '[data-testid="slide-html-source"], [data-testid="slides-rail"]')]).toEqual(
      [scheme, []],
    )
  }
  await setScheme(page, 'light')

  // 写真: 360〜1920 px（明るい・暗い）。Chromium だけ。
  if (browserName === 'chromium') {
    // 1099・1100 は、並べ方が替わる境目（ズームで半端な幅になっても、どちらかの並べ方になる）。写真は撮らない。
    for (const width of [360, 768, 1099, 1100, 1280, 1920]) {
      for (const scheme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width, height: width < 768 ? 800 : 1000 })
        await setScheme(page, scheme)
        await option(page, 2).click()
        await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
        // 1枚は、画面の幅にも、測る箱にも収まる（狭い画面で、下のノートに重ならない）。
        const box = await stageView(page).boundingBox()
        const stage = await page.getByTestId('slides-html-stage').boundingBox()
        expect(box && stage).toBeTruthy()
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
        expect(box!.y + box!.height).toBeLessThanOrEqual(stage!.y + stage!.height + 1)
        // 狭い画面では、ソースは1枚の下にあり、ノートの上で終わる（重ならない）。
        const source = await page.locator('.slide-html-source').boundingBox()
        const notes = await page.getByTestId('slides-notes').boundingBox()
        expect(source && notes).toBeTruthy()
        if (width < 1100) {
          expect(source!.y).toBeGreaterThanOrEqual(stage!.y + stage!.height - 1)
          expect(source!.height).toBeGreaterThanOrEqual(200)
        } else {
          // 広い画面では、ソースは1枚の右。
          expect(source!.x).toBeGreaterThanOrEqual(stage!.x + stage!.width - 1)
        }
        expect(source!.y + source!.height).toBeLessThanOrEqual(notes!.y)
        if (width === 1099 || width === 1100) continue
        await page.screenshot({ path: `${SHOTS}/TG-5_直す画面_${width}_${scheme}.png`, animations: 'disabled' })
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 })
    await setScheme(page, 'light')
  }

  // 見せる画面（S10）: 今と次の 2 つまで。枠に焦点があっても、キーが効く。
  await option(page, 2).click()
  await page.getByTestId('slides-present-open').click()
  const presenter = page.getByTestId('slides-present')
  const count = page.getByTestId('slides-present-count')
  await expect(presenter).toBeVisible()
  await expect(count).toHaveText('2 / 4')
  await expect(presenter.locator('[data-present-current] [data-testid="slide-html"]')).toHaveAttribute(
    'data-phase',
    'shown',
    { timeout: 15_000 },
  )
  expect(await liveFrames(page)).toBeLessThanOrEqual(2)
  if (browserName === 'chromium')
    await page.screenshot({ path: `${SHOTS}/TG-5_見せる画面_1280.png`, animations: 'disabled' })
  // 枠の中を押して焦点を入れる（枠の中のキーは、枠の糸が本体へ知らせる）。
  await presenter.locator('[data-present-current] iframe').click()
  await page.keyboard.press('ArrowRight')
  await expect(count).toHaveText('3 / 4')
  await expect(presenter.locator('[data-present-current] [data-testid="slide-html"]')).toHaveAttribute(
    'data-phase',
    'shown',
    { timeout: 15_000 },
  )
  expect(await liveFrames(page)).toBeLessThanOrEqual(2)
  await presenter.locator('[data-present-current] iframe').click()
  await page.keyboard.press('ArrowLeft')
  await expect(count).toHaveText('2 / 4')
  await presenter.locator('[data-present-current] iframe').click()
  await page.keyboard.press('End')
  await expect(count).toHaveText('4 / 4')
  await presenter.locator('[data-present-current] iframe').click()
  await page.keyboard.press('Home')
  await expect(count).toHaveText('1 / 4')
  await page.keyboard.press('ArrowRight')
  await expect(count).toHaveText('2 / 4')
  await presenter.locator('[data-present-current] iframe').click()
  await page.keyboard.press('Escape')
  await expect(presenter).toHaveCount(0)

  // PDF: まぜのデッキは、印刷の前に「HTML のスライド 3 枚は…」と知らせる。
  await page.evaluate(() => {
    window.print = () => window.dispatchEvent(new Event('afterprint'))
  })
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: 'PDF に印刷する' }).click()
  await expect(page.getByText('HTML のスライド 3 枚は、まだ PDF に出せません')).toBeVisible()

  // 公開リンク: 帯と組織の名前。HTML のスライドが描ける。
  const meta = await api<{ metaRev: number }>(page, 'GET', `/api/artifacts/${id}`)
  const link = await api<{ url: string }>(page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta.json.metaRev,
    subject: { type: 'link' },
  })
  expect(link.status, JSON.stringify(link.json)).toBe(201)
  const url = link.json.url.replace(/^https?:\/\/[^/]+/, CONVERT)
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const v = await visitor.newPage()
  const visitorProblems: string[] = []
  v.on('pageerror', (err) => visitorProblems.push(String(err)))
  await v.goto(url)
  await expect(v.getByTestId('page-public-banner')).toContainText(
    'このスライドは、利用者が作ったものです。パスワードなどを入力しないでください。',
  )
  const publicDeck = v.getByTestId('public-slides')
  // 枠を立てるのは、画面に見えているスライドだけ（見えたら描く）。
  await expect(publicDeck.getByTestId('slide-html').first()).toHaveAttribute('data-phase', /^(static|shown|loading)$/)
  await publicDeck.getByTestId('slide-html').first().scrollIntoViewIfNeeded()
  await expect(publicDeck.getByTestId('slide-html').first()).toHaveAttribute('data-phase', 'shown', {
    timeout: 15_000,
  })
  expect(await v.locator('iframe[data-slide-frame]').count()).toBeLessThanOrEqual(3)
  expect(await unnamed(v)).toEqual([])
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(v, scheme)
    expect([scheme, await lowContrast(v, '[data-testid="page-public-banner"]')]).toEqual([scheme, []])
    if (browserName === 'chromium')
      await v.screenshot({ path: `${SHOTS}/TG-5_公開リンク_1280_${scheme}.png`, animations: 'disabled' })
  }
  // 公開リンクの見せる画面でも、HTML のスライドが出る。
  await v.getByTestId('public-present').click()
  await expect(v.getByTestId('slides-present')).toBeVisible()
  await v.keyboard.press('ArrowRight')
  await expect(v.getByTestId('slides-present-count')).toHaveText('2 / 4')
  await expect(
    v.getByTestId('slides-present').locator('[data-present-current] [data-testid="slide-html"]'),
  ).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
  await v.keyboard.press('Escape')
  await visitor.close()
  expect(visitorProblems).toEqual([])

  // 全部 HTML のデッキ: 「PDF に印刷する」は押せず、理由が横に出る。
  const only = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'HTML だけ',
    slides: [{ layout: 'title', slots: { title: '消す' } }],
  })
  await page.goto(`${CONVERT}/l/${only.json.id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, 1).click()
  await addHtml(page)
  await expect(option(page, 2)).toHaveAttribute('aria-selected', 'true')
  await option(page, 1).click()
  await page.keyboard.press('Delete')
  await expect(rail(page).getByRole('option')).toHaveCount(1)
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  const pdf = page.getByRole('menuitem', { name: 'PDF に印刷する' })
  await expect(pdf).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByTestId('slides-export-html-only')).toBeVisible()
  if (browserName === 'chromium')
    await page.screenshot({ path: `${SHOTS}/TG-5_PDF_全部HTML.png`, animations: 'disabled' })
  await page.keyboard.press('Escape')

  expect(owner.problems).toEqual([])
  await owner.context.close()
})
