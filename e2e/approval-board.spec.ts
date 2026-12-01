import { expect, type Page, test } from '@playwright/test'

// 承認の画面の、ボードの書き込み（T3a-4。公開共有中のボードへのエージェントの書き込み）を、本物の Chromium で開く。
// - 画面は本物（wrangler dev が配るビルド済みの束と、静的ファイルの安全のヘッダー）。
// - 手元の wrangler dev にはログインが無いので、/api/approvals だけをここで答える（答えの形は packages/api の
//   routes/approvals.ts。中身は架空の例）。
// - 要素の文字に、スクリプト・HTML・向きを変える印を入れ、どれも動かず、文字として出ることを見る。
// 写真は、`APPROVAL_BOARD_SCREENSHOT=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

const HASH = 'e'.repeat(64)
const boardEdit = (state = 'pending') => ({
  id: 'ap-board',
  state,
  invalidReason: null,
  notCarriedOut: false,
  artifact: { id: 'board-1', title: '週のふりかえり', kind: 'board' },
  requester: { via: 'oauth', agentName: 'Board Agent', onBehalfOf: 'うめ' },
  change: {
    kind: 'board.edit',
    create: false,
    baseVersion: 18,
    changes: [
      { id: 'n9', change: 'add', type: 'rectangle', kind: 'note' },
      { id: 'n9t', change: 'add', type: 'text', kind: 'note-text', text: '金曜の定例を15分短くする' },
      {
        id: 'n10t',
        change: 'add',
        type: 'text',
        kind: 'note-text',
        text: '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
      },
      { id: 'sec_b', change: 'edit', type: 'frame', kind: 'section', text: '次に試すこと' },
      { id: 'n3t', change: 'edit', type: 'text', kind: 'note-text', text: `資料は ${'‮'}fdp.exe${'‬'} で共有` },
      { id: 'x1', change: 'delete', type: 'ellipse', text: '古いメモ' },
      { id: 'n4', change: 'move', type: 'rectangle', kind: 'note' },
      { id: 'n4t', change: 'move', type: 'text', kind: 'note-text', text: '押されるだけの付箋' },
    ],
    summary: { added: 3, edited: 2, moved: 2, deleted: 1 },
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
    if (req.method() === 'GET') return route.fulfill({ json: { approval: boardEdit() } })
    posts.push({ path, body: req.postDataJSON() })
    return route.fulfill({ json: { approval: boardEdit('approved'), result: { version: 19 } } })
  })
  return posts
}

test('a board change: kind and text of each element as harmless text; moves only counted; keyboard only approve', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  const posts = await fakeApi(page)
  const response = await page.goto('/approvals/ap-board')
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  const root = page.locator('[data-slot="approval"]')
  await expect(root.locator('h1')).toHaveText('エージェントが、公開中のボードを書き換えようとしています')
  await expect(root.locator('h1')).toBeFocused()
  const rows = root.locator('[data-slot="board-change"]')
  await expect(rows).toHaveCount(6)
  await expect(rows.nth(0)).toContainText('足す · 付箋')
  await expect(rows.nth(1).locator('[data-slot="text"]')).toHaveText('金曜の定例を15分短くする')
  await expect(rows.nth(2).locator('[data-slot="text"]')).toHaveText(
    '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>',
  )
  await expect(rows.nth(3)).toContainText('直す · セクション')
  await expect(rows.nth(4).locator('[data-slot="text"]')).toHaveText('資料は ⟦U+202E⟧fdp.exe⟦U+202C⟧ で共有')
  await expect(rows.nth(5)).toContainText('消す · 楕円')
  await expect(root).not.toContainText('押されるだけの付箋')
  await expect(root.locator('[data-slot="board-moved"]')).toContainText('2 個')
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0)
  await expect(root.locator('[data-slot="board-edit"] img, [data-slot="board-edit"] a')).toHaveCount(0)
  if (process.env.APPROVAL_BOARD_SCREENSHOT) {
    await page.screenshot({ path: process.env.APPROVAL_BOARD_SCREENSHOT, fullPage: true })
  }

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '断る' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '承認する' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(root.locator('h1')).toHaveText('承認しました')
  await expect(root.locator('[data-slot="outcome"]')).toHaveText('ボードを変えました。')
  expect(posts).toEqual([{ path: '/api/approvals/ap-board/approve', body: { changeHash: HASH } }])
  expect(problems).toEqual([])
})
