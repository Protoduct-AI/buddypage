import { afterEach, beforeAll, expect, spyOn, test } from 'bun:test'
import { SESSION_COOKIE } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  APP_ORIGIN,
  type SigningKey,
  accessClaims,
  accessEnv,
  makeSigningKey,
  nowSecs,
} from '../../test/workerd/auth-keys'
import { app, bearerToken, requirePerson } from '../app'
import { LOGIN_PROVIDERS, orgMembers, users } from '../db/schema'
import { auth } from '../routes/auth'
import { makeD1, makeEnv } from '../test/api-key-kit'
import { makeDb, makeKv } from '../test/harness'
import type { AppEnv } from '../types'
import type { LoginEnv } from './config'
import { currentPerson } from './person'
import { bearerOf } from './request'

let accessKey: SigningKey
let otherKey: SigningKey
let accessEnvNumber = 0
beforeAll(() => {
  accessKey = makeSigningKey()
  otherKey = makeSigningKey('other-key')
})

const restorers: Array<() => void> = []
afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
})

function accessFixture(response = () => Response.json({ keys: [accessKey.jwk] })) {
  const team = `person-fixture-${++accessEnvNumber}.cloudflareaccess.com`
  const issuer = `https://${team}`
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async (resource) => {
    expect(String(resource)).toBe(`${issuer}/cdn-cgi/access/certs`)
    return response()
  })
  restorers.push(() => fetcher.mockRestore())
  return {
    env: { ...accessEnv, ACCESS_TEAM_DOMAIN: team },
    token: (claims: Record<string, unknown> = {}) => accessKey.sign(accessClaims({ iss: issuer, ...claims })),
    fetcher,
  }
}

function localApp(settings: LoginEnv) {
  const db = makeDb()
  const sessions = makeKv()
  const env = { ...settings, SESSIONS: sessions } as unknown as AppEnv['Bindings']
  const gated = new Hono<AppEnv>()
  gated.use('*', async (c, next) => {
    c.set('db', db)
    await next()
  })
  gated.use('/api/*', requirePerson)
  gated.get('/api/person', (c) => c.json(c.get('person')))
  gated.route('/api', auth)
  return {
    db,
    sessions,
    call: (path: string, headers?: HeadersInit) => gated.request(`${APP_ORIGIN}${path}`, { headers }, env),
  }
}

const accessHeader = (token: string) => ({ 'Cf-Access-Jwt-Assertion': token })
const cookie = (name: string, token: string) => ({ Cookie: `${name}=${token}` })

test('Access header and cookie both give the gate a session person; no legacy session is created', async () => {
  const fixture = accessFixture()
  const local = localApp(fixture.env)
  const token = fixture.token()
  const res = await local.call('/api/person', accessHeader(token))
  expect(res.status).toBe(200)
  const person = await res.json()
  expect(person).toEqual({ via: 'session', userId: expect.any(String), loginProvider: 'access' })
  const again = await local.call('/api/person', cookie('CF_Authorization', token))
  expect(await again.json()).toEqual(person)
  expect(again.headers.has('set-cookie')).toBe(false)
  expect(local.sessions.store.size).toBe(0)
  expect(fixture.fetcher).toHaveBeenCalledTimes(1)
})

test('the verified Access identity alone decides the user and membership; return-to inputs do not redirect', async () => {
  const fixture = accessFixture()
  const local = localApp(fixture.env)
  const path = '/api/me?next=https%3A%2F%2Felsewhere.example.test'
  const res = await local.call(path, accessHeader(fixture.token({ name: 'Fixture owner' })))
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.has('location')).toBe(false)
  expect(await res.json()).toEqual({
    user: {
      id: expect.any(String),
      loginProvider: 'access',
      email: 'owner@example.test',
      name: 'Fixture owner',
      avatarUrl: null,
      // 名前を渡すログイン（Access の印に名前がある）: 画面からは変えない（TV-2）。
      nameEditable: false,
    },
    memberships: [
      {
        orgId: expect.any(String),
        orgKind: 'instance',
        orgName: expect.any(String),
        role: 'owner',
        externalSharingEnabled: true,
      },
    ],
    preferences: { toolbarLabels: false, listPreviews: true },
    // 今の組織（TK-1b）: セルフホストは組織が1つで、切り替えの経路は閉じている。
    orgs: [{ id: expect.any(String), name: expect.any(String), kind: 'instance', role: 'owner' }],
    currentOrgId: expect.any(String),
    teams: false,
    // 今の組織でページを作れるか（TP-4 × TC-3）。
    pagesEnabled: true,
  })
})

