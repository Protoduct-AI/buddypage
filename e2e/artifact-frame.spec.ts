import { expect, type Locator, type Page, test } from '@playwright/test'
import { installFrameApi, VIDEO_HASH } from './fixtures/artifact-api'

// 文書の外枠（上の帯・共有のメニュー・版の履歴）と、読むだけの表示（公開リンク）を、本物の Chromium で動かす（T1-6b）。
// 画面は本物（wrangler dev が、本物の安全のヘッダーつきで配るビルド済みの束）。/api と公開リンクの JSON・添付だけを
// fixtures/artifact-api.ts が答える。見本と並べる写真は、`FRAME_SCREENSHOTS=<置き場>` を付けたときだけ撮る。

test.use({ locale: 'ja-JP' })

/** Tab だけで、目当ての所まで進む（マウスを使わない）。 */
async function tabTo(page: Page, target: Locator, { back = false, max = 60 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(`Tab で届かなかった: ${target}`)
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

test('keyboard only: share with a person, make a public link (URL shown once), and close back to Share', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const store = await installFrameApi(page)
  await page.goto('/d/d-report')
  const share = page.getByRole('button', { name: '共有', exact: true })
  await expect(share).toBeVisible()

  await tabTo(page, share)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '共有' })
  await expect(dialog).toBeVisible()
  // 開いたときの焦点は「人を足す」の欄。
  await expect(dialog.getByRole('textbox', { name: '足す人のメールアドレス' })).toBeFocused()
  await page.keyboard.type('souta@example.com')
  // 共有の一覧を読み終えるまで「足す」は押せない（読み込み中の Enter は送られない）。押せるようになってから Enter。
  await expect(dialog.getByRole('button', { name: '足す', exact: true })).toBeEnabled()
  await page.keyboard.press('Enter')
  // メールで足すと招待になる（TM-2）。リンクの箱と「招待中（メール）」の行が出る。
  await expect(dialog.getByRole('button', { name: 'souta@example.com への招待: 編集できる' })).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '招待のリンク' })).toHaveValue(/\/invite#/)
  expect(store.calls.find((c) => c.method === 'POST')?.body).toEqual({ email: 'souta@example.com', role: 'editor' })

  // 「リンクを知っている人」へ。丸い選択は矢印で動くが、それだけでは変えない（「この設定にする」で決める）。
  await tabTo(page, dialog.getByRole('radio', { name: /足した人だけ/ }))
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(dialog.getByRole('radio', { name: /リンクを知っている人/ })).toBeChecked()
  expect(store.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  await tabTo(page, dialog.getByRole('button', { name: 'この設定にする' }))
  await page.keyboard.press('Enter')
  const url = dialog.getByRole('textbox', { name: '公開リンクの URL' })
  await expect(url).toHaveValue(/\/s\//)
  await expect(dialog.getByText('この URL は、持ち主だけが、あとでこの窓からもう一度コピーできます。')).toBeVisible()

  // Esc で閉じると「共有」に戻る。開き直すと URL はもう出ない。
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(share).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByText(/公開リンクがあります/)).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '公開リンクの URL' })).toHaveCount(0)
  expect(problems).toEqual([])
})

