// TJ-10: M4（スライドの決まりの行き先を 5 にする）の前の、比べの道具。手元の本物の Worker（e2e/fixtures/convert-worker.mjs）で:
//   1. 型のデッキを作る（TJ-7 の 6 型 × 8 中身 + ノート・章・消したスライド）。移せないデッキは、型の決まりの中では作れない
//      （1つの欄のグラフは1つまで。文字の比べ・上限の失敗は、単体のテスト packages/api/src/slides/room-slides-convert.test.ts）
//   2. 見せる画面（幅 1280）で、型のスライドを撮る（<デッキ>/<番号>_layout.png）
//   3. そのデッキの部屋だけを版 5 にして開き直す → 部屋が開くときに HTML に移す（`#ensureSlidesHtml`。本番と同じ道）
//   4. 版 4 に戻して開き直し（画面の束は版 4 まで）、移した HTML のスライドを同じ画面で撮る（<番号>_html.png）
//   5. 移せた数・移せなかった数・スライドごとの見える文字の比べを results.json に、並べた絵を index.html に書く
// 出す所は test-results/m4/（`M4_SHOTS` で替える）。本番の行き先は 4 のまま。本番のデッキには触らない。
//   回し方: `E2E_PORT_SHIFT=<数> bun run test:browser -- e2e/slides-convert-m4-real.spec.ts --project chromium`
import { mkdirSync, writeFileSync } from 'node:fs'
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test'
import type { LayoutName, SlotName } from '../packages/slides/src/layouts'
import {
  caseMarkdown,
  HIDDEN,
  shownSlotsOf,
  TO_HTML_CASES,
  TO_HTML_LAYOUTS,
  type ToHtmlCase,
} from '../packages/slides/test/helpers/to-html-cases'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'kaede@local.invalid', name: 'かえで' }
const SHOTS = process.env.M4_SHOTS ?? 'test-results/m4'

type Deck = { version: number; slides: { id: string; layout: string }[] }
type Row = {
  deck: string
  n: number
  slide: string
  layout: string
  textOk: boolean | null
  layoutText: string
  htmlText: string
}

async function signIn(browser: Browser) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 720 } })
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

