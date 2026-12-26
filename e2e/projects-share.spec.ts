import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, type Route, test } from '@playwright/test'
import { installListApi, ME, sampleItems } from './fixtures/list-api'

// SPEC_projects T4b-1（共有のプロジェクトの画面）。本物の Chromium で、束はビルド済みのもの。/api だけを fixtures が答える。
// - 切り替えが on: プロジェクトのホームの頭（自分だけの間の「メンバーを足す」）→ 設定とメンバー（1ページ。メンバーの所へ飛ぶ）。
//   「メンバーと使う」の確かめで、ほかの人の項目に同意してから共有を入れる。
// - 切り替えが off: 同じ答えでも、共有の状態・設定とメンバー・共有の印は出ない。
// - `T4B1_SHOTS` に置き場を渡すと、1280 と 390 の幅で、on と off の画面を撮る。

test.use({ locale: 'ja-JP' })

const SHOTS = process.env.T4B1_SHOTS
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

function watchProblems(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'メニュー' }).first()

type Summary = {
  state: 'off' | 'on' | 'paused'
  role: string | null
  description: string | null
  memberCount: number
  hasGuests: boolean
  needsManager: boolean
}

function folders(shared: Partial<Summary>) {
  return [
    {
      id: 'f-sample',
      orgId: 'org',
      name: '見本の案件',
      parentId: null,
      projectId: 'f-sample',
      project: {
        state: 'on',
        role: 'manager',
        description: '見積もりと報告をまとめる',
        memberCount: 1,
        hasGuests: false,
        needsManager: false,
        ...shared,
      },
    },
    {
      id: 'f-internal',
      orgId: 'org',
      name: '社内',
      parentId: null,
      projectId: 'f-internal',
      project: { state: 'off', role: null, description: null, memberCount: 0, hasGuests: false, needsManager: false },
    },
  ]
}

/**
 * プロジェクトの口（packages/api の projects.ts の形をまねる）。fixtures の後に足すので、こちらが先に答える。
 * `/api/folders` の答えは、プロジェクトの欄つきの行に差し替える。
 */
