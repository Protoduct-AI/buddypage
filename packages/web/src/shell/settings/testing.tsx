// 設定の画面のテスト用の、手元だけの API（/api/api-keys、/api/oauth-grants、/api/org の形をまねる）と、描く道具。
// 本体からは読み込まない（テストだけが使う）。中身は架空の例。
import type { OrgAllowance } from '@app/shared'
import { act, render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Toaster } from '@/components/ui/sonner'
import type { ApiKeyItem, AuditItem, BillingView, GrantItem, Member, OrgInfo, RemovedMember } from './api'
import { SettingsPage } from './index'
import type { SettingsTab } from './tabs'

export interface Call {
  method: string
  path: string
  body: unknown
}

const DAY = 86_400_000
export const T0 = Date.UTC(2026, 10, 20)

export const LIMITS = {
  durations: [7, 30, 90, 180, 365],
  defaultDurationDays: 90,
  maxActiveKeys: 10,
  maxNameLength: 60,
  scopes: ['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'artifacts:delete'],
  defaultScopes: ['artifacts:read', 'artifacts:write'],
}

export function key(fields: Partial<ApiKeyItem> & { id: string }): ApiKeyItem {
  return {
    name: `鍵 ${fields.id}`,
    prefix: `appk_${fields.id.padEnd(6, 'x').slice(0, 6)}`,
    scopes: ['artifacts:read', 'artifacts:write'],
    createdAt: T0,
    expiresAt: T0 + 90 * DAY,
    lastUsedAt: null,
    revokedAt: null,
    status: 'active',
    ...fields,
  }
}

export function grant(fields: Partial<GrantItem> & { id: string }): GrantItem {
  return {
    clientId: `client-${fields.id}`,
    clientName: `エージェント ${fields.id}`,
    redirectHost: '127.0.0.1:8123',
    scopes: ['artifacts:read', 'offline_access'],
    createdAt: T0,
    expiresAt: T0 + 30 * DAY,
    lastUsedAt: null,
    ...fields,
  }
}

export function member(fields: Partial<Member> & { userId: string }): Member {
  return { name: fields.userId, avatarUrl: null, role: 'member', active: true, isMe: false, ...fields }
}

export interface Start {
  keys?: ApiKeyItem[]
  grants?: GrantItem[]
  /** null なら、/api/org はゲストとして断る（403）。 */
  org?: OrgInfo | null
  members?: Member[]
  /** 外した人（管理者にだけ返す）。 */
  removed?: RemovedMember[]
  /** 外すと、キーとエージェントも取り消す配置か（既定は false＝人ごとの組織）。 */
  removeRevokesCredentials?: boolean
  /** 監査の記録（TC-3）。 */
  audit?: AuditItem[]
  /** その人の画面の設定（/api/me の `preferences`）。 */
  preferences?: { toolbarLabels: boolean }
  /** 上限と使用量（TK-2。/api/org/limits）。無ければ 404（口の無いサーバー）。 */
  limits?: OrgAllowance
  /** 契約の要約（TK-3。/api/org/billing）。無ければ 404（課金の無いサーバー）。 */
  billing?: BillingView
}

export const SETTINGS: OrgInfo['settings'] = {
  externalSharing: true,
  publicLinks: true,
  pages: true,
  agents: true,
  invitePolicy: 'admins',
  inviteDomains: [],
  reportContact: null,
  inviteDomainsBroken: false,
}

export const ORG: OrgInfo = {
  org: { id: 'org-1', name: '見本の会社', kind: 'instance', externalSharingEnabled: true },
  settings: SETTINGS,
  role: 'admin',
  canManage: true,
}

export function fakeServer(start: Start = {}) {
  const store = {
    keys: start.keys ?? [],
    grants: start.grants ?? [],
    org: start.org === undefined ? ORG : start.org,
    members: start.members ?? [],
    removed: start.removed ?? [],
    preferences: start.preferences ?? { toolbarLabels: false },
    /** 通知メールの設定（TM-3）。 */
    mail: {
      mail: 'on' as 'on' | 'none' | 'unavailable',
      hasEmail: true,
      locale: 'ja' as string,
      all: true,
      categories: { mention: true, reply: true, comment: true, approval: true, question: true } as Record<
        string,
        boolean
      >,
      undeliverable: false,
    },
    /** 次の要求を、この状態とエラーの印で断る（1回だけ）。 */
    failNext: null as null | { status: number; error: string; extra?: Record<string, unknown> },
    /** 全部の GET を断る。 */
    failReads: 0,
    minted: 0,
    /** 監査の記録（TC-3）。新しい順。 */
    audit: (start.audit ?? []) as AuditItem[],
    /** 組織を消すと、中身が残っていると断る（TK-1b）。 */
    orgNotEmpty: false,
    /** 抜ける前の下見（TK-1d）。 */
    leave: { owned: 0, sharesRevoked: 0, lastOwner: false },
  }
  const calls: Call[] = []
  const json = (body: unknown, status = 200) => Response.json(body, { status })

  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path: url.pathname + url.search, body })
    if (store.failNext && method !== 'GET') {
      const { status, error, extra } = store.failNext
      store.failNext = null
      return json({ error, message: error, ...extra }, status)
    }
    if (store.failReads && method === 'GET') return json({ error: 'failed', message: 'x' }, store.failReads)
    const path = url.pathname
    const admin = store.org?.canManage ?? false

    if (path === '/api/me' && method === 'GET') {
      return json({
        user: { id: 'u-me', name: '自分', email: null, avatarUrl: null },
        memberships: [],
        preferences: store.preferences,
      })
    }
    if (path === '/api/me/preferences' && method === 'PATCH') {
      store.preferences = { ...store.preferences, ...body }
      return json({ preferences: store.preferences })
    }
    if (path === '/api/notifications/mail' && method === 'GET') return json(store.mail)
    if (path === '/api/notifications/mail' && method === 'PUT') {
      store.mail = {
        ...store.mail,
        ...(body.all === undefined ? {} : { all: body.all }),
        ...(body.locale ? { locale: body.locale } : {}),
        categories: { ...store.mail.categories, ...(body.categories ?? {}) },
      }
      return json(store.mail)
    }
    if (path === '/api/api-keys' && method === 'GET') return json({ items: store.keys, limits: LIMITS })
    if (path === '/api/api-keys' && method === 'POST') {
      store.minted += 1
      const id = `new${store.minted}`
      const item = key({
        id,
        name: body.name,
        scopes: body.scopes,
        expiresAt: T0 + body.expiresInDays * DAY,
        prefix: 'appk_Zz9Yx8',
      })
      store.keys = [item, ...store.keys]
      return json({ ...item, secret: `appk_Zz9Yx8SECRETVALUE${store.minted}` }, 201)
    }
    const keyMatch = path.match(/^\/api\/api-keys\/(.+)$/)
    if (keyMatch && method === 'DELETE') {
      const found = store.keys.find((k) => k.id === decodeURIComponent(keyMatch[1]))
      if (!found) return json({ error: 'not_found', message: 'x' }, 404)
      found.status = 'revoked'
      found.revokedAt = T0
      return json({ id: found.id, revoked: true })
    }
    if (path === '/api/oauth-grants' && method === 'GET') return json({ items: store.grants })
    const grantMatch = path.match(/^\/api\/oauth-grants\/(.+)$/)
    if (grantMatch && method === 'DELETE') {
      const id = decodeURIComponent(grantMatch[1])
      const before = store.grants.length
      store.grants = store.grants.filter((g) => g.id !== id)
      return before === store.grants.length ? json({ error: 'not_found', message: 'x' }, 404) : json({ revoked: 1 })
    }
    // チームの組織の名前を変える・消す（TK-1a の経路。TK-1b の画面）。
    const teamOrg = path.match(/^\/api\/orgs\/([^/]+)$/)
    if (teamOrg && store.org && decodeURIComponent(teamOrg[1]) === store.org.org.id) {
      if (method === 'PATCH') {
        store.org = { ...store.org, org: { ...store.org.org, name: body.name } }
        return json({ org: { id: store.org.org.id, name: body.name } })
      }
      if (method === 'DELETE') {
        if (store.orgNotEmpty) return json({ error: 'org_not_empty', message: 'x' }, 409)
        return json({ deleted: true })
      }
    }
    // 持ち主を渡す・抜ける（TK-1d）。
    const membership = path.match(/^\/api\/orgs\/([^/]+)\/(owner|leave)$/)
    if (membership && store.org && decodeURIComponent(membership[1]) === store.org.org.id) {
      const orgId = store.org.org.id
      if (membership[2] === 'owner' && method === 'POST') {
        if (store.org.role !== 'owner') return json({ error: 'owner_required', message: 'x' }, 403)
        const keepAs = body.keepAs ?? 'admin'
        store.members = store.members.map((m) =>
          m.userId === body.userId ? { ...m, role: 'owner' } : m.isMe ? { ...m, role: keepAs } : m,
        )
        store.org = { ...store.org, role: keepAs, canManage: keepAs === 'admin' }
        return json({ orgId, owner: body.userId, role: keepAs })
      }
      if (membership[2] === 'leave' && method === 'GET') return json({ orgId, role: store.org.role, ...store.leave })
      if (membership[2] === 'leave' && method === 'POST') {
        if (store.leave.lastOwner) return json({ error: 'last_owner', message: 'x' }, 409)
        if (store.leave.owned > 0 && !body.transferTo) {
          return json({ error: 'transfer_required', message: 'x', owned: store.leave.owned }, 409)
        }
        return json({ orgId, left: true, moved: store.leave.owned, sharesRevoked: store.leave.sharesRevoked })
      }
    }
    if (path === '/api/org' && method === 'GET') {
      return store.org ? json(store.org) : json({ error: 'role_insufficient', message: 'x' }, 403)
    }
    if (path === '/api/org' && method === 'PATCH') {
      if (!store.org || !admin) return json({ error: 'role_insufficient', message: 'x' }, 403)
      if (body.settings) {
        const next = { ...store.org.settings, ...body.settings }
        if (Array.isArray(body.settings.inviteDomains)) {
          next.inviteDomains = body.settings.inviteDomains.map((d: string) => d.toLowerCase().replace(/^@/, ''))
          if (next.inviteDomains.some((d: string) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) {
            return json({ error: 'invalid_setting', message: 'x' }, 422)
          }
        }
        store.org = {
          ...store.org,
          settings: next,
          org: { ...store.org.org, externalSharingEnabled: next.externalSharing },
        }
        store.audit = [
          {
            id: `a${store.audit.length + 1}`,
            at: '2026-11-28T03:04:00.000Z',
            action: 'org.settings.update',
            actor: { via: 'session', userId: 'me', name: '自分', credentialId: null, requestedBy: null },
            targetType: 'org',
            targetId: store.org.org.id,
            artifactId: null,
            detail: { before: {}, after: body.settings },
          },
          ...store.audit,
        ]
        return json({ org: store.org.org, settings: store.org.settings })
      }
      store.org = {
        ...store.org,
        org: { ...store.org.org, externalSharingEnabled: body.externalSharingEnabled },
        settings: { ...store.org.settings, externalSharing: body.externalSharingEnabled },
      }
      return json({ org: store.org.org, settings: store.org.settings })
    }
    if (path === '/api/org/limits' && method === 'GET') {
      if (!store.org) return json({ error: 'role_insufficient', message: 'x' }, 403)
      return start.limits ? json(start.limits) : json({ error: 'not_found', message: 'x' }, 404)
    }
    if (path === '/api/org/billing' && method === 'GET') {
      return start.billing ? json(start.billing) : json({ error: 'not_found', message: 'x' }, 404)
    }
    if (path === '/api/org/billing/checkout' && method === 'POST') {
      if (!start.billing) return json({ error: 'not_found', message: 'x' }, 404)
      return json({ url: `https://pay.example/checkout/${body.plan}` })
    }
    if (path === '/api/org/billing/portal' && method === 'POST') {
      if (!start.billing) return json({ error: 'not_found', message: 'x' }, 404)
      return json({ url: 'https://pay.example/portal' })
    }
    if (path === '/api/org/audit' && method === 'GET') {
      if (!store.org || !admin) return json({ error: 'role_insufficient', message: 'x' }, 403)
      const before = url.searchParams.get('before')
      const start = before ? Number(before) : 0
      const page = store.audit.slice(start, start + 50)
      return json({ items: page, next: start + 50 < store.audit.length ? String(start + 50) : null })
    }
    // 招待（TM-2）。管理者だけ。メールの無い配置の答え。
    if (path.startsWith('/api/org/invitations')) {
      const membersToo = store.org?.settings?.invitePolicy === 'members'
      if (!store.org || !(admin || membersToo)) return json({ error: 'invite_admins_only', message: 'x' }, 403)
      if (method === 'GET') return json({ items: [], accessNote: true })
      return json(
        {
          invitation: {
            id: 'inv-1',
            kind: 'org',
            email: String(body.email).trim().toLowerCase(),
            role: body.role,
            state: 'pending',
            invitedBy: { id: 'me', name: null },
            createdAt: '2026-11-28T00:00:00.000Z',
            expiresAt: '2026-12-12T00:00:00.000Z',
          },
          url: 'http://localhost/invite#token-inv-1',
          mail: 'off',
          accessNote: true,
        },
        201,
      )
    }
    if (path === '/api/org/members' && method === 'GET') {
      if (!store.org) return json({ error: 'role_insufficient', message: 'x' }, 403)
      const items = store.members.map((m) => {
        if (admin) return m
        const { email: _e, ownedCount: _o, namedShareCount: _n, ...rest } = m
        return rest
      })
      return json({
        orgId: store.org.org.id,
        role: store.org.role,
        canManage: admin,
        items,
        truncated: false,
        ...(admin ? { removed: store.removed, removeRevokesCredentials: start.removeRevokesCredentials ?? false } : {}),
      })
    }
    if (path === '/api/org/members' && method === 'POST') {
      const gone = store.removed.find((m) => m.userId === body.userId)
      if (gone) {
        if (!admin) return json({ error: 'role_insufficient', message: 'x' }, 403)
        store.removed = store.removed.filter((m) => m.userId !== gone.userId)
        store.members = [
          ...store.members,
          member({ userId: gone.userId, name: gone.name, role: body.role, email: gone.email, ownedCount: 0 }),
        ]
        return json({ userId: gone.userId, membership: { role: body.role, removed: false }, moved: 0, restored: true })
      }
      const found = store.members.find((m) => m.userId === body.userId)
      if (!found) return json({ error: 'not_found', message: 'x' }, 404)
      const moved = body.role === 'guest' ? (found.ownedCount ?? 0) : 0
      if (moved > 0 && !body.transferTo) return json({ error: 'transfer_required', message: 'x', owned: moved }, 409)
      found.role = body.role
      found.ownedCount = 0
      return json({ userId: found.userId, membership: { role: body.role, removed: false }, moved })
    }
    const memberMatch = path.match(/^\/api\/org\/members\/(.+)$/)
    if (memberMatch && method === 'DELETE') {
      const id = decodeURIComponent(memberMatch[1])
      const found = store.members.find((m) => m.userId === id)
      if (!found) return json({ error: 'not_found', message: 'x' }, 404)
      const moved = found.ownedCount ?? 0
      if (moved > 0 && !body?.transferTo) return json({ error: 'transfer_required', message: 'x', owned: moved }, 409)
      store.members = store.members.filter((m) => m.userId !== id)
      return json({ userId: id, membership: { role: found.role, removed: true }, moved })
    }
    return json({ error: 'unknown', message: 'x' }, 404)
  }
  return { store, calls, fetcher: fetcher as typeof fetch }
}

/** 設定の画面を描く。fetch は差し替える。 */
// R1: the settings page is split into tabs, and only the open tab is drawn.
// A describe block names the tab its sections live in (`beforeEach(() => openSettingsTab('rules'))`);
// the next renderSettings opens that tab unless the test passes its own entry, then forgets it.
let nextEntry: string | null = null
export function openSettingsTab(tab: SettingsTab) {
  nextEntry = tab === 'me' ? '/settings' : `/settings?tab=${tab}`
}

export async function renderSettings(server: ReturnType<typeof fakeServer>, entry?: string) {
  entry ??= nextEntry ?? '/settings'
  nextEntry = null
  globalThis.fetch = server.fetcher
  const router = createMemoryRouter(
    [
      { path: '/settings', Component: SettingsPage },
      { path: '/', element: <p>list page</p> },
    ],
    {
      initialEntries: [entry],
    },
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
  return view as ReturnType<typeof render>
}
