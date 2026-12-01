// キーボード（T2b-4。SPEC v06 の T2b-4 の行、v04 の対応表 D21）。
//
// 見ること:
// (1) 読むだけの欄でも、キーボードで文字を選べる。コメントの役割の人が、キーボードだけで、選んだ文字にコメントできる
//     （矢印で動き、Shift+矢印で選び、`C` か、Tab で届く浮く帯の「コメント」）。止め置きの viewer.test.tsx#c-key
//     （選んだ所で C を押すと、コメントを書く欄が開く）の作り直しも、ここ。
// (2) 1文字のキー（一覧の `D`・`B`・`/`）。打つ欄では効かない。設定の「表示」で切ると効かない。
// (3) 一覧の表（リスト表示）を、矢印で動ける。Shift+F10 で、その行のメニューが開く。
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test'
import { editorText, MIO, openAs, sharedArtifact } from './fixtures/doc-api'
import { installListApi, SAMPLE_FOLDERS, sampleItems } from './fixtures/list-api'
import { installSettingsApi } from './fixtures/settings-api'
import { storageKey } from '../packages/shared/src/product'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const TEXT = '在庫の報告です。ここに大事な言葉があります。'

/** コンソールのエラーと画面の中の例外を集める。 */
function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    // Firefox: ページを移る途中で、読みかけの書体が止められた（NS_BINDING_ABORTED）。テストが移った都合で、画面の不具合
    // ではない（e2e/fixtures/board.ts と同じ扱い）。
    if (/downloadable font: download failed .* status=2152398850 /.test(msg.text())) return
    problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

/** Tab だけで、目当ての所まで進む（マウスを使わない）。 */
async function tabTo(page: Page, target: Locator, { max = 80 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(
    `Tab で届かなかった: ${target} / 今の焦点: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}`,
  )
}

async function press(page: Page, key: string, times: number) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key)
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const bubble = (page: Page) => page.getByRole('toolbar', { name: '選んだ文字の道具' })
const selected = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? '')

async function openDoc(browser: Browser, role: 'commenter' | 'viewer', singleKeys = true) {
  const shared = sharedArtifact('doc', [{ person: MIO, role }], { markdown: `${TEXT}\n` })
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  // 1文字のキーを切った人（設定の画面で切るのは (2) の1本目で見る。ここでは置き場に直に入れる）。
  if (!singleKeys) await context.addInitScript((key) => localStorage.setItem(key, 'off'), storageKey('single-keys'))
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, MIO)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect.poll(() => editorText(page)).toBe(TEXT)
  return { page, context, problems, shared }
}

/** 本文まで Tab で入り、「大事な言葉」を矢印と Shift+矢印だけで選ぶ。 */
async function selectByKeys(page: Page) {
  await tabTo(page, body(page))
  await expect(body(page)).toHaveAttribute('aria-readonly', 'true')
  // 最初の → は、最初の文字の前にカーソルを置く（見えるカーソルの棒が出る）。
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.doc-ro-caret')).toBeVisible()
  await press(page, 'ArrowRight', TEXT.indexOf('大事'))
  await press(page, 'Shift+ArrowRight', '大事な言葉'.length)
  await expect.poll(() => selected(page)).toBe('大事な言葉')
  // 選んでいる間は、棒は消える（選んだ範囲の色で見える）。
  await expect(page.locator('.doc-ro-caret')).toBeHidden()
}