test('Access requires a valid assertion on every request and never falls back from a rejected header to a cookie', async () => {
  const fixture = accessFixture()
  const local = localApp(fixture.env)
  expect((await local.call('/api/me', accessHeader(fixture.token()))).status).toBe(200)
  const token = fixture.token()
  const validCookie = cookie('CF_Authorization', token)
  for (const headers of [
    {},
    { ...validCookie, ...accessHeader('broken') },
    { ...validCookie, Authorization: 'Bearer bad' },
    { ...validCookie, Authorization: 'Basic something' },
    { ...validCookie, ...accessHeader(fixture.token({ exp: nowSecs() - 1 })) },
  ]) {
    const res = await local.call('/api/me', new Headers(headers as Record<string, string>))
    expect(res.status).toBe(401)
    expect(res.headers.has('set-cookie')).toBe(false)
  }
  expect(await local.db.select().from(users)).toHaveLength(1)
  expect(await local.db.select().from(orgMembers)).toHaveLength(1)
  expect((await local.call('/api/me', validCookie)).status).toBe(200)
})

/** 本体の外のログイン（クラウド版）の値。本体は、差し込み口が無いと、この値を知らない（slots.ts）。 */
const CLOUD_PROVIDER = LOGIN_PROVIDERS.find((value) => value !== 'access') as string

/** ほかのログインの形のセッションのトークン（本体は確かめ方を持たない。Access の鍵でも署名しない）。 */
const foreignSessionToken = () =>
  otherKey.sign({ iss: 'https://login.example.test', sub: 'user_fixture', azp: APP_ORIGIN, exp: nowSecs() + 60 })

// TO-1a: クラウド版のログインは本体の外へ移した。本体だけ（OSS 版の入口）で確かめる分。両方の配置で確かめる分は
// packages/cloud/src/auth/person.test.ts（元の全部）。
test('the Access deployment ignores another login provider’s credentials and the old KV session cookie', async () => {
  const fixture = accessFixture()
  const local = localApp({ ...fixture.env, LOGIN_PROVIDER: 'access' })
  const token = foreignSessionToken()
  expect((await local.call('/api/me', cookie('__session', token))).status).toBe(401)
  expect((await local.call('/api/me', { Authorization: `Bearer ${token}` })).status).toBe(401)
  expect((await local.call('/api/me', cookie(SESSION_COOKIE, token))).status).toBe(401)
  expect(await local.db.select().from(users)).toHaveLength(0)
  expect(fixture.fetcher).not.toHaveBeenCalled()
})

// 配置の取り違え（SPEC v08 の X2。OSS 版の入口に、クラウド版の設定のまま出した）: 誰も通さない。外へ鍵を取りに行かない。
test('the OSS entry with the cloud login setting lets nobody in, even with Access credentials or a session token', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {})
  restorers.push(() => warning.mockRestore())
  const fixture = accessFixture()
  const misplaced = localApp({ ...fixture.env, LOGIN_PROVIDER: CLOUD_PROVIDER })
  const token = foreignSessionToken()
  for (const headers of [
    {},
    accessHeader(fixture.token()),
    cookie('CF_Authorization', fixture.token()),
    cookie('__session', token),
    { Authorization: `Bearer ${token}` },
  ]) {
    const res = await misplaced.call('/api/me', headers)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'login_unavailable' })
  }
  expect(await misplaced.db.select().from(users)).toHaveLength(0)
  expect(fixture.fetcher).not.toHaveBeenCalled()
  expect(warning.mock.calls.every(([, detail]) => detail === 'config:LOGIN_PROVIDER:unknown')).toBe(true)
})
test('an inactive person is refused and a removed membership stays removed on the next login', async () => {
  const fixture = accessFixture()
  const local = localApp(fixture.env)
  const headers = accessHeader(fixture.token())
  expect((await local.call('/api/me', headers)).status).toBe(200)
  const [owner] = await local.db.select().from(users)
  const when = Date.now()
  await local.db.update(orgMembers).set({ removedAt: when }).where(eq(orgMembers.userId, owner.id))
  const removed = await local.call('/api/me', headers)
  expect(removed.status).toBe(200)
  expect((await removed.json()).memberships).toEqual([])
  expect((await local.db.select().from(orgMembers))[0].removedAt).toBe(when)

  await local.db.update(users).set({ isActive: false }).where(eq(users.id, owner.id))
  const inactive = await local.call('/api/me', headers)
  expect(inactive.status).toBe(401)
  expect((await local.call('/api/person', headers)).status).toBe(401)
  expect((await local.db.select().from(users))[0].isActive).toBe(false)
})

