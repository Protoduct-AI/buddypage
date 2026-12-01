import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, share, signIn, UME } from './fixtures/board'

// T2b-13: コメントの出方（D10）とページの幅（D22）。本物の Worker（本物の部屋・D1）で、
// - 幅 360〜1920 px の全部で、横にはみ出さず、本文と横のコメント（カード・アイコン）が重ならない（3つの幅の設定ごと）。
// - 広い画面ではカードが印の高さに並び、狭い画面では余白のアイコン。どちらも押すと右の欄でスレッドが開く。
// - 幅の設定は文書に付く: 持ち主が「…」で選ぶと、ほかの人が開いても同じ幅（見る人ごとではない）。
// 写真: 環境変数 DOC_LAYOUT_SHOTS（ファイル名の頭）があれば、広い・狭い × 明るい・暗い を撮る。

const SIZES = [360, 390, 600, 768, 1024, 1080, 1280, 1440, 1680, 1920]
const body = (page: Page) => page.getByRole('textbox', { name: /^本文/ })
const margin = (page: Page) => page.getByRole('region', { name: '本文のコメント' })

async function comment(page: Page, word: string, text: string) {
  // 前のコメントの下書きの欄から、本文へ戻ってから選ぶ（本文に焦点が無いと、エディターは選んだ範囲を読まない）。
  await body(page).focus()
  await page.evaluate((w) => {
    const root = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    for (const p of root.querySelectorAll('p')) {
      const node = p.firstChild
      if (!(node instanceof Text) || !node.data.includes(w)) continue
      const at = node.data.indexOf(w)
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + w.length)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
      return
    }
    throw new Error(`no paragraph has ${w}`)
  }, word)
  await page.getByRole('toolbar', { name: '選んだ文字の道具' }).getByRole('button', { name: 'コメント' }).click()
  await expect(page.getByTestId('comment-draft')).toContainText(word)
  await page.getByRole('textbox', { name: '選んだ文字へのコメント' }).fill(text)
  await page.getByTestId('comment-draft').getByRole('button', { name: '投稿する' }).click()
  await expect(page.locator(`.doc-editor [data-comment-thread]`, { hasText: word })).toHaveCount(1)
}

/** 画面の様子: 横のはみ出し、本文・横のコメントの箱、印の高さ。 */
function measure(page: Page) {
  return page.evaluate(async () => {
    // 幅の変化 → 置き方 → 測り直し は数フレームかかる。3フレーム待ってから読む。
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r))
    const box = (el: Element | null) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top + window.scrollY, bottom: r.bottom + window.scrollY }
    }
    const items = [...document.querySelectorAll('[data-margin-card], [data-margin-icon]')].map((el) => ({
      ids: (el.getAttribute('data-margin-card') ?? el.getAttribute('data-margin-icon') ?? '').split(' '),
      ...box(el)!,
    }))
    const marks = Object.fromEntries(
      [...document.querySelectorAll('.doc-editor [data-comment-thread]')].map((el) => [
        el.getAttribute('data-comment-thread'),
        box(el)!.top,
      ]),
    )
    return {
      viewport: window.innerWidth,
      scrollWidth: document.scrollingElement!.scrollWidth,
      page: document.querySelector('[data-testid="doc-page"]')?.getAttribute('data-comment-placement') ?? null,
      body: box(document.querySelector('.doc-editor'))!,
      title: box(document.querySelector('[data-testid="doc-page"] h1'))!,
      items,
      marks,
    }
  })
}

