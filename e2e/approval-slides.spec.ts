import { expect, type Page, test } from '@playwright/test'

// 承認の画面の、スライドの書き込み（TL-3。公開共有中のスライドへのエージェントの書き込み）を、本物の Chromium で開く。
// - 画面は本物（wrangler dev が配るビルド済みの束と、静的ファイルの安全のヘッダー）。
// - 手元の wrangler dev にはログインが無いので、/api/approvals だけをここで答える（答えの形は packages/api の
//   routes/approvals.ts と approval-kinds.ts。中身は架空の例）。
// - 欄の文字に、スクリプト・HTML・向きを変える印を入れ、どれも動かず、文字として出ることを見る。
// 写真は、`APPROVAL_SLIDES_SCREENSHOT=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

const HASH = 'f'.repeat(64)
const slidesEdit = (state = 'pending') => ({
  id: 'ap-slides',
  state,
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'deck-1', title: '週の報告', kind: 'slides' },
  requester: { via: 'oauth', agentName: 'Slides Agent', onBehalfOf: 'うめ' },
  change: {
    kind: 'slides.edit',
    create: false,
    baseVersion: 21,
    changes: [
      {
        slide: 'lAAAAAAAAAA',
        change: 'edit',
        number: 2,
        layout: 'content',
        slots: [
          { name: 'title', before: '今週やったこと', after: '今週やったこと（11/27）' },
          {
            name: 'body',
            before: '- 棚の番号を決めた\n- 入荷の日を決めた',
            after: '- 棚の番号を決めた\n- 入荷の日を決めた\n- **定例を15分短く**',
          },
          { name: 'body2', before: null, after: '型を2段にすると出る文', hidden: true },
        ],
      },
      {
        slide: 'lBBBBBBBBBB',
        change: 'edit',
        number: 3,
        layout: 'two_column',
        layoutBefore: 'content',
        slots: [
          {
            name: 'body2',
            before: null,
            after: `<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script> 資料は ${'‮'}fdp.exe${'‬'}`,
          },
        ],
      },
      {
        slide: 'lCCCCCCCCCC',
        change: 'add',
        number: 4,
        layout: 'section',
        slots: [{ name: 'title', before: null, after: '質問' }],
      },
      {
        slide: 'lDDDDDDDDDD',
        change: 'delete',
        number: 5,
        layout: 'content',
        slots: [{ name: 'title', before: '古いスライド', after: null }],
      },
    ],
    summary: { added: 1, edited: 2, moved: 0, deleted: 1 },
  },
  baseMetaRev: 5,
  currentMetaRev: 5,
  changeHash: HASH,
  createdAt: '2026-11-27T01:00:00.000Z',
  expiresAt: '2026-11-28T01:00:00.000Z',
  decidedAt: null,
})

async function fakeApi(page: Page) {
  const posts: { path: string; body: unknown }[] = []
  await page.route('**/api/approvals/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET') return route.fulfill({ json: { approval: slidesEdit() } })
    posts.push({ path, body: req.postDataJSON() })
    return route.fulfill({ json: { approval: slidesEdit('approved'), result: { version: 22 } } })
  })
  return posts
}

test('a slides change: per slide, which slot changes from what to what, as harmless text; keyboard only approve', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  const posts = await fakeApi(page)
  const response = await page.goto('/approvals/ap-slides')
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  const root = page.locator('[data-slot="approval"]')
  await expect(root.locator('h1')).toHaveText('エージェントが、公開中のスライドを書き換えようとしています')
  await expect(root.locator('h1')).toBeFocused()
  const rows = root.locator('[data-slot="slides-change"]')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('直す · 2 枚目 · 題と本文')
  await expect(rows.nth(0).locator('[data-name="body"] [data-slot="after"] p')).toContainText('**定例を15分短く**')
  await expect(rows.nth(0).locator('[data-name="body2"] [data-slot="hidden-slot"]')).toContainText('隠れた欄')
  await expect(rows.nth(1).locator('[data-slot="layout-change"]')).toHaveText('型: 題と本文 → 2段')
  await expect(rows.nth(1).locator('[data-name="body2"] [data-slot="after"] p')).toHaveText(
    '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script> 資料は ⟦U+202E⟧fdp.exe⟦U+202C⟧',
  )
  await expect(rows.nth(2)).toContainText('足す · 4 枚目 · 区切り')
  await expect(rows.nth(3)).toContainText('消す · 5 枚目')
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0)
  await expect(root.locator('[data-slot="slides-edit"] img, [data-slot="slides-edit"] a')).toHaveCount(0)
  if (process.env.APPROVAL_SLIDES_SCREENSHOT) {
    await page.screenshot({ path: process.env.APPROVAL_SLIDES_SCREENSHOT, fullPage: true })
  }

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '断る' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '承認する' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(root.locator('h1')).toHaveText('承認しました')
  await expect(root.locator('[data-slot="outcome"]')).toHaveText('スライドを変えました。')
  expect(posts).toEqual([{ path: '/api/approvals/ap-slides/approve', body: { changeHash: HASH } }])
  expect(problems).toEqual([])
})