test('(1) keyboard only: a commenter selects text in the read-only body with Shift+arrows and comments with C', async ({
  browser,
}) => {
  const mio = await openDoc(browser, 'commenter')
  const { page } = mio
  await selectByKeys(page)
  await expect(bubble(page).getByRole('button')).toHaveText(['コメント'])
  // 選び直し: Shift+← で1字減り、Shift+→ で戻る。欄の外へは出ない（最後で → を押しても、選択は欄の中）。
  await page.keyboard.press('Shift+ArrowLeft')
  await expect.poll(() => selected(page)).toBe('大事な言')
  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => selected(page)).toBe('大事な言葉')

  // C（1文字のキー）で、選んだ文字へのコメントの下書きが開き、書く欄に焦点が移る。
  await page.keyboard.press('c')
  const draft = page.getByTestId('comment-draft')
  await expect(draft.getByLabel('コメントを付けた文字')).toHaveText('大事な言葉')
  const box = draft.getByRole('textbox', { name: '選んだ文字へのコメント' })
  await expect(box).toBeFocused()
  // 書く欄では c は字になる（1文字のキーは打つ欄では効かない）。
  await page.keyboard.type('ここはcで言い換えたい')
  await expect(box).toHaveValue('ここはcで言い換えたい')
  await tabTo(page, draft.getByRole('button', { name: '投稿する' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary').getByText('ここはcで言い換えたい')).toBeVisible()
  expect(mio.shared.comments.threads[0]?.quote).toBe('大事な言葉')
  // 本文は変わらない（読むだけ）。
  expect(mio.shared.relay.text).toContain(TEXT)
  expect(mio.problems).toEqual([])
  await mio.context.close()
})

test('(1) keyboard only: Tab from the selection reaches the floating "コメント" button; ⌘/Ctrl+A selects only the body', async ({
  browser,
}) => {
  const mio = await openDoc(browser, 'commenter')
  const { page } = mio
  await selectByKeys(page)
  // 落ちたときだけ、焦点の場所と浮く帯の有無を記録に残す（TF-4。全体の回でだけ落ちていた元を追うため）。
  const where = () =>
    page.evaluate(() => ({
      active: document.activeElement?.outerHTML.slice(0, 200) ?? null,
      bubble: document.querySelectorAll('[data-testid="doc-selection-toolbar"]').length,
      selected: window.getSelection()?.toString() ?? '',
    }))
  const before = await where()
  await page.keyboard.press('Tab')
  try {
    await expect(bubble(page).getByRole('button', { name: 'コメント' })).toBeFocused()
  } catch (error) {
    await test.info().attach('tf-4-focus', {
      body: JSON.stringify({ beforeTab: before, afterTab: await where() }, null, 2),
      contentType: 'application/json',
    })
    throw error
  }
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('comment-draft').getByLabel('コメントを付けた文字')).toHaveText('大事な言葉')

  // 全部を選ぶ: ページ全体ではなく、本文だけ。
  await body(page).focus()
  await page.keyboard.press('ControlOrMeta+a')
  await expect.poll(() => selected(page)).toBe(TEXT)
  expect(mio.problems).toEqual([])
  await mio.context.close()
})

test('(1) a viewer can select by keyboard too, but gets no comment button, and C does nothing', async ({ browser }) => {
  const viewer = await openDoc(browser, 'viewer')
  const { page } = viewer
  await selectByKeys(page)
  await expect(bubble(page)).toHaveCount(0)
  await page.keyboard.press('c')
  await expect(page.getByTestId('comment-draft')).toHaveCount(0)
  expect(viewer.problems).toEqual([])
  await viewer.context.close()
})

test('(1) in a long read-only document, the page follows the caret as ↓ moves it past the screen (review 1)', async ({
  browser,
}) => {
  const lines = Array.from({ length: 80 }, (_, i) => `${i + 1}行めの段落です。`)
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'viewer' }], { markdown: `${lines.join('\n\n')}\n` })
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 700 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, MIO)
  await page.goto(`/d/${shared.artifact.id}`)
  await expect(page.getByText('80行めの段落です。')).toBeAttached()
  /** 本文の欄を含む、送れる所の送った量の合計（文書の画面がどこで送るかに頼らない）。 */
  const scrolled = () =>
    page.evaluate(() => {
      let total = window.scrollY
      for (let el = document.querySelector('.doc-editor')?.parentElement; el; el = el.parentElement)
        total += el.scrollTop
      return total
    })
  await tabTo(page, body(page))
  const start = await scrolled()
  await press(page, 'ArrowDown', 60)
  const caret = page.locator('.doc-ro-caret')
  await expect(caret).toBeVisible()
  await expect(caret).toBeInViewport()
  expect(await scrolled()).toBeGreaterThan(start + 300)
  // Shift+↓ で選び続けても、動く端が見えている（選んだ範囲の終わりの行が画面の中）。
  await press(page, 'Shift+ArrowDown', 15)
  const focusLine = await page.evaluate(() => {
    const sel = window.getSelection()
    const node = sel?.focusNode
    const el = node?.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null)
    const box = el?.getBoundingClientRect()
    return box ? { top: box.top, bottom: box.bottom, height: window.innerHeight } : null
  })
  expect(focusLine).not.toBeNull()
  expect(focusLine?.bottom ?? 0).toBeGreaterThan(0)
  expect(focusLine?.top ?? 1e9).toBeLessThan(focusLine?.height ?? 0)
  // 最後の行で ↓ は、ブラウザーの既定（ページを送る）に任せる（止めて動けなくしない）。
  await page.keyboard.press('ControlOrMeta+ArrowDown')
  await page.keyboard.press('ArrowDown')
  expect(problems).toEqual([])
  await context.close()
})

