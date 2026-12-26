// 共有のプロジェクトの画面（T4b-1。SPEC_projects 4.3、5.1、5.5、5.6、9.1）: 切り替えが off なら何も出さない、
// 「メンバーと使う」の確かめ（ほかの人の項目に同意）、自分だけの間の「メンバーを足す」、設定とメンバー（管理の人・読むだけ・ゲスト）、
// 共有をやめる、管理の人を決める、左のメニューのほかの組織、移す窓の開ける人の文、人数の上限の文。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { orgKindRules } from '@app/shared'
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { limitTextOf } from '@/lib/limit-text'
import type { Folder } from '@/shell/list/api'
import { artifact, type Call, fakeServer, ME, press, renderShell } from '@/shell/list/testing'
import { isPausedPlace, movePeopleText } from '@/shell/list/actions'
import type { ProjectMember, ProjectRole, ProjectView } from './api'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  // 機械が混んでいると、待つ道具の既定（1 秒）では足りない。このファイルの間だけ広げる。
  configure({ asyncUtilTimeout: 5_000 })
})
afterEach(() => {
  configure({ asyncUtilTimeout: 1_000 })
})

/** 外枠ごと描くテストは重い（機械が混んでいると 5 秒を越える）。上限を広げる。 */
const slow = (name: string, run: () => Promise<void> | void) => test(name, run, 30_000)

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]

type Summary = NonNullable<Folder['project']>
function projectRow(summary: Partial<Summary> = {}, fields: Partial<Folder> = {}): Folder {
  return {
    id: 'p1',
    orgId: 'org',
    name: '案件A',
    parentId: null,
    project: {
      state: 'on',
      role: 'manager',
      description: '見積もりと報告をまとめる',
      memberCount: 3,
      hasGuests: false,
      needsManager: false,
      ...summary,
    },
    ...fields,
  }
}

const ORG_PEOPLE = [
  { userId: ME.id, name: ME.name, avatarUrl: null, role: 'owner', active: true, isMe: true, email: ME.email },
  {
    userId: 'u-sato',
    name: '佐藤',
    avatarUrl: null,
    role: 'member',
    active: true,
    isMe: false,
    email: 'sato@example.com',
  },
  {
    userId: 'u-kato',
    name: '加藤',
    avatarUrl: null,
    role: 'member',
    active: true,
    isMe: false,
    email: 'kato@example.com',
  },
]

interface ProjectStore {
  view: ProjectView
  role: ProjectRole | null
  members: ProjectMember[]
  /** 共有を入れるとき、初めに断る数（ほかの人の項目）。null なら断らない。 */
  others: number | null
  /** 次の書き込みを、この答えで断る。 */
  refuse: { status: number; body: Record<string, unknown> } | null
  invitations: unknown[]
  guestFolders: Folder[]
  /** 組織の人の一覧（足すの選び）。 */
  orgPeople: typeof ORG_PEOPLE
  /** 次の名前の変更（フォルダの口）を断る。 */
  refuseRename: boolean
  /** 「確かめ直す」の後の状態。 */
  recheck: 'on' | 'paused'
}

/** fakeServer に、プロジェクトの口（packages/api の projects.ts の形をまねる）と組織の人の口を足す。 */
function projectServer(
  start: Parameters<typeof fakeServer>[0],
  project: Partial<ProjectStore> & { view?: Partial<ProjectView> } = {},
) {
  const base = fakeServer(start)
  const store: ProjectStore = {
    role: 'manager',
    members: [
      { userId: ME.id, name: ME.name, email: ME.email, role: 'manager', active: true },
      { userId: 'u-sato', name: '佐藤', email: 'sato@example.com', role: 'editor', active: true },
      { userId: 'u-guest', name: '外山', email: 'toyama@example.net', role: 'viewer', guest: true, active: true },
    ],
    others: null,
    refuse: null,
    invitations: [],
    guestFolders: [],
    orgPeople: ORG_PEOPLE,
    refuseRename: false,
    recheck: 'paused',
    ...project,
    view: {
      id: 'p1',
      orgId: 'org',
      name: '案件A',
      description: '見積もりと報告をまとめる',
      state: 'on',
      orgRole: null,
      rev: 4,
      sharedAt: '2026-12-01T00:00:00.000Z',
      pausedAt: null,
      memberCount: 3,
      hasGuests: true,
      ...project.view,
    },
  }
  const calls: Call[] = base.calls
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    const path = url.pathname
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (path === '/api/folders' && method === 'GET') {
      const answer = (await (await base.fetcher(input, init)).json()) as { items: Folder[] }
      if (url.searchParams.get('guestOrgs') === '1') answer.items = [...answer.items, ...store.guestFolders]
      return json(answer)
    }
    const folder = path.match(/^\/api\/folders\/([^/]+)$/)
    if (folder && method === 'PATCH') {
      calls.push({ method, path, body, idempotencyKey: null })
      if (store.refuseRename) {
        store.refuseRename = false
        return json({ error: 'forbidden' }, 403)
      }
      const row = base.store.folders.find((f) => f.id === decodeURIComponent(folder[1]))
      if (!row) return json({ error: 'folder_not_found' }, 404)
      row.name = body.name
      return json(row)
    }
    if (path === '/api/org/members' && method === 'GET') {
      calls.push({ method, path: path + url.search, body, idempotencyKey: null })
      return json({ orgId: 'org', role: 'owner', canManage: true, items: store.orgPeople, truncated: false })
    }
    const match = path.match(/^\/api\/projects\/([^/]+)(\/.*)?$/)
    if (!match) return base.fetcher(input, init)
    calls.push({
      method,
      path: path + url.search,
      body,
      idempotencyKey: new Headers(init?.headers).get('idempotency-key'),
    })
    const tail = match[2] ?? ''
    if (method !== 'GET' && store.refuse) {
      const refuse = store.refuse
      store.refuse = null
      return json(refuse.body, refuse.status)
    }
    const read = () => ({ project: store.view, role: store.role, pins: [] })
    if (tail === '' && method === 'GET') return json(read())
    if (tail === '' && method === 'PATCH') {
      if (body.rev !== store.view.rev) return json({ error: 'project_conflict' }, 409)
      store.view = { ...store.view, ...body, rev: store.view.rev + 1 }
      return json({ project: store.view })
    }
    if (tail === '/sharing' && method === 'PUT') {
      if (body.shared && store.others !== null) {
        if (body.othersItems !== 'return') return json({ error: 'others_items', count: store.others }, 409)
        if (body.expect !== store.others) return json({ error: 'others_items_changed', count: store.others }, 409)
      }
      const returned = body.shared && store.others !== null ? store.others : 0
      store.view = { ...store.view, state: body.shared ? 'on' : 'off', rev: store.view.rev + 1 }
      const row = base.store.folders.find((f) => f.id === store.view.id)
      if (row?.project) row.project = { ...row.project, state: store.view.state, role: body.shared ? 'manager' : null }
      return json({ project: store.view, returned })
    }
    if (tail === '/sharing/recheck' && method === 'POST') {
      store.view = {
        ...store.view,
        state: store.recheck,
        pausedAt: store.recheck === 'on' ? null : store.view.pausedAt,
      }
      const row = base.store.folders.find((f) => f.id === store.view.id)
      if (row?.project) row.project = { ...row.project, state: store.recheck }
      return json({ state: store.recheck, project: store.view })
    }
    if (tail === '/members' && method === 'GET') {
      if (store.role === null && store.view.state === 'on' && !base.store.folders.some((f) => f.project?.needsManager))
        return json({ error: 'not_found' }, 404)
      // メンバーでない管理者には、候補だけ（ゲストと止めた人を除き、メールは添えない）。
      if (store.role === null)
        return json({
          candidatesOnly: true,
          items: store.members.filter((m) => !m.guest && m.active !== false).map(({ email: _email, ...rest }) => rest),
        })
      return json({ candidatesOnly: false, items: store.members })
    }
    const member = tail.match(/^\/members\/([^/]+)$/)
    if (member && method === 'PUT') {
      const userId = decodeURIComponent(member[1])
      const found = store.members.find((m) => m.userId === userId)
      if (found) found.role = body.role
      else if (store.role === null) return json({ error: 'not_found' }, 404)
      else {
        const person = ORG_PEOPLE.find((p) => p.userId === userId)
        store.members.push({ userId, name: person?.name ?? null, email: person?.email, role: body.role, active: true })
      }
      // メンバーでない管理者が決めると、その行は見えなくなる。
      if (store.role === null && body.role === 'manager')
        base.store.folders = base.store.folders.filter((f) => f.id !== store.view.id)
      return json({ member: { userId, role: body.role } })
    }
    if (member && method === 'DELETE') {
      const userId = decodeURIComponent(member[1])
      // 自分で抜ける: 管理の人が自分だけなら 409 `last_manager`。抜けたら、その行は見えなくなる。
      if (userId === ME.id) {
        const mine = store.members.find((m) => m.userId === ME.id)
        if (!mine) return json({ error: 'not_found' }, 404)
        if (mine.role === 'manager' && !store.members.some((m) => m.userId !== ME.id && m.role === 'manager'))
          return json({ error: 'last_manager' }, 409)
        base.store.folders = base.store.folders.filter((f) => f.id !== store.view.id)
        store.guestFolders = store.guestFolders.filter((f) => f.id !== store.view.id)
      }
      store.members = store.members.filter((m) => m.userId !== userId)
      return json({ userId, removed: true })
    }
    if (tail === '/invitations' && method === 'GET') return json({ items: store.invitations, accessNote: false })
    if (tail === '/invitations' && method === 'POST') {
      const invitation = {
        id: 'inv1',
        kind: 'project',
        email: body.email,
        role: body.role,
        state: 'pending',
        invitedBy: { id: ME.id, name: ME.name },
        createdAt: '2026-12-10T00:00:00.000Z',
        expiresAt: '2026-12-24T00:00:00.000Z',
      }
      store.invitations = [invitation]
      return json({ invitation, url: 'http://localhost/invite/abc', mail: 'off', accessNote: false }, 201)
    }
    return json({ error: 'unknown' }, 404)
  }
  return { ...base, project: store, fetcher: fetcher as typeof fetch }
}