test('keyboard only: open version history from the menu and restore a version', async ({ page }) => {
  const problems = watchErrors(page)
  const store = await installFrameApi(page)
  await page.goto('/d/d-report')
  const more = page.getByRole('button', { name: 'そのほかの操作' })
  await tabTo(page, more)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  // キーボードで開いたメニューは、最初の項目（版の履歴）に焦点を置く。矢印を押すと次へ進むので押さない。
  await expect(page.getByRole('menuitem', { name: '版の履歴' })).toBeFocused()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('complementary', { name: '版の履歴' })
  // 焦点は欄の見出しへ移る。
  await expect(panel.getByRole('heading', { name: '版の履歴' })).toBeFocused()
  const restoreButton = panel.getByRole('button', { name: /^版 5（.+）に戻す$/ })
  await tabTo(page, restoreButton)
  // やめると、焦点は押したボタンへ戻る（何も送らない）。
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alertdialog', { name: '版 5 に戻しますか' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toBeHidden()
  await expect(restoreButton).toBeFocused()
  expect(store.calls.some((c) => c.method === 'POST' && c.path.endsWith('/restore'))).toBe(false)
  await page.keyboard.press('Enter')
  // 戻す前に確かめの窓が出る（段1は前の版の中身を見られないため）。キーボードだけで決められる。
  const confirm = page.getByRole('alertdialog', { name: '版 5 に戻しますか' })
  await expect(confirm).toBeVisible()
  await tabTo(page, confirm.getByRole('button', { name: 'この版に戻す' }))
  await page.keyboard.press('Enter')
  await expect(confirm).toBeHidden()
  await expect(page.getByText('版 5 に戻しました')).toBeVisible()
  expect(store.calls.some((c) => c.method === 'POST' && c.path.endsWith('/versions/5/restore'))).toBe(true)
  await expect(panel.getByText('版 5 に戻した')).toBeVisible()
  // Esc で閉じて、焦点はメニューのボタンへ戻る。
  await panel.getByRole('heading', { name: '版の履歴' }).focus()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(more).toBeFocused()
  expect(problems).toEqual([])
})

test('external sharing off: the link choice is not offered and the reason is shown', async ({ page }) => {
  await installFrameApi(page, { external: false })
  await page.goto('/d/d-report')
  await page.getByRole('button', { name: '共有', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '共有' })
  await expect(dialog.getByText('管理者が、組織の外への共有を止めています。リンクでの共有はできません。')).toBeVisible()
  await expect(dialog.getByRole('radio', { name: /リンクを知っている人/ })).toHaveCount(0)
})

test('roles: a viewer sees no Share and is told "閲覧のみ"', async ({ page }) => {
  await installFrameApi(page, { role: 'viewer' })
  await page.goto('/d/d-report')
  await expect(page.getByText('閲覧のみ')).toBeVisible()
  await expect(page.getByRole('button', { name: '共有', exact: true })).toHaveCount(0)
})

test('every button has a name (top bar, share, history)', async ({ page }) => {
  await installFrameApi(page)
  await page.goto('/d/d-report')
  await expect(page.getByRole('button', { name: '共有', exact: true })).toBeVisible()
  const unnamed = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('button, a[href], [role="button"]'))
        .filter(
          (node) =>
            !(node.getAttribute('aria-label') || node.getAttribute('aria-labelledby') || node.textContent?.trim()),
        )
        .map((node) => node.outerHTML.slice(0, 120)),
    )
  expect(await unnamed()).toEqual([])
  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' })).toBeVisible()
  expect(await unnamed()).toEqual([])
})

const PUBLIC_VIEW = {
  title: '在庫しらべの報告（11月）',
  kind: 'doc',
  content: {
    type: 'text',
    text: '3つの店の在庫を、2週間かけて数えました。帳簿と実際の数が合わない品は、全体の1割ほどでした。\n\nずれの多くは、入荷した日に帳簿へ入れていないことが原因です。',
  },
  savedAt: new Date(Date.now() - 22 * 60_000).toISOString(),
  expiresAt: null,
  notice: 'unverified_user_content',
}

test('public link: title, the unverified notice, and the body; a stopped link says only that it cannot be used', async ({
  page,
}) => {
  const problems = watchErrors(page)
  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1, name: '在庫しらべの報告（11月）' })).toBeVisible()
  await expect(page.getByRole('note')).toHaveText('利用者が作った未検証の内容です。運営は中身を確かめていません。')
  // ボタンは、足元の言語の切り替え（SPEC_i18n_v01 A4）だけ。
  await expect(page.locator('button:not([data-slot="language-footer"] *)')).toHaveCount(0)
  await expect(page.locator('[data-slot="language-footer"]').getByRole('button')).toHaveCount(10)
  expect(problems).toEqual([])

  await page.unrouteAll()
  await installFrameApi(page, { publicView: null })
  await page.goto('/s/gone')
  await expect(page.getByRole('heading', { level: 1, name: 'このリンクは使えません' })).toBeVisible()
})

