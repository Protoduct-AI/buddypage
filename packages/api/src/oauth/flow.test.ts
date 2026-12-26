// OAuth の発行元（T1-8a1）: 同意・コード・更新・取り消し・`/mcp` の確かめ。
// テストの名前の頭の記号は、試作D の文書の項目（8.x は8章、9.x は9章、H は追記の重い指摘、M は中くらい）。
// 対応表は、作業 T1-8a1（OAuth の発行元）の調べにある。
//
// 断られる要求のテストは、台帳（D1）の行数と KV が変わらないこと、正規の利用者の券が生きていることまで確かめる。

import { afterEach, describe, expect, mock, setSystemTime, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sha256Hex } from '../db/hash'
import {
  ORIGIN,
  TEST_NOT_ADMITTED_HEADER,
  TEST_SIGNUP_LIMITED_HEADER,
  TEST_DELETION_PENDING_HEADER,
  TEST_PERSON_HEADER,
  type World,
  makeWorld,
  pkce,
} from '../test/oauth-kit'

afterEach(() => setSystemTime())

const READ_WRITE_OFFLINE = 'artifacts:read artifacts:write offline_access'

/** KV の中身の写し（キーと値）。 */
const kvSnapshot = (w: World) => JSON.stringify([...w.kv.store.entries()].map(([k, v]) => [k, v.value]).sort())

/** 正規の利用者の券が、まだ生きているか（`/mcp` が通り、更新もできる）。 */
async function expectAlive(
  w: World,
  c: { clientId: string; access_token: string; refresh_token?: string },
  extra: Record<string, string> = {},
) {
  expect((await w.caller(c.access_token)).status).toBe(200)
  if (c.refresh_token) {
    const res = await w.refresh(c.clientId, c.refresh_token, extra)
    expect(res.status).toBe(200)
    const next = (await res.json()) as { access_token: string; refresh_token: string }
    c.access_token = next.access_token
    c.refresh_token = next.refresh_token
  }
}

/** 断られる要求が、台帳と KV を変えず、正規の券を止めないこと。 */
async function expectNothingChanged(w: World, before: { rows: ReturnType<World['ledgerRows']>; kv: string }) {
  expect(w.ledgerRows()).toEqual(before.rows)
  expect(kvSnapshot(w)).toBe(before.kv)
}

const snapshot = (w: World) => ({ rows: w.ledgerRows(), kv: kvSnapshot(w) })

