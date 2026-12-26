import { type Browser, expect, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/index'
import { MIO, OWNER, openAs, type Person, type SharedArtifact, sharedArtifact, watchErrors } from './fixtures/doc-api'

// 本人の要望（2026-12-11。iPhone の幅 約390px）:
//   1. 上の帯の題が「ハッカ…」と3字しか見えない。狭い画面では「文字の大きさ（書式の道具）」と「コメント」を右端の
//      「…」に入れ、題を8〜10字ほど見せる。題を押すと全文が見える（題のメニューの先頭）。
//   2. スマホでリンクを押すと、カーソルとキーボードが出るだけ。押したら下に小さな吹き出し（短いURL・開く・編集）。
//      キーボードは出さない。外を押すか字を打てば今までどおり編集。読むだけのときは押せばそのまま開く。
//      パソコンの動きは変えない。

const PHONE = { width: 390, height: 844 }
const PC = { width: 1280, height: 900 }
const TITLE = 'ハッカソン参加者への案内と当日の進め方'
const LINK_MD =
  '集合の前に読んでください。\n\n案内は [当日の案内のページ](https://example.com/guide/) にあります。\n\n最後の段落です。\n'

async function open(browser: Browser, shared: SharedArtifact, person: Person, viewport = PHONE) {
  const phone = viewport.width < 640
  const context = await browser.newContext({ locale: 'ja-JP', viewport, hasTouch: phone, isMobile: phone })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, person)
  // 外のリンク先（example.com）は、本物に行かずに小さな頁を返す。
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>guide</title><p>guide</p>' }),
  )
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(body(page)).toBeVisible()
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const link = (page: Page) => body(page).getByRole('link', { name: '当日の案内のページ' })
const bubble = (page: Page) => page.getByTestId('link-tap')
const more = (page: Page) => page.getByRole('button', { name: 'そのほかの操作' })
const roomJson = (shared: SharedArtifact) =>
  JSON.stringify(docModel.blocks(docModel.root(shared.relay.doc, shared.relay.tabId)).map((b) => docModel.toNode(b)))
/** 焦点が本文（打てる欄）にあるか。あればスマホではキーボードが出る。 */
const focusInEditor = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement
    return !!el && (el as HTMLElement).isContentEditable
  })
/** 焦点が字を打つ欄（本文・入力欄）にあるか。 */
const focusInTextField = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return !!el && (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
  })

function longTitled(kind: 'doc' = 'doc', markdown = LINK_MD, members: SharedArtifact['members'] = []) {
  const shared = sharedArtifact(kind, members, { markdown })
  shared.artifact.title = TITLE
  return shared
}

