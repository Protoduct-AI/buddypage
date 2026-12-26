// 画面のテスト用の、手元だけの API（T1-5a の経路の形をまねる）と、画面を道つきで描く道具。
// 本体からは読み込まない（テストだけが使う）。
import type { OrgAllowance } from '@app/shared'
import { act, render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useParams } from 'react-router'
import { Toaster } from '@/components/ui/sonner'
import { AppLayout } from '@/shell/nav'
import { TrashPage } from '@/shell/trash'
import { resetCurrentOrg } from '@/lib/current-org'
import { resetMemo } from '@/lib/memo'
import type { ArtifactItem, Folder, ListedOrg, TrashItem } from './api'
import { ListPage } from './index'

export interface Call {
  method: string
  path: string
  body: unknown
  idempotencyKey: string | null
}

export const ME = { id: 'u-me', name: '梅野', email: 'me@example.com', avatarUrl: null }

let seq = 0
export function artifact(fields: Partial<ArtifactItem> = {}): ArtifactItem {
  seq += 1
  const id = fields.id ?? `a${seq}`
  const kind = fields.kind ?? 'doc'
  return {
    id,
    orgId: 'org',
    kind,
    title: `題 ${seq}`,
    folderId: null,
    role: 'owner',
    owner: { id: ME.id, name: ME.name, avatarUrl: null },
    starred: false,
    metaRev: 1,
    sharing: 'private',
    url: `http://localhost/${kind === 'board' ? 'b' : 'd'}/${id}`,
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...fields,
  }
}

/** 組織つきの `/api/me`（TK-1b）。無ければ、前と同じ組織の無い答え。 */
export interface FakeOrgs {
  orgs: { id: string; name: string; kind: 'instance' | 'personal' | 'team'; role: 'owner' | 'admin' | 'member' }[]
  currentOrgId: string | null
  teams?: boolean
  /** ゲストとしてだけ居る組織（一覧の答えの `orgs` に名前を出す）。 */
  guestOrgs?: ListedOrg[]
}