test('幅 360〜1920 px × ふつう・広い・いっぱい: はみ出さず、本文と横のコメントが重ならない。カードは印の高さ', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser, UME, { width: 1440, height: 900 })
  const made = await api<{ id: string }>(owner.page, 'POST', '/api/artifacts', {
    kind: 'doc',
    title: '幅とコメントの試し',
  })
  const id = made.json.id
  await owner.page.goto(`${REAL}/d/${id}`)
  await expect(body(owner.page)).toBeEditable()
  await body(owner.page).click()
  for (const line of [
    '在庫の報告です。今月は倉庫を二つに分けました。',
    '入荷は火曜と金曜です。大事な言葉はここにあります。',
    '最後の段落。返品の決まりを見直します。',
  ]) {
    await owner.page.keyboard.type(line)
    await owner.page.keyboard.press('Enter')
  }
  await comment(owner.page, '倉庫', '倉庫の名前を決めたい')
  await comment(
    owner.page,
    '大事な言葉',
    'ここは太字にしませんか。長めのコメントで、カードの中で3行までに収まるかを見ます。',
  )
  await comment(owner.page, '返品', '返品の期限は14日？')
  // コメントの欄を閉じてから比べる（下書きの欄が開いている）。
  await owner.page.getByRole('button', { name: 'コメントの欄を隠す' }).click()

  for (const width of ['normal', 'wide', 'full'] as const) {
    if (width !== 'normal') {
      await owner.page.getByRole('button', { name: 'そのほかの操作' }).click()
      await owner.page.getByRole('menuitemradio', { name: width === 'wide' ? '広い' : 'いっぱい' }).click()
      await expect(owner.page.locator(`[data-page-width="${width}"]`)).toHaveCount(1)
    }
    for (const size of SIZES) {
      const started = Date.now()
      await owner.page.setViewportSize({ width: size, height: 900 })
      // 幅を変えた後、置き方と測り直しが落ち着くまで待つ（続けて2回測って同じで、3つが出て、最初のものが印の高さ）。
      let last = ''
      await expect
        .poll(
          async () => {
            const now = await measure(owner.page)
            const key = JSON.stringify(now)
            const same = key === last
            last = key
            const top = [...now.items].sort((a, b) => a.top - b.top)[0]
            if (!same || now.items.flatMap((x) => x.ids).length !== 3 || !top) return 'not yet'
            return Math.abs(top.top - (now.marks[top.ids[0]!] ?? Number.NaN)) <= 4 ? 'ok' : 'not yet'
          },
          { message: `${width} ${size}`, intervals: [50, 50, 100, 100, 250] },
        )
        .toBe('ok')
      const m = await measure(owner.page)
      if (process.env.DOC_LAYOUT_TIMING) console.log(`timing ${width} ${size} ${Date.now() - started}ms`)
      const label = `${width} ${size}px (${m.page})`
      // 横にはみ出さない（巻き取りが出ない）。
      expect(m.scrollWidth, label).toBeLessThanOrEqual(m.viewport)
      expect(m.body.left, label).toBeGreaterThanOrEqual(0)
      expect(m.body.right, label).toBeLessThanOrEqual(m.viewport)
      // 横のコメント: 画面の中、本文の右（重ならない）、互いに重ならない。
      for (const item of m.items) {
        expect(item.left, label).toBeGreaterThanOrEqual(m.body.right)
        expect(item.right, label).toBeLessThanOrEqual(m.viewport)
      }
      const sorted = [...m.items].sort((a, b) => a.top - b.top)
      for (let i = 1; i < sorted.length; i++)
        expect(sorted[i]!.top, label).toBeGreaterThanOrEqual(sorted[i - 1]!.bottom)
      // カードは印の高さから（重なりでずらす分を除き、最初のカードは印のすぐ横）。アイコンも同じ。
      const first = sorted[0]!
      expect(Math.abs(first.top - m.marks[first.ids[0]!]!), label).toBeLessThanOrEqual(4)
      // 置き方: 広い画面はカード、狭い画面はアイコン（境目は page-layout.test.ts）。
      if (size <= 768) expect(m.page, label).toBe('icons')
      if (size >= 1024) expect(m.page, label).toBe('cards')
      // 本文の幅（ふつう 720・広い 960。いっぱいは残りの全部。カードを出すときは 640 まで狭める）。
      const bodyWidth = m.body.right - m.body.left
      if (width === 'normal') expect(bodyWidth, label).toBeLessThanOrEqual(720.5)
      if (width === 'wide') expect(bodyWidth, label).toBeLessThanOrEqual(960.5)
      if (m.page === 'cards') expect(bodyWidth, label).toBeGreaterThanOrEqual(639.5)
      if (width === 'wide' && size >= 1680) expect(bodyWidth, label).toBeGreaterThan(959)
      if (width === 'full' && size >= 1680) expect(bodyWidth, label).toBeGreaterThan(960)
    }
  }
  // 戻す（後のテストの写真は、ふつうで撮る）。
  await owner.page.setViewportSize({ width: 1440, height: 900 })
  await owner.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await owner.page.getByRole('menuitemradio', { name: 'ふつう' }).click()
  await expect(owner.page.locator('[data-page-width="normal"]')).toHaveCount(1)

  // カードを押すと、右の欄でそのスレッドが開く。
  await margin(owner.page)
    .getByRole('button', { name: /返品の期限は14日/ })
    .click()
  await expect(owner.page.getByRole('complementary').getByText('返品の期限は14日？')).toBeVisible()
  await owner.page.getByRole('button', { name: 'コメントの欄を隠す' }).click()

  // 狭い画面: アイコンを押しても、同じく欄で開く。
  await owner.page.setViewportSize({ width: 390, height: 844 })
  await expect(margin(owner.page)).toHaveAttribute('data-placement', 'icons')
  await margin(owner.page).getByRole('button', { name: 'この行のコメントを開く' }).first().click()
  await expect(owner.page.getByRole('complementary').getByText('倉庫の名前を決めたい')).toBeVisible()
  // 狭い画面では、欄が上の帯に重なる。欄の中の「閉じる」で閉じる。
  await owner.page.getByRole('complementary').getByRole('button', { name: 'コメントを閉じる' }).click()

  const shots = process.env.DOC_LAYOUT_SHOTS
  if (shots) {
    const light = await owner.page.evaluate(() => document.documentElement.getAttribute('data-theme') ?? '')
    for (const theme of ['light', 'dark'] as const) {
      await owner.page.evaluate(
        (t) => document.documentElement.setAttribute('data-theme', t),
        theme === 'dark' ? 'u-c-dark' : light,
      )
      await owner.page.setViewportSize({ width: 1440, height: 900 })
      await expect(margin(owner.page)).toHaveAttribute('data-placement', 'cards')
      await owner.page.screenshot({ path: `${shots}_広い_${theme === 'dark' ? '暗い' : '明るい'}.png` })
      await owner.page.setViewportSize({ width: 390, height: 844 })
      await expect(margin(owner.page)).toHaveAttribute('data-placement', 'icons')
      await owner.page.screenshot({ path: `${shots}_狭い_${theme === 'dark' ? '暗い' : '明るい'}.png` })
    }
  }
  expect(owner.problems).toEqual([])
  expect(owner.external).toEqual([])
  await owner.context.close()
})

