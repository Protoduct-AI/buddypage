// T1-8a1（OAuth の発行元）を、本物の workerd（wrangler dev）の上で確かめる。入口は本物の src/index.ts
// （`withOAuth(本体のアプリ)`）。ログインは本物の Access の JWT の確かめ（手元の鍵で署名。公開鍵は fixture が返す）。
// D1・KV は手元の本物（miniflare）。`/mcp` の先は T1-8a2 の MCP の入口（道具は test/workerd/mcp.test.ts で確かめる）。
//
// 同時の動きを「必ず重ねる」テストと、保存の障害のテストは、bun の中（src/oauth/*.test.ts）で、KV の書き込みを
// 遅らせ・D1 を落として行う。ここでは、本物の束ねでの通しと、終わりの状態を確かめる。

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ACCESS_AUD, ACCESS_HOST, OWNER_EMAIL, type SigningKey, accessClaims, makeSigningKey } from './auth-keys'
import { type DevServer, startDevServer } from './dev-server'

const DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.t1-8a1.jsonc'
const states: string[] = []
const servers: DevServer[] = []
let key: SigningKey
let server: DevServer
let frozen: DevServer

async function start(extra: Record<string, string> = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 't1-8a1-oauth-'))
  states.push(stateDir)
  const migrated = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--config', CONFIG, '--local', '--persist-to', stateDir],
    { cwd: DIR, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdout: 'pipe', stderr: 'pipe' },
  )
  if (migrated.exitCode !== 0) throw new Error(`Local migrations failed: ${migrated.stderr.toString()}`)
  const s = await startDevServer({
    config: CONFIG,
    stateDir,
    vars: {
      ACCESS_TEAM_DOMAIN: ACCESS_HOST,
      ACCESS_AUD,
      BOOTSTRAP_OWNER_EMAIL: OWNER_EMAIL,
      FIXTURE_JWKS: JSON.stringify({ keys: [key.jwk] }),
      ...extra,
    },
  })
  servers.push(s)
  return s
}

beforeAll(async () => {
  key = makeSigningKey()
  server = await start()
  frozen = await start({ WRITE_FREEZE: '1' })
}, 120_000)

afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()))
  for (const dir of states) rmSync(dir, { recursive: true, force: true })
})

const jwt = () => ({ 'Cf-Access-Jwt-Assertion': key.sign(accessClaims()) })
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  return { verifier, challenge }
}