async function uploadPng(page: Page, id: string): Promise<string> {
  return page.evaluate(async (deck) => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 240
    const g = canvas.getContext('2d') as CanvasRenderingContext2D
    g.fillStyle = '#1f6feb'
    g.fillRect(0, 0, 320, 240)
    g.fillStyle = '#ffffff'
    g.fillRect(40, 40, 120, 80)
    const blob = await new Promise<Blob>((ok) => canvas.toBlob((b) => ok(b as Blob), 'image/png'))
    const res = await fetch(`/api/artifacts/${deck}/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: blob,
    })
    return ((await res.json()) as { id: string }).id
  }, id)
}

async function edit(page: Page, id: string, ops: unknown[]) {
  for (let i = 0; i < ops.length; i += 50) {
    const v = (await api<Deck>(page, 'GET', `/api/slides/${id}`)).json.version
    const res = await api(page, 'POST', `/api/slides/${id}/edit`, { base_version: v, ops: ops.slice(i, i + 50) })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
  }
}

/** 部屋のスライドの決まりの版を替えて、部屋を落とす（次に開くと、その版で読み込み直す）。 */
async function setRules(page: Page, id: string, v: 4 | 5) {
  const set = await page.request.post(`${CONVERT}/__fixture/slides/${id}?v=${v}`)
  expect(set.status()).toBe(200)
  const restart = await page.request.post(`${CONVERT}/__fixture/restart/${id}`)
  expect(restart.status()).toBe(200)
  await page.waitForTimeout(300)
}

const CASES = TO_HTML_LAYOUTS.flatMap((layout) => TO_HTML_CASES.map((c) => ({ layout, c })))
const createLayout = (layout: LayoutName, c: ToHtmlCase): LayoutName => (c === 'hidden' ? HIDDEN[layout].from : layout)

/** 48 の組のデッキ（ノート・章・消したスライドつき）。 */
async function buildCasesDeck(page: Page): Promise<string> {
  const created = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'M4 比べ 6 型 × 8 中身',
    slides: [
      ...CASES.map(({ layout, c }) => {
        const at = createLayout(layout, c)
        const md = caseMarkdown(layout, c, '0'.repeat(32))
        const slots: Partial<Record<SlotName, string>> = {}
        for (const s of shownSlotsOf(at)) if (s !== 'image' && md[s] !== undefined) slots[s] = md[s]!
        return { layout: at, slots }
      }),
      { layout: 'content', slots: { title: '消すスライド', body: '消した後も、型のままにしない。' } },
    ],
  })
  expect(created.status, JSON.stringify(created.json)).toBe(201)
  const id = created.json.id
  const imageId = await uploadPng(page, id)
  const deck = (await api<Deck>(page, 'GET', `/api/slides/${id}`)).json
  const ops: unknown[] = []
  CASES.forEach(({ layout, c }, i) => {
    const slide = deck.slides[i]!.id
    const at = createLayout(layout, c)
    const md = caseMarkdown(layout, c, imageId)
    if (md.image !== undefined && shownSlotsOf(at).includes('image'))
      ops.push({ op: 'set_slot', slide, slot: 'image', markdown: md.image })
    if (at !== layout) {
      ops.push({ op: 'set_layout', slide, layout })
      for (const s of shownSlotsOf(layout))
        if (!shownSlotsOf(at).includes(s) && md[s] !== undefined)
          ops.push({ op: 'set_slot', slide, slot: s, markdown: md[s] })
    }
  })
  ops.push({ op: 'set_chapter', slide: deck.slides[0]!.id, title: '第1章 振り返り' })
  ops.push({ op: 'set_notes', slide: deck.slides[0]!.id, markdown: '話す人のメモ。移しても残る。' })
  ops.push({ op: 'delete_slide', slide: deck.slides[CASES.length]!.id })
  await edit(page, id, ops)
  return id
}

/** 見せる画面を開き、全部のスライドを撮る。見える文字（絵とグラフを除く）を返す。 */
async function shoot(page: Page, id: string, count: number, dir: string, suffix: 'layout' | 'html') {
  await page.goto(`${CONVERT}/l/${id}`)
  const rail = page.getByRole('listbox', { name: 'スライドの並び' })
  await expect(rail).toBeVisible({ timeout: 20_000 })
  await rail.getByRole('option').first().click()
  await page.getByTestId('slides-present-open').click()
  const presenter = page.getByTestId('slides-present')
  await expect(presenter).toBeVisible()
  await expect(page.getByTestId('slides-present-keys')).toHaveCount(0, { timeout: 5_000 })
  const texts: string[] = []
  for (let i = 0; i < count; i++) {
    await expect(page.getByTestId('slides-present-count')).toHaveText(`${i + 1} / ${count}`)
    const current = presenter.locator('[data-present-current]')
    let target: Locator
    let text: string
    if (suffix === 'layout') {
      target = presenter.getByTestId('slide-picture')
      expect((await target.boundingBox())?.width).toBe(1280)
      await target.evaluate(async (el) => {
        await document.fonts.ready
        await Promise.all(Array.from(el.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)))
      })
      text = await target.evaluate(visibleText)
    } else {
      const frame = current.locator('iframe')
      if ((await frame.count()) === 0) {
        target = current
        text = ''
      } else {
        target = frame
        expect((await frame.boundingBox())?.width).toBe(1280)
        const body = frame.contentFrame().locator('body')
        await expect(body).toBeAttached({ timeout: 15_000 })
        if ((await frame.contentFrame().locator('bp-chart').count()) > 0)
          await expect(frame.contentFrame().locator('bp-chart svg').first()).toBeVisible({ timeout: 15_000 })
        await body.evaluate(async (el) => {
          await document.fonts.ready
          await Promise.all(Array.from(el.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)))
        })
        text = await body.evaluate(visibleText)
      }
    }
    await target.screenshot({ path: `${dir}/${String(i + 1).padStart(2, '0')}_${suffix}.png`, animations: 'disabled' })
    texts.push(text)
    await page.keyboard.press('ArrowRight')
  }
  await page.keyboard.press('Escape')
  await expect(presenter).toHaveCount(0)
  await page.goto(`${CONVERT}/`)
  return texts
}

function visibleText(root: Element): string {
  const clone = root.cloneNode(true) as Element
  for (const x of Array.from(clone.querySelectorAll('bp-chart, figure, img, svg, style, script'))) x.remove()
  return (clone.textContent ?? '').replace(/\s+/g, '')
}

test('M4 の比べ: 型のデッキを版 5 の部屋で開くと HTML に移り、見える文字が同じ（TJ-10）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '絵の比べは Chromium だけ')
  test.setTimeout(900_000)
  mkdirSync(SHOTS, { recursive: true })
  const { context, page, problems } = await signIn(browser)
  const decks = [{ name: 'cases', id: await buildCasesDeck(page), expect: 'converted' as const }]
  const rows: Row[] = []
  const summary: { deck: string; slides: number; result: 'converted' | 'failed'; layoutLeft: number }[] = []
  for (const d of decks) {
    const dir = `${SHOTS}/${d.name}`
    mkdirSync(dir, { recursive: true })
    const before = (await api<Deck>(page, 'GET', `/api/slides/${d.id}`)).json
    expect(before.slides.every((s) => s.layout !== 'html')).toBe(true)
    const layoutTexts = await shoot(page, d.id, before.slides.length, dir, 'layout')

    // 版 5 で開く（部屋が移す）→ 版 4 に戻して開き直す（画面の束が入れる版）。
    await setRules(page, d.id, 5)
    const opened = await api<Deck>(page, 'GET', `/api/slides/${d.id}`)
    expect(opened.status, JSON.stringify(opened.json)).toBe(200)
    await setRules(page, d.id, 4)
    const after = (await api<Deck>(page, 'GET', `/api/slides/${d.id}`)).json
    expect(after.slides.map((s) => s.id)).toEqual(before.slides.map((s) => s.id))
    const layoutLeft = after.slides.filter((s) => s.layout !== 'html').length
    const result = layoutLeft === 0 ? 'converted' : 'failed'
    summary.push({ deck: d.name, slides: after.slides.length, result, layoutLeft })
    expect(result, d.name).toBe(d.expect)
    if (result !== 'converted') {
      before.slides.forEach((s, i) => {
        rows.push({
          deck: d.name,
          n: i + 1,
          slide: s.id,
          layout: s.layout,
          textOk: null,
          layoutText: layoutTexts[i]!,
          htmlText: '',
        })
      })
      continue
    }
    const htmlTexts = await shoot(page, d.id, after.slides.length, dir, 'html')
    before.slides.forEach((s, i) => {
      rows.push({
        deck: d.name,
        n: i + 1,
        slide: s.id,
        layout: s.layout,
        textOk: layoutTexts[i] === htmlTexts[i],
        layoutText: layoutTexts[i]!,
        htmlText: htmlTexts[i]!,
      })
    })
  }
  const converted = summary.filter((s) => s.result === 'converted')
  const failed = summary.filter((s) => s.result === 'failed')
  const out = {
    decks: summary.length,
    convertedDecks: converted.length,
    failedDecks: failed.length,
    convertedSlides: converted.reduce((n, s) => n + s.slides, 0),
    failedSlides: failed.reduce((n, s) => n + s.layoutLeft, 0),
    textMismatch: rows.filter((r) => r.textOk === false).map((r) => `${r.deck}#${r.n}`),
    summary,
    rows,
  }
  writeFileSync(`${SHOTS}/results.json`, `${JSON.stringify(out, null, 2)}\n`)
  writeFileSync(`${SHOTS}/index.html`, indexHtml(out, rows))
  console.log(
    `M4 の比べ: デッキ ${out.decks}（移せた ${out.convertedDecks}・移せない ${out.failedDecks}）、` +
      `移したスライド ${out.convertedSlides}、移せないスライド ${out.failedSlides}、文字の違い ${out.textMismatch.length}`,
  )
  expect(out.textMismatch).toEqual([])
  expect(problems).toEqual([])
  await context.close()
})

function indexHtml(out: { convertedSlides: number; failedSlides: number; decks: number }, rows: Row[]): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`)
  const cells = rows
    .map((r) => {
      const n = String(r.n).padStart(2, '0')
      const html = r.textOk === null ? '<td>移せない（型のまま）</td>' : `<td><img src="${r.deck}/${n}_html.png"></td>`
      const mark = r.textOk === null ? '—' : r.textOk ? '同じ' : '違う'
      return `<tr><th>${esc(r.deck)} #${r.n}<br>${esc(r.layout)}<br>文字: ${mark}</th><td><img src="${r.deck}/${n}_layout.png"></td>${html}</tr>`
    })
    .join('\n')
  return `<!doctype html><meta charset="utf-8"><title>M4 の比べ</title>
<style>body{font-family:sans-serif}img{width:640px;border:1px solid #ccc}th{text-align:left;vertical-align:top;width:12em}</style>
<h1>M4 の比べ（型 → HTML）</h1>
<p>デッキ ${out.decks}・移したスライド ${out.convertedSlides}・移せないスライド ${out.failedSlides}</p>
<table><tr><th></th><th>型（今）</th><th>HTML（移した後）</th></tr>
${cells}
</table>
`
}
