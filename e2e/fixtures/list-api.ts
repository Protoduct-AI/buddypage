import type { Page, Route } from '@playwright/test'
import { answerRooms } from './doc-api'

// 一覧のブラウザーのテスト用の、手元だけの API（T1-5a の経路の形）。
// 手元の wrangler dev にはログイン（Access・クラウド版のログイン）が無く、本物の /api は門で断られるので、
// 画面のテストは /api を、ここで答える。中身は架空の例。

export interface FakeItem {
  id: string
  kind: 'doc' | 'board'
  title: string
  folderId: string | null
  role: 'viewer' | 'commenter' | 'editor' | 'owner'
  owner: { id: string; name: string | null; avatarUrl: null }
  starred: boolean
  sharing?: 'private' | 'shared' | 'org' | 'link'
  metaRev: number
  updatedAt: string
}

export interface FakeTrash {
  id: string
  kind: 'doc' | 'board'
  title: string
  deletedAt: string
  purgeAt: string
}

export const ME = { id: 'u-me', name: 'うめ', email: 'me@example.com', avatarUrl: null }

/** アプリの中の知らせ（T2b-1。packages/api の routes/notifications.ts の答えの形）。 */
export interface FakeNotice {
  id: string
  type: 'approval.requested' | 'question.asked' | 'agent.replied'
  createdAt: string
  read: boolean
  done: boolean
  artifact: { id: string; kind: 'doc' | 'board'; title: string }
  approvalId: string | null
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

/** 見本（U-C_01）に近い並び。 */
export function sampleItems(): FakeItem[] {
  const mio = { id: 'u-mio', name: 'みお', avatarUrl: null } as const
  const haruka = { id: 'u-haruka', name: 'はるか', avatarUrl: null } as const
  const souta = { id: 'u-souta', name: 'そうた', avatarUrl: null } as const
  const me = { id: ME.id, name: ME.name, avatarUrl: null } as const
  const item = (fields: Partial<FakeItem> & Pick<FakeItem, 'id' | 'title'>): FakeItem => ({
    kind: 'doc',
    folderId: null,
    role: 'owner',
    owner: me,
    starred: false,
    sharing: 'private',
    metaRev: 1,
    updatedAt: ago(60),
    ...fields,
  })
  return [
    item({
      id: 'd-report',
      title: '在庫しらべの報告（11月）',
      starred: true,
      sharing: 'shared',
      folderId: 'f-sample',
      updatedAt: ago(3),
    }),
    item({
      id: 'b-retro',
      kind: 'board',
      title: '在庫しらべのふりかえり',
      starred: true,
      owner: mio,
      role: 'editor',
      sharing: undefined,
      folderId: 'f-sample',
      updatedAt: ago(40),
    }),
    item({
      id: 'd-weekly',
      title: '週の報告 11月第4週',
      sharing: 'shared',
      folderId: 'f-internal',
      updatedAt: ago(200),
    }),
    item({
      id: 'd-meeting',
      title: '打ち合わせの記録 11月20日',
      owner: haruka,
      role: 'viewer',
      sharing: undefined,
      folderId: 'f-sample',
      updatedAt: ago(5 * 1440),
    }),
    item({
      id: 'b-nov',
      kind: 'board',
      title: 'ふりかえり 11月',
      sharing: 'shared',
      folderId: 'f-internal',
      updatedAt: ago(6 * 1440),
    }),
    item({ id: 'd-quote', title: '見積もりの下書き', folderId: 'f-sample', updatedAt: ago(7 * 1440) }),
    item({
      id: 'b-ideas',
      kind: 'board',
      title: '新しい機能の案出し',
      owner: souta,
      role: 'commenter',
      sharing: undefined,
      updatedAt: ago(10 * 1440),
    }),
    item({
      id: 'd-guide',
      title: '使い方の手引き（社内）',
      sharing: 'link',
      folderId: 'f-internal',
      updatedAt: ago(13 * 1440),
    }),
  ]
}

export const SAMPLE_FOLDERS = [
  { id: 'f-sample', orgId: 'org', name: '見本の案件', parentId: null },
  { id: 'f-internal', orgId: 'org', name: '社内', parentId: null },
  { id: 'f-drafts', orgId: 'org', name: '下書き置き場', parentId: null },
]

export async function installListApi(
  page: Page,
  start: {
    items?: FakeItem[]
    trash?: FakeTrash[]
    folders?: typeof SAMPLE_FOLDERS
    notices?: FakeNotice[]
    /** `GET /api/folders` の `projectsMode`（SPEC_projects v10 の 6章）。無ければ欄を出さない（off と同じ）。 */
    projectsMode?: string
  } = {},
) {
  const store = {
    notices: start.notices ?? [],
    items: start.items ?? [],
    trash: start.trash ?? [],
    folders: start.folders ?? [],
    calls: [] as { method: string; path: string; body: unknown; key: string | null }[],
  }
  const view = (item: FakeItem) => ({
    ...item,
    orgId: 'org',
    starredAt: item.starred ? item.updatedAt : null,
    currentVersion: 0,
    url: `${new URL(page.url() || 'http://127.0.0.1').origin}/${item.kind === 'board' ? 'b' : 'd'}/${item.id}`,
    createdAt: item.updatedAt,
  })
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    // 画面が描く前に読む設定（ログインの提供元。web/src/lib/login.ts）は、本物の Worker に聞く（直し H）。
    if (url.pathname === '/api/config') return route.continue()
    // 開いた印（左のメニューの「最近使ったもの」）。本物は 204（routes/artifacts.ts）。
    if (route.request().method() === 'PUT' && /^\/api\/artifacts\/[^/]+\/opened$/.test(url.pathname)) {
      return route.fulfill({ status: 204 })
    }
    const method = request.method()
    const body = request.postData() ? request.postDataJSON() : undefined
    store.calls.push({
      method,
      path: url.pathname + url.search,
      body,
      key: request.headers()['idempotency-key'] ?? null,
    })
    const path = url.pathname
    const p = url.searchParams
    // 画面の言語をメールの言語として伝える（TI-5。web/src/lib/mail-locale.ts）。受けるだけ。
    if (path === '/api/notifications/mail' && route.request().method() === 'PUT') return json(route, { ok: true })
    if (path === '/api/me') return json(route, { user: ME, memberships: [] })
    // 左のメニューの「お知らせ」（T2b-1）。数と一覧と既読。
    const unread = () => store.notices.filter((n) => !n.read).length
    if (path === '/api/notifications/count') return json(route, { unread: unread() })
    if (path === '/api/notifications' && method === 'GET')
      return json(route, { items: store.notices, unread: unread() })
    if (path === '/api/notifications/read-all' && method === 'POST') {
      for (const n of store.notices) n.read = true
      return json(route, { ok: true })
    }
    const readOne = path.match(/^\/api\/notifications\/([^/]+)\/read$/)
    if (readOne && method === 'POST') {
      const found = store.notices.find((n) => n.id === decodeURIComponent(readOne[1]))
      if (!found) return json(route, { error: 'not_found' }, 404)
      found.read = true
      return json(route, { ok: true })
    }
    if (path === '/api/folders' && method === 'GET') {
      const mode = start.projectsMode === undefined ? {} : { projectsMode: start.projectsMode }
      return json(route, { orgId: 'org', ...mode, items: store.folders })
    }
    if (path === '/api/folders' && method === 'POST') {
      const folder = { id: `f-${store.folders.length + 1}`, orgId: 'org', name: body.name, parentId: null }
      store.folders.push(folder)
      return json(route, folder, 201)
    }
    if (path === '/api/trash')
      return json(route, { items: store.trash.map((x) => ({ ...x, orgId: 'org' })), nextCursor: null })
    const purge = path.match(/^\/api\/trash\/([^/]+)$/)
    if (purge && method === 'DELETE') {
      const id = decodeURIComponent(purge[1])
      if (!store.trash.some((x) => x.id === id)) return json(route, { error: 'not_found' }, 404)
      store.trash = store.trash.filter((x) => x.id !== id)
      return json(route, { id, accepted: true }, 202)
    }
    if (path === '/api/artifacts' && method === 'GET') {
      const filter = p.get('filter') ?? 'all'
      const q = p.get('q') ?? ''
      const items = store.items.filter((item) => {
        if (filter === 'mine' && item.owner.id !== ME.id) return false
        if (filter === 'shared' && item.owner.id === ME.id) return false
        if (filter === 'starred' && !item.starred) return false
        // 最近使ったもの: この手元の API は開いたことを覚えない（左のメニューには出ない）。
        if (filter === 'recent') return false
        if (p.get('kind') && item.kind !== p.get('kind')) return false
        if (p.get('folderId') && item.folderId !== p.get('folderId')) return false
        return !q || item.title.includes(q)
      })
      return json(route, { items: items.map(view), nextCursor: null })
    }
    if (path === '/api/artifacts' && method === 'POST') {
      const item: FakeItem = {
        id: `new-${body.kind}`,
        kind: body.kind,
        title: '',
        folderId: body.folderId ?? null,
        role: 'owner',
        owner: { id: ME.id, name: ME.name, avatarUrl: null },
        starred: false,
        sharing: 'private',
        metaRev: 1,
        updatedAt: new Date().toISOString(),
      }
      store.items.unshift(item)
      return json(route, view(item), 201)
    }
    const match = path.match(/^\/api\/artifacts\/([^/]+)(\/\w+)?$/)
    if (match) {
      const id = decodeURIComponent(match[1])
      const tail = match[2] ?? ''
      if (tail === '/restore') {
        const gone = store.trash.find((x) => x.id === id)
        if (!gone) return json(route, { error: 'not_found' }, 404)
        store.trash = store.trash.filter((x) => x.id !== id)
        const back: FakeItem = {
          id,
          kind: gone.kind,
          title: gone.title,
          folderId: null,
          role: 'owner',
          owner: { id: ME.id, name: ME.name, avatarUrl: null },
          starred: false,
          sharing: 'private',
          metaRev: 2,
          updatedAt: new Date().toISOString(),
        }
        store.items.unshift(back)
        return json(route, view(back))
      }
      const found = store.items.find((x) => x.id === id)
      if (!found) return json(route, { error: 'not_found' }, 404)
      // 文書を開くと、上の帯（T1-6b）が1件を読む。
      if (method === 'GET' && !tail) return json(route, view(found))
      if (method === 'DELETE' && !tail) {
        store.items = store.items.filter((x) => x.id !== id)
        const deletedAt = new Date().toISOString()
        const purgeAt = new Date(Date.now() + 30 * 86_400_000).toISOString()
        store.trash.unshift({ id, kind: found.kind, title: found.title, deletedAt, purgeAt })
        return json(route, { id, deletedAt, purgeAt })
      }
      // 複製（T2b-4 の R21 のテストが使う）。写しは自分のもので、並びの最後に足す（元のカードの位置を動かさない）。
      if (tail === '/duplicate' && method === 'POST') {
        const copy: FakeItem = {
          ...found,
          id: `${found.id}-copy-${store.items.length}`,
          role: 'owner',
          owner: { id: ME.id, name: ME.name, avatarUrl: null },
          starred: false,
          sharing: 'private',
          metaRev: 1,
          updatedAt: new Date().toISOString(),
        }
        store.items.push(copy)
        return json(route, view(copy), 201)
      }
      if (tail === '/star') {
        found.starred = method === 'PUT'
        return json(route, { id, starred: found.starred })
      }
      // 文書を開くと、本文のコメントの印のために一覧を読む（T2a-8）。この偽の API にコメントは無い。
      if (tail === '/threads' && method === 'GET') return json(route, { threads: [], eventSeq: null })
      // 編集できる人は、エージェントの質問のカードの一覧も読む（T2a-10）。この偽の API に質問は無い。
      if (tail === '/questions' && method === 'GET') return json(route, { questions: [] })
    }
    return json(route, { error: 'not_found' }, 404)
  })
  // 文書を開くと、中の画面（T1-9）が部屋につなぐ。その接続券と部屋は doc-api.ts の代わりが答える。
  await answerRooms(page, { userId: ME.id, role: 'owner' })
  return store
}
