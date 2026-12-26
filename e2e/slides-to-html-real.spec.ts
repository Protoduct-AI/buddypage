// TJ-7: 型のスライド → HTML のスライド（packages/slides/src/to-html.ts）の合格の線（SPEC_slides_ext_v03 5.5）を、本物の
// 中身の Worker の画面で確かめる。6 型 × 8 中身（packages/slides/test/helpers/to-html-cases.ts）を:
//   - 型のスライドとして、見せる画面（`SlidePicture`。1280 × 720 の画面で、絵の幅 1280 = 等倍）で描き、欄の箱を測る
//   - 同じ中身を `layoutToHtml` で HTML にし、`<style>` に `LAYOUT_CSS` を入れた1枚として、HTML のスライドの枠で描いて測る
// 比べ（合格の線）:
//   a. 欄ごとの見える文字が同じ（文字の比べの関数は単体のテスト。ここでは描いた後の文字）
//   b. 欄の箱（位置と大きさ）が ±2px
//   c. 折り返しの行の数が同じ（段落・コードの塊ごとに、高さ ÷ 行の高さ）
//   d. 比べの絵を test-results/tj7/ に残す（<型>_<中身>_layout.png・_html.png。どちらも見せる画面の幅 1280）。測った値は results.json
// 段落の上端の差・画像とグラフの箱の差は、測って results.json に残す（合格の線には入れない。報告に書く）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { withLayoutCss } from '../packages/slides/src/layout-css'
import type { LayoutName, SlotName } from '../packages/slides/src/layouts'
import { layoutToHtml } from '../packages/slides/src/to-html'
import {
  caseInput,
  caseMarkdown,
  HIDDEN,
  shownSlotsOf,
  TO_HTML_CASES,
  TO_HTML_LAYOUTS,
  type ToHtmlCase,
} from '../packages/slides/test/helpers/to-html-cases'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'tsubaki@local.invalid', name: 'つばき' }
const SHOTS = 'test-results/tj7'

interface Box {
  slot: string
  x: number
  y: number
  w: number
  h: number
  fontSize: number
  lines: number
  tops: number[]
  text: string
  media: { x: number; y: number; w: number; h: number } | null
}

async function signIn(browser: Browser) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 720 } })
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

/** 欄の箱を測る（root の左上から。型のスライドは `[data-slot]`、HTML は `.bp-l-box`）。 */
function measureBoxes(root: Element, mode: 'layout' | 'html'): Box[] {
  const rr = root.getBoundingClientRect()
  const boxes = Array.from(
    mode === 'layout' ? root.querySelectorAll(':scope > [data-slot]') : root.querySelectorAll('.bp-l-box'),
  )
  const lineHeight = (cs: CSSStyleDeclaration) => {
    const fs = Number.parseFloat(cs.fontSize)
    if (cs.lineHeight.endsWith('px')) return Number.parseFloat(cs.lineHeight)
    if (cs.lineHeight === 'normal') return fs * 1.2
    return Number.parseFloat(cs.lineHeight) * fs
  }
  const round = (n: number) => Math.round(n * 100) / 100
  return boxes.map((box) => {
    const r = box.getBoundingClientRect()
    const slot =
      mode === 'layout'
        ? ((box as HTMLElement).dataset.slot ?? '')
        : (/\bbp-l-(title|subtitle|body2?|image)\b/.exec(box.className)?.[1] ?? '')
    const clone = box.cloneNode(true) as Element
    for (const x of Array.from(clone.querySelectorAll('bp-chart, figure, img'))) x.remove()
    const text = (clone.textContent ?? '').replace(/\s+/g, '')
    let els = Array.from(box.querySelectorAll('p, pre'))
    if (els.length === 0 && text) els = [box]
    let lines = 0
    const tops: number[] = []
    for (const el of els) {
      // 行の数は、中の文字の箱（Range の矩形）の上端の違う所の数（行の高さの半分より離れたら別の行）。
      const range = document.createRange()
      range.selectNodeContents(el)
      const ys = Array.from(range.getClientRects())
        .filter((q) => q.width > 0 && q.height > 0)
        .map((q) => q.top)
        .sort((a, b) => a - b)
      const half = lineHeight(getComputedStyle(el)) / 2
      ys.forEach((y, k) => {
        if (k === 0 || y - ys[k - 1]! > half) lines++
      })
      if (ys.length) tops.push(round(ys[0]! - r.top))
    }
    const m = box.querySelector('img, bp-chart svg, figure img')
    const mr = m?.getBoundingClientRect()
    return {
      slot,
      x: round(r.left - rr.left),
      y: round(r.top - rr.top),
      w: round(r.width),
      h: round(r.height),
      fontSize: Number.parseFloat(getComputedStyle(box).fontSize),
      lines,
      tops,
      text,
      media: mr
        ? { x: round(mr.left - r.left), y: round(mr.top - r.top), w: round(mr.width), h: round(mr.height) }
        : null,
    }
  })
}

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const source = (page: Page, n: number) => page.getByRole('textbox', { name: `スライド ${n} の HTML` })
const stageView = (page: Page) => page.getByTestId('slides-html-stage').getByTestId('slide-html')
const frame = (page: Page) => page.frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')

