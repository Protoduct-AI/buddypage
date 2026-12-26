import { describe, expect, test } from 'bun:test'
import {
  IMMUTABLE_CACHE_CONTROL,
  PRODUCT,
  SESSION_COOKIE,
  buildCsp,
  buildHeadersFile,
  isApiErrorBody,
  serializeCsp,
} from '@app/shared'
import { Hono } from 'hono'
import { type LoginChecks, OPEN_API_PATHS, app, bearerToken, createApp, createLoginGate, requirePerson } from './app'
import { currentPerson } from './auth/person'
import { withDb } from './db/client'
import { LOGIN_PROVIDERS } from './db/schema'
import { API_KEY_PREFIX, looksLikeApiKey, verifyApiKey } from './lib/api-key'
import { requireSameOrigin } from './middleware/csrf'
import { securityHeaders } from './middleware/security-headers'
import { isCredentialRevocation, writeFreeze } from './middleware/write-freeze'
import type { AppEnv, Person, PersonResult } from './types'

// 入口の組み立てのテスト。本物のアプリ（app.ts）に、最小の束ねを渡して確かめる。
// D1 は「聞かれたら失敗する」にしてある: ここで確かめる道は、どれも D1 を読まないはず。

const ORIGIN = 'https://app.example.com'

function makeEnv(overrides: Record<string, unknown> = {}) {
  const assetCalls: string[] = []
  const session = {
    prepare: () => {
      throw new Error('no query expected in this test')
    },
    batch: () => {
      throw new Error('no query expected in this test')
    },
    getBookmark: () => null,
  }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    DB: { withSession: () => session },
    ASSETS: {
      fetch: async (req: Request) => {
        assetCalls.push(new URL(req.url).pathname)
        // workerd では、静的ファイルの応答のヘッダーは書き換えられない。ここでも同じにしておく
        // （書き換えようとして 500 になる不具合を、workerd の上のテストで見つけたため）。
        const res = new Response('<!doctype html><div id="root"></div>', { headers: { 'content-type': 'text/html' } })
        const immutable = () => {
          throw new TypeError("Can't modify immutable headers.")
        }
        Object.assign(res.headers, { set: immutable, append: immutable, delete: immutable })
        return res
      },
    },
    ...overrides,
  } as unknown as AppEnv['Bindings']
  return { env, assetCalls }
}

const call = (path: string, init: RequestInit = {}, env = makeEnv().env) => app.request(`${ORIGIN}${path}`, init, env)

describe('security headers (carried over from the upstream source)', () => {
  test('every response carries the CSP and the fixed headers — API, 404 and the page shell alike', async () => {
    for (const path of ['/api/health', '/api/nope', '/s/some-token', '/mcp']) {
      const res = await call(path)
      expect(res.headers.get('content-security-policy')).toBe(serializeCsp(buildCsp()))
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      // 公開リンクの道（/s/…）だけは no-referrer（印が URL の道にあるため。SPEC v03 9.1）。
      expect(res.headers.get('referrer-policy')).toBe(
        path.startsWith('/s/') ? 'no-referrer' : 'strict-origin-when-cross-origin',
      )
    }
  })
})

