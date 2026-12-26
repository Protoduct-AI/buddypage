// 左上の組織の切り替えと、画面が今の組織を送ること（TK-1b。SPEC v08 2f 章 F6 の 3・6）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { artifact, type FakeOrgs, fakeServer, ME, press, renderShell, unnamedButtons } from '@/shell/list/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]

/** 自分の組織（P）・チーム（T。メンバー）と、ゲストとして居る組織（G）。 */
const twoOrgs = (over: Partial<FakeOrgs> = {}): FakeOrgs => ({
  orgs: [
    { id: 'P', name: '梅野', kind: 'personal', role: 'owner' },
    { id: 'T', name: '営業チーム', kind: 'team', role: 'member' },
  ],
  currentOrgId: 'P',
  teams: true,
  guestOrgs: [{ id: 'G', name: '取引先の会社', kind: 'team' }],
  ...over,
})

const other = { id: 'u-other', name: '他の人', avatarUrl: null }

function world(orgs: FakeOrgs = twoOrgs()) {
  return fakeServer({
    orgs,
    items: [
      artifact({ title: '個人のメモ', orgId: 'P' }),
      artifact({ title: 'チームの計画', orgId: 'T' }),
      artifact({ title: '同僚の資料', orgId: 'T', owner: other, role: 'viewer', sharing: undefined }),
      artifact({ title: '取引先の見積', orgId: 'G', owner: other, role: 'viewer', sharing: undefined }),
    ],
    folders: [
      { id: 'fp', orgId: 'P', name: '個人のフォルダ', parentId: null },
      { id: 'ft', orgId: 'T', name: 'チームのフォルダ', parentId: null },
    ],
    trash: [
      {
        id: 'tp',
        orgId: 'P',
        kind: 'doc',
        title: '個人のごみ',
        deletedAt: '2026-11-20T00:00:00.000Z',
        purgeAt: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'tt',
        orgId: 'T',
        kind: 'doc',
        title: 'チームのごみ',
        deletedAt: '2026-11-20T00:00:00.000Z',
        purgeAt: '2026-12-20T00:00:00.000Z',
      },
    ],
  })
}

/** 一覧・フォルダ・ごみ箱を読んだ要求（どれも組織を言っていなければならない）。 */
const listReads = (server: ReturnType<typeof fakeServer>) =>
  server.calls.filter((c) => c.method === 'GET' && /^\/api\/(artifacts|folders|trash)(\?|$)/.test(c.path))

const orgOf = (path: string) => new URL(path, 'http://localhost').searchParams.get('orgId')

