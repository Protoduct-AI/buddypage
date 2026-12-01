import { expect, type Locator, type Page, test } from '@playwright/test'
import { installSettingsApi } from './fixtures/settings-api'

// 設定の画面（T1-10）を、本物の Chromium で、キーボードだけで動かす。
// 画面は本物（wrangler dev が配るビルド済みの束）。/api だけを fixtures/settings-api.ts が答える。
// 写真は `SETTINGS_SCREENSHOTS=<置き場>` を付けて回したときだけ撮る。

test.use({ locale: 'ja-JP' })

/** Tab だけで、目当ての所まで進む（マウスを使わない）。 */
async function tabTo(page: Page, target: Locator, { back = false, max = 120 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(
    `Tab で届かなかった: ${target} / 今の焦点: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}`,
  )
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

test('keyboard only: create a key (shown once), revoke one, turn external sharing off, remove a member with a transfer', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const api = await installSettingsApi(page)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible()
  await expect(page.getByRole('row', { name: /毎朝のまとめ/ })).toBeVisible()

  // 1. キーを作る（Tab と Enter と文字だけ）。
  await tabTo(page, page.getByRole('button', { name: 'キーを作る' }))
  await page.keyboard.press('Enter')
  const create = page.getByRole('dialog', { name: 'キーを作る' })
  await expect(create).toBeVisible()
  await tabTo(page, create.getByLabel('名前'))
  await page.keyboard.type('夜のまとめ')
  await page.keyboard.press('Enter') // 送る
  const shown = page.getByRole('dialog', { name: 'キーができました' })
  await expect(shown.getByLabel('新しいキー')).toHaveValue('appk_Ab3Cd4_EXAMPLE_ONLY_not_a_real_key_0000')
  await tabTo(page, shown.getByRole('button', { name: '写しました' }))
  await page.keyboard.press('Enter')
  await expect(shown).toBeHidden()
  await expect(page.getByText('appk_Ab3Cd4_EXAMPLE_ONLY')).toHaveCount(0)
  await expect(page.getByRole('row', { name: /夜のまとめ/ })).toBeVisible()
  expect(api.calls.find((c) => c.method === 'POST' && c.path === '/api/api-keys')?.body).toEqual({
    name: '夜のまとめ',
    expiresInDays: 90,
    scopes: ['artifacts:read', 'artifacts:write'],
  })

  // 2. キーを取り消す（確かめの窓は Enter で取り消す）。
  await tabTo(page, page.getByRole('button', { name: '取り込みの試し を取り消す' }))
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  await tabTo(page, confirm.getByRole('button', { name: '取り消す' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('row', { name: /取り込みの試し/ }).getByText('取り消し済み')).toBeVisible()

  // 3. 外部共有をオフにする（Space で切り替え）。
  const toggle = page.getByRole('switch', { name: '外部共有' })
  await tabTo(page, toggle)
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toggle).toContainText('オフ')

  // 4. 持ち物のある人を外す: 移す先を選ぶまで押せない。
  await tabTo(page, page.getByRole('button', { name: 'みお を組織から外す' }))
  await page.keyboard.press('Enter')
  const move = page.getByRole('dialog', { name: 'みお を組織から外しますか' })
  await expect(move).toContainText('3 件の文書とボード')
  // 外すと、その人への指名の共有も取り消す（直しの一覧の 60）。
  await expect(move).toContainText('この人への指名の共有 2 件も取り消されます。戻しても、共有は戻りません。')
  await expect(move.getByRole('button', { name: '外す' })).toBeDisabled()
  await tabTo(page, move.getByRole('radio').first())
  await page.keyboard.press('Space')
  await expect(move.getByRole('button', { name: '外す' })).toBeEnabled()
  await tabTo(page, move.getByRole('button', { name: '外す' }))
  await page.keyboard.press('Enter')
  await expect(move).toBeHidden()
  await expect(page.getByRole('row', { name: /みお/ })).toHaveCount(0)
  expect(api.calls.find((c) => c.method === 'DELETE' && c.path === '/api/org/members/u-mio')?.body).toEqual({
    orgId: 'org-1',
    transferTo: 'u-me',
  })
  expect(problems).toEqual([])
})

test('a guest sees only their own keys and agents (no org settings, no member list)', async ({ page }) => {
  const api = await installSettingsApi(page, { guest: true })
  await page.goto('/settings')
  await expect(page.getByRole('row', { name: /毎朝のまとめ/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'メンバー' })).toHaveCount(0)
  // 組織の「外部共有」のスイッチが無い（「表示」のスイッチは、その人の設定なので、だれにでもある）。
  await expect(page.getByRole('switch', { name: '外部共有' })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: '道具のボタンに名前を出す' })).toBeVisible()
  expect(api.calls.some((c) => c.path.startsWith('/api/org/members'))).toBe(false)
})

test('a plain member sees names but no emails and no controls', async ({ page }) => {
  await installSettingsApi(page, { admin: false })
  await page.goto('/settings')
  await expect(page.getByRole('row', { name: /はるか/ })).toBeVisible()
  await expect(page.getByText('@mihon.example')).toHaveCount(0)
  // 組織の「外部共有」のスイッチが無い（「表示」のスイッチは、その人の設定なので、だれにでもある）。
  await expect(page.getByRole('switch', { name: '外部共有' })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: '道具のボタンに名前を出す' })).toBeVisible()
  await expect(page.getByRole('combobox')).toHaveCount(0)
})