const projectCalls = (server: { calls: Call[] }) => server.calls.filter((call) => call.path.startsWith('/api/projects'))

describe('切り替えが off のとき（SPEC_oss_release v01 の 4.2）', () => {
  slow('共有の状態・設定とメンバー・共有の印を出さず、プロジェクトの口も呼ばない', async () => {
    const server = projectServer({ folders: [projectRow()], items: [artifact({ title: '中のもの', folderId: 'p1' })] })
    await renderShell(server, '/?folder=p1')
    await screen.findByRole('link', { name: '中のもの' })
    expect(screen.queryByTestId('project-state')).toBeNull()
    expect(screen.queryByRole('link', { name: '設定とメンバー' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'メンバーと使う' })).toBeNull()
    expect(within(nav()).queryByTestId('nav-project-shared')).toBeNull()
    expect(projectCalls(server)).toEqual([])
  })

  slow('設定の道を開いても、設定の画面は出ない（いつもの一覧）', async () => {
    const server = projectServer({ folders: [projectRow()], items: [artifact({ title: '中のもの', folderId: 'p1' })] })
    await renderShell(server, '/?folder=p1&view=settings')
    await screen.findByRole('link', { name: '中のもの' })
    expect(screen.queryByTestId('project-settings')).toBeNull()
    expect(projectCalls(server)).toEqual([])
  })
})

describe('メンバーと使う（共有を入れる）', () => {
  slow('確かめに、自分の項目の数・名前・戻せることの3行。押すと共有を入れる', async () => {
    const server = projectServer(
      {
        projectsMode: 'on',
        folders: [projectRow({ state: 'off', role: null, memberCount: 0 })],
        items: [artifact({ title: '自分の1', folderId: 'p1' }), artifact({ title: '自分の2', folderId: 'p1' })],
      },
      { view: { state: 'off', sharedAt: null, memberCount: 0, hasGuests: false } },
    )
    await renderShell(server, '/?folder=p1')
    expect((await screen.findByTestId('project-state')).textContent).toBe('自分の整理用')
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'メンバーと使う' })))
    const dialog = await screen.findByRole('dialog', { name: '「案件A」をメンバーと使いますか？' })
    await within(dialog).findByText('このプロジェクトの中の 2 件を、これから足すメンバーが開けるようになります。')
    expect(dialog.textContent).toContain('プロジェクトの名前は、メンバーにだけ見えるようになります。')
    expect(dialog.textContent).toContain('あとから「共有をやめる」で、いつでも戻せます。')
    // 自分の項目だけを、そのプロジェクトで数える。
    const counted = server.calls.find(
      (call) => call.path.startsWith('/api/artifacts?') && call.path.includes('projectId='),
    )
    expect(counted?.path).toContain('filter=mine')
    expect(counted?.path).toContain('projectId=p1')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'メンバーと使う' })))
    expect(await screen.findByText('「案件A」をメンバーと使えるようにしました')).toBeTruthy()
    const put = projectCalls(server).find((call) => call.method === 'PUT')
    expect(put?.body).toEqual({ rev: 4, shared: true })
    expect(put?.idempotencyKey).toBeTruthy()
  })

  slow('ほかの人の項目があると、数を見せて同意を求める。同意するまで押せない。同意すれば数を添えて送る', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow({ state: 'off', role: null, memberCount: 0 })] },
      { view: { state: 'off', memberCount: 0 }, others: 2 },
    )
    await renderShell(server, '/?folder=p1')
    const share = await screen.findByRole('button', { name: 'メンバーと使う' })
    await press(() => fireEvent.click(share))
    const dialog = await screen.findByRole('dialog', { name: '「案件A」をメンバーと使いますか？' })
    const submit = () => within(dialog).getByRole('button', { name: 'メンバーと使う' }) as HTMLButtonElement
    await waitFor(() => expect(submit().disabled).toBe(false))
    await press(() => fireEvent.click(submit()))
    const box = await within(dialog).findByTestId('share-others')
    expect(box.textContent).toContain('ほかの人の 2 件は、組織の直下に戻します（持ち主に知らせます）。')
    expect(submit().disabled).toBe(true)
    await press(() =>
      fireEvent.click(
        within(box).getByRole('checkbox', { name: 'ほかの人の項目を、組織の直下に戻すことに同意します' }),
      ),
    )
    expect(submit().disabled).toBe(false)
    await press(() => fireEvent.click(submit()))
    expect(await screen.findByText('ほかの人の 2 件を、組織の直下に戻しました')).toBeTruthy()
    const puts = projectCalls(server).filter((call) => call.method === 'PUT')
    expect(puts.map((call) => call.body)).toEqual([
      { rev: 4, shared: true },
      { rev: 4, shared: true, othersItems: 'return', expect: 2 },
    ])
  })

  slow('組織の共有の数の上限（数の無い答え）は、やさしい文で出す', () => {
    expect(limitTextOf({ error: 'limit_reached', limit: 'sharedProjects' })).toBe(
      'この組織でメンバーと使えるプロジェクトの数の上限に達しました。使っていないプロジェクトの共有をやめてください。',
    )
    expect(limitTextOf({ error: 'limit_reached', limit: 'projectMembers' })).toBe(
      '1つのプロジェクトに入れる人数の上限に達しました。使っていない人を外してください。',
    )
  })
})

