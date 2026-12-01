// API キーの経路（routes/api-keys.ts）のテスト。
//
// Glance の routes/api-keys.test.ts（26本。止め置きの台帳（T1-8a3））を、新しい表・範囲（権限の言葉）・
// エラーの形（SPEC 6.1）に合わせて戻したもの（題に [upstream] と付けてある）と、SPEC 7.3・9.1・9.3 のために足したもの。
//
// 土台（src/test/api-key-kit.ts）:
// - `makeSessionApp()` … 本体と同じ順の守りと、本物のログインの門・本物の API キーの確かめ。セッションの確かめ
//   （T1-2a がまだ無い）だけ、テスト用の差し替え（ヘッダーで「誰か」を渡す）。
// - 「本物のアプリ」の節は、app.ts の `app` をそのまま呼ぶ（差し替えなし）。
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { API_KEY_SCOPES, SESSION_COOKIE, isApiErrorBody } from '@app/shared'
import { Hono } from 'hono'
import { app as realApp } from '../app'
import { onError } from '../db/client'
import { seedApiKey, seedOAuthGrant, seedUser } from '../db/seed'
import { API_KEY_PREFIX, LAST_USED_THROTTLE_MS } from '../lib/api-key'
import {
  type FakeD1,
  ORIGIN,
  TEST_SESSION_HEADER,
  asKey,
  asSession,
  captureConsole,
  dumpDatabase,
  makeD1,
  makeEnv,
  makeExecutionContext,
  makeSessionApp,
  mintKey,
} from '../test/api-key-kit'
import type { AppEnv, Person } from '../types'
import {
  AUDIT_API_KEY_CREATE,
  AUDIT_API_KEY_REVOKE,
  DEFAULT_KEY_DURATION_DAYS,
  KEY_DURATIONS,
  MAX_ACTIVE_KEYS,
  MAX_CREATE_BODY_BYTES,
  MAX_LISTED_KEYS,
  MAX_NAME_LENGTH,
  apiKeys,
} from './api-keys'

const DAY = 24 * 60 * 60 * 1000

type Json = Record<string, unknown>
type KeyItem = {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
  revokedAt: number | null
  status: string
}

