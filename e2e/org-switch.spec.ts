import { expect, type Locator, type Page, type Route, test } from '@playwright/test'

// 今の組織を通す（TK-1b。SPEC v08 2f 章 F6 の 3・6）を、本物の Chromium で、キーボードだけで動かす。
// 画面は本物（wrangler dev が配るビルド済みの束）。/api はこのファイルの偽物が答える（手元の wrangler dev にはクラウド版の
// ログインが無いため。組織で絞る形は packages/api の routes/current-org.test.ts が本物で見る）。中身は架空の例。
// 写真は `ORG_SWITCH_SHOTS=<置き場>` を付けたときだけ撮る（広い画面・狭い画面 × 明るい・暗い）。

test.use({ locale: 'ja-JP' })
const SHOTS = process.env.ORG_SWITCH_SHOTS

const ME = { id: 'u-me', name: 'うめ', email: 'me@example.com', avatarUrl: null }
const MIO = { id: 'u-mio', name: 'みお', avatarUrl: null }

type Org = { id: string; name: string; kind: 'personal' | 'team'; role: 'owner' | 'admin' | 'member' }

function world() {
  const orgs: Org[] = [
    { id: 'P', name: 'うめ', kind: 'personal', role: 'owner' },
    { id: 'T', name: '営業チーム', kind: 'team', role: 'member' },
  ]
  const guest = { id: 'G', name: '取引先の会社', kind: 'team' as const }
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
  const item = (id: string, title: string, orgId: string, mine = true, kind: 'doc' | 'board' = 'doc') => ({
    id,
    orgId,
    kind,
    title,
    folderId: null,
    role: mine ? 'owner' : 'viewer',
    owner: mine ? { id: ME.id, name: ME.name, avatarUrl: null } : MIO,
    starred: false,
    starredAt: null,
    metaRev: 1,
    currentVersion: 1,
    ...(mine ? { sharing: 'private' } : {}),
    url: `http://127.0.0.1/${kind === 'board' ? 'b' : 'd'}/${id}`,
    createdAt: ago(60),
    updatedAt: ago(60),
  })
  return {
    orgs,
    guest,
    currentOrgId: 'P' as string,
    items: [
      item('p1', '自分の読書メモ', 'P'),
      item('p2', '旅行の計画', 'P', true, 'board'),
      item('t1', '11月の営業計画', 'T'),
      item('t2', '商談のふりかえり', 'T', false, 'board'),
      item('g1', '見積もりの下書き（取引先）', 'G', false),
    ],
    folders: [
      { id: 'fp', orgId: 'P', name: '個人のメモ帳', parentId: null },
      { id: 'ft', orgId: 'T', name: '提案書', parentId: null },
    ],
    calls: [] as { method: string; path: string; body: unknown }[],
  }
}