describe('組織の切り替え（TK-1b）', () => {
  test('左上に今の組織を出し、一覧・フォルダ・スターは、その組織だけを読む', async () => {
    const server = world()
    await renderShell(server)
    const switcher = await within(nav()).findByRole('button', { name: '組織を切り替える（今は 個人）' })
    expect(switcher).toBeTruthy()
    expect(await screen.findByRole('link', { name: '個人のメモ' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'チームの計画' })).toBeNull()
    expect(within(nav()).getByRole('link', { name: '個人のフォルダ' })).toBeTruthy()
    expect(within(nav()).queryByRole('link', { name: 'チームのフォルダ' })).toBeNull()
    // 組織を言わない一覧の要求は、1つも無い（言わないと全部の組織が混ざる。TK-0 の危ない所1）。
    const reads = listReads(server)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter((c) => orgOf(c.path) !== 'P').map((c) => c.path)).toEqual([])
    expect(unnamedButtons(nav())).toEqual([])
  })

  test('切り替えると、覚えさせてから、その組織の一覧・フォルダに替わり、一覧の頭に戻る', async () => {
    const server = world()
    const { router } = await renderShell(server, '/?folder=fp')
    await within(nav()).findByRole('link', { name: '個人のフォルダ' })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    const menu = await screen.findByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['個人オーナー', '営業チームメンバー'])
    // ゲストの組織は、切り替えに出さない（F6 の 3）。
    expect(within(menu).queryByText('取引先の会社')).toBeNull()
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: /営業チーム/ })))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(await screen.findByRole('link', { name: 'チームの計画' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: '個人のメモ' })).toBeNull()
    expect(await within(nav()).findByRole('link', { name: 'チームのフォルダ' })).toBeTruthy()
    expect(within(nav()).queryByRole('link', { name: '個人のフォルダ' })).toBeNull()
    const put = server.calls.find((c) => c.method === 'PUT' && c.path === '/api/me/current-org')
    expect(put?.body).toEqual({ orgId: 'T' })
    // 切り替えの前に読んだのは P、後に読んだのは T だけ。
    const at = server.calls.indexOf(put as (typeof server.calls)[number])
    const after = listReads({ ...server, calls: server.calls.slice(at) })
    expect(after.length).toBeGreaterThan(0)
    expect(after.filter((c) => orgOf(c.path) !== 'T').map((c) => c.path)).toEqual([])
    expect(within(nav()).getByRole('button', { name: '組織を切り替える（今は 営業チーム）' })).toBeTruthy()
  })

  test('切り替えた直後、新しい組織のフォルダを読み終えるまで、前の組織の一覧を出さず「見つかりません」にもしない（SPEC_projects T4a）', async () => {
    const server = world()
    const { router } = await renderShell(server)
    await within(nav()).findByRole('link', { name: '個人のフォルダ' })
    let release = () => {}
    server.store.holdFolders = new Promise<void>((resolve) => {
      release = resolve
    })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    await press(() => fireEvent.click(screen.getByRole('menuitemradio', { name: /営業チーム/ })))
    await within(nav()).findByRole('button', { name: '組織を切り替える（今は 営業チーム）' })
    expect(within(nav()).queryByRole('link', { name: '個人のフォルダ' })).toBeNull()
    await press(() => router.navigate('/?folder=ft'))
    expect(screen.getByRole('heading', { level: 1, name: '読み込み中…' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'ページが見つかりません' })).toBeNull()
    server.store.holdFolders = null
    release()
    expect(await screen.findByRole('heading', { level: 1, name: 'チームのフォルダ' })).toBeTruthy()
  })

  test('切り替えに失敗したら、替えずに知らせる', async () => {
    const server = world()
    server.store.failSwitch = true
    await renderShell(server)
    await screen.findByRole('link', { name: '個人のメモ' })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    await press(() => fireEvent.click(screen.getByRole('menuitemradio', { name: /営業チーム/ })))
    expect(await screen.findByText('組織を切り替えられませんでした。もう一度ためしてください。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '個人のメモ' })).toBeTruthy()
    expect(within(nav()).getByRole('button', { name: '組織を切り替える（今は 個人）' })).toBeTruthy()
  })

  test('「共有されたもの」には、ゲストとして見えるほかの組織のものも、組織の名前を添えて出す', async () => {
    const server = world(twoOrgs({ currentOrgId: 'T' }))
    await renderShell(server)
    await screen.findByRole('link', { name: 'チームの計画' })
    // 全部: 今の組織のものだけ。
    expect(screen.queryByRole('link', { name: '取引先の見積' })).toBeNull()
    await press(() => fireEvent.click(screen.getByRole('tab', { name: '共有されたもの' })))
    expect(await screen.findByRole('link', { name: '取引先の見積' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '同僚の資料' })).toBeTruthy()
    const tags = screen.getAllByTestId('org-tag').map((tag) => tag.textContent)
    // ほかの組織のものだけに札。今の組織のもの（同僚の資料）には付けない。
    expect(tags).toEqual(['取引先の会社 から'])
    const shared = listReads(server).find((c) => c.path.includes('filter=shared'))
    expect(shared && new URL(shared.path, 'http://localhost').searchParams.get('guestOrgs')).toBe('1')
    expect(shared && orgOf(shared.path)).toBe('T')
  })

  test('作る・フォルダを作る・ごみ箱・複製は、今の組織を送る', async () => {
    const server = world(twoOrgs({ currentOrgId: 'T' }))
    const { router } = await renderShell(server)
    await screen.findByRole('link', { name: 'チームの計画' })
    // 作る（文書）。1文字のキーの D と同じ道。
    await press(() => fireEvent.keyDown(document.body, { key: 'd' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/new-one'))
    const create = server.calls.find((c) => c.method === 'POST' && c.path === '/api/artifacts')
    expect(create?.body).toEqual({ kind: 'doc', orgId: 'T' })
  })

  test('フォルダを作る・ごみ箱も、今の組織', async () => {
    const server = world(twoOrgs({ currentOrgId: 'T' }))
    await renderShell(server)
    await within(nav()).findByRole('link', { name: 'チームのフォルダ' })
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'フォルダを作る' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダを作る' })
    const input = within(dialog).getByRole('textbox', { name: 'フォルダの名前' })
    await press(() => fireEvent.change(input, { target: { value: '下書き' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/folders')?.body).toEqual({
        name: '下書き',
        orgId: 'T',
      }),
    )
    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: 'ごみ箱' })))
    expect(await screen.findByText('チームのごみ')).toBeTruthy()
    expect(screen.queryByText('個人のごみ')).toBeNull()
    const trash = server.calls.filter((c) => c.path.startsWith('/api/trash'))
    expect(trash.map((c) => orgOf(c.path))).toEqual(['T'])
  })

  test('ゲストとして見えるものの複製は、今の組織に置く。自分の組織のものは、元の組織のまま', async () => {
    const server = world(twoOrgs({ currentOrgId: 'T' }))
    await renderShell(server)
    await screen.findByRole('link', { name: 'チームの計画' })
    await press(() => fireEvent.click(screen.getByRole('tab', { name: '共有されたもの' })))
    await screen.findByRole('link', { name: '取引先の見積' })
    const menuOf = (title: string) => screen.getByRole('button', { name: `${title} のメニュー` })
    for (const title of ['取引先の見積', '同僚の資料']) {
      await press(() => fireEvent.keyDown(menuOf(title), { key: 'Enter' }))
      await press(() => fireEvent.click(screen.getByRole('menuitem', { name: '複製する' })))
    }
    await waitFor(() =>
      expect(server.calls.filter((c) => c.path.endsWith('/duplicate')).map((c) => c.body)).toEqual([
        { orgId: 'T' },
        {},
      ]),
    )
  })

  test('組織を作る: 作れたら、その組織に切り替える', async () => {
    const server = world()
    await renderShell(server)
    await screen.findByRole('link', { name: '個人のメモ' })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    await press(() => fireEvent.click(screen.getByRole('menuitem', { name: '組織を作る' })))
    const dialog = await screen.findByRole('dialog', { name: '組織を作る' })
    const input = within(dialog).getByRole('textbox', { name: '組織の名前' })
    await press(() => fireEvent.change(input, { target: { value: '新しいチーム' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    expect(await within(nav()).findByRole('button', { name: '組織を切り替える（今は 新しいチーム）' })).toBeTruthy()
    expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/orgs')?.body).toEqual({
      name: '新しいチーム',
    })
    expect(server.calls.find((c) => c.method === 'PUT' && c.path === '/api/me/current-org')?.body).toEqual({
      orgId: 'org-new-3',
    })
  })

  test('組織を作れない人には、理由を出す（作れる人は運営が決める。TK-1a）', async () => {
    const server = world()
    server.store.createOrg = 'team_org_not_allowed'
    await renderShell(server)
    await screen.findByRole('link', { name: '個人のメモ' })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    await press(() => fireEvent.click(screen.getByRole('menuitem', { name: '組織を作る' })))
    const dialog = await screen.findByRole('dialog', { name: '組織を作る' })
    const input = within(dialog).getByRole('textbox', { name: '組織の名前' })
    await press(() => fireEvent.change(input, { target: { value: 'X' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('このアカウントでは、まだ組織を作れません')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(server.calls.some((c) => c.method === 'PUT' && c.path === '/api/me/current-org')).toBe(false)
  })

  test('英語の画面でも、切り替えの言葉が出る', async () => {
    setLocale('en')
    await renderShell(world())
    const menu = screen.getAllByRole('navigation', { name: 'Menu' })[0]
    expect(await within(menu).findByRole('button', { name: 'Switch organization (now Personal)' })).toBeTruthy()
  })
})

describe('OSS 版（組織は1つ）では、画面を変えない', () => {
  test('組織が1つで、チームの組織を作れない配置: 切り替えを出さず、その組織で読む', async () => {
    const server = fakeServer({
      orgs: {
        orgs: [{ id: 'I', name: 'Workspace', kind: 'instance', role: 'member' }],
        currentOrgId: 'I',
        teams: false,
      },
      items: [artifact({ title: 'みんなの文書', orgId: 'I' })],
    })
    await renderShell(server)
    expect(await screen.findByRole('link', { name: 'みんなの文書' })).toBeTruthy()
    expect(within(nav()).queryByRole('button', { name: /組織を切り替える/ })).toBeNull()
    expect(screen.queryByTestId('org-tag')).toBeNull()
    expect(listReads(server).every((c) => orgOf(c.path) === 'I')).toBe(true)
  })

  test('組織の無い答え（古いサーバー・ゲストとしてだけ居る人）: 前と同じく、組織を言わずに読む', async () => {
    const server = fakeServer({ items: [artifact({ title: '共有された文書', owner: { ...ME, id: 'x' } })] })
    await renderShell(server)
    expect(await screen.findByRole('link', { name: '共有された文書' })).toBeTruthy()
    expect(within(nav()).queryByRole('button', { name: /組織を切り替える/ })).toBeNull()
    expect(listReads(server).every((c) => orgOf(c.path) === null)).toBe(true)
  })

  test('/api/me が読めなくても、画面は止まらない（組織を言わずに読む）', async () => {
    const server = fakeServer({ items: [artifact({ title: '見える文書' })] })
    const base = server.fetcher
    const failing = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/api/me')
        ? Response.json({ error: 'x' }, { status: 503 })
        : base(input, init)) as typeof fetch
    await renderShell({ ...server, fetcher: failing })
    expect(await screen.findByRole('link', { name: '見える文書' })).toBeTruthy()
  })
})