describe('共有しているプロジェクトのホームの頭', () => {
  slow('自分だけの間は、管理の人に「メンバーを足す」を主に出す（メンバーの所へ）', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow({ memberCount: 1 })] })
    await renderShell(server, '/?folder=p1')
    expect((await screen.findByTestId('project-state')).textContent).toBe('メンバーと使う設定です。今は自分だけです')
    const add = screen.getByRole('link', { name: 'メンバーを足す' })
    expect(add.getAttribute('href')).toBe('/?folder=p1&view=settings#project-members')
    expect(screen.getByRole('link', { name: '設定とメンバー' }).getAttribute('href')).toBe('/?folder=p1&view=settings')
    // 左のメニューには、共有の印。
    expect(within(nav()).getByTestId('nav-project-shared')).toBeTruthy()
  })

  slow('人がいれば「N 人と使っています」。管理の人でなければ「メンバーを足す」は出ない', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow({ role: 'editor', memberCount: 3 })] })
    await renderShell(server, '/?folder=p1')
    expect((await screen.findByTestId('project-state')).textContent).toBe('3 人と使っています')
    expect(screen.queryByRole('link', { name: 'メンバーを足す' })).toBeNull()
    expect(screen.getByRole('link', { name: '設定とメンバー' })).toBeTruthy()
  })
})

describe('共有が止まっているプロジェクト（停止中。5.5、T4b-2）', () => {
  const PAUSED = { state: 'paused' as const, pausedAt: '2026-12-10T00:00:00.000Z' }
  const pausedServer = (summary: Partial<Summary> = {}, project: Parameters<typeof projectServer>[1] = {}) =>
    projectServer(
      { projectsMode: 'on', folders: [projectRow({ state: 'paused', ...summary })] },
      { view: PAUSED, ...project },
    )
  const rechecks = (server: ReturnType<typeof projectServer>) =>
    projectCalls(server).filter((call) => call.path === '/api/projects/p1/sharing/recheck')

  slow('左のメニューに「停止中」の文字、ホームに帯。管理の人には人数つきの文と「確かめ直す」', async () => {
    const server = pausedServer()
    await renderShell(server, '/?folder=p1')
    const band = await screen.findByTestId('project-paused')
    expect(band.textContent).toContain(
      'このプロジェクトの共有は止まっています。メンバー 3 人は、中の項目を開けません。何も消えていません。組織のプランを上げると、元に戻ります。',
    )
    expect(within(band).getByRole('button', { name: '確かめ直す' })).toBeTruthy()
    expect(within(band).getByRole('link', { name: '設定とメンバー' }).getAttribute('href')).toBe(
      '/?folder=p1&view=settings',
    )
    expect(within(nav()).getByTestId('nav-project-paused').textContent).toBe('停止中')
    expect(screen.queryByTestId('project-state')).toBeNull()
  })

  slow('切り替えが off なら、停止中の印も帯も出さない', async () => {
    const server = projectServer({ folders: [projectRow({ state: 'paused' })] }, { view: PAUSED })
    await renderShell(server, '/?folder=p1')
    await screen.findByRole('heading', { name: '案件A', level: 1 })
    expect(screen.queryByTestId('project-paused')).toBeNull()
    expect(screen.queryByTestId('nav-project-paused')).toBeNull()
  })

  slow('管理でも owner でもない人には「組織の管理者に聞いてください」だけ。「確かめ直す」は出ない', async () => {
    const row = projectRow({ state: 'paused', role: 'editor' })
    const server = projectServer(
      {
        projectsMode: 'on',
        folders: [row],
        orgs: { orgs: [{ id: 'org', name: '社内', kind: 'team', role: 'member' }], currentOrgId: 'org' },
      },
      { role: 'editor', view: PAUSED },
    )
    await renderShell(server, '/?folder=p1')
    const band = await screen.findByTestId('project-paused')
    expect(band.textContent).toContain('このプロジェクトの共有は止まっています。組織の管理者に聞いてください。')
    expect(within(band).queryByRole('button', { name: '確かめ直す' })).toBeNull()
  })

  slow('確かめ直す: まだ止まっていれば帯に、待つ・確かめられないときもその理由。戻れば帯が消える', async () => {
    const server = pausedServer()
    await renderShell(server, '/?folder=p1')
    const band = await screen.findByTestId('project-paused')
    const again = () => press(() => fireEvent.click(within(band).getByRole('button', { name: '確かめ直す' })))
    const status = () => within(band).getByRole('status').textContent
    await again()
    await waitFor(() => expect(status()).toBe('まだ止まっています。組織のプランを上げてから、もう一度押してください。'))
    server.project.refuse = { status: 429, body: { error: 'recheck_limited' } }
    await again()
    await waitFor(() => expect(status()).toContain('少し前に確かめたばかりです。'))
    server.project.refuse = { status: 503, body: { error: 'limits_unavailable' } }
    await again()
    await waitFor(() => expect(status()).toContain('今は確かめられません。'))
    server.project.recheck = 'on'
    await again()
    expect(await screen.findByText('「案件A」の共有が元に戻りました')).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('project-paused')).toBeNull())
    expect((await screen.findByTestId('project-state')).textContent).toBe('3 人と使っています')
    expect(rechecks(server)).toHaveLength(4)
    expect(rechecks(server).every((call) => call.method === 'POST' && call.idempotencyKey)).toBe(true)
  })

  slow('中のフォルダでも、作る操作は隠さず、押すと理由を出す。サーバーには頼まない', async () => {
    const inner: Folder = { id: 'c1', orgId: 'org', name: '設計', parentId: 'p1' }
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow({ state: 'paused' }), inner] },
      { view: PAUSED },
    )
    await renderShell(server, '/?folder=c1')
    await screen.findByRole('heading', { name: '設計', level: 1 })
    const open = document.getElementById('import-open') as HTMLElement
    await press(() => fireEvent.click(open))
    expect(await screen.findByText('共有が止まっている間は、このプロジェクトの中で作れません。')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(() => fireEvent.click(document.getElementById('new-folder-open') as HTMLElement))
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(() => fireEvent.keyDown(document.body, { key: 'd' }))
    expect(server.calls.filter((call) => call.method === 'POST')).toEqual([])
  })

  slow('設定: 広げる・上げる・足す・招くは押せず、理由を指す。狭める・下げる・外す・やめるはできる', async () => {
    const server = pausedServer({}, { view: { ...PAUSED, orgRole: 'viewer' } })
    await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    await within(page).findByTestId('project-members')
    expect(within(page).getByTestId('project-paused')).toBeTruthy()
    const reason = (el: Element) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent
    const enabled = (el: HTMLElement) =>
      within(el)
        .getAllByRole('option')
        .filter((o) => !(o as HTMLOptionElement).disabled)
        .map((o) => o.textContent)

    const visibility = within(page)
      .getAllByRole('combobox')
      .find((el) => reason(el)?.includes('見える範囲を広げられません')) as HTMLSelectElement
    expect(visibility.disabled).toBe(false)
    expect(enabled(visibility)).toHaveLength(2)

    const sato = within(page).getByRole('combobox', { name: '佐藤 の役割' })
    expect(enabled(sato)).toEqual(['編集できる', 'コメントできる', '閲覧できる'])
    expect(reason(sato)).toContain('役割を上げられません')
    await press(() => fireEvent.change(sato, { target: { value: 'viewer' } }))
    expect(await screen.findByText('佐藤 の役割を「閲覧できる」にしました')).toBeTruthy()

    const add = within(page).getByRole('button', { name: '足す' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    expect(reason(add)).toContain('メンバーを足せません')
    const invite = within(page)
      .getAllByRole('textbox')
      .find((el) => reason(el)?.includes('招けません')) as HTMLInputElement
    expect(invite.disabled).toBe(true)
    expect((within(page).getByRole('button', { name: '佐藤 を外す' }) as HTMLButtonElement).disabled).toBe(false)

    await press(() => fireEvent.click(within(page).getByRole('button', { name: '共有をやめる' })))
    const confirm = await screen.findByRole('alertdialog')
    expect(confirm.textContent).toContain('組織のプランを上げても、メンバーとピン留めは戻りません。')
  })

  slow('設定の帯で「まだ止まっています」と答えた後も、その文が残る', async () => {
    const server = pausedServer()
    await renderShell(server, '/?folder=p1&view=settings')
    const band = await screen.findByTestId('project-paused')
    await press(() => fireEvent.click(within(band).getByRole('button', { name: '確かめ直す' })))
    await waitFor(() => expect(rechecks(server)).toHaveLength(1))
    await press(() => {})
    expect(screen.getByTestId('project-paused').textContent).toContain('まだ止まっています。')
  })

  slow('管理の人がいないまま止まっていても、「管理の人を決める」は出る', async () => {
    const server = pausedServer({ role: null, needsManager: true }, { role: null })
    await renderShell(server, '/?folder=p1')
    const band = await screen.findByTestId('project-paused')
    expect(within(band).queryByRole('link', { name: '設定とメンバー' })).toBeNull()
    expect(within(band).queryByRole('button', { name: '確かめ直す' })).toBeNull()
    expect(screen.getByRole('button', { name: '管理の人を決める' })).toBeTruthy()
  })
})

