import { type Browser, expect, type Locator, type Page, test } from '@playwright/test'
import { awarenessMessage } from '../packages/web/src/doc/room-relay'
import {
  HARUKA,
  MIO,
  OWNER,
  openAs,
  type Person,
  type SharedArtifact,
  editorText,
  sharedArtifact,
  watchErrors,
} from './fixtures/doc-api'

// 空の文書を、2人の利用者（別々のブラウザーの文脈＝別々のログイン）で開く（T1-9。SPEC 10.2 の判定）。
// T2a-5: 本文はエディター（Tiptap の編集する欄。role=textbox、名前は「本文」）になった。値は toHaveText で見る。
// 互いのカーソルと名前が見え、文字が同じになる。閲覧の人は打てない。オーナーが題を直すと、相手の題も変わる。
// 画面は本物（wrangler dev が配るビルド済みの束と CSP）。/api と部屋は fixtures/doc-api.ts の手元の代わり。
// 見本と並べる写真は、`DOC_SCREENSHOTS=<置き場>` を付けたときだけ撮る。

test.use({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })

async function open(browser: Browser, shared: SharedArtifact, person: Person) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const problems = watchErrors(page)
  await openAs(page, shared, person)
  await page.goto(`/d/${shared.artifact.id}`)
  return { page, context, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const cursorOf = (page: Page, person: Person) => page.locator(`[data-cursor="${person.id}"]`)

/** Tab だけで、目当ての所まで進む（マウスを使わない）。 */
async function tabTo(page: Page, target: Locator, max = 40) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(`Tab で届かなかった: ${target}`)
}

test('two people edit the same empty document: same text, and each sees the other’s cursor and name', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'editor' }])
  const owner = await open(browser, shared, OWNER)
  const editor = await open(browser, shared, HARUKA)

  for (const side of [owner, editor]) {
    await expect(body(side.page)).toBeEditable()
    await expect(side.page.getByRole('heading', { level: 1, name: '無題の文書' })).toBeVisible()
    await expect(side.page.getByText('保存済み')).toBeVisible()
  }

  // オーナーがキーボードで打つ → 相手に届く。
  await tabTo(owner.page, body(owner.page))
  await owner.page.keyboard.type('在庫を数えました。')
  await expect.poll(() => editorText(editor.page)).toBe('在庫を数えました。')

  // 相手が続きを打つ → オーナーに届く。
  await body(editor.page).click()
  await editor.page.keyboard.press('End')
  await editor.page.keyboard.type('ずれは1割ほど。')
  await expect.poll(() => editorText(owner.page)).toBe('在庫を数えました。ずれは1割ほど。')
  await expect.poll(() => editorText(editor.page)).toBe('在庫を数えました。ずれは1割ほど。')
  expect(shared.relay.text).toBe('在庫を数えました。ずれは1割ほど。')

  // 互いのカーソルと名前（名前は、部屋が権限の確かめで読んだ表示名を user.name に入れる）。
  await expect(cursorOf(owner.page, HARUKA)).toContainText('はるか')
  await expect(cursorOf(editor.page, OWNER)).toContainText('うめ')
  await expect(owner.page.getByRole('img', { name: '開いている人: はるか' })).toBeVisible()
  await expect(editor.page.getByRole('img', { name: '開いている人: うめ' })).toBeVisible()

  // 同時に打っても、最後は同じ文字になる。
  // 先に欄へフォーカスを戻す（ProseMirror は、フォーカスが戻った 20 ms 後に、覚えている選択を描き直す。同時に
  // Home を押すと、その描き直しで Home が消える）。エディターが Home を読んだのを見てから、2人で同時に打つ。
  // 読む前に相手の変更が届いた場合は、部屋の受け口が当てる前に読ませる（beforeApply）。
  const anchor = () =>
    owner.page.evaluate(
      () =>
        (document.querySelector('.ProseMirror') as unknown as { editor?: { state: { selection: { anchor: number } } } })
          .editor?.state.selection.anchor,
    )
  await body(owner.page).focus()
  // ProseMirror のフォーカスの後の描き直し（20 ms 後）が済むのを待つ。
  await owner.page.waitForTimeout(100)
  await owner.page.keyboard.press('Home')
  await expect.poll(anchor).toBe(1)
  await Promise.all([owner.page.keyboard.type('【報告】'), editor.page.keyboard.type('以上です。')])
  await expect.poll(async () => (await editorText(owner.page)) === (await editorText(editor.page))).toBe(true)
  await expect.poll(() => editorText(owner.page)).toMatch(/^【報告】在庫を数えました。/)
  await expect.poll(() => editorText(owner.page)).toMatch(/以上です。/)

  if (process.env.DOC_SCREENSHOTS) {
    await owner.page.screenshot({ path: `${process.env.DOC_SCREENSHOTS}/T1-9_01_文書_2人で編集_オーナー.png` })
    await editor.page.screenshot({ path: `${process.env.DOC_SCREENSHOTS}/T1-9_02_文書_2人で編集_相手.png` })
  }
  expect(owner.problems).toEqual([])
  expect(editor.problems).toEqual([])
  await owner.context.close()
  await editor.context.close()
})

