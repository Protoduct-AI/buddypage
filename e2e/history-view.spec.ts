import { expect, type Page, test } from '@playwright/test'
import { installFrameApi } from './fixtures/artifact-api'

// 前の版の中身を見る（T2b-3）を、本物の Chromium で動かす。画面は本物（wrangler dev が、本物の安全のヘッダー
// つきで配るビルド済みの束）。/api だけを fixtures/artifact-api.ts が答える（中身は架空の例）。
// 写真は `HISTORY_VIEW_SHOTS=<置き場>` を付けたときだけ撮る。

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 860 } })

const ATT = '0123456789abcdef0123456789abcdef'
const shots = process.env.HISTORY_VIEW_SHOTS

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  // 危ない URL が動いたら、ここに来る（alert を出す・別の窓を開く）。
  page.on('dialog', (dialog) => {
    problems.push(`dialog: ${dialog.message()}`)
    void dialog.dismiss()
  })
  return problems
}

const text = (t: string, marks?: unknown[]) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t })
const p = (...content: unknown[]) => ({ type: 'paragraph', content })

const RICH = {
  type: 'doc',
  form: 'editor',
  skipped: 0,
  tabs: [
    {
      title: '本文',
      blocks: [
        { type: 'heading', attrs: { level: 1 }, content: [text('在庫しらべ（11月の初め）')] },
        p(text('倉庫 A の棚は、11月3日の時点で '), text('82%', [{ type: 'bold' }]), text(' が埋まっていました。')),
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p(text('箱の数を数え直す'))] },
            { type: 'listItem', content: [p(text('入荷の遅れを確かめる'))] },
          ],
        },
        p(
          text('くわしくは '),
          text('社内の手順', [{ type: 'link', attrs: { href: 'https://example.com/steps' } }]),
          text(' と、'),
          text('この危ないリンク', [{ type: 'link', attrs: { href: 'javascript:alert(document.domain)' } }]),
          text('。'),
        ),
        { type: 'image', attrs: { attachment: ATT, alt: '棚の写真' } },
        { type: 'iframe', attrs: { src: 'https://evil.example/' } },
        p(text('<script>alert(1)</script> は文字のまま')),
      ],
    },
    { title: 'メモ', blocks: [p(text('二つ目のタブの中身'))] },
  ],
}

const LEGACY = {
  type: 'doc',
  form: 'plain',
  skipped: 0,
  tabs: [{ title: '', blocks: [p(text('段1の素の文字の一行目')), p(text('二行目'))] }],
}

async function openHistory(page: Page) {
  await page.goto('/d/d-report')
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  await page.getByRole('menuitem', { name: '版の履歴' }).click()
  const panel = page.getByRole('complementary', { name: '版の履歴' })
  await expect(panel.getByText('版 6').first()).toBeVisible()
  return panel
}