describe('consent page (8.4, 8.14, 9.7)', () => {
  test('TK-7 a person the signup gate did not admit gets the signup_closed view (403), not the sign-in loop, and nothing is written', async () => {
    const w = await makeWorld(mock.module)
    const { client_id } = await w.register()
    const before = snapshot(w)
    const { challenge } = await pkce()
    const res = await w.call(
      `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`,
      { headers: { [TEST_NOT_ADMITTED_HEADER]: '1' } },
    )
    expect(res.status).toBe(403)
    const html = await res.text()
    expect(html).toContain('"code":"signup_closed"')
    expect(html).not.toContain('"kind":"signin"')
    await expectNothingChanged(w, before)
  })

  test('TU-6 a new person over the sign-up cap gets the signup_limited view (429, Retry-After), not the sign-in loop, and nothing is written', async () => {
    const w = await makeWorld(mock.module)
    const { client_id } = await w.register()
    const before = snapshot(w)
    const { challenge } = await pkce()
    const res = await w.call(
      `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`,
      { headers: { [TEST_SIGNUP_LIMITED_HEADER]: '1' } },
    )
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('3600')
    const html = await res.text()
    expect(html).toContain('"code":"signup_limited"')
    expect(html).not.toContain('"kind":"signin"')
    await expectNothingChanged(w, before)
  })

  test('TK-5 a person in the deletion grace period gets the deletion_pending view (403), not the sign-in loop, and nothing is written', async () => {
    const w = await makeWorld(mock.module)
    const { client_id } = await w.register()
    const before = snapshot(w)
    const { challenge } = await pkce()
    const res = await w.call(
      `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`,
      { headers: { [TEST_DELETION_PENDING_HEADER]: '1' } },
    )
    expect(res.status).toBe(403)
    const html = await res.text()
    expect(html).toContain('"code":"deletion_pending"')
    expect(html).not.toContain('"kind":"signin"')
    await expectNothingChanged(w, before)
  })

  test('TK-6 a person who has not agreed to the current terms gets terms_required (403), and nothing is written; Access people are not asked', async () => {
    const pendingDoc = { kind: 'terms', title: '利用規約', version: '2026-11-30', url: '/legal/terms', changes: null }
    let answer: unknown = [{ ...pendingDoc, state: 'updated' }]
    let asked = 0
    const terms = {
      pending: async () => {
        asked++
        if (answer instanceof Error) throw answer
        return answer
      },
      accept: async () => 'ok',
    }
    const w = await makeWorld(mock.module, { terms })
    await w.person('u-cloud', { provider: 'clerk', name: 'Mio', email: null })
    await w.person('u-1')
    const { client_id } = await w.register()
    const before = snapshot(w)
    const { challenge } = await pkce()
    const url = `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`
    const open = (who: string) => w.call(url, { headers: { [TEST_PERSON_HEADER]: who } })

    // 版が上がっただけ（updated）でも、新しい許可は、先に画面で同意してから。
    for (const state of ['updated', 'first']) {
      answer = [{ ...pendingDoc, state }]
      const res = await open(`${'clerk'}:u-cloud`)
      expect(res.status).toBe(403)
      expect(await res.text()).toContain('"code":"terms_required"')
    }
    // 確かめられない・読めない答えは、閉じる側（503）。
    for (const broken of [new Error('down'), [{ ...pendingDoc, url: '//evil.test', state: 'first' }], 'yes']) {
      answer = broken
      const res = await open(`${'clerk'}:u-cloud`)
      expect(res.status).toBe(503)
      expect(await res.text()).toContain('"code":"unavailable"')
    }
    await expectNothingChanged(w, before)

    // 同意済みなら、いつもの同意の画面。Access の人には聞かない。
    answer = []
    expect((await open(`${'clerk'}:u-cloud`)).status).toBe(200)
    const askedBefore = asked
    answer = [{ ...pendingDoc, state: 'first' }]
    expect((await open('access:u-1')).status).toBe(200)
    expect(asked).toBe(askedBefore)
  })

  test('8.14 GET without sign-in shows the sign-in view and writes nothing; POST without sign-in grants nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const before = snapshot(w)
    const { challenge } = await pkce()
    const res = await w.call(
      `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`,
    )
    expect(res.status).toBe(401)
    expect(w.consent).toBeDefined()
    const html = await res.text()
    expect(html).toContain('"kind":"signin"')
    await expectNothingChanged(w, before)

    // 開いた後でログアウトして（試作D の 9章の 8: 開いたままの画面を押す）、押しても許可されない。
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const rows = w.ledgerRows()
    const post = await w.call('/oauth/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Cookie: opened.cookie },
      body: new URLSearchParams({ handle: String(opened.data?.handle), decision: 'approve', scope: 'artifacts:read' }),
    })
    expect(post.status).toBe(401)
    expect(post.headers.get('Location')).toBeNull()
    expect(w.ledgerRows()).toEqual(rows) // 同意の記録も消えていない（本人がログインし直せば押せる）
  })

  test('8.14 the page shows the client name (made harmless), the redirect host, the scopes and the signed-in person', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1', { name: 'はるか', email: 'haruka@example.com' })
    const bidi = String.fromCharCode(0x202e)
    const nul = String.fromCharCode(0)
    const { client_id } = await w.register({ client_name: `  <img src=x onerror=alert(1)>${bidi}Evil${nul}\n Agent  ` })
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: READ_WRITE_OFFLINE })
    expect(opened.res.status).toBe(200)
    expect(opened.res.headers.get('Cache-Control')).toBe('no-store')
    // 枠に入れさせない（同意の画面の乗っ取り）。
    expect(opened.res.headers.get('X-Frame-Options')).toBe('DENY')
    expect(opened.res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(opened.data).toMatchObject({
      kind: 'consent',
      client: { name: '<img src=x onerror=alert(1)>Evil Agent', domain: null },
      redirectHost: '127.0.0.1',
      redirectIsLoopback: true,
      scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
      person: { name: 'はるか', email: 'haruka@example.com' },
    })
    // HTML の中に、閉じる `<script>` を作らせない（文字は JSON の中で逃がしてある）。
    expect(opened.html).not.toContain('<img src=x')
    expect(opened.html).toContain('\\u003cimg src=x')
  })

  test('9.14 a person without an email is shown by name only (no email is made up)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-cloud', { provider: 'clerk', name: 'Mio', email: null })
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({
      clientId: client_id,
      userId: 'u-cloud',
      personHeader: `${'clerk'}:u-cloud`,
      challenge,
      scope: 'artifacts:read',
    })
    expect(opened.data).toMatchObject({ person: { name: 'Mio', email: null } })
  })

  test('8.4 a POST without this browser cookie consumes nothing; the real browser can still approve', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const handle = String(opened.data?.handle)
    const before = w.ledgerRows()
    for (const cookie of ['', `${opened.cookie.split('=')[0]}=wrong-value`]) {
      const res = await w.submitConsent({ handle, cookie, userId: 'u-1', scopes: ['artifacts:read'] })
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('"code":"expired"')
      expect(w.ledgerRows()).toEqual(before)
    }
    const ok = await w.submitConsent({ handle, cookie: opened.cookie, userId: 'u-1', scopes: ['artifacts:read'] })
    expect(ok.status).toBe(302)
    expect(new URL(ok.headers.get('Location') ?? '').searchParams.get('code')).toBeTruthy()
    // 1回きり: 同じ画面をもう一度押しても、何も起きない。
    const again = await w.submitConsent({ handle, cookie: opened.cookie, userId: 'u-1', scopes: ['artifacts:read'] })
    expect(again.status).toBe(400)
  })

  test('8.4 / 9.7 another person signed in on POST: nothing is granted and the page is shown again to them', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    await w.person('u-2')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const grantsBefore = w.ledgerRows().grants
    const res = await w.submitConsent({
      handle: String(opened.data?.handle),
      cookie: opened.cookie,
      userId: 'u-2',
      scopes: ['artifacts:read'],
    })
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toStartWith('/oauth/authorize?')
    expect(w.ledgerRows().grants).toBe(grantsBefore)
    // 同じ ID でも、ログインの方式が違えば別の人（結びつきは「方式＋利用者＋組織」）。
    const opened2 = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const res2 = await w.submitConsent({
      handle: String(opened2.data?.handle),
      cookie: opened2.cookie,
      userId: 'u-1',
      personHeader: `${'clerk'}:u-1`,
      scopes: ['artifacts:read'],
    })
    expect(res2.status).toBe(303)
    expect(w.ledgerRows().grants).toBe(grantsBefore)
  })

  test('9.7 the binding includes the org: the same person whose org changed is shown the page again', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const row = w.d1.sqlite.query('SELECT org_id FROM oauth_consents').get() as { org_id: string | null }
    expect(row.org_id).toBeTruthy()
    // 組織が替わった（ここでは、記録の組織を別のものに書き換えて同じ状況を作る）。
    w.d1.sqlite.run(
      "INSERT INTO orgs (id, kind, name, external_sharing_enabled, created_at, updated_at) VALUES ('org-other', 'team', 'o', 1, 0, 0)",
    )
    w.d1.sqlite.run("UPDATE oauth_consents SET org_id = 'org-other'")
    const res = await w.submitConsent({
      handle: String(opened.data?.handle),
      cookie: opened.cookie,
      userId: 'u-1',
      scopes: ['artifacts:read'],
    })
    expect(res.status).toBe(303)
    expect(w.ledgerRows().grants).toBe(0)
  })

  test('8.4 a scope that was not on the page is refused, and nothing is granted', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    // 更新の方式を名乗らないクライアント（offline_access は画面に出ない）。
    const { client_id } = await w.register({ grant_types: ['authorization_code'] })
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    for (const extra of ['artifacts:write', 'artifacts:delete', 'offline_access', 'admin']) {
      const again = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
      const res = await w.submitConsent({
        handle: String(again.data?.handle),
        cookie: again.cookie,
        userId: 'u-1',
        scopes: ['artifacts:read', extra],
      })
      expect([extra, res.status]).toEqual([extra, 400])
    }
    expect(w.ledgerRows().grants).toBe(0)
    expect(opened.data?.scopes).toEqual(['artifacts:read'])
  })

  test('8.4 artifacts:delete is never put on the page; with no scope requested, the page asks for reading only', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const del = await w.openConsent({
      clientId: client_id,
      userId: 'u-1',
      challenge,
      scope: 'artifacts:delete artifacts:write',
    })
    // 更新の方式を名乗るクライアントには、頼まれなくても「離れている間も使う」を足して見せる（下の 2026-12-21）。
    expect(del.data?.scopes).toEqual(['artifacts:read', 'artifacts:write', 'offline_access'])
    const none = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge })
    expect(none.data?.scopes).toEqual(['artifacts:read'])
  })

  // 2026-12-21: ChatGPT は資源の説明の scopes_supported（offline_access を含まない）だけを頼むので、更新券が出ず、
  // 1時間で切れていた。更新の方式を名乗るクライアントには、画面で「離れている間も使う」を選べるようにする。
  test('2026-12-21 a refresh-capable client that did not ask for offline_access is offered it; ticked gives a refresh token, unticked does not', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const asked = 'artifacts:read artifacts:write comments:reply sharing:write'
    const { challenge } = await pkce()
    const { client_id } = await w.register()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: asked })
    expect(opened.data?.scopes).toEqual([
      'artifacts:read',
      'artifacts:write',
      'comments:reply',
      'sharing:write',
      'offline_access',
    ])
    const kept = await w.connect({
      userId: 'u-1',
      clientId: client_id,
      scope: asked,
      scopes: ['artifacts:write', 'offline_access'],
    })
    expect(kept.scope.split(' ').sort()).toEqual(['artifacts:read', 'artifacts:write', 'offline_access'])
    expect(typeof kept.refresh_token).toBe('string')
    expect((await w.refresh(client_id, kept.refresh_token ?? '')).status).toBe(200)
    const session = await w.connect({ userId: 'u-1', clientId: client_id, scope: asked, scopes: ['artifacts:write'] })
    expect(session.refresh_token).toBeUndefined()
    expect(session.scope.split(' ').sort()).toEqual(['artifacts:read', 'artifacts:write'])
  })

  test('2026-12-21 offline_access is not offered to a client without the refresh_token grant, nor when no scope or only unsupported scopes were asked for', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { challenge } = await pkce()
    const plain = await w.register({ grant_types: ['authorization_code'] })
    const a = await w.openConsent({
      clientId: plain.client_id,
      userId: 'u-1',
      challenge,
      scope: 'artifacts:read artifacts:write',
    })
    expect(a.data?.scopes).toEqual(['artifacts:read', 'artifacts:write'])
    const capable = await w.register()
    const b = await w.openConsent({ clientId: capable.client_id, userId: 'u-1', challenge })
    expect(b.data?.scopes).toEqual(['artifacts:read'])
    // 扱えない範囲だけを頼んだときは、更新の方式を名乗っていても、今までどおり断る（読む権限と更新券の画面を出さない）。
    const other = await w.openConsent({ clientId: capable.client_id, userId: 'u-1', challenge, scope: 'openid email' })
    expect(other.res.status).toBe(302)
    expect(new URL(other.res.headers.get('Location') ?? '').searchParams.get('error')).toBe('invalid_scope')
  })

  test('8.4 deny sends access_denied back to the registered redirect URI and grants nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const res = await w.submitConsent({
      handle: String(opened.data?.handle),
      cookie: opened.cookie,
      userId: 'u-1',
      decision: 'deny',
    })
    expect(res.status).toBe(302)
    const to = new URL(res.headers.get('Location') ?? '')
    expect(`${to.origin}${to.pathname}`).toBe('http://127.0.0.1:7777/callback')
    expect(to.searchParams.get('error')).toBe('access_denied')
    expect(w.ledgerRows().grants).toBe(0)
  })

  test('8.4 the consent POST must come from the app origin (CSRF); another origin is refused before anything is consumed', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    const before = w.ledgerRows()
    for (const origin of ['https://evil.example', null]) {
      const res = await w.submitConsent({
        handle: String(opened.data?.handle),
        cookie: opened.cookie,
        userId: 'u-1',
        origin,
        scopes: ['artifacts:read'],
      })
      expect(res.status).toBe(403)
      expect(w.ledgerRows()).toEqual(before)
    }
  })
})

