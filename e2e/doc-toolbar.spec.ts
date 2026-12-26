import { type Browser, expect, type Page, test } from '@playwright/test'
import { docModel } from '../packages/editor/src/index'
import {
  editorText,
  HARUKA,
  keepFormatBarOpen,
  MIO,
  OWNER,
  openAs,
  type Person,
  type SharedArtifact,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'

// T2a-6: 道具の帯（上）と、文字を選ぶと出る浮く帯（SPEC v05 3章 T2a-6 の行の判定）。画面は本物（wrangler dev が配る
// ビルド済みの束と CSP）。部屋は、テストの中の部屋の代わり（room-relay）。帯の操作は、キーボードだけで行う（マウスの
// 試しは1本だけ別に置く）。写真は TOOLBAR_SCREENSHOTS にフォルダを渡したときだけ撮る。

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function open(browser: Browser, shared: SharedArtifact, person: Person, editable = true) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  await keepFormatBarOpen(context)
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, person)
  await page.goto(`/d/${shared.artifact.id}`)
  if (editable) await expect(body(page)).toBeEditable()
  else await expect(body(page)).toHaveAttribute('aria-readonly', 'true')
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: '文書の道具' })
const bubble = (page: Page) => page.getByRole('toolbar', { name: '選んだ文字の道具' })
/** 開いているリンクの窓（閉じた窓は、消える動きの間だけ残る）。 */
const linkWindow = (page: Page) => page.locator('[data-testid="link-popover"][data-state="open"]')
const mac = process.platform === 'darwin'
const mod = mac ? 'Meta' : 'Control'

/**
 * 1行の段落の頭・終わりへ（矢印を続けて押す。macOS の Chromium では Home・End が巻き取りになり、⌘+矢印も
 * 自動の操作では効かないことがあるため）。`shift` なら選びながら。
 */
async function lineEdge(page: Page, side: 'start' | 'end', shift = false, count = 30) {
  const key = `${shift ? 'Shift+' : ''}${side === 'start' ? 'ArrowLeft' : 'ArrowRight'}`
  for (let i = 0; i < count; i++) await page.keyboard.press(key)
}

/** 部屋の代わりが持つ文書（素の JSON のブロック）。 */
function roomNodes(shared: SharedArtifact) {
  return docModel.blocks(docModel.root(shared.relay.doc, shared.relay.tabId)).map((b) => docModel.toNode(b))
}
const roomJson = (shared: SharedArtifact) => JSON.stringify(roomNodes(shared))

/** 本文の、ある文字の後ろにカーソルを置く（キーだけ: 最初へ行き、右の矢印で進む）。 */
async function caretAt(page: Page, line: number, offset: number) {
  await body(page).focus()
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp')
  for (let i = 0; i < line; i++) await page.keyboard.press('ArrowDown')
  await lineEdge(page, 'start')
  for (let i = 0; i < offset; i++) await page.keyboard.press('ArrowRight')
}

/** いま焦点のある要素の、読み上げの名前（aria-label か文字）。 */
/** 前のメニューが閉じ終わるのを待つ（閉じる動きの間に開き直すと、Radix は最初の項目に焦点を入れないため）。 */
const menusClosed = (page: Page) => expect(page.locator('[role="menu"]')).toHaveCount(0)

const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return el?.getAttribute('aria-label') ?? el?.textContent?.trim() ?? ''
  })