async function scenario(envOverrides: Record<string, unknown> = {}) {
  const d1 = makeD1()
  const sessionApp = makeSessionApp()
  await seedUser(d1.db, { id: 'owner' })
  await seedUser(d1.db, { id: 'other' })
  const env = makeEnv(d1, envOverrides)
  // '/' は「経路の根」（`/api/api-keys`）。
  const req = (headers: Record<string, string>, method: string, path: string, body?: unknown) =>
    sessionApp.request(
      `${ORIGIN}/api/api-keys${path === '/' ? '' : path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    )
  const whoami = (headers: Record<string, string>) => sessionApp.request(`${ORIGIN}/api/probe/whoami`, { headers }, env)
  const mint = async (who: string, body: Json = {}) => {
    const res = await req(asSession(who), 'POST', '/', { name: 'k', expiresInDays: 30, ...body })
    if (res.status !== 201) throw new Error(`mint failed: ${res.status} ${await res.text()}`)
    return (await res.json()) as KeyItem & { secret: string }
  }
  const list = async (who: string) => {
    const res = await req(asSession(who), 'GET', '/')
    return ((await res.json()) as { items: KeyItem[] }).items
  }
  return { d1, db: d1.db, sessionApp, env, req, whoami, mint, list }
}

const count = (d1: FakeD1, table: string) =>
  (d1.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
const auditRows = (d1: FakeD1) =>
  d1.sqlite.prepare('SELECT * FROM audit_log ORDER BY created_at, rowid').all() as Record<string, unknown>[]
const keyRow = (d1: FakeD1, id: string) =>
  d1.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>

afterEach(() => {
  setSystemTime()
})

describe('POST /api/api-keys — mint', () => {
  test('[upstream] CASE-13: mint returns the secret once; the GET list response body NEVER contains it', async () => {
    const { req, whoami } = await scenario()
    const mintRes = await req(asSession('owner'), 'POST', '/', { name: 'ci key', expiresInDays: 30 })
    expect(mintRes.status).toBe(201)
    const minted = (await mintRes.json()) as KeyItem & { secret: string }
    expect(typeof minted.secret).toBe('string')
    expect(minted.secret.startsWith('appk_')).toBe(true)

    const listRes = await req(asSession('owner'), 'GET', '/')
    const listBody = await listRes.text()
    expect(listBody).not.toContain(minted.secret)

    // 返した元の値は、Bearer として実際に通る（保存したハッシュが、返した値のものだ、という確かめ）。
    // 元のテストは一覧を呼んでいた。いまは、一覧は人だけなので、門を通った「誰か」をそのまま返す道で確かめる。
    const authRes = await whoami(asKey(minted.secret))
    expect(authRes.status).toBe(200)
    expect(await authRes.json()).toEqual({
      via: 'api_key',
      userId: 'owner',
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: minted.id,
    })
  })

  test('[upstream] mint sets Cache-Control: no-store', async () => {
    const { req } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 7 })
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  test('[upstream] CASE-14a: expiresInDays outside the fixed duration set is rejected', async () => {
    const { req, d1 } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 45 })
    expect(res.status).toBe(422)
    expect(((await res.json()) as Json).error).toBe('invalid_expiry')
    expect(count(d1, 'api_keys')).toBe(0)
  })

  test('[upstream] CASE-14b: a body-supplied expiresAt is ignored — server derives it from expiresInDays', async () => {
    const { d1, req } = await scenario()
    const tenYearsOut = Date.now() + 10 * 365 * DAY
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 7, expiresAt: tenYearsOut })
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as KeyItem
    const mine = keyRow(d1, id)
    expect(mine.expires_at).not.toBe(tenYearsOut)
    expect(Math.abs((mine.expires_at as number) - (Date.now() + 7 * DAY))).toBeLessThan(5000)
    expect(mine.expires_at).toBe((mine.created_at as number) + 7 * DAY)
  })

  test('[upstream] malformed scopes → 422', async () => {
    const { req, d1 } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30, scopes: { control: 'yes' } })
    expect(res.status).toBe(422)
    expect(count(d1, 'api_keys')).toBe(0)
  })

  test('[upstream] empty/whitespace-only name → 422', async () => {
    const { req } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', { name: '   ', expiresInDays: 30 })
    expect(res.status).toBe(422)
    expect(((await res.json()) as Json).error).toBe('invalid_name')
  })

  test('[upstream] name over the max length → 422', async () => {
    const { req } = await scenario()
    expect(MAX_NAME_LENGTH).toBe(200)
    const res = await req(asSession('owner'), 'POST', '/', { name: 'x'.repeat(201), expiresInDays: 30 })
    expect(res.status).toBe(422)
    expect((await req(asSession('owner'), 'POST', '/', { name: 'x'.repeat(200), expiresInDays: 30 })).status).toBe(201)
  })

  test('[upstream] unauthenticated mint → 401', async () => {
    const { req, d1 } = await scenario()
    // 同じオリジンから来た、資格情報の無い要求（CSRF の守りの 403 ではなく、未ログインの 401 を見る）。
    const res = await req({ 'Content-Type': 'application/json', Origin: ORIGIN }, 'POST', '/', {
      name: 'k',
      expiresInDays: 30,
    })
    expect(res.status).toBe(401)
    expect(count(d1, 'api_keys')).toBe(0)
  })

  test('[upstream] the fixed duration set is exactly [1, 7, 30, 90, 180, 365]', () => {
    expect(KEY_DURATIONS).toEqual([1, 7, 30, 90, 180, 365])
    expect(DEFAULT_KEY_DURATION_DAYS).toBe(90)
  })

  test('[upstream] a key-authenticated mint is 403’d, regardless of its scopes', async () => {
    const { db, req, list, d1 } = await scenario()
    const key = await mintKey(db, { userId: 'owner', scopes: API_KEY_SCOPES })
    const before = dumpDatabase(d1.sqlite)
    const res = await req(asKey(key.secret), 'POST', '/', { name: 'backdoor', expiresInDays: 365 })
    expect(res.status).toBe(403)
    expect(((await res.json()) as Json).error).toBe('session_required')
    expect((await list('owner')).map((k) => k.name)).not.toContain('backdoor')
    // 何も変わっていない（last_used_at のほかは）。
    expect(dumpDatabase(d1.sqlite).replace(/"last_used_at":\d+/, '"last_used_at":null')).toBe(before)
  })

  test('[upstream] CASE-19: the (cap+1)th active key is rejected; revoking one frees a slot; expired/revoked keys do not count', async () => {
    const { db, req } = await scenario()
    // 期限切れのキーと、取り消したキーを先に入れておく。どちらも、数えない。
    await seedApiKey(db, { userId: 'owner', createdAt: Date.now() - 2 * DAY, expiresAt: Date.now() - 1000 })
    await seedApiKey(db, { userId: 'owner', revokedAt: Date.now() })

    const ids: string[] = []
    for (let i = 0; i < MAX_ACTIVE_KEYS; i++) {
      const res = await req(asSession('owner'), 'POST', '/', { name: `k${i}`, expiresInDays: 30 })
      expect(res.status).toBe(201)
      ids.push(((await res.json()) as KeyItem).id)
    }
    const overCap = await req(asSession('owner'), 'POST', '/', { name: 'over', expiresInDays: 30 })
    expect(overCap.status).toBe(409)
    const overBody = (await overCap.json()) as Json
    expect(overBody.error).toBe('api_key_limit')
    expect(overBody).not.toHaveProperty('secret')

    // 1つ取り消すと、1つ作れる。
    const revoke = await req(asSession('owner'), 'DELETE', `/${ids[0]}`)
    expect(revoke.status).toBe(200)
    const afterRevoke = await req(asSession('owner'), 'POST', '/', { name: 'after-revoke', expiresInDays: 30 })
    expect(afterRevoke.status).toBe(201)
  })

  test('[upstream] the active-key cap is exactly 10', () => {
    expect(MAX_ACTIVE_KEYS).toBe(10)
  })

  test("[upstream] the cap only counts the CALLER's own keys — another user's active keys don't consume it", async () => {
    const { db, req } = await scenario()
    for (let i = 0; i < MAX_ACTIVE_KEYS; i++) await seedApiKey(db, { userId: 'other', name: `other-${i}` })
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30 })
    expect(res.status).toBe(201)
  })

  test('15 mints at once never exceed the cap: exactly 10 succeed, 5 are told why, and no extra row or audit entry is left', async () => {
    const { req, d1 } = await scenario()
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, i) => req(asSession('owner'), 'POST', '/', { name: `p${i}`, expiresInDays: 30 })),
    )
    const statuses = results.map((r) => r.status).sort()
    expect(statuses).toEqual([...Array(10).fill(201), ...Array(5).fill(409)])
    expect(count(d1, 'api_keys')).toBe(10)
    expect(count(d1, 'audit_log')).toBe(10)
    // 上限を数えるのと入れるのは、1つの文。
    const insert = d1.statements.find((s) => /insert into "api_keys"/i.test(s)) ?? ''
    expect(insert).toMatch(/SELECT count\(\*\) FROM "api_keys"/)
  })
})

describe('POST /api/api-keys — a key cannot be created without an expiry (SPEC 7.3)', () => {
  test('missing, null, zero, negative, fractional, too long, a string, a list — all refused, nothing stored', async () => {
    const { req, d1 } = await scenario()
    const bodies: Json[] = [
      { name: 'k' },
      { name: 'k', expiresInDays: null },
      { name: 'k', expiresInDays: 0 },
      { name: 'k', expiresInDays: -30 },
      { name: 'k', expiresInDays: 1.5 },
      { name: 'k', expiresInDays: 366 },
      { name: 'k', expiresInDays: 3650 },
      { name: 'k', expiresInDays: '30' },
      { name: 'k', expiresInDays: [30] },
      { name: 'k', expiresInDays: true },
      { name: 'k', expiresInDays: Number.MAX_SAFE_INTEGER },
      { name: 'k', expiresAt: null },
      { name: 'k', expiresAt: Date.now() + DAY },
      { name: 'k', expires: 'never' },
    ]
    for (const body of bodies) {
      const res = await req(asSession('owner'), 'POST', '/', body)
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 422])
      const json = (await res.json()) as Json
      expect(json.error).toBe('invalid_expiry')
      expect(isApiErrorBody(json)).toBe(true)
      expect(json).not.toHaveProperty('secret')
    }
    expect(count(d1, 'api_keys')).toBe(0)
    expect(count(d1, 'audit_log')).toBe(0)
  })

  test('every allowed duration gives exactly that many days, and the stored row always has an expiry', async () => {
    const { req, d1 } = await scenario()
    for (const days of KEY_DURATIONS) {
      const res = await req(asSession('owner'), 'POST', '/', { name: `d${days}`, expiresInDays: days })
      expect(res.status).toBe(201)
      const minted = (await res.json()) as KeyItem
      expect(minted.expiresAt - minted.createdAt).toBe(days * DAY)
      const row = keyRow(d1, minted.id)
      expect(row.expires_at).toBe(minted.expiresAt)
      expect(typeof row.expires_at).toBe('number')
    }
  })

  test('a key created for one day stops working one day later', async () => {
    const { mint, whoami } = await scenario()
    const start = Date.now()
    const minted = await mint('owner', { expiresInDays: 1 })
    expect((await whoami(asKey(minted.secret))).status).toBe(200)
    setSystemTime(new Date(start + DAY - 60_000))
    expect((await whoami(asKey(minted.secret))).status).toBe(200)
    setSystemTime(new Date(minted.expiresAt))
    expect((await whoami(asKey(minted.secret))).status).toBe(401)
    setSystemTime(new Date(minted.expiresAt + 30 * DAY))
    expect((await whoami(asKey(minted.secret))).status).toBe(401)
  })

  test('a seeded key that is already expired is refused with 401', async () => {
    const { db, whoami } = await scenario()
    const key = await mintKey(db, { userId: 'owner', createdAt: Date.now() - 2 * DAY, expiresAt: Date.now() - 1 })
    const res = await whoami(asKey(key.secret))
    expect(res.status).toBe(401)
    expect(((await res.json()) as Json).error).toBe('unauthorized')
  })
})

describe('POST /api/api-keys — scopes (SPEC 7.3)', () => {
  test('the default is read and write only; sharing and delete only when asked for', async () => {
    const { mint, d1 } = await scenario()
    const plain = await mint('owner')
    expect(plain.scopes).toEqual(['artifacts:read', 'artifacts:write'])
    expect(JSON.parse(keyRow(d1, plain.id).scopes as string)).toEqual(['artifacts:read', 'artifacts:write'])

    const all = await mint('owner', {
      scopes: ['artifacts:delete', 'sharing:write', 'artifacts:write', 'artifacts:read'],
    })
    expect(all.scopes).toEqual(['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'])
    const readOnly = await mint('owner', { scopes: ['artifacts:read', 'artifacts:read'] })
    expect(readOnly.scopes).toEqual(['artifacts:read'])
  })

  test('T2b-2: reply only always comes with read (the server adds it, as the screen does); never a default', async () => {
    const { mint, d1 } = await scenario()
    const replyOnly = await mint('owner', { scopes: ['comments:reply'] })
    expect(replyOnly.scopes).toEqual(['artifacts:read', 'comments:reply'])
    expect(JSON.parse(keyRow(d1, replyOnly.id).scopes as string)).toEqual(['artifacts:read', 'comments:reply'])
    const withWrite = await mint('owner', { scopes: ['comments:reply', 'artifacts:write'] })
    expect(withWrite.scopes).toEqual(['artifacts:read', 'artifacts:write', 'comments:reply'])
    expect((await mint('owner')).scopes).not.toContain('comments:reply')
  })

  test('an unknown word or offline_access refuses the whole request — it is not dropped and the rest kept', async () => {
    const { req, d1 } = await scenario()
    for (const scopes of [
      ['offline_access'],
      ['artifacts:read', 'offline_access'],
      ['artifacts:read', 'admin'],
      ['artifacts:*'],
      ['*'],
      ['Artifacts:Read'],
      [' artifacts:read'],
      ['artifacts:read', 7],
      ['artifacts:read', null],
      [['artifacts:read']],
      [],
      'artifacts:read',
      'artifacts:read artifacts:write',
      { 0: 'artifacts:read' },
      null,
      7,
      true,
    ]) {
      const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30, scopes })
      expect([JSON.stringify(scopes), res.status]).toEqual([JSON.stringify(scopes), 422])
      const json = (await res.json()) as Json
      expect(json.error).toBe('invalid_scopes')
      expect(json).not.toHaveProperty('secret')
    }
    expect(count(d1, 'api_keys')).toBe(0)
    expect(count(d1, 'audit_log')).toBe(0)
  })

  test('the key belongs to the caller: a userId in the body is ignored', async () => {
    const { req, d1, list } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', {
      name: 'k',
      expiresInDays: 30,
      userId: 'other',
      user_id: 'other',
    })
    const minted = (await res.json()) as KeyItem
    expect(keyRow(d1, minted.id).user_id).toBe('owner')
    expect(await list('other')).toEqual([])
  })
})

describe('POST /api/api-keys — the request body', () => {
  test('not JSON, a list, a string, nothing — 422, nothing stored', async () => {
    const { req, d1 } = await scenario()
    for (const body of ['{not json', '[]', '"appk"', '', 'null', '5']) {
      const res = await req(asSession('owner'), 'POST', '/', body)
      expect([body, res.status]).toEqual([body, 422])
    }
    expect(count(d1, 'api_keys')).toBe(0)
  })

  test('a body over the size limit → 413', async () => {
    const { req, d1 } = await scenario()
    const res = await req(asSession('owner'), 'POST', '/', {
      name: 'k',
      expiresInDays: 30,
      padding: 'x'.repeat(MAX_CREATE_BODY_BYTES),
    })
    expect(res.status).toBe(413)
    expect(isApiErrorBody(await res.json())).toBe(true)
    expect(count(d1, 'api_keys')).toBe(0)
  })

  test('the name is trimmed', async () => {
    const { mint } = await scenario()
    expect((await mint('owner', { name: '  deploy bot  ' })).name).toBe('deploy bot')
  })

  test('creating is refused while writes are frozen; the list still reads', async () => {
    const { req, d1 } = await scenario({ WRITE_FREEZE: '1' })
    const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30 })
    expect(res.status).toBe(503)
    expect(count(d1, 'api_keys')).toBe(0)
    expect((await req(asSession('owner'), 'GET', '/')).status).toBe(200)
  })
})

describe('GET /api/api-keys — list', () => {
  test('[upstream] lists newest first with the expected fields, and a revoked key stays (tombstone)', async () => {
    const { req, mint, list } = await scenario()
    const start = Date.now()
    setSystemTime(new Date(start))
    const first = await mint('owner', { name: 'first' })
    setSystemTime(new Date(start + 1000))
    await mint('owner', { name: 'second' })

    await req(asSession('owner'), 'DELETE', `/${first.id}`)

    const res = await req(asSession('owner'), 'GET', '/')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const items = await list('owner')
    expect(items).toHaveLength(2)
    expect(items.map((k) => k.name)).toEqual(['second', 'first'])
    const revoked = items.find((k) => k.name === 'first')
    expect(revoked?.revokedAt).not.toBeNull()
    expect(revoked?.status).toBe('revoked')
    for (const k of items) {
      expect(k).toHaveProperty('name')
      expect(k.scopes).toEqual(['artifacts:read', 'artifacts:write'])
      expect(k).toHaveProperty('createdAt')
      expect(k).toHaveProperty('expiresAt')
      expect(k).toHaveProperty('revokedAt')
      expect(k).toHaveProperty('lastUsedAt')
      expect(k).not.toHaveProperty('hash')
      expect(k).not.toHaveProperty('secret')
      expect(Object.keys(k).sort()).toEqual(
        ['createdAt', 'expiresAt', 'id', 'lastUsedAt', 'name', 'prefix', 'revokedAt', 'scopes', 'status'].sort(),
      )
    }
  })

  test('[upstream] the prefix shown is the mark plus ONLY the first 6 characters of the secret — nothing more', async () => {
    const { mint, list } = await scenario()
    const minted = await mint('owner')
    const items = await list('owner')
    // ぴったり同じ、で確かめる。長く切り出していたら（例: 頭の20字）、ここで落ちる。
    expect(items[0].prefix).toBe(minted.secret.slice(0, API_KEY_PREFIX.length + 6))
    expect(items[0].prefix).toHaveLength(11)
    expect(minted.prefix).toBe(items[0].prefix)
  })

  // 上のテストは、出てきた値を見るだけ。裏の列に元の値がまるごと入っていて、出すときに切っている作りでも通る。
  // あってはならないのは、元の値が、取り出せる形で置いてあること。だから、保存した列をじかに見る。
  test('[upstream] the stored prefix is only those 11 characters — the secret is not at rest anywhere', async () => {
    const { mint, d1 } = await scenario()
    const minted = await mint('owner')
    const row = keyRow(d1, minted.id)
    expect(row.prefix).toBe(minted.secret.slice(0, 11))
    expect(JSON.stringify(row)).not.toContain(minted.secret)
    expect(JSON.stringify(row)).not.toContain(minted.secret.slice(11))
  })

  // 取り消したキーが残るのと同じく、期限の切れたキーも一覧に残る（本人が片づけられるように）。
  test('[upstream] an EXPIRED key stays in the list (the other half of the tombstone)', async () => {
    const { db, list } = await scenario()
    await seedApiKey(db, {
      userId: 'owner',
      name: 'stale',
      createdAt: Date.now() - 2 * DAY,
      expiresAt: Date.now() - 1000,
    })
    const items = await list('owner')
    expect(items.map((k) => k.name)).toEqual(['stale'])
    expect(items[0].status).toBe('expired')
  })

  // 元のテスト: 「移行 0026 より前の行には displaySuffix が無い。そのとき "glk_…null" と出さず、null にする」。
  // いまの表では、prefix は必須（NOT NULL）で、古い行は無い。ねらい（読めない値を、そのまま画面の文字にしない）は
  // 残して、頭の部分が読めない行で確かめる。
  test('[upstream → rewritten] a row whose prefix cannot be read lists with an empty prefix and "unusable" — never the text "null"', async () => {
    const { db, d1, list, req } = await scenario()
    const id = await seedApiKey(db, { userId: 'owner', name: 'legacy' })
    d1.sqlite.run('PRAGMA ignore_check_constraints = ON')
    d1.sqlite.prepare('UPDATE api_keys SET prefix = ? WHERE id = ?').run(7, id)
    const items = await list('owner')
    expect(items).toHaveLength(1)
    expect(items[0].status).toBe('unusable')
    expect(items[0].prefix).toBe('')
    expect(JSON.stringify(items)).not.toContain('null…')
    expect(JSON.stringify(items)).not.toContain('…null')
    expect(JSON.stringify(items)).not.toContain('undefined')
    // 読めない行も、取り消せる。
    expect((await req(asSession('owner'), 'DELETE', `/${id}`)).status).toBe(200)
  })

  test('a full key in a damaged prefix is absent from the list and the revoke audit entry', async () => {
    const { d1, mint, list, req } = await scenario()
    const { id, secret } = await mint('owner')
    d1.sqlite.run('UPDATE api_keys SET prefix = ? WHERE id = ?', [secret, id])
    const items = await list('owner')
    expect(items[0]).toMatchObject({ id, prefix: '', status: 'unusable' })
    expect(JSON.stringify(items)).not.toContain(secret)
    expect((await req(asSession('owner'), 'DELETE', `/${id}`)).status).toBe(200)
    expect(JSON.stringify(auditRows(d1))).not.toContain(secret)
  })

  test("[upstream] only lists the caller's own keys", async () => {
    const { mint, list } = await scenario()
    await mint('owner', { name: 'owner key' })
    await mint('other', { name: 'other key' })
    const items = await list('owner')
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('owner key')
  })

  // 元のテスト: 「キーは、自分の経路（一覧）にも通る（200）」。いまは、キーの一覧も人だけ（権限の関数の
  // `api_key.manage`。SPEC 9.1「API キー: キーを作る、キーを消す、はできない」に、一覧も寄せてある）。
  // 残したねらい: キーは、門を通って「誰か」として認められる（401 ではない）。そのうえで、一覧は断られる。
  test('[upstream → rewritten] a key authenticates at the gate, but may not list keys (403 session_required, not 401)', async () => {
    const { db, req, whoami } = await scenario()
    const key = await mintKey(db, { userId: 'owner' })
    const res = await req(asKey(key.secret), 'GET', '/')
    expect(res.status).toBe(403)
    const body = (await res.json()) as Json
    expect(body.error).toBe('session_required')
    expect(body).not.toHaveProperty('items')
    expect((await whoami(asKey(key.secret))).status).toBe(200)
    // でたらめなキーは、門で 401。
    expect((await req(asKey(`${API_KEY_PREFIX}made-up`), 'GET', '/')).status).toBe(401)
  })

  test('the list never contains a hash, and the times are integers', async () => {
    const { mint, req, d1 } = await scenario()
    const minted = await mint('owner')
    const text = await (await req(asSession('owner'), 'GET', '/')).text()
    expect(text).not.toContain(keyRow(d1, minted.id).hash as string)
    expect(text).not.toContain(minted.secret)
    const item = (JSON.parse(text) as { items: KeyItem[] }).items[0]
    expect(Number.isSafeInteger(item.createdAt)).toBe(true)
    expect(Number.isSafeInteger(item.expiresAt)).toBe(true)
    expect(item.lastUsedAt).toBeNull()
    expect(item.status).toBe('active')
  })

  test('the list also returns the rules the settings screen needs', async () => {
    const { req } = await scenario()
    const body = (await (await req(asSession('owner'), 'GET', '/')).json()) as Json
    expect(body.limits).toEqual({
      durations: [1, 7, 30, 90, 180, 365],
      defaultDurationDays: 90,
      maxActiveKeys: 10,
      maxNameLength: 200,
      scopes: ['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'artifacts:delete'],
      defaultScopes: ['artifacts:read', 'artifacts:write'],
    })
  })

  test('live keys come first, so a pile of old tombstones never hides a key that can still be revoked', async () => {
    const { db, list } = await scenario()
    const now = Date.now()
    const live = await seedApiKey(db, {
      userId: 'owner',
      name: 'old but live',
      createdAt: now - 300 * DAY,
      expiresAt: now + 60 * DAY,
    })
    for (let i = 0; i < MAX_LISTED_KEYS + 5; i++) {
      await seedApiKey(db, { userId: 'owner', name: `gone-${i}`, createdAt: now - i * 1000 - 1000, revokedAt: now })
    }
    const items = await list('owner')
    expect(items).toHaveLength(MAX_LISTED_KEYS)
    expect(items[0].id).toBe(live)
    expect(items[0].status).toBe('active')
    expect(items[1].name).toBe('gone-0')
  })

  test('last used shows up in the list after the key was used', async () => {
    const { mint, list, sessionApp, env } = await scenario()
    const minted = await mint('owner')
    const exec = makeExecutionContext()
    const res = await sessionApp.request(`${ORIGIN}/api/probe/whoami`, { headers: asKey(minted.secret) }, env, exec.ctx)
    expect(res.status).toBe(200)
    // 書き込みは、応答の後に回してある。
    expect(exec.pending).toHaveLength(1)
    await exec.settle()
    const [item] = await list('owner')
    expect(Math.abs((item.lastUsedAt ?? 0) - Date.now())).toBeLessThan(5000)
    expect(LAST_USED_THROTTLE_MS).toBeGreaterThan(0)
  })
})

describe('DELETE /api/api-keys/:id — revoke', () => {
  test("[upstream] CASE-15: revoking another user's key returns 404, not 403", async () => {
    const { req, mint, whoami, d1 } = await scenario()
    const minted = await mint('owner')
    const res = await req(asSession('other'), 'DELETE', `/${minted.id}`)
    expect(res.status).toBe(404)
    // 取り消されていない。まだ使える。
    expect(keyRow(d1, minted.id).revoked_at).toBeNull()
    expect((await whoami(asKey(minted.secret))).status).toBe(200)
  })

  test('[upstream] revoking is idempotent — revoking an already-revoked key is still a success', async () => {
    const { req, mint, d1 } = await scenario()
    const { id } = await mint('owner')
    const first = await req(asSession('owner'), 'DELETE', `/${id}`)
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as Json
    setSystemTime(new Date(Date.now() + 60_000))
    const second = await req(asSession('owner'), 'DELETE', `/${id}`)
    expect(second.status).toBe(200)
    // 取り消した時刻は、最初のまま。
    expect(await second.json()).toEqual(firstBody)
    expect(keyRow(d1, id).revoked_at).toBe(firstBody.revokedAt as number)
  })

  test('[upstream] revoking an unknown id returns 404', async () => {
    const { req } = await scenario()
    const res = await req(asSession('owner'), 'DELETE', '/does-not-exist')
    expect(res.status).toBe(404)
  })

  test('[upstream] unauthenticated revoke → 401', async () => {
    const { req } = await scenario()
    const res = await req({ 'Content-Type': 'application/json', Origin: ORIGIN }, 'DELETE', '/does-not-exist')
    expect(res.status).toBe(401)
  })

  // 漏れたキーで、別のキーを作ること（上の mint の節）も、持ち主のほかのキーを取り消すことも、できてはいけない。
  // どちらも、漏れたキーが、自分の取り消しの後まで効く道になる。判定は、ID を見るより前
  // （キーで来た要求には、どの ID があるかも分からない）。
  test("[upstream] a key-authenticated revoke is 403’d, even against the SAME key's own owner's other keys", async () => {
    const { db, req, mint, list } = await scenario()
    const victim = await mint('owner', { name: 'victim' })
    const key = await mintKey(db, { userId: 'owner', scopes: API_KEY_SCOPES })

    const res = await req(asKey(key.secret), 'DELETE', `/${victim.id}`)
    expect(res.status).toBe(403)
    expect(((await res.json()) as Json).error).toBe('session_required')

    expect((await list('owner')).find((k) => k.id === victim.id)?.revokedAt).toBeNull()
    // 自分自身も、取り消せない。
    expect((await req(asKey(key.secret), 'DELETE', `/${key.id}`)).status).toBe(403)
    expect((await list('owner')).find((k) => k.id === key.id)?.revokedAt).toBeNull()
  })

  test('[upstream] a key-authenticated revoke of a NONEXISTENT id is still 403, not 404', async () => {
    const { db, req } = await scenario()
    const key = await mintKey(db, { userId: 'owner' })
    const res = await req(asKey(key.secret), 'DELETE', '/does-not-exist')
    expect(res.status).toBe(403)
  })

  test('a revoked key stops working at once: the very next request is 401', async () => {
    const { req, mint, whoami } = await scenario()
    const minted = await mint('owner')
    expect((await whoami(asKey(minted.secret))).status).toBe(200)
    expect((await req(asSession('owner'), 'DELETE', `/${minted.id}`)).status).toBe(200)
    const after = await whoami(asKey(minted.secret))
    expect(after.status).toBe(401)
    expect(((await after.json()) as Json).error).toBe('unauthorized')
    // 何度試しても、戻らない。
    expect((await whoami(asKey(minted.secret))).status).toBe(401)
  })

  test('revoking an expired key works too, and the row is kept (never deleted)', async () => {
    const { db, req, d1 } = await scenario()
    const id = await seedApiKey(db, { userId: 'owner', createdAt: Date.now() - 2 * DAY, expiresAt: Date.now() - 1 })
    expect((await req(asSession('owner'), 'DELETE', `/${id}`)).status).toBe(200)
    expect(keyRow(d1, id).revoked_at).not.toBeNull()
    expect(count(d1, 'api_keys')).toBe(1)
    expect(d1.statements.filter((s) => /^\s*delete/i.test(s))).toEqual([])
  })

  // 認証情報の取り消しは、書き込み止めの例外（SPEC v03 6.1）。漏れたキーを、止めている間もすぐ止められる。
  test('revoking still works while writes are frozen, and the key stops at once (minting stays frozen)', async () => {
    const d1 = makeD1()
    await seedUser(d1.db, { id: 'owner' })
    const key = await mintKey(d1.db, { userId: 'owner' })
    const app = makeSessionApp()
    const frozen = makeEnv(d1, { WRITE_FREEZE: '1' })
    expect((await app.request(`${ORIGIN}/api/probe/whoami`, { headers: asKey(key.secret) }, frozen)).status).toBe(200)
    const res = await app.request(
      `${ORIGIN}/api/api-keys/${key.id}`,
      { method: 'DELETE', headers: asSession('owner') },
      frozen,
    )
    expect(res.status).toBe(200)
    expect(keyRow(d1, key.id).revoked_at).not.toBeNull()
    expect((await app.request(`${ORIGIN}/api/probe/whoami`, { headers: asKey(key.secret) }, frozen)).status).toBe(401)
    const mint = await app.request(
      `${ORIGIN}/api/api-keys`,
      { method: 'POST', headers: asSession('owner'), body: JSON.stringify({ name: 'k', expiresInDays: 30 }) },
      frozen,
    )
    expect(mint.status).toBe(503)
  })
})

describe("other people's keys — not listed, not revocable, not even visible", () => {
  test('the answer for another person’s key is byte-for-byte the answer for an id that does not exist', async () => {
    const { req, mint } = await scenario()
    const theirs = await mint('other')
    const forTheirs = await req(asSession('owner'), 'DELETE', `/${theirs.id}`)
    const forNothing = await req(asSession('owner'), 'DELETE', '/00000000-0000-4000-8000-000000000000')
    expect(forTheirs.status).toBe(404)
    expect(forNothing.status).toBe(404)
    expect(await forTheirs.text()).toBe(await forNothing.text())
    expect([...forTheirs.headers.entries()].sort()).toEqual([...forNothing.headers.entries()].sort())
  })

  test('a failed attempt on another person’s key changes nothing and leaves no audit entry', async () => {
    const { req, mint, d1 } = await scenario()
    const theirs = await mint('other')
    const before = dumpDatabase(d1.sqlite)
    await req(asSession('owner'), 'DELETE', `/${theirs.id}`)
    expect(dumpDatabase(d1.sqlite)).toBe(before)
  })

  test('the list of one person shows nothing of another: not the id, the name, the prefix or the count', async () => {
    const { req, mint } = await scenario()
    const theirs = await mint('other', { name: 'their-secret-project' })
    const text = await (await req(asSession('owner'), 'GET', '/')).text()
    expect((JSON.parse(text) as { items: unknown[] }).items).toEqual([])
    expect(text).not.toContain(theirs.id)
    expect(text).not.toContain('their-secret-project')
    expect(text).not.toContain(theirs.prefix)
  })

  test('strange ids are just "not there"', async () => {
    const { req } = await scenario()
    for (const id of ['%27%20OR%201=1--', 'x'.repeat(500), '..%2F..', '*', '%00']) {
      const res = await req(asSession('owner'), 'DELETE', `/${id}`)
      expect([id, res.status]).toEqual([id, 404])
    }
  })
})

describe('who may manage keys — people only (SPEC 9.1)', () => {
  test('a key can neither create, list nor revoke — whatever scopes it holds — and nothing is written', async () => {
    const { db, req, d1 } = await scenario()
    const key = await mintKey(db, { userId: 'owner', scopes: API_KEY_SCOPES, lastUsedAt: Date.now() })
    const victim = await mintKey(db, { userId: 'owner' })
    const before = dumpDatabase(d1.sqlite)
    for (const [method, path, body] of [
      ['POST', '/', { name: 'backdoor', expiresInDays: 365, scopes: API_KEY_SCOPES }],
      ['GET', '/', undefined],
      ['DELETE', `/${victim.id}`, undefined],
      ['DELETE', `/${key.id}`, undefined],
    ] as const) {
      const res = await req(asKey(key.secret), method, path, body)
      expect([method, path, res.status]).toEqual([method, path, 403])
      const json = (await res.json()) as Json
      expect(json.error).toBe('session_required')
      expect(JSON.stringify(json)).not.toContain('appk_')
    }
    expect(dumpDatabase(d1.sqlite)).toBe(before)
  })

  test('a key receives 403 before the create request body is read or limited', async () => {
    const { req, db, d1 } = await scenario()
    const key = await mintKey(db, { userId: 'owner' })
    const res = await req(asKey(key.secret), 'POST', '/', 'x'.repeat(MAX_CREATE_BODY_BYTES + 1))
    expect(res.status).toBe(403)
    expect(count(d1, 'api_keys')).toBe(1)
  })

  test('a connected agent (OAuth) can neither create, list nor revoke', async () => {
    const d1 = makeD1()
    await seedUser(d1.db, { id: 'owner' })
    const victim = await mintKey(d1.db, { userId: 'owner' })
    const grantId = await seedOAuthGrant(d1.db, { userId: 'owner' })
    const agent: Person = {
      via: 'oauth',
      userId: 'owner',
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
      credentialId: grantId,
      clientId: 'client-1',
    }
    // 「誰か」を、経路の前で入れる（OAuth の層は T1-8a1。docs/SLOTS.md の 3.1 のやり方）。
    const agentApp = new Hono<AppEnv>()
    agentApp.onError(onError)
    agentApp.use('*', async (c, next) => {
      c.set('db', d1.db)
      c.set('person', agent)
      await next()
    })
    agentApp.route('/api', apiKeys)
    const before = dumpDatabase(d1.sqlite)
    for (const init of [
      { method: 'POST', body: JSON.stringify({ name: 'agent key', expiresInDays: 30 }), path: '' },
      { method: 'GET', path: '' },
      { method: 'DELETE', path: `/${victim.id}` },
    ]) {
      const res = await agentApp.request(`${ORIGIN}/api/api-keys${init.path}`, { method: init.method, body: init.body })
      expect([init.method, res.status]).toEqual([init.method, 403])
      expect(((await res.json()) as Json).error).toBe('session_required')
    }
    expect(dumpDatabase(d1.sqlite)).toBe(before)
  })

  test('a person whose account was turned off cannot create, list or revoke', async () => {
    const { req, mint, d1 } = await scenario()
    const minted = await mint('owner')
    d1.sqlite.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run('owner')
    for (const [method, path] of [
      ['POST', '/'],
      ['GET', '/'],
      ['DELETE', `/${minted.id}`],
    ] as const) {
      const res = await req(
        asSession('owner'),
        method,
        path,
        method === 'POST' ? { name: 'k', expiresInDays: 30 } : undefined,
      )
      expect([method, res.status]).toEqual([method, 403])
      expect(((await res.json()) as Json).error).toBe('user_inactive')
    }
    expect(count(d1, 'api_keys')).toBe(1)
    expect(keyRow(d1, minted.id).revoked_at).toBeNull()
  })

  test('a session for a user that does not exist gets 401 and creates nothing', async () => {
    const { req, d1 } = await scenario()
    const res = await req(asSession('ghost'), 'POST', '/', { name: 'k', expiresInDays: 30 })
    expect(res.status).toBe(401)
    expect(count(d1, 'api_keys')).toBe(0)
  })
})

describe('a key-shaped Bearer never falls through to the session (SPEC 10.2)', () => {
  test('a refused key is refused even when a valid session rides on the same request', async () => {
    const { req, d1, db } = await scenario()
    const revoked = await mintKey(db, { userId: 'owner', revokedAt: Date.now() })
    for (const secret of [`${API_KEY_PREFIX}made-up`, API_KEY_PREFIX, revoked.secret]) {
      const headers = { ...asSession('owner'), ...asKey(secret), cookie: `${SESSION_COOKIE}=valid` }
      for (const [method, body] of [
        ['GET', undefined],
        ['POST', { name: 'k', expiresInDays: 30 }],
      ] as const) {
        const res = await req(headers, method, '/', body)
        expect([secret === revoked.secret ? 'revoked' : secret, method, res.status]).toEqual([
          secret === revoked.secret ? 'revoked' : secret,
          method,
          401,
        ])
      }
    }
    expect(count(d1, 'api_keys')).toBe(1)
  })

  test('when the key cannot be checked the answer is 503 — still no fall-through', async () => {
    const { req, d1, db } = await scenario()
    const key = await mintKey(db, { userId: 'owner' })
    d1.failWhen(() => true)
    const captured = captureConsole()
    try {
      const res = await req({ ...asSession('owner'), ...asKey(key.secret) }, 'GET', '/')
      expect(res.status).toBe(503)
      expect(((await res.json()) as Json).error).toBe('login_unavailable')
      expect(captured.text()).toContain('api_key_lookup_failed')
      expect(captured.text()).not.toContain(key.secret)
    } finally {
      captured.restore()
    }
    d1.heal()
    // 同じ人が、セッションだけで来れば、通る。
    expect((await req(asSession('owner'), 'GET', '/')).status).toBe(200)
    expect(TEST_SESSION_HEADER).toBe('x-test-session-user')
  })
})

describe('the secret is shown once and kept nowhere (SPEC 9.3)', () => {
  test('after create, use, list and revoke: the secret is in the one response only — not in D1, the audit log, the logs or any other response', async () => {
    const { req, d1, whoami, sessionApp, env } = await scenario()
    const captured = captureConsole()
    const others: string[] = []
    let minted: KeyItem & { secret: string }
    try {
      const created = await req(asSession('owner'), 'POST', '/', {
        name: 'the one',
        expiresInDays: 30,
        scopes: ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'],
      })
      const createdText = await created.text()
      minted = JSON.parse(createdText) as KeyItem & { secret: string }
      // 1回の応答の中にも、1度だけ。
      expect(createdText.split(minted.secret)).toHaveLength(2)

      const exec = makeExecutionContext()
      others.push(await (await whoami(asKey(minted.secret))).text())
      await sessionApp.request(`${ORIGIN}/api/probe/whoami`, { headers: asKey(minted.secret) }, env, exec.ctx)
      await exec.settle()
      others.push(await (await req(asSession('owner'), 'GET', '/')).text())
      others.push(await (await req(asKey(minted.secret), 'GET', '/')).text())
      others.push(await (await req(asKey(minted.secret), 'POST', '/', { name: 'x', expiresInDays: 1 })).text())
      others.push(await (await req(asKey(`${minted.secret}x`), 'GET', '/')).text())
      others.push(await (await req(asSession('owner'), 'DELETE', `/${minted.id}`)).text())
      others.push(await (await whoami(asKey(minted.secret))).text())
      others.push(await (await req(asSession('owner'), 'GET', '/')).text())
    } finally {
      captured.restore()
    }
    const secret = minted.secret
    const tail = secret.slice(11)
    const hash = keyRow(d1, minted.id).hash as string

    // D1 の全部の表の、全部の行。
    const dump = dumpDatabase(d1.sqlite)
    expect(dump).toContain(minted.id)
    expect(dump).not.toContain(secret)
    expect(dump).not.toContain(tail)
    // 監査の記録。
    const audit = JSON.stringify(auditRows(d1))
    expect(auditRows(d1)).toHaveLength(2)
    expect(audit).not.toContain(secret)
    expect(audit).not.toContain(tail)
    expect(audit).not.toContain(hash)
    // 記録（console）。
    expect(captured.text()).not.toContain(secret)
    expect(captured.text()).not.toContain(tail)
    // ほかの応答。
    for (const text of others) {
      expect(text).not.toContain(secret)
      expect(text).not.toContain(tail)
      expect(text).not.toContain(hash)
    }
    // D1 に渡した文と値にも無い（渡したのは、ハッシュと、頭の部分だけ）。
    expect(d1.statements.join('\n')).not.toContain(secret)
    expect(JSON.stringify(d1.bound)).not.toContain(secret)
    expect(JSON.stringify(d1.bound)).not.toContain(tail)
    expect(d1.bound).toContain(hash)
  })

  test('the create response is the only place with a "secret" field; refusals never have one', async () => {
    const { req, mint } = await scenario()
    const minted = await mint('owner')
    expect(Object.keys(minted).sort()).toEqual(
      [
        'createdAt',
        'expiresAt',
        'id',
        'lastUsedAt',
        'name',
        'prefix',
        'revokedAt',
        'scopes',
        'secret',
        'status',
      ].sort(),
    )
    for (const res of [
      await req(asSession('owner'), 'GET', '/'),
      await req(asSession('owner'), 'DELETE', `/${minted.id}`),
      await req(asSession('owner'), 'POST', '/', { name: '', expiresInDays: 30 }),
      await req(asSession('owner'), 'POST', '/', { name: 'k' }),
    ]) {
      expect(await res.text()).not.toContain('"secret"')
    }
  })

  test('when storing fails, no secret is handed out and no half-made key is left', async () => {
    const { req, d1 } = await scenario()
    // 監査の記録の書き込みを失敗させる。キーの行と同じ取引なので、キーも残らない。
    d1.failWhen((sql) => /insert into "audit_log"/i.test(sql))
    const captured = captureConsole()
    let text = ''
    let status = 0
    try {
      const res = await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30 })
      status = res.status
      text = await res.text()
    } finally {
      captured.restore()
    }
    expect(status).toBeGreaterThanOrEqual(500)
    expect(text).not.toContain('appk_')
    expect(captured.text()).not.toContain('appk_')
    d1.heal()
    expect(count(d1, 'api_keys')).toBe(0)
    expect(count(d1, 'audit_log')).toBe(0)
  })
})

describe('audit log (SPEC 5.2: key issued, key revoked)', () => {
  test('creating writes one entry with who did it; revoking writes one more; revoking again writes none', async () => {
    const { req, mint, d1 } = await scenario()
    const minted = await mint('owner', { scopes: ['artifacts:read'] })
    let rows = auditRows(d1)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      org_id: null,
      actor_via: 'session',
      actor_user_id: 'owner',
      actor_credential_id: null,
      requested_by: null,
      action: AUDIT_API_KEY_CREATE,
      target_type: 'api_key',
      target_id: minted.id,
      artifact_id: null,
      created_at: minted.createdAt,
    })
    expect(JSON.parse(rows[0].detail as string)).toEqual({
      prefix: minted.prefix,
      scopes: ['artifacts:read'],
      expiresAt: minted.expiresAt,
    })

    await req(asSession('owner'), 'DELETE', `/${minted.id}`)
    rows = auditRows(d1)
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({
      actor_via: 'session',
      actor_user_id: 'owner',
      actor_credential_id: null,
      requested_by: null,
      action: AUDIT_API_KEY_REVOKE,
      target_type: 'api_key',
      target_id: minted.id,
    })
    expect(rows[1].detail).toBeNull()

    await req(asSession('owner'), 'DELETE', `/${minted.id}`)
    expect(auditRows(d1)).toHaveLength(2)
  })

  test('refused requests leave no entry: bad input, the cap, a key, another person, an unknown id', async () => {
    const { req, db, d1, mint } = await scenario()
    const theirs = await mint('other')
    const key = await mintKey(db, { userId: 'owner' })
    for (let i = 0; i < MAX_ACTIVE_KEYS - 1; i++) await seedApiKey(db, { userId: 'owner' })
    const before = count(d1, 'audit_log')
    await req(asSession('owner'), 'POST', '/', { name: 'over the cap', expiresInDays: 30 })
    await req(asSession('owner'), 'POST', '/', { name: 'k' })
    await req(asSession('owner'), 'POST', '/', { name: 'k', expiresInDays: 30, scopes: ['offline_access'] })
    await req(asKey(key.secret), 'POST', '/', { name: 'k', expiresInDays: 30 })
    await req(asKey(key.secret), 'DELETE', `/${key.id}`)
    await req(asSession('owner'), 'DELETE', `/${theirs.id}`)
    await req(asSession('owner'), 'DELETE', '/nope')
    expect(count(d1, 'audit_log')).toBe(before)
  })

  test('the audit entry and the key change are one batch: the revoke is not kept without its entry', async () => {
    const { req, mint, d1, whoami } = await scenario()
    const minted = await mint('owner')
    d1.failWhen((sql) => /^\s*update "api_keys"/i.test(sql))
    const captured = captureConsole()
    try {
      const res = await req(asSession('owner'), 'DELETE', `/${minted.id}`)
      expect(res.status).toBeGreaterThanOrEqual(500)
    } finally {
      captured.restore()
    }
    d1.heal()
    // 取り消しは入っておらず、監査の記録も、作ったときの1つだけ。
    expect(keyRow(d1, minted.id).revoked_at).toBeNull()
    expect(auditRows(d1)).toHaveLength(1)
    expect((await whoami(asKey(minted.secret))).status).toBe(200)
  })

  test('the routes only ever add to the audit log', async () => {
    const { req, mint, d1 } = await scenario()
    const minted = await mint('owner')
    await req(asSession('owner'), 'DELETE', `/${minted.id}`)
    const touching = d1.statements.filter((s) => /audit_log/.test(s))
    expect(touching.length).toBeGreaterThan(0)
    for (const s of touching) expect(s.trim()).toMatch(/^insert into "audit_log"/i)
  })
})

// ---------------------------------------------------------------------------------------------
// 本物のアプリ（app.ts の `app`）を、差し替えなしで呼ぶ。キーを種まきして、Bearer で `/api` の道を呼ぶ。
// ログイン（T1-2a）がまだ無いので、いま `/api` の下で API キーに答えを返す道は、API キーの経路と、「無い」だけ。
// だから、「門を通った」ことは、401（門が断った）ではなく 403 `session_required`・404（門の後ろが答えた）で確かめる。
// ---------------------------------------------------------------------------------------------
describe('the real app (app.ts), end to end with a seeded key', () => {
  async function real(envOverrides: Record<string, unknown> = {}) {
    const d1 = makeD1()
    await seedUser(d1.db, { id: 'owner' })
    const env = makeEnv(d1, envOverrides)
    const call = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}, ctx?: ExecutionContext) =>
      realApp.request(`${ORIGIN}${path}`, { ...init, headers }, env, ctx)
    return { d1, db: d1.db, call }
  }

  test('a live key passes the gate: the routes behind it answer (403 for key management, 404 for an unknown path)', async () => {
    const { db, call, d1 } = await real()
    const key = await mintKey(db, { userId: 'owner' })
    const list = await call('/api/api-keys', asKey(key.secret))
    expect(list.status).toBe(403)
    expect(((await list.json()) as Json).error).toBe('session_required')
    const unknown = await call('/api/does-not-exist', asKey(key.secret))
    expect(unknown.status).toBe(404)
    // 読んだのは、主のデータベースだけ。
    expect(d1.counts.sessions).toBe(0)
    // 安全のヘッダーは、ここにも付く。
    expect(list.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('without a key the same routes are still closed (the login is not built yet): 503', async () => {
    const { call } = await real()
    expect((await call('/api/api-keys')).status).toBe(503)
    expect((await call('/api/api-keys', { cookie: `${SESSION_COOKIE}=anything` })).status).toBe(503)
  })

  test('a made-up key, a revoked key, an expired key, a key of a turned-off owner, an unreadable row: all 401', async () => {
    const { db, call, d1 } = await real()
    const now = Date.now()
    await seedUser(db, { id: 'gone', isActive: false, deactivatedAt: now })
    const revoked = await mintKey(db, { userId: 'owner', revokedAt: now })
    const expired = await mintKey(db, { userId: 'owner', createdAt: now - 2 * DAY, expiresAt: now - 1 })
    const orphan = await mintKey(db, { userId: 'gone' })
    const damaged = await mintKey(db, { userId: 'owner' })
    d1.sqlite.prepare('UPDATE api_keys SET scopes = ? WHERE id = ?').run('["artifacts:read","admin"]', damaged.id)
    const captured = captureConsole()
    try {
      for (const [label, secret] of [
        ['made up', `${API_KEY_PREFIX}made-up`],
        ['prefix only', API_KEY_PREFIX],
        ['revoked', revoked.secret],
        ['expired', expired.secret],
        ['owner turned off', orphan.secret],
        ['unreadable row', damaged.secret],
      ]) {
        for (const path of ['/api/api-keys', '/api/does-not-exist', '/api/artifacts']) {
          for (const headers of [asKey(secret), { ...asKey(secret), cookie: `${SESSION_COOKIE}=x` }]) {
            const res = await call(path, headers)
            expect([label, path, res.status]).toEqual([label, path, 401])
            const body = (await res.json()) as Json
            expect(body.error).toBe('unauthorized')
            expect(JSON.stringify(body)).not.toContain(secret)
          }
        }
      }
      expect(captured.text()).not.toContain(damaged.secret)
    } finally {
      captured.restore()
    }
  })

  test('when D1 is down a key-shaped request is 503, not 401 — and it recovers', async () => {
    const { db, call, d1 } = await real()
    const key = await mintKey(db, { userId: 'owner' })
    d1.failWhen(() => true)
    const captured = captureConsole()
    try {
      for (const secret of [key.secret, `${API_KEY_PREFIX}made-up`]) {
        const res = await call('/api/api-keys', asKey(secret))
        expect(res.status).toBe(503)
        expect(((await res.json()) as Json).error).toBe('login_unavailable')
      }
      expect(captured.text()).not.toContain(key.secret)
    } finally {
      captured.restore()
    }
    d1.heal()
    expect((await call('/api/api-keys', asKey(key.secret))).status).toBe(403)
  })

  test('revoking in the database takes effect on the very next request', async () => {
    const { db, call, d1 } = await real()
    const key = await mintKey(db, { userId: 'owner' })
    expect((await call('/api/does-not-exist', asKey(key.secret))).status).toBe(404)
    d1.sqlite.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(Date.now(), key.id)
    expect((await call('/api/does-not-exist', asKey(key.secret))).status).toBe(401)
  })

  test('a key cannot create or revoke keys through the real app either', async () => {
    const { db, call, d1 } = await real()
    const key = await mintKey(db, { userId: 'owner', scopes: API_KEY_SCOPES })
    const created = await call('/api/api-keys', asKey(key.secret), {
      method: 'POST',
      body: JSON.stringify({ name: 'backdoor', expiresInDays: 365 }),
    })
    expect(created.status).toBe(403)
    const revoked = await call(`/api/api-keys/${key.id}`, asKey(key.secret), { method: 'DELETE' })
    expect(revoked.status).toBe(403)
    expect(count(d1, 'api_keys')).toBe(1)
    expect(keyRow(d1, key.id).revoked_at).toBeNull()
    expect(count(d1, 'audit_log')).toBe(0)
  })

  test('using a key records when it was last used — after the response, through waitUntil', async () => {
    const { db, call, d1 } = await real()
    const key = await mintKey(db, { userId: 'owner' })
    const exec = makeExecutionContext()
    const res = await call('/api/does-not-exist', asKey(key.secret), {}, exec.ctx)
    expect(res.status).toBe(404)
    expect(exec.pending).toHaveLength(1)
    await exec.settle()
    expect(Math.abs((keyRow(d1, key.id).last_used_at as number) - Date.now())).toBeLessThan(5000)
    // 続けて使っても、書き直さない（間隔の内）。
    const again = makeExecutionContext()
    await call('/api/does-not-exist', asKey(key.secret), {}, again.ctx)
    expect(again.pending).toHaveLength(0)
  })

  test('while writes are frozen a key still reads, and last-used is not written', async () => {
    const { db, call, d1 } = await real({ WRITE_FREEZE: '1' })
    const key = await mintKey(db, { userId: 'owner' })
    const exec = makeExecutionContext()
    expect((await call('/api/does-not-exist', asKey(key.secret), {}, exec.ctx)).status).toBe(404)
    await exec.settle()
    expect(exec.pending).toHaveLength(0)
    expect(keyRow(d1, key.id).last_used_at).toBeNull()
  })
})