test('a viewer cannot type; the owner renames from the top bar and the viewer’s title changes too', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'viewer' }])
  const owner = await open(browser, shared, OWNER)
  await expect(body(owner.page)).toBeEditable()
  await body(owner.page).click()
  await owner.page.keyboard.type('最初の一文。')
  const viewer = await open(browser, shared, MIO)

  await expect.poll(() => editorText(viewer.page)).toBe('最初の一文。')
  await expect(body(viewer.page)).not.toBeEditable()
  await expect(viewer.page.getByText('読むだけ', { exact: true })).toBeVisible()
  // キーボードで打とうとしても、何も変わらない（部屋にも、オーナーの画面にも届かない）。
  await body(viewer.page).focus()
  await viewer.page.keyboard.press('End')
  await viewer.page.keyboard.type('書きかえ')
  await viewer.page.keyboard.press('Backspace')
  await expect.poll(() => editorText(viewer.page)).toBe('最初の一文。')
  expect(shared.relay.text).toBe('最初の一文。')
  // 閲覧の人のカーソル（選んだ位置）は、オーナーに見える。
  await expect(cursorOf(owner.page, MIO)).toContainText('みお')

  // オーナーが上の帯から題を直す（キーボードだけ）。
  const titleButton = owner.page.getByRole('button', { name: /無題の文書/ })
  await titleButton.focus()
  await owner.page.keyboard.press('Enter')
  await owner.page.getByRole('menuitem', { name: '名前を変える' }).press('Enter')
  const titleField = owner.page.getByRole('textbox', { name: '題' })
  await expect(titleField).toBeFocused()
  await owner.page.keyboard.type('11月の在庫しらべ')
  await owner.page.keyboard.press('Enter')

  for (const side of [owner, viewer]) {
    await expect(side.page.getByRole('heading', { level: 1, name: '11月の在庫しらべ' })).toBeVisible()
    await expect(side.page.getByRole('button', { name: /11月の在庫しらべ/ })).toBeVisible()
  }
  await expect(viewer.page).toHaveTitle(/11月の在庫しらべ/)

  if (process.env.DOC_SCREENSHOTS) {
    await viewer.page.screenshot({ path: `${process.env.DOC_SCREENSHOTS}/T1-9_03_文書_閲覧の人.png` })
  }
  expect(owner.problems).toEqual([])
  expect(viewer.problems).toEqual([])
  await owner.context.close()
  await viewer.context.close()
})