test('phone top bar: the title shows 8+ characters; text size and comments move into the "…" menu; tapping the title shows the full title', async ({
  browser,
}) => {
  const shared = longTitled()
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await expect(body(page)).toBeEditable()
  const trigger = page.getByRole('button', { name: `${TITLE}（題のメニュー）` })
  await expect(trigger).toBeVisible()
  // 帯からは外れている。
  await expect(page.getByRole('button', { name: '書式の道具' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'コメントの欄を出す' })).toHaveCount(0)
  // 見えている字の数（題の箱の右端より内に収まる字。省略の「…」が重なる最後の1字は数えない）。
  const shown = await trigger.locator('span.truncate').evaluate((span) => {
    const box = span.getBoundingClientRect()
    const text = span.firstChild as Text
    let inside = 0
    for (let i = 0; i < (text.textContent ?? '').length; i++) {
      const range = document.createRange()
      range.setStart(text, i)
      range.setEnd(text, i + 1)
      if (range.getBoundingClientRect().right <= box.right + 0.5) inside += 1
    }
    return Math.max(0, inside - 1)
  })
  expect(shown).toBeGreaterThanOrEqual(8)
  // 帯は画面の幅に収まる（横にはみ出さない）。
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)

  // 題を押すと、メニューの先頭に全文。
  await trigger.tap()
  await expect(page.getByTestId('title-menu-full')).toHaveText(TITLE)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  // 「…」の先頭に、書式の道具とコメント（キーボードでも使える）。
  await more(page).focus()
  await page.keyboard.press('Enter')
  const items = page.getByRole('menu').getByRole('menuitemcheckbox')
  await expect(items.nth(0)).toHaveAccessibleName('書式の道具')
  await expect(items.nth(1)).toHaveAccessibleName('コメント')
  await expect(items.nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.getByRole('complementary').getByRole('button', { name: 'コメントを閉じる' })).toBeVisible()
  await page.getByRole('complementary').getByRole('button', { name: 'コメントを閉じる' }).tap()
  // 書式の道具を、メニューから開く（押せる所は 24px 以上）。
  await more(page).tap()
  const formatItem = page.getByRole('menuitemcheckbox', { name: '書式の道具' })
  const box = await formatItem.boundingBox()
  expect(box && box.height >= 24).toBe(true)
  await formatItem.tap()
  await expect(page.getByRole('toolbar', { name: '文書の道具' })).toBeVisible()
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('PC top bar: text size and comments stay in the bar, and the title menu does not repeat the title', async ({
  browser,
}) => {
  const shared = longTitled()
  const a = await open(browser, shared, OWNER, PC)
  const page = a.page
  await expect(page.getByRole('button', { name: '書式の道具' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'コメントの欄を出す' })).toBeVisible()
  await more(page).click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'コメント' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: `${TITLE}（題のメニュー）` }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(page.getByTestId('title-menu-full')).toHaveCount(0)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('phone link tap: a bubble with the short URL, Open and Edit appears under the link, and no keyboard comes up', async ({
  browser,
}) => {
  const shared = longTitled()
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await expect(body(page)).toBeEditable()
  await link(page).tap()
  await expect(bubble(page)).toBeVisible()
  // キーボードは出ない（焦点は本文にも入力欄にも無い）。
  expect(await focusInTextField(page)).toBe(false)
  await expect(bubble(page)).toContainText('example.com/guide')
  // 吹き出しはリンクの下（出るときの動きが終わってから測る）。
  const linkBox = await link(page).boundingBox()
  await expect
    .poll(async () => ((await bubble(page).boundingBox())?.y ?? 0) - ((linkBox?.y ?? 0) + (linkBox?.height ?? 0)))
    .toBeGreaterThanOrEqual(-1)
  // 「開く」: 新しいタブ、rel=noopener noreferrer。押せる所は 24px 以上。
  const openLink = page.getByTestId('link-tap-open')
  await expect(openLink).toHaveAttribute('href', 'https://example.com/guide/')
  await expect(openLink).toHaveAttribute('target', '_blank')
  await expect(openLink).toHaveAttribute('rel', 'noopener noreferrer')
  for (const target of [openLink, page.getByTestId('link-tap-edit')]) {
    const b = await target.boundingBox()
    expect(b && b.width >= 24 && b.height >= 24).toBe(true)
  }
  const [popup] = await Promise.all([page.context().waitForEvent('page'), openLink.tap()])
  await expect(popup).toHaveURL('https://example.com/guide/')
  await popup.close()
  await expect(bubble(page)).toHaveCount(0)

  // Esc で閉じる。
  await link(page).tap()
  await expect(bubble(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bubble(page)).toHaveCount(0)

  // 外を押すと閉じて、押した所は今までどおり編集（本文に焦点が入る）。吹き出しは下に出るので、上の段落を押す。
  await link(page).tap()
  await expect(bubble(page)).toBeVisible()
  await body(page).getByText('集合の前に読んでください。').tap()
  await expect(bubble(page)).toHaveCount(0)
  await expect.poll(() => focusInEditor(page)).toBe(true)
  expect(roomJson(shared)).toContain('https://example.com/guide/')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('phone link tap: typing a letter closes the bubble and goes back to editing; Edit changes the link', async ({
  browser,
}) => {
  const shared = longTitled()
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await expect(body(page)).toBeEditable()
  // 先に本文に焦点を入れておく（打っている途中でリンクを押した形）。
  await body(page).getByText('集合の前に読んでください。').tap()
  await expect.poll(() => focusInEditor(page)).toBe(true)
  await link(page).tap()
  await expect(bubble(page)).toBeVisible()
  expect(await focusInTextField(page)).toBe(false)
  await page.keyboard.type('x')
  await expect(bubble(page)).toHaveCount(0)
  await expect.poll(() => focusInEditor(page)).toBe(true)
  await expect.poll(() => roomJson(shared)).toContain('x')

  // 編集: リンクの窓の中身が出て、リンク先を変えられる（ここで初めて入力欄に焦点）。
  await link(page).tap()
  await page.getByTestId('link-tap-edit').tap()
  const url = bubble(page).getByLabel('リンク先（URL）')
  await expect(url).toHaveValue('https://example.com/guide/')
  await url.fill('https://example.com/new')
  await bubble(page).getByRole('button', { name: '保存する' }).tap()
  await expect(bubble(page)).toHaveCount(0)
  await expect(link(page)).toHaveAttribute('href', 'https://example.com/new')
  await expect.poll(() => roomJson(shared)).toContain('https://example.com/new')
  expect(roomJson(shared)).not.toContain('https://example.com/guide/')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('phone link tap, read-only: tapping the link opens it directly (no bubble)', async ({ browser }) => {
  const shared = longTitled('doc', LINK_MD, [{ person: MIO, role: 'viewer' }])
  const a = await open(browser, shared, MIO)
  const page = a.page
  await expect(link(page)).toBeVisible()
  await expect(body(page)).not.toBeEditable()
  const [popup] = await Promise.all([page.context().waitForEvent('page'), link(page).tap()])
  await expect(popup).toHaveURL('https://example.com/guide/')
  await popup.close()
  await expect(bubble(page)).toHaveCount(0)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('PC link click: places the cursor as before, no bubble', async ({ browser }) => {
  const shared = longTitled()
  const a = await open(browser, shared, OWNER, PC)
  const page = a.page
  await expect(body(page)).toBeEditable()
  await link(page).click()
  await expect.poll(() => focusInEditor(page)).toBe(true)
  await expect(bubble(page)).toHaveCount(0)
  expect(page.context().pages()).toHaveLength(1)
  expect(a.problems).toEqual([])
  await a.context.close()
})

const TWO_LINKS_MD =
  '## 当日の流れ\n\n最初に [当日の案内のページ](https://example.com/guide/) を読む。\n\n次に [申し込みの窓](https://example.com/form) を開く。\n\n戻るときは [上の見出し](#当日の流れ) へ。\n'

/** 指の動きを直に送る（長押し・なぞり。Playwright の tap は押してすぐ離すだけ）。 */
async function touch(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, holdMs: number) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
  if (to.x !== from.x || to.y !== from.y) {
    for (let i = 1; i <= 4; i++) {
      const p = { x: from.x + ((to.x - from.x) * i) / 4, y: from.y + ((to.y - from.y) * i) / 4 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [p] })
    }
  }
  if (holdMs > 0) await page.waitForTimeout(holdMs)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

test('phone link tap: tapping another link switches the bubble; long press and swipe do not open it; an in-document link jumps in the same tab', async ({
  browser,
}) => {
  const shared = longTitled('doc', TWO_LINKS_MD)
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await expect(body(page)).toBeEditable()
  const first = body(page).getByRole('link', { name: '当日の案内のページ' })
  const second = body(page).getByRole('link', { name: '申し込みの窓' })
  const inDoc = body(page).getByRole('link', { name: '上の見出し' })

  // 本文に焦点がある状態でリンクを押し、開いたまま別のリンクを押す: 吹き出しはそちらに替わる（1つだけ）。
  await body(page).getByRole('heading', { name: '当日の流れ' }).tap()
  await expect.poll(() => focusInEditor(page)).toBe(true)
  // 吹き出しは下に出るので、下のリンク B から押して、上のリンク A へ押し替える。
  await second.tap()
  await expect(bubble(page)).toContainText('example.com/form')
  await first.tap()
  await expect(bubble(page)).toHaveCount(1)
  await expect(bubble(page)).toContainText('example.com/guide')
  expect(await focusInTextField(page)).toBe(false)
  // 押す前の焦点（本文）を引き継ぐので、Esc で本文へ戻る。
  await page.keyboard.press('Escape')
  await expect(bubble(page)).toHaveCount(0)
  await expect.poll(() => focusInEditor(page)).toBe(true)

  // 長押し（800ms）となぞり（40px）では出さない（ブラウザーに任せる）。
  const box = (await first.boundingBox())!
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await touch(page, center, center, 800)
  await page.waitForTimeout(200)
  await expect(bubble(page)).toHaveCount(0)
  await touch(page, center, { x: center.x, y: center.y + 40 }, 0)
  await page.waitForTimeout(200)
  await expect(bubble(page)).toHaveCount(0)

  // 文書の中の場所（#…）: 「開く」は新しいタブにしない。
  await inDoc.tap()
  await expect(bubble(page)).toBeVisible()
  const openLink = page.getByTestId('link-tap-open')
  await expect(openLink).toHaveAttribute('href', '#当日の流れ')
  expect(await openLink.getAttribute('target')).toBeNull()
  expect(await openLink.getAttribute('rel')).toBeNull()
  await openLink.tap()
  await expect(bubble(page)).toHaveCount(0)
  expect(page.context().pages()).toHaveLength(1)
  expect(a.problems).toEqual([])
  await a.context.close()
})
