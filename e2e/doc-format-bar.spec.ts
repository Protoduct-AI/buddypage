import { type Browser, expect, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/index'
import { installFrameApi } from './fixtures/artifact-api'
import { OWNER, openAs, type SharedArtifact, sharedArtifact, watchErrors } from './fixtures/doc-api'

// 本人の要望（2026-12-06。iPhone の画面写し）:
//   1. 書式の道具の帯は、PC もスマホも既定で閉じる。上の帯の「書式の道具」のボタンで開け閉めし、この端末で覚える。
//      閉じていても、近道（⌘B など）と Markdown の入力の決まりは効く。開いたときも、スマホでは1段で横にスクロール。
//   2. 狭い画面の表は、列を押し込まずに横にスクロールする箱に入れる（編集の欄と、読むだけの公開リンク）。
// 写真は FORMAT_BAR_SCREENSHOTS にフォルダを渡したときだけ撮る。

const PHONE = { width: 390, height: 844 }
const PC = { width: 1280, height: 900 }
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

const TABLE_MD =
  '## 一覧\n\n| # | 資料 | 会社 | 種類 | 枚数 | 根拠 |\n| - | - | - | - | - | - |\n| A01 | ラッコキーワードサービス紹介資料 | ラッコ株式会社 | 料金つき | 31 | Speaker Deck 閲覧数 6,233 |\n| A02 | 提案の資料 | 東の店 | 提案 | 12 | 根拠なし |\n\n本文の段落です。\n'

async function open(browser: Browser, shared: SharedArtifact, viewport = PC) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).toBeEditable()
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: '文書の道具' })
const toggle = (page: Page) => page.getByRole('button', { name: '書式の道具' })
const more = (page: Page) => page.getByRole('button', { name: 'そのほかの操作' })
const menuToggle = (page: Page) => page.getByRole('menuitemcheckbox', { name: '書式の道具' })
/** 帯が開いているか。PC は上の帯のボタン、スマホは「そのほかの操作」の中の印で見る（2026-12-11）。 */
async function expectBarOpen(page: Page, label: string, open: boolean) {
  if (label === 'PC') {
    await expect(toggle(page)).toHaveAttribute('aria-expanded', String(open))
    return
  }
  await expect(toggle(page)).toHaveCount(0)
  await more(page).focus()
  await page.keyboard.press('Enter')
  await expect(menuToggle(page)).toHaveAttribute('aria-checked', String(open))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more(page)).toBeFocused()
}
/** キーボードだけで開け閉めする（焦点が見えることも確かめる）。 */
async function flipBar(page: Page, label: string, key: 'Enter' | 'Space', open: boolean) {
  const trigger = label === 'PC' ? toggle(page) : more(page)
  await trigger.focus()
  await expect(trigger).toBeFocused()
  expect(await trigger.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
  if (label === 'PC') {
    await page.keyboard.press(key)
    await expect(toggle(page)).toHaveAttribute('aria-expanded', String(open))
    return
  }
  await page.keyboard.press('Enter')
  await expect(menuToggle(page)).toBeFocused()
  await expect(menuToggle(page)).toHaveAttribute('aria-checked', String(!open))
  await page.keyboard.press(key)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expectBarOpen(page, label, open)
}
/** 表の箱が横にスクロールするか（はみ出した幅）と、表の右端が箱の右端に収まるか。 */
const tableFit = (page: Page) =>
  body(page)
    .locator('.tableWrapper')
    .evaluate((el) => ({
      hidden: el.scrollWidth - el.clientWidth,
      right: (el.querySelector('table') as Element).getBoundingClientRect().right - el.getBoundingClientRect().right,
    }))
const roomJson = (shared: SharedArtifact) =>
  JSON.stringify(docModel.blocks(docModel.root(shared.relay.doc, shared.relay.tabId)).map((b) => docModel.toNode(b)))
const shots = process.env.FORMAT_BAR_SCREENSHOTS
const shoot = async (page: Page, name: string) => {
  if (!shots) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${shots}/${name}.png` })
}

for (const [label, viewport] of [
  ['PC', PC],
  ['phone', PHONE],
] as const) {
  test(`${label}: the format bar is closed by default; the top-bar button opens and closes it with the keyboard and it is remembered`, async ({
    browser,
  }) => {
    const shared = sharedArtifact('doc', [], { markdown: TABLE_MD })
    const a = await open(browser, shared, viewport)
    const page = a.page
    await expectBarOpen(page, label, false)
    await expect(toolbar(page)).toHaveCount(0)
    // 押せる所は 24px 以上（WCAG 2.2 の 2.5.8）。スマホでは、開け閉めは「そのほかの操作」の中（2026-12-11）。
    const box = await (label === 'PC' ? toggle(page) : more(page)).boundingBox()
    expect(box && box.width >= 24 && box.height >= 24).toBe(true)
    await shoot(page, `${label}_閉じた`)

    // キーボードだけで開く（焦点が見える）。
    await flipBar(page, label, 'Enter', true)
    await expect(toolbar(page)).toBeVisible()
    if (label === 'PC') await expect(toggle(page)).toHaveAttribute('aria-controls', 'doc-format-bar')
    await shoot(page, `${label}_開いた`)

    // 開いた帯は1段（スマホでは折り返さずに横にスクロール）。
    const bar = await toolbar(page).evaluate((el) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return { height: r.height, wrap: s.flexWrap, scroll: el.scrollWidth > el.clientWidth, right: r.right }
    })
    expect(bar.right).toBeLessThanOrEqual(viewport.width + 0.5)
    if (label === 'phone') {
      expect(bar.wrap).toBe('nowrap')
      expect(bar.height).toBeLessThan(60)
      expect(bar.scroll).toBe(true)
      // 帯の右の端の道具（そのほか）も、横にスクロールして押せる。
      const more = toolbar(page).getByRole('button', { name: 'そのほか' })
      await more.scrollIntoViewIfNeeded()
      await expect(more).toBeInViewport()
    }

    // この端末で覚える（読み直しても開いたまま）。
    await page.reload()
    await expect(body(page)).toBeEditable()
    await expect(toolbar(page)).toBeVisible()
    await expectBarOpen(page, label, true)

    // Space でも閉じる。
    await flipBar(page, label, 'Space', false)
    await expect(toolbar(page)).toHaveCount(0)
    expect(a.problems).toEqual([])
    await a.context.close()
  })
}

test('closed bar: shortcuts and Markdown input rules still work, and Alt+F10 opens the bar and moves into it', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '在庫の報告です\n' })
  const a = await open(browser, shared, PHONE)
  const page = a.page
  await expect(toolbar(page)).toHaveCount(0)
  await body(page).focus()
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  // Markdown の入力の決まり: 「## 」で見出し、「- 」で箇条書き。
  await page.keyboard.type('## 見出しです')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- 一つめ')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  // 近道: 選んで ⌘B・⌘I。
  await page.keyboard.type('太い字')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press(`${mod}+b`)
  await page.keyboard.press(`${mod}+i`)
  await expect(body(page).locator('h2, h1').filter({ hasText: '見出しです' })).toHaveCount(1)
  await expect(body(page).locator('ul li')).toHaveText(['一つめ'])
  await expect(body(page).locator('strong em, em strong')).toHaveText('太い字')
  await expect.poll(() => roomJson(shared)).toContain('"bold"')
  expect(roomJson(shared)).toContain('"italic"')
  expect(roomJson(shared)).toContain('"heading"')
  expect(roomJson(shared)).toContain('"bulletList"')
  await expect(toolbar(page)).toHaveCount(0)

  // Alt+F10: 選びを外してから押すと、閉じた帯を開いて、帯の中へ移る。
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Alt+F10')
  await expect(toolbar(page)).toBeVisible()
  expect(await toolbar(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
  // Esc で本文へ戻る（帯は開いたまま）。
  await page.keyboard.press('Escape')
  await expect(body(page)).toBeFocused()
  // 開いた印は、スマホでは「そのほかの操作」の中に出る（2026-12-11）。
  await expectBarOpen(page, 'phone', true)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('narrow screen: the table scrolls sideways in its box, its columns keep a minimum width, the page does not', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: TABLE_MD })
  const a = await open(browser, shared, PHONE)
  const page = a.page
  const wrapper = body(page).locator('.tableWrapper')
  await expect(wrapper).toHaveCount(1)
  const m = await wrapper.evaluate((el) => {
    const cells = [...el.querySelectorAll('tr:first-child > :is(th, td)')].map((c) => c.getBoundingClientRect().width)
    const em = Number.parseFloat(getComputedStyle(el.querySelector('td') as Element).fontSize)
    return {
      overflow: getComputedStyle(el).overflowX,
      scroll: el.scrollWidth > el.clientWidth,
      minCell: Math.min(...cells),
      em,
      pageScroll: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
  expect(m.overflow).toBe('auto')
  expect(m.scroll).toBe(true)
  // 列の最小の幅（目安 8〜10em。8em）。
  expect(m.minCell).toBeGreaterThanOrEqual(m.em * 8 - 1)
  expect(m.pageScroll).toBeLessThanOrEqual(1)
  // 箱の中で横にスクロールできる。
  await wrapper.evaluate((el) => {
    el.scrollLeft = el.scrollWidth
  })
  expect(await wrapper.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await shoot(page, 'phone_表')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('wide screen and print: a six-column table fits its column as before (no cut-off columns, no sideways scroll)', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: TABLE_MD })
  const a = await open(browser, shared, PC)
  const fit = await tableFit(a.page)
  expect(fit.hidden).toBeLessThanOrEqual(1)
  expect(fit.right).toBeLessThanOrEqual(1)
  // 狭い画面で開いて印刷しても、表は切らない。
  await a.page.setViewportSize(PHONE)
  await a.page.emulateMedia({ media: 'print' })
  const printed = await tableFit(a.page)
  expect(printed.hidden).toBeLessThanOrEqual(1)
  expect(printed.right).toBeLessThanOrEqual(1)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('narrow screen, public read-only link: the table scrolls sideways in the same kind of box', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: PHONE })
  const page = await context.newPage()
  const cell = (text: string, header = false) => ({
    type: header ? 'tableHeader' : 'tableCell',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  const row = (texts: string[], header = false) => ({ type: 'tableRow', content: texts.map((x) => cell(x, header)) })
  await installFrameApi(page, {
    publicView: {
      title: '営業資料の見本集',
      kind: 'doc',
      content: {
        type: 'text',
        text: '一覧',
        blocks: [
          {
            type: 'table',
            content: [
              row(['#', '資料', '会社', '種類', '枚数', '根拠'], true),
              row([
                'A01',
                'ラッコキーワードサービス紹介資料',
                'ラッコ株式会社',
                '料金つき',
                '31',
                'Speaker Deck 閲覧数 6,233',
              ]),
            ],
          },
        ],
      },
      savedAt: new Date().toISOString(),
      expiresAt: null,
      notice: 'unverified_user_content',
    },
  })
  await page.goto('/s/Xq3_example')
  const wrapper = page.getByTestId('public-table-scroll')
  await expect(wrapper).toBeVisible()
  const m = await wrapper.evaluate((el) => {
    const cells = [...el.querySelectorAll('tr:first-child > :is(th, td)')].map((c) => c.getBoundingClientRect().width)
    return {
      overflow: getComputedStyle(el).overflowX,
      scroll: el.scrollWidth > el.clientWidth,
      minCell: Math.min(...cells),
      em: Number.parseFloat(getComputedStyle(el.querySelector('td') as Element).fontSize),
      pageScroll: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
  expect(m.overflow).toBe('auto')
  expect(m.scroll).toBe(true)
  expect(m.minCell).toBeGreaterThanOrEqual(m.em * 8 - 1)
  expect(m.pageScroll).toBeLessThanOrEqual(1)
  // 箱はキーボードで焦点を取り、矢印で横に動く（Safari でも焦点を取れるよう tabindex を持つ）。
  await expect(wrapper).toHaveRole('region')
  await expect(wrapper).toHaveAccessibleName('表')
  await expect(wrapper).toHaveAttribute('tabindex', '0')
  await wrapper.focus()
  await expect(wrapper).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => wrapper.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await shoot(page, 'phone_公開リンクの表')
  // 印刷では切らない（箱でスクロールせず、表は紙の幅に収まる）。
  await page.emulateMedia({ media: 'print' })
  const printed = await wrapper.evaluate((el) => ({
    scroll: el.scrollWidth - el.clientWidth,
    right: (el.querySelector('table') as Element).getBoundingClientRect().right,
    width: el.getBoundingClientRect().right,
  }))
  expect(printed.scroll).toBeLessThanOrEqual(1)
  expect(printed.right).toBeLessThanOrEqual(printed.width + 1)
  await context.close()
})
