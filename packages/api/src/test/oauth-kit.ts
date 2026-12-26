// OAuth の発行元（T1-8a1）のテストの土台。**テストだけが読み込む。本体からは読み込まない。**
//
// - 本物の Worker の入口と同じ形（`withOAuth(本体のアプリ)`）を、bun の中で組み立てる。違うのは:
//   (1) 「今ログインしているのは誰か」だけを、ヘッダーで渡す差し替えにする（Access の JWT の確かめは T1-2a の
//       持ち物で、workerd のテスト（test/workerd/oauth.test.ts）は本物の JWT で回す）。
//   (2) `/mcp` の先（T1-8a2 の mcp/server.ts）を、届いた「誰か」を返すだけのものにする。
// - D1 は api-key-kit の makeD1（本物の移行を当てた SQLite。batch は1つの取引。障害を起こせる）。
// - KV（OAUTH_KV）は、ここの makeOAuthKv（ライブラリが使う get の json・metadata・list・寿命に対応）。書き込みを
//   遅らせる（同時の動きを必ず重ねる）、古い値を読ませる（反映の遅れ）、失敗させる、ができる。
// - ライブラリは workerd のモジュール（`cloudflare:workers`）を読む。bun では、その1行（`WorkerEntrypoint` の
//   import）だけを置き換えたライブラリの写しを、一時フォルダに作って読ませる（`loadOAuth`）。中身はライブラリの
//   そのまま。`cloudflare:workers` そのものは差し替えない（部屋のテストの偽物と、読み込む順番で食い違わないため）。

import type { mock as bunMock } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createApp } from '../app'
import { publicLinks } from '../routes/public'
import { seedMember, seedOrg, seedUser } from '../db/seed'
import type { AppEnv, Bindings, Person, PersonResult } from '../types'
import type { TermsSlot } from '../slots'
import { type FakeD1, ORIGIN, makeD1, makeExecutionContext } from './api-key-kit'

export { ORIGIN }

type MockModule = typeof bunMock.module

/** ライブラリの写しの置き場（中身のハッシュで名前を決める。同じ版なら、同じファイルを使い回す）。 */
const SHIM_DIR = join(tmpdir(), 'app-t1-8a1-oauth-library')
const WORKERS_IMPORT = 'import { WorkerEntrypoint } from "cloudflare:workers";'

async function libraryForBun() {
  const entry = Bun.resolveSync('@cloudflare/workers-oauth-provider', import.meta.dir)
  const source = readFileSync(entry, 'utf8')
  // 版を上げて形が変わったら、黙って進まずに落とす（写しの作り方を見直す）。
  if (source.split(WORKERS_IMPORT).length !== 2)
    throw new Error('the OAuth library no longer imports cloudflare:workers as expected')
  const shimmed = source.replace(WORKERS_IMPORT, 'const WorkerEntrypoint = class WorkerEntrypoint {};')
  const file = join(SHIM_DIR, `oauth-provider-${createHash('sha256').update(shimmed).digest('hex').slice(0, 16)}.mjs`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, shimmed)
  return import(file)
}

export async function loadOAuth(mockModule: MockModule) {
  const library = (await libraryForBun()) as typeof import('@cloudflare/workers-oauth-provider')
  mockModule('@cloudflare/workers-oauth-provider', () => library)
  const provider = await import('../oauth/provider')
  const consent = await import('../oauth/consent')
  return { provider, consent, library }
}

// ---------------------------------------------------------------------------------------------
// KV（OAUTH_KV）の代わり
// ---------------------------------------------------------------------------------------------

interface KvEntry {
  value: string
  metadata?: unknown
  expiresAt?: number
}