test('keyboard only: every tool of the top toolbar is reached and works, and Esc goes back to the text', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '在庫の報告です\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await expect(toolbar(page)).toBeVisible()

  // Alt+F10 で帯へ。最初の道具（元に戻す）に焦点。帯の中で Tab が止まるのは1つだけ。
  await caretAt(page, 0, 2)
  await page.keyboard.press('Alt+F10')
  await expect(toolbar(page).getByRole('button', { name: '元に戻す' })).toBeFocused()
  await expect(toolbar(page).locator('[data-tool][tabindex="0"]')).toHaveCount(1)
  // 左右の矢印・End・Home で、全部の道具を回れる。
  const order: string[] = []
  for (let i = 0; i < 16; i++) {
    order.push(await focusedName(page))
    await page.keyboard.press('ArrowRight')
  }
  expect(order).toEqual([
    '元に戻す',
    'やり直す',
    '文字のスタイル。今は 本文',
    '太字',
    '斜体',
    '取り消し線',
    'コード',
    '箇条書き',
    '番号つき',
    'チェックリスト',
    'リンク',
    '表',
    '囲み', // TE-3
    '画像', // T2a-7
    '画像の一覧', // T2b-5
    'そのほかの道具（引用、コードのかたまり、区切り線）',
  ])
  await expect(toolbar(page).getByRole('button', { name: '元に戻す' })).toBeFocused() // 最後の次は最初
  await page.keyboard.press('End')
  await expect(toolbar(page).getByRole('button', { name: /そのほかの道具/ })).toBeFocused()
  await page.keyboard.press('Home')
  await expect(toolbar(page).getByRole('button', { name: '元に戻す' })).toBeFocused()
  // Esc で本文へ。カーソルは元の所（2文字目の後ろ）。
  await page.keyboard.press('Escape')
  await expect(body(page)).toBeFocused()
  await page.keyboard.type('X')
  await expect.poll(() => shared.relay.text).toBe('在庫X の報告です'.replace(' ', ''))

  // 見出し（文字のスタイルのメニュー。Enter で開くと最初の項目に焦点）。
  await page.keyboard.press('Alt+F10') // 前に居た道具（元に戻す）へ戻る
  await expect(toolbar(page).getByRole('button', { name: '元に戻す' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitemradio', { name: '本文' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: '見出し1' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: '見出し2' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeFocused() // 選んだら本文へ
  await expect.poll(() => roomNodes(shared)[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } })
  await expect(toolbar(page).getByRole('button', { name: '文字のスタイル。今は 見出し2' })).toBeVisible()
  // Esc でやめると、メニューのボタンへ戻り、何も変わらない。
  await menusClosed(page)
  await page.keyboard.press('Alt+F10')
  await expect(toolbar(page).getByRole('button', { name: /文字のスタイル/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitemradio', { name: '本文' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(toolbar(page).getByRole('button', { name: /文字のスタイル/ })).toBeFocused()
  await expect(toolbar(page)).toBeVisible() // メニューの Esc で、帯は閉じない
  expect(roomNodes(shared)[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } })
  await page.keyboard.press('Escape')
  await expect(body(page)).toBeFocused()

  // 本文に戻す → 箇条書き → 番号つき → チェックリスト（どれもキーだけ）。
  const pressTool = async (name: string | RegExp) => {
    await menusClosed(page)
    await page.keyboard.press('Alt+F10')
    for (let i = 0; i < 16; i++) {
      const n = await focusedName(page)
      if (typeof name === 'string' ? n === name : name.test(n)) break
      await page.keyboard.press('ArrowRight')
    }
    const at = await focusedName(page)
    if (typeof name === 'string') expect(at).toBe(name)
    else expect(at).toMatch(name)
    await page.keyboard.press('Enter')
  }
  await pressTool(/文字のスタイル/)
  await expect(page.getByRole('menuitemradio', { name: '本文' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('paragraph')
  await pressTool('箇条書き')
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('bulletList')
  await expect(toolbar(page).getByRole('button', { name: '箇条書き' })).toHaveAttribute('aria-pressed', 'true')
  await pressTool('番号つき')
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('orderedList')
  await pressTool('チェックリスト')
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('taskList')
  await pressTool('チェックリスト')
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('paragraph')

  // 書式（文字を選んで、上の帯から）。
  await body(page).focus()
  await lineEdge(page, 'end')
  await lineEdge(page, 'start', true)
  for (const name of ['太字', '斜体', '取り消し線']) await pressTool(name)
  await expect.poll(() => roomJson(shared)).toContain('"bold"')
  expect(roomJson(shared)).toContain('"italic"')
  expect(roomJson(shared)).toContain('"strike"')
  // コードは、ほかの書式と重ならない（文書の決まり）。
  await pressTool('コード')
  await expect.poll(() => roomJson(shared)).toContain('"code"')
  expect(roomJson(shared)).not.toContain('"bold"')

  // 元に戻す・やり直す（文字を選んでいる間の Alt+F10 は浮く帯へ行くので、先に選ぶのをやめる）。
  await page.keyboard.press('ArrowRight')
  await pressTool('元に戻す')
  await expect.poll(() => roomJson(shared)).not.toContain('"code"')
  await pressTool('やり直す')
  await expect.poll(() => roomJson(shared)).toContain('"code"')

  // 表（メニュー）: 入れる → 中で行を足す → 表を消す。
  await lineEdge(page, 'end')
  await pressTool('表')
  await expect(page.getByRole('menuitem', { name: '表を入れる（3行3列）' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => roomNodes(shared).some((n) => n.type === 'table')).toBe(true)
  const rows = () => (roomNodes(shared).find((n) => n.type === 'table')?.content ?? []).length
  expect(rows()).toBe(3)
  await pressTool('表')
  // 表の中では「表を入れる」は押せない（飛ばされる）。最初の項目は「上に行を足す」。
  await expect(page.getByRole('menuitem', { name: '上に行を足す' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '下に行を足す' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(rows).toBe(4)
  await pressTool('表')
  await expect(page.getByRole('menuitem', { name: '上に行を足す' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(page.getByRole('menuitem', { name: '表を消す' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => roomNodes(shared).some((n) => n.type === 'table')).toBe(false)

  // そのほか: 引用。
  await pressTool(/そのほかの道具/)
  await expect(page.getByRole('menuitemcheckbox', { name: '引用' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => roomNodes(shared).some((n) => n.type === 'blockquote')).toBe(true)

  expect(a.problems).toEqual([])
  await a.context.close()
})

test('keyboard only: links follow the editor rule (refused with the reason), from the toolbar and with Ctrl/⌘+K', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '参考の資料\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page

  // 文字を選ばずに、上の帯のリンク → 表示する文字も聞く。
  await caretAt(page, 0, 5)
  await page.keyboard.press('Alt+F10')
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
  await expect(toolbar(page).getByRole('button', { name: 'リンク' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(linkWindow(page).getByLabel('表示する文字')).toBeFocused()
  await page.keyboard.type('手引き')
  await page.keyboard.press('Tab')
  await expect(linkWindow(page).getByLabel('リンク先（URL）')).toBeFocused()
  await page.keyboard.type('javascript:alert(1)')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('このリンク先は使えません')
  await expect(linkWindow(page).getByLabel('リンク先（URL）')).toHaveAttribute('aria-invalid', 'true')
  expect(roomJson(shared)).not.toContain('"link"')
  await linkWindow(page).getByLabel('リンク先（URL）').fill('')
  await page.keyboard.type('#手順')
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeFocused()
  await expect.poll(() => roomJson(shared)).toContain('"href":"#手順"')
  await expect.poll(() => shared.relay.text).toBe('参考の資料手引き')

  // 文字を選んで Ctrl/⌘+K → 浮く帯のリンクの窓。スキームの無い URL には https:// が付く。
  await lineEdge(page, 'start')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press(`${mod}+k`)
  await expect(linkWindow(page).getByLabel('リンク先（URL）')).toBeFocused()
  await expect(linkWindow(page).getByLabel('表示する文字')).toHaveCount(0)
  await page.keyboard.type('example.com/a')
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeFocused()
  await expect.poll(() => roomJson(shared)).toContain('"href":"https://example.com/a"')

  // リンクの中で Ctrl/⌘+K → 今の行き先が入っていて、Esc でやめると本文へ戻る。外すこともできる。
  await lineEdge(page, 'start')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press(`${mod}+k`)
  await expect(linkWindow(page).getByLabel('リンク先（URL）')).toHaveValue('https://example.com/a')
  await page.keyboard.press('Escape')
  await expect(body(page)).toBeFocused()
  // 開いてすぐの Esc も、何回でも本文へ戻る（T2a-12: 窓の閉じる動きの間に、キーで開いたことを忘れて帯のボタンへ
  // 焦点が行く回があった。動きの速さで揺れるので、続けて何回か試す）。
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press(`${mod}+k`)
    await expect(linkWindow(page).getByLabel('リンク先（URL）')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(body(page)).toBeFocused()
    await expect(linkWindow(page)).toHaveCount(0)
  }
  await page.keyboard.press(`${mod}+k`)
  await expect(linkWindow(page).getByLabel('リンク先（URL）')).toBeFocused()
  await page.keyboard.press('Tab') // URL の欄の次は「リンクを外す」
  await expect(page.getByRole('button', { name: 'リンクを外す' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeFocused()
  await expect.poll(() => roomJson(shared)).not.toContain('example.com')
  // 描かれたリンクは、決まりの rel を持つ（# は同じページの中なので rel を付けない）。
  await expect(body(page).locator('a[href="#手順"]')).toHaveCount(1)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('keyboard only: the link window opened from the toolbar button goes back to that button on Esc, every time (T2a-12)', async ({
  browser,
}) => {
  // ⌘K で開いたときは本文へ戻る（上の試し）。帯のボタンから開いてやめたときは、ボタンへ戻る（Radix の既定）。
  const shared = sharedArtifact('doc', [], { markdown: '参考の資料\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await caretAt(page, 0, 5)
  await page.keyboard.press('Alt+F10')
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
  const button = toolbar(page).getByRole('button', { name: 'リンク' })
  await expect(button).toBeFocused()
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Enter')
    await expect(linkWindow(page).getByLabel('表示する文字')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(button).toBeFocused()
    await expect(linkWindow(page)).toHaveCount(0)
  }
  expect(roomJson(shared)).not.toContain('"link"')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('keyboard only: the selection toolbar appears for selected text, is reached with Alt+F10, and Esc hides it', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '在庫の報告です\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await caretAt(page, 0, 0)
  await expect(bubble(page)).toHaveCount(0)
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight')
  await expect(bubble(page)).toBeVisible()
  // 帯は選んだ範囲の上にある（上の帯と重ならない）。
  const sel = await page.evaluate(() => {
    const r = window.getSelection()?.getRangeAt(0).getBoundingClientRect()
    return r ? { top: r.top, left: r.left } : null
  })
  const box = await bubble(page).boundingBox()
  const top = await page.getByTestId('doc-toolrow').boundingBox()
  expect(sel && box && top).toBeTruthy()
  if (sel && box && top) {
    expect(box.y + box.height).toBeLessThanOrEqual(sel.top)
    expect(box.y).toBeGreaterThanOrEqual(top.y + top.height)
  }
  // Alt+F10 で浮く帯へ（最初はコメント。T2a-8 から押せる。押すと右の欄に下書きが出る。ここでは押さずに先へ。
  // 押したときは e2e/doc-comments が見る）。
  await page.keyboard.press('Alt+F10')
  const comment = bubble(page).getByRole('button', { name: /コメント/ })
  await expect(comment).toBeFocused()
  await expect(comment).not.toHaveAttribute('aria-disabled', 'true')
  expect(roomJson(shared)).not.toContain('"marks"')
  // 太字 → 本文へ戻り、選んだ範囲はそのまま。
  await page.keyboard.press('ArrowRight')
  await expect(bubble(page).getByRole('button', { name: '太字' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeFocused()
  await expect.poll(() => roomJson(shared)).toContain('"bold"')
  await expect(bubble(page).getByRole('button', { name: '太字' })).toHaveAttribute('aria-pressed', 'true')
  // 斜体・取り消し線・コードも、帯の中を動いて押せる（前に居た道具を覚えている）。
  // コードは、ほかの書式と重ならない（文書の決まり。コードにすると太字などは外れる）。
  for (const [name, mark] of [
    ['斜体', 'italic'],
    ['取り消し線', 'strike'],
    ['コード', 'code'],
  ] as const) {
    await page.keyboard.press('Alt+F10')
    await page.keyboard.press('ArrowRight')
    await expect(bubble(page).getByRole('button', { name })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(body(page)).toBeFocused()
    await expect.poll(() => roomJson(shared)).toContain(`"${mark}"`)
  }
  expect(roomJson(shared)).not.toContain('"bold"')
  // 浮く帯の中から Esc → 本文へ。本文で Esc → 浮く帯が隠れる。選び直すと出る。
  await page.keyboard.press('Alt+F10')
  await page.keyboard.press('Escape')
  await expect(body(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(bubble(page)).toHaveCount(0)
  await page.keyboard.press('Shift+ArrowRight')
  await expect(bubble(page)).toBeVisible()
  // カーソルだけにすると消える。Tab で本文から浮く帯へも行ける。
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Tab')
  await expect(bubble(page).getByRole('button', { name: 'コード' })).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('ArrowRight')
  await expect(bubble(page)).toHaveCount(0)
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('review 1: inside a code block, the link button is not pressable and Ctrl/⌘+K opens nothing', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '```\ncode\n```\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await body(page).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
  expect(shared.relay.text).toBe('code')
  await page.keyboard.press(`${mod}+k`)
  await expect(page.getByTestId('link-popover')).toHaveCount(0)
  await expect(toolbar(page).getByRole('button', { name: 'リンク' })).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Alt+F10')
  await page.keyboard.press('End')
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft') // そのほか → 画像の一覧（T2b-5）→ 画像（T2a-7）→ 囲み（TE-3）→ 表 → リンク
  await expect(toolbar(page).getByRole('button', { name: 'リンク' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('link-popover')).toHaveCount(0)
  expect(shared.relay.text).toBe('code')
  expect(roomJson(shared)).not.toContain('"link"')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('review 1: the selection toolbar hidden with Esc stays hidden while another person types in the paragraph', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '在庫の報告です\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await caretAt(page, 0, 2)
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(bubble(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bubble(page)).toHaveCount(0)
  for (const ch of ['x', 'y']) {
    shared.relay.roomEdit(({ blocks }) => {
      const first = blocks[0] as (typeof blocks)[number]
      docModel.textOf(first, true)?.insert(0, ch)
    })
    await expect.poll(() => editorText(page)).toContain(`${ch}`)
    await page.waitForTimeout(150)
    await expect(bubble(page)).toHaveCount(0)
  }
  // その人が選び直すと戻る。
  await page.keyboard.press('Shift+ArrowRight')
  await expect(bubble(page)).toBeVisible()
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('with the mouse: selecting text shows the selection toolbar; its buttons keep the selection', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [], { markdown: '在庫の報告です\n' })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  await body(page).locator('p').first().dblclick()
  await expect(bubble(page)).toBeVisible()
  await bubble(page).getByRole('button', { name: '太字' }).click()
  await expect.poll(() => roomJson(shared)).toContain('"bold"')
  await expect(bubble(page)).toBeVisible()
  await bubble(page).getByRole('button', { name: '斜体' }).click()
  await expect.poll(() => roomJson(shared)).toContain('"italic"')
  await toolbar(page).getByRole('button', { name: '箇条書き' }).click()
  await expect.poll(() => roomNodes(shared)[0]?.type).toBe('bulletList')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('read-only people (viewer, commenter) get no toolbar; the viewer gets no selection toolbar, the commenter only the comment button', async ({
  browser,
}) => {
  const shared = sharedArtifact(
    'doc',
    [
      { person: HARUKA, role: 'viewer' },
      { person: MIO, role: 'commenter' },
    ],
    { markdown: '読むだけの文書です\n' },
  )
  for (const person of [HARUKA, MIO]) {
    const v = await open(browser, shared, person, false)
    await expect.poll(() => editorText(v.page)).toBe('読むだけの文書です')
    await expect(toolbar(v.page)).toHaveCount(0)
    await body(v.page).focus()
    await lineEdge(v.page, 'start')
    await lineEdge(v.page, 'end', true)
    await v.page.keyboard.press('Alt+F10')
    await v.page.keyboard.press(`${mod}+k`)
    if (person === HARUKA) await expect(bubble(v.page)).toHaveCount(0)
    else {
      // コメントの人（T2a-8）: 選んだ文字にコメントできる（コメントだけの浮く帯）。書式とリンクは出ない。
      // 読むだけの欄にはカーソルが無く、矢印キーでは選べない（分かっている制限。T2a-8 の報告）。マウスで選んだのと同じ形で選ぶ。
      await body(v.page).selectText()
      await expect(bubble(v.page).getByRole('button')).toHaveText(['コメント'])
      await v.page.keyboard.press(`${mod}+k`)
    }
    await expect(v.page.getByTestId('link-popover')).toHaveCount(0)
    expect(shared.relay.text).toBe('読むだけの文書です')
    expect(v.problems).toEqual([])
    await v.context.close()
  }
})

test('the toolbar stays under the top bar while the document scrolls', async ({ browser }) => {
  const markdown = Array.from({ length: 80 }, (_, i) => `段落${i + 1}です。`).join('\n\n')
  const shared = sharedArtifact('doc', [], { markdown })
  const a = await open(browser, shared, OWNER)
  const before = await toolbar(a.page).boundingBox()
  await a.page.mouse.wheel(0, 2000)
  await a.page.waitForTimeout(100)
  const after = await toolbar(a.page).boundingBox()
  expect(before && after).toBeTruthy()
  if (before && after) expect(Math.abs(after.y - before.y)).toBeLessThan(2)
  expect(await editorText(a.page)).toContain('段落80です。')
  expect(a.problems).toEqual([])
  await a.context.close()
})

test('screenshots of the toolbars, light and dark (only with TOOLBAR_SCREENSHOTS)', async ({ browser }) => {
  const dir = process.env.TOOLBAR_SCREENSHOTS
  test.skip(!dir, 'TOOLBAR_SCREENSHOTS にフォルダを渡したときだけ撮る')
  const markdown =
    '## 分かったこと\n\n3つの店の在庫を、2週間かけて数えました。帳簿と実際の数が合わない品は、全体の1割ほどでした。\n\n- 入荷した日のうちに、帳簿へ入れる\n- 棚の番号を、3つの店で同じ決まりにそろえる\n\n- [x] 3つの店の数をまとめる\n- [ ] 12月の数え直しの日を決める\n\n| 店 | 数えた品 | ずれた品 |\n| - | - | - |\n| 東の店 | 420 | 29 |\n| 西の店 | 400 | 64 |\n\nくわしい手順は [棚おろしの手引き](https://example.com/guide) にまとめました。\n'
  const shared = sharedArtifact('doc', [], { markdown })
  const a = await open(browser, shared, OWNER)
  const page = a.page
  const shoot = async (name: string) => {
    await page.waitForTimeout(400) // 開く動きが終わってから撮る
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  for (const scheme of ['light', 'dark'] as const) {
    if (scheme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
    await body(page).focus()
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowDown')
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight')
    for (let i = 0; i < 22; i++) await page.keyboard.press('Shift+ArrowRight')
    await expect(bubble(page)).toBeVisible()
    await shoot(`T2a-6_${scheme === 'light' ? '01_明るい' : '04_暗い'}_道具の帯と浮く帯`)
    await page.keyboard.press('Alt+F10')
    await page.keyboard.press('ArrowRight')
    await shoot(`T2a-6_${scheme === 'light' ? '02_明るい' : '05_暗い'}_キーボードで浮く帯へ`)
    await page.keyboard.press('Escape')
    await page.keyboard.press(`${mod}+k`)
    await page.keyboard.type('javascript:alert(1)')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toBeVisible()
    await shoot(`T2a-6_${scheme === 'light' ? '03_明るい' : '06_暗い'}_リンクの決まり`)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Alt+F10')
    await page.keyboard.press('Escape')
  }
  await a.context.close()
  // 読むだけの人（帯が無い）。
  const viewerShared = sharedArtifact('doc', [{ person: HARUKA, role: 'viewer' }], { markdown })
  const v = await open(browser, viewerShared, HARUKA, false)
  await v.page.screenshot({ path: `${dir}/T2a-6_07_明るい_読むだけの人.png` })
  await v.context.close()
})