async function installProjectApi(
  page: Page,
  start: {
    projectsMode?: string
    summary: Partial<Summary>
    others?: number
    /** 自分の役割（既定は管理）。管理でなければ、佐藤 花子 を管理の人にして始める。 */
    role?: string
  },
) {
  const myRole = start.role ?? 'manager'
  const store = {
    left: false,
    rechecks: 0,
    rev: 3,
    state: (start.summary.state ?? 'on') as Summary['state'],
    others: start.others ?? null,
    members: [
      { userId: ME.id, name: ME.name, email: ME.email, role: myRole, active: true },
      ...(myRole === 'manager'
        ? []
        : [{ userId: 'u-sato', name: '佐藤 花子', email: 'sato@example.com', role: 'manager', active: true }]),
    ] as {
      userId: string
      name: string
      email: string
      role: string
      active: boolean
      guest?: boolean
    }[],
    calls: [] as { method: string; path: string; body: unknown }[],
  }
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
  await page.route(
    (url) => url.pathname === '/api/folders',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const mode = start.projectsMode === undefined ? {} : { projectsMode: start.projectsMode }
      const rows = folders({ ...start.summary, role: myRole, state: store.state, memberCount: store.members.length })
      // 抜けた後は、その行は見えない。
      return json(route, { orgId: 'org', ...mode, items: store.left ? rows.slice(1) : rows })
    },
  )
  await page.route(
    (url) => url.pathname === '/api/org/members',
    (route) =>
      json(route, {
        orgId: 'org',
        role: 'owner',
        canManage: true,
        truncated: false,
        items: [
          { userId: ME.id, name: ME.name, avatarUrl: null, role: 'owner', active: true, isMe: true, email: ME.email },
          {
            userId: 'u-sato',
            name: '佐藤 花子',
            avatarUrl: null,
            role: 'member',
            active: true,
            isMe: false,
            email: 'sato@example.com',
          },
        ],
      }),
  )
  await page.route(
    (url) => url.pathname.startsWith('/api/projects/'),
    async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const method = request.method()
      const body = request.postData() ? request.postDataJSON() : undefined
      store.calls.push({ method, path: url.pathname, body })
      const tail = url.pathname.replace(/^\/api\/projects\/[^/]+/, '')
      const view = () => ({
        id: 'f-sample',
        orgId: 'org',
        name: '見本の案件',
        description: '見積もりと報告をまとめる',
        state: store.state,
        orgRole: null,
        rev: store.rev,
        sharedAt: store.state === 'off' ? null : '2026-12-01T00:00:00.000Z',
        pausedAt: store.state === 'paused' ? '2026-12-10T00:00:00.000Z' : null,
        memberCount: store.members.length,
        hasGuests: false,
      })
      if (tail === '' && method === 'GET') return json(route, { project: view(), role: myRole, pins: [] })
      if (tail === '/sharing' && method === 'PUT') {
        if (body.shared && store.others !== null) {
          if (body.othersItems !== 'return') return json(route, { error: 'others_items', count: store.others }, 409)
          if (body.expect !== store.others)
            return json(route, { error: 'others_items_changed', count: store.others }, 409)
        }
        const returned = body.shared ? (store.others ?? 0) : 0
        store.state = body.shared ? 'on' : 'off'
        store.rev += 1
        return json(route, { project: view(), returned })
      }
      // 確かめ直す: 1回めはまだ止まっている。2回めに戻る。
      if (tail === '/sharing/recheck' && method === 'POST') {
        store.rechecks += 1
        if (store.rechecks > 1) store.state = 'on'
        return json(route, { state: store.state, project: view() })
      }
      if (tail === '/members' && method === 'GET') return json(route, { candidatesOnly: false, items: store.members })
      const member = tail.match(/^\/members\/([^/]+)$/)
      if (member && method === 'PUT') {
        const userId = decodeURIComponent(member[1])
        store.members.push({ userId, name: '佐藤 花子', email: 'sato@example.com', role: body.role, active: true })
        return json(route, { member: { userId, role: body.role } })
      }
      if (member && method === 'DELETE' && decodeURIComponent(member[1]) === ME.id) {
        const others = store.members.filter((m) => m.userId !== ME.id && m.role === 'manager')
        if (myRole === 'manager' && others.length === 0) return json(route, { error: 'last_manager' }, 409)
        store.members = store.members.filter((m) => m.userId !== ME.id)
        store.left = true
        return json(route, { userId: ME.id, removed: true })
      }
      if (tail === '/invitations' && method === 'GET') return json(route, { items: [], accessNote: false })
      return json(route, { error: 'not_found' }, 404)
    },
  )
  return store
}

