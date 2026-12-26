import { writeFileSync } from 'node:fs'
import { expect as baseExpect, type Locator, type Page, test } from '@playwright/test'
import { installSettingsApi, sampleGrants, sampleKeys } from './fixtures/settings-api'

// 設定はタブに分かれ、組織 → 使用量のように読み込みが続くことがある。重い機械でも待てるように長めに待つ。
const expect = baseExpect.configure({ timeout: 15_000 })

// 設定の画面（T1-10）を、本物の Chromium で、キーボードだけで動かす。
// 画面は本物（wrangler dev が配るビルド済みの束）。/api だけを fixtures/settings-api.ts が答える。
// 写真は `SETTINGS_SCREENSHOTS=<置き場>` を付けて回したときだけ撮る。
// R1（SPEC_oss_release_v01 4.1）から、設定はタブに分かれた。節はそのタブの道（`?tab=`）で開く。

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
  // R1: 3つのタブを、キーボードだけで渡る。
  test.setTimeout(90_000)
  const problems = watchErrors(page)
  const api = await installSettingsApi(page)
  await page.goto('/settings?tab=agents')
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

  // 3. 外部共有をオフにする（Space で切り替え）。タブは上にあるので、Shift+Tab で戻って Enter で開く。
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  await tabTo(page, tabs.getByRole('link', { name: '組織の決まり' }), { back: true })
  await page.keyboard.press('Enter')
  await expect(tabs.getByRole('link', { name: '組織の決まり' })).toHaveAttribute('aria-current', 'page')
  const toggle = page.getByRole('switch', { name: '外部共有' })
  await tabTo(page, toggle)
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toggle).toContainText('オフ')

  // 4. 持ち物のある人を外す: 移す先を選ぶまで押せない。
  await tabTo(page, tabs.getByRole('link', { name: 'メンバー' }), { back: true })
  await page.keyboard.press('Enter')
  await expect(tabs.getByRole('link', { name: 'メンバー' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('row', { name: /みお/ })).toBeVisible()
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
  await page.goto('/settings?tab=agents')
  await expect(page.getByRole('row', { name: /毎朝のまとめ/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
  // タブは「自分」と「エージェント」だけ。組織のタブの道でも「自分」が開く。
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  await expect(tabs.getByRole('link')).toHaveText(['自分', 'エージェント'])
  await page.goto('/settings?tab=members')
  await expect(tabs.getByRole('link', { name: '自分' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'メンバー' })).toHaveCount(0)
  // 組織の「外部共有」のスイッチが無い（「表示」のスイッチは、その人の設定なので、だれにでもある）。
  await expect(page.getByRole('switch', { name: '外部共有' })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: '道具のボタンに名前を出す' })).toBeVisible()
  expect(api.calls.some((c) => c.path.startsWith('/api/org/members'))).toBe(false)
})

test('a plain member sees names but no emails and no controls', async ({ page }) => {
  await installSettingsApi(page, { admin: false })
  await page.goto('/settings?tab=members')
  await expect(page.getByRole('row', { name: /はるか/ })).toBeVisible()
  await expect(page.getByText('@mihon.example')).toHaveCount(0)
  await expect(page.getByRole('combobox')).toHaveCount(0)
  // 組織の「外部共有」は文で読める。スイッチは無い。
  await page.goto('/settings?tab=rules')
  await expect(page.getByRole('region', { name: '共有' })).toContainText('外部共有')
  await expect(page.getByRole('switch', { name: '外部共有' })).toHaveCount(0)
  await page.goto('/settings')
  await expect(page.getByRole('switch', { name: '道具のボタンに名前を出す' })).toBeVisible()
})

test('every icon-only button has a name, in the light, dark, and narrow screens', async ({ page }) => {
  // R1: タブごとに開き直すので、3 回 × 5 枚を見る。
  test.setTimeout(120_000)
  await installSettingsApi(page)
  const checkOne = async () => {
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
  // R1: タブを1つずつ開いて確かめる。
  const check = async (dark = false) => {
    for (const tab of ['', '?tab=agents', '?tab=rules', '?tab=members', '?tab=audit']) {
      await page.goto(`/settings${tab}`)
      if (dark) {
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
        await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
      }
      await expect(page.locator('[data-slot="settings-panel"]')).toBeVisible()
      if (tab === '?tab=members') await expect(page.getByRole('row', { name: /みお/ })).toBeVisible()
      if (tab === '?tab=agents') await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
      await checkOne()
    }
  }
  await check()
  await check(true)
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
  await page.goto('/settings?tab=members')
  await expect(page.getByRole('row', { name: /みお/ })).toBeVisible()
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_01_設定_明るい.png`, fullPage: true }))
  await page.getByRole('button', { name: 'みお を組織から外す' }).click()
  await page.getByRole('dialog').getByRole('radio').first().check()
  await settled().then(() => page.screenshot({ path: `${dir}/T1-10_04_持ち主を移す.png` }))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goto('/settings?tab=agents')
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

// 2026-12-06 本人の報告: 低い画面で「キーを作る」の窓が画面より長く、下の注意と「作る」に届かなかった。
// 窓は画面の中に収まり、中をホイールで送って（Radix のスクロールの止めの中でも）最後のボタンまで届き、押せる。
for (const size of [
  { width: 1280, height: 600 },
  { width: 390, height: 600 },
]) {
  test(`a dialog taller than the screen scrolls inside itself to its last button (${size.width}×${size.height})`, async ({
    page,
  }) => {
    const problems = watchErrors(page)
    const api = await installSettingsApi(page)
    await page.setViewportSize(size)
    await page.goto('/settings?tab=agents')
    await page.getByRole('button', { name: 'キーを作る' }).click()
    const box = page.getByRole('dialog', { name: 'キーを作る' })
    await expect(box).toBeVisible()
    await page.waitForFunction(() => document.getAnimations().length === 0)
    const rect = await box.boundingBox()
    expect(rect).not.toBeNull()
    expect(rect!.y).toBeGreaterThanOrEqual(0)
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(size.height)
    // 中身は窓より長い（この確かめが、収まるだけの窓で素通りしないように）。
    expect(await box.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true)

    await box.getByLabel('名前').fill('低い画面')
    const make = box.getByRole('button', { name: '作る', exact: true })
    const warning = box.locator('[data-slot="write-warning"]')
    // 後ろの画面（このアプリは window でなく #main の中で送る）が、ホイールの前後で動かないことも見る。
    const behind = () => page.evaluate(() => document.getElementById('main')?.scrollTop ?? -1)
    const behindBefore = await behind()
    expect(behindBefore).toBeGreaterThanOrEqual(0)
    // 後ろは送れる長さがある（送れない後ろなら、この確かめは素通りになる）。
    expect(
      await page.evaluate(() => {
        const main = document.getElementById('main')
        return !!main && main.scrollHeight > main.clientHeight
      }),
    ).toBe(true)
    // ホイールで窓の中を下まで送る（scrollIntoView は使わない。人と同じ道で届くか）。
    await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2)
    for (let i = 0; i < 20 && !(await inView(make, size.height)); i++) await page.mouse.wheel(0, 200)
    expect(await inView(make, size.height)).toBe(true)
    expect(await inView(warning, size.height)).toBe(true)
    // 後ろは動かない（Radix のスクロールの止めはそのまま）。
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect(await behind()).toBe(behindBefore)
    await make.click()
    await expect(page.getByRole('dialog', { name: 'キーができました' })).toBeVisible()
    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/api/api-keys')).toBe(true)
    expect(problems).toEqual([])
  })
}

/** 要素が画面の縦の中に、まるごと見えているか。 */
async function inView(target: Locator, height: number) {
  const r = await target.boundingBox()
  return !!r && r.y >= 0 && r.y + r.height <= height
}

test('T2b-2: the key dialog offers reply only (read comes with it) and warns while Write is chosen', async ({
  page,
}) => {
  const problems = watchErrors(page)
  await installSettingsApi(page)
  await page.goto('/settings?tab=agents')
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
      fileMaxBytes: 25 * MIB,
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
  await page.goto('/settings?tab=usage')
  const usage = page.getByRole('region', { name: '使用量' })
  const billing = usage.getByRole('region', { name: 'プランと支払い' })
  // 使用量のタブは、組織と使用量を読んでから出る（読み込みが2段）。
  await expect(usage).toBeVisible({ timeout: 15_000 })
  const check = async () => {
    await expect(usage).toBeVisible()
    await expect(usage.getByText('プラン: free')).toBeVisible()
    await expect(usage.getByRole('listitem')).toHaveCount(4)
    await expect(usage.getByText('上限に達しています').first()).toBeVisible()
    await expect(usage.getByText('上限を越えています')).toBeVisible()
    await expect(usage.getByText(/新しいほうの 2 つの公開リンクは止まっています/)).toBeVisible()
    await expect(usage.getByText('公開リンクを作れない種類: ページ')).toBeVisible()
    // 1つのファイルの上限（TD-7）: 項目は増やさず（上の 4 つのまま）、一覧の下の文の1行。
    const fileMax = usage.getByText('1つのファイルの大きさ（画像のほか）: 25 MiB まで', { exact: true })
    await expect(fileMax).toBeVisible()
    await expect(fileMax).toHaveJSProperty('tagName', 'P')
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

// ---------------------------------------------------------------------------------------------
// TA-1（SPEC v08 2g.3）: エージェントをつなぐ（URL と写す）を API キーより上に。API キーはたたむ。
// ---------------------------------------------------------------------------------------------

const keysToggle = (page: Page) => page.getByRole('button', { name: /^API キー（上級者向け）/ })

test('TA-1: “Connect an agent” is above API keys; the copy button copies only the /mcp URL and says so', async ({
  page,
  context,
}) => {
  const problems = watchErrors(page)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await installSettingsApi(page)
  await page.goto('/settings?tab=agents')
  await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
  const headings = await page.locator('main h2').allTextContents()
  const at = (name: string) => headings.findIndex((h) => h.startsWith(name))
  expect(at('エージェントをつなぐ')).toBeGreaterThanOrEqual(0)
  expect(at('エージェントをつなぐ')).toBeLessThan(at('API キー（上級者向け）'))
  const agents = page.getByRole('region', { name: 'エージェントをつなぐ' })
  const url = new URL('/mcp', page.url()).href
  await expect(agents.locator('[data-slot="mcp-url"]')).toHaveText(url)
  await tabTo(page, agents.getByRole('button', { name: '写す' }))
  await page.keyboard.press('Enter')
  await expect(agents.getByRole('status')).toHaveText('写しました')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url)
  // 期限の列: 更新券のある許可は日付、無い許可は「この回だけ」。
  await expect(page.getByRole('row', { name: /調査係/ })).toContainText('この回だけ')
  await expect(page.getByText('OAuth')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('TA-1: with live keys the keys are open; folded, the keyboard alone opens them and revokes a key', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const api = await installSettingsApi(page)
  await page.goto('/settings?tab=agents')
  const toggle = keysToggle(page)
  await expect(toggle).toContainText('有効なキー 2')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await tabTo(page, toggle)
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('row', { name: /毎朝のまとめ/ })).toBeHidden()
  await expect(toggle).toContainText('有効なキー 2') // たたんでも数は見える（G4）
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await tabTo(page, page.getByRole('button', { name: '毎朝のまとめ を取り消す' }))
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('alertdialog')
  await tabTo(page, confirm.getByRole('button', { name: '取り消す' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('row', { name: /毎朝のまとめ/ }).getByText('取り消し済み')).toBeVisible()
  expect(api.calls.some((c) => c.method === 'DELETE' && c.path === '/api/api-keys/k1')).toBe(true)
  await expect(toggle).toContainText('有効なキー 1')
  expect(problems).toEqual([])
})

test('TA-1: no live key → folded with “0”; /settings#settings-keys opens them and brings them into view', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const expired = sampleKeys().filter((k) => k.status !== 'active')
  await installSettingsApi(page, { keys: expired })
  await page.goto('/settings?tab=agents')
  const toggle = keysToggle(page)
  await expect(toggle).toContainText('有効なキー 0')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: 'キーを作る' })).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.goto('/settings#settings-keys')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: 'キーを作る' })).toBeVisible()
  await expect(toggle).toBeInViewport()
  expect(problems).toEqual([])
})

test('TA-1: an organization with agents turned off says so; the URL and the list stay (member)', async ({ page }) => {
  await installSettingsApi(page, { admin: false, agentsOff: true })
  await page.goto('/settings?tab=agents')
  const agents = page.getByRole('region', { name: 'エージェントをつなぐ' })
  await expect(agents.locator('[data-slot="agents-off"]')).toContainText('この組織では、エージェントが切られています')
  await expect(agents.locator('[data-slot="mcp-url"]')).toBeVisible()
  await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
})

test('TA-1 screenshots (only with SETTINGS_SCREENSHOTS): light, dark, narrow; folded keys; the guide', async ({
  page,
}) => {
  const dir = process.env.SETTINGS_SCREENSHOTS
  test.skip(!dir, 'SETTINGS_SCREENSHOTS が無いときは撮らない')
  const settled = () => page.waitForFunction(() => document.getAnimations().length === 0)
  const shot = async (name: string, fullPage = false) => {
    await settled()
    await page.screenshot({ path: `${dir}/${name}.png`, fullPage })
  }
  await installSettingsApi(page, { keys: sampleKeys().filter((k) => k.status !== 'active') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings#settings-agents')
  await expect(page.getByRole('row', { name: /下書き係/ })).toBeVisible()
  await expect(keysToggle(page)).toContainText('有効なキー 0')
  await shot('TA-1_01_つなぐ_明るい')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('TA-1_02_つなぐ_暗い')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))
  await page.setViewportSize({ width: 390, height: 844 })
  // 画面は中の入れ物で送るので、ページ全体の写真にはならない。区切りごとに見せて撮る。
  await page.getByRole('heading', { name: 'エージェントをつなぐ' }).scrollIntoViewIfNeeded()
  await page.evaluate(() => document.getElementById('settings-agents-title')?.scrollIntoView({ block: 'start' }))
  await shot('TA-1_03_つなぐ_スマホ幅')
  await page.evaluate(() => document.getElementById('settings-keys-title')?.scrollIntoView({ block: 'start' }))
  await shot('TA-1_03b_キー_スマホ幅')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'エージェントとつなぐ' }).click()
  await expect(page.getByRole('dialog', { name: 'エージェントから作る' })).toBeVisible()
  await shot('TA-1_04_手引き_明るい')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('TA-1_05_手引き_暗い')
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))
  await page.goto('/settings#settings-keys')
  await expect(page.getByRole('button', { name: 'キーを作る' })).toBeVisible()
  await page.getByRole('button', { name: 'キーを作る' }).click()
  await expect(page.locator('[data-slot="human-note"]')).toBeVisible()
  await shot('TA-1_06_キーを作る_一行')
})

test('TA-4: the agents list says “extends with use”, marks 180+ days, and shows the last-used day under the name on a phone', async ({
  page,
}) => {
  const DAY = 86_400_000
  const now = Date.now()
  const [first, second] = sampleGrants()
  const old = { ...first!, id: 'g0', clientId: 'c0', clientName: '古い係', createdAt: now - 200 * DAY }
  await installSettingsApi(page, { grants: [old, first!, second!] })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings#settings-agents')
  const agents = page.getByRole('region', { name: 'エージェントをつなぐ' })
  await expect(agents.locator('[data-slot="agents-list-lead"]')).toHaveText(
    '使っている間は、つないだままです。使わなくなったら、取り消してください。',
  )
  const oldRow = agents.getByRole('row', { name: /古い係/ })
  const draftRow = agents.getByRole('row', { name: /下書き係/ })
  await expect(oldRow.locator('[data-slot="grant-long-connected"]')).toHaveText('180 日以上つないでいます')
  await expect(draftRow.locator('[data-slot="grant-long-connected"]')).toHaveCount(0)
  await expect(draftRow.locator('[data-slot="grant-expiry"]')).toHaveText(/（使うと延びます）$/)
  await expect(agents.getByRole('row', { name: /調査係/ }).locator('[data-slot="grant-expiry"]')).toHaveText(
    'この回だけ',
  )
  // 広い画面: 最後に使った日は列に。名前の下には出ない。
  await expect(draftRow.locator('[data-slot="grant-last-used"]')).toBeVisible()
  await expect(draftRow.locator('[data-slot="grant-last-used-inline"]')).toBeHidden()

  const dir = process.env.SETTINGS_SCREENSHOTS
  const shot = async (name: string) => {
    if (!dir) return
    await page.waitForFunction(() => document.getAnimations().length === 0)
    await page.screenshot({ path: `${dir}/${name}.png` })
  }
  await page.evaluate(() => document.getElementById('settings-agents-list')?.scrollIntoView({ block: 'start' }))
  await shot('TA-4_01_一覧_明るい')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c-dark'))
  await shot('TA-4_02_一覧_暗い')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'u-c'))

  // スマホの幅: 列は隠れ、名前の下に出る。横にはみ出さない。
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(draftRow.locator('[data-slot="grant-last-used"]')).toBeHidden()
  await expect(draftRow.locator('[data-slot="grant-last-used-inline"]')).toBeVisible()
  await expect(draftRow.locator('[data-slot="grant-last-used-inline"]')).toHaveText(/^最後に使った日: /)
  await expect(oldRow.locator('[data-slot="grant-long-connected"]')).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
  await page.evaluate(() => document.getElementById('settings-agents-list')?.scrollIntoView({ block: 'start' }))
  await shot('TA-4_03_一覧_スマホ幅')
})

// ---------------------------------------------------------------------------------------------
// R1（SPEC_oss_release_v01 4.1・2 の条件5）: 設定をタブに分ける。節の中身は変えない。
// ---------------------------------------------------------------------------------------------

const R1_TABS = [
  { query: '', name: '自分', ready: (page: Page) => page.getByRole('switch', { name: '道具のボタンに名前を出す' }) },
  { query: '?tab=agents', name: 'エージェント', ready: (page: Page) => page.getByRole('row', { name: /下書き係/ }) },
  { query: '?tab=rules', name: '組織の決まり', ready: (page: Page) => page.getByRole('switch', { name: '外部共有' }) },
  { query: '?tab=members', name: 'メンバー', ready: (page: Page) => page.getByRole('row', { name: /みお/ }) },
  { query: '?tab=usage', name: '使用量', ready: (page: Page) => page.getByText('プラン: free') },
  { query: '?tab=audit', name: '記録', ready: (page: Page) => page.getByRole('link', { name: 'CSV で書き出す' }) },
] as const

/** 使用量のタブが出る組織（プランあり）と、60 行の監査の記録。 */
async function installR1(page: Page) {
  const kinds = Object.fromEntries(
    ['doc', 'board', 'sheet', 'slides', 'page'].map((k) => [k, { create: true, publicLink: true }]),
  )
  const MIB = 1024 * 1024
  const api = await installSettingsApi(page, {
    limits: {
      orgId: 'org-1',
      source: 'plan',
      plan: 'free',
      items: {
        artifacts: { used: 12, max: 30, remaining: 18 },
        attachmentBytes: { used: 12 * MIB, max: 100 * MIB, remaining: 88 * MIB },
        publicLinks: { used: 1, max: 3, remaining: 2 },
        members: { used: 6, max: 10, remaining: 4 },
      },
      fileMaxBytes: 25 * MIB,
      kinds,
      problems: [],
    },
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
  // 後で足した道が先に効く（Playwright）。監査の記録だけ 60 行にする。
  const audit = Array.from({ length: 60 }, (_, i) => ({
    id: `r${60 - i}`,
    at: new Date(Date.UTC(2026, 10, 27, 15, 0) - i * 3_600_000).toISOString(),
    action: i % 2 ? 'share.create' : 'invite.create',
    actor: { via: 'session', userId: 'u-ume', name: 'うめ' },
    targetType: i % 2 ? 'share' : 'invitation',
    targetId: `t-${i}`,
    artifactId: i % 2 ? 'd-report' : null,
    detail: i % 2 ? { subjectType: 'user', role: 'viewer' } : { kind: 'org', role: 'member' },
  }))
  await page.route(
    (url) => url.pathname === '/api/org/audit',
    (route) => route.fulfill({ json: { items: audit, next: null } }),
  )
  return api
}

/** 設定の中の操作の名前（R1 の前と後で、同じ取り方で比べる）。タブのリンクは除く。 */
function controlNames(page: Page) {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '#main main button, #main main a[href], #main main input, #main main select, #main main textarea, #main main [role="switch"]',
      ),
    )
      .filter((el) => !el.closest('[data-slot="settings-tabs"]'))
      .map((el) => {
        const labelledby = el.getAttribute('aria-labelledby')
        const name =
          el.getAttribute('aria-label') ??
          (labelledby
            ? labelledby
                .split(' ')
                .map((id) => document.getElementById(id)?.textContent ?? '')
                .join(' ')
            : // biome-ignore lint/performance/useDomNodeTextContent: the before list was read with innerText (what is shown)
              (el as HTMLElement).innerText ||
              (el as HTMLInputElement).placeholder ||
              (el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : '') ||
              '')
        return `${el.tagName.toLowerCase()}|${el.getAttribute('role') ?? ''}|${name.replace(/\s+/g, ' ').trim()}`
      }),
  )
}

/** R1 の前の1枚の画面（installSettingsApi の既定）の操作の名前。r1-shots/controls_before.txt から。 */
const CONTROLS_BEFORE = [
  'button|switch|道具のボタンに名前を出す',
  'button|switch|1文字のキーを使う',
  'button||写す',
  'button||下書き係 の許可を取り消す',
  'button||調査係 の許可を取り消す',
  'button||API キー（上級者向け） 有効なキー 2',
  'button||キーを作る',
  'button||毎朝のまとめ を取り消す',
  'button||取り込みの試し を取り消す',
  'button|switch|外部共有',
  'button|switch|公開リンク',
  'button|switch|ページ',
  'button|switch|エージェント（API キーと MCP）',
  'input||',
  'input||',
  'textarea||example.com',
  'button||保存',
  'input||https://',
  'button||保存',
  'input||メールアドレス',
  'select||メンバー 管理者',
  'button||招待する',
  'select||うめ の役割',
  'button||うめ を組織から外す',
  'select||はるか の役割',
  'button||はるか を組織から外す',
  'select||みお の役割',
  'button||みお を組織から外す',
  'select||そうた の役割',
  'button||そうた を組織から外す',
  'select||利用者 の役割',
  'button||利用者 を組織から外す',
  'select||みほんの工房 の役割',
  'button||みほんの工房 を組織から外す',
  'a||CSV で書き出す',
]

test('R1: the tabs hold the same controls as the one long page did (nothing lost, nothing added)', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const problems = watchErrors(page)
  await installSettingsApi(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  const after: string[] = []
  // 既定の偽の API は上限なし（OSS の既定）なので、使用量のタブは出ない（前の画面にも使用量は無かった）。
  for (const tab of R1_TABS.filter((t) => t.query !== '?tab=usage')) {
    await page.goto(`/settings${tab.query}`)
    await expect(tab.ready(page)).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(200)
    after.push(...(await controlNames(page)))
  }
  await expect(page.getByRole('navigation', { name: '設定の区分' }).getByRole('link')).toHaveText([
    '自分',
    'エージェント',
    '組織の決まり',
    'メンバー',
    '記録',
  ])
  const dir = process.env.R1_SHOTS
  if (dir) writeFileSync(`${dir}/controls_after.txt`, after.join('\n'))
  expect([...after].sort()).toEqual([...CONTROLS_BEFORE].sort())
  expect(problems).toEqual([])
})

test('R1: at 1280×800 every tab is at most 2,400px tall; the log shows 10 rows, then more', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const problems = watchErrors(page)
  await installR1(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  for (const tab of R1_TABS) {
    await page.goto(`/settings${tab.query}`)
    await expect(tab.ready(page)).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(200)
    const height = await page.evaluate(() => document.querySelector('#main main')?.scrollHeight ?? 0)
    expect(height, tab.name).toBeGreaterThan(0)
    expect(height, tab.name).toBeLessThanOrEqual(2400)
  }
  const table = page.getByRole('group', { name: '監査の記録の表' })
  await expect(table.getByRole('row')).toHaveCount(11)
  await page.getByRole('button', { name: 'もっと見る' }).click()
  await expect(table.getByRole('row')).toHaveCount(61)
  await expect(page.getByRole('button', { name: 'もっと見る' })).toHaveCount(0)
  expect(problems).toEqual([])
})

test('R1: old # links open the right tab and focus the section', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const problems = watchErrors(page)
  await installR1(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  for (const [hash, tab] of [
    ['#usage', '使用量'],
    ['#settings-agents', 'エージェント'],
    ['#settings-keys', 'エージェント'],
    ['#settings-org', '組織の決まり'],
    ['#settings-admin', '組織の決まり'],
    ['#settings-invite', 'メンバー'],
    ['#settings-members', 'メンバー'],
    ['#settings-audit', '記録'],
  ] as const) {
    await page.goto(`/settings${hash}`)
    await expect(tabs.getByRole('link', { name: tab, exact: true }), hash).toHaveAttribute('aria-current', 'page')
    const title = page.locator(`#${hash.slice(1)}-title`)
    await expect(title, hash).toBeInViewport()
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) => {
              const active = document.activeElement
              return !!active && (active.id === id || !!active.querySelector(`#${id}`))
            },
            `${hash.slice(1)}-title`,
          ),
        { message: hash },
      )
      .toBe(true)
  }
  // #settings-membership は、チームの組織のときだけある節。タブは「メンバー」を開く。
  await page.goto('/settings#settings-membership')
  await expect(tabs.getByRole('link', { name: 'メンバー', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(problems).toEqual([])
})

test('R1: tabs are links in the URL: keyboard reaches them, reload and back keep the tab', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const problems = watchErrors(page)
  await installR1(page)
  await page.goto('/settings')
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  await expect(tabs.getByRole('link', { name: '自分', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('自分だけに効きます。')).toBeVisible()
  await tabTo(page, tabs.getByRole('link', { name: 'エージェント', exact: true }))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings\?tab=agents$/)
  await expect(tabs.getByRole('link', { name: 'エージェント', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('自分のエージェントのつなぎ方です。')).toBeVisible()
  await page.reload()
  await expect(tabs.getByRole('link', { name: 'エージェント', exact: true })).toHaveAttribute('aria-current', 'page')
  await tabs.getByRole('link', { name: '組織の決まり' }).click()
  await expect(page).toHaveURL(/\?tab=rules$/)
  await expect(page.getByText('組織の全員に効きます。')).toBeVisible()
  for (const name of ['共有', 'エージェント', '招待と通報']) {
    await expect(page.getByRole('heading', { level: 3, name, exact: true })).toBeVisible()
  }
  await expect(
    page.getByRole('region', { name: '共有', exact: true }).getByRole('switch', { name: '外部共有' }),
  ).toBeVisible()
  await page.goBack()
  await expect(tabs.getByRole('link', { name: 'エージェント', exact: true })).toHaveAttribute('aria-current', 'page')
  // 見えないタブの道（そんなタブは無い）は「自分」。
  await page.goto('/settings?tab=nope')
  await expect(tabs.getByRole('link', { name: '自分', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(problems).toEqual([])
})

test('R1: at 390px only the tab row scrolls sideways, never the page', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const problems = watchErrors(page)
  await installR1(page)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const tab of R1_TABS) {
    await page.goto(`/settings${tab.query}`)
    await expect(tab.ready(page)).toBeVisible({ timeout: 15_000 })
    const wide = await page.evaluate(() => {
      const main = document.getElementById('main')
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: main ? main.scrollWidth - main.clientWidth : -1,
      }
    })
    expect(wide.doc, tab.name).toBeLessThanOrEqual(0)
    expect(wide.main, tab.name).toBeLessThanOrEqual(0)
  }
  // 開いたタブ（最後の「記録」）は、並びの中で見える所まで送ってある。
  const nav = page.getByRole('navigation', { name: '設定の区分' })
  await expect(nav.getByRole('link', { name: '記録' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: '記録' })).toBeInViewport({ ratio: 1 })
  // 並びは自分の中で横に送れる。最初のタブ（自分）にも戻れる。
  expect(await nav.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')
  await nav.evaluate((el) => {
    el.scrollLeft = 0
  })
  await expect(nav.getByRole('link', { name: '自分' })).toBeInViewport({ ratio: 1 })
  expect(problems).toEqual([])
})

test('R1 screenshots (only with R1_SHOTS): each tab at 1280 and 390', async ({ page }) => {
  // R1: タブを1つずつ開き直す（重い機械でも、30 秒を越えうる）。
  test.setTimeout(120_000)
  const dir = process.env.R1_SHOTS
  test.skip(!dir, 'R1_SHOTS が無いときは撮らない')
  await installR1(page)
  const settled = () => page.waitForFunction(() => document.getAnimations().length === 0)
  const heights: string[] = []
  for (const [i, tab] of R1_TABS.entries()) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 })
      await page.goto(`/settings${tab.query}`)
      await expect(tab.ready(page)).toBeVisible({ timeout: 15_000 })
      await settled()
      // 画面は #main の中で送るので、全体を撮るには、窓を中身の高さにする。
      const height = await page.evaluate(() => document.querySelector('#main main')?.scrollHeight ?? 0)
      heights.push(`${tab.name}\t${width}\t${height}`)
      await page.setViewportSize({ width, height: Math.max(width === 1280 ? 800 : 844, height + 40) })
      await settled()
      await page.screenshot({ path: `${dir}/${String(i + 1).padStart(2, '0')}_${tab.name}_${width}.png` })
    }
  }
  writeFileSync(`${dir}/heights_after.txt`, heights.join('\n'))
})