// TX-1b（守りの一覧 A6・N2）: 本体の cookie は、ほかのホスト（中身の Worker など）に届かない形で出す。
describe('cookies the app sets stay on its own host (A6)', () => {
  test('A6 the Set-Cookie the consent page really sends has no Domain, and is __Host-, Secure, Path=/ and HttpOnly', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    expect(opened.res.status).toBe(200)
    const cookies = opened.res.headers.getSetCookie()
    expect(cookies.length).toBeGreaterThan(0)
    for (const cookie of cookies) {
      const [pair = '', ...rest] = cookie.split(';').map((s) => s.trim())
      const attrs = rest.map((a) => a.toLowerCase())
      expect({ cookie, name: pair.split('=')[0]?.startsWith('__Host-') }).toEqual({ cookie, name: true })
      expect({ cookie, domain: attrs.filter((a) => a.startsWith('domain')) }).toEqual({ cookie, domain: [] })
      expect({ cookie, secure: attrs.includes('secure'), httpOnly: attrs.includes('httponly') }).toEqual({
        cookie,
        secure: true,
        httpOnly: true,
      })
      expect({ cookie, path: attrs.filter((a) => a.startsWith('path=')) }).toEqual({ cookie, path: ['path=/'] })
    }
  })

  test('A6 the consent page is the only source that sets a cookie (a new Set-Cookie must be added to this check)', () => {
    const root = join(import.meta.dir, '..')
    const setters: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !path.includes(`${join(root, 'test')}/`)) {
          const text = readFileSync(path, 'utf8')
          if (/set-cookie|\bsetCookie\b|\bsetSignedCookie\b/i.test(text)) setters.push(path.slice(root.length + 1))
        }
      }
    }
    walk(root)
    expect(setters.sort()).toEqual(['oauth/consent.ts'])
  })
})