const CASES = TO_HTML_LAYOUTS.flatMap((layout) => TO_HTML_CASES.map((c) => ({ layout, c })))

/** 作るときの型（hidden は、隠す欄を見せる型で作ってから替える）。 */
const createLayout = (layout: LayoutName, c: ToHtmlCase): LayoutName => (c === 'hidden' ? HIDDEN[layout].from : layout)

test('型のスライドを HTML にしても、箱が ±2px・行の数・文字が同じ（TJ-7。6 型 × 8 中身）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '絵の比べは Chromium だけ')
  test.setTimeout(600_000)
  mkdirSync(SHOTS, { recursive: true })
  const { context, page, problems } = await signIn(browser)

  // 1. 型のスライドを 48 枚作る（画像の欄は、上げた後に書く）。
  const created = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title: 'TJ-7 移し替えの比べ',
    slides: CASES.map(({ layout, c }) => {
      const at = createLayout(layout, c)
      const md = caseMarkdown(layout, c, '0'.repeat(32))
      const slots: Partial<Record<SlotName, string>> = {}
      for (const s of shownSlotsOf(at)) if (s !== 'image' && md[s] !== undefined) slots[s] = md[s]!
      return { layout: at, slots }
    }),
  })
  expect(created.status, JSON.stringify(created.json)).toBe(201)
  const id = created.json.id
  const imageId = await uploadPng(page, id)
  expect(imageId).toMatch(/^[0-9a-f-]{32,36}$/)

  // 2. 画像を入れ、hidden の型を替え、替えた型にだけある欄を書く。
  type Deck = { version: number; slides: { id: string; layout: string }[] }
  const deck = (await api<Deck>(page, 'GET', `/api/slides/${id}`)).json
  expect(deck.slides).toHaveLength(CASES.length)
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
  for (let i = 0; i < ops.length; i += 50) {
    const v = (await api<Deck>(page, 'GET', `/api/slides/${id}`)).json.version
    const res = await api(page, 'POST', `/api/slides/${id}/edit`, { base_version: v, ops: ops.slice(i, i + 50) })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
  }
  const after = (await api<Deck>(page, 'GET', `/api/slides/${id}`)).json
  expect(after.slides.map((s) => s.layout)).toEqual(CASES.map((x) => x.layout))

  // 3. 見せる画面で、型のスライドを測る（1280 × 720 の画面 = 絵の幅 1280）。
  await page.goto(`${CONVERT}/l/${id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, 1).click()
  await page.getByTestId('slides-present-open').click()
  const presenter = page.getByTestId('slides-present')
  await expect(presenter).toBeVisible()
  await expect(page.getByTestId('slides-present-keys')).toHaveCount(0, { timeout: 5_000 })
  const layoutBoxes: Box[][] = []
  for (let i = 0; i < CASES.length; i++) {
    const { layout, c } = CASES[i]!
    await expect(page.getByTestId('slides-present-count')).toHaveText(`${i + 1} / ${CASES.length}`)
    const pic = presenter.getByTestId('slide-picture')
    await expect(pic).toHaveAttribute('data-layout', layout)
    expect((await pic.boundingBox())?.width).toBe(1280)
    await pic.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        Array.from(document.querySelectorAll('[data-testid="slide-picture"] img')).map((img) =>
          (img as HTMLImageElement).decode().catch(() => undefined),
        ),
      )
    })
    layoutBoxes.push(await pic.evaluate(measureBoxes, 'layout' as const))
    await pic.screenshot({ path: `${SHOTS}/${layout}_${c}_layout.png`, animations: 'disabled' })
    await page.keyboard.press('ArrowRight')
  }
  await page.keyboard.press('Escape')
  await expect(presenter).toHaveCount(0)

  // 4. HTML のスライドを1枚足し、48 通りの HTML を順に入れて測る。
  await option(page, CASES.length).click()
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  await page.getByRole('menuitem').last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
  const n = CASES.length + 1
  const css = withLayoutCss('')

  type Row = {
    layout: string
    case: string
    ok: boolean
    textOk: boolean
    boxMax: number
    linesOk: boolean
    fontOk: boolean
    topMax: number
    mediaMax: number | null
    problems: string[]
    layoutBoxes: Box[]
    htmlBoxes: Box[]
  }
  const rows: Row[] = []
  for (let i = 0; i < CASES.length; i++) {
    const { layout, c } = CASES[i]!
    const html = layoutToHtml(caseInput(layout, c, imageId))
    const lb = layoutBoxes[i]!
    const rowProblems: string[] = []
    let hb: Box[] = []
    if (html === '') {
      // 全部の欄が空（節の型の empty）。型のスライドも、文字と絵が無い。
      for (const b of lb) if (b.text || b.media) rowProblems.push(`${b.slot}: 型のスライドに中身がある`)
    } else {
      // 前の組と同じ文字の組がある（題の型の list と table など）。間に目印の1枚を挟み、前の絵を測らない。
      const mark = `待ち ${i + 1}`
      await setSource(page, n, `<p>${mark}</p>`)
      await expect(frame(page).locator('body')).toHaveText(mark, { timeout: 15_000 })
      await setSource(page, n, `<style>${css}</style>${html}`)
      await expect(frame(page).locator('body')).not.toHaveText(mark, { timeout: 15_000 })
      const want = lb.map((b) => b.text).join('')
      await expect
        .poll(
          async () =>
            (
              await frame(page)
                .locator('body')
                .evaluate(measureBoxes, 'html' as const)
            )
              .map((b) => b.text)
              .join(''),
          { timeout: 15_000 },
        )
        .toBe(want)
      await frame(page)
        .locator('body')
        .evaluate(async () => {
          await document.fonts.ready
          await Promise.all(
            Array.from(document.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)),
          )
        })
      if (html.includes('<bp-chart')) await expect(frame(page).locator('bp-chart svg')).toBeVisible()
      hb = await frame(page)
        .locator('body')
        .evaluate(measureBoxes, 'html' as const)
      // 比べの絵は、型のスライドと同じ見せる画面（幅 1280）で撮る。編集の舞台の絵は小さく、並べて見比べにくい。
      await page.getByTestId('slides-present-open').click()
      await expect(presenter).toBeVisible()
      await expect(page.getByTestId('slides-present-count')).toHaveText(`${n} / ${n}`)
      const shown = presenter.locator('[data-present-current] iframe')
      expect((await shown.boundingBox())?.width).toBe(1280)
      // 枠は空のページで立ち、すぐ中身のオリジンへ移る。移る前に測り始めると、途中で文脈が消えて落ちるので、描き終わりを待つ。
      await expect(presenter.locator('[data-present-current]').getByTestId('slide-html')).toHaveAttribute(
        'data-phase',
        'shown',
        { timeout: 15_000 },
      )
      const shownBody = shown.contentFrame().locator('body')
      await expect
        .poll(async () => (await shownBody.evaluate(measureBoxes, 'html' as const)).map((b) => b.text).join(''), {
          timeout: 15_000,
        })
        .toBe(want)
      await shownBody.evaluate(async () => {
        await document.fonts.ready
        await Promise.all(
          Array.from(document.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)),
        )
      })
      if (html.includes('<bp-chart')) await expect(shown.contentFrame().locator('bp-chart svg')).toBeVisible()
      await expect(page.getByTestId('slides-present-keys')).toHaveCount(0, { timeout: 5_000 })
      await shown.screenshot({ path: `${SHOTS}/${layout}_${c}_html.png`, animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(presenter).toHaveCount(0)
    }
    let boxMax = 0
    let topMax = 0
    let mediaMax: number | null = null
    let linesOk = true
    let fontOk = true
    let textOk = true
    for (const b of lb) {
      const h = hb.find((x) => x.slot === b.slot)
      if (!h) {
        if (b.text || b.media) rowProblems.push(`${b.slot}: HTML に箱が無い`)
        continue
      }
      boxMax = Math.max(boxMax, Math.abs(h.x - b.x), Math.abs(h.y - b.y), Math.abs(h.w - b.w), Math.abs(h.h - b.h))
      if (h.text !== b.text) {
        textOk = false
        rowProblems.push(`${b.slot}: 文字が違う`)
      }
      if (h.lines !== b.lines) {
        linesOk = false
        rowProblems.push(`${b.slot}: 行 ${b.lines} → ${h.lines}`)
      }
      if (b.text && h.fontSize !== b.fontSize) {
        fontOk = false
        rowProblems.push(`${b.slot}: 文字の大きさ ${b.fontSize} → ${h.fontSize}`)
      }
      if (h.tops.length === b.tops.length)
        b.tops.forEach((t, k) => {
          topMax = Math.max(topMax, Math.abs(t - h.tops[k]!))
        })
      else rowProblems.push(`${b.slot}: 段落の数 ${b.tops.length} → ${h.tops.length}`)
      if (b.media && h.media)
        mediaMax = Math.max(
          mediaMax ?? 0,
          Math.abs(h.media.x - b.media.x),
          Math.abs(h.media.y - b.media.y),
          Math.abs(h.media.w - b.media.w),
          Math.abs(h.media.h - b.media.h),
        )
    }
    for (const h of hb) if (!lb.some((b) => b.slot === h.slot)) rowProblems.push(`${h.slot}: 型に無い欄の箱`)
    if (boxMax > 2) rowProblems.push(`箱の差 ${boxMax}px`)
    rows.push({
      layout,
      case: c,
      ok: rowProblems.length === 0,
      textOk,
      boxMax,
      linesOk,
      fontOk,
      topMax,
      mediaMax,
      problems: rowProblems,
      layoutBoxes: lb,
      htmlBoxes: hb,
    })
  }
  writeFileSync(`${SHOTS}/results.json`, `${JSON.stringify(rows, null, 2)}\n`)
  expect(rows).toHaveLength(48)
  expect(rows.filter((r) => !r.ok).map((r) => `${r.layout}/${r.case}: ${r.problems.join('、')}`)).toEqual([])
  expect(problems).toEqual([])
  await context.close()
})

async function setSource(page: Page, n: number, html: string) {
  await source(page, n).fill(html)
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