async function install(page: Page) {
  const w = world()
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/config') return route.continue()
    // 開いた印（左のメニューの「最近使ったもの」）。本物は 204（routes/artifacts.ts）。
    if (route.request().method() === 'PUT' && /^\/api\/artifacts\/[^/]+\/opened$/.test(url.pathname)) {
      return route.fulfill({ status: 204 })
    }
    // 左のメニューの保存容量が読む上限。上限の無いサーバーと同じ答え（左のメニューには出ない）。
    if (url.pathname === '/api/org/limits' && request.method() === 'GET') {
      const none = { used: 0, max: null, remaining: null }
      return json(route, {
        orgId: url.searchParams.get('orgId'),
        source: 'none',
        plan: null,
        items: { artifacts: none, attachmentBytes: none, publicLinks: none, members: none },
        kinds: {},
        problems: [],
      })
    }
    const method = request.method()
    const body = request.postData() ? request.postDataJSON() : undefined
    w.calls.push({ method, path: url.pathname + url.search, body })
    const path = url.pathname
    const p = url.searchParams
    const asked = p.get('orgId')
    const inOrg = (orgId: string) =>
      asked === null || orgId === asked || (p.get('guestOrgs') === '1' && orgId === w.guest.id)
    // 画面の言語をメールの言語として伝える（TI-5。web/src/lib/mail-locale.ts）。受けるだけ。
    if (path === '/api/notifications/mail' && route.request().method() === 'PUT') return json(route, { ok: true })
    if (path === '/api/me') {
      return json(route, { user: ME, memberships: [], orgs: w.orgs, currentOrgId: w.currentOrgId, teams: true })
    }
    if (path === '/api/me/current-org' && method === 'PUT') {
      if (!w.orgs.some((o) => o.id === body.orgId)) return json(route, { error: 'invalid_org' }, 422)
      w.currentOrgId = body.orgId
      return json(route, { currentOrgId: body.orgId })
    }
    if (path === '/api/orgs' && method === 'POST') {
      const org: Org = { id: `N${w.orgs.length}`, name: body.name, kind: 'team', role: 'owner' }
      w.orgs.push(org)
      return json(route, { org: { ...org, createdAt: 1 } }, 201)
    }
    if (path === '/api/notifications/count') return json(route, { unread: 0 })
    if (path === '/api/notifications') return json(route, { items: [], unread: 0 })
    if (path === '/api/folders' && method === 'GET') {
      return json(route, { orgId: asked, items: w.folders.filter((f) => f.orgId === asked) })
    }
    if (path === '/api/trash') return json(route, { items: [], nextCursor: null })
    if (path === '/api/artifacts' && method === 'GET') {
      const filter = p.get('filter') ?? 'all'
      const items = w.items.filter((item) => {
        if (!inOrg(item.orgId)) return false
        if (filter === 'mine' && item.owner.id !== ME.id) return false
        if (filter === 'shared' && item.owner.id === ME.id) return false
        if (filter === 'starred' && !item.starred) return false
        // 最近使ったもの: この手元の API は開いたことを覚えない（左のメニューには出ない）。
        if (filter === 'recent') return false
        if (p.get('folderId') && item.folderId !== p.get('folderId')) return false
        return true
      })
      const orgs = [...w.orgs, w.guest]
        .filter((o) => items.some((i) => i.orgId === o.id))
        .map((o) => ({ id: o.id, name: o.name, kind: o.kind }))
      return json(route, { items, nextCursor: null, orgs })
    }
    return json(route, { error: 'not_found' }, 404)
  })
  return w
}

function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

async function tabTo(page: Page, target: Locator, { max = 60 } = {}) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((node) => node === document.activeElement)) return
  }
  throw new Error(`Tab で届かなかった: ${target}`)
}

async function setTheme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    if (d) document.documentElement.setAttribute('data-theme', 'u-c-dark')
    else document.documentElement.removeAttribute('data-theme')
  }, dark)
  if (dark) await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await page.waitForTimeout(300)
}

/** 広い・狭い × 明るい・暗い。`open` は、その幅でメニューを開く（狭い幅は左のメニューを横から出す）。 */
async function shots(page: Page, name: string, open?: (narrow: boolean) => Promise<void>) {
  if (!SHOTS) return
  for (const [w, h, size] of [
    [1280, 860, '広い'],
    [390, 844, '狭い'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h })
    for (const dark of [false, true]) {
      await setTheme(page, dark)
      if (open) {
        await open(w < 900)
        // 開く動き（フェード・横から出る）が終わってから撮る。
        await page.waitForTimeout(700)
      }
      await page.screenshot({ path: `${SHOTS}/TK-1b_${name}_${size}_${dark ? '暗い' : '明るい'}.png` })
      if (open) {
        // メニューと、狭い幅の横の欄を、消えるまで閉じる。
        for (let i = 0; i < 4; i++) {
          const left = (await page.getByRole('menu').count()) + (await page.getByRole('dialog').count())
          if (left === 0) break
          await page.keyboard.press('Escape')
          await page.waitForTimeout(400)
        }
        await expect(page.getByRole('dialog')).toHaveCount(0)
      }
    }
  }
  await setTheme(page, false)
  await page.setViewportSize({ width: 1280, height: 860 })
}

const listReads = (calls: { method: string; path: string }[]) =>
  calls.filter((c) => c.method === 'GET' && /^\/api\/(artifacts|folders|trash)(\?|$)/.test(c.path))