test('switch on: the only-me home leads to members, adding a person from the org works', async ({ page }) => {
  // 2つの幅で、ホームと設定を開き直す（機械が混んでいると 30 秒を越える）。
  test.setTimeout(120_000)
  const problems = watchProblems(page)
  await installListApi(page, { items: sampleItems() })
  const store = await installProjectApi(page, { projectsMode: 'on', summary: { memberCount: 1 } })

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto('/?folder=f-sample')
    await expect(page.getByRole('heading', { level: 1, name: '見本の案件' })).toBeVisible()
    await expect(page.getByTestId('project-state')).toHaveText('メンバーと使う設定です。今は自分だけです')
    await expect(page.getByRole('link', { name: 'メンバーを足す' })).toBeVisible()
    if (width === 1280) await expect(nav(page).getByTestId('nav-project-shared')).toHaveCount(1)
    await shot(page, `on-home-${width}`)
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/?folder=f-sample')
  await page.getByRole('link', { name: 'メンバーを足す' }).click()
  const settings = page.getByTestId('project-settings')
  await expect(settings.getByRole('heading', { level: 1, name: '設定とメンバー' })).toBeVisible()
  await expect(page).toHaveURL(/view=settings#project-members$/)
  await expect(settings.getByTestId('project-members').getByRole('listitem')).toHaveCount(1)
  await expect(settings.getByText('まだ自分だけです。メンバーを足すと、一緒に使えます。')).toBeVisible()
  // 管理の人が自分だけなので、抜けられない（理由をつなげて出す）。
  const leaveButton = settings.getByTestId('project-leave').getByRole('button', { name: '抜ける' })
  await expect(leaveButton).toBeDisabled()
  await expect(leaveButton).toHaveAccessibleDescription(/管理の人が自分だけなので、抜けられません/)
  // メンバーの所が画面に入っている（飛んだ先）。
  await expect(page.locator('#project-members-title')).toBeInViewport()

  const person = settings.getByLabel('組織の人')
  await expect(person).toBeEnabled()
  await person.selectOption('u-sato')
  await settings.getByRole('button', { name: '足す', exact: true }).click()
  await expect(page.getByText('佐藤 花子 を足しました')).toBeVisible()
  await expect(settings.getByTestId('project-members').getByRole('listitem')).toHaveCount(2)
  expect(store.calls.find((call) => call.method === 'PUT')?.body).toEqual({ role: 'editor' })

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto('/?folder=f-sample&view=settings')
    await expect(page.getByTestId('project-members').getByRole('listitem')).toHaveCount(2)
    // 狭い幅でも、横にはみ出さない。
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await shot(page, `on-settings-${width}`)
    // 外枠の中で巻く画面なので、メンバーの区切りは、その部分だけをもう1枚。
    if (SHOTS) {
      await page
        .locator('section[aria-labelledby="project-members-title"]')
        .screenshot({ path: join(SHOTS, `on-members-${width}.png`) })
    }
  }
  expect(problems).toEqual([])
})

test('switch on: share a project, agreeing to return other people’s items first', async ({ page }) => {
  const problems = watchProblems(page)
  await installListApi(page, { items: sampleItems() })
  const store = await installProjectApi(page, {
    projectsMode: 'on',
    summary: { state: 'off', role: null, memberCount: 0 },
    others: 2,
  })
  await page.goto('/?folder=f-sample')
  await expect(page.getByTestId('project-state')).toHaveText('自分の整理用')
  await page.getByRole('button', { name: 'メンバーと使う' }).click()
  const dialog = page.getByRole('dialog', { name: '「見本の案件」をメンバーと使いますか？' })
  await expect(dialog.getByText(/^このプロジェクトの中の \d+ 件/)).toBeVisible()
  await shot(page, 'on-share-dialog-1280')
  await dialog.getByRole('button', { name: 'メンバーと使う' }).click()
  const others = dialog.getByTestId('share-others')
  await expect(others).toContainText('ほかの人の 2 件は、組織の直下に戻します')
  await expect(dialog.getByRole('button', { name: 'メンバーと使う' })).toBeDisabled()
  await others.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'メンバーと使う' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('「見本の案件」をメンバーと使えるようにしました')).toBeVisible()
  await expect(page.getByTestId('project-state')).toHaveText('メンバーと使う設定です。今は自分だけです')
  expect(store.calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
    { rev: 3, shared: true },
    { rev: 3, shared: true, othersItems: 'return', expect: 2 },
  ])
  // 初めの 409（ほかの人の項目がある）は、決まった答え。ブラウザーが読み込みの失敗として書くのは除く。
  expect(problems.filter((text) => !text.includes('status of 409'))).toEqual([])
})

