import { expect, type Locator, type Page, test } from '@playwright/test'
import { installSettingsApi } from './fixtures/settings-api'

// 組織の決まりと監査の記録（TC-3）を、本物の Chromium で、キーボードだけで動かす。/api は偽物（fixtures/settings-api.ts）。
// 写真は `ORG_SETTINGS_SHOTS=<置き場>` を付けたときだけ撮る（広い画面・狭い画面 × 明るい・暗い）。
// R1 から、組織の決まりは「組織の決まり」のタブ（`?tab=rules`）、監査の記録は「記録」のタブ（`?tab=audit`）にある。

test.use({ locale: 'ja-JP' })
const SHOTS = process.env.ORG_SETTINGS_SHOTS

async function tabTo(page: Page, target: Locator, { max = 160 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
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

async function setTheme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    if (d) document.documentElement.setAttribute('data-theme', 'u-c-dark')
    else document.documentElement.removeAttribute('data-theme')
  }, dark)
  if (dark) await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await page.waitForTimeout(400)
}

async function shots(page: Page, name: string, target: Locator) {
  if (!SHOTS) return
  for (const [w, h, size] of [
    [1280, 900, '広い'],
    [390, 844, '狭い'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h })
    for (const dark of [false, true]) {
      await setTheme(page, dark)
      await target.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${SHOTS}/TC-3_${name}_${size}_${dark ? '暗い' : '明るい'}.png` })
    }
  }
  await setTheme(page, false)
  await page.setViewportSize({ width: 1280, height: 900 })
}

test('keyboard only: an admin turns agents off, lets members invite, limits domains, sets the report address; the audit log shows it', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const api = await installSettingsApi(page)
  await page.goto('/settings?tab=rules')
  const rules = page.getByRole('region', { name: '組織の決まり' })
  await expect(rules).toBeVisible()

  // 1. エージェントを切る（Tab で届き、Space で切り替え）。
  const agents = rules.getByRole('switch', { name: 'エージェント（API キーと MCP）' })
  await tabTo(page, agents)
  await page.keyboard.press('Space')
  await expect(agents).toHaveAttribute('aria-checked', 'false')
  await expect(agents).toContainText('オフ')
  expect(api.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
    orgId: 'org-1',
    settings: { agents: false },
  })
  await expect(agents).not.toHaveAttribute('aria-busy', 'true')

  // 2. 招ける人を「メンバーも」に（矢印のキー）。
  const admins = rules.getByRole('radio', { name: '管理者だけ' })
  await tabTo(page, admins)
  await page.keyboard.press('ArrowRight')
  await expect(rules.getByRole('radio', { name: 'メンバーも' })).toBeChecked()
  expect(api.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
    orgId: 'org-1',
    settings: { invitePolicy: 'members' },
  })
  await expect(agents).not.toHaveAttribute('aria-busy', 'true')

  // 3. ドメインを入れて保存。
  const domains = rules.getByRole('textbox', { name: 'ドメイン（1行に1つ）' })
  await tabTo(page, domains)
  await page.keyboard.type('mihon.example')
  await page.keyboard.press('Enter')
  await page.keyboard.type('client.example')
  await page.keyboard.press('Tab')
  await expect(page.locator(':focus')).toHaveText('保存')
  await page.keyboard.press('Enter')
  await expect
    .poll(() => api.calls.filter((c) => c.method === 'PATCH').at(-1)?.body)
    .toEqual({
      orgId: 'org-1',
      settings: { inviteDomains: ['mihon.example', 'client.example'] },
    })
  // 保存が終わる（答えが戻る）まで待つ。保存中は、どの決まりも次の保存を受けない（スイッチに aria-busy が付く）。
  await expect(agents).not.toHaveAttribute('aria-busy', 'true')

  // 4. 通報の宛先（Enter で送る）。
  const report = rules.getByRole('textbox', { name: '通報の宛先（URL かメール）' })
  await tabTo(page, report)
  await page.keyboard.type('abuse@mihon.example')
  await page.keyboard.press('Enter')
  await expect
    .poll(() => api.calls.filter((c) => c.method === 'PATCH').at(-1)?.body)
    .toEqual({
      orgId: 'org-1',
      settings: { reportContact: 'abuse@mihon.example' },
    })

  await shots(page, '01_組織の決まり', rules)

  // 5. 監査の記録: 今の変更が上に出る。CSV のリンクに Tab で届く。
  const audit = page.getByRole('region', { name: '監査の記録' })
  await page.goto('/settings?tab=audit')
  await expect(audit.getByRole('group', { name: '監査の記録の表' })).toContainText(
    '通報の宛先: — → abuse@mihon.example',
  )
  await expect(audit).toContainText('はる のエージェント')
  const csv = audit.getByRole('link', { name: 'CSV で書き出す' })
  await tabTo(page, csv)
  await expect(csv).toHaveAttribute('href', '/api/org/audit.csv?orgId=org-1')
  await shots(page, '02_監査の記録', audit)

  expect(problems).toEqual([])
})

test('a member sees the rules as words and no audit log', async ({ page }) => {
  const problems = watchErrors(page)
  await installSettingsApi(page, { admin: false })
  await page.goto('/settings?tab=rules')
  const rules = page.getByRole('region', { name: '組織の決まり' })
  await expect(rules).toContainText('この決まりを変えられるのは、組織の管理者だけです。')
  await expect(rules.getByRole('switch')).toHaveCount(0)
  await expect(page.getByRole('region', { name: '監査の記録' })).toHaveCount(0)
  // 記録のタブも出ない。その道を開いても「自分」になる。
  const tabs = page.getByRole('navigation', { name: '設定の区分' })
  await expect(tabs.getByRole('link', { name: '記録' })).toHaveCount(0)
  await page.goto('/settings?tab=audit')
  await expect(tabs.getByRole('link', { name: '自分' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('region', { name: '監査の記録' })).toHaveCount(0)
  await page.goto('/settings?tab=rules')
  await shots(page, '03_メンバーから', rules)
  expect(problems).toEqual([])
})
