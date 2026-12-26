import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_ORIGIN, type SigningKey, accessClaims, accessEnv, makeSigningKey, nowSecs } from './auth-keys'
import { LOGIN_PROVIDERS } from '../../src/login-providers'
import { type DevServer, startDevServer, waitFor } from './dev-server'

const DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.t1-2a.jsonc'
const PROBE = '/__t1_2a_fixture'
/** 本体の外のログイン（クラウド版）の値。OSS 版の入口は、この値を知らない。 */
const CLOUD_PROVIDER = LOGIN_PROVIDERS.find((value) => value !== 'access') as string
const states: string[] = []
const servers: DevServer[] = []
let access: DevServer
let misplaced: DevServer
let down: DevServer
let missing: DevServer
let otherKey: SigningKey
let accessKey: SigningKey

async function start(vars: Record<string, string>, migrate = false, config = CONFIG) {
  const stateDir = mkdtempSync(join(tmpdir(), 't1-2a-auth-'))
  states.push(stateDir)
  if (migrate) {
    const result = Bun.spawnSync(
      [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--config', config, '--local', '--persist-to', stateDir],
      {
        cwd: DIR,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    if (result.exitCode !== 0) throw new Error(`Local migrations failed: ${result.stderr.toString()}`)
  }
  const server = await startDevServer({ vars, config, stateDir })
  servers.push(server)
  return server
}

beforeAll(async () => {
  otherKey = makeSigningKey('other-key')
  accessKey = makeSigningKey()
  access = await start({ ...accessEnv, FIXTURE_JWKS: JSON.stringify({ keys: [accessKey.jwk] }) }, true)
  down = await start({ ...accessEnv, ACCESS_TEAM_DOMAIN: 'fixture-down.cloudflareaccess.com' })
  missing = await start({ ...accessEnv, BOOTSTRAP_OWNER_EMAIL: 'REPLACE_WITH_OWNER_EMAIL' })
  // The production index has no fixture routes and uses its own config.
  const product = await startDevServer()
  servers.push(product)
  const response = await fetch(`${product.base}${PROBE}/person`)
  expect(response.headers.get('content-type')).not.toContain('application/json')
  // TO-1a: 配置の取り違え。本番の OSS 版の入口に、クラウド版のログインの設定のまま出したもの。
  misplaced = await start(
    { ...accessEnv, LOGIN_PROVIDER: CLOUD_PROVIDER, FIXTURE_JWKS: JSON.stringify({ keys: [accessKey.jwk] }) },
    true,
    'wrangler.jsonc',
  )
}, 90_000)

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()))
  for (const state of states) rmSync(state, { recursive: true, force: true })
})

const accessHeader = (token: string) => ({ 'Cf-Access-Jwt-Assertion': token })
const cookie = (name: string, token: string) => ({ Cookie: `${name}=${token}` })
const call = (server: DevServer, path: string, init?: RequestInit) =>
  fetch(`${server.base}${path}`, { ...init, redirect: 'manual' })