test('the owner views an earlier version read-only: rich content, safe links, the image, then restores it', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const store = await installFrameApi(page, { versionContent: { 4: RICH } })
  const panel = await openHistory(page)
  if (shots) await page.screenshot({ path: `${shots}/1_一覧に見るボタン.png` })
  await panel.getByRole('button', { name: /^版 4（.+）を見る$/ }).click()
  const viewer = page.locator('[data-slot="version-viewer"]')
  await expect(viewer.getByText('倉庫 A の棚は')).toBeVisible()
  await expect(viewer.getByRole('heading', { level: 1 })).toBeFocused()
  // 編集の画面は隠れている（読むだけの版だけが見える）。書き換えられる所が無い。
  await expect(viewer.locator('[contenteditable="true"], textarea, input:not([disabled])')).toHaveCount(0)
  await expect(page.locator('#artifact-main [contenteditable="true"]:visible')).toHaveCount(0)
  // タブごとに分けて出す。
  await expect(viewer.getByRole('region', { name: 'メモ' })).toContainText('二つ目のタブの中身')
  // 安全なリンクは別の窓、危ないリンクは href なし（押しても何も起きない）。
  const good = viewer.getByRole('link', { name: '社内の手順' })
  await expect(good).toHaveAttribute('href', 'https://example.com/steps')
  await expect(good).toHaveAttribute('rel', /noopener/)
  const bad = viewer.getByText('この危ないリンク')
  expect(await bad.evaluate((el) => el.closest('a')?.getAttribute('href') ?? null)).toBeNull()
  await bad.click()
  await expect(page).toHaveURL(/\/d\/d-report$/)
  // 知らない節は描かない。文字は文字のまま。
  await expect(viewer.locator('iframe, script')).toHaveCount(0)
  await expect(viewer.getByText('<script>alert(1)</script> は文字のまま')).toBeVisible()
  // 画像は、その文書の添付の URL だけ。読めて描ける。
  const img = viewer.locator('img')
  await expect(img).toHaveCount(1)
  await expect(img).toHaveAttribute('src', `/api/artifacts/d-report/attachments/${ATT}`)
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(160)
  if (shots) await page.screenshot({ path: `${shots}/2_前の版を見る.png` })

  // 見てから戻す（確かめの窓は出さない）。
  await viewer.getByRole('button', { name: 'この版に戻す' }).click()
  await expect(page.getByText('版 4 に戻しました')).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(store.calls.some((c) => c.method === 'POST' && c.path.endsWith('/versions/4/restore'))).toBe(true)
  await expect(viewer).toHaveCount(0)
  await expect(panel.getByText('版 4 に戻した')).toBeVisible()
  expect(problems).toEqual([])
})

test('a viewer reads an earlier version and an old stage-1 version, and cannot restore', async ({ page }) => {
  const problems = watchErrors(page)
  await installFrameApi(page, { role: 'viewer', versionContent: { 1: LEGACY } })
  const panel = await openHistory(page)
  await expect(panel.getByRole('button', { name: /に戻す/ })).toHaveCount(0)
  await panel.getByRole('button', { name: /^版 1（.+）を見る$/ }).click()
  const viewer = page.locator('[data-slot="version-viewer"]')
  await expect(viewer.getByText('段1の素の文字の一行目')).toBeVisible()
  await expect(viewer.getByText('二行目')).toBeVisible()
  await expect(page.getByRole('button', { name: /に戻す/ })).toHaveCount(0)
  if (shots) await page.screenshot({ path: `${shots}/3_閲覧の人が段1の版を見る.png` })
  expect(problems).toEqual([])
})

test('keyboard only: View with Enter, Esc closes the version and focus goes back to View', async ({ page }) => {
  const problems = watchErrors(page)
  await installFrameApi(page)
  const panel = await openHistory(page)
  const view = panel.getByRole('button', { name: /^版 5（.+）を見る$/ })
  await view.focus()
  await page.keyboard.press('Enter')
  const viewer = page.locator('[data-slot="version-viewer"]')
  await expect(viewer.getByRole('heading', { level: 1 })).toBeFocused()
  await expect(view).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(view).toBeFocused()
  // 欄は開いたまま（Esc は版の表示だけを閉じる）。
  await expect(panel).toBeVisible()
  expect(problems).toEqual([])
})

test('dark mode: the earlier version is readable', async ({ page }) => {
  test.skip(!shots, '写真を撮るときだけ')
  await installFrameApi(page, { versionContent: { 4: RICH } })
  const panel = await openHistory(page)
  await panel.getByRole('button', { name: /^版 4（.+）を見る$/ }).click()
  await expect(page.locator('[data-slot="version-viewer"]').getByText('倉庫 A の棚は')).toBeVisible()
  // 見た目の確かめ（look.spec.ts）と同じ切り替え。
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await page.mouse.move(0, 0)
  await page.screenshot({ path: `${shots}/4_ダークモード.png` })
})