export function makeOAuthKv() {
  const store = new Map<string, KvEntry>()
  /** 古い値を読ませる（反映の遅れ）。キー → 遅れて見える値（null は「無い」）。 */
  const stale = new Map<string, KvEntry | null>()
  let putDelayMs = 0
  let putDelayFor: (key: string) => boolean = () => true
  let failPut: ((key: string) => boolean) | null = null
  const ops = { get: 0, put: 0, delete: 0, list: 0 }

  const live = (key: string): KvEntry | null => {
    const entry = store.get(key)
    if (!entry) return null
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      store.delete(key)
      return null
    }
    return entry
  }

  const kv = {
    async get(key: string, options?: unknown) {
      ops.get++
      const entry = stale.has(key) ? (stale.get(key) ?? null) : live(key)
      if (!entry) return null
      const type = typeof options === 'string' ? options : (options as { type?: string } | undefined)?.type
      return type === 'json' ? JSON.parse(entry.value) : entry.value
    },
    async getWithMetadata(key: string, options?: unknown) {
      const value = await kv.get(key, options)
      return { value, metadata: value === null ? null : (live(key)?.metadata ?? null) }
    },
    async put(
      key: string,
      value: string,
      options: { expirationTtl?: number; expiration?: number; metadata?: unknown } = {},
    ) {
      ops.put++
      if (putDelayMs > 0 && putDelayFor(key)) await new Promise((r) => setTimeout(r, putDelayMs))
      if (failPut?.(key)) throw new Error('KV PUT failed')
      const expiresAt =
        options.expirationTtl !== undefined
          ? Date.now() + options.expirationTtl * 1000
          : options.expiration !== undefined
            ? options.expiration * 1000
            : undefined
      store.set(key, { value, metadata: options.metadata, expiresAt })
    },
    async delete(key: string) {
      ops.delete++
      store.delete(key)
    },
    async list(options: { prefix?: string; limit?: number; cursor?: string } = {}) {
      ops.list++
      const prefix = options.prefix ?? ''
      const keys = [...store.keys()]
        .filter((k) => k.startsWith(prefix) && live(k))
        .sort()
        .map((name) => {
          const entry = store.get(name) as KvEntry
          return {
            name,
            ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
            ...(entry.expiresAt !== undefined ? { expiration: Math.floor(entry.expiresAt / 1000) } : {}),
          }
        })
      return { keys, list_complete: true, cursor: undefined, cacheStatus: null }
    },
  }

  return {
    binding: kv as unknown as KVNamespace,
    store,
    ops,
    /** 書き込みを遅らせる（同時の要求を必ず重ねるため）。`only` で、遅らせるキーを絞る。 */
    delayPuts(ms: number, only: (key: string) => boolean = () => true) {
      putDelayMs = ms
      putDelayFor = only
    },
    /** 書き込みを失敗させる。 */
    failPuts(predicate: ((key: string) => boolean) | null) {
      failPut = predicate
    },
    /** 今の値を、このあと読ませ続ける（書き込みは裏で進む。反映の遅れ）。`prefix` で絞る。 */
    freezeReads(prefix: string) {
      for (const [key, entry] of store) if (key.startsWith(prefix)) stale.set(key, { ...entry })
    },
    /** 消えたキーを、まだあるように読ませる。 */
    keepReading(key: string, entry: KvEntry | null) {
      stale.set(key, entry)
    },
    thaw() {
      stale.clear()
    },
    keys: (prefix = '') => [...store.keys()].filter((k) => k.startsWith(prefix)),
  }
}

export type OAuthKv = ReturnType<typeof makeOAuthKv>

// ---------------------------------------------------------------------------------------------
// 頻度の制限の代わり
// ---------------------------------------------------------------------------------------------

export function makeLimiter(limit = 1_000_000) {
  const counts = new Map<string, number>()
  return {
    binding: {
      async limit({ key }: { key: string }) {
        const n = (counts.get(key) ?? 0) + 1
        counts.set(key, n)
        return { success: n <= limit }
      },
    } as unknown as RateLimit,
    counts,
  }
}

// ---------------------------------------------------------------------------------------------
// 世界（D1、KV、Worker）
// ---------------------------------------------------------------------------------------------