describe('authorization request (8.11, 9.15)', () => {
  test('8.11 PKCE with S256 is required for every client, also one that has a client secret; plain is refused', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const confidential = await w.register({ token_endpoint_auth_method: 'client_secret_basic' })
    expect(confidential.client_secret).toBeTruthy()
    const before = w.ledgerRows()
    const none = await w.openConsent({ clientId: confidential.client_id, userId: 'u-1', scope: 'artifacts:read' })
    expect(none.res.status).toBe(302)
    expect(new URL(none.res.headers.get('Location') ?? '').searchParams.get('error')).toBe('invalid_request')
    const plain = await w.openConsent({
      clientId: confidential.client_id,
      userId: 'u-1',
      scope: 'artifacts:read',
      challenge: 'x'.repeat(43),
      method: 'plain',
    })
    expect(plain.res.status).toBe(302)
    expect(new URL(plain.res.headers.get('Location') ?? '').searchParams.get('error')).toBe('invalid_request')
    expect(w.ledgerRows()).toEqual(before)
  })

  test('8.14 an unregistered redirect URI (other host, other path) is an error page and never a redirect', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    for (const redirectUri of ['https://evil.example/callback', 'http://127.0.0.1:7777/other']) {
      const r = await w.openConsent({
        clientId: client_id,
        userId: 'u-1',
        challenge,
        redirectUri,
        scope: 'artifacts:read',
      })
      expect(r.res.status).toBe(400)
      expect(r.res.headers.get('Location')).toBeNull()
      expect(r.html).toContain('"code":"invalid_request"')
    }
  })

  test('fix J: the consent page lets the form follow the redirect to this request’s redirect URI only (Chrome applies form-action to redirects)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: client_id, userId: 'u-1', challenge, scope: 'artifacts:read' })
    expect(opened.res.status).toBe(200)
    const csp = opened.res.headers.get('Content-Security-Policy') ?? ''
    const formAction = csp.split('; ').find((d) => d.startsWith('form-action '))
    expect(formAction).toBe("form-action 'self' http://127.0.0.1:7777")
    // ほかの決まりは、そのまま。
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';")
    // ログインしていない人の案内の画面には、足さない（戻り先を確かめる前なので）。
    const signedOut = await w.call(
      `/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent('http://127.0.0.1:7777/callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=artifacts:read`,
    )
    expect(signedOut.status).toBe(401)
    expect(
      signedOut.headers
        .get('Content-Security-Policy')
        ?.split('; ')
        .find((d) => d.startsWith('form-action ')),
    ).toBe("form-action 'self'")
  })

  test('9.15 a loopback client may come back on another port; host and path must still match', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { verifier, challenge } = await pkce()
    const opened = await w.openConsent({
      clientId: client_id,
      userId: 'u-1',
      challenge,
      redirectUri: 'http://127.0.0.1:51234/callback',
      scope: 'artifacts:read',
    })
    expect(opened.res.status).toBe(200)
    // 直し J: この依頼の戻り先（ポートまで）だけを form-action に足す。道や問いは入れない。
    expect(
      opened.res.headers
        .get('Content-Security-Policy')
        ?.split('; ')
        .find((d) => d.startsWith('form-action ')),
    ).toBe("form-action 'self' http://127.0.0.1:51234")
    const approved = await w.submitConsent({
      handle: String(opened.data?.handle),
      cookie: opened.cookie,
      userId: 'u-1',
      scopes: ['artifacts:read'],
    })
    const location = new URL(approved.headers.get('Location') ?? '')
    expect(location.port).toBe('51234')
    const code = location.searchParams.get('code') ?? ''
    expect(
      (await w.exchange(client_id, code, verifier, { redirect_uri: 'http://127.0.0.1:51234/callback' })).status,
    ).toBe(200)
  })

  test('9.15 with PKCE the redirect URI may be left out of the token request; if sent, it must match', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const a = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    expect((await w.exchange(client_id, a.code, a.verifier)).status).toBe(200)
    const b = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const before = snapshot(w)
    const wrong = await w.exchange(client_id, b.code, b.verifier, { redirect_uri: 'http://127.0.0.1:7777/other' })
    expect(wrong.status).toBe(400)
    await expectNothingChanged(w, before)
    expect((await w.exchange(client_id, b.code, b.verifier)).status).toBe(200)
  })
})

describe('authorization code (8.3, 8.6, H1)', () => {
  test('8.6 a second exchange of a redeemed code by the owning client ends the grant at once', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const replay = await w.exchange(c.clientId, c.code, c.verifier)
    expect(replay.status).toBe(400)
    expect((await replay.json()) as { error: string }).toMatchObject({ error: 'invalid_grant' })
    const grant = w.d1.sqlite.query('SELECT revoked_at, revoke_reason FROM oauth_grants').get() as {
      revoked_at: number | null
      revoke_reason: string
    }
    expect(grant.revoke_reason).toBe('code_replayed')
    expect((await w.caller(c.access_token)).status).toBe(401)
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
  })

  test('8.6 a replay seen only by the ledger (KV has not caught up) also ends the grant', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { code, verifier } = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    w.kv.freezeReads('grant:') // KV のこの拠点は、交換の前の許可を見せ続ける
    expect((await w.exchange(client_id, code, verifier)).status).toBe(200)
    const replay = await w.exchange(client_id, code, verifier)
    expect(replay.status).toBe(400)
    const grant = w.d1.sqlite.query('SELECT revoke_reason FROM oauth_grants').get() as { revoke_reason: string }
    expect(grant.revoke_reason).toBe('code_replayed')
  })

  test('H1 / 8.3 refused before or at client authentication: KV and D1 stay the same and the real tokens keep working', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const owner = await w.register({ token_endpoint_auth_method: 'client_secret_post' })
    const secret = owner.client_secret ?? ''
    const { code, verifier } = await w.consentFor({
      clientId: owner.client_id,
      userId: 'u-1',
      scope: READ_WRITE_OFFLINE,
    })
    const first = await w.exchange(owner.client_id, code, verifier, { client_secret: secret })
    expect(first.status).toBe(200)
    const live = {
      clientId: owner.client_id,
      ...((await first.json()) as { access_token: string; refresh_token: string }),
    }
    const used = { grant_type: 'authorization_code', code, code_verifier: verifier }
    const basic = (id: string, s: string) => `Basic ${btoa(`${id}:${s}`)}`
    const before = snapshot(w)
    const attempts: [string, Response][] = [
      ['no client id', await w.token({ ...used })],
      ['wrong secret', await w.token({ ...used, client_id: owner.client_id, client_secret: 'wrong' })],
      ['missing secret', await w.token({ ...used, client_id: owner.client_id })],
      ['Basic, wrong secret', await w.token({ ...used }, { Authorization: basic(owner.client_id, 'wrong') })],
      ['Basic, malformed', await w.token({ ...used }, { Authorization: 'Basic !!!' })],
      [
        'two methods',
        await w.token(
          { ...used, client_id: owner.client_id, client_secret: secret },
          { Authorization: basic(owner.client_id, secret) },
        ),
      ],
      ['unknown client', await w.token({ ...used, client_id: 'nobody' })],
      [
        'repeated code',
        await w.call('/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `grant_type=authorization_code&client_id=${owner.client_id}&client_secret=${secret}&code=${encodeURIComponent(code)}&code=x&code_verifier=${verifier}`,
        }),
      ],
      [
        'not a form',
        await w.call('/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...used, client_id: owner.client_id }),
        }),
      ],
    ]
    for (const [name, res] of attempts) expect([name, res.status >= 400 && res.status < 500]).toEqual([name, true])
    await expectNothingChanged(w, before)
    await expectAlive(w, live, { client_secret: secret })
  })

  test('H1 a redeemed code sent by another client, or a forged code with the real grant id, changes nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const other = await w.register()
    const [user, grant] = c.code.split(':')
    const before = snapshot(w)
    expect((await w.exchange(other.client_id, c.code, c.verifier)).status).toBe(400)
    expect((await w.exchange(c.clientId, `${user}:${grant}:forged`, c.verifier)).status).toBe(400)
    expect((await w.exchange(c.clientId, `${user}:nothere:forged`, c.verifier)).status).toBe(400)
    await expectNothingChanged(w, before)
    await expectAlive(w, c)
  })

  test('8.6 a wrong PKCE verifier is refused and the code is not used up', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { code, verifier } = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    const before = snapshot(w)
    expect((await w.exchange(client_id, code, 'x'.repeat(43))).status).toBe(400)
    await expectNothingChanged(w, before)
    expect((await w.exchange(client_id, code, verifier)).status).toBe(200)
  })

  test('8.6 an expired code is refused (595 s works, 605 s does not)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const a = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    setSystemTime(new Date(t0 + 595_000))
    expect((await w.exchange(client_id, a.code, a.verifier)).status).toBe(200)
    setSystemTime(new Date(t0 + 600_000))
    const b = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: 'artifacts:read' })
    setSystemTime(new Date(t0 + 600_000 + 605_000))
    expect((await w.exchange(client_id, b.code, b.verifier)).status).toBe(400)
  })

  test('8.6 eight simultaneous exchanges of one code: at most one gets tokens, the code is used once, and the grant ends', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { code, verifier } = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: READ_WRITE_OFFLINE })
    // ライブラリの KV の書き込みを遅らせ、8つ全部がライブラリの確かめを通って、台帳の印まで届くようにする（必ず重なる）。
    w.kv.delayPuts(50, (key) => key.startsWith('grant:'))
    w.d1.resetCounts()
    const results = await Promise.all(Array.from({ length: 8 }, () => w.exchange(client_id, code, verifier)))
    const claims = w.d1.statements.filter((s) => s.includes('UPDATE oauth_auth_codes SET used_at')).length
    expect(claims).toBe(8) // 8つとも台帳の1文まで来た（重なった）
    const ok = results.filter((r) => r.status === 200)
    expect(ok.length).toBeLessThanOrEqual(1)
    expect(w.ledgerRows().usedCodes).toBe(1)
    expect(
      (w.d1.sqlite.query('SELECT revoke_reason FROM oauth_grants').get() as { revoke_reason: string }).revoke_reason,
    ).toBe('code_replayed')
    for (const r of ok) {
      const t = (await r.json()) as { access_token: string }
      expect((await w.caller(t.access_token)).status).toBe(401)
    }
  })
})