export function fakeServer(
  start: {
    items?: ArtifactItem[]
    folders?: Folder[]
    trash?: TrashItem[]
    pageSize?: number
    orgs?: FakeOrgs
    /** `GET /api/folders` の `projectsMode`（SPEC_projects v10）。無ければ、欄の無い古いサーバーの答え（`off` と同じ）。 */
    projectsMode?: string
  } = {},
) {
  const store = {
    items: start.items ?? [],
    folders: start.folders ?? [],
    trash: start.trash ?? [],
    orgs: start.orgs ?? null,
    /** 組織を作る経路の答え（TK-1a）。'ok' なら作る。それ以外は、その名前で断る。 */
    createOrg: 'ok' as 'ok' | 'team_org_not_allowed' | 'team_org_limit',
    /** 切り替えを断る（失敗の表示のテスト）。 */
    failSwitch: false,
    /** これが入っていると、全部の要求をこの状態で断る。 */
    fail: 0,
    /** 一覧の1ページの数（ページ送りのテスト用）。 */
    pageSize: start.pageSize ?? 100,
    /** `GET /api/org/limits` の答え（左のメニューの保存容量）。null なら口の無いサーバー（404）。 */
    limits: null as OrgAllowance | null,
    /** `GET /api/folders` の `projectsMode`。undefined なら欄を出さない。 */
    projectsMode: start.projectsMode as string | undefined,
    /** これが入っていると、`GET /api/folders` だけをこの状態で断る（読めないときの切り替えのテスト）。 */
    failFolders: 0,
    /** これが入っていると、`GET /api/folders` の答えを、これが済むまで待たせる（読み込みの間のテスト）。 */
    holdFolders: null as Promise<void> | null,
    /** `GET /api/me` の `user`（名前を聞く欄のテストで替える）。 */
    me: ME as typeof ME | (Omit<typeof ME, 'name'> & { name: string | null; nameEditable?: boolean }),
  }
  const calls: Call[] = []
  const json = (body: unknown, status = 200) => Response.json(body, { status })

  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path: url.pathname + url.search, body, idempotencyKey: headers.get('idempotency-key') })
    if (store.fail) return json({ error: 'failed' }, store.fail)
    const path = url.pathname
    const p = url.searchParams

    if (path === '/api/me') {
      if (!store.orgs) return json({ user: store.me, memberships: [] })
      const { orgs, currentOrgId, teams } = store.orgs
      return json({ user: store.me, memberships: [], orgs, currentOrgId, teams: teams ?? false })
    }
    if (path === '/api/me/current-org' && method === 'PUT') {
      if (store.failSwitch || !store.orgs?.orgs.some((o) => o.id === body.orgId)) {
        return json({ error: 'invalid_org' }, 422)
      }
      store.orgs.currentOrgId = body.orgId
      return json({ currentOrgId: body.orgId })
    }
    if (path === '/api/orgs' && method === 'POST') {
      if (store.createOrg !== 'ok')
        return json({ error: store.createOrg }, store.createOrg === 'team_org_limit' ? 409 : 403)
      const org = {
        id: `org-new-${(store.orgs?.orgs.length ?? 0) + 1}`,
        name: body.name,
        kind: 'team' as const,
        role: 'owner' as const,
      }
      store.orgs?.orgs.push(org)
      return json({ org: { ...org, createdAt: 1 } }, 201)
    }
    // 組織で絞る（TK-1b）。`orgId` が無ければ全部（前と同じ）。`guestOrgs` ならゲストの組織のものも。
    const asked = p.get('orgId')
    const guestIds = new Set((store.orgs?.guestOrgs ?? []).map((o) => o.id))
    const inOrg = (orgId: string) =>
      asked === null || orgId === asked || (p.get('guestOrgs') === '1' && guestIds.has(orgId))
    if (path === '/api/folders' && method === 'GET') {
      if (store.holdFolders) await store.holdFolders
      if (store.failFolders) return json({ error: 'failed' }, store.failFolders)
      return json({
        orgId: asked ?? 'org',
        ...(store.projectsMode === undefined ? {} : { projectsMode: store.projectsMode }),
        items: store.folders.filter((f) => asked === null || f.orgId === asked),
      })
    }
    if (path === '/api/folders' && method === 'POST') {
      const folder: Folder = {
        id: `f${store.folders.length + 1}`,
        orgId: body.orgId ?? 'org',
        name: body.name,
        parentId: body.parentId ?? null,
      }
      store.folders = [...store.folders, folder]
      return json(folder, 201)
    }
    // フォルダを消す（中のフォルダがあれば 409。中の項目は直下へ。packages/api の folders.ts の形をまねる）。
    const folderPath = path.match(/^\/api\/folders\/([^/]+)$/)
    if (folderPath && method === 'DELETE') {
      const id = decodeURIComponent(folderPath[1])
      if (!store.folders.some((f) => f.id === id)) return json({ error: 'folder_not_found' }, 404)
      if (store.folders.some((f) => f.parentId === id)) return json({ error: 'folder_not_empty' }, 409)
      store.folders = store.folders.filter((f) => f.id !== id)
      for (const item of store.items) if (item.folderId === id) item.folderId = null
      return json({ id, deleted: true })
    }
    if (path === '/api/org/limits' && store.limits) return json(store.limits)
    if (path === '/api/trash') return json({ items: store.trash.filter((x) => inOrg(x.orgId)), nextCursor: null })
    const purge = path.match(/^\/api\/trash\/([^/]+)$/)
    if (purge && method === 'DELETE') {
      const id = decodeURIComponent(purge[1])
      if (!store.trash.some((item) => item.id === id)) return json({ error: 'not_found' }, 404)
      store.trash = store.trash.filter((item) => item.id !== id)
      return json({ id, accepted: true }, 202)
    }
    if (path === '/api/artifacts' && method === 'GET') {
      const filter = p.get('filter') ?? 'all'
      const q = (p.get('q') ?? '').toLowerCase()
      const matched = store.items.filter((item) => {
        if (!inOrg(item.orgId)) return false
        if (filter === 'mine' && item.owner.id !== ME.id) return false
        if (filter === 'shared' && item.owner.id === ME.id) return false
        if (filter === 'starred' && !item.starred) return false
        // 最近使ったもの: 開いた時刻のあるものだけ（下で新しく開いた順に並べる）。
        if (filter === 'recent' && !item.openedAt) return false
        if (p.get('kind') && item.kind !== p.get('kind')) return false
        if (p.get('folderId') && item.folderId !== p.get('folderId')) return false
        if (q && !item.title.toLowerCase().includes(q)) return false
        return true
      })
      if (filter === 'recent') matched.sort((a, b) => (b.openedAt ?? '').localeCompare(a.openedAt ?? ''))
      const offset = Number(p.get('cursor') ?? 0)
      const size = Math.min(store.pageSize, Number(p.get('limit') ?? 50))
      const items = matched.slice(offset, offset + size)
      const known = [...(store.orgs?.orgs ?? []), ...(store.orgs?.guestOrgs ?? [])]
      const orgs = known
        .filter((o) => items.some((item) => item.orgId === o.id))
        .map((o) => ({ id: o.id, name: o.name, kind: o.kind }))
      return json({ items, nextCursor: offset + size < matched.length ? String(offset + size) : null, orgs })
    }
    if (path === '/api/artifacts' && method === 'POST') {
      const item = artifact({
        id: 'new-one',
        kind: body.kind,
        title: '',
        folderId: body.folderId ?? null,
        orgId: body.orgId ?? 'org',
      })
      store.items = [item, ...store.items]
      return json(item, 201)
    }
    const match = path.match(/^\/api\/artifacts\/([^/]+)(\/\w+)?$/)
    if (match) {
      const id = decodeURIComponent(match[1])
      const tail = match[2] ?? ''
      const found = store.items.find((item) => item.id === id)
      if (tail === '/restore') {
        const gone = store.trash.find((item) => item.id === id)
        if (!gone) return json({ error: 'not_found' }, 404)
        store.trash = store.trash.filter((item) => item.id !== id)
        const back = artifact({ id, kind: gone.kind, title: gone.title })
        store.items = [back, ...store.items]
        return json(back)
      }
      if (!found) return json({ error: 'not_found' }, 404)
      if (tail === '/duplicate') {
        const copy = artifact({
          id: `${id}-copy`,
          kind: found.kind,
          title: `${found.title}（複製）`,
          copiedFrom: { artifactId: id, version: 1 },
        })
        store.items = [copy, ...store.items]
        return json(copy, 201)
      }
      if (tail === '/star') {
        found.starred = method === 'PUT'
        return json({ id, starred: found.starred })
      }
      if (method === 'PATCH') {
        if (body.metaRev !== found.metaRev) return json({ error: 'conflict', current: { metaRev: found.metaRev } }, 409)
        found.folderId = body.folderId
        found.metaRev += 1
        return json(found)
      }
      if (method === 'DELETE') {
        store.items = store.items.filter((item) => item.id !== id)
        store.trash = [
          {
            id,
            orgId: 'org',
            kind: found.kind,
            title: found.title,
            deletedAt: new Date().toISOString(),
            purgeAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          },
          ...store.trash,
        ]
        return json({ id, deletedAt: '', purgeAt: '' })
      }
    }
    return json({ error: 'unknown' }, 404)
  }
  return { store, calls, fetcher: fetcher as typeof fetch }
}

