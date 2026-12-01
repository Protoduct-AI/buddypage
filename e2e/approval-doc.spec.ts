import { expect, type Page, test } from '@playwright/test'

// 承認の画面の、本文の変更（T2a-13。エージェントの文書の書き込みと、版の復元）を、本物の Chromium で開く。
// - 画面は本物（wrangler dev が配るビルド済みの束と、静的ファイルの安全のヘッダー）。
// - 手元の wrangler dev にはログインが無いので、/api/approvals だけをここで答える（答えの形は packages/api の
//   routes/approvals.ts。中身は架空の例）。
// - 前と後の文字に、スクリプト・HTML・向きを変える印を入れ、どれも動かず、文字として出ることを見る。
// 見本と並べる写真は、`APPROVAL_DOC_SCREENSHOT=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

const HASH = 'd'.repeat(64)
const docEdit = (state = 'pending') => ({
  id: 'ap-doc',
  state,
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'doc-1', title: '公開中の手引き', kind: 'doc' },
  requester: { via: 'oauth', agentName: 'Writer Agent', onBehalfOf: 'うめ' },
  change: {
    kind: 'doc.edit',
    baseVersion: 40,
    blocks: [
      {
        id: 'b1',
        tab: 't',
        before: '申し込みは窓口で受け付けます。',
        after: '申し込みは [こちら](https://example.com/form) から。',
      },
      {
        id: 'b2',
        tab: 't',
        before: null,
        after: '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
      },
      { id: 'b3', tab: 't', before: '古い注意書き', after: null },
      { id: 'b4', tab: 't', before: '料金', after: `料金 \u202Egnp.exe\u202C` },
    ],
  },
  baseMetaRev: 7,
  currentMetaRev: 7,
  changeHash: HASH,
  createdAt: '2026-11-26T01:00:00.000Z',
  expiresAt: '2026-11-27T01:00:00.000Z',
  decidedAt: null,
})

const restore = {
  ...docEdit(),
  id: 'ap-restore',
  change: {
    kind: 'version.restore',
    restoredFrom: 3,
    blocks: [{ id: 'b1', tab: 't', before: '今の本文', after: '版3の本文' }],
    truncated: true,
    omitted: 12,
  },
}

async function fakeApi(page: Page, opts: { busyOnce?: boolean } = {}) {
  const posts: { path: string; body: unknown }[] = []
  let busy = opts.busyOnce === true
  await page.route('**/api/approvals/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET') {
      return route.fulfill({ json: { approval: path.includes('ap-restore') ? restore : docEdit() } })
    }
    posts.push({ path, body: req.postDataJSON() })
    if (busy) {
      busy = false
      return route.fulfill({ status: 409, json: { error: 'block_busy', approval: docEdit() } })
    }
    return route.fulfill({ json: { approval: docEdit('approved'), result: { version: 41 } } })
  })
  return posts
}

test('a document change: before and after as harmless text; keyboard only approve; a busy block keeps it waiting', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  const dialogs: string[] = []
  page.on('dialog', async (d) => {
    dialogs.push(d.message())
    await d.dismiss()
  })
  const posts = await fakeApi(page, { busyOnce: true })
  const response = await page.goto('/approvals/ap-doc')
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  const root = page.locator('[data-slot="approval"]')
  await expect(root.locator('h1')).toHaveText('エージェントが、公開中の文書を書き換えようとしています')
  await expect(root.locator('h1')).toBeFocused()
  const blocks = root.locator('[data-slot="content-block"]')
  await expect(blocks).toHaveCount(4)
  await expect(blocks.nth(0).locator('[data-slot="before"] p')).toHaveText('申し込みは窓口で受け付けます。')
  await expect(blocks.nth(0).locator('[data-slot="after"] p')).toHaveText(
    '申し込みは [こちら](https://example.com/form) から。',
  )
  await expect(blocks.nth(1).locator('[data-slot="after"] p')).toHaveText(
    '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
  )
  await expect(blocks.nth(2)).toContainText('消えます')
  await expect(blocks.nth(3).locator('[data-slot="after"] p')).toHaveText('料金 ⟦U+202E⟧gnp.exe⟦U+202C⟧')
  // 何も動いていない（画像もスクリプトも作られない。リンクも作らない）。
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0)
  await expect(root.locator('[data-slot="content-change"] img, [data-slot="content-change"] a')).toHaveCount(0)
  expect(dialogs).toEqual([])
  if (process.env.APPROVAL_DOC_SCREENSHOT) {
    await page.screenshot({ path: process.env.APPROVAL_DOC_SCREENSHOT, fullPage: true })
  }

  // Tab だけで「断る」→「承認する」。1回目は人が打っている（待ちのまま、知らせが出る）。2回目で通る。
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '断る' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '承認する' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('今打っています')
  await page.getByRole('button', { name: '承認する' }).focus()
  await page.keyboard.press('Enter')
  await expect(root.locator('h1')).toHaveText('承認しました')
  await expect(root.locator('[data-slot="outcome"]')).toHaveText('文書を変えました。')
  expect(posts).toEqual([
    { path: '/api/approvals/ap-doc/approve', body: { changeHash: HASH } },
    { path: '/api/approvals/ap-doc/approve', body: { changeHash: HASH } },
  ])
  expect(problems.filter((p) => !p.includes('409'))).toEqual([])
})

test('a restore: the version, the changed blocks, and a note when only the first part is shown', async ({ page }) => {
  await fakeApi(page)
  await page.goto('/approvals/ap-restore')
  const root = page.locator('[data-slot="approval"]')
  await expect(root.locator('h1')).toHaveText('エージェントが、公開中の文書を前の版に戻そうとしています')
  await expect(root.locator('[data-slot="restore-from"]')).toContainText('版 3')
  await expect(root.locator('[data-slot="truncated"]')).toContainText('ほかに 12 ブロック')
  await expect(root.locator('[data-slot="restore-before"]')).toContainText('頼まれた時点の中身')
  await expect(root.locator('[data-slot="binding"]')).toContainText('共有か題が変わると')
  if (process.env.APPROVAL_DOC_SCREENSHOT) {
    await page.screenshot({
      path: process.env.APPROVAL_DOC_SCREENSHOT.replace(/\.png$/, '_復元.png'),
      fullPage: true,
    })
  }
})