test('loading, then a lapsed sign-in: the screen says so, keeps the text, and reconnects after signing in', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [])
  shared.ticketStatus.set(OWNER.id, 401)
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await openAs(page, shared, OWNER)
  await page.goto(`/d/${shared.artifact.id}`)
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('ログインし直してください')
  await expect(page.getByRole('link', { name: '別のタブでログインする' })).toHaveAttribute('target', '_blank')
  if (process.env.DOC_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.DOC_SCREENSHOTS}/T1-9_04_文書_ログインが切れた.png` })
  }
  // ログインし直した（券が出るようになった）後、「つなぎ直す」をキーボードで押す。
  shared.ticketStatus.delete(OWNER.id)
  await page.getByRole('button', { name: 'つなぎ直す' }).focus()
  await page.keyboard.press('Enter')
  await expect(body(page)).toBeEditable()
  await expect(alert).toBeHidden()
  // 絵だけのボタンにも、全部名前がある。
  const unnamed = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button, a[href], [role="button"]'))
      .filter((el) => !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent?.trim()))
      .map((el) => el.outerHTML.slice(0, 80)),
  )
  expect(unnamed).toEqual([])
  await context.close()
})

test('a forged name sent to the room is replaced: the other person sees the room’s name, never the forged one or an email', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: MIO, role: 'viewer' }])
  const owner = await open(browser, shared, OWNER)
  await expect(body(owner.page)).toBeEditable()
  await body(owner.page).click()
  await owner.page.keyboard.type('名前の試し')
  // 画面を通さずに、みおの接続から、偽の user（別の ID・社長という名前・メール）を部屋へ送る。
  const sent: (Uint8Array | string)[] = []
  const forger = shared.relay.attach({ userId: MIO.id, role: 'viewer', name: MIO.name }, (data) => sent.push(data))
  forger.receive(
    awarenessMessage([
      {
        clientId: 424242,
        clock: 1,
        state: {
          user: { id: 'u-boss', name: '社長', email: 'boss@example.com' },
          name: '社長',
          cursor: { anchor: shared.relay.position(0, 2), head: shared.relay.position(0, 2) },
        },
      },
    ]),
  )
  await expect(cursorOf(owner.page, MIO)).toContainText('みお')
  await expect(owner.page.locator('[data-cursor="u-boss"]')).toHaveCount(0)
  await expect(owner.page.getByText('社長')).toHaveCount(0)
  await expect(owner.page.getByText('boss@example.com')).toHaveCount(0)
  await expect(owner.page.getByRole('img', { name: '開いている人: みお' })).toBeVisible()
  forger.close()
  await expect(cursorOf(owner.page, MIO)).toHaveCount(0)
  expect(owner.problems).toEqual([])
  await owner.context.close()
})

test('pagehide takes my cursor back from the others at once; coming back from the back/forward cache shows it again', async ({
  browser,
}) => {
  const shared = sharedArtifact('doc', [{ person: HARUKA, role: 'editor' }])
  const owner = await open(browser, shared, OWNER)
  const editor = await open(browser, shared, HARUKA)
  await expect(body(editor.page)).toBeEditable()
  await body(editor.page).click()
  await editor.page.keyboard.type('ここにいます')
  await expect(cursorOf(owner.page, HARUKA)).toContainText('はるか')
  // 接続は開いたまま、pagehide だけを起こす（閉じる・離れるの合図）。部屋に届いて、相手から消える。
  await editor.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect(cursorOf(owner.page, HARUKA)).toHaveCount(0)
  // 写し（bfcache）から戻った合図で、カーソルを出し直す。
  await editor.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(cursorOf(owner.page, HARUKA)).toContainText('はるか')
  expect(owner.problems).toEqual([])
  expect(editor.problems).toEqual([])
  await owner.context.close()
  await editor.context.close()
})

test('the empty document, dark theme and phone width (screenshots only)', async ({ browser }) => {
  test.skip(!process.env.DOC_SCREENSHOTS, '写真を撮るときだけ（DOC_SCREENSHOTS）')
  const dir = process.env.DOC_SCREENSHOTS
  const shared = sharedArtifact('doc', [])
  const owner = await open(browser, shared, OWNER)
  await expect(body(owner.page)).toBeEditable()
  await owner.page.screenshot({ path: `${dir}/T1-9_00_文書_空.png` })
  const theme = await owner.page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  await owner.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await owner.page.screenshot({ path: `${dir}/T1-9_08_文書_空_暗い画面.png` })
  await owner.page.evaluate((value) => {
    if (value) document.documentElement.setAttribute('data-theme', value)
    else document.documentElement.removeAttribute('data-theme')
  }, theme)
  await owner.page.setViewportSize({ width: 390, height: 844 })
  await body(owner.page).click()
  await owner.page.keyboard.type('スマホの幅でも、同じエディターです。')
  await owner.page.screenshot({ path: `${dir}/T1-9_09_文書_スマホ幅.png` })
  await owner.context.close()
})