describe('login through the Worker and local D1', () => {
  test('Access gives the gate a session person and loads the verified owner and organization', async () => {
    const token = accessKey.sign(accessClaims({ name: 'Owner' }))
    const person = await call(access, `${PROBE}/person`, { headers: accessHeader(token) })
    expect(person.status).toBe(200)
    const who = (await person.json()) as { via: string; loginProvider: string; userId: string; nameFromLogin?: boolean }
    // 印に名前がある（TV-2）: 表示名はログインが決める。
    expect(who).toEqual({ via: 'session', loginProvider: 'access', userId: expect.any(String), nameFromLogin: true })

    const res = await call(access, '/api/me', { headers: cookie('CF_Authorization', token) })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.has('set-cookie')).toBe(false)
    expect(await res.json()).toMatchObject({
      user: { id: who.userId, loginProvider: 'access', email: 'owner@example.test', name: 'Owner' },
      memberships: [{ orgKind: 'instance', role: 'owner' }],
    })
  })

  test('Access validates signature, audience, issuer and expiration each time', async () => {
    const valid = accessKey.sign(accessClaims())
    expect((await call(access, '/api/me', { headers: accessHeader(valid) })).status).toBe(200)
    const countPath = `${PROBE}/user-count`
    const usersBefore = await (await call(access, countPath)).json()
    for (const token of [
      otherKey.sign(accessClaims(), { kid: accessKey.jwk.kid }),
      accessKey.sign(accessClaims({ aud: ['another-app'] })),
      accessKey.sign(accessClaims({ iss: 'https://another.cloudflareaccess.com' })),
      accessKey.sign(accessClaims({ exp: nowSecs() - 1 })),
      accessKey.sign(accessClaims({ nbf: nowSecs() + 120 })),
      accessKey.sign(accessClaims(), { kid: 'unknown-kid' }),
    ]) {
      const res = await call(access, '/api/me', { headers: accessHeader(token) })
      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ error: 'unauthorized' })
    }
    expect(await (await call(access, `${PROBE}/jwks-count`)).json()).toBe(1)
    expect(await (await call(access, countPath)).json()).toBe(usersBefore)
    expect((await call(access, '/api/me', { headers: accessHeader(valid) })).status).toBe(200)
  })

  test('the Access deployment refuses another login provider’s session token and a missing session gives 401', async () => {
    const foreign = otherKey.sign({
      iss: 'https://login.example.test',
      sub: 'user_fixture',
      azp: APP_ORIGIN,
      exp: nowSecs() + 60,
    })
    for (const headers of [cookie('__session', foreign), { Authorization: `Bearer ${foreign}` }, {}] as Record<
      string,
      string
    >[]) {
      const res = await call(access, '/api/me', { headers })
      expect(res.status).toBe(401)
      expect(res.headers.has('location')).toBe(false)
      expect(await res.json()).toMatchObject({ error: 'unauthorized' })
    }
  })

  // TO-1a（SPEC v08 の X2）: OSS 版の入口にクラウド版の設定のまま出すと、誰も通さない。CSP にも、設定にも、何も足さない。
  test('the OSS production entry with the cloud login setting lets nobody in and adds nothing', async () => {
    const accessToken = accessKey.sign(accessClaims())
    const foreign = otherKey.sign({
      iss: 'https://login.example.test',
      sub: 'user_fixture',
      azp: APP_ORIGIN,
      exp: nowSecs() + 60,
    })
    for (const headers of [
      {},
      accessHeader(accessToken),
      cookie('CF_Authorization', accessToken),
      cookie('__session', foreign),
    ] as Record<string, string>[]) {
      const res = await call(misplaced, '/api/me', { headers })
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({ error: 'login_unavailable' })
      expect(res.headers.get('content-security-policy')).toContain("connect-src 'self'; frame-src 'self';")
      expect(res.headers.get('content-security-policy')).toContain("worker-src 'self'")
      expect(res.headers.get('content-security-policy')).not.toContain("worker-src 'self' blob:")
    }
    expect(await (await call(misplaced, '/api/config')).json()).toEqual({
      product: expect.any(String),
      loginProvider: CLOUD_PROVIDER,
    })
    await waitFor(() => misplaced.logs().includes('config:LOGIN_PROVIDER:unknown'), 'misplaced unknown provider')
  })

  test('cross-origin writes with only an Access cookie are refused before login', async () => {
    for (const [server, headers] of [[access, cookie('CF_Authorization', accessKey.sign(accessClaims()))]] as const) {
      const res = await call(server, '/api/me', {
        method: 'POST',
        headers: { ...headers, Origin: 'https://elsewhere.example.test' },
      })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'csrf', message: expect.any(String), fix: expect.any(String) })
    }
  })

  test('missing Access keys and placeholder owner produce 503 with a safe diagnostic', async () => {
    const token = accessKey.sign(accessClaims({ iss: 'https://fixture-down.cloudflareaccess.com' }))
    const headers = accessHeader(token)
    for (const [server, reason] of [
      [down, 'access:keys_unavailable'],
      [missing, 'config:BOOTSTRAP_OWNER_EMAIL:placeholder'],
    ] as const) {
      const res = await call(server, '/api/me', { headers })
      expect(res.status).toBe(503)
      const body = await res.json()
      expect(body).toEqual({
        error: 'login_unavailable',
        message: server === missing ? expect.stringContaining('BOOTSTRAP_OWNER_EMAIL') : expect.any(String),
        fix: server === missing ? expect.stringContaining('BOOTSTRAP_OWNER_EMAIL') : expect.any(String),
      })
      expect(JSON.stringify(body)).not.toContain('REPLACE_WITH_OWNER_EMAIL')
      await waitFor(() => server.logs().includes(reason), reason)
      expect(server.logs()).not.toContain(token)
    }
  })

  test('Access JWT does not authorize machine OAuth or MCP paths at the Worker', async () => {
    const headers = { Origin: APP_ORIGIN, ...accessHeader(accessKey.sign(accessClaims())) }
    for (const [path, method] of [
      ['/oauth/token', 'POST'],
      ['/oauth/register', 'POST'],
      ['/oauth/revoke', 'POST'],
      ['/mcp', 'POST'],
      ['/.well-known/oauth-authorization-server', 'GET'],
    ]) {
      const res = await call(access, path, { headers, method })
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: 'not_found' })
    }
  })
})