describe('refresh tokens (8.5, 9.3–9.6, H2, H3)', () => {
  test('8.5 without offline_access there is no refresh token, and refresh is refused', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const clientId = (await w.register({ grant_types: ['authorization_code'] })).client_id
    const c = await w.connect({ userId: 'u-1', clientId, scope: 'artifacts:read artifacts:write' })
    expect(c.refresh_token).toBeUndefined()
    expect(w.ledgerRows().refresh).toBe(0)
    // 画面で offline_access の印を外した場合も。
    const d = await w.connect({ userId: 'u-1', scope: READ_WRITE_OFFLINE, scopes: ['artifacts:read'] })
    expect(d.refresh_token).toBeUndefined()
    expect(d.scope).toBe('artifacts:read')
  })

  test('8.5 each use rotates the pair; one current refresh token per grant; generations go up', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    let current = c.refresh_token ?? ''
    for (let i = 0; i < 3; i++) {
      const res = await w.refresh(c.clientId, current)
      expect(res.status).toBe(200)
      const next = (await res.json()) as { access_token: string; refresh_token: string }
      expect(next.refresh_token).not.toBe(current)
      expect((await w.caller(next.access_token)).status).toBe(200)
      current = next.refresh_token
    }
    const rows = w.d1.sqlite.query('SELECT generation, state FROM oauth_refresh_tokens ORDER BY generation').all() as {
      generation: number
      state: string
    }[]
    expect(rows).toEqual([
      { generation: 1, state: 'used' },
      { generation: 2, state: 'used' },
      { generation: 3, state: 'used' },
      { generation: 4, state: 'current' },
    ])
  })

  // SPEC v03 7.3 の見直し: 直前の世代の券が、同じクライアントから、世代が進んで30秒以内に来たら、許可を止めず
  // 「待って」（503）。新しい券は出さない。30秒を過ぎたら、今までどおり許可ごと止める（RFC 9700 4.14.2）。
  test('7.3 (1) the previous refresh token from the same client within 30 s: 503, the grant lives, no new tokens are issued', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const r1 = (await (await w.refresh(c.clientId, c.refresh_token ?? '')).json()) as {
      access_token: string
      refresh_token: string
    }
    const issued = () => (w.d1.sqlite.query('SELECT count(*) AS n FROM oauth_refresh_tokens').get() as { n: number }).n
    const before = { refresh: issued(), access: w.ledgerRows().access }
    setSystemTime(new Date(t0 + 29_000))
    const again = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(again.status).toBe(503)
    expect(again.headers.get('Retry-After')).toBeNull()
    const body = (await again.json()) as { error: string; fix: string }
    expect(body.error).toBe('temporarily_unavailable')
    expect(body.fix).toContain('Do not send this refresh token again')
    expect(w.ledgerRows().revoked).toBe(0)
    expect({ refresh: issued(), access: w.ledgerRows().access }).toEqual(before)
    await expectAlive(w, { clientId: c.clientId, ...r1 })
    setSystemTime()
  })

  test('7.3 (2) the previous refresh token after 30 s ends the whole grant (the current one too)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const r1 = (await (await w.refresh(c.clientId, c.refresh_token ?? '')).json()) as {
      access_token: string
      refresh_token: string
    }
    setSystemTime(new Date(t0 + 31_000))
    const reuse = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(reuse.status).toBe(400)
    expect(
      (w.d1.sqlite.query('SELECT revoke_reason FROM oauth_grants').get() as { revoke_reason: string }).revoke_reason,
    ).toBe('refresh_token_reused')
    expect((await w.caller(r1.access_token)).status).toBe(401)
    expect((await w.refresh(c.clientId, r1.refresh_token)).status).toBe(400)
    setSystemTime()
  })

  test('7.3 (3) a used refresh token two generations old ends the grant even within 30 s, although the library refuses it first', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const r1 = (await (await w.refresh(c.clientId, c.refresh_token ?? '')).json()) as { refresh_token: string }
    const r2 = (await (await w.refresh(c.clientId, r1.refresh_token)).json()) as {
      access_token: string
      refresh_token: string
    }
    w.d1.resetCounts()
    const old = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(old.status).toBe(400)
    // ライブラリは、台帳の印（コールバック）より前に断った。
    expect(w.d1.statements.some((s) => s.includes("SET state = 'pending'"))).toBe(false)
    expect(
      (w.d1.sqlite.query('SELECT revoke_reason FROM oauth_grants').get() as { revoke_reason: string }).revoke_reason,
    ).toBe('refresh_token_reused')
    expect((await w.caller(r2.access_token)).status).toBe(401)
    expect((await w.refresh(c.clientId, r2.refresh_token)).status).toBe(400)
  })

  test('7.3 (4) the grace is for the same client only: the previous token from another client gets nothing and changes nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const r1 = (await (await w.refresh(c.clientId, c.refresh_token ?? '')).json()) as {
      access_token: string
      refresh_token: string
    }
    const other = await w.register()
    const before = snapshot(w)
    const res = await w.refresh(other.client_id, c.refresh_token ?? '')
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain('access_token')
    await expectNothingChanged(w, before)
    await expectAlive(w, { clientId: c.clientId, ...r1 })
  })

  test('H3 an old refresh token sent by another client, or a made-up one, changes nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const r1 = (await (await w.refresh(c.clientId, c.refresh_token ?? '')).json()) as {
      access_token: string
      refresh_token: string
    }
    const r2 = (await (await w.refresh(c.clientId, r1.refresh_token)).json()) as {
      access_token: string
      refresh_token: string
    }
    const other = await w.register()
    const before = snapshot(w)
    const [user, grant] = (c.refresh_token ?? '').split(':')
    expect((await w.refresh(other.client_id, c.refresh_token ?? '')).status).toBe(400)
    expect((await w.refresh(other.client_id, r2.refresh_token)).status).toBe(400)
    expect((await w.refresh(c.clientId, `${user}:${grant}:made-up`)).status).toBe(400)
    await expectNothingChanged(w, before)
    await expectAlive(w, { clientId: c.clientId, ...r2 })
  })

  test('9.4 a lost response: an early retry with the old token waits (503), a later one ends the grant, and a new consent works', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(200) // 応答が届かなかったとする
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503) // すぐの送り直し（猶予の内）
    expect(w.ledgerRows().revoked).toBe(0)
    setSystemTime(new Date(t0 + 31_000))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400) // 猶予の後の送り直し
    expect(w.ledgerRows().revoked).toBe(1)
    setSystemTime()
    const again = await w.connect({ userId: 'u-1', clientId: c.clientId })
    await expectAlive(w, again)
  })

  test('9.5 eight simultaneous refreshes with one token: one wins, seven wait (503, no Retry-After), nothing is revoked', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.kv.delayPuts(50, (key) => key.startsWith('grant:'))
    const results = await Promise.all(Array.from({ length: 8 }, () => w.refresh(c.clientId, c.refresh_token ?? '')))
    w.kv.delayPuts(0)
    const statuses = results.map((r) => r.status).sort()
    expect(statuses).toEqual([200, 503, 503, 503, 503, 503, 503, 503])
    for (const r of results.filter((x) => x.status === 503)) {
      expect(r.headers.get('Retry-After')).toBeNull()
      const body = (await r.json()) as { error: string; fix: string }
      expect(body.error).toBe('temporarily_unavailable')
      expect(body.fix).toContain('Do not send this refresh token again')
    }
    expect(w.ledgerRows().revoked).toBe(0)
    const winner = (await results.find((r) => r.status === 200)?.json()) as {
      access_token: string
      refresh_token: string
    }
    await expectAlive(w, { clientId: c.clientId, ...winner })
  })

  test('9.5 a loser that sends the old token again soon waits again (503); after 30 s it is a reuse and the grant ends', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    w.kv.delayPuts(30, (key) => key.startsWith('grant:'))
    const [a, b] = await Promise.all([
      w.refresh(c.clientId, c.refresh_token ?? ''),
      w.refresh(c.clientId, c.refresh_token ?? ''),
    ])
    w.kv.delayPuts(0)
    expect([a.status, b.status].sort()).toEqual([200, 503])
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    expect(w.ledgerRows().revoked).toBe(0)
    setSystemTime(new Date(t0 + 31_000))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
    expect(w.ledgerRows().revoked).toBe(1)
    setSystemTime()
  })

  test('9.6 when the ledger cannot record a refresh: no tokens; "wait" for 30 s; then the same token works', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    w.d1.failWhen((sql) => sql.includes("SET state = 'rotating'"))
    const failed = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('access_token')
    w.d1.heal()
    setSystemTime(new Date(t0 + 29_000))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    setSystemTime(new Date(t0 + 31_000))
    const retried = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(retried.status).toBe(200)
    const next = (await retried.json()) as { access_token: string; refresh_token: string }
    expect(w.ledgerRows().revoked).toBe(0)
    await expectAlive(w, { clientId: c.clientId, ...next })
  })

  test('9.6 when the library fails after the claim, the claim is given back at once', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.kv.failPuts((key) => key.startsWith('grant:'))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    w.kv.failPuts(null)
    const res = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(res.status).toBe(200)
    expect(w.ledgerRows().revoked).toBe(0)
  })

  test('H2 a late request cannot release or complete a newer reservation (number and grant checked in one statement)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const book = w.provider.ledgerFor(w.env)
    const hash = await sha256Hex(c.refresh_token ?? '')
    const grantId = (w.d1.sqlite.query('SELECT id FROM oauth_grants').get() as { id: string }).id
    const t0 = Date.now()
    const a = await book.claimRefresh(hash, grantId, c.clientId, t0)
    expect(a.kind).toBe('claimed')
    expect((await book.claimRefresh(hash, grantId, c.clientId, t0 + 10_000)).kind).toBe('busy')
    const b = await book.claimRefresh(hash, grantId, c.clientId, t0 + 31_000)
    expect(b.kind).toBe('claimed')
    const aId = a.kind === 'claimed' ? a.reservationId : ''
    const bId = b.kind === 'claimed' ? b.reservationId : ''
    expect(await book.releaseRefresh(hash, aId, t0 + 32_000)).toBe(false)
    const fake = {
      oldHash: hash,
      newRefreshHash: await sha256Hex('n1'),
      accessHash: await sha256Hex('a1'),
      accessExpiresAt: t0 + 3_600_000,
      now: t0 + 32_000,
    }
    expect(await book.completeRefresh({ ...fake, reservationId: aId })).toBe(false)
    expect(w.ledgerRows().refresh).toBe(1) // 何も書いていない
    // 許可が止まっていれば、自分の予約でも確定できない。
    await book.revokeGrant(grantId, 'test', t0 + 33_000)
    expect(await book.completeRefresh({ ...fake, reservationId: bId, now: t0 + 34_000 })).toBe(false)
    expect(await book.releaseRefresh(hash, bId, t0 + 34_000)).toBe(false)
  })

  test('H2 a takeover after 30 s and a late completion: the late one gets nothing, and the user recovers clearly', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    // A: 予約した後、ライブラリの書き込みが遅れる。
    w.kv.delayPuts(150, (key) => key.startsWith('grant:'))
    const late = w.refresh(c.clientId, c.refresh_token ?? '')
    await new Promise((r) => setTimeout(r, 30))
    w.kv.delayPuts(0)
    // B: 30秒後、同じ券で引き継ぐ。
    setSystemTime(new Date(t0 + 31_000))
    const takeover = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(takeover.status).toBe(200)
    const b = (await takeover.json()) as { access_token: string; refresh_token: string }
    const a = await late
    expect(a.status).toBe(503) // 遅れた A は、券を受け取らない
    expect(await a.text()).not.toContain('refresh_token":')
    // 利用者に届いたのは B の券。アクセス券は両方で使える。
    expect((await w.caller(b.access_token)).status).toBe(200)
    // B の更新券は、ライブラリ（KV）が A の後継に上書きされたため通らない → はっきり「同意し直し」（invalid_grant）。
    // 台帳では B の券が「今の券」なので、再利用とは扱わない（許可は止めない。KV の反映の遅れで止めないため）。
    const next = await w.refresh(c.clientId, b.refresh_token)
    expect(next.status).toBe(400)
    expect(((await next.json()) as { error: string }).error).toBe('invalid_grant')
    expect(w.ledgerRows().revoked).toBe(0)
    // 同意し直せば、使える。古い許可は止まる。
    const again = await w.connect({ userId: 'u-1', clientId: c.clientId })
    await expectAlive(w, again)
    expect((await w.caller(b.access_token)).status).toBe(401)
  })
})