test('public link: a video embedded in the page plays, even though the attachment itself has a strict CSP', async ({
  page,
}) => {
  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // 段1の中身には、まだ添付が無い（素の文字だけ）。公開リンクの画面（本物の CSP）に、その版の添付の動画を
  // 埋めて、再生が始まることを確かめる（段2a で中身に動画が入ったときの前提）。
  const pageCsp = await page.evaluate(async () =>
    (await fetch(location.href, { headers: { accept: 'text/html' } })).headers.get('content-security-policy'),
  )
  expect(pageCsp).toContain("media-src 'self'")
  const src = `/s/Xq3_example/attachments/${VIDEO_HASH}`
  const started = await page.evaluate(async (videoSrc) => {
    const video = document.createElement('video')
    video.muted = true
    video.src = videoSrc
    document.querySelector('main')?.append(video)
    await video.play()
    return true
  }, src)
  expect(started).toBe(true)
  await page.waitForFunction(() => {
    const video = document.querySelector('main video') as HTMLVideoElement | null
    return video !== null && video.currentTime > 0 && video.readyState >= 2
  })
})

test('screenshots next to the mockups (only with FRAME_SCREENSHOTS)', async ({ page }) => {
  const dir = process.env.FRAME_SCREENSHOTS
  test.skip(!dir, 'FRAME_SCREENSHOTS が無いときは撮らない')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  await installFrameApi(page)
  await page.goto('/d/d-report')
  await expect(page.getByRole('button', { name: '共有', exact: true })).toBeVisible()
  await page.mouse.move(0, 0)
  await shot('T1-6b_04_文書_上の帯')

  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' }).getByText('はるか')).toBeVisible()
  await shot('T1-6b_10_共有のメニュー')
  await page.getByRole('radio', { name: /リンクを知っている人/ }).click()
  await page.getByRole('button', { name: 'この設定にする' }).click()
  await expect(page.getByRole('textbox', { name: '公開リンクの URL' })).toBeVisible()
  await shot('T1-6b_10b_共有のメニュー_リンクを作った直後')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: '版の履歴' }).click()
  await expect(page.getByRole('complementary', { name: '版の履歴' }).getByText('今の版')).toBeVisible()
  await page.mouse.move(0, 0)
  await shot('T1-6b_11_版の履歴')

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('T1-6b_12_版の履歴_暗い画面')
  await page.getByRole('button', { name: '版の履歴を閉じる' }).click()
  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' }).getByText('はるか')).toBeVisible()
  await shot('T1-6b_12b_共有のメニュー_暗い画面')
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))

  await page.setViewportSize({ width: 390, height: 844 })
  await page.mouse.move(0, 0)
  await shot('T1-6b_13_文書_スマホ幅')
  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' }).getByText('はるか')).toBeVisible()
  await shot('T1-6b_13b_共有のメニュー_スマホ幅')
  await page.keyboard.press('Escape')

  await page.unrouteAll()
  await installFrameApi(page, { external: false, role: 'owner' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/d/d-report')
  await page.getByRole('button', { name: '共有', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '共有' }).getByText('はるか')).toBeVisible()
  await shot('T1-6b_10c_共有のメニュー_外部共有オフ')

  await page.unrouteAll()
  await installFrameApi(page, { role: 'viewer' })
  await page.goto('/d/d-report')
  await expect(page.getByText('閲覧のみ')).toBeVisible()
  await shot('T1-6b_05_文書_閲覧だけの人')

  await page.unrouteAll()
  await installFrameApi(page, { publicView: PUBLIC_VIEW })
  await page.goto('/s/Xq3_example')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await shot('T1-6b_20_公開リンク')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('T1-6b_21_公開リンク_スマホ幅')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('T1-6b_22_公開リンク_暗い画面')
})