describe('open routes', () => {
  test('GET /api/health answers without login or database', async () => {
    const res = await call('/api/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  test('GET /api/config exposes the product name and login provider, and nothing secret', async () => {
    const res = await call('/api/config', {}, makeEnv({ SESSION_SECRET: 's3cret', OTHER_SECRET_KEY: 'sk_x' }).env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toEqual({ product: PRODUCT.name, loginProvider: 'access' })
    expect(JSON.stringify(body)).not.toContain('s3cret')
    expect(JSON.stringify(body)).not.toContain('sk_x')
  })

  // TO-1a: クラウド版の `/api/config` の足しは packages/cloud/src/app-config.test.ts へ移した。OSS 版の入口は、
  // クラウド版の設定のまま出しても、何も足さない（画面は、ログインの部品を読まない）。
  test('GET /api/config on the OSS entry adds nothing for the cloud login setting', async () => {
    const cloudValue = LOGIN_PROVIDERS.find((v) => v !== 'access') as string
    const publishableKey = `pk_test_${btoa('login.example.test$')}`
    const env = makeEnv({
      LOGIN_PROVIDER: cloudValue,
      [`${cloudValue.toUpperCase()}_PUBLISHABLE_KEY`]: publishableKey,
    }).env
    expect(await (await call('/api/config', {}, env)).json()).toEqual({
      product: PRODUCT.name,
      loginProvider: cloudValue,
    })
  })
})

describe('login gate — fails closed without provider configuration', () => {
  const gated = [
    '/api/me',
    '/api/artifacts',
    '/api/artifacts/a1',
    '/api/folders',
    '/api/trash',
    '/api/artifacts/a1/shares',
    '/api/shares/s1',
    '/api/artifacts/a1/room',
    '/api/artifacts/a1/versions',
    '/api/artifacts/a1/threads',
    '/api/artifacts/a1/events',
    '/api/api-keys',
    '/api/oauth-grants',
    '/api/org',
    '/api/approvals/x',
    '/api/unknown',
  ]

  test('without provider configuration, every gated /api route answers 503 with the { error, message, fix } body', async () => {
    for (const path of gated) {
      const res = await call(path)
      expect(res.status).toBe(503)
      const body = await res.json()
      expect(isApiErrorBody(body)).toBe(true)
      expect((body as { error: string }).error).toBe('login_unavailable')
    }
  })

  test('same-origin writes still need provider configuration, for every method', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call('/api/artifacts', { method, headers: { Origin: ORIGIN } })).status).toBe(503)
      expect((await call('/api/admin/artifacts/a1/room/repair', { method, headers: { Origin: ORIGIN } })).status).toBe(
        503,
      )
    }
  })

  test('a Bearer token or a session cookie does not get past it', async () => {
    expect((await call('/api/artifacts', { headers: { Authorization: 'Bearer anything' } })).status).toBe(503)
    expect((await call('/api/artifacts', { headers: { cookie: `${SESSION_COOKIE}=anything` } })).status).toBe(503)
  })
})

// ---------------------------------------------------------------------------------------------
// ログインの門を、すり抜ける道が無いこと（コードレビュー 1回目の R1）。
//
// 知っている道を並べて確かめるだけでは、あとの作業が足した道を見張れない。そこで、アプリに付いている
// 経路を全部なめて、「門より前にある経路は、許した一覧だけ」を確かめる。
// ---------------------------------------------------------------------------------------------

type RouteEntry = { method: string; path: string; handler: unknown }