describe('revocation (8.3, 8.8, H1)', () => {
  test('8.3 / 8.8 only the owning client revokes; unknown and foreign tokens change nothing and add no row', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const other = await w.register()
    const before = snapshot(w)
    for (const tokenValue of [c.access_token, c.refresh_token ?? '', 'u-1:nothing:here', 'random']) {
      const res = await w.call('/oauth/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokenValue, client_id: other.client_id }),
      })
      expect(res.status).toBe(200)
    }
    for (let i = 0; i < 6; i++) {
      await w.call('/oauth/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: `u-1:fake${i}:x`, client_id: c.clientId }),
      })
    }
    await expectNothingChanged(w, before)
    await expectAlive(w, c)
  })

  test('8.8 the owner revoking an access token stops it at once even while KV still has it; a refresh token ends the grant', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.kv.freezeReads('token:') // KV がまだ古い（券がある）ように見える
    const res = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: c.access_token, client_id: c.clientId }),
    })
    expect(res.status).toBe(200)
    expect((await w.caller(c.access_token)).status).toBe(401)
    w.kv.thaw()
    // 更新券は、許可ごと。
    const d = await w.connect({ userId: 'u-1' })
    w.kv.freezeReads('')
    await w.call('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: d.refresh_token ?? '',
        client_id: d.clientId,
        token_type_hint: 'refresh_token',
      }),
    })
    expect((await w.caller(d.access_token)).status).toBe(401)
    w.kv.thaw()
  })

  test('H1 a 200 to a revocation means D1 has it too: Basic with a form-encoded client id ("+" is a space)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    // `agent one+two` という ID の、秘密を持つクライアント（Basic の中身は、フォームの符号化で `agent+one%2Btwo`）。
    const reg = await w.register({ token_endpoint_auth_method: 'client_secret_basic' })
    const record = JSON.parse(w.kv.store.get(`client:${reg.client_id}`)?.value ?? '{}') as Record<string, unknown>
    const id = 'agent one+two'
    w.kv.store.set(`client:${id}`, { value: JSON.stringify({ ...record, clientId: id }) })
    const basic = `Basic ${btoa(`agent+one%2Btwo:${reg.client_secret}`)}`
    const { code, verifier } = await w.consentFor({ clientId: id, userId: 'u-1', scope: 'artifacts:read' })
    const exchanged = await w.token(
      { grant_type: 'authorization_code', code, code_verifier: verifier },
      { Authorization: basic },
    )
    expect(exchanged.status).toBe(200)
    const t = (await exchanged.json()) as { access_token: string }
    const res = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic },
      body: new URLSearchParams({ token: t.access_token }),
    })
    expect(res.status).toBe(200)
    const row = w.d1.sqlite.query('SELECT revoked_at FROM oauth_access_tokens').get() as { revoked_at: number | null }
    expect(row.revoked_at).not.toBeNull()
  })

  test('H1 if D1 cannot record a revocation, the answer is 503, never 200', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.d1.failWhen((sql) => sql.includes('UPDATE oauth_access_tokens SET revoked_at'))
    const res = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: c.access_token, client_id: c.clientId }),
    })
    expect(res.status).toBe(503)
    w.d1.heal()
    // KV では消えたので、どちらにしても、もう通らない（両方が「よい」のときだけ通す）。
    expect((await w.caller(c.access_token)).status).toBe(401)
  })

  test('/oauth/revoke only revokes: a token request sent there is refused and changes nothing', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const before = snapshot(w)
    const res = await w.call('/oauth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: c.refresh_token ?? '',
        client_id: c.clientId,
      }),
    })
    expect(res.status).toBe(400)
    await expectNothingChanged(w, before)
  })
})

