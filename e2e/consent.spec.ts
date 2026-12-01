import { expect, test } from '@playwright/test'

// 同意の画面（T1-8a1）を、本物のブラウザーで開く。
// - サーバーが答える道（/oauth/authorize）: この配置はログインの設定が仮の値なので、サーバーは「確かめられない」
//   （503）の中身を HTML に埋めて返す。画面がそれを読んで描くこと、CSP で何も止められないことを見る。
// - 同意の中身そのもの: 本物のログインが無いので、サーバーが埋めるのと同じ形の中身を、画面のスクリプトより先に
//   置いてから /consent を開く（画面の描き方と、フォームの中身を見る）。

const view = {
  kind: 'consent',
  handle: 'handle-e2e',
  client: { name: 'Claude Code', domain: null },
  redirectHost: '127.0.0.1',
  redirectIsLoopback: true,
  scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
  person: { name: 'はるか', email: 'haruka@example.com' },
  expiresAt: Date.now() + 600_000,
}

test('the server-rendered consent data is drawn by the app (login unavailable → a clear error, 503) without CSP errors', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('503')) problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  const response = await page.goto('/oauth/authorize?client_id=x&response_type=code')
  expect(response?.status()).toBe(503)
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  await expect(page.locator('[data-slot="consent"] h1')).toBeVisible()
  await expect(page.locator('form')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('the consent view: client, person, redirect host, permissions (reading cannot be unticked), allow and deny', async ({
  page,
}) => {
  await page.addInitScript((data) => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.getElementById('oauth-consent-data')) return
      const el = document.createElement('script')
      el.type = 'application/json'
      el.id = 'oauth-consent-data'
      el.textContent = JSON.stringify(data)
      document.head.appendChild(el)
    })
  }, view)
  await page.goto('/consent')
  const screen = page.locator('[data-slot="consent"]')
  await expect(screen.locator('h1')).toContainText('Claude Code')
  await expect(screen.locator('[data-slot="person"]')).toContainText('haruka@example.com')
  await expect(screen.locator('[data-slot="redirect"]')).toContainText('127.0.0.1')
  const boxes = screen.locator('input[type="checkbox"]')
  await expect(boxes).toHaveCount(3)
  await expect(boxes.nth(0)).toBeDisabled()
  await expect(boxes.nth(0)).toBeChecked()
  await boxes.nth(2).uncheck()
  await expect(boxes.nth(2)).not.toBeChecked()
  await expect(screen.locator('form')).toHaveAttribute('action', '/oauth/authorize')
  await expect(screen.locator('button[value="approve"]')).toBeVisible()
  await expect(screen.locator('button[value="deny"]')).toBeVisible()
  if (process.env.CONSENT_SCREENSHOT) await page.screenshot({ path: process.env.CONSENT_SCREENSHOT, fullPage: true })
})

test.describe('T2b-2 (Japanese)', () => {
  test.use({ locale: 'ja-JP' })
  test('T2b-2: the Write row carries the warning about comment text; reply only is explained', async ({ page }) => {
    await page.addInitScript(
      (data) => {
        document.addEventListener('readystatechange', () => {
          if (document.readyState !== 'interactive' || document.getElementById('oauth-consent-data')) return
          const el = document.createElement('script')
          el.type = 'application/json'
          el.id = 'oauth-consent-data'
          el.textContent = JSON.stringify(data)
          document.head.appendChild(el)
        })
      },
      {
        ...view,
        client: { name: 'Example Agent', domain: null },
        scopes: ['artifacts:read', 'artifacts:write', 'comments:reply', 'offline_access'],
      },
    )
    await page.goto('/consent')
    const screen = page.locator('[data-slot="consent"]')
    const warning = screen.locator('[data-slot="write-warning"]')
    await expect(warning).toBeVisible()
    await expect(warning).toContainText('コメントに書かれた文に従って本文を変えることがあります')
    await expect(screen.locator('label', { has: page.locator('input[value="comments:reply"]') })).toContainText(
      '本文は書けません',
    )
    const dir = process.env.SETTINGS_SCREENSHOTS
    if (dir) {
      await page.setViewportSize({ width: 1280, height: 1100 })
      await page.waitForFunction(() => document.getAnimations().length === 0)
      await page.screenshot({ path: `${dir}/T2b-2_03_同意の画面_注意.png`, fullPage: true })
    }
  })
})
