import { type Browser, expect, type Page, test } from '@playwright/test'
import { type FakeItem, installListApi, ME, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'

// 一覧のカード（タイル）の、題の下の行（直した人の絵・名前・「エージェント」の札・時刻）が、カードの幅を越えないこと。
// 本番の不具合（2026-12-07、iPhone 幅 390px）: エージェントが直したカードで、札と時刻が縮まず、右隣のカードの上や
// 画面の外まではみ出していた。狭い幅・広い幅、明るい・暗い、日本語・ドイツ語・英語・長くした英語（1.4 倍）で確かめる。

const WIDTHS = [320, 360, 390, 600, 900, 1000, 1440, 1920] as const
const LOCALES = ['ja-JP', 'de-DE', 'en-US', 'stretched'] as const

/** 長くした見本の言語（e2e/i18n-look.spec.ts と同じ伸ばし方。カードの行の文字だけ、語ごとに 1.4 倍）。 */
function stretchCardText() {
  const FILL = 'ā'
  const seen = new WeakMap<Node, string>()
  const stretch = (s: string) => s.replace(/\p{L}+/gu, (w) => w + FILL.repeat(Math.ceil(w.length * 0.4)))
  const run = () => {
    for (const row of Array.from(document.querySelectorAll('[data-testid="card-meta"]'))) {
      const it = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      for (let node = it.nextNode(); node; node = it.nextNode()) {
        const value = node.nodeValue
        if (!value?.trim() || seen.get(node) === value) continue
        const next = stretch(value)
        seen.set(node, next)
        node.nodeValue = next
      }
    }
  }
  new MutationObserver(run).observe(document, { subtree: true, childList: true, characterData: true })
}

/** 画面の時計（東京の 2026-12-07 14:34）。時刻の形（○分前・今日の午前と午後・去年の日付）を毎回同じにする。 */
const NOW = new Date('2026-12-07T14:34:00+09:00')
const at = (iso: string) => new Date(iso).toISOString()

/** エージェントが直したもの（名前の長い人・名前の無い人・自分）と、人が直したものを混ぜた並び。名前は架空。 */
function items(): FakeItem[] {
  const agent = (userId: string, name: string | null, agentName: string | null, when: string) => ({
    lastEditedBy: { kind: 'agent', userId, name, avatarUrl: null, agentName },
    lastEditedAt: at(when),
    updatedAt: at(when),
  })
  const person = (when: string) => ({ lastEditedBy: null, lastEditedAt: null, updatedAt: at(when) })
  const extra = [
    agent(ME.id, ME.name, 'Helper Bot', '2026-12-07T13:35:00+09:00'), // 59 分前
    agent(
      'u-long',
      'とても長い名前の人 Maximilian Hohenzollern-Sigmaringen',
      'とても長いエージェントの名前',
      '2026-12-07T12:34:00+09:00',
    ), // 今日の午後
    agent('u-none', null, null, '2025-12-07T10:00:00+09:00'), // 去年
    agent(ME.id, ME.name, null, '2026-12-07T03:05:00+09:00'), // 今日の午前
    person('2025-09-27T10:00:00+09:00'), // 去年
    person('2026-12-01T10:00:00+09:00'),
    person('2026-11-27T15:00:00+09:00'),
    person('2026-12-07T14:33:30+09:00'), // たった今
  ]
  return sampleItems().map((item, i) => ({ ...item, ...(extra[i] ?? {}) }) as FakeItem)
}

async function open(browser: Browser, locale: (typeof LOCALES)[number]) {
  const context = await browser.newContext({
    locale: locale === 'stretched' ? 'en-US' : locale,
    timezoneId: 'Asia/Tokyo',
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(NOW)
  if (locale === 'stretched') await page.addInitScript(stretchCardText)
  await installListApi(page, { items: items(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await expect(page.locator('main article').first()).toBeVisible()
  return { context, page }
}

/**
 * カードごとに、見た目の決まりを破った所を返す。
 * - 行の中の部品が、カードの左右の端を越えない（0.5px の許し。1px 未満の越えも拾う）。
 * - 時刻は「…」で切れない（1px 未満の切れも拾うため、幅の上限と縮みを外した幅と比べる）。
 * - 名前は、見える幅が 1em 以上あり、絵と同じ行にある（名前が潰れたり、2行めへ落ちて絵だけが残る、を拾う）。
 * - 20rem より狭いカードでは「エージェント」の札が出ない。広いカードでは札が箱の中で切れずに出る。
 */
async function problems(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  return page.evaluate(() => {
    const bad: string[] = []
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    const fullWidth = (el: HTMLElement) => {
      const shown = el.getBoundingClientRect().width
      const saved = el.getAttribute('style')
      el.setAttribute('style', 'max-width: none; flex-shrink: 0; overflow: visible')
      const full = el.getBoundingClientRect().width
      if (saved === null) el.removeAttribute('style')
      else el.setAttribute('style', saved)
      return { shown, full }
    }
    for (const card of Array.from(document.querySelectorAll('main article'))) {
      const box = card.getBoundingClientRect()
      const title = card.querySelector('h3')?.textContent?.slice(0, 20)
      const row = card.querySelector<HTMLElement>('[data-testid="card-meta"]')
      if (!row) {
        bad.push(`${title}: 行が無い`)
        continue
      }
      for (const el of Array.from(row.querySelectorAll('*'))) {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || getComputedStyle(el).visibility === 'hidden') continue
        // 読み上げだけの文（sr-only）は 1px の箱なので、見た目のはみ出しにならない。
        if (r.width <= 1 && r.height <= 1) continue
        if (r.right > box.right + 0.5 || r.left < box.left - 0.5)
          bad.push(
            `${title}: <${el.tagName.toLowerCase()}> ${Math.round(r.left)}..${Math.round(r.right)} / カード ${Math.round(box.left)}..${Math.round(box.right)}`,
          )
      }
      const time = row.querySelector<HTMLElement>('time')
      if (!time) bad.push(`${title}: 時刻が無い`)
      else {
        const { shown, full } = fullWidth(time)
        if (full - shown > 0.1) bad.push(`${title}: 時刻が切れている ${shown.toFixed(1)} < ${full.toFixed(1)}`)
      }
      const name = row.querySelector<HTMLElement>('[data-testid="editor-name"]')
      if (!name) bad.push(`${title}: 名前が無い`)
      // 1文字の名前（「나」など）は 1em より狭いので、名前の全体の幅か 1em の小さい方と比べる。
      else if (name.textContent?.trim() && name.getBoundingClientRect().width < Math.min(name.scrollWidth, rem) - 0.5)
        bad.push(`${title}: 名前が潰れている ${name.getBoundingClientRect().width.toFixed(1)}px`)
      else {
        // 名前は絵と同じ行（絵だけが1行めに残らない）。
        const pic = (row.firstElementChild as HTMLElement).getBoundingClientRect()
        const r = name.getBoundingClientRect()
        const mid = r.top + r.height / 2
        if (mid < pic.top || mid > pic.bottom) bad.push(`${title}: 名前が絵と別の行にある`)
      }
      const tag = row.querySelector<HTMLElement>('[data-testid="agent-tag"]')
      if (tag) {
        const narrow = box.width < 20 * rem
        const hidden = getComputedStyle(tag).display === 'none'
        if (narrow && !hidden) bad.push(`${title}: 狭いカード（${Math.round(box.width)}px）に札が出ている`)
        if (!narrow && hidden) bad.push(`${title}: 広いカード（${Math.round(box.width)}px）で札が隠れている`)
        if (!narrow && !hidden) {
          const { shown, full } = fullWidth(tag)
          const who = (tag.parentElement as HTMLElement).getBoundingClientRect()
          if (full - shown > 0.1 || tag.getBoundingClientRect().right > who.right + 0.5)
            bad.push(`${title}: 札が切れている`)
        }
      }
    }
    return bad
  })
}

for (const locale of LOCALES) {
  test(`card meta row stays inside the card (${locale})`, async ({ browser }) => {
    const { context, page } = await open(browser, locale)
    for (const theme of ['u-c', 'u-c-dark']) {
      await page.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme)
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.locator('main article').first()).toBeVisible()
        expect(await problems(page), `${locale} ${theme} ${width}px`).toEqual([])
      }
    }
    // エージェントの行は、札を隠しても、読み上げでエージェントと分かる。
    await expect(page.locator('main article').first().locator('.sr-only').first()).not.toHaveText('')
    await context.close()
  })
}

test('screenshots of the card rows (only with LIST_SCREENSHOTS)', async ({ browser }) => {
  const dir = process.env.LIST_SCREENSHOTS
  test.skip(!dir, 'LIST_SCREENSHOTS が無いときは撮らない')
  const { context, page } = await open(browser, 'ja-JP')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [theme, suffix] of [
    ['u-c', ''],
    ['u-c-dark', '_dark'],
  ] as const) {
    await page.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => document.fonts.ready)
      // カードの並びが画面の上に来るよう、送ってから撮る。
      await page
        .locator('main article')
        .first()
        .evaluate((node) => {
          node.scrollIntoView({ block: 'start' })
          window.scrollBy(0, -16)
        })
      await page.mouse.move(0, 0)
      await page.screenshot({ path: `${dir}/list-meta_${width}${suffix}.png` })
    }
  }
  await context.close()
})