describe('メンバーと使えない組織（上限 0。5.4、T4b-2）', () => {
  slow('「メンバーと使う」を押すと、使えないことと使用量への道。項目は数えず、共有も頼まない', async () => {
    const server = projectServer(
      {
        projectsMode: 'on',
        folders: [projectRow({ state: 'off', role: null, memberCount: 0 })],
        orgs: { orgs: [{ id: 'org', name: '社内', kind: 'team', role: 'owner' }], currentOrgId: 'org' },
      },
      { view: { state: 'off' } },
    )
    const unlimited = { used: 0, max: null, remaining: null }
    server.store.limits = {
      orgId: 'org',
      source: 'plan',
      plan: 'free',
      items: {
        artifacts: unlimited,
        attachmentBytes: unlimited,
        publicLinks: unlimited,
        members: unlimited,
        topFolders: { used: 1, max: null, remaining: null },
        sharedProjects: { used: 0, max: 0, remaining: 0 },
      },
      fileMaxBytes: null,
      kinds: orgKindRules({ create: true, publicLink: true }),
      problems: [],
    }
    await renderShell(server, '/?folder=p1')
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'メンバーと使う' })))
    const dialog = await screen.findByTestId('cannot-share')
    expect(within(dialog).getByRole('link').getAttribute('href')).toBe('/settings#usage')
    // 有料のプランの案内は、差し込んだ配置（クラウド）だけが足す。
    expect(dialog.textContent).not.toContain('プラン')
    expect(projectCalls(server).filter((call) => call.method !== 'GET')).toEqual([])
  })
})