function OpenedArtifact() {
  const { id } = useParams()
  return <p>opened:{id}</p>
}

/** 外枠（左のメニュー）つきで、指定した道を描く。fetch は差し替える。 */
export async function renderShell(server: ReturnType<typeof fakeServer>, path = '/') {
  globalThis.fetch = server.fetcher
  // 今の組織の置き場は、画面をまたいで残る（モジュールの値）。テストごとに、読む前に戻す。
  resetCurrentOrg()
  resetMemo()
  const router = createMemoryRouter(
    [
      {
        path: '/',
        Component: AppLayout,
        children: [
          { index: true, Component: ListPage },
          { path: 'trash', Component: TrashPage },
          { path: 'settings', element: <p>settings page</p> },
        ],
      },
      { path: '/d/:id', Component: OpenedArtifact },
      { path: '/b/:id', Component: OpenedArtifact },
    ],
    { initialEntries: [path] },
  )
  let view: ReturnType<typeof render> | undefined
  await act(async () => {
    view = render(
      <>
        <RouterProvider router={router} />
        <Toaster />
      </>,
    )
  })
  return { view: view as ReturnType<typeof render>, router }
}

/** 押す（React の更新を act の中で済ませる）。 */
export async function press(run: () => void) {
  await act(async () => {
    run()
  })
}

/** 絵だけのボタンを含め、画面のボタンに全部名前があるか。名前の無いボタンの一覧を返す。 */
export function unnamedButtons(root: ParentNode = document.body): string[] {
  const missing: string[] = []
  for (const button of Array.from(root.querySelectorAll('button, [role="button"], a[href]'))) {
    const label = button.getAttribute('aria-label')?.trim()
    const labelledBy = button.getAttribute('aria-labelledby')
    const text = (button.textContent ?? '').trim()
    if (!label && !labelledBy && !text) missing.push(button.outerHTML.slice(0, 120))
  }
  return missing
}