describe('re-consent (8.7, M1)', () => {
  test('8.7 re-consent (read+write → read only) ends the old grant in the same transaction; stale KV cannot keep it alive', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.kv.freezeReads('') // KV のこの拠点は、古い許可と券を見せ続ける
    const d = await w.connect({ userId: 'u-1', clientId: c.clientId, scope: 'artifacts:read offline_access' })
    const grants = w.d1.sqlite.query('SELECT revoke_reason FROM oauth_grants ORDER BY created_at, rowid').all() as {
      revoke_reason: string | null
    }[]
    expect(grants.map((g) => g.revoke_reason)).toEqual(['replaced_by_new_consent', null])
    expect((await w.caller(c.access_token)).status).toBe(401)
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
    w.kv.thaw()
    const now = await w.caller(d.access_token)
    expect(now.body?.caller?.scopes).toEqual(['artifacts:read', 'offline_access'])
  })

  test('M1 when D1 fails during re-consent: nothing is granted, the old grant keeps working, and a new consent then works', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    const { challenge } = await pkce()
    const opened = await w.openConsent({ clientId: c.clientId, userId: 'u-1', challenge, scope: READ_WRITE_OFFLINE })
    w.d1.failWhen((sql) => sql.includes('INSERT INTO oauth_grants'))
    const res = await w.submitConsent({
      handle: String(opened.data?.handle),
      cookie: opened.cookie,
      userId: 'u-1',
      scopes: ['artifacts:read'],
    })
    expect(res.status).toBe(503)
    expect(res.headers.get('Location')).toBeNull()
    w.d1.heal()
    await expectAlive(w, c) // 古い許可は KV でも D1 でも生きている
    const again = await w.connect({ userId: 'u-1', clientId: c.clientId })
    await expectAlive(w, again)
    expect((await w.caller(c.access_token)).status).toBe(401)
  })

  test('M1 two consents for the same client in parallel: the later one wins, and a new consent afterwards works', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const a = await pkce()
    const b = await pkce()
    const oa = await w.openConsent({
      clientId: client_id,
      userId: 'u-1',
      challenge: a.challenge,
      scope: READ_WRITE_OFFLINE,
    })
    const ob = await w.openConsent({
      clientId: client_id,
      userId: 'u-1',
      challenge: b.challenge,
      scope: READ_WRITE_OFFLINE,
    })
    w.kv.delayPuts(20, (key) => key.startsWith('grant:'))
    const [ra, rb] = await Promise.all([
      w.submitConsent({
        handle: String(oa.data?.handle),
        cookie: oa.cookie,
        userId: 'u-1',
        scopes: ['artifacts:read', 'offline_access'],
      }),
      w.submitConsent({
        handle: String(ob.data?.handle),
        cookie: ob.cookie,
        userId: 'u-1',
        scopes: ['artifacts:read', 'offline_access'],
      }),
    ])
    w.kv.delayPuts(0)
    expect([ra.status, rb.status]).toEqual([302, 302])
    const live = w.d1.sqlite.query('SELECT count(*) AS n FROM oauth_grants WHERE revoked_at IS NULL').get() as {
      n: number
    }
    expect(live.n).toBe(1)
    const again = await w.connect({ userId: 'u-1', clientId: client_id })
    await expectAlive(w, again)
  })
})

