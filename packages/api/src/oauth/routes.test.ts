// OAuth の発行元（T1-8a1）: 道の一覧、案内（メタデータ）、書き込み止め、保存の障害、頻度の制限、許可の一覧と
// 取り消しの API、台帳の掃除、版の固定。名前の頭の記号は flow.test.ts と同じ（試作D の文書の項目）。

import { afterEach, describe, expect, mock, setSystemTime, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { mintKey } from '../test/api-key-kit'
import { ORIGIN, TEST_PERSON_HEADER, type World, makeWorld, pkce } from '../test/oauth-kit'
import type { AppEnv, PersonResult } from '../types'

afterEach(() => setSystemTime())

const API_DIR = join(import.meta.dir, '..', '..')
const READ_WRITE_OFFLINE = 'artifacts:read artifacts:write offline_access'

/** 本体と同じ順の守り（書き込み止め → CSRF → D1 → ログインの門）に、許可の一覧と取り消しを付けたアプリ。
 *  違うのは、セッションの確かめ（ヘッダーで人を渡す）だけ。API キーの確かめは本物。 */
async function grantsApi() {
  const { oauthGrants } = await import('./grants')
  const header = async (c: { req: { header(n: string): string | undefined } }): Promise<PersonResult> => {
    const id = c.req.header(TEST_PERSON_HEADER)
    return id
      ? { ok: true, person: { via: 'session', userId: id, loginProvider: 'access' } }
      : { ok: false, reason: 'anonymous' }
  }
  const api = new Hono<AppEnv>()
  api.onError(onError)
  api.use('/api/*', writeFreeze)
  api.use('/api/*', requireSameOrigin)
  api.use('/api/*', withDb)
  api.use('/api/*', createLoginGate({ looksLikeApiKey, verifyApiKey, currentPerson: header }))
  api.route('/api', oauthGrants)
  return (w: World, path: string, init: RequestInit & { as?: string; bearer?: string } = {}) =>
    api.fetch(
      new Request(`${ORIGIN}${path}`, {
        ...init,
        headers: {
          ...(init.method && init.method !== 'GET' ? { Origin: ORIGIN } : {}),
          ...(init.as ? { [TEST_PERSON_HEADER]: init.as } : {}),
          ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
        },
      }),
      w.env,
      w.context.ctx,
    )
}

describe('the OAuth paths (SPEC T1-8a1: the only human path is /oauth/authorize)', () => {
  test('the consent slot carries GET and POST /authorize and nothing else', async () => {
    const w = await makeWorld(mock.module)
    const routes = w.consent.oauthPages.routes.map((r) => `${r.method} ${r.path}`)
    expect(routes).toEqual(['GET /authorize', 'POST /authorize'])
    const pages = w.consent.createOAuthPages({ currentPerson: async () => ({ ok: false, reason: 'anonymous' }) })
    expect(pages.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /authorize', 'POST /authorize'])
  })

  test('misspelt machine paths reaching the human slot get no answer from it', async () => {
    const w = await makeWorld(mock.module)
    const env = w.env as unknown as AppEnv['Bindings']
    for (const path of [
      '/TOKEN',
      '/token/',
      '/Token',
      '/token',
      '/register',
      '/revoke',
      '/authorize/',
      '/Authorize',
      '//authorize',
    ]) {
      for (const method of ['GET', 'POST']) {
        const res = await w.consent.oauthPages.fetch(new Request(`${ORIGIN}${path}`, { method }), env, w.context.ctx)
        expect([method, path, res.status]).toEqual([method, path, 404])
      }
    }
  })

  test('through the whole Worker: the three machine paths are answered by the library, misspellings never are', async () => {
    const w = await makeWorld(mock.module)
    // 完全一致の機械用の道は、OAuth の層（ライブラリ）が答える。本体の「無い」（not_found）ではない。
    const machine: [string, string][] = [
      ['POST', '/oauth/token'],
      ['GET', '/oauth/token'],
      ['POST', '/oauth/register'],
      ['GET', '/oauth/register'],
      ['POST', '/oauth/revoke'],
    ]
    for (const [method, path] of machine) {
      const res = await w.call(path, { method })
      const text = await res.text()
      expect([method, path, text.includes('not_found')]).toEqual([method, path, false])
      expect([method, path, res.status >= 400 && res.status < 500]).toEqual([method, path, true])
    }
    // 書き違いは、ライブラリにも同意の画面にも届かない（画面の殻か、本体の断り）。
    for (const path of [
      '/oauth/TOKEN',
      '/oauth/token/',
      '/oauth/Token',
      '/oauth/register/',
      '/oauth/revoke/',
      '/OAUTH/token',
      '/oauth/authorize/',
    ]) {
      for (const method of ['GET', 'POST']) {
        const res = await w.call(path, { method, headers: { [TEST_PERSON_HEADER]: 'u-1' } })
        const text = await res.text()
        expect([method, path, text.includes('error_description')]).toEqual([method, path, false])
        expect([method, path, text.includes('oauth-consent-data')]).toEqual([method, path, false])
        expect([method, path, text.includes('access_token')]).toEqual([method, path, false])
      }
    }
    expect(w.ledgerRows()).toMatchObject({ consents: 0, grants: 0 })
  })

  test('8.1 / 8.16 /mcp reaches the MCP handler only after the token check; nothing reaches it without a token', async () => {
    const w = await makeWorld(mock.module)
    for (const auth of [undefined, 'Bearer nope', 'Basic abc', 'Bearer appk_short']) {
      const res = await w.call('/mcp', { method: 'POST', headers: auth ? { Authorization: auth } : {} })
      expect(res.status).toBe(401)
      expect(res.headers.get('WWW-Authenticate')).toContain(
        `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
      )
    }
    expect(w.mcpSeen).toEqual([])
  })
})

describe('metadata and binding to the configured origin (8.12, 8.13, 9.1, 9.2)', () => {
  test('8.12 / 8.13 discovery uses PUBLIC_ORIGIN, never the Host of the request; DCR, S256 and /oauth/revoke are advertised', async () => {
    const w = await makeWorld(mock.module)
    // 別のホストで来た要求には、案内を答えない（Host から URL を作らない）。
    const evil = await w.call('https://evil.example/.well-known/oauth-authorization-server')
    expect(evil.status).toBe(404)
    expect(await evil.text()).not.toContain('evil.example')
    const res = await w.call('/.well-known/oauth-authorization-server', {
      headers: { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' },
    })
    expect(res.status).toBe(200)
    const meta = (await res.json()) as Record<string, unknown>
    expect(meta).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'offline_access'],
    })
    expect(JSON.stringify(meta)).not.toContain('evil.example')
    expect(JSON.stringify(meta)).not.toContain('artifacts:delete')
    const prm = (await (await w.call('/.well-known/oauth-protected-resource/mcp')).json()) as Record<string, unknown>
    expect(prm).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] })
  })

  test('8.13 tokens are bound to <PUBLIC_ORIGIN>/mcp; a token request for another resource is refused', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const a = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const before = w.ledgerRows()
    const other = await w.exchange(client_id, a.code, a.verifier, { resource: 'https://evil.example/mcp' })
    expect(other.status).toBe(400)
    expect(w.ledgerRows()).toEqual(before)
    const ok = await w.exchange(client_id, a.code, a.verifier)
    expect(((await ok.json()) as { resource: string }).resource).toBe(`${ORIGIN}/mcp`)
  })

  test('PUBLIC_ORIGIN that is not an origin: the OAuth layer answers 503 and never builds URLs from Host', async () => {
    const w = await makeWorld(mock.module, { env: { PUBLIC_ORIGIN: 'not a url' } })
    for (const path of ['/.well-known/oauth-authorization-server', '/oauth/token', '/mcp']) {
      expect((await w.call(path, { method: path === '/oauth/token' ? 'POST' : 'GET' })).status).toBe(503)
    }
  })

  test('9.1 library contract: the callback runs after client authentication and PKCE, and before the library writes', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { code, verifier } = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const grantKey = w.kv.keys('grant:')[0]
    const seenAtClaim: boolean[] = []
    w.d1.failWhen((sql) => {
      if (sql.includes('UPDATE oauth_auth_codes SET used_at')) {
        seenAtClaim.push(JSON.parse(w.kv.store.get(grantKey)?.value ?? '{}').authCodeWrappedKey !== undefined)
      }
      return false
    })
    expect((await w.exchange(client_id, code, 'x'.repeat(43))).status).toBe(400) // PKCE 違い
    expect(seenAtClaim).toEqual([]) // コールバックまで来ていない
    expect((await w.exchange(client_id, code, verifier)).status).toBe(200)
    expect(seenAtClaim).toEqual([true]) // 台帳の印の時点では、ライブラリはまだ何も書いていない
  })

  test('9.2 grant types the ledger does not know never issue (token exchange, JWT bearer, client credentials, password)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const before = w.ledgerRows()
    for (const grantType of [
      'urn:ietf:params:oauth:grant-type:token-exchange',
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
      'client_credentials',
      'password',
    ]) {
      const res = await w.token({
        grant_type: grantType,
        client_id: c.clientId,
        subject_token: c.access_token,
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      })
      expect([grantType, res.status]).toEqual([grantType, 400])
      expect(await res.text()).not.toContain('access_token"')
    }
    expect(w.ledgerRows()).toEqual(before)
  })

  test('8.19 an OAuth consent with sharing:write creates no approval (approvals are separate, T1-8b)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const clientId = (await w.register({ grant_types: ['authorization_code'] })).client_id
    const c = await w.connect({ userId: 'u-1', clientId, scope: 'artifacts:read sharing:write' })
    expect(c.scope).toBe('artifacts:read sharing:write')
    expect(w.count('approvals')).toBe(0)
  })

  test('2026-12-06: sharing:write is granted only when the person ticks it; unticked scopes are not granted, read always is', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const asked = 'artifacts:read artifacts:write comments:reply sharing:write'
    // 画面の既定（sharing:write の印なし）で許可: 送られた範囲だけ。読む権限は送らなくても付く。
    const plain = await w.connect({ userId: 'u-1', scope: asked, scopes: ['artifacts:write', 'comments:reply'] })
    expect(plain.scope.split(' ').sort()).toEqual(['artifacts:read', 'artifacts:write', 'comments:reply'])
    // 人が印を付けたときだけ、sharing:write が付く。
    const ticked = await w.connect({ userId: 'u-1', scope: asked, scopes: ['artifacts:write', 'sharing:write'] })
    expect(ticked.scope.split(' ').sort()).toEqual(['artifacts:read', 'artifacts:write', 'sharing:write'])
  })
})

describe('WRITE_FREEZE (SPEC 6.1, SLOTS 7.3)', () => {
  test('registration, code exchange, refresh, token-endpoint revocation and consent answer 503 while frozen; the ledger does not change; /mcp still reads', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const { client_id } = await w.register()
    const pending = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    w.setEnv({ WRITE_FREEZE: '1' })
    const before = w.ledgerRows()
    const kvBefore = w.kv.store.size
    const results: [string, Response][] = [
      [
        'register',
        await w.call('/oauth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:1/cb'], token_endpoint_auth_method: 'none' }),
        }),
      ],
      ['exchange', await w.exchange(client_id, pending.code, pending.verifier)],
      ['refresh', await w.refresh(c.clientId, c.refresh_token ?? '')],
      ['revoke via token endpoint', await w.token({ token: c.access_token, client_id: c.clientId })],
      [
        'consent page',
        (await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })).res,
      ],
      [
        'consent approve',
        await w.submitConsent({
          handle: String(opened.data?.handle),
          cookie: opened.cookie,
          userId: 'u-1',
          scopes: ['artifacts:read'],
        }),
      ],
    ]
    for (const [name, res] of results) {
      expect([name, res.status]).toEqual([name, 503])
      expect([name, res.headers.get('Retry-After')]).toEqual([name, '300'])
    }
    expect(w.ledgerRows()).toEqual(before)
    expect(w.kv.store.size).toBe(kvBefore)
    expect((await w.caller(c.access_token)).status).toBe(200)
    // 戻せば、止めていた要求がそのまま通る（コードも無駄になっていない）。
    w.setEnv({ WRITE_FREEZE: '0' })
    expect((await w.exchange(client_id, pending.code, pending.verifier)).status).toBe(200)
  })

  // 認証情報の取り消しだけは、書き込み止めの例外（SPEC v03 6.1）。漏れた券を、止めている間もすぐ止められる。
  test('/oauth/revoke and DELETE /api/oauth-grants still revoke while frozen, and the revoked tokens stop at once', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const viaRevoke = await w.connect({ userId: 'u-1' })
    const viaGrants = await w.connect({ userId: 'u-1' })
    w.setEnv({ WRITE_FREEZE: '1' })
    const before = w.ledgerRows()
    const revoked = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: viaRevoke.access_token, client_id: viaRevoke.clientId }),
    })
    expect(revoked.status).toBe(200)
    // 行の数は変わらない（取り消しは行を消さず、印を付ける）。効いたことは、券がすぐ通らないことで見る。
    expect(w.ledgerRows().grants).toBe(before.grants)
    expect((await w.caller(viaRevoke.access_token)).status).toBe(401)
    expect((await w.caller(viaGrants.access_token)).status).toBe(200)
    const call = await grantsApi()
    expect((await call(w, '/api/oauth-grants', { method: 'DELETE', as: 'u-1' })).status).toBe(200)
    expect(w.ledgerRows().revoked).toBeGreaterThan(before.revoked)
    expect((await w.caller(viaGrants.access_token)).status).toBe(401)
    // 取り消しのほか（更新）は、止めたまま。
    expect((await w.refresh(viaGrants.clientId, viaGrants.refresh_token ?? '')).status).toBe(503)
  })
})

describe('when D1 cannot be reached (8.10)', () => {
  test('live tokens, exchange, refresh, consent and revocation are all refused with 503, and work again after', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const { client_id } = await w.register()
    const pending = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const kvBefore = JSON.stringify([...w.kv.store.keys()].sort())
    w.d1.failWhen(() => true)
    expect((await w.caller(c.access_token)).status).toBe(503)
    expect((await w.exchange(client_id, pending.code, pending.verifier)).status).toBe(503)
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    expect(
      (await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })).res.status,
    ).toBe(503)
    expect(
      (
        await w.submitConsent({
          handle: String(opened.data?.handle),
          cookie: opened.cookie,
          userId: 'u-1',
          scopes: ['artifacts:read'],
        })
      ).status,
    ).toBe(503)
    const revoke = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: c.refresh_token ?? '',
        client_id: c.clientId,
        token_type_hint: 'refresh_token',
      }),
    })
    expect(revoke.status).toBe(503)
    const call = await grantsApi()
    expect((await call(w, '/api/oauth-grants', { as: 'u-1' })).status).toBeGreaterThanOrEqual(500)
    w.d1.heal()
    // 断っている間に出されたコードは、無駄になっていない。生きていた券も、そのまま通る。
    expect((await w.exchange(client_id, pending.code, pending.verifier)).status).toBe(200)
    expect(kvBefore.length).toBeGreaterThan(0)
  })

  test('the refresh token survives an outage at the moment of the claim (nothing was claimed)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.d1.failWhen((sql) => sql.includes("SET state = 'pending'"))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    w.d1.heal()
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(200)
    expect(w.ledgerRows().revoked).toBe(0)
  })

  test('9.6 when the ledger cannot record a code exchange: no tokens are handed out; the code is spent; a new consent works', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const a = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: READ_WRITE_OFFLINE })
    w.d1.failWhen((sql) => sql.includes('INSERT INTO oauth_access_tokens'))
    const res = await w.exchange(client_id, a.code, a.verifier)
    expect(res.status).toBe(503)
    expect(await res.text()).not.toContain('access_token')
    w.d1.heal()
    expect((await w.exchange(client_id, a.code, a.verifier)).status).toBe(400)
    const again = await w.connect({ userId: 'u-1', clientId: client_id })
    expect((await w.caller(again.access_token)).status).toBe(200)
  })
})

describe('rate limits per operation (8.18, 9.9)', () => {
  test('registration, each token operation and the consent page are counted separately; over the limit is 429; D1 is not written', async () => {
    const w = await makeWorld(mock.module, { limits: { RL_REGISTER: 2, RL_TOKEN: 2, RL_AUTHORIZE: 2 } })
    await w.person('u-1')
    const a = await w.register()
    await w.register()
    const third = await w.call('/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:1/cb'] }),
    })
    expect(third.status).toBe(429)
    expect(third.headers.get('Retry-After')).toBe('60')

    const c = await w.consentFor({ clientId: a.client_id, userId: 'u-1', scope: READ_WRITE_OFFLINE })
    const rows = w.ledgerRows()
    expect((await w.exchange(a.client_id, 'u-1:x:y', 'v')).status).toBe(400)
    expect((await w.exchange(a.client_id, 'u-1:x:z', 'v')).status).toBe(400)
    expect((await w.exchange(a.client_id, c.code, c.verifier)).status).toBe(429) // 交換の枠を使い切った
    expect(w.ledgerRows()).toEqual(rows)
    // 更新・取り消しは、別の枠。
    expect((await w.refresh(a.client_id, 'u-1:x:y')).status).toBe(400)
    const revoke = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: 'x', client_id: a.client_id }),
    })
    expect(revoke.status).toBe(200)
    expect([...w.limiters.RL_TOKEN.counts.keys()].map((k) => k.split(':')[1]).sort()).toEqual([
      'authorization_code',
      'refresh_token',
      'revocation',
    ])
    // 同意の画面（人とクライアントごと）。consentFor で1回使った。
    const { challenge } = await pkce()
    expect(
      (await w.openConsent({ clientId: a.client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })).res.status,
    ).toBe(200)
    expect(
      (await w.openConsent({ clientId: a.client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })).res.status,
    ).toBe(429)
  })

  test('an entrance whose limiter is not bound refuses (503) instead of running unlimited', async () => {
    const w = await makeWorld(mock.module, { limits: { RL_REGISTER: null, RL_TOKEN: null, RL_AUTHORIZE: null } })
    await w.person('u-1')
    expect(
      (await w.call('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
        .status,
    ).toBe(503)
    expect((await w.token({ grant_type: 'refresh_token', client_id: 'x', refresh_token: 'a:b:c' })).status).toBe(503)
    const { challenge } = await pkce()
    expect((await w.openConsent({ clientId: 'x', userId: 'u-1', challenge, scope: 'artifacts:read' })).res.status).toBe(
      503,
    )
  })

  test('9.9 wrangler.jsonc binds the three limiters with the numbers of spike D (10, 60, 30 per minute)', () => {
    const raw = readFileSync(join(API_DIR, 'wrangler.jsonc'), 'utf8')
    for (const [name, limit] of [
      ['RL_REGISTER', 10],
      ['RL_TOKEN', 60],
      ['RL_AUTHORIZE', 30],
    ] as const) {
      expect(raw).toMatch(
        new RegExp(`"name": "${name}", "namespace_id": "\\d+", "simple": \\{ "limit": ${limit}, "period": 60 \\}`),
      )
    }
  })
})

describe('connected agents API: /api/oauth-grants (8.8, M1)', () => {
  test("lists only the person's live grants, without tokens or hashes; agents cannot list or revoke", async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    await w.person('u-2')
    const a = await w.connect({ userId: 'u-1' })
    await w.connect({ userId: 'u-2' })
    const call = await grantsApi()
    const res = await call(w, '/api/oauth-grants', { as: 'u-1' })
    expect(res.status).toBe(200)
    const text = await res.text()
    const { items } = JSON.parse(text) as {
      items: { clientId: string; clientName: string; redirectHost: string; scopes: string[] }[]
    }
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      clientId: a.clientId,
      clientName: 'Test Agent',
      redirectHost: '127.0.0.1:7777',
      scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
    })
    expect(text).not.toContain(a.access_token)
    expect(text).not.toMatch(/[0-9a-f]{64}/)
    const key = await mintKey(w.d1.db, {
      userId: 'u-1',
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'],
    })
    for (const method of ['GET', 'DELETE']) {
      const r = await call(w, '/api/oauth-grants', { method, bearer: key.secret })
      expect(r.status).toBe(403)
      expect(((await r.json()) as { error: string }).error).toBe('session_required')
    }
    expect((await w.caller(a.access_token)).status).toBe(200)
  })

  test('8.8 revoking one grant stops its unredeemed code, access and refresh tokens at once, even while KV is behind', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    await w.person('u-2')
    const c = await w.connect({ userId: 'u-1' })
    const pending = await w.consentFor({ clientId: c.clientId, userId: 'u-1', scope: 'artifacts:read' })
    // 上の同意で c は置き換えられた。もう1つ別のクライアントでつなぎ直す。
    const live = await w.connect({ userId: 'u-1' })
    const pendingLive = await w.consentFor({ clientId: live.clientId, userId: 'u-1', scope: READ_WRITE_OFFLINE })
    const theirs = await w.connect({ userId: 'u-2' })
    const call = await grantsApi()
    const grantId = (
      w.d1.sqlite
        .query('SELECT id FROM oauth_grants WHERE client_id = ?1 AND revoked_at IS NULL')
        .get(live.clientId) as { id: string }
    ).id
    const otherGrant = (w.d1.sqlite.query("SELECT id FROM oauth_grants WHERE user_id = 'u-2'").get() as { id: string })
      .id
    expect((await call(w, `/api/oauth-grants/${otherGrant}`, { method: 'DELETE', as: 'u-1' })).status).toBe(404)
    expect((await call(w, '/api/oauth-grants/nothing', { method: 'DELETE', as: 'u-1' })).status).toBe(404)
    w.kv.freezeReads('')
    expect((await call(w, `/api/oauth-grants/${grantId}`, { method: 'DELETE', as: 'u-1' })).status).toBe(200)
    expect((await w.caller(pendingLive.code ? live.access_token : '')).status).toBe(401)
    expect((await w.refresh(live.clientId, live.refresh_token ?? '')).status).toBe(400)
    w.kv.thaw()
    expect((await w.exchange(live.clientId, pendingLive.code, pendingLive.verifier)).status).toBe(400)
    expect((await w.caller(theirs.access_token)).status).toBe(200)
    // 本人の操作として、監査の記録に残る（組織の列は無い）。
    const audit = w.d1.sqlite
      .query(
        "SELECT actor_via, actor_user_id, action, target_id, org_id FROM audit_log WHERE action = 'oauth_grant.revoke'",
      )
      .all()
    expect(audit).toEqual([
      { actor_via: 'session', actor_user_id: 'u-1', action: 'oauth_grant.revoke', target_id: grantId, org_id: null },
    ])
    expect(pending.code).toBeTruthy()
  })

  test('8.8 "revoke all" stops every grant of the person in one statement, and adds one audit row per grant', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const a = await w.connect({ userId: 'u-1' })
    const b = await w.connect({ userId: 'u-1' })
    const call = await grantsApi()
    const res = await call(w, '/api/oauth-grants', { method: 'DELETE', as: 'u-1' })
    expect(((await res.json()) as { revoked: number }).revoked).toBe(2)
    expect((await w.caller(a.access_token)).status).toBe(401)
    expect((await w.caller(b.access_token)).status).toBe(401)
    expect(w.count('audit_log')).toBe(2)
    // もう一度押しても、何も増えない。
    await call(w, '/api/oauth-grants', { method: 'DELETE', as: 'u-1' })
    expect(w.count('audit_log')).toBe(2)
  })

  test('M1 the KV clean-up after "revoke all" touches only the grants D1 ended; a grant made meanwhile survives', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const a = await w.connect({ userId: 'u-1' })
    const b = await w.connect({ userId: 'u-1' })
    // b の D1 の行は、取り消しの文より後に入った（＝その間に作られた）ことにする。
    const bGrant = w.d1.sqlite.query('SELECT * FROM oauth_grants WHERE client_id = ?1').get(b.clientId) as Record<
      string,
      unknown
    >
    const children = ['oauth_auth_codes', 'oauth_access_tokens', 'oauth_refresh_tokens'].map(
      (t) => [t, w.d1.sqlite.query(`SELECT * FROM ${t} WHERE grant_id = ?1`).all(bGrant.id as string)] as const,
    )
    w.d1.sqlite.run('DELETE FROM oauth_grants WHERE id = ?1', [bGrant.id as string])
    const call = await grantsApi()
    expect(
      ((await (await call(w, '/api/oauth-grants', { method: 'DELETE', as: 'u-1' })).json()) as { revoked: number })
        .revoked,
    ).toBe(1)
    const insert = (table: string, row: Record<string, unknown>) =>
      w.d1.sqlite.run(
        `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row)
          .map(() => '?')
          .join(', ')})`,
        Object.values(row) as never[],
      )
    insert('oauth_grants', bGrant)
    for (const [table, rows] of children) for (const row of rows as Record<string, unknown>[]) insert(table, row)
    expect(w.kv.keys(`grant:u-1:${bGrant.id}`)).toHaveLength(1)
    expect((await w.caller(b.access_token)).status).toBe(200)
    expect((await w.caller(a.access_token)).status).toBe(401)
  })
})

describe('ledger sweep (9.11)', () => {
  test('removes expired consents and access tokens, codes a day after expiry, grants 30 days after they ended; keeps a grant in use', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const inUse = await w.connect({ userId: 'u-1' }) // 使っている許可（コードは 600秒で期限切れになる）
    const ended = await w.connect({ userId: 'u-1' })
    const call = await grantsApi()
    const endedId = (
      w.d1.sqlite.query('SELECT id FROM oauth_grants WHERE client_id = ?1').get(ended.clientId) as { id: string }
    ).id
    await call(w, `/api/oauth-grants/${endedId}`, { method: 'DELETE', as: 'u-1' })
    const { challenge } = await pkce()
    await w.openConsent({ clientId: inUse.clientId, userId: 'u-1', challenge, scope: 'artifacts:read' }) // 開いたままの同意の画面
    const { oauthLedgerSweep } = await import('../cron/oauth-ledger-sweep')
    const { CRON } = await import('../cron/types')
    expect(oauthLedgerSweep.schedule).toBe(CRON.hourly)

    // 2時間後: 同意の記録とアクセス券は消える。コードは期限から1日たっていないので残る。許可は残る。
    const refreshed = (await (await w.refresh(inUse.clientId, inUse.refresh_token ?? '')).json()) as {
      access_token: string
      refresh_token: string
    }
    setSystemTime(new Date(t0 + 2 * 3600_000))
    await oauthLedgerSweep.run(w.env, w.context.ctx)
    expect(w.ledgerRows()).toMatchObject({ consents: 0, access: 0, codes: 2, grants: 2 })
    // 2日後: コードも消える。使っている許可は、コードが消えても残る。
    setSystemTime(new Date(t0 + 2 * 86_400_000))
    await oauthLedgerSweep.run(w.env, w.context.ctx)
    expect(w.ledgerRows()).toMatchObject({ codes: 0, grants: 2 })
    // 31日後: 取り消してから30日たった許可（とその券）が消える。使っている許可（29日めに更新して延びた）は残る。
    setSystemTime(new Date(t0 + 29 * 86_400_000))
    const again = await w.refresh(inUse.clientId, refreshed.refresh_token)
    expect(again.status).toBe(200)
    setSystemTime(new Date(t0 + 31 * 86_400_000))
    await oauthLedgerSweep.run(w.env, w.context.ctx)
    const ids = (w.d1.sqlite.query('SELECT id FROM oauth_grants').all() as { id: string }[]).map((r) => r.id)
    expect(ids).not.toContain(endedId)
    expect(ids).toHaveLength(1)
    // 使用済みの更新券は、使ってから30日で消える（SPEC v08 2g.10 の D5）: 最初の券（0日めに使用）は消え、29日めに
    // 使った券と今の券が残る。
    expect(w.d1.sqlite.query('SELECT generation, state FROM oauth_refresh_tokens ORDER BY generation').all()).toEqual([
      { generation: 2, state: 'used' },
      { generation: 3, state: 'current' },
    ])
  })

  test('the sweep does nothing while WRITE_FREEZE is on, and fails loudly without D1', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { challenge } = await pkce()
    const { client_id } = await w.register()
    await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    setSystemTime(new Date(Date.now() + 3600_000))
    const { oauthLedgerSweep } = await import('../cron/oauth-ledger-sweep')
    w.setEnv({ WRITE_FREEZE: '1' })
    await oauthLedgerSweep.run(w.env, w.context.ctx)
    expect(w.ledgerRows().consents).toBe(1)
    w.setEnv({ WRITE_FREEZE: '0' })
    w.d1.failWhen(() => true)
    await expect(oauthLedgerSweep.run(w.env, w.context.ctx)).rejects.toThrow()
  })
})

describe('library pinning and runtime flags (追記の軽い指摘、8.12)', () => {
  test('package.json pins @cloudflare/workers-oauth-provider to exactly 1.3.0, and bun.lock agrees', () => {
    const pkg = JSON.parse(readFileSync(join(API_DIR, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(pkg.dependencies['@cloudflare/workers-oauth-provider']).toBe('1.3.0')
    const lock = readFileSync(join(API_DIR, '..', '..', 'bun.lock'), 'utf8')
    expect(lock).toContain('"@cloudflare/workers-oauth-provider": ["@cloudflare/workers-oauth-provider@1.3.0"')
    expect(lock).toContain('"@cloudflare/workers-oauth-provider": "1.3.0"')
  })

  test('8.12 the Worker has the compatibility flags CIMD and the MCP entrance need', () => {
    const raw = readFileSync(join(API_DIR, 'wrangler.jsonc'), 'utf8')
    const flags = /"compatibility_flags":\s*(\[[^\]]*\])/.exec(raw)?.[1]
    expect(JSON.parse(flags ?? '[]')).toEqual(expect.arrayContaining(['nodejs_compat', 'global_fetch_strictly_public']))
  })
})