test('Access JWKS failure and D1 failure produce 503 and a redacted reason', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {})
  restorers.push(() => warning.mockRestore())
  const down = accessFixture(() => new Response(null, { status: 503 }))
  const request = (env: LoginEnv, token: string) =>
    app.request(`${APP_ORIGIN}/api/me`, { headers: accessHeader(token) }, env as AppEnv['Bindings'])
  const downToken = down.token()
  const noKey = await request(down.env, downToken)
  expect(noKey.status).toBe(503)
  expect(await noKey.json()).toMatchObject({ error: 'login_unavailable' })
  expect(warning.mock.calls).toContainEqual(['login check unavailable:', 'access:keys_unavailable'])

  const up = accessFixture()
  const token = up.token()
  const noDb = await request(up.env, token)
  expect(noDb.status).toBe(503)
  expect(await noDb.json()).toMatchObject({ error: 'login_unavailable' })
  expect(warning.mock.calls).toContainEqual(['login check unavailable:', 'user_lookup_failed'])
  const logs = JSON.stringify(warning.mock.calls)
  for (const value of [token, downToken, down.env.BOOTSTRAP_OWNER_EMAIL, up.env.ACCESS_AUD])
    expect(logs).not.toContain(value)
})

test('invalid provider configuration fails closed before checking a token and logs only the field and reason', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {})
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('unexpected egress')
  })
  restorers.push(
    () => fetcher.mockRestore(),
    () => warning.mockRestore(),
  )
  const cases: [LoginEnv, keyof LoginEnv, string][] = [
    [{}, 'LOGIN_PROVIDER', 'missing'],
    [{ ...accessEnv, LOGIN_PROVIDER: 'other' }, 'LOGIN_PROVIDER', 'unknown'],
    [{ ...accessEnv, PUBLIC_ORIGIN: '' }, 'PUBLIC_ORIGIN', 'missing'],
    [{ ...accessEnv, PUBLIC_ORIGIN: 'http://app.example.test' }, 'PUBLIC_ORIGIN', 'not_https'],
    [{ ...accessEnv, ACCESS_TEAM_DOMAIN: 'REPLACE_WITH_TEAM' }, 'ACCESS_TEAM_DOMAIN', 'placeholder'],
    [{ ...accessEnv, ACCESS_TEAM_DOMAIN: 'unexpected.example.test' }, 'ACCESS_TEAM_DOMAIN', 'malformed'],
    [{ ...accessEnv, ACCESS_AUD: 'REPLACE_WITH_AUD' }, 'ACCESS_AUD', 'placeholder'],
    [{ ...accessEnv, BOOTSTRAP_OWNER_EMAIL: undefined }, 'BOOTSTRAP_OWNER_EMAIL', 'missing'],
    [{ ...accessEnv, BOOTSTRAP_OWNER_EMAIL: 'REPLACE_WITH_OWNER_EMAIL' }, 'BOOTSTRAP_OWNER_EMAIL', 'placeholder'],
    [{ ...accessEnv, BOOTSTRAP_OWNER_EMAIL: 'private-invalid-email' }, 'BOOTSTRAP_OWNER_EMAIL', 'not_an_email'],
    [{ ...accessEnv, SESSION_SECRET: '' }, 'SESSION_SECRET', 'missing'],
    [{ ...accessEnv, SESSION_SECRET: 'private-weak' }, 'SESSION_SECRET', 'too_short'],
    // OSS 版の入口は、クラウド版のログインの値を知らない（差し込み口が無い）。
    [{ ...accessEnv, LOGIN_PROVIDER: CLOUD_PROVIDER }, 'LOGIN_PROVIDER', 'unknown'],
  ]
  for (const [settings, setting, reason] of cases) {
    warning.mockClear()
    const res = await app.request(`${APP_ORIGIN}/api/me`, {}, settings as AppEnv['Bindings'])
    expect(res.status).toBe(503)
    const body = await res.text()
    expect(JSON.parse(body)).toMatchObject({
      error: 'login_unavailable',
      message: expect.stringContaining(setting),
      fix: expect.stringContaining(setting),
    })
    expect(warning.mock.calls).toEqual([['login check unavailable:', `config:${setting}:${reason}`]])
    for (const secret of ['private-', 'REPLACE_WITH_']) {
      expect(body + JSON.stringify(warning.mock.calls)).not.toContain(secret)
    }
  }
  expect(fetcher).not.toHaveBeenCalled()
})