/** 門より前に付いている経路のうち、許した一覧に無いもの（問題の説明の並び）。 */
function preGateProblems(target: { routes: RouteEntry[] }): string[] {
  const routes = target.routes
  const gates = routes.map((r, i) => (r.handler === requirePerson ? i : -1)).filter((i) => i >= 0)
  if (gates.length !== 1) return [`the login gate must be mounted exactly once (found ${gates.length})`]
  if (routes[gates[0]].path !== '/api/*') return [`the login gate must cover /api/* (found ${routes[gates[0]].path})`]

  const guards = new Set<unknown>([writeFreeze, requireSameOrigin, withDb])
  const guarded = ['/api/*', '/oauth/*', '/s/*']
  const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`)
  const problems: string[] = []
  for (const route of routes.slice(0, gates[0])) {
    const at = `${route.method} ${route.path}`
    // 守りのミドルウェア（安全のヘッダー、書き込み止め、CSRF、D1）。
    if (route.handler === securityHeaders && route.path === '/*') continue
    if (guards.has(route.handler) && guarded.includes(route.path)) continue
    // ログインも D1 も要らない API は、この2つだけ。
    if ((OPEN_API_PATHS as readonly string[]).includes(route.path) && route.method === 'GET') continue
    // `/api` の外の差し込み口（公開リンク、OAuth の人が開く道、メールの止めるリンク（TM-1。印で確かめる）、
    // 課金の外からの知らせ（TK-3。署名で確かめる））。
    if (
      under(route.path, '/s') ||
      under(route.path, '/oauth') ||
      under(route.path, '/mail') ||
      under(route.path, '/billing')
    ) {
      // 差し込み口の中に `/api/…` と書いても `/s/api/…` になるだけで、API の道にはならない。
      // 書き間違いなので、ここで知らせる（API は routes/*.ts か oauth/grants.ts に足す）。
      if (
        under(route.path, '/s/api') ||
        under(route.path, '/oauth/api') ||
        under(route.path, '/mail/api') ||
        under(route.path, '/billing/api')
      ) {
        problems.push(`${at}: a slot mounted before the login gate cannot serve /api paths`)
      }
      continue
    }
    problems.push(`${at}: mounted before the login gate but not on the allow-list`)
  }
  // 逆向きにも見る: `/api` の下の経路は、許した2つを除いて、全部が門より後ろ。
  routes.forEach((route, i) => {
    if (!under(route.path, '/api') || guards.has(route.handler) || route.handler === requirePerson) return
    if ((OPEN_API_PATHS as readonly string[]).includes(route.path)) return
    if (i < gates[0] && !problems.some((p) => p.startsWith(`${route.method} ${route.path}:`))) {
      problems.push(`${route.method} ${route.path}: an /api route sits before the login gate`)
    }
  })
  return problems
}

describe('login gate — nothing can be mounted around it (review R1)', () => {
  const leak = () => {
    const slot = new Hono<AppEnv>()
    slot.all('/api/leak', (c) => c.json({ leaked: true }))
    slot.all('/open', (c) => c.json({ db: c.get('db') !== undefined }))
    slot.all('/token', (c) => c.json({ leaked: true }))
    return slot
  }

  test('the real app: every route in front of the gate is on the allow-list', () => {
    expect(preGateProblems(app)).toEqual([])
  })

  test('the gate is mounted once, on /api/*, and the only open /api paths are health and config', () => {
    expect(app.routes.filter((r) => r.handler === requirePerson).map((r) => r.path)).toEqual(['/api/*'])
    expect(OPEN_API_PATHS).toEqual(['/api/health', '/api/config'])
    const gate = app.routes.findIndex((r) => r.handler === requirePerson)
    const openApi = app.routes
      .slice(0, gate)
      .filter((r) => r.path.startsWith('/api/') && r.path !== '/api/*')
      .map((r) => `${r.method} ${r.path}`)
    expect(openApi).toEqual(['GET /api/health', 'GET /api/config'])
  })

  test('write freeze, CSRF guard and D1 are mounted on /api, /oauth and /s before any slot', () => {
    const firstSlot = app.routes.findIndex((r) => r.path === '/oauth/token')
    for (const path of ['/api/*', '/oauth/*', '/s/*']) {
      for (const guard of [writeFreeze, requireSameOrigin, withDb]) {
        const at = app.routes.findIndex((r) => r.handler === guard && r.path === path)
        expect(at).toBeGreaterThanOrEqual(0)
        expect(at).toBeLessThan(firstSlot)
      }
    }
  })

  // 見張りそのものの確かめ: 前の作り（差し込み口を `/` に付ける）だと、差し込み口に `/api/…` を1つ足すだけで、
  // ログインなしで通る道ができた。その形を作って、見張りが見つけることを確かめる。
  test('the check catches the old shape: a slot mounted at "/" that adds an /api route', async () => {
    const old = new Hono<AppEnv>()
    old.use('*', securityHeaders)
    old.use('/api/*', writeFreeze)
    old.use('/api/*', requireSameOrigin)
    old.use('/api/*', withDb)
    old.route('/', leak())
    old.use('/api/*', requirePerson)
    expect(preGateProblems(old)).toContain('ALL /api/leak: mounted before the login gate but not on the allow-list')
    // 見張りが言うとおり、本当にログインなしで通る。
    const res = await old.request(`${ORIGIN}/api/leak`, {}, makeEnv().env)
    expect(res.status).toBe(200)
  })

  test('the check also catches an app with no gate, two gates, or a gate on the wrong path', () => {
    const none = new Hono<AppEnv>()
    none.get('/api/x', (c) => c.text('x'))
    expect(preGateProblems(none)[0]).toContain('exactly once')
    const wrong = new Hono<AppEnv>()
    wrong.use('/api/private/*', requirePerson)
    expect(preGateProblems(wrong)[0]).toContain('must cover /api/*')
  })

  // いまの作り: 差し込み口は `/s` と `/oauth` の下に固定してある。中に `/api/…` を足しても、API の道にはならない。
  test('with the fixed prefixes, an /api route added inside a slot does not become an /api route', async () => {
    const built = createApp({ publicLinks: leak(), oauthPages: leak() })
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await built.request(`${ORIGIN}/api/leak`, { method, headers: { Origin: ORIGIN } }, makeEnv().env)
      expect(res.status).toBe(503)
      expect(await res.text()).not.toContain('leaked')
    }
    expect(built.routes.some((r) => r.path === '/api/leak')).toBe(false)
    expect(
      built.routes
        .filter((r) => r.path.endsWith('/api/leak'))
        .map((r) => r.path)
        .sort(),
    ).toEqual(['/oauth/api/leak', '/s/api/leak'])
    // 見張りは、書き間違いとして知らせる（`/s/api/…` は、API の道ではない）。
    expect(preGateProblems(built)).toEqual([
      'ALL /oauth/api/leak: a slot mounted before the login gate cannot serve /api paths',
      'ALL /s/api/leak: a slot mounted before the login gate cannot serve /api paths',
    ])
  })

  test('routes added inside the slots still get the guards: CSRF, write freeze, D1 and security headers', async () => {
    const built = createApp({ publicLinks: leak(), oauthPages: leak() })
    const cookie = `${SESSION_COOKIE}=signed`
    for (const path of ['/s/open', '/oauth/open']) {
      const ok = await built.request(`${ORIGIN}${path}`, {}, makeEnv().env)
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ db: true })
      expect(ok.headers.get('content-security-policy')).toBe(serializeCsp(buildCsp()))
      const foreign = await built.request(
        `${ORIGIN}${path}`,
        { method: 'POST', headers: { cookie, Origin: 'https://evil.example' } },
        makeEnv().env,
      )
      expect(foreign.status).toBe(403)
      const frozen = await built.request(`${ORIGIN}${path}`, { method: 'POST' }, makeEnv({ WRITE_FREEZE: '1' }).env)
      expect(frozen.status).toBe(503)
      expect(frozen.headers.get('retry-after')).toBe('300')
    }
  })

  test('the OAuth pages slot cannot answer the machine endpoints, whatever it mounts', async () => {
    const built = createApp({ publicLinks: leak(), oauthPages: leak() })
    const res = await built.request(
      `${ORIGIN}/oauth/token`,
      { method: 'POST', headers: { Origin: ORIGIN } },
      makeEnv().env,
    )
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('leaked')
  })
})

describe('requirePerson', () => {
  test('503 when the provider configuration is missing', async () => {
    const gate = new Hono<AppEnv>()
    gate.use('*', requirePerson)
    gate.get('/x', (c) => c.json({ person: c.get('person') }))
    const res = await gate.request('/x')
    expect(res.status).toBe(503)
  })

  test('route modules read c.get("person"); tests inject one with a tiny middleware', async () => {
    const routes = new Hono<AppEnv>()
    routes.use('*', async (c, next) => {
      c.set('person', { via: 'session', userId: 'u-1', loginProvider: 'access' })
      await next()
    })
    routes.get('/x', (c) => c.json(c.get('person')))
    expect(await (await routes.request('/x')).json()).toEqual({
      via: 'session',
      userId: 'u-1',
      loginProvider: 'access',
    })
  })
})

// ログインの門の順（SPEC 10.2 の冒頭）: (1) Bearer が API キーの形なら lib/api-key.ts、(2) それ以外は auth/person.ts。
describe('login gate — order of the two checks', () => {
  const KEY = `${API_KEY_PREFIX}abc123`
  const sessionPerson: Person = { via: 'session', userId: 'u-session', loginProvider: 'access' }
  const keyPerson: Person = { via: 'api_key', userId: 'u-key', scopes: ['artifacts:read'], credentialId: 'key-1' }

  /** 門に、差し替えた確かめを入れる。どちらが何回呼ばれたかを数える。 */
  function gateWith(over: Partial<LoginChecks>) {
    const calls = { key: [] as string[], session: 0 }
    const checks: LoginChecks = {
      looksLikeApiKey,
      verifyApiKey: async (c, token) => {
        calls.key.push(token)
        return (over.verifyApiKey ?? verifyApiKey)(c, token)
      },
      currentPerson: async (c) => {
        calls.session++
        return (over.currentPerson ?? currentPerson)(c)
      },
    }
    const gated = new Hono<AppEnv>()
    gated.use('*', createLoginGate(checks))
    gated.all('/x', (c) => c.json(c.get('person')))
    return { gated, calls }
  }
  const sessionPasses = async (): Promise<PersonResult> => ({ ok: true, person: sessionPerson })

  test('a first-time person during the write freeze gets 503 with the maintenance body (SPEC v03 6.1)', async () => {
    const { gated } = gateWith({
      verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }),
      currentPerson: async () => ({ ok: false, reason: 'maintenance' }),
    })
    const res = await gated.request('/x')
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('300')
    const body = (await res.json()) as { error: string; message: string; fix: string }
    expect(body.error).toBe('maintenance')
    expect(body.fix).toContain('after the maintenance')
  })

  test('a person the signup gate did not admit gets 403 signup_closed (TK-7), the same body every time', async () => {
    const { gated } = gateWith({
      verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }),
      currentPerson: async () => ({ ok: false, reason: 'not_admitted' }),
    })
    const res = await gated.request('/x')
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: string; message: string; fix: string }
    expect(body.error).toBe('signup_closed')
    expect(body.message).toBe('Sign-ups are by invitation only right now.')
    expect(await (await gated.request('/x')).json()).toEqual(body)
  })

  test('too many new sign-ups from one network gets 429 signup_limited with Retry-After (TU-6)', async () => {
    const { gated } = gateWith({
      verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }),
      currentPerson: async () => ({ ok: false, reason: 'signup_limited' }),
    })
    const res = await gated.request('/x')
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('3600')
    const body = (await res.json()) as { error: string; message: string; fix: string }
    expect(body.error).toBe('signup_limited')
    expect(body.message).toContain('from your network')
    expect(body.fix).toContain('Wait about an hour')
  })

  test('a key-shaped Bearer goes to the API-key check only; the session check is never called', async () => {
    const { gated, calls } = gateWith({
      verifyApiKey: async () => ({ ok: true, person: keyPerson }),
      currentPerson: sessionPasses,
    })
    const res = await gated.request('/x', { headers: { Authorization: `Bearer ${KEY}` } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(keyPerson)
    expect(calls).toEqual({ key: [KEY], session: 0 })
  })

  test('no Bearer → the session check; the API-key check is never called', async () => {
    const { gated, calls } = gateWith({ currentPerson: sessionPasses })
    const res = await gated.request('/x')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(sessionPerson)
    expect(calls).toEqual({ key: [], session: 1 })
  })

  test('a Bearer that is not key-shaped goes to the session check, not the API-key check', async () => {
    const { gated, calls } = gateWith({ currentPerson: async () => ({ ok: false, reason: 'anonymous' }) })
    const res = await gated.request('/x', { headers: { Authorization: 'Bearer some-other-token' } })
    expect(res.status).toBe(401)
    expect(calls).toEqual({ key: [], session: 1 })
  })

  // 大事な決まり: 形が API キーなのに「通さない」が返ったら、そこで断って終わる。
  // セッションの確かめが「通す」と言う状態（Cookie つき）でも、(2) に落ちて通る道が無い。
  test('key-shaped + rejected key (401) → refused; no fall-through even though the session check would pass', async () => {
    const { gated, calls } = gateWith({
      verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }),
      currentPerson: sessionPasses,
    })
    const res = await gated.request('/x', {
      headers: { Authorization: `Bearer ${KEY}`, cookie: `${SESSION_COOKIE}=valid` },
    })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: string }).error).toBe('unauthorized')
    expect(calls).toEqual({ key: [KEY], session: 0 })
  })

  test('key-shaped + key check unavailable (503) → refused; no fall-through either', async () => {
    const { gated, calls } = gateWith({
      verifyApiKey: async () => ({ ok: false, reason: 'unavailable', detail: 'd1_down' }),
      currentPerson: sessionPasses,
    })
    const res = await gated.request('/x', {
      headers: { Authorization: `Bearer ${KEY}`, cookie: `${SESSION_COOKIE}=valid` },
    })
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: string }).error).toBe('login_unavailable')
    expect(calls).toEqual({ key: [KEY], session: 0 })
  })

  test('with the real T1-1 slots: a key-shaped Bearer is refused and the session check is not consulted', async () => {
    const { gated, calls } = gateWith({ currentPerson: sessionPasses })
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await gated.request('/x', { method, headers: { Authorization: `Bearer ${KEY}` } })
      expect(res.status).toBe(503)
    }
    expect(calls.session).toBe(0)
    expect(calls.key.length).toBe(3)
  })

  test('the refusal body never echoes the key', async () => {
    const { gated } = gateWith({ verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }) })
    const res = await gated.request('/x', { headers: { Authorization: `Bearer ${KEY}` } })
    expect(await res.text()).not.toContain(KEY)
  })

  test('the real app: a key-shaped Bearer on any /api route is refused (with or without a cookie)', async () => {
    for (const path of ['/api/me', '/api/artifacts', '/api/api-keys', '/api/unknown']) {
      for (const headers of [
        { Authorization: `Bearer ${KEY}` },
        { Authorization: `Bearer ${KEY}`, cookie: `${SESSION_COOKIE}=x` },
      ]) {
        const res = await call(path, { headers })
        expect(res.status).toBe(503)
      }
    }
  })
})

describe('API-key slot and Bearer parsing', () => {
  const ctx = (authorization?: string) => {
    const probe = new Hono<AppEnv>()
    probe.get('/x', (c) => c.json({ token: bearerToken(c) }))
    return probe.request('/x', authorization === undefined ? {} : { headers: { Authorization: authorization } })
  }
  const tokenOf = async (authorization?: string) =>
    ((await (await ctx(authorization)).json()) as { token: string | null }).token

  test('bearerToken reads the token, case-insensitively on the scheme, and nothing else', async () => {
    expect(await tokenOf('Bearer abc')).toBe('abc')
    expect(await tokenOf('bearer abc')).toBe('abc')
    expect(await tokenOf('Bearer   abc')).toBe('abc')
    expect(await tokenOf()).toBeNull()
    expect(await tokenOf('Basic abc')).toBeNull()
    expect(await tokenOf('Bearer')).toBeNull()
    expect(await tokenOf('Bearer a b')).toBeNull()
  })

  test('looksLikeApiKey is a shape check on the prefix only', () => {
    expect(looksLikeApiKey(`${API_KEY_PREFIX}anything`)).toBe(true)
    expect(looksLikeApiKey(API_KEY_PREFIX)).toBe(true)
    expect(looksLikeApiKey('anything')).toBe(false)
    expect(looksLikeApiKey(` ${API_KEY_PREFIX}x`)).toBe(false)
    expect(looksLikeApiKey(API_KEY_PREFIX.toUpperCase())).toBe(false)
  })

  test('the T1-1 verifyApiKey always refuses', async () => {
    for (const token of [`${API_KEY_PREFIX}x`, `${API_KEY_PREFIX}${'a'.repeat(43)}`, '']) {
      const result = await verifyApiKey({} as never, token)
      expect(result.ok).toBe(false)
    }
  })
})

describe('CSRF guard on every worker-handled path', () => {
  const cookie = `${SESSION_COOKIE}=signed`

  test('cookie + unsafe method + foreign Origin → 403, before login or database are consulted', async () => {
    for (const path of ['/api/artifacts', '/oauth/authorize', '/s/tok']) {
      const res = await call(path, { method: 'POST', headers: { cookie, Origin: 'https://evil.example' } })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'csrf', message: expect.any(String), fix: expect.any(String) })
    }
  })

  test('cookie + unsafe method + no Origin and no Sec-Fetch-Site → 403 (fail closed)', async () => {
    expect((await call('/api/artifacts', { method: 'POST', headers: { cookie } })).status).toBe(403)
  })

  test('same Origin passes the guard (and then meets the login gate)', async () => {
    const res = await call('/api/artifacts', { method: 'POST', headers: { cookie, Origin: ORIGIN } })
    expect(res.status).toBe(503)
  })

  test('the origin comes from PUBLIC_ORIGIN, never from the Host header', async () => {
    const res = await app.request(
      'https://evil.example/api/artifacts',
      { method: 'POST', headers: { cookie, Origin: 'https://evil.example', Host: 'evil.example' } },
      makeEnv().env,
    )
    expect(res.status).toBe(403)
  })
})

describe('write freeze', () => {
  const frozen = () => makeEnv({ WRITE_FREEZE: '1' }).env

  test('WRITE_FREEZE=1 → unsafe requests get 503 + Retry-After; reads pass', async () => {
    const res = await call('/api/artifacts', { method: 'POST' }, frozen())
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('300')
    expect(((await res.json()) as { error: string }).error).toBe('maintenance')
    expect((await call('/api/health', {}, frozen())).status).toBe(200)
  })

  test('it also covers the OAuth and public-link paths', async () => {
    expect((await call('/oauth/authorize', { method: 'POST' }, frozen())).status).toBe(503)
    expect((await call('/s/tok', { method: 'POST' }, frozen())).status).toBe(503)
  })

  test('only credential revocations pass while frozen (SPEC v03 6.1)', async () => {
    expect(isCredentialRevocation('DELETE', '/api/api-keys/k1')).toBe(true)
    expect(isCredentialRevocation('DELETE', '/api/oauth-grants')).toBe(true)
    expect(isCredentialRevocation('DELETE', '/api/oauth-grants/g1')).toBe(true)
    for (const [method, path] of [
      ['POST', '/api/api-keys'],
      ['POST', '/api/api-keys/k1'],
      ['DELETE', '/api/api-keys'],
      ['DELETE', '/api/api-keys/k1/extra'],
      ['DELETE', '/api/artifacts/a1'],
      ['DELETE', '/api/shares/s1'],
      ['DELETE', '/api/oauth-grants/g1/x'],
    ] as const) {
      expect([method, path, isCredentialRevocation(method, path)]).toEqual([method, path, false])
    }
    expect((await call('/api/artifacts/a1', { method: 'DELETE' }, frozen())).status).toBe(503)
  })

  test('a public link path that falls through to the page shell gets no-referrer (static asset headers are copied first)', async () => {
    const res = await call('/s/some-token')
    expect(res.status).toBe(200)
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('unset or 0 → no effect', async () => {
    expect((await call('/api/health', { method: 'GET' }, makeEnv({ WRITE_FREEZE: '0' }).env)).status).toBe(200)
  })
})

describe('paths the app itself does not serve', () => {
  test('/mcp and the machine OAuth endpoints are JSON 404s here: the app never calls the MCP handler', async () => {
    for (const path of [
      '/mcp',
      '/mcp/x',
      '/.well-known/oauth-authorization-server',
      '/oauth/token',
      '/oauth/register',
      '/oauth/revoke',
    ]) {
      const { env, assetCalls } = makeEnv()
      const res = await call(path, { method: 'POST', headers: { Origin: ORIGIN } }, env)
      expect(res.status).toBe(404)
      expect(isApiErrorBody(await res.json())).toBe(true)
      expect(assetCalls).toEqual([])
    }
  })

  test('/s/* and /oauth/authorize fall through to the page shell until their task answers them', async () => {
    // /oauth/authorize は T1-8a1 が答える（同意の画面。src/oauth/routes.test.ts）。
    // 静的ファイルの層は殻を返さない（not_found_handling が "none"）ので、殻は `/` から取る。
    for (const path of ['/s/some-token']) {
      const { env, assetCalls } = makeEnv()
      const res = await call(path, {}, env)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('id="root"')
      expect(assetCalls).toEqual(['/'])
    }
  })

  test('app paths that are not static files get the page shell from / (GET and HEAD)', async () => {
    for (const path of ['/d/some-id', '/b/some-id', '/trash', '/settings', '/approvals/x', '/no/such/page']) {
      const { env, assetCalls } = makeEnv()
      const res = await call(path, {}, env)
      expect([path, res.status]).toEqual([path, 200])
      expect(await res.text()).toContain('id="root"')
      expect(assetCalls).toEqual(['/'])
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    }
    const { env, assetCalls } = makeEnv()
    expect((await call('/trash', { method: 'HEAD' }, env)).status).toBe(200)
    expect(assetCalls).toEqual(['/'])
  })

  test('an /api path never falls through to the page shell', async () => {
    const { env, assetCalls } = makeEnv()
    await call('/api/does-not-exist', {}, env)
    expect(assetCalls).toEqual([])
  })
})

// 直しの一覧の 63: 無い書体の道に、画面の殻（SPA の index.html）を長いキャッシュつきで返さない。
describe('fix 63: /fonts/* answers only real font files', () => {
  const FONT = '/fonts/v1/inter/inter-latin-wght-normal.woff2'
  const REAL_ASSET = '/assets/index-REAL.js'
  /** 本物の静的ファイルの束ねに近い偽物: 有る書体はその中身、無い道は SPA の殻（200 の HTML）。 */
  function fontAssets() {
    const seen: { path: string; method: string; ifNoneMatch: string | null; range: string | null }[] = []
    const { env } = makeEnv({
      ASSETS: {
        fetch: async (req: Request) => {
          const path = new URL(req.url).pathname
          seen.push({
            path,
            method: req.method,
            ifNoneMatch: req.headers.get('if-none-match'),
            range: req.headers.get('range'),
          })
          const res =
            path === FONT || path === '/fonts/v1/fonts.css' || path === REAL_ASSET
              ? new Response(req.method === 'HEAD' ? null : 'font-bytes', {
                  headers: {
                    'content-type': path.endsWith('.css')
                      ? 'text/css'
                      : path.endsWith('.js')
                        ? 'text/javascript'
                        : 'font/woff2',
                    etag: '"f1"',
                  },
                })
              : new Response('<!doctype html><div id="root"></div>', {
                  headers: { 'content-type': 'text/html; charset=utf-8', etag: '"shell"' },
                })
          const immutable = () => {
            throw new TypeError("Can't modify immutable headers.")
          }
          Object.assign(res.headers, { set: immutable, append: immutable, delete: immutable })
          return res
        },
      },
    })
    return { env, seen }
  }

  test('a real font (and fonts.css) comes back with the long cache', async () => {
    const { env } = fontAssets()
    for (const path of [FONT, '/fonts/v1/fonts.css']) {
      const res = await call(path, {}, env)
      expect([path, res.status]).toEqual([path, 200])
      expect(res.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
      expect(await res.text()).toBe('font-bytes')
      // 安全のヘッダーも付く。
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    }
    const head = await call(FONT, { method: 'HEAD' }, env)
    expect(head.status).toBe(200)
  })

  test('a missing font path is a 404 that is not cached, never the page shell', async () => {
    const { env } = fontAssets()
    for (const path of ['/fonts/v1/inter/missing.woff2', '/fonts/v0/old.woff2', '/fonts/']) {
      const res = await call(path, {}, env)
      expect([path, res.status]).toEqual([path, 404])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.text()).not.toContain('id="root"')
    }
  })

  test('conditional and range headers are dropped before asking the static files (no 304 for a missing path)', async () => {
    const { env, seen } = fontAssets()
    await call('/fonts/v1/inter/missing.woff2', { headers: { 'If-None-Match': '"shell"', Range: 'bytes=0-1' } }, env)
    expect(seen).toEqual([{ path: '/fonts/v1/inter/missing.woff2', method: 'GET', ifNoneMatch: null, range: null }])
  })

  test('other methods on /fonts/* are a plain 404 and never reach the static files', async () => {
    const { env, seen } = fontAssets()
    const res = await call(FONT, { method: 'POST', headers: { Origin: ORIGIN } }, env)
    expect(res.status).toBe(404)
    expect(seen).toEqual([])
  })

  // SPEC v04 10.2a の表の2: 無い /assets/… も、画面の殻を長いキャッシュつきで返さない。本物の配置では、有る
  // ファイルは静的ファイルの層が返し（Worker は動かない）、無いファイルだけがここに来る。ここに来ても、有る
  // ファイルは同じく長いキャッシュで返す（設定を誤っても壊れない）。
  test('a missing /assets/ file is a 404 that is not cached, never the page shell; a real one keeps the long cache', async () => {
    const { env, seen } = fontAssets()
    for (const path of ['/assets/index-OLDHASH.js', '/assets/missing.css', '/assets/']) {
      const res = await call(path, { headers: { 'If-None-Match': '"shell"' } }, env)
      expect([path, res.status]).toEqual([path, 404])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.text()).not.toContain('id="root"')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    }
    expect(seen.every((x) => x.ifNoneMatch === null && x.path.startsWith('/assets/'))).toBe(true)
    const real = await call(REAL_ASSET, {}, env)
    expect(real.status).toBe(200)
    expect(real.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
    const post = await call('/assets/index-OLDHASH.js', { method: 'POST', headers: { Origin: ORIGIN } }, env)
    expect(post.status).toBe(404)
  })

  test('the _headers file keeps the same long cache for /fonts/* and /assets/*', () => {
    const file = buildHeadersFile()
    expect(file).toContain(`/fonts/*\n  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`)
    expect(file).toContain(`/assets/*\n  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`)
  })
})