describe('設定とメンバー（管理の人）', () => {
  async function openSettings(server: ReturnType<typeof projectServer>) {
    await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    await within(page).findByTestId('project-members')
    return page
  }

  slow('上から 名前と説明・見える人・メンバー・取り消しにくい操作。メンバーは1人1枚で、自分とゲストに印', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    expect(within(page).getByRole('heading', { level: 1 }).textContent).toBe('設定とメンバー')
    expect(within(page).getByRole('link', { name: '「案件A」に戻る' }).getAttribute('href')).toBe('/?folder=p1')
    const headings = within(page)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent)
    expect(headings).toEqual(['名前と説明', '見える人', 'メンバー', '取り消しにくい操作'])
    const cards = within(page)
      .getAllByRole('listitem')
      .filter((li) => li.dataset.slot === 'project-member')
    expect(cards).toHaveLength(3)
    expect(cards[0].textContent).toContain('自分')
    expect(cards[2].textContent).toContain('ゲスト')
    // 自分のカードには、外すボタンを出さない（自分で抜ける口は、まだ無い）。
    expect(within(cards[0]).queryByRole('button', { name: `${ME.name} を外す` })).toBeNull()
    expect(within(cards[1]).getByRole('button', { name: '佐藤 を外す' })).toBeTruthy()
    // ゲストは管理の人に選べない。
    const guestRole = within(cards[2]).getByRole('combobox', { name: '外山 の役割' })
    expect(within(guestRole).queryByRole('option', { name: '管理できる' })).toBeNull()
    expect(within(page).getByTestId('role-legend').textContent).toContain('中の項目を読めます。')
    expect(screen.queryByTestId('settings-read-only')).toBeNull()
  })

  slow('役割を変える・外す（確かめてから）', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('combobox', { name: '佐藤 の役割' }), { target: { value: 'viewer' } }),
    )
    expect(await screen.findByText('佐藤 の役割を「閲覧できる」にしました')).toBeTruthy()
    const put = projectCalls(server).find((call) => call.method === 'PUT')
    expect(put?.path).toBe('/api/projects/p1/members/u-sato')
    expect(put?.body).toEqual({ role: 'viewer' })

    await press(() => fireEvent.click(within(page).getByRole('button', { name: '佐藤 を外す' })))
    const confirm = await screen.findByRole('alertdialog', { name: '佐藤 を外しますか？' })
    await press(() => fireEvent.click(within(confirm).getByRole('button', { name: '外す' })))
    expect(await screen.findByText('佐藤 を外しました')).toBeTruthy()
    expect(
      projectCalls(server).some((call) => call.method === 'DELETE' && call.path === '/api/projects/p1/members/u-sato'),
    ).toBe(true)
    await waitFor(() => expect(within(page).queryByRole('combobox', { name: '佐藤 の役割' })).toBeNull())
  })

  slow('組織の人から足す（もういる人は選びに出ない）。人数の上限は、やさしい文で出す', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    const person = (await within(page).findByRole('combobox', { name: '組織の人' })) as HTMLSelectElement
    await waitFor(() => expect(person.disabled).toBe(false))
    const options = within(person)
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(options).toEqual(['選んでください', '加藤 (kato@example.com)'])

    server.project.refuse = { status: 403, body: { error: 'limit_reached', limit: 'projectMembers' } }
    await press(() => fireEvent.change(person, { target: { value: 'u-kato' } }))
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '足す' })))
    expect(
      await within(page).findByText(
        'できませんでした。1つのプロジェクトに入れる人数の上限に達しました。使っていない人を外してください。',
      ),
    ).toBeTruthy()

    await press(() => fireEvent.change(person, { target: { value: 'u-kato' } }))
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '足す' })))
    expect(await screen.findByText('加藤 を足しました')).toBeTruthy()
    const puts = projectCalls(server).filter((call) => call.method === 'PUT')
    expect(puts.at(-1)?.body).toEqual({ role: 'editor' })
    expect(puts.at(-1)?.path).toBe('/api/projects/p1/members/u-kato')
  })

  slow('組織のゲストを足すときは、「管理できる」を選びに出さない', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow()] },
      {
        orgPeople: [
          ...ORG_PEOPLE,
          {
            userId: 'u-out',
            name: '外川',
            avatarUrl: null,
            role: 'guest',
            active: true,
            isMe: false,
            email: 'out@example.net',
          },
        ],
      },
    )
    const page = await openSettings(server)
    const person = (await within(page).findByRole('combobox', { name: '組織の人' })) as HTMLSelectElement
    await waitFor(() => expect(person.disabled).toBe(false))
    const role = within(page).getAllByRole('combobox', { name: '役割' })[0] as HTMLSelectElement
    await press(() => fireEvent.change(role, { target: { value: 'manager' } }))
    expect(role.value).toBe('manager')
    await press(() => fireEvent.change(person, { target: { value: 'u-out' } }))
    const roleNow = within(page).getAllByRole('combobox', { name: '役割' })[0] as HTMLSelectElement
    expect(within(roleNow).queryByRole('option', { name: '管理できる' })).toBeNull()
    await waitFor(() => expect(roleNow.value).toBe('editor'))
    await press(() => fireEvent.change(person, { target: { value: 'u-kato' } }))
    const roleKato = within(page).getAllByRole('combobox', { name: '役割' })[0] as HTMLSelectElement
    expect(within(roleKato).getByRole('option', { name: '管理できる' })).toBeTruthy()
  })

  slow('組織の外の人を、メールで招く（招待のリンクと、招待中の一覧）', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: 'メールアドレス' }), {
        target: { value: 'new@example.org' },
      }),
    )
    await press(() =>
      fireEvent.change(within(page).getAllByRole('combobox', { name: '役割' }).at(-1) as HTMLElement, {
        target: { value: 'viewer' },
      }),
    )
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '招待を送る' })))
    const post = await waitFor(() => {
      const found = projectCalls(server).find((call) => call.method === 'POST')
      if (!found) throw new Error('no post')
      return found
    })
    expect(post.path).toBe('/api/projects/p1/invitations')
    expect(post.body).toEqual({ email: 'new@example.org', role: 'viewer' })
    expect(await within(page).findByDisplayValue('http://localhost/invite/abc')).toBeTruthy()
  })

  slow('説明と見える人を変える（rev を添える）', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: '説明' }), { target: { value: '新しい説明' } }),
    )
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '保存する' })))
    expect(await screen.findByText('保存しました')).toBeTruthy()
    expect(projectCalls(server).find((call) => call.method === 'PATCH')?.body).toEqual({
      rev: 4,
      description: '新しい説明',
    })

    const visibility = within(page).getByRole('combobox', { name: '見える人' })
    await waitFor(() => expect((visibility as HTMLSelectElement).disabled).toBe(false))
    await press(() => fireEvent.change(visibility, { target: { value: 'viewer' } }))
    expect(await screen.findByText('見える人を変えました')).toBeTruthy()
    const patches = projectCalls(server).filter((call) => call.method === 'PATCH')
    expect(patches.at(-1)?.body).toEqual({ rev: 5, orgRole: 'viewer' })
  })

  slow('説明を保存した直後に見える人を変えても、新しい版で送る（読み直しを待たない）', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: '説明' }), { target: { value: '続けて変える' } }),
    )
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '保存する' })))
    await waitFor(() => expect(projectCalls(server).some((call) => call.method === 'PATCH')).toBe(true))
    // 読み直しが来る前でも、答えの rev（5）を使う。
    const visibility = within(page).getByRole('combobox', { name: '見える人' })
    await press(() => fireEvent.change(visibility, { target: { value: 'commenter' } }))
    await waitFor(() =>
      expect(
        projectCalls(server)
          .filter((call) => call.method === 'PATCH')
          .at(-1)?.body,
      ).toEqual({
        rev: 5,
        orgRole: 'commenter',
      }),
    )
    expect(await screen.findByText('見える人を変えました')).toBeTruthy()
  })

  slow('説明は保存できて名前だけ断られたら、どちらが残ったかを出す', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] }, { refuseRename: true })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: 'プロジェクトの名前' }), {
        target: { value: '案件B' },
      }),
    )
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: '説明' }), { target: { value: '新しい説明' } }),
    )
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '保存する' })))
    expect(await within(page).findByText(/^説明は保存しました。名前は変えられませんでした。/)).toBeTruthy()
    expect(server.project.view.description).toBe('新しい説明')
  })

  slow('名前を変えるのは、フォルダの口', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() =>
      fireEvent.change(within(page).getByRole('textbox', { name: 'プロジェクトの名前' }), {
        target: { value: '案件B' },
      }),
    )
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '保存する' })))
    // 前のテストの知らせが残ることがあるので、口を待つ。
    await waitFor(() =>
      expect(server.calls.find((call) => call.method === 'PATCH' && call.path === '/api/folders/p1')?.body).toEqual({
        name: '案件B',
      }),
    )
    expect(projectCalls(server).some((call) => call.method === 'PATCH')).toBe(false)
  })

  slow('共有をやめる（確かめてから）。やめたらプロジェクトのホームへ戻る', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow()] })
    const page = await openSettings(server)
    await press(() => fireEvent.click(within(page).getByRole('button', { name: '共有をやめる' })))
    const confirm = await screen.findByRole('alertdialog', { name: '「案件A」の共有をやめますか？' })
    expect(confirm.textContent).toContain('メンバー 3 人は、中の項目を開けなくなります')
    await press(() => fireEvent.click(within(confirm).getByRole('button', { name: '共有をやめる' })))
    expect(await screen.findByText('「案件A」の共有をやめました')).toBeTruthy()
    expect(projectCalls(server).find((call) => call.method === 'PUT')?.body).toEqual({ rev: 4, shared: false })
    await waitFor(() => expect(screen.queryByTestId('project-settings')).toBeNull())
  })
})