test('an existing Access owner gets a named, redacted 503 when the owner setting becomes invalid', async () => {
  const fixture = accessFixture()
  const d1 = makeD1()
  const env = makeEnv(d1, fixture.env)
  const warning = spyOn(console, 'warn').mockImplementation(() => {})
  restorers.push(() => warning.mockRestore())
  const token = fixture.token()
  const headers = accessHeader(token)
  const request = (settings: AppEnv['Bindings']) => app.request(`${APP_ORIGIN}/api/me`, { headers }, settings)

  const signedIn = await request(env)
  expect(signedIn.status).toBe(200)
  const original = await signedIn.json()
  expect(original.memberships[0].role).toBe('owner')

  const unsafeValue = 'private-owner-setting'
  const refused = await request({ ...env, BOOTSTRAP_OWNER_EMAIL: unsafeValue })
  expect(refused.status).toBe(503)
  expect(refused.headers.get('cache-control')).toBe('no-store')
  expect(refused.headers.get('x-frame-options')).toBe('DENY')
  const body = await refused.text()
  expect(JSON.parse(body)).toEqual({
    error: 'login_unavailable',
    message: 'The login setting BOOTSTRAP_OWNER_EMAIL must be a valid email address.',
    fix: 'Ask the administrator to check BOOTSTRAP_OWNER_EMAIL.',
  })
  expect(warning.mock.calls).toEqual([['login check unavailable:', 'config:BOOTSTRAP_OWNER_EMAIL:not_an_email']])
  for (const value of [unsafeValue, token, fixture.env.BOOTSTRAP_OWNER_EMAIL]) {
    expect(body + JSON.stringify(warning.mock.calls)).not.toContain(value)
  }
  expect(await (await request(env)).json()).toEqual(original)
})

test('Access credentials do not authenticate machine OAuth or MCP endpoints', async () => {
  const fixture = accessFixture()
  const headers = { Origin: APP_ORIGIN, ...accessHeader(fixture.token()) }
  for (const [path, method] of [
    ['/mcp', 'POST'],
    ['/.well-known/oauth-authorization-server', 'GET'],
    ['/oauth/token', 'POST'],
    ['/oauth/register', 'POST'],
    ['/oauth/revoke', 'POST'],
  ]) {
    const response = await app.request(`${APP_ORIGIN}${path}`, { method, headers }, fixture.env as AppEnv['Bindings'])
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'not_found' })
  }
  expect(fixture.fetcher).not.toHaveBeenCalled()
})

test('consent can call the same currentPerson with its own database middleware', async () => {
  const fixture = accessFixture()
  const db = makeDb()
  const consent = new Hono<AppEnv>().get('/authorize', async (c) => {
    c.set('db', db)
    return c.json(await currentPerson(c))
  })
  const response = await consent.request(
    `${APP_ORIGIN}/authorize`,
    { headers: accessHeader(fixture.token()) },
    fixture.env as AppEnv['Bindings'],
  )
  expect(await response.json()).toEqual({
    ok: true,
    person: { via: 'session', loginProvider: 'access', userId: expect.any(String) },
  })
})

test('CSRF and the production login gate use the same Bearer syntax', async () => {
  const probe = new Hono<AppEnv>().get('/', (c) => c.json([bearerOf(c), bearerToken(c)]))
  for (const value of ['', 'Basic thing', 'Bearer', 'Bearer a b', 'Bearer a,b', 'bearer a', 'Bearer  a']) {
    const result = await (await probe.request('/', { headers: { Authorization: value } })).json()
    expect(result[0]).toBe(result[1])
  }
})