test('switch on: a member leaves the project from the bottom of settings and lands on the home', async ({ page }) => {
  test.setTimeout(90_000)
  const problems = watchProblems(page)
  await installListApi(page, { items: sampleItems() })
  const store = await installProjectApi(page, { projectsMode: 'on', summary: { memberCount: 2 }, role: 'editor' })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    // 管理でないメンバーも、ホームの「設定とメンバー」から行ける。
    await page.goto('/?folder=f-sample')
    await page.getByRole('link', { name: '設定とメンバー' }).click()
    const row = page.getByTestId('project-leave')
    await expect(row).toBeVisible()
    await expect(page.getByTestId('settings-read-only')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    await row.scrollIntoViewIfNeeded()
    await row.getByRole('button', { name: '抜ける' }).click()
    const dialog = page.getByRole('alertdialog', { name: '「見本の案件」から抜けますか？' })
    await expect(dialog.getByText('戻るには、管理の人に足してもらいます。')).toBeVisible()
    // 開くときの動きが済んでから撮る。
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
    await shot(page, `on-leave-dialog-${width}`)
    if (width === 1280) {
      await dialog.getByRole('button', { name: 'やめる' }).click()
      await expect(dialog).toBeHidden()
      await expect(row.getByRole('button', { name: '抜ける' })).toBeFocused()
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('alertdialog').getByRole('button', { name: '抜ける' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(nav(page).getByRole('link', { name: /社内/ })).toBeVisible()
  await expect(page.getByText('「見本の案件」から抜けました')).toBeVisible()
  await expect(nav(page).getByRole('link', { name: /見本の案件/ })).toHaveCount(0)
  expect(store.calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([
    `/api/projects/f-sample/members/${ME.id}`,
  ])
  expect(problems).toEqual([])
})

test('switch on: a paused project says so, blocks widening with a reason, and comes back after "check again"', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const problems = watchProblems(page)
  await installListApi(page, { items: sampleItems() })
  const store = await installProjectApi(page, { projectsMode: 'on', summary: { state: 'paused' } })
  const band = page.getByTestId('project-paused')
  const noOverflow = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto('/?folder=f-sample')
    await expect(band).toContainText('このプロジェクトの共有は止まっています。')
    if (width === 1280) await expect(nav(page).getByTestId('nav-project-paused')).toHaveText('停止中')
    await noOverflow()
    await shot(page, `paused-home-${width}`)
    await band.getByRole('link', { name: '設定とメンバー' }).click()
    const settings = page.getByTestId('project-settings')
    await expect(settings.getByTestId('project-paused')).toBeVisible()
    const add = settings.getByRole('button', { name: '足す', exact: true })
    await expect(add).toBeDisabled()
    await expect(add).toHaveAccessibleDescription('共有が止まっている間は、メンバーを足せません。')
    await noOverflow()
    await shot(page, `paused-settings-${width}`)
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/?folder=f-sample')
  await page.locator('#import-open').click()
  await expect(page.getByText('共有が止まっている間は、このプロジェクトの中で作れません。')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const again = band.getByRole('button', { name: '確かめ直す' })
  await again.press('Enter')
  await expect(band.getByRole('status')).toContainText('まだ止まっています。')
  await again.press('Enter')
  await expect(page.getByText('「見本の案件」の共有が元に戻りました')).toBeVisible()
  await expect(band).toHaveCount(0)
  await expect(nav(page).getByTestId('nav-project-paused')).toHaveCount(0)
  expect(store.rechecks).toBe(2)
  expect(problems).toEqual([])
})

test('switch off: the same answers show no sharing state, settings or shared mark', async ({ page }) => {
  test.setTimeout(90_000)
  const problems = watchProblems(page)
  await installListApi(page, { items: sampleItems() })
  const store = await installProjectApi(page, { summary: { memberCount: 3 } })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto('/?folder=f-sample')
    await expect(page.getByRole('heading', { level: 1, name: '見本の案件' })).toBeVisible()
    await expect(page.getByTestId('project-state')).toHaveCount(0)
    await expect(page.getByRole('link', { name: '設定とメンバー' })).toHaveCount(0)
    await expect(page.getByTestId('nav-project-shared')).toHaveCount(0)
    await shot(page, `off-home-${width}`)
  }
  await page.goto('/?folder=f-sample&view=settings')
  await expect(page.getByRole('heading', { level: 1, name: '見本の案件' })).toBeVisible()
  await expect(page.getByTestId('project-settings')).toHaveCount(0)
  expect(store.calls).toEqual([])
  expect(problems).toEqual([])
})