test('every icon-only button has a name, in the light, dark, and narrow screens', async ({ page }) => {
  await installSettingsApi(page)
  const check = async () => {
    await expect(page.getByRole('row', { name: /みお/ })).toBeVisible()
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="switch"], select'))
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .filter(
          (el) =>
            !el.getAttribute('aria-label')?.trim() &&
            !el.getAttribute('aria-labelledby') &&
            !(el.textContent ?? '').trim(),
        )
        .map((el) => el.outerHTML.slice(0, 100)),
    )
    expect(unnamed).toEqual([])
  }
  await page.goto('/settings')
  await check()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await check()
  await page.setViewportSize({ width: 390, height: 844 })
  await check()
})

test('screenshots (only with SETTINGS_SCREENSHOTS)', async ({ page }) => {
  const dir = process.env.SETTINGS_SCREENSHOTS
  test.skip(!dir, 'SETTINGS_SCREENSHOTS が無いときは撮らない')
  // 色の切り替えの途中を撮らないよう、動き（CSS の transition）が全部終わるまで待つ。
  const settled = () => page.waitForFunction(() => document.getAnimations().length === 0)
  await installSettingsApi(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings')
  await expect(page.getByRole('row', { name: /みお/ })).toBeVisible()
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_01_設定_明るい.png`, fullPage: true }))
  await page.getByRole('button', { name: 'みお を組織から外す' }).click()
  await page.getByRole('dialog').getByRole('radio').first().check()
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_04_持ち主を移す.png` }))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'キーを作る' }).click()
  await page.getByRole('dialog').getByLabel('名前').fill('夜のまとめ')
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_05_キーを作る.png` }))
  await page.getByRole('dialog').getByRole('button', { name: '作る' }).click()
  await expect(page.getByRole('dialog', { name: 'キーができました' })).toBeVisible()
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_06_キーは1回だけ.png` }))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-state="closed"][data-slot$="overlay"]')).toHaveCount(0)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_02_設定_暗い.png`, fullPage: true }))
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))
  await page.setViewportSize({ width: 390, height: 844 })
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_03_設定_スマホ幅.png`, fullPage: true }))
})

test('T2b-2: the key dialog offers reply only (read comes with it) and warns while Write is chosen', async ({
  page,
}) => {
  const problems = watchErrors(page)
  await installSettingsApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'キーを作る' }).click()
  const box = page.getByRole('dialog')
  const warning = box.locator('[data-slot="write-warning"]')
  await expect(warning).toBeVisible()
  await expect(warning).toContainText('コメントに書かれた文に従って本文を変えることがあります')
  await expect(box.getByText('本文は書けません')).toBeVisible()
  await box.getByLabel('名前').fill('返信係')
  const dir = process.env.SETTINGS_SCREENSHOTS
  if (dir) {
    await page.waitForFunction(() => document.getAnimations().length === 0)
    await page.screenshot({ path: `${dir}/T2b-2_01_キーを作る_注意.png` })
  }
  await box.getByRole('checkbox', { name: /^書く/ }).uncheck()
  await expect(warning).toHaveCount(0)
  await box.getByRole('checkbox', { name: /^読む/ }).uncheck()
  await box.getByRole('checkbox', { name: /^返信だけ/ }).check()
  await expect(box.getByRole('checkbox', { name: /^読む/ })).toBeChecked()
  if (dir) {
    await page.waitForFunction(() => document.getAnimations().length === 0)
    await page.screenshot({ path: `${dir}/T2b-2_02_キーを作る_返信だけ.png` })
  }
  expect(problems).toEqual([])
})

test('TK-2, TK-3: usage on a plan shows the numbers and limits in words and the billing buttons, in the light, dark, and narrow screens', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const kinds = Object.fromEntries(
    ['doc', 'board', 'sheet', 'slides', 'page'].map((k) => [k, { create: true, publicLink: k !== 'page' }]),
  )
  const MIB = 1024 * 1024
  await installSettingsApi(page, {
    limits: {
      orgId: 'org-1',
      source: 'plan',
      plan: 'free',
      items: {
        artifacts: { used: 30, max: 30, remaining: 0 },
        attachmentBytes: { used: 12 * MIB, max: 100 * MIB, remaining: 88 * MIB },
        publicLinks: { used: 5, max: 3, remaining: 0 },
        members: { used: 1, max: 1, remaining: 0 },
      },
      kinds,
      problems: [],
    },
    // TK-3: プランと支払い（owner、まだ契約なし）。
    billing: {
      configured: true,
      plan: null,
      status: null,
      cancelAtPeriodEnd: false,
      periodEnd: null,
      hasAccount: true,
      plans: ['personal', 'team'],
      canManage: true,
    },
  })
  await page.goto('/settings')
  const usage = page.getByRole('region', { name: '使用量' })
  const billing = usage.getByRole('region', { name: 'プランと支払い' })
  const check = async () => {
    await expect(usage).toBeVisible()
    await expect(usage.getByText('プラン: free')).toBeVisible()
    await expect(usage.getByRole('listitem')).toHaveCount(4)
    await expect(usage.getByText('上限に達しています').first()).toBeVisible()
    await expect(usage.getByText('上限を越えています')).toBeVisible()
    await expect(usage.getByText(/新しいほうの 2 つの公開リンクは止まっています/)).toBeVisible()
    await expect(usage.getByText('公開リンクを作れない種類: ページ')).toBeVisible()
    await expect(billing.getByRole('button', { name: 'personalにする' })).toBeVisible()
    await expect(billing.getByRole('button', { name: 'teamにする' })).toBeVisible()
    await expect(billing.getByRole('button', { name: '支払いと請求書' })).toBeVisible()
    // 横にはみ出さない。
    const overflow = await usage.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  }
  await check()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await check()
  await page.setViewportSize({ width: 390, height: 844 })
  await check()
  expect(problems).toEqual([])
})
