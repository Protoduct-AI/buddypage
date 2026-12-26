import type { Page, Route } from '@playwright/test'

// 設定の画面（T1-10）のブラウザーのテスト用の、手元だけの API。/api/api-keys、/api/oauth-grants、/api/org の形と、
// 外枠（左のメニュー）が読む /api/me・/api/folders・/api/artifacts に答える。中身は架空の例。
// 手元の wrangler dev にはログインが無く、本物の /api は門で断られるため。

const DAY = 86_400_000
const now = Date.now()

export const LIMITS = {
  durations: [7, 30, 90, 180, 365],
  defaultDurationDays: 90,
  maxActiveKeys: 10,
  maxNameLength: 60,
  scopes: ['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'artifacts:delete'],
  defaultScopes: ['artifacts:read', 'artifacts:write'],
}

type Key = {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
  revokedAt: number | null
  status: 'active' | 'expired' | 'revoked' | 'unusable'
}

type Member = {
  userId: string
  name: string | null
  avatarUrl: null
  role: 'owner' | 'admin' | 'member' | 'guest'
  active: boolean
  isMe: boolean
  email?: string | null
  ownedCount?: number
  namedShareCount?: number
}

export function sampleKeys(): Key[] {
  const base: Pick<Key, 'scopes' | 'lastUsedAt' | 'revokedAt'> = {
    scopes: ['artifacts:read', 'artifacts:write'],
    lastUsedAt: null,
    revokedAt: null,
  }
  return [
    {
      ...base,
      id: 'k1',
      name: '毎朝のまとめ',
      prefix: 'appk_Q3x9Lm',
      createdAt: now - 20 * DAY,
      expiresAt: now + 70 * DAY,
      lastUsedAt: now - DAY,
      status: 'active',
    },
    {
      ...base,
      id: 'k2',
      name: '取り込みの試し',
      prefix: 'appk_Hn2Ke8',
      scopes: ['artifacts:read'],
      createdAt: now - 40 * DAY,
      expiresAt: now + 140 * DAY,
      status: 'active',
    },
    {
      ...base,
      id: 'k3',
      name: '古いスクリプト',
      prefix: 'appk_Vb7Ws1',
      createdAt: now - 200 * DAY,
      expiresAt: now - 20 * DAY,
      status: 'expired',
    },
  ]
}

export function sampleGrants() {
  return [
    {
      id: 'g1',
      clientId: 'c1',
      clientName: '下書き係',
      redirectHost: '127.0.0.1:33418',
      scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
      createdAt: now - 5 * DAY,
      expiresAt: now + 25 * DAY,
      lastUsedAt: now - 3_600_000,
    },
    {
      id: 'g2',
      clientId: 'c2',
      clientName: '調査係',
      redirectHost: 'localhost:6274',
      scopes: ['artifacts:read'],
      createdAt: now - 12 * DAY,
      expiresAt: now + 18 * DAY,
      lastUsedAt: null,
    },
  ]
}

export function sampleMembers(): Member[] {
  const m = (fields: Partial<Member> & Pick<Member, 'userId'>): Member => ({
    name: fields.userId,
    avatarUrl: null,
    role: 'member',
    active: true,
    isMe: false,
    ownedCount: 0,
    ...fields,
  })
  return [
    m({ userId: 'u-me', name: 'うめ', role: 'owner', isMe: true, email: 'ume@mihon.example', ownedCount: 4 }),
    m({ userId: 'u-haruka', name: 'はるか', role: 'admin', email: 'haruka@mihon.example', ownedCount: 2 }),
    m({ userId: 'u-mio', name: 'みお', email: 'mio@mihon.example', ownedCount: 3, namedShareCount: 2 }),
    m({ userId: 'u-souta', name: 'そうた', email: 'souta@mihon.example' }),
    m({ userId: 'u-x', name: null, email: 'new-person@mihon.example' }),
    m({ userId: 'u-guest', name: 'みほんの工房', role: 'guest', email: 'kobo@client.example' }),
  ]
}

/** 監査の記録の見本（架空の例）。 */
export function sampleAudit(): {
  id: string
  at: string
  action: string
  actor: { via: string; userId: string; name: string; credentialId: string | null; requestedBy: string | null }
  targetType: string
  targetId: string
  artifactId: string | null
  detail: unknown
}[] {
  const actor = (name: string, via = 'session') => ({
    via,
    userId: `u-${name}`,
    name,
    credentialId: via === 'session' ? null : 'k1',
    requestedBy: null,
  })
  return [
    {
      id: 'a3',
      at: '2026-11-28T08:12:00.000Z',
      action: 'org.settings.update',
      actor: actor('うめ'),
      targetType: 'org',
      targetId: 'org-1',
      artifactId: null,
      detail: { before: { publicLinks: true }, after: { publicLinks: false } },
    },
    {
      id: 'a2',
      at: '2026-11-27T15:40:00.000Z',
      action: 'share.create',
      actor: actor('はる', 'api_key'),
      targetType: 'share',
      targetId: 'sh-7f3a2c',
      artifactId: 'd-report',
      detail: { subjectType: 'user', role: 'viewer' },
    },
    {
      id: 'a1',
      at: '2026-11-27T10:05:00.000Z',
      action: 'invite.create',
      actor: actor('かい'),
      targetType: 'invitation',
      targetId: 'inv-91b0',
      artifactId: null,
      detail: { kind: 'org', role: 'member' },
    },
  ]
}

export async function installSettingsApi(
  page: Page,
  start: {
    admin?: boolean
    guest?: boolean
    keys?: Key[]
    members?: Member[]
    limits?: Record<string, unknown>
    billing?: Record<string, unknown>
    /** 組織の決まりで、エージェントを切る（TA-1 の知らせ）。 */
    agentsOff?: boolean
    /** つないだエージェントの一覧（既定は sampleGrants）。 */
    grants?: ReturnType<typeof sampleGrants>
  } = {},
) {
  const admin = start.admin ?? true
  const store = {
    keys: start.keys ?? sampleKeys(),
    grants: start.grants ?? sampleGrants(),
    members: start.members ?? sampleMembers(),
    sharing: true,
    /** 管理者の設定（TC-3）。外部共有は `sharing`。 */
    settings: {
      publicLinks: true,
      pages: true,
      agents: !start.agentsOff,
      invitePolicy: 'admins' as 'admins' | 'members',
      inviteDomains: [] as string[],
      reportContact: null as string | null,
    },
    /** 監査の記録（TC-3）。新しい順。中身は架空の例。 */
    audit: sampleAudit(),
    calls: [] as { method: string; path: string; body: unknown }[],
  }
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
  const org = () => ({
    org: { id: 'org-1', name: '見本の会社', kind: 'instance', externalSharingEnabled: store.sharing },
    settings: { externalSharing: store.sharing, ...store.settings, inviteDomainsBroken: false },
    role: admin ? 'owner' : 'member',
    canManage: admin,
  })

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
    store.calls.push({ method, path: url.pathname + url.search, body })
    const path = url.pathname

    // 左のメニューの「お知らせ」（T2b-1）。この偽の API に知らせは無い。
    if (path === '/api/notifications/count') return json(route, { unread: 0 })
    if (path === '/api/notifications' && method === 'GET') return json(route, { items: [], unread: 0 })
    // 通知メールの設定（TM-3）。手元と同じく、メールの無い配置（none）として答える（区切りは説明だけで、スイッチは出ない）。
    if (path === '/api/notifications/mail' && method === 'GET') {
      return json(route, {
        mail: 'none',
        hasEmail: true,
        locale: 'ja',
        all: true,
        categories: { mention: true, reply: true, comment: true, approval: true, question: true },
        undeliverable: false,
      })
    }
    // 画面の言語をメールの言語として伝える（TI-5。web/src/lib/mail-locale.ts）。受けるだけ。
    if (path === '/api/notifications/mail' && route.request().method() === 'PUT') return json(route, { ok: true })
    if (path === '/api/me') {
      return json(route, {
        user: { id: 'u-me', name: 'うめ', email: 'ume@mihon.example', avatarUrl: null },
        memberships: [],
      })
    }
    if (path === '/api/folders') return json(route, { orgId: 'org-1', items: [] })
    if (path === '/api/artifacts') return json(route, { items: [], nextCursor: null })
    if (path === '/api/api-keys' && method === 'GET') return json(route, { items: store.keys, limits: LIMITS })
    if (path === '/api/api-keys' && method === 'POST') {
      const item: Key = {
        id: `k${store.keys.length + 10}`,
        name: body.name,
        prefix: 'appk_Ab3Cd4',
        scopes: body.scopes,
        createdAt: now,
        expiresAt: now + body.expiresInDays * DAY,
        lastUsedAt: null,
        revokedAt: null,
        status: 'active',
      }
      store.keys = [item, ...store.keys]
      // 架空の値（本物の鍵ではない）。
      return json(route, { ...item, secret: 'appk_Ab3Cd4_EXAMPLE_ONLY_not_a_real_key_0000' }, 201)
    }
    const keyMatch = path.match(/^\/api\/api-keys\/(.+)$/)
    if (keyMatch && method === 'DELETE') {
      const found = store.keys.find((k) => k.id === keyMatch[1])
      if (found) {
        found.status = 'revoked'
        found.revokedAt = now
      }
      return json(route, { id: keyMatch[1], revoked: true })
    }
    if (path === '/api/oauth-grants' && method === 'GET') return json(route, { items: store.grants })
    const grantMatch = path.match(/^\/api\/oauth-grants\/(.+)$/)
    if (grantMatch && method === 'DELETE') {
      store.grants = store.grants.filter((g) => g.id !== grantMatch[1])
      return json(route, { revoked: 1 })
    }
    if (start.guest && path.startsWith('/api/org')) {
      return json(route, { error: 'role_insufficient', message: 'x' }, 403)
    }
    if (path === '/api/org' && method === 'GET') return json(route, org())
    if (path === '/api/org' && method === 'PATCH') {
      if (body.settings) {
        const { externalSharing, ...rest } = body.settings
        if (externalSharing !== undefined) store.sharing = externalSharing
        store.settings = { ...store.settings, ...rest }
        store.audit = [
          {
            id: `a${store.audit.length + 1}`,
            at: '2026-11-28T09:30:00.000Z',
            action: 'org.settings.update',
            actor: { via: 'session', userId: 'u-me', name: 'うめ', credentialId: null, requestedBy: null },
            targetType: 'org',
            targetId: 'org-1',
            artifactId: null,
            detail: { before: {}, after: body.settings },
          },
          ...store.audit,
        ]
      } else {
        store.sharing = body.externalSharingEnabled
      }
      return json(route, { org: org().org, settings: org().settings })
    }
    // 契約の要約（TK-3）。課金の無いサーバーは 404（画面はプランで上限が決まるときだけ聞く）。
    if (path === '/api/org/billing' && method === 'GET') {
      return start.billing ? json(route, start.billing) : json(route, { error: 'not_found', message: 'x' }, 404)
    }
    // 上限と使用量（TC-4 の口。TK-2 の使用量の画面）。既定はセルフホストの「上限なし」（画面に区切りは出ない）。
    if (path === '/api/org/limits' && method === 'GET') {
      const kinds = Object.fromEntries(
        ['doc', 'board', 'sheet', 'slides', 'page'].map((k) => [k, { create: true, publicLink: true }]),
      )
      const none = { used: 0, max: null, remaining: null }
      return json(
        route,
        start.limits ?? {
          orgId: 'org-1',
          source: 'none',
          plan: null,
          items: { artifacts: none, attachmentBytes: none, publicLinks: none, members: none },
          kinds,
          problems: [],
        },
      )
    }
    if (path === '/api/org/audit' && method === 'GET') {
      if (!admin) return json(route, { error: 'role_insufficient', message: 'x' }, 403)
      return json(route, { items: store.audit, next: null })
    }
    if (path === '/api/org/members' && method === 'GET') {
      const items = store.members.map((m) => {
        if (admin) return m
        const { email: _e, ownedCount: _o, namedShareCount: _n, ...rest } = m
        return rest
      })
      return json(route, { orgId: 'org-1', role: org().role, canManage: admin, items, truncated: false })
    }
    if (path === '/api/org/members' && method === 'POST') {
      const found = store.members.find((m) => m.userId === body.userId)
      if (!found) return json(route, { error: 'not_found', message: 'x' }, 404)
      const moved = body.role === 'guest' ? (found.ownedCount ?? 0) : 0
      found.role = body.role
      found.ownedCount = 0
      return json(route, { userId: found.userId, membership: { role: body.role, removed: false }, moved })
    }
    // 招待（TM-2）。招待中は無い。作ると、メールの無い配置の答え。
    if (path === '/api/org/invitations' && method === 'GET') return json(route, { items: [], accessNote: true })
    if (path === '/api/org/invitations' && method === 'POST') {
      const invitation = {
        id: 'inv-org-1',
        kind: 'org',
        email: String(body.email).trim().toLowerCase(),
        role: body.role ?? 'member',
        state: 'pending',
        invitedBy: { id: 'u-me', name: null },
        createdAt: '2026-11-28T00:00:00.000Z',
        expiresAt: '2026-12-12T00:00:00.000Z',
      }
      return json(
        route,
        { invitation, url: 'http://127.0.0.1/invite#example-token-shown-once', mail: 'off', accessNote: true },
        201,
      )
    }
    const memberMatch = path.match(/^\/api\/org\/members\/(.+)$/)
    if (memberMatch && method === 'DELETE') {
      const found = store.members.find((m) => m.userId === memberMatch[1])
      store.members = store.members.filter((m) => m.userId !== memberMatch[1])
      return json(route, {
        userId: memberMatch[1],
        membership: { role: found?.role ?? 'member', removed: true },
        moved: found?.ownedCount ?? 0,
      })
    }
    return json(route, { error: 'not_found', message: 'x' }, 404)
  })
  return store
}