describe('設定とメンバー（読むだけ・ゲスト）', () => {
  slow('管理の人でなければ、同じ所を読むだけで出す（変える欄・取り消しにくい操作は無い）', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow({ role: 'editor' })] },
      { role: 'editor', view: { orgRole: 'commenter' } },
    )
    await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    expect((await within(page).findByTestId('settings-read-only')).textContent).toBe(
      '変えられるのは、管理の人だけです。',
    )
    await within(page).findByTestId('project-members')
    expect(within(page).getByTestId('visibility-value').textContent).toBe('組織の全員（コメントできる）')
    expect(within(page).queryByRole('combobox')).toBeNull()
    expect(within(page).queryByRole('button', { name: '共有をやめる' })).toBeNull()
    expect(within(page).queryByRole('button', { name: '保存する' })).toBeNull()
    expect(within(page).queryByRole('button', { name: '招待を送る' })).toBeNull()
  })

  slow('ほかの組織のプロジェクト: 左のメニューの「ほかの組織」に出て、設定ではメンバーの一覧を出さない', async () => {
    const guestProject: Folder = projectRow(
      { role: 'viewer', memberCount: 4, hasGuests: true },
      { id: 'g1', orgId: 'other', name: '協力案件', org: { id: 'other', name: '協力会社' } },
    )
    const server = projectServer(
      {
        projectsMode: 'on',
        folders: [projectRow({ state: 'off', role: null, memberCount: 0 })],
        orgs: { orgs: [{ id: 'org', name: '自分の組織', kind: 'team', role: 'owner' }], currentOrgId: 'org' },
      },
      { role: 'viewer', view: { id: 'g1', orgId: 'other', name: '協力案件' }, guestFolders: [guestProject] },
    )
    await renderShell(server, '/')
    const heading = await within(nav()).findByTestId('nav-guest-projects-heading')
    expect(heading.textContent).toBe('ほかの組織')
    const link = within(nav()).getByRole('link', { name: /協力案件/ })
    expect(link.textContent).toContain('協力会社 から')
    expect(
      server.calls.some((call) => call.path.startsWith('/api/folders?') && call.path.includes('guestOrgs=1')),
    ).toBe(true)

    await press(() => fireEvent.click(link))
    expect((await screen.findByTestId('project-state')).textContent).toBe('4 人と使っています')
    await press(() => fireEvent.click(screen.getByRole('link', { name: '設定とメンバー' })))
    const page = await screen.findByTestId('project-settings')
    expect(await within(page).findByText('ゲストには、メンバーの一覧は出ません。')).toBeTruthy()
    expect(projectCalls(server).some((call) => call.path.includes('/members'))).toBe(false)
  })
})

describe('メンバーの一覧の口が 404 のとき', () => {
  slow('「読めませんでした」ではなく、一覧は出ないことを伝える', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow({ role: null })] },
      { role: null, view: { orgRole: 'viewer' } },
    )
    await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    expect(await within(page).findByText('ゲストには、メンバーの一覧は出ません。')).toBeTruthy()
    expect(within(page).queryByText('メンバーを読めませんでした')).toBeNull()
    // 役割が無い人（「組織の全員」で見ているだけ）には、抜ける行を出さない。
    expect(within(page).queryByTestId('project-leave')).toBeNull()
  })
})

describe('ほかの組織のプロジェクトのホーム（自分はゲスト）', () => {
  slow('作る・取り込む・フォルダを作るを出さない（いつも断られるので）', async () => {
    const guestProject: Folder = projectRow(
      { role: 'editor', memberCount: 4, hasGuests: true },
      { id: 'g1', orgId: 'other', name: '協力案件', org: { id: 'other', name: '協力会社' } },
    )
    const server = projectServer(
      {
        projectsMode: 'on',
        folders: [projectRow()],
        orgs: { orgs: [{ id: 'org', name: '自分の組織', kind: 'team', role: 'owner' }], currentOrgId: 'org' },
      },
      { role: 'editor', view: { id: 'g1', orgId: 'other', name: '協力案件' }, guestFolders: [guestProject] },
    )
    await renderShell(server, '/?folder=g1')
    expect((await screen.findByTestId('project-state')).textContent).toBe('4 人と使っています')
    expect(screen.queryByRole('heading', { name: '新しく作る' })).toBeNull()
    expect(screen.queryByRole('button', { name: '新しく作る' })).toBeNull()
    expect(screen.queryByRole('button', { name: /取り込む/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'フォルダを作る' })).toBeNull()
    // 1文字の近道でも作らない。
    await press(() => fireEvent.keyDown(document.body, { key: 'd' }))
    expect(server.calls.some((call) => call.method === 'POST' && call.path.startsWith('/api/artifacts'))).toBe(false)
  })
})