const orgOf = (path: string) => new URL(path, 'http://x').searchParams.get('orgId')

test('keyboard only: switch to the team, see only its list and folders, then back; every list read names the org', async ({
  page,
}) => {
  const problems = watchErrors(page)
  const w = await install(page)
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'メニュー' }).first()
  const switcher = nav.getByRole('button', { name: '組織を切り替える（今は 個人）' })
  await expect(switcher).toBeVisible()
  await expect(page.getByRole('link', { name: '自分の読書メモ' })).toBeVisible()
  await expect(page.getByRole('link', { name: '11月の営業計画' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: '個人のメモ帳' })).toBeVisible()

  await shots(page, '一覧と切り替え', async (narrow) => {
    if (narrow) {
      await page.getByRole('button', { name: 'メニューを開く' }).click()
      const sheet = page.getByRole('dialog')
      await expect(sheet).toBeVisible()
      await page.waitForTimeout(600)
      await sheet.getByRole('button', { name: /組織を切り替える/ }).click()
    } else {
      await switcher.click()
    }
    await expect(page.getByRole('menu')).toBeVisible()
  })

  // キーボードだけ: Tab で切り替えへ、Enter で開き、↓ で営業チーム、Enter で選ぶ。
  await tabTo(page, switcher)
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitemradio', { name: /個人/ })).toHaveAttribute('aria-checked', 'true')
  // ゲストの組織は出さない。
  await expect(menu.getByText('取引先の会社')).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitemradio', { name: /営業チーム/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(nav.getByRole('button', { name: '組織を切り替える（今は 営業チーム）' })).toBeVisible()
  await expect(page.getByRole('link', { name: '11月の営業計画' })).toBeVisible()
  await expect(page.getByRole('link', { name: '自分の読書メモ' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: '提案書' })).toBeVisible()
  await expect(nav.getByRole('link', { name: '個人のメモ帳' })).toHaveCount(0)
  expect(w.calls.find((c) => c.method === 'PUT' && c.path === '/api/me/current-org')?.body).toEqual({ orgId: 'T' })

  // 共有されたもの: ゲストとして見えるほかの組織のものに、組織の名前の札。
  await page.getByRole('tab', { name: '共有されたもの' }).click()
  await expect(page.getByRole('link', { name: '見積もりの下書き（取引先）' })).toBeVisible()
  await expect(page.getByTestId('org-tag')).toHaveText(['取引先の会社 から'])
  await shots(page, '共有されたもの')

  // 読み直しても、覚えた組織のまま。
  await page.reload()
  await expect(nav.getByRole('button', { name: '組織を切り替える（今は 営業チーム）' })).toBeVisible()
  await expect(page.getByRole('link', { name: '11月の営業計画' })).toBeVisible()

  const reads = listReads(w.calls)
  expect(reads.length).toBeGreaterThan(4)
  expect(reads.filter((c) => !orgOf(c.path)).map((c) => c.path)).toEqual([])
  expect(problems).toEqual([])
})

test('create an organization from the switcher (keyboard), and it becomes the current one', async ({ page }) => {
  const problems = watchErrors(page)
  const w = await install(page)
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'メニュー' }).first()
  const switcher = nav.getByRole('button', { name: /組織を切り替える/ })
  await expect(page.getByRole('link', { name: '自分の読書メモ' })).toBeVisible()
  await tabTo(page, switcher)
  await page.keyboard.press('Enter')
  const create = page.getByRole('menuitem', { name: '組織を作る' })
  await create.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '組織を作る' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '組織の名前' })).toBeFocused()
  await page.keyboard.type('開発チーム')
  await shots(page, '組織を作る')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(nav.getByRole('button', { name: '組織を切り替える（今は 開発チーム）' })).toBeVisible()
  expect(w.calls.find((c) => c.method === 'POST' && c.path === '/api/orgs')?.body).toEqual({ name: '開発チーム' })
  // 作った組織は空。
  await expect(page.getByRole('link', { name: '自分の読書メモ' })).toHaveCount(0)
  expect(problems).toEqual([])
})