async function register(s: DevServer) {
  const res = await fetch(`${s.base}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Workerd Agent',
      redirect_uris: ['http://127.0.0.1:7777/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
    }),
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

async function consent(s: DevServer, clientId: string, scope: string) {
  const { verifier, challenge } = await pkce()
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'http://127.0.0.1:7777/callback',
    scope,
    state: 's1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  const page = await fetch(`${s.base}/oauth/authorize?${params}`, { headers: jwt() })
  expect(page.status).toBe(200)
  const html = await page.text()
  const data = JSON.parse(
    /<script type="application\/json" id="oauth-consent-data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? 'null',
  ) as {
    handle: string
    scopes: string[]
  }
  expect(html).toContain('<div id="root">') // 本物の画面の殻（静的ファイル）に埋めてある
  const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0]
  const body = new URLSearchParams({ handle: data.handle, decision: 'approve' })
  for (const sc of data.scopes) body.append('scope', sc)
  const approved = await fetch(`${s.base}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...jwt(), Cookie: cookie, Origin: s.base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  expect(approved.status).toBe(302)
  const code = new URL(approved.headers.get('Location') ?? '').searchParams.get('code') ?? ''
  return { code, verifier }
}

const token = (s: DevServer, form: Record<string, string>) =>
  fetch(`${s.base}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  })

const ledger = async (s: DevServer) =>
  (await (await fetch(`${s.base}/__t1_8a1/ledger`)).json()) as Record<string, number>

const mcp = (s: DevServer, bearer?: string) =>
  fetch(`${s.base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })

describe('workerd: OAuth issuer through the real Worker entry', () => {
  test('register → consent with a real Access JWT → exchange → /mcp → refresh → revoke', async () => {
    const clientId = await register(server)
    const { code, verifier } = await consent(server, clientId, 'artifacts:read artifacts:write offline_access')
    const exchanged = await token(server, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
    })
    expect(exchanged.status).toBe(200)
    const t = (await exchanged.json()) as { access_token: string; refresh_token: string; resource: string }
    expect(t.resource).toBe(`${server.base}/mcp`)

    const anonymous = await mcp(server)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
    // トークンを確かめた後、T1-8a2 の MCP の入口に届く（道具の一覧が返る）。
    const reached = await mcp(server, t.access_token)
    expect(reached.status).toBe(200)
    expect(await reached.text()).toContain('"tools"')

    const refreshed = await token(server, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: t.refresh_token,
    })
    expect(refreshed.status).toBe(200)
    const r = (await refreshed.json()) as { access_token: string; refresh_token: string }
    // 直前の世代の更新券を、すぐ（30秒の猶予の内に）もう一度 → 許可は止めず「待って」（503）。新しい券は出ない
    // （SPEC v03 7.3 の見直し。30秒を過ぎた再利用で許可ごと止まることは、bun のテスト（oauth/flow.test.ts）で時計を
    // 進めて確かめる）。
    const soon = await token(server, { grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refresh_token })
    expect(soon.status).toBe(503)
    expect(await soon.text()).not.toContain('access_token')
    expect((await mcp(server, r.access_token)).status).toBe(200)
    expect((await ledger(server)).revoked).toBe(0)

    // 同意し直して、持ち主のクライアントが取り消す（/oauth/revoke）。
    const again = await consent(server, clientId, 'artifacts:read')
    const t2 = (await (
      await token(server, {
        grant_type: 'authorization_code',
        client_id: clientId,
        code: again.code,
        code_verifier: again.verifier,
      })
    ).json()) as { access_token: string }
    expect((await mcp(server, t2.access_token)).status).toBe(200)
    const revoked = await fetch(`${server.base}/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: t2.access_token, client_id: clientId }),
    })
    expect(revoked.status).toBe(200)
    expect((await mcp(server, t2.access_token)).status).toBe(401)
  }, 60_000)

  test('eight simultaneous exchanges of one code on real D1 and KV: at most one gets tokens; the code is used once', async () => {
    const clientId = await register(server)
    const { code, verifier } = await consent(server, clientId, 'artifacts:read offline_access')
    const before = await ledger(server)
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        token(server, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier }),
      ),
    )
    const ok = results.filter((res) => res.status === 200)
    expect(ok.length).toBeLessThanOrEqual(1)
    const after = await ledger(server)
    expect(after.usedCodes - before.usedCodes).toBe(1)
    expect(after.revoked - before.revoked).toBe(1) // 2回目以降の交換で、その許可は止まる
    for (const res of ok)
      expect((await mcp(server, ((await res.json()) as { access_token: string }).access_token)).status).toBe(401)
  }, 60_000)

  test('discovery: issuer and endpoints come from PUBLIC_ORIGIN; CIMD is on (global_fetch_strictly_public); revocation is /oauth/revoke', async () => {
    const meta = (await (await fetch(`${server.base}/.well-known/oauth-authorization-server`)).json()) as Record<
      string,
      unknown
    >
    expect(meta).toMatchObject({
      issuer: server.base,
      authorization_endpoint: `${server.base}/oauth/authorize`,
      token_endpoint: `${server.base}/oauth/token`,
      registration_endpoint: `${server.base}/oauth/register`,
      revocation_endpoint: `${server.base}/oauth/revoke`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ['S256'],
    })
    const prm = (await (await fetch(`${server.base}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<
      string,
      unknown
    >
    expect(prm).toMatchObject({ resource: `${server.base}/mcp`, authorization_servers: [server.base] })
  })

  test('the /oauth/* answers: machine paths by the library, /oauth/authorize by the consent page, misspellings by neither', async () => {
    const answers: Record<string, string> = {}
    const probe = async (method: string, path: string) => {
      const res = await fetch(`${server.base}${path}`, { method, redirect: 'manual', headers: { Origin: server.base } })
      const text = await res.text()
      const by = text.includes('oauth-consent-data')
        ? 'consent page'
        : text.includes('error_description')
          ? 'library'
          : text.includes('"not_found"')
            ? 'app 404'
            : text.includes('<div id="root">')
              ? 'web app shell'
              : 'other'
      answers[`${method} ${path}`] = `${res.status} ${by}`
      return by
    }
    for (const path of ['/oauth/token', '/oauth/register', '/oauth/revoke'])
      expect(await probe('POST', path)).toBe('library')
    expect(await probe('GET', '/oauth/authorize')).toBe('consent page')
    for (const path of [
      '/oauth/TOKEN',
      '/oauth/token/',
      '/oauth/Register',
      '/oauth/revoke/',
      '/oauth/authorize/',
      '/oauth/other',
    ]) {
      for (const method of ['GET', 'POST']) expect(['library', 'consent page']).not.toContain(await probe(method, path))
    }
    console.log('oauth answers:', JSON.stringify(answers))
  }, 60_000)

  test('WRITE_FREEZE: registration, exchange, refresh and consent answer 503; /oauth/revoke is let through (SPEC v03 6.1)', async () => {
    const results = await Promise.all([
      fetch(`${frozen.base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:1/cb'] }),
      }),
      token(frozen, { grant_type: 'authorization_code', client_id: 'x', code: 'a:b:c', code_verifier: 'v' }),
      token(frozen, { grant_type: 'refresh_token', client_id: 'x', refresh_token: 'a:b:c' }),
      fetch(`${frozen.base}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'token=x&client_id=x',
      }),
      fetch(`${frozen.base}/oauth/authorize?client_id=x`, { headers: jwt() }),
      fetch(`${frozen.base}/oauth/authorize`, {
        method: 'POST',
        headers: { ...jwt(), Origin: frozen.base, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'handle=x',
      }),
    ])
    // 取り消し（4番目）だけは書き込み止めの例外。知らないクライアントなので、ライブラリが断る（503 ではない）。
    const statuses = results.map((r) => r.status)
    expect([...statuses.slice(0, 3), ...statuses.slice(4)]).toEqual([503, 503, 503, 503, 503])
    expect(statuses[3]).not.toBe(503)
    expect(await ledger(frozen)).toMatchObject({ consents: 0, grants: 0 })
  })
})