describe('管理の人がいないプロジェクト（組織の管理者にだけ届く行）', () => {
  slow('左のメニューに印、ホームの頭に「管理の人を決める」。メンバー（ゲストを除く）から選んで決める', async () => {
    const row = projectRow({ role: null, needsManager: true, description: null })
    const server = projectServer(
      { projectsMode: 'on', folders: [row] },
      {
        role: null,
        members: [
          { userId: 'u-sato', name: '佐藤', email: 'sato@example.com', role: 'editor', active: true },
          { userId: 'u-guest', name: '外山', email: 'toyama@example.net', role: 'viewer', guest: true, active: true },
        ],
      },
    )
    const { router } = await renderShell(server, '/?folder=p1')
    expect(within(nav()).getByText('管理の人がいません')).toBeTruthy()
    expect((await screen.findByTestId('project-state')).textContent).toBe('このプロジェクトには、管理の人がいません')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '管理の人を決める' })))
    const dialog = await screen.findByRole('dialog', { name: '「案件A」の管理の人を決める' })
    const select = await within(dialog).findByRole('combobox', { name: '管理の人にする人' })
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['佐藤'])
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '管理の人にする' })))
    expect(await screen.findByText('佐藤 を管理の人にしました')).toBeTruthy()
    const put = projectCalls(server).find((call) => call.method === 'PUT')
    expect(put?.path).toBe('/api/projects/p1/members/u-sato')
    expect(put?.body).toEqual({ role: 'manager' })
    // メンバーでないので、行は見えなくなる。「見つかりません」ではなく、ホームへ戻る。
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(screen.queryByText('ページが見つかりません')).toBeNull()
    await waitFor(() => expect(within(nav()).queryByText('管理の人がいません')).toBeNull())
  })

  slow('メンバー（組織の管理者で編集できる人）にも「管理の人を決める」を出す。決めたら、そのまま読み直す', async () => {
    const row = projectRow({ role: 'editor', needsManager: true })
    const server = projectServer(
      { projectsMode: 'on', folders: [row] },
      {
        role: 'editor',
        members: [
          { userId: ME.id, name: ME.name, email: ME.email, role: 'editor', active: true },
          { userId: 'u-sato', name: '佐藤', email: 'sato@example.com', role: 'editor', active: true },
          { userId: 'u-old', name: '古田', email: 'old@example.com', role: 'viewer', active: false },
          { userId: 'u-guest', name: '外山', email: 'toyama@example.net', role: 'viewer', guest: true, active: true },
        ],
      },
    )
    const { router } = await renderShell(server, '/?folder=p1')
    expect((await screen.findByTestId('project-state')).textContent).toBe('このプロジェクトには、管理の人がいません')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '管理の人を決める' })))
    const dialog = await screen.findByRole('dialog', { name: '「案件A」の管理の人を決める' })
    const select = await within(dialog).findByRole('combobox', { name: '管理の人にする人' })
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(options).toEqual([`${ME.name} (${ME.email})`, '佐藤 (sato@example.com)'])
    await press(() => fireEvent.change(select, { target: { value: 'u-sato' } }))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '管理の人にする' })))
    await waitFor(() =>
      expect(projectCalls(server).find((call) => call.method === 'PUT')?.path).toBe('/api/projects/p1/members/u-sato'),
    )
    expect(projectCalls(server).find((call) => call.method === 'PUT')?.body).toEqual({ role: 'manager' })
    expect(router.state.location.search).toBe('?folder=p1')
  })
})

describe('移す窓の、開ける人の文', () => {
  const shared = projectRow({ memberCount: 3, hasGuests: false })
  const sharedGuests = projectRow({ memberCount: 5, hasGuests: true }, { id: 'p2', name: '案件B' })
  const plain = projectRow({ state: 'off', role: null, memberCount: 0 }, { id: 'p3', name: '案件C' })
  const inner: Folder = { id: 'c1', orgId: 'org', name: '設計', parentId: 'p1' }
  const folders = [shared, sharedGuests, plain, inner]

  slow('共有のプロジェクトへ入れると、開ける人の数。組織の外の人を含むなら、そう添える', () => {
    expect(movePeopleText(folders, null, 'p1')).toEqual(['このプロジェクトの 3 人が開けるようになります。'])
    expect(movePeopleText(folders, null, 'p2')).toEqual([
      'このプロジェクトの 5 人が開けるようになります（組織の外の人を含みます）。',
    ])
  })

  slow('共有のプロジェクトから出すと、メンバーは開けなくなる。同じプロジェクトの中なら何も言わない', () => {
    expect(movePeopleText(folders, 'c1', 'p3')).toEqual([
      '今のプロジェクトのメンバーは開けなくなります。個別に共有した人は残ります。',
    ])
    expect(movePeopleText(folders, 'p1', 'c1')).toEqual([])
    expect(movePeopleText(folders, null, 'p3')).toEqual([])
  })

  slow('移す窓に出る', async () => {
    const server = projectServer({
      projectsMode: 'on',
      folders,
      items: [artifact({ id: 'm', title: '移すもの', metaRev: 2 })],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '移すもの' })
    const trigger = screen.getAllByRole('button', { name: '移すもの のメニュー' })[0]
    await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '移す' })))
    const dialog = await screen.findByRole('dialog', { name: '移す' })
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: '案件B' })))
    expect(within(dialog).getByTestId('move-people').textContent).toBe(
      'このプロジェクトの 5 人が開けるようになります（組織の外の人を含みます）。',
    )
  })

  slow('共有が止まっているプロジェクトと、その中のフォルダは選べない。中に居る項目は、その中で動かせる', async () => {
    const stopped = projectRow({ state: 'paused', memberCount: 2 }, { id: 'p4', name: '案件D' })
    const child: Folder = { id: 'c4', orgId: 'org', name: '見積もり', parentId: 'p4' }
    const all = [...folders, stopped, child]
    expect(isPausedPlace(all, null, 'p4')).toBe(true)
    expect(isPausedPlace(all, 'c1', 'c4')).toBe(true)
    expect(isPausedPlace(all, 'p4', 'c4')).toBe(false)
    expect(isPausedPlace(all, null, 'p1')).toBe(false)
    const server = projectServer({
      projectsMode: 'on',
      folders: all,
      items: [artifact({ id: 'm', title: '移すもの', metaRev: 2 })],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '移すもの' })
    const trigger = screen.getAllByRole('button', { name: '移すもの のメニュー' })[0]
    await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '移す' })))
    const dialog = await screen.findByRole('dialog', { name: '移す' })
    const radio = (name: RegExp) => within(dialog).getByRole('radio', { name }) as HTMLInputElement
    expect(radio(/^案件D 停止中$/).disabled).toBe(true)
    expect(radio(/^見積もり .*停止中$/).disabled).toBe(true)
    expect(radio(/^案件B$/).disabled).toBe(false)
  })
})