describe('/mcp: both the library and the ledger must say yes (8.2, 8.9, 8.16, 8.17, 9.16, M2)', () => {
  test('8.2 a token the library accepts but the ledger never recorded is refused', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    w.d1.sqlite.run('DELETE FROM oauth_access_tokens')
    expect((await w.caller(c.access_token)).status).toBe(401)
  })

  test('8.2 a token the ledger knows but the library does not (KV lost it) is refused', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    for (const key of w.kv.keys('token:')) w.kv.store.delete(key)
    expect((await w.caller(c.access_token)).status).toBe(401)
  })

  test('8.9 a deactivated person: the live token is refused on the next call', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    expect((await w.caller(c.access_token)).status).toBe(200)
    w.d1.sqlite.run("UPDATE users SET is_active = 0 WHERE id = 'u-1'")
    expect((await w.caller(c.access_token)).status).toBe(401)
  })

  test('8.17 a token without artifacts:read gets 403 insufficient_scope (an API key too)', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1', scope: 'artifacts:read artifacts:write' })
    // 台帳と KV の券の範囲を、読む権限の無いものにする（同意の画面では外せないため）。
    w.d1.sqlite.run(`UPDATE oauth_grants SET scopes = '["artifacts:write"]'`)
    const res = await w.mcp(c.access_token)
    expect(res.status).toBe(403)
    expect(res.headers.get('WWW-Authenticate')).toContain('insufficient_scope')
    const { mintKey } = await import('../test/api-key-kit')
    const key = await mintKey(w.d1.db, { userId: 'u-1', scopes: ['artifacts:write'] })
    expect((await w.mcp(key.secret)).status).toBe(403)
  })

  test('8.16 twenty interleaved calls by two people: each call sees its own caller', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    await w.person('u-2')
    const a = await w.connect({ userId: 'u-1' })
    const b = await w.connect({ userId: 'u-2' })
    const calls = Array.from(
      { length: 20 },
      (_, i) => (i % 2 === 0 ? ['u-1', a.access_token] : ['u-2', b.access_token]) as const,
    )
    const results = await Promise.all(
      calls.map(async ([who, t]) => [who, (await w.caller(t)).body?.caller?.userId] as const),
    )
    for (const [who, seen] of results) expect(seen).toBe(who)
  })

  test('API keys are recognised by shape before the OAuth lookup; a wrong or revoked key is 401', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { mintKey } = await import('../test/api-key-kit')
    const key = await mintKey(w.d1.db, { userId: 'u-1', scopes: ['artifacts:read'] })
    const ok = await w.caller(key.secret)
    expect(ok.body?.caller).toMatchObject({ via: 'api_key', userId: 'u-1' })
    expect((await w.mcp(`${key.secret.slice(0, -2)}xx`)).status).toBe(401)
    w.d1.sqlite.run(`UPDATE api_keys SET revoked_at = ${Date.now()}`)
    expect((await w.mcp(key.secret)).status).toBe(401)
    // セッションの印（Access の JWT など）は、`/mcp` では通らない。
    expect(
      (await w.mcp(null, { headers: { 'Cf-Access-Jwt-Assertion': 'x', Cookie: 'CF_Authorization=x' } })).status,
    ).toBe(401)
  })

  test('9.16 / M2 one /mcp request reads the ledger once, in one statement (token, grant and user together), never through a D1 session', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c = await w.connect({ userId: 'u-1' })
    await w.caller(c.access_token) // 最後に使った時刻を書く回を、先に済ませる
    w.d1.resetCounts()
    expect((await w.caller(c.access_token)).status).toBe(200)
    expect(w.d1.statements.length).toBe(1)
    expect(w.d1.statements[0]).toContain('JOIN users u')
    expect(w.d1.counts.sessions).toBe(0)
  })

  test('9.16 the token endpoint writes the exchange in one transaction', async () => {
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const { client_id } = await w.register()
    const { code, verifier } = await w.consentFor({ clientId: client_id, userId: 'u-1', scope: READ_WRITE_OFFLINE })
    w.d1.resetCounts()
    expect((await w.exchange(client_id, code, verifier)).status).toBe(200)
    expect(w.d1.counts.batches).toBe(1)
  })
})