test('(2) D, B and / on the list; not while typing in the search box; off in Display settings means off', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  const store = await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  const creates = () => store.calls.filter((c) => c.method === 'POST' && c.path === '/api/artifacts')
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  const search = page.getByRole('searchbox', { name: '題から探す' })
  await expect(search).toHaveAttribute('aria-keyshortcuts', '/')
  await expect(page.getByRole('button', { name: /^文書/ })).toHaveAttribute('aria-keyshortcuts', 'd')

  // / で探す欄へ。欄の中では d も b も字になる（作らない）。
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await page.keyboard.type('db')
  await expect(search).toHaveValue('db')
  expect(creates()).toHaveLength(0)
  await search.fill('')

  // 欄を出て（Tab）、D で文書を作る。
  await page.keyboard.press('Tab')
  await page.keyboard.press('d')
  await expect(page).toHaveURL(/\/d\/new-doc$/)
  expect(creates()).toHaveLength(1)
  expect(creates()[0]?.body).toMatchObject({ kind: 'doc' })
  // 修飾キーつき（Ctrl+B など）は、1文字のキーではない。
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+b')
  await page.keyboard.press('Shift+B')
  expect(creates()).toHaveLength(1)
  await page.keyboard.press('b')
  await expect(page).toHaveURL(/\/b\/new-board$/)
  expect(creates()[1]?.body).toMatchObject({ kind: 'board' })

  // 設定の「表示」で切る（キーボードで）。
  const settings = await context.newPage()
  const settingsProblems = watchErrors(settings)
  await installSettingsApi(settings)
  await settings.goto('/settings')
  const toggle = settings.getByRole('switch', { name: '1文字のキーを使う' })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await tabTo(settings, toggle, { max: 120 })
  await settings.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toggle).toContainText('オフ')
  await settings.close()

  // 切った後は、D・B・/ のどれも効かない（読み上げにも伝えない）。
  await page.goto('/')
  await expect(page.getByRole('link', { name: '見積もりの下書き' })).toBeVisible()
  await expect(search).not.toHaveAttribute('aria-keyshortcuts', /./)
  for (const key of ['d', 'b', '/']) await page.keyboard.press(key)
  await expect(search).not.toBeFocused()
  await expect(page).toHaveURL(/\/$/)
  expect(creates()).toHaveLength(2)
  expect(problems).toEqual([])
  expect(settingsProblems).toEqual([])
  await context.close()
})

test('(2) with single keys off, C does nothing in a read-only document, but Ctrl/⌘+Alt+M still comments', async ({
  browser,
}) => {
  const mio = await openDoc(browser, 'commenter', false)
  const { page } = mio
  await selectByKeys(page)
  await page.keyboard.press('c')
  await expect(page.getByTestId('comment-draft')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+Alt+m')
  await expect(page.getByTestId('comment-draft').getByLabel('コメントを付けた文字')).toHaveText('大事な言葉')
  expect(mio.problems).toEqual([])
  await mio.context.close()
})

test('(3) the list table moves with the arrows; Shift+F10 opens the row menu; menu keys do not move the rows', async ({
  page,
}) => {
  const problems = watchErrors(page)
  await installListApi(page, { items: sampleItems(), folders: SAMPLE_FOLDERS })
  await page.goto('/')
  await page
    .getByRole('radio', { name: 'リスト表示' })
    .or(page.getByRole('button', { name: 'リスト表示' }))
    .click()
  const table = page.getByRole('table')
  await expect(table).toBeVisible()
  // 並びは画面の順（ピン留めが先など）で読む。
  await expect(table.locator('tbody tr')).toHaveCount(sampleItems().length)
  const titles = await table.locator('tbody tr th a').allTextContents()
  const link = (title: string) => table.getByRole('link', { name: title, exact: true })
  const menu = (title: string) => table.getByRole('button', { name: `${title} のメニュー` })

  await tabTo(page, link(titles[0]))
  await page.keyboard.press('ArrowDown')
  await expect(link(titles[1])).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(menu(titles[1])).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu(titles[2])).toBeFocused()
  await page.keyboard.press('End')
  await expect(menu(titles[titles.length - 1])).toBeFocused()
  // 最後の行の「⋯」で ↓: メニューは開かない（レビュー1）。
  await page.keyboard.press('ArrowDown')
  await expect(menu(titles[titles.length - 1])).toBeFocused()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.keyboard.press('Home')
  await expect(menu(titles[0])).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(link(titles[0])).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(link(titles[0])).toBeFocused()

  // Shift+F10: その行のメニューが開き、最初の項目に焦点。メニューの中の ↓ は、表の行を動かさない。
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Shift+F10')
  const items = page.getByRole('menuitem')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu(titles[1])).toBeFocused()
  expect(problems).toEqual([])
})