describe('自分で抜ける（v14 の 4.3）', () => {
  const MY_ORG = {
    orgs: [{ id: 'org', name: '自分の組織', kind: 'team' as const, role: 'member' as const }],
    currentOrgId: 'org',
  }
  const dangerSection = (page: HTMLElement) =>
    within(page).getByRole('heading', { level: 2, name: '取り消しにくい操作' }).closest('section') as HTMLElement

  slow(
    'メンバー: いちばん下の節の1行。確かめは3行（組織の全員で見えるなら1行めを替える）。抜けたら左のメニューから消えて / へ',
    async () => {
      const server = projectServer(
        { projectsMode: 'on', folders: [projectRow({ role: 'editor' })], orgs: MY_ORG },
        {
          role: 'editor',
          view: { orgRole: 'viewer' },
          members: [
            { userId: ME.id, name: ME.name, email: ME.email, role: 'editor', active: true },
            { userId: 'u-sato', name: '佐藤', email: 'sato@example.com', role: 'manager', active: true },
          ],
        },
      )
      const { router } = await renderShell(server, '/?folder=p1&view=settings')
      const page = await screen.findByTestId('project-settings')
      await within(page).findByTestId('project-members')
      const headings = within(page)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent)
      expect(headings.at(-1)).toBe('取り消しにくい操作')
      const row = within(dangerSection(page)).getByTestId('project-leave')
      expect(row.textContent).toContain('このプロジェクトから抜ける')
      expect(within(dangerSection(page)).queryByRole('button', { name: '共有をやめる' })).toBeNull()
      // 自分のカードには、外すボタンを出さないまま。
      expect(within(page).queryByRole('button', { name: `${ME.name} を外す` })).toBeNull()

      await press(() => fireEvent.click(within(row).getByRole('button', { name: '抜ける' })))
      const dialog = await screen.findByRole('alertdialog', { name: '「案件A」から抜けますか？' })
      const lines = Array.from(dialog.querySelectorAll('p')).map((p) => p.textContent)
      expect(lines).toEqual([
        '抜けた後は、「組織の全員」の役割で開けます。',
        '自分の項目は、プロジェクトの中に残ります。メンバーは、今までどおり開けます。',
        '戻るには、管理の人に足してもらいます。',
      ])
      expect(within(dialog).getByRole('button', { name: 'やめる' })).toBeTruthy()
      const readsBefore = projectCalls(server).filter((c) => c.method === 'GET' && c.path === '/api/projects/p1').length
      await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
      await waitFor(() => expect(router.state.location.search).toBe(''))
      expect(
        projectCalls(server).some((c) => c.method === 'DELETE' && c.path === `/api/projects/p1/members/${ME.id}`),
      ).toBe(true)
      expect(await screen.findByText('「案件A」から抜けました')).toBeTruthy()
      await waitFor(() => expect(within(nav()).queryByRole('link', { name: /案件A/ })).toBeNull())
      // 設定の画面は読み直さない。
      expect(projectCalls(server).filter((c) => c.method === 'GET' && c.path === '/api/projects/p1').length).toBe(
        readsBefore,
      )
    },
  )

  slow('ゲスト（メンバーの表が無い）にも出る。確かめの1行めは、いつもの文。抜けたら / へ', async () => {
    const guestProject: Folder = projectRow(
      { role: 'viewer', memberCount: 4, hasGuests: true },
      { id: 'g1', orgId: 'other', name: '協力案件', org: { id: 'other', name: '協力会社' } },
    )
    const server = projectServer(
      { projectsMode: 'on', folders: [], orgs: MY_ORG },
      {
        role: 'viewer',
        view: { id: 'g1', orgId: 'other', name: '協力案件', orgRole: 'viewer' },
        guestFolders: [guestProject],
        members: [
          { userId: ME.id, name: ME.name, role: 'viewer', guest: true, active: true },
          { userId: 'u-sato', name: '佐藤', role: 'manager', active: true },
        ],
      },
    )
    const { router } = await renderShell(server, '/?folder=g1&view=settings')
    const page = await screen.findByTestId('project-settings')
    expect(await within(page).findByText('ゲストには、メンバーの一覧は出ません。')).toBeTruthy()
    const row = await within(page).findByTestId('project-leave')
    await press(() => fireEvent.click(within(row).getByRole('button', { name: '抜ける' })))
    const dialog = await screen.findByRole('alertdialog', { name: '「協力案件」から抜けますか？' })
    expect(dialog.querySelector('p')?.textContent).toBe(
      '抜けると、プロジェクトの役割では、中の項目を開けなくなります（自分の項目と、個別に共有された項目は開けます）。',
    )
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(
      projectCalls(server).some((c) => c.method === 'DELETE' && c.path === `/api/projects/g1/members/${ME.id}`),
    ).toBe(true)
  })

  slow('管理の人が自分だけ: 「取り消しにくい操作」のいちばん上の行で、初めから押せず、理由をつなげて出す', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow()] },
      {
        members: [
          { userId: ME.id, name: ME.name, email: ME.email, role: 'manager', active: true },
          { userId: 'u-sato', name: '佐藤', email: 'sato@example.com', role: 'editor', active: true },
        ],
      },
    )
    await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    await within(page).findByTestId('project-members')
    const section = dangerSection(page)
    const row = within(section).getByTestId('project-leave')
    // 「共有をやめる」「プロジェクトを消す」の上。
    expect(
      row.compareDocumentPosition(within(section).getByRole('button', { name: '共有をやめる' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const button = within(row).getByRole('button', { name: '抜ける' }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(true))
    const why = document.getElementById(button.getAttribute('aria-describedby') ?? '')
    expect(why?.textContent).toBe(
      '管理の人が自分だけなので、抜けられません。ほかのメンバーを管理の人にするか、「共有をやめる」を使ってください。',
    )
  })

  slow('押した後に 409 last_manager なら、同じ理由を出して設定に残る', async () => {
    // 一覧では管理の人がほかにも居る（押せる）が、押した間に変わった。
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow()] },
      {
        members: [
          { userId: ME.id, name: ME.name, email: ME.email, role: 'manager', active: true },
          { userId: 'u-kato', name: '加藤', email: 'kato@example.com', role: 'manager', active: true },
        ],
      },
    )
    const { router } = await renderShell(server, '/?folder=p1&view=settings')
    const page = await screen.findByTestId('project-settings')
    await within(page).findByTestId('project-members')
    const row = within(dangerSection(page)).getByTestId('project-leave')
    expect((within(row).getByRole('button', { name: '抜ける' }) as HTMLButtonElement).disabled).toBe(false)
    server.project.refuse = { status: 409, body: { error: 'last_manager' } }
    await press(() => fireEvent.click(within(row).getByRole('button', { name: '抜ける' })))
    const dialog = await screen.findByRole('alertdialog', { name: '「案件A」から抜けますか？' })
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
    expect(
      await within(row).findByText(
        '管理の人が自分だけなので、抜けられません。ほかのメンバーを管理の人にするか、「共有をやめる」を使ってください。',
      ),
    ).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(router.state.location.search).toBe('?folder=p1&view=settings')
  })

  slow('404（もう外されていた）は、抜けたのと同じ。/ へ移して「もうメンバーではありません」', async () => {
    const server = projectServer(
      { projectsMode: 'on', folders: [projectRow({ role: 'commenter' })] },
      { role: 'commenter' },
    )
    const { router } = await renderShell(server, '/?folder=p1&view=settings')
    const row = await screen.findByTestId('project-leave')
    server.project.refuse = { status: 404, body: { error: 'not_found' } }
    await press(() => fireEvent.click(within(row).getByRole('button', { name: '抜ける' })))
    const dialog = await screen.findByRole('alertdialog')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(await screen.findByText('もうメンバーではありません')).toBeTruthy()
  })

  slow('ほかの 409 は「ほかの人が先に変えました」と出して、設定を読み直す', async () => {
    const server = projectServer({ projectsMode: 'on', folders: [projectRow({ role: 'editor' })] }, { role: 'editor' })
    const { router } = await renderShell(server, '/?folder=p1&view=settings')
    const row = await screen.findByTestId('project-leave')
    const reads = () => projectCalls(server).filter((c) => c.method === 'GET' && c.path === '/api/projects/p1').length
    const before = reads()
    server.project.refuse = { status: 409, body: { error: 'project_conflict' } }
    await press(() => fireEvent.click(within(row).getByRole('button', { name: '抜ける' })))
    const dialog = await screen.findByRole('alertdialog')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
    expect(await within(row).findByText('ほかの人が先に変えました。')).toBeTruthy()
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
    expect(router.state.location.search).toBe('?folder=p1&view=settings')
  })
})
