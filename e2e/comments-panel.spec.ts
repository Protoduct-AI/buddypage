import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

let bundle: string
let css: string
test.beforeAll(() => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  // 画面の全体の見た目（index-*.css）。T2a-5 から、エディターの中身の見た目は別の束（editor-*.css）になった。
  const stylesheet = readdirSync(`${root}/packages/web/dist/assets`).find(
    (file) => file.startsWith('index-') && file.endsWith('.css'),
  )
  if (!stylesheet) throw new Error('Build the web application before running this test.')
  css = `/assets/${stylesheet}`
  bundle = execFileSync(
    'bun',
    [
      'build',
      'src/comments/browser-fixture.tsx',
      '--target=browser',
      '--env=disable',
      '--define',
      'process.env.NODE_ENV="production"',
    ],
    { cwd: `${root}/packages/web`, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  )
})

test.beforeEach(async ({ page }) => {
  await page.route('**/comments-panel-fixture.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: bundle,
    }),
  )
  await page.route('**/comments-panel-fixture.html*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="ja" data-theme="u-c"><meta charset="utf-8"><link rel="stylesheet" href="${css}"><div id="root"></div><script src="/comments-panel-fixture.js" type="module"></script></html>`,
    }),
  )
})

test('keyboard opens, writes, and closes the whole-artifact comment panel', async ({ page }) => {
  const literal = '<img src="x" onerror="unexpected()">'
  let posted = false
  await page.route('**/api/artifacts/example/threads', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ body: literal })
      posted = true
      await route.fulfill({ status: 201, json: {} })
      return
    }
    await route.fulfill({
      json: {
        threads: posted
          ? [
              {
                id: 'thread',
                anchor: null,
                tabId: null,
                blockId: null,
                status: 'open',
                comments: [
                  {
                    id: 'comment',
                    authorId: 'writer',
                    author: 'はるか',
                    authorKind: 'person',
                    body: literal,
                    createdAt: 1_799_000_000_000,
                    editedAt: null,
                    deleted: false,
                  },
                ],
              },
            ]
          : [],
      },
    })
  })
  await page.goto('/comments-panel-fixture.html')
  const trigger = page.getByRole('button', { name: 'コメント', exact: true })
  await expect(trigger).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('complementary', { name: 'コメント' })
  await expect(panel.getByRole('heading')).toBeFocused()
  // 見出しの焦点の輪は見え、丸みは焦点の輪の丸み（見た目 C で 8px。ボタンの 999px にしない。2026-12-07）。
  const ring = await panel.getByRole('heading').evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      visible: el.matches(':focus-visible'),
      shadow: s.boxShadow,
      radius: Number.parseFloat(s.borderTopLeftRadius),
    }
  })
  expect(ring.visible).toBe(true)
  expect(ring.shadow).not.toBe('none')
  expect(ring.radius).toBeLessThanOrEqual(8)
  await expect(panel).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(panel.getByText('コメントはまだありません。')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'コメントを閉じる' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('textbox', { name: '全体へのコメント' })).toBeFocused()
  await page.keyboard.insertText(literal)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  // 一覧の項目で見る（欄が空に戻る前の一瞬は、欄にも同じ文字がある。T3a-7）。欄は空に戻り、焦点も欄に戻る。
  await expect(panel.getByRole('listitem').getByText(literal, { exact: true })).toBeVisible()
  await expect(panel.getByRole('textbox', { name: '全体へのコメント' })).toHaveValue('')
  await expect(panel.getByRole('textbox', { name: '全体へのコメント' })).toBeFocused()
  await expect(panel.locator('img')).toHaveCount(0)
  await expect(page.getByText('コメントを書いても本文はこのまま。')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('read-only viewer sees the document without a comment button or comment requests', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/artifacts/')) requests.push(request.url())
  })
  await page.goto('/comments-panel-fixture.html?viewer')
  await expect(page.getByRole('heading', { name: 'テスト文書' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'コメント' })).toHaveCount(0)
  await expect(page.getByRole('complementary')).toHaveCount(0)
  expect(requests).toEqual([])
})
