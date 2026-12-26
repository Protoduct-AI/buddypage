// TJ-6: スライドの見本 11 個（SPEC_slides_ext_v03 7.5・7.6）を、本物の中身の Worker の枠で描いて確かめる。
// 3つ目のサーバー（e2e/fixtures/convert-worker.mjs）は、HTML のスライドを開いた版を名乗る（MCP と API は閉じたまま）。
// 見本は `<style>` に土台の CSS（STARTER_CSS）を入れた1枚として、画面の「HTML」のスライドのソースに入れる。
//   - 描ける（data-phase が shown）。題の枠の名前が見本の題になる
//   - anch（TJ-0）が 0: 人が動かしそうなどの要素に translate を足しても、中の absolute・fixed の子の基準が変わらない
//   - 1280 × 720 に収まる（.slide の中身がはみ出さない）
//   - 写真（Chromium だけ）: test-results/tj6/（報告用）
import { mkdirSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { STARTER_CSS } from '../packages/slides/src/starter-css'
import { SLIDE_TEMPLATES } from '../packages/slides/src/templates/index'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'kaede@local.invalid', name: 'かえで' }
const SHOTS = 'test-results/tj6'

async function signIn(browser: Browser) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1600, height: 1000 } })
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

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const source = (page: Page, n: number) => page.getByRole('textbox', { name: `スライド ${n} の HTML` })
const stageView = (page: Page) => page.getByTestId('slides-html-stage').getByTestId('slide-html')
const frame = (page: Page) => page.frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')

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

/** 枠の中で、anch（TJ-0 の anchOf と同じ判じ方）が真になる要素と、.slide のはみ出しを数える。 */
async function measure(page: Page) {
  return frame(page)
    .locator('body')
    .evaluate((body) => {
      const cbForFixed = (cs: CSSStyleDeclaration) =>
        cs.transform !== 'none' ||
        cs.translate !== 'none' ||
        cs.scale !== 'none' ||
        cs.rotate !== 'none' ||
        cs.filter !== 'none' ||
        (cs.backdropFilter ?? 'none') !== 'none' ||
        cs.perspective !== 'none' ||
        /paint|layout|strict|content/.test(cs.contain) ||
        /transform|translate|scale|rotate|filter|perspective/.test(cs.willChange) ||
        (cs.containerType ?? 'normal') !== 'normal'
      const cbForAbs = (cs: CSSStyleDeclaration) => cs.position !== 'static' || cbForFixed(cs)
      const anchOf = (el: Element) => {
        const cs = getComputedStyle(el)
        const absOk = cbForAbs(cs)
        const fixOk = cbForFixed(cs)
        if (absOk && fixOk) return false
        for (const d of Array.from(el.querySelectorAll('*'))) {
          const dcs = getComputedStyle(d)
          if (dcs.position !== 'absolute' && dcs.position !== 'fixed') continue
          if (dcs.position === 'absolute' && absOk) continue
          if (dcs.position === 'fixed' && fixOk) continue
          const test = dcs.position === 'absolute' ? cbForAbs : cbForFixed
          let p = d.parentElement
          let inside = false
          while (p && p !== el) {
            if (test(getComputedStyle(p))) {
              inside = true
              break
            }
            p = p.parentElement
          }
          if (!inside) return true
        }
        return false
      }
      const anch = Array.from(body.querySelectorAll('*'))
        .filter((el) => !el.closest('style, bp-chart svg'))
        .filter(anchOf)
        .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className)}` : ''))
      const slide = body.querySelector<HTMLElement>('.slide')
      const r = slide?.getBoundingClientRect()
      return {
        anch,
        slide: slide ? { w: Math.round(r!.width), h: Math.round(r!.height) } : null,
        overflow: slide
          ? slide.scrollHeight > slide.clientHeight + 1 || slide.scrollWidth > slide.clientWidth + 1
          : true,
      }
    })
}

test('スライドの見本 11 個が、土台の CSS で 1280 × 720 に収まり、anch が 0（TJ-6）', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(240_000)
  mkdirSync(SHOTS, { recursive: true })
  const { context, page, problems } = await signIn(browser)
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '見本', slides: [{ layout: 'title', slots: { title: '見本' } }] }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(created.status).toBe(201)
  await page.goto(`${CONVERT}/l/${created.json.id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, 1).click()
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  await page.getByRole('menuitem').last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })

  const results: Record<string, unknown> = {}
  for (const t of SLIDE_TEMPLATES) {
    await setSource(page, 2, `<style>\n${STARTER_CSS}\n</style>\n${t.html}`)
    // 前の見本が出たままでも data-phase は shown なので、この見本の最初の文が枠に出るまで待つ（前の絵を測らない）。
    const first = t.html.match(/>\s*([^<>\s][^<>]*?)\s*</)?.[1] ?? ''
    expect(first.length, t.name).toBeGreaterThan(2)
    await expect(frame(page).locator('body')).toContainText(first, { timeout: 15_000 })
    if (t.name === 'chart') await expect(frame(page).locator('bp-chart svg')).toBeVisible()
    const m = await measure(page)
    results[t.name] = m
    expect([t.name, m.anch]).toEqual([t.name, []])
    expect([t.name, m.slide]).toEqual([t.name, { w: 1280, h: 720 }])
    expect([t.name, m.overflow]).toEqual([t.name, false])
    if (browserName === 'chromium')
      await stageView(page).screenshot({ path: `${SHOTS}/TJ-6_${t.name}.png`, animations: 'disabled' })
  }
  expect(Object.keys(results)).toHaveLength(11)
  expect(problems).toEqual([])
  await context.close()
})