/** テストで「ログインしている人」を渡すヘッダー。本体は、このヘッダーを読まない。 */
export const TEST_PERSON_HEADER = 'x-test-person'
/** ログインを確かめられない（503）にするヘッダー。 */
export const TEST_LOGIN_DOWN_HEADER = 'x-test-login-down'
/** 申し込みの門に断られた（403。クラウド版の招待制、TK-7）にするヘッダー。 */
export const TEST_NOT_ADMITTED_HEADER = 'x-test-not-admitted'
export const TEST_SIGNUP_LIMITED_HEADER = 'x-test-signup-limited'
/** 退会の猶予の間の人として答える（TK-5）。 */
export const TEST_DELETION_PENDING_HEADER = 'x-test-deletion-pending'

async function personFromHeader(c: { req: { header(name: string): string | undefined } }): Promise<PersonResult> {
  if (c.req.header(TEST_LOGIN_DOWN_HEADER)) return { ok: false, reason: 'unavailable', detail: 'test_login_down' }
  if (c.req.header(TEST_NOT_ADMITTED_HEADER)) return { ok: false, reason: 'not_admitted' }
  if (c.req.header(TEST_SIGNUP_LIMITED_HEADER)) return { ok: false, reason: 'signup_limited' }
  if (c.req.header(TEST_DELETION_PENDING_HEADER))
    return { ok: false, reason: 'deletion_pending', userId: 'u-pending', requestedAt: 1, purgeAt: 2 }
  const value = c.req.header(TEST_PERSON_HEADER)
  if (!value) return { ok: false, reason: 'anonymous' }
  const [provider, userId] = value.includes(':') ? value.split(':') : ['access', value]
  return { ok: true, person: { via: 'session', userId, loginProvider: provider as 'access' | 'clerk' } }
}

export interface WorldOptions {
  env?: Record<string, unknown>
  limits?: Partial<Record<'RL_REGISTER' | 'RL_TOKEN' | 'RL_AUTHORIZE', number | null>>
  /** 規約などへの同意の差し込み（TK-6）。無ければ OSS 版と同じ（聞かない）。 */
  terms?: TermsSlot
}

/** 同意の画面の HTML に埋めてある中身を読む。 */
export function consentDataOf(html: string): Record<string, unknown> | null {
  const match = /<script type="application\/json" id="oauth-consent-data">([\s\S]*?)<\/script>/.exec(html)
  return match ? (JSON.parse(match[1]) as Record<string, unknown>) : null
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

export async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  return { verifier, challenge }
}