test('幅の設定は文書に付く: 持ち主が「広い」にすると、ほかの人が開いても広い。閲覧の人は変えられない', async ({
  browser,
}) => {
  const viewer = await signIn(browser, HARUKA, { width: 1600, height: 900 })
  const owner = await signIn(browser, UME, { width: 1600, height: 900 })
  const made = await api<{ id: string }>(owner.page, 'POST', '/api/artifacts', { kind: 'doc', title: '幅は文書に付く' })
  const id = made.json.id
  await share(owner.page, id, HARUKA, 'viewer')
  await owner.page.goto(`${REAL}/d/${id}`)
  await expect(body(owner.page)).toBeEditable()
  await owner.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await owner.page.getByRole('menuitemradio', { name: '広い' }).click()
  await expect(owner.page.locator('[data-page-width="wide"]')).toHaveCount(1)
  await expect
    .poll(async () => (await api<{ pageWidth: string }>(owner.page, 'GET', `/api/artifacts/${id}`)).json.pageWidth)
    .toBe('wide')

  await viewer.page.goto(`${REAL}/d/${id}`)
  await expect(body(viewer.page)).toBeVisible()
  await expect(viewer.page.locator('[data-page-width="wide"]')).toHaveCount(1)
  const width = await viewer.page.locator('.doc-editor').evaluate((el) => el.getBoundingClientRect().width)
  expect(width).toBeGreaterThan(959)
  expect(width).toBeLessThanOrEqual(960.5)
  // 閲覧の人のメニューには、幅の切り替えが無い。経路を直に呼んでも断られる。
  await viewer.page.getByRole('button', { name: 'そのほかの操作' }).click()
  await expect(viewer.page.getByRole('menu')).toBeVisible()
  await expect(viewer.page.getByRole('menuitemradio')).toHaveCount(0)
  await viewer.page.keyboard.press('Escape')
  const denied = await api(viewer.page, 'PUT', `/api/artifacts/${id}/page-width`, { pageWidth: 'full' })
  expect(denied.status).toBe(403)
  expect(owner.problems).toEqual([])
  expect(viewer.problems).toEqual([])
  await owner.context.close()
  await viewer.context.close()
})