export async function makeWorld(mockModule: MockModule, options: WorldOptions = {}) {
  const { provider, consent, library } = await loadOAuth(mockModule)
  const d1: FakeD1 = makeD1()
  const kv = makeOAuthKv()
  const limiters = {
    RL_REGISTER: makeLimiter(options.limits?.RL_REGISTER ?? undefined),
    RL_TOKEN: makeLimiter(options.limits?.RL_TOKEN ?? undefined),
    RL_AUTHORIZE: makeLimiter(options.limits?.RL_AUTHORIZE ?? undefined),
  }
  const mcpSeen: Person[] = []
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    // 公開リンクの鍵（T2b-8）。テストだけの値。
    LINK_TOKEN_KEY: 'test-link-token-key-for-api-tests-0123456789abcdef',
    WRITE_FREEZE: '0',
    DB: d1.binding,
    OAUTH_KV: kv.binding,
    ASSETS: {
      fetch: async () =>
        new Response('<!doctype html><html><head><title>app</title></head><body><div id="root"></div></body></html>'),
    },
    RL_REGISTER: options.limits?.RL_REGISTER === null ? undefined : limiters.RL_REGISTER.binding,
    RL_TOKEN: options.limits?.RL_TOKEN === null ? undefined : limiters.RL_TOKEN.binding,
    RL_AUTHORIZE: options.limits?.RL_AUTHORIZE === null ? undefined : limiters.RL_AUTHORIZE.binding,
    ...options.env,
  } as unknown as Bindings

  const pages = consent.createOAuthPages({ currentPerson: personFromHeader, terms: () => options.terms ?? null })
  const app = createApp({ publicLinks, oauthPages: pages })
  const worker = provider.createWithOAuth({
    mcp: {
      async fetch(_request, _env, ctx) {
        const caller = provider.mcpCaller(ctx)
        if (caller) mcpSeen.push(caller)
        // 少し待ってから答える（重ねて呼んだときに、ほかの要求と混ざらないことを確かめるため）。
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)))
        return Response.json({ caller })
      },
    },
  })({ fetch: (request, e, ctx) => app.fetch(request, e, ctx) })

  const context = makeExecutionContext()
  const call = (path: string, init: RequestInit = {}) =>
    worker.fetch(new Request(path.startsWith('http') ? path : `${ORIGIN}${path}`, init) as never, env, context.ctx)

  const count = (table: string) => (d1.sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
  const ledgerRows = () => ({
    consents: count('oauth_consents'),
    grants: count('oauth_grants'),
    codes: count('oauth_auth_codes'),
    access: count('oauth_access_tokens'),
    refresh: count('oauth_refresh_tokens'),
    revoked: (
      d1.sqlite.query('SELECT count(*) AS n FROM oauth_grants WHERE revoked_at IS NOT NULL').get() as { n: number }
    ).n,
    usedCodes: (
      d1.sqlite.query('SELECT count(*) AS n FROM oauth_auth_codes WHERE used_at IS NOT NULL').get() as { n: number }
    ).n,
  })

  /** セルフホストの組織に、有効な人を入れる。 */
  let instanceOrg: string | null = null
  async function person(
    id: string,
    o: { name?: string | null; email?: string | null; provider?: 'access' | 'clerk' } = {},
  ) {
    const loginProvider = o.provider ?? 'access'
    await seedUser(d1.db, {
      id,
      loginProvider,
      name: o.name ?? null,
      email: o.email === undefined ? `${id}@example.com` : o.email,
    })
    if (loginProvider === 'access') {
      instanceOrg ??= await seedOrg(d1.db, { kind: 'instance', name: 'instance' })
      await seedMember(d1.db, instanceOrg, id, 'member')
    } else {
      const org = await seedOrg(d1.db, { kind: 'personal', name: id, personalOwnerId: id })
      await seedMember(d1.db, org, id, 'owner')
    }
    return id
  }

  /** DCR でクライアントを登録する。 */
  async function register(meta: Record<string, unknown> = {}) {
    const res = await call('/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test Agent',
        redirect_uris: ['http://127.0.0.1:7777/callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...meta,
      }),
    })
    if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`)
    return (await res.json()) as { client_id: string; client_secret?: string; redirect_uris: string[] }
  }

  interface AuthorizeOptions {
    clientId: string
    userId: string
    scope?: string
    redirectUri?: string
    challenge?: string
    method?: string | null
    extra?: Record<string, string>
    personHeader?: string
  }

  /** 同意の画面を開く（GET）。 */
  async function openConsent(o: AuthorizeOptions) {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: o.clientId,
      redirect_uri: o.redirectUri ?? 'http://127.0.0.1:7777/callback',
      state: 'state-1',
      ...(o.scope !== undefined ? { scope: o.scope } : {}),
      ...(o.challenge !== undefined ? { code_challenge: o.challenge } : {}),
      ...(o.method === null ? {} : { code_challenge_method: o.method ?? 'S256' }),
      ...o.extra,
    })
    if (o.challenge === undefined) params.delete('code_challenge_method')
    const res = await call(`/oauth/authorize?${params}`, {
      headers: { [TEST_PERSON_HEADER]: o.personHeader ?? o.userId },
    })
    const html = await res.text()
    const cookie = (res.headers.getSetCookie()[0] ?? '').split(';')[0] ?? ''
    return { res, html, data: consentDataOf(html), cookie }
  }

  /** 同意の画面で「許可」（か「断る」）を押す（POST）。 */
  async function submitConsent(o: {
    handle: string
    cookie: string
    userId: string
    scopes?: string[]
    decision?: 'approve' | 'deny'
    personHeader?: string
    origin?: string | null
  }) {
    const body = new URLSearchParams({ handle: o.handle, decision: o.decision ?? 'approve' })
    for (const s of o.scopes ?? []) body.append('scope', s)
    return call('/oauth/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(o.origin === null ? {} : { Origin: o.origin ?? ORIGIN }),
        ...(o.cookie ? { Cookie: o.cookie } : {}),
        [TEST_PERSON_HEADER]: o.personHeader ?? o.userId,
      },
      body,
    })
  }

  /** 開いて、許可して、コードを受け取る。 */
  async function consentFor(o: {
    clientId: string
    userId: string
    scope?: string
    scopes?: string[]
    redirectUri?: string
  }) {
    const { verifier, challenge } = await pkce()
    const opened = await openConsent({ ...o, challenge })
    if (opened.res.status !== 200 || !opened.data)
      throw new Error(`consent page failed: ${opened.res.status} ${opened.html}`)
    const shown = opened.data.scopes as string[]
    const approved = await submitConsent({
      handle: String(opened.data.handle),
      cookie: opened.cookie,
      userId: o.userId,
      scopes: o.scopes ?? shown,
    })
    if (approved.status !== 302) throw new Error(`approve failed: ${approved.status} ${await approved.text()}`)
    const location = new URL(approved.headers.get('Location') ?? '')
    return { code: location.searchParams.get('code') ?? '', verifier, location }
  }

  /** トークンの入口へ（フォーム）。 */
  function token(form: Record<string, string>, headers: Record<string, string> = {}) {
    return call('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(form),
    })
  }

  async function exchange(clientId: string, code: string, verifier: string, extra: Record<string, string> = {}) {
    return token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, ...extra })
  }

  function refresh(clientId: string, refreshToken: string, extra: Record<string, string> = {}) {
    return token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, ...extra })
  }

  /** 登録 → 同意 → 交換。 */
  async function connect(o: { userId: string; scope?: string; clientId?: string; scopes?: string[] }) {
    const clientId = o.clientId ?? (await register()).client_id
    const { code, verifier } = await consentFor({
      clientId,
      userId: o.userId,
      scope: o.scope ?? 'artifacts:read artifacts:write offline_access',
      scopes: o.scopes,
    })
    const res = await exchange(clientId, code, verifier)
    if (res.status !== 200) throw new Error(`exchange failed: ${res.status} ${await res.text()}`)
    const tokens = (await res.json()) as { access_token: string; refresh_token?: string; scope: string }
    return { clientId, code, verifier, ...tokens }
  }

  function mcp(tokenValue: string | null, init: RequestInit = {}) {
    return call('/mcp', {
      method: 'POST',
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
      body: init.body ?? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
  }

  /** `/mcp` の答えの「誰か」。 */
  async function caller(tokenValue: string) {
    const res = await mcp(tokenValue)
    return {
      status: res.status,
      body: res.status === 200 ? ((await res.json()) as { caller: Person | null }) : null,
      res,
    }
  }

  return {
    provider,
    consent,
    library,
    d1,
    kv,
    env,
    limiters,
    mcpSeen,
    context,
    call,
    count,
    ledgerRows,
    person,
    register,
    openConsent,
    submitConsent,
    consentFor,
    token,
    exchange,
    refresh,
    connect,
    mcp,
    caller,
    setEnv(values: Partial<Record<keyof Bindings, unknown>>) {
      Object.assign(env as unknown as Record<string, unknown>, values)
    },
  }
}

export type World = Awaited<ReturnType<typeof makeWorld>>
export type { AppEnv }
