// API キーの確かめ（lib/api-key.ts）のテスト。
//
// Glance の lib/api-key.test.ts（17本。止め置きの台帳（T1-8a3））を、新しい表と範囲（権限の言葉）に合わせて
// 戻したもの（題に [upstream] と付けてある）と、試作D の 8章の15・9章の12、SPEC 7.3 のために足したもの。
// D1 は、手元の SQLite に本物の移行を当てたもの（src/test/api-key-kit.ts）。本体と同じドライバーで読む。
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { API_KEY_SCOPES, DEFAULT_API_KEY_SCOPES } from '@app/shared'
import { Hono } from 'hono'
import { primaryDb } from '../db/client'
import { seedUser } from '../db/seed'
import { type FakeD1, captureConsole, makeD1, mintKey } from '../test/api-key-kit'
import type { AppEnv, PersonResult } from '../types'
import {
  API_KEY_DISPLAY_PREFIX_LENGTH,
  API_KEY_PREFIX,
  CREATED_AT_SKEW_MS,
  DEFAULT_KEY_DURATION_DAYS,
  KEY_DURATIONS,
  LAST_USED_THROTTLE_MS,
  MAX_KEY_LIFETIME_MS,
  type StoredApiKeyRow,
  apiKeyDisplayPrefix,
  checkApiKey,
  generateApiKey,
  hashApiKey,
  looksLikeApiKey,
  readApiKeyRow,
  readStoredScopes,
  touchApiKeyLastUsed,
  verifyApiKey,
} from './api-key'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 24)

const b64urlDecode = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  )

/** 行をじかに書き換える（壊れた行を作る）。CHECK と外部キーは、この間だけ切る。 */
function corrupt(d1: FakeD1, id: string, column: string, value: unknown) {
  d1.sqlite.run('PRAGMA ignore_check_constraints = ON')
  d1.sqlite.run('PRAGMA foreign_keys = OFF')
  try {
    d1.sqlite.prepare(`UPDATE api_keys SET "${column}" = ? WHERE id = ?`).run(value as never, id)
  } finally {
    d1.sqlite.run('PRAGMA ignore_check_constraints = OFF')
    d1.sqlite.run('PRAGMA foreign_keys = ON')
  }
}

const rowOf = (d1: FakeD1, id: string) =>
  d1.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>

async function scenario(o: Parameters<typeof mintKey>[1] extends infer T ? Partial<T> : never = {}) {
  const d1 = makeD1()
  const userId = await seedUser(d1.db)
  const key = await mintKey(d1.db, { userId, createdAt: NOW - DAY, ...o })
  const check = (options: Parameters<typeof checkApiKey>[2] = {}) =>
    checkApiKey(d1.db, key.secret, { now: NOW, ...options })
  return { d1, userId, key, check }
}

const ANONYMOUS: PersonResult = { ok: false, reason: 'anonymous' }

let restoreConsole: (() => void) | null = null
afterEach(() => {
  setSystemTime()
  restoreConsole?.()
  restoreConsole = null
})
const quiet = () => {
  const captured = captureConsole()
  restoreConsole = captured.restore
  return captured
}

describe('generateApiKey', () => {
  test('[upstream] returns an "appk_"-prefixed, unpadded base64url secret carrying 32 CSPRNG bytes', () => {
    const a = generateApiKey()
    const b = generateApiKey()
    expect(a.startsWith('appk_')).toBe(true)
    expect(a).not.toEqual(b)

    const payload = a.slice(API_KEY_PREFIX.length)
    expect(payload).not.toContain('=')
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(b64urlDecode(payload)).toHaveLength(32)
  })

  test('the prefix is the fixed technical mark, and a key is 48 characters', () => {
    expect(API_KEY_PREFIX).toBe('appk_')
    expect(generateApiKey()).toHaveLength(48)
    expect(looksLikeApiKey(generateApiKey())).toBe(true)
  })

  test('1000 keys are all different', () => {
    expect(new Set(Array.from({ length: 1000 }, generateApiKey)).size).toBe(1000)
  })

  test('the display prefix is the mark plus 6 characters — never enough to rebuild the key', () => {
    const secret = generateApiKey()
    expect(API_KEY_DISPLAY_PREFIX_LENGTH).toBe(11)
    expect(apiKeyDisplayPrefix(secret)).toBe(secret.slice(0, 11))
    expect(apiKeyDisplayPrefix(secret)).toMatch(/^appk_[A-Za-z0-9_-]{6}$/)
    expect(secret.length - apiKeyDisplayPrefix(secret).length).toBe(37)
  })
})

describe('hashApiKey', () => {
  test('[upstream] is the plain SHA-256 hex digest of the UTF-8 secret, no salt/pepper (known vector)', async () => {
    // 決まった入力と答え。ほかのテストは、ハッシュを hashApiKey 自身で作るので、「何をハッシュにするか」が
    // 変わったこと（頭に何かを足す、など）に気づけるのは、このテストだけ。値は、試験用の文字（本物のキーではない）。
    expect(await hashApiKey('appk_test-secret')).toEqual(
      '98ae525aa4df8620e2c56966c63206228dea070cafc064dcbe44e0f7725b50df',
    )
  })

  test('[upstream] is deterministic lowercase hex SHA-256 of the secret', async () => {
    const hash = await hashApiKey('appk_test-secret')
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await hashApiKey('appk_test-secret')).toEqual(hash)
  })
})

describe('checkApiKey — a live key', () => {
  test('[upstream] CASE-03: a key expiring later today passes and maps id / userId / scopes', async () => {
    const { key, userId, check } = await scenario({ expiresAt: NOW + 4 * 60 * 60 * 1000 })
    expect(await check()).toEqual({
      ok: true,
      person: { via: 'api_key', userId, scopes: ['artifacts:read', 'artifacts:write'], credentialId: key.id },
    })
  })

  test('[upstream] CASE-04: the stored scopes come back unchanged, for every scope a key can hold', async () => {
    for (const scopes of [
      ['artifacts:read'],
      ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'],
      ['sharing:write'],
      ['artifacts:delete'],
    ] as const) {
      const { check } = await scenario({ scopes })
      const result = await check()
      expect(result.ok && result.person.via === 'api_key' ? [...result.person.scopes] : result).toEqual([...scopes])
    }
  })

  test('the person carries exactly via, userId, scopes and credentialId — no name, no prefix, no hash', async () => {
    const { check, key } = await scenario()
    const result = await check()
    if (!result.ok) throw new Error('expected the key to pass')
    expect(Object.keys(result.person).sort()).toEqual(['credentialId', 'scopes', 'userId', 'via'])
    expect(JSON.stringify(result)).not.toContain(key.secret)
    expect(JSON.stringify(result)).not.toContain(key.hash)
  })

  test('scopes are returned once each, in the fixed order, whatever the stored order', async () => {
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'scopes', '["artifacts:write","artifacts:read","artifacts:write"]')
    const result = await check()
    expect(result.ok && result.person.scopes).toEqual(['artifacts:read', 'artifacts:write'])
  })

  test('the default scopes are read and write only (SPEC 7.3)', () => {
    expect(DEFAULT_API_KEY_SCOPES).toEqual(['artifacts:read', 'artifacts:write'])
    expect(API_KEY_SCOPES).toEqual([
      'artifacts:read',
      'artifacts:write',
      'comments:reply',
      'sharing:write',
      'artifacts:delete',
    ])
  })
})

describe('checkApiKey — expiry (spike D 9-12: no key without an expiry)', () => {
  test('a key that expires while D1 is reading its row is refused', async () => {
    const { d1, key } = await scenario({ expiresAt: NOW + 1 })
    setSystemTime(NOW)
    d1.failWhen(() => {
      setSystemTime(NOW + 1)
      return false
    })
    expect(await checkApiKey(d1.db, key.secret)).toEqual(ANONYMOUS)
  })

  test('[upstream] CASE-01: a key whose expiry is one second in the past does not pass', async () => {
    const { check } = await scenario({ expiresAt: NOW - 1000 })
    expect(await check()).toEqual(ANONYMOUS)
  })

  test('the limit itself is already expired; one millisecond before it still passes', async () => {
    const { check } = await scenario({ expiresAt: NOW })
    expect(await check()).toEqual(ANONYMOUS)
    expect((await check({ now: NOW - 1 })).ok).toBe(true)
  })

  test('a key stops passing the moment its expiry is reached', async () => {
    const { check } = await scenario({ expiresAt: NOW + 5000 })
    expect((await check({ now: NOW + 4999 })).ok).toBe(true)
    expect(await check({ now: NOW + 5000 })).toEqual(ANONYMOUS)
    expect(await check({ now: NOW + 365 * DAY })).toEqual(ANONYMOUS)
  })

  test('the table itself refuses a row without an expiry', async () => {
    const { d1, key } = await scenario()
    expect(() => d1.sqlite.prepare('UPDATE api_keys SET expires_at = NULL WHERE id = ?').run(key.id)).toThrow(
      /NOT NULL constraint failed: api_keys\.expires_at/,
    )
  })

  test('a damaged expiry is never read as "no expiry" (stored in the row)', async () => {
    quiet()
    for (const expiresAt of ['not-a-date', '', 'tomorrow', '2027-01-01T00:00:00.000Z', '{}', '[]', 1.5, -1, 0, 12345]) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, 'expires_at', expiresAt)
      expect([JSON.stringify(expiresAt), await check()]).toEqual([JSON.stringify(expiresAt), ANONYMOUS])
    }
  })

  test('an expiry further away than the longest allowed lifetime is refused — a far-future date is not "no expiry"', async () => {
    quiet()
    for (const expiresAt of [9999999999999, NOW + 10 * 365 * DAY, NOW - DAY + MAX_KEY_LIFETIME_MS + 1]) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, 'expires_at', expiresAt)
      expect([expiresAt, await check()]).toEqual([expiresAt, ANONYMOUS])
    }
    // ちょうど最長（1年）は通る。
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'expires_at', NOW - DAY + MAX_KEY_LIFETIME_MS)
    expect((await check()).ok).toBe(true)
    expect(MAX_KEY_LIFETIME_MS).toBe(365 * DAY)
  })

  test('a creation time in the future cannot stretch the lifetime', async () => {
    quiet()
    const { d1, key, check } = await scenario()
    // 「10年後に作った」ことにして、期限を、その1年後にする。
    corrupt(d1, key.id, 'created_at', NOW + 10 * 365 * DAY)
    corrupt(d1, key.id, 'expires_at', NOW + 11 * 365 * DAY)
    expect(await check()).toEqual(ANONYMOUS)
    // 時計のずれの幅までは許す。
    corrupt(d1, key.id, 'created_at', NOW + CREATED_AT_SKEW_MS)
    corrupt(d1, key.id, 'expires_at', NOW + CREATED_AT_SKEW_MS + DAY)
    expect((await check()).ok).toBe(true)
    corrupt(d1, key.id, 'created_at', NOW + CREATED_AT_SKEW_MS + 1)
    expect(await check()).toEqual(ANONYMOUS)
  })

  test('every duration a key can be created with fits the longest lifetime; the default is 90 days, the longest one year', () => {
    expect(KEY_DURATIONS).toEqual([1, 7, 30, 90, 180, 365])
    expect(DEFAULT_KEY_DURATION_DAYS).toBe(90)
    for (const days of KEY_DURATIONS) expect(days * DAY).toBeLessThanOrEqual(MAX_KEY_LIFETIME_MS)
  })
})

describe('checkApiKey — revocation', () => {
  test('[upstream] CASE-02: a revoked key does not pass, but its row is still readable directly (tombstone)', async () => {
    const { d1, key, check } = await scenario({ revokedAt: NOW - 1 })
    expect(await check()).toEqual(ANONYMOUS)
    const row = rowOf(d1, key.id)
    expect(row).toBeDefined()
    expect(row.revoked_at).not.toBeNull()
  })

  test('revoking takes effect on the very next check', async () => {
    const { d1, key, check } = await scenario()
    expect((await check()).ok).toBe(true)
    d1.sqlite.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(NOW, key.id)
    expect(await check()).toEqual(ANONYMOUS)
    // 取り消した時刻が、今より先でも（時計のずれ）、取り消しは取り消し。
    d1.sqlite.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(NOW + 60_000, key.id)
    expect(await check()).toEqual(ANONYMOUS)
  })

  test('a damaged revocation time is never read as "not revoked"', async () => {
    quiet()
    for (const revokedAt of ['garbage', '', 1.5, -5, '0', 'null', '[]']) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, 'revoked_at', revokedAt)
      expect([JSON.stringify(revokedAt), await check()]).toEqual([JSON.stringify(revokedAt), ANONYMOUS])
    }
  })
})

describe('checkApiKey — every stored field is checked (spike D 8-15, SPEC 7.3)', () => {
  test('[upstream] an unknown hash does not pass', async () => {
    const d1 = makeD1()
    expect(await checkApiKey(d1.db, 'appk_never-issued', { now: NOW })).toEqual(ANONYMOUS)
  })

  test('[upstream] an unparseable scopes blob fails closed, and does not throw', async () => {
    quiet()
    const { d1, key, check } = await scenario()
    // JSON として読めない文字を、じかに入れる。
    corrupt(d1, key.id, 'scopes', 'not-json')
    await expect(check()).resolves.toEqual(ANONYMOUS)
  })

  test('[upstream] CASE-06: a parseable but wrong-shape scopes blob fails closed (shape, not just JSON syntax)', async () => {
    quiet()
    const { d1, key, check } = await scenario()
    // JSON としては正しい。並びでもある。けれど、この製品に無い言葉。
    corrupt(d1, key.id, 'scopes', '["nope"]')
    await expect(check()).resolves.toEqual(ANONYMOUS)
  })

  // 上の1本は、形の確かめの枝の1つだけを見る。残りの枝も、それぞれが、壊れた行を通してしまう別々の道なので、
  // 1本ずつ確かめる。`scopes` が並びでなく文字のとき、がいちばん危ない: 文字の `includes` は、部分の一致になる
  // （'artifacts:read' が 'artifacts:read_everything' に「含まれる」）。
  test.each([
    ['holds values that are not strings', '[1, {}]'],
    ['is a bare string rather than an array', '"artifacts:read"'],
    ['is null', 'null'],
    ['mixes a known word with an unknown one', '["artifacts:read", "admin"]'],
  ])('[upstream] a scopes blob that %s fails closed', async (_label, scopes) => {
    quiet()
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'scopes', scopes)
    await expect(check()).resolves.toEqual(ANONYMOUS)
  })

  test('offline_access never rides on a key, alone or next to real scopes', async () => {
    quiet()
    for (const scopes of ['["offline_access"]', '["artifacts:read","offline_access"]']) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, 'scopes', scopes)
      expect([scopes, await check()]).toEqual([scopes, ANONYMOUS])
    }
  })

  test('more unreadable scopes: empty list, object, number, different case, stray spaces, nested list', async () => {
    quiet()
    for (const scopes of [
      '[]',
      '{"0":"artifacts:read"}',
      '7',
      '["Artifacts:Read"]',
      '[" artifacts:read"]',
      '[["artifacts:read"]]',
      '["artifacts:read",null]',
      '',
    ]) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, 'scopes', scopes)
      expect([scopes, await check()]).toEqual([scopes, ANONYMOUS])
    }
  })

  test('a row that kept the whole key in its prefix column is refused', async () => {
    quiet()
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'prefix', key.secret)
    expect(await check()).toEqual(ANONYMOUS)
  })

  test('other damaged columns: prefix, creation time, last-used time', async () => {
    quiet()
    for (const [column, value] of [
      ['prefix', 'sk_live_abcdef'],
      ['prefix', ''],
      ['prefix', 'appk_has space'],
      ['created_at', 'yesterday'],
      ['created_at', -1],
      ['created_at', 1.5],
      ['last_used_at', 'recently'],
      ['last_used_at', -1],
      ['last_used_at', 0.5],
    ] as const) {
      const { d1, key, check } = await scenario()
      corrupt(d1, key.id, column, value)
      expect([column, value, await check()]).toEqual([column, value, ANONYMOUS])
    }
  })

  test('a key whose owner row is missing is refused', async () => {
    quiet()
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'user_id', 'nobody')
    expect(await check()).toEqual(ANONYMOUS)
    corrupt(d1, key.id, 'user_id', '')
    expect(await check()).toEqual(ANONYMOUS)
  })

  test('two rows for one hash (a broken table) authenticate nobody', async () => {
    quiet()
    const { d1, key, userId, check } = await scenario()
    d1.sqlite.run('DROP INDEX api_keys_hash_unq')
    d1.sqlite
      .prepare(
        'INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('twin', userId, 'twin', 'appk_twin', key.hash, '["artifacts:read"]', NOW + DAY, NOW - DAY)
    expect(await check()).toEqual(ANONYMOUS)
  })

  // 行の確かめそのもの。D1 には入れられない値（NOT NULL や型で止まるもの）も、ここで確かめる。
  describe('readApiKeyRow (pure)', () => {
    const HASH = 'a'.repeat(64)
    const good: StoredApiKeyRow = {
      id: 'key-1',
      userId: 'u-1',
      name: 'ci',
      prefix: 'appk_AbC123',
      hash: HASH,
      scopesText: '["artifacts:read"]',
      expiresAt: NOW + DAY,
      createdAt: NOW - DAY,
      lastUsedAt: null,
      revokedAt: null,
      ownerActive: 1,
    }
    const read = (over: Partial<StoredApiKeyRow>) => readApiKeyRow({ ...good, ...over }, HASH, NOW)

    test('a well-formed row is readable', () => {
      expect(read({})).toEqual({
        ok: true,
        id: 'key-1',
        userId: 'u-1',
        name: 'ci',
        prefix: 'appk_AbC123',
        scopes: ['artifacts:read'],
        expiresAt: NOW + DAY,
        createdAt: NOW - DAY,
        lastUsedAt: null,
      })
      expect(read({ lastUsedAt: NOW - 5, ownerActive: true }).ok).toBe(true)
    })

    test('a missing expiry — null, undefined, absent — is unreadable, never "no expiry"', () => {
      for (const expiresAt of [null, undefined, '', 'never', Number.NaN, Number.POSITIVE_INFINITY, true, {}, []]) {
        expect([String(expiresAt), read({ expiresAt })]).toEqual([
          String(expiresAt),
          { ok: false, why: 'unreadable', field: 'expiresAt' },
        ])
      }
      const { expiresAt: _dropped, ...withoutExpiry } = good
      expect(readApiKeyRow(withoutExpiry as StoredApiKeyRow, HASH, NOW)).toEqual({
        ok: false,
        why: 'unreadable',
        field: 'expiresAt',
      })
    })

    test('each field is checked on its own: one bad field is enough', () => {
      const cases: [Partial<StoredApiKeyRow>, string][] = [
        [{ id: '' }, 'id'],
        [{ id: 7 }, 'id'],
        [{ id: null }, 'id'],
        [{ id: 'x'.repeat(129) }, 'id'],
        [{ userId: '' }, 'userId'],
        [{ userId: 7 }, 'userId'],
        [{ userId: null }, 'userId'],
        [{ name: null }, 'name'],
        [{ name: 5 }, 'name'],
        [{ name: '   ' }, 'name'],
        [{ name: 'a'.repeat(201) }, 'name'],
        [{ prefix: null }, 'prefix'],
        [{ prefix: 'glk_abc' }, 'prefix'],
        [{ prefix: `appk_${'a'.repeat(7)}` }, 'prefix'],
        [{ hash: 'ABC' }, 'hash'],
        [{ hash: 'b'.repeat(64) }, 'hash'],
        [{ hash: HASH.toUpperCase() }, 'hash'],
        [{ hash: null }, 'hash'],
        [{ scopesText: null }, 'scopesText'],
        [{ scopesText: ['artifacts:read'] }, 'scopesText'],
        [{ scopesText: '[]' }, 'scopesText'],
        [{ scopesText: '["offline_access"]' }, 'scopesText'],
        [{ createdAt: null }, 'createdAt'],
        [{ createdAt: '0' }, 'createdAt'],
        [{ expiresAt: NOW - DAY }, 'expiresAt'],
        [{ expiresAt: NOW - 2 * DAY }, 'expiresAt'],
        [{ lastUsedAt: undefined }, 'lastUsedAt'],
        [{ lastUsedAt: 'x' }, 'lastUsedAt'],
        [{ revokedAt: undefined }, 'revokedAt'],
        [{ revokedAt: true }, 'revokedAt'],
        [{ revokedAt: 'x' }, 'revokedAt'],
        [{ ownerActive: null }, 'ownerActive'],
        [{ ownerActive: undefined }, 'ownerActive'],
        [{ ownerActive: 2 }, 'ownerActive'],
        [{ ownerActive: 'yes' }, 'ownerActive'],
      ]
      for (const [over, field] of cases) {
        expect([JSON.stringify(over), read(over)]).toEqual([
          JSON.stringify(over),
          { ok: false, why: 'unreadable', field },
        ])
      }
    })

    test('readable but not usable: revoked, expired, owner turned off — in that order', () => {
      expect(read({ revokedAt: NOW - 1 })).toEqual({ ok: false, why: 'revoked' })
      expect(read({ revokedAt: 0 })).toEqual({ ok: false, why: 'revoked' })
      expect(read({ expiresAt: NOW })).toEqual({ ok: false, why: 'expired' })
      expect(read({ ownerActive: 0 })).toEqual({ ok: false, why: 'owner_inactive' })
      expect(read({ ownerActive: false })).toEqual({ ok: false, why: 'owner_inactive' })
      expect(read({ revokedAt: NOW - 1, expiresAt: NOW, ownerActive: 0 })).toEqual({ ok: false, why: 'revoked' })
    })

    test('readStoredScopes reads only a non-empty list of words a key can hold', () => {
      expect(readStoredScopes('["artifacts:delete","artifacts:read"]')).toEqual(['artifacts:read', 'artifacts:delete'])
      for (const text of ['[]', 'null', '"artifacts:read"', '["x"]', '["offline_access"]', '{', 5, null, undefined]) {
        expect([String(text), readStoredScopes(text)]).toEqual([String(text), null])
      }
    })
  })
})

describe('checkApiKey — the owner', () => {
  test('a key whose owner was turned off does not pass; turning the owner back on restores it', async () => {
    const { d1, userId, check } = await scenario()
    expect((await check()).ok).toBe(true)
    d1.sqlite.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(userId)
    expect(await check()).toEqual(ANONYMOUS)
    d1.sqlite.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(userId)
    expect((await check()).ok).toBe(true)
  })

  test("another person's key resolves to its own owner, never to someone else", async () => {
    const d1 = makeD1()
    const alice = await seedUser(d1.db)
    const bob = await seedUser(d1.db)
    const aliceKey = await mintKey(d1.db, { userId: alice, createdAt: NOW - DAY })
    const bobKey = await mintKey(d1.db, { userId: bob, createdAt: NOW - DAY })
    const a = await checkApiKey(d1.db, aliceKey.secret, { now: NOW })
    const b = await checkApiKey(d1.db, bobKey.secret, { now: NOW })
    expect(a.ok && a.person.userId).toBe(alice)
    expect(b.ok && b.person.userId).toBe(bob)
  })
})

describe('checkApiKey — what is not a key', () => {
  test('a wrong key, a key cut short, a longer key, different case — none pass', async () => {
    const { key, d1 } = await scenario()
    for (const token of [
      `${key.secret.slice(0, -4)}AAAA`,
      key.secret.slice(0, -1),
      `${key.secret}A`,
      key.secret.toUpperCase().replace('APPK_', 'appk_'),
      `${key.secret} `,
      API_KEY_PREFIX,
      `${API_KEY_PREFIX}${'A'.repeat(100_000)}`,
    ]) {
      expect(await checkApiKey(d1.db, token, { now: NOW })).toEqual(ANONYMOUS)
    }
    expect((await checkApiKey(d1.db, key.secret, { now: NOW })).ok).toBe(true)
  })

  test('a token without the key prefix is refused without asking the database', async () => {
    const { key, d1 } = await scenario()
    d1.resetCounts()
    for (const token of [
      '',
      'user:grant:secret',
      'Bearer',
      key.secret.slice(API_KEY_PREFIX.length),
      key.hash,
      `x${key.secret}`,
    ]) {
      expect(await checkApiKey(d1.db, token, { now: NOW })).toEqual(ANONYMOUS)
    }
    expect(d1.statements).toEqual([])
  })

  test('the hash of a key does not work as a key', async () => {
    const { key, d1 } = await scenario()
    expect(await checkApiKey(d1.db, `${API_KEY_PREFIX}${key.hash}`, { now: NOW })).toEqual(ANONYMOUS)
  })
})

describe('checkApiKey — the lookup', () => {
  test('one indexed read by hash; the key itself is never sent to the database', async () => {
    const { key, d1, check } = await scenario({ lastUsedAt: NOW - 1 })
    d1.resetCounts()
    expect((await check()).ok).toBe(true)
    expect(d1.statements).toHaveLength(1)
    expect(d1.statements[0]).toMatch(/^select/i)
    expect(d1.statements[0]).toContain('"api_keys"."hash" = ?')
    // 渡したのは、ハッシュだけ。元の値は、どの文にも、どの値にも無い。
    expect(d1.bound).toContain(key.hash)
    expect(JSON.stringify(d1.bound)).not.toContain(key.secret)
    expect(d1.statements.join('\n')).not.toContain(key.secret)
    // 索引が、実際に使われる。
    const plan = d1.sqlite.prepare('EXPLAIN QUERY PLAN SELECT * FROM api_keys WHERE hash = ?').all(key.hash)
    expect(JSON.stringify(plan)).toContain('api_keys_hash_unq')
  })

  test('[upstream → rewritten] credential reads go to the primary only: no D1 session is ever opened', async () => {
    // 元のテストは「GLANCE_DB があれば first-primary のセッションで読む」。いまは、読み取りの複製を読む道
    // （Sessions API）を、どこからも開かない（SPEC 5.1、db/client.ts）。確かめるのは、同じねらい:
    // 取り消しの前の値を返しうる所から、キーの行を読まないこと。
    const { d1, check } = await scenario()
    d1.resetCounts()
    expect((await check()).ok).toBe(true)
    expect(d1.counts.sessions).toBe(0)
    expect(d1.statements.length).toBeGreaterThan(0)
  })

  test('[upstream → rewritten] verifyApiKey reads through the client the app put on the request (c.get("db"))', async () => {
    // 元のテストは「GLANCE_DB が無ければ c.get('db') に落ちる」。いまは、いつも c.get('db')
    // （門の前のミドルウェアが付ける、主のデータベースだけを読むクライアント）。別のつなぎを自分で開かない。
    const { d1, key, userId } = await scenario({ createdAt: Date.now() - DAY })
    const unusedBinding = makeD1()
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('db', d1.db)
      await next()
    })
    let seen: PersonResult | undefined
    app.get('/x', async (c) => {
      seen = await verifyApiKey(c, key.secret)
      return c.text('ok')
    })
    // env.DB には、別の（空の）データベースを入れておく。そちらを読んだら、キーは見つからない。
    await app.request('/x', {}, { DB: unusedBinding.binding } as unknown as AppEnv['Bindings'])
    expect(seen).toEqual({
      ok: true,
      person: { via: 'api_key', userId, scopes: ['artifacts:read', 'artifacts:write'], credentialId: key.id },
    })
    expect(unusedBinding.statements).toEqual([])
    expect(unusedBinding.counts.sessions).toBe(0)
  })

  test('verifyApiKey without a database on the request cannot check: 503, not 401', async () => {
    const app = new Hono<AppEnv>()
    let seen: PersonResult | undefined
    app.get('/x', async (c) => {
      seen = await verifyApiKey(c, generateApiKey())
      return c.text('ok')
    })
    await app.request('/x')
    expect(seen).toEqual({ ok: false, reason: 'unavailable', detail: 'api_key_database_missing' })
  })
})

describe('checkApiKey — 401 and 503 are kept apart', () => {
  test('when D1 does not answer, the result is "cannot check" (503), for a real key and a made-up one alike', async () => {
    const { d1, key, check } = await scenario()
    d1.failWhen(() => true)
    const down = await check()
    expect(down).toEqual({ ok: false, reason: 'unavailable', detail: 'api_key_lookup_failed:Error' })
    expect(await checkApiKey(d1.db, 'appk_made-up', { now: NOW })).toEqual(down)
    // 理由の印に、キーは入らない。
    expect(JSON.stringify(down)).not.toContain(key.secret)
    d1.heal()
    expect((await check()).ok).toBe(true)
    expect(await checkApiKey(d1.db, 'appk_made-up', { now: NOW })).toEqual(ANONYMOUS)
  })

  test('a hung D1 call ends as "cannot check" at the deadline', async () => {
    const hang = { prepare: () => ({ bind: () => ({ raw: () => new Promise(() => {}) }) }) }
    const db = primaryDb(hang as unknown as D1Database, 20)
    const result = await checkApiKey(db, generateApiKey(), { now: NOW })
    expect(result).toEqual({ ok: false, reason: 'unavailable', detail: 'api_key_lookup_failed:Error' })
  })

  test('the detail carries only the kind of error — never its message', async () => {
    const d1 = makeD1()
    const secret = generateApiKey()
    d1.failWhen(() => {
      throw new TypeError(`could not run query for ${secret}`)
    })
    const result = await checkApiKey(d1.db, secret, { now: NOW })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain('could not run')
  })
})

describe('last_used_at — never slows or fails a request', () => {
  test('the first use records the time; the write is handed to defer and not awaited', async () => {
    const { d1, key, check } = await scenario()
    const deferred: Promise<unknown>[] = []
    // 書き込みは失敗させる。それでも、確かめは通る。
    d1.failWhen((sql) => /^update/i.test(sql))
    const captured = quiet()
    const result = await check({ defer: (work) => deferred.push(work) })
    expect(result.ok).toBe(true)
    expect(deferred).toHaveLength(1)
    await expect(deferred[0]).resolves.toBeUndefined()
    expect(rowOf(d1, key.id).last_used_at).toBeNull()
    expect(captured.text()).toContain('last_used_at was not updated')
    expect(captured.text()).not.toContain(key.secret)

    d1.heal()
    await check({ defer: (work) => deferred.push(work) })
    await Promise.all(deferred)
    expect(rowOf(d1, key.id).last_used_at).toBe(NOW)
  })

  test('authentication completes while the last-used write is still pending', async () => {
    const { d1, key } = await scenario()
    const gate = Promise.withResolvers<void>()
    const binding = {
      prepare: (query: string) => {
        const stmt = d1.binding.prepare(query)
        if (!/^update/i.test(query)) return stmt
        return {
          bind: (...params: unknown[]) => ({
            run: async () => {
              await gate.promise
              return stmt.bind(...params).run()
            },
          }),
        }
      },
    }
    const checks: Promise<unknown>[] = []
    const auth = checkApiKey(primaryDb(binding as D1Database), key.secret, {
      now: NOW,
      defer: (work) => checks.push(work),
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const delayed = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 150)
      })
      expect(await Promise.race([auth, delayed])).toMatchObject({ ok: true })
      expect(checks).toHaveLength(1)
      expect(rowOf(d1, key.id).last_used_at).toBeNull()
    } finally {
      clearTimeout(timer)
      gate.resolve()
      await auth
      await Promise.all(checks)
    }
    expect(rowOf(d1, key.id).last_used_at).toBe(NOW)
  })

  test('within the window nothing is written at all; after it, once', async () => {
    const { d1, key, check } = await scenario({ lastUsedAt: NOW - LAST_USED_THROTTLE_MS + 1 })
    const deferred: Promise<unknown>[] = []
    d1.resetCounts()
    for (let i = 0; i < 5; i++) expect((await check({ defer: (w) => deferred.push(w) })).ok).toBe(true)
    await Promise.all(deferred)
    expect(deferred).toHaveLength(0)
    expect(d1.statements.filter((s) => /^update/i.test(s))).toEqual([])
    expect(rowOf(d1, key.id).last_used_at).toBe(NOW - LAST_USED_THROTTLE_MS + 1)

    const later = NOW + 1
    await check({ now: later, defer: (w) => deferred.push(w) })
    await Promise.all(deferred)
    expect(rowOf(d1, key.id).last_used_at).toBe(later)
    expect(LAST_USED_THROTTLE_MS).toBe(60 * 60 * 1000)
  })

  test('20 requests at once: every one passes, and only the first write changes the row', async () => {
    const { d1, key } = await scenario()
    const deferred: Promise<unknown>[] = []
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        checkApiKey(d1.db, key.secret, { now: NOW + i, defer: (w) => deferred.push(w) }),
      ),
    )
    await Promise.all(deferred)
    expect(results.every((r) => r.ok)).toBe(true)
    const stamped = rowOf(d1, key.id).last_used_at as number
    expect(stamped).toBeGreaterThanOrEqual(NOW)
    expect(stamped).toBeLessThan(NOW + 20)
    // 条件は SQL の中にある: 2回目からの UPDATE は、1行も変えない。
    await touchApiKeyLastUsed(d1.db, key.id, NOW + 500)
    expect(rowOf(d1, key.id).last_used_at).toBe(stamped)
  })

  test('nothing is written while writes are frozen, and nothing for a key that did not pass', async () => {
    const { d1, key, check } = await scenario()
    d1.resetCounts()
    expect((await check({ writeFrozen: true })).ok).toBe(true)
    expect(d1.statements.filter((s) => /^update/i.test(s))).toEqual([])

    d1.sqlite.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(NOW, key.id)
    d1.resetCounts()
    expect(await check()).toEqual(ANONYMOUS)
    expect(d1.statements.filter((s) => /^update/i.test(s))).toEqual([])
    // じかに呼んでも、取り消したキーの行は変わらない。
    await touchApiKeyLastUsed(d1.db, key.id, NOW)
    expect(rowOf(d1, key.id).last_used_at).toBeNull()
  })

  test('without defer the check still returns; a defer that throws does not fail it either', async () => {
    const { d1, key, check } = await scenario()
    expect((await check()).ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(rowOf(d1, key.id).last_used_at).toBe(NOW)

    const second = await scenario()
    const result = await second.check({
      defer: () => {
        throw new Error('no execution context')
      },
    })
    expect(result.ok).toBe(true)
  })

  test('touchApiKeyLastUsed never throws', async () => {
    quiet()
    const d1 = makeD1()
    d1.failWhen(() => true)
    await expect(touchApiKeyLastUsed(d1.db, 'any', NOW)).resolves.toBeUndefined()
  })
})

describe('the key never reaches a log', () => {
  test('refusing an unreadable row logs only the field name — not the key, not the hash, not the value', async () => {
    const { d1, key, check } = await scenario()
    corrupt(d1, key.id, 'expires_at', 'never-ever')
    const captured = quiet()
    expect(await check()).toEqual(ANONYMOUS)
    const text = captured.text()
    expect(text).toContain('unreadable row')
    expect(text).not.toContain(key.id)
    expect(text).toContain('expiresAt')
    expect(text).not.toContain(key.secret)
    expect(text).not.toContain(key.secret.slice(API_KEY_PREFIX.length))
    expect(text).not.toContain(key.hash)
    expect(text).not.toContain('never-ever')
  })

  test('ordinary refusals (unknown, revoked, expired) and a D1 failure log nothing that contains the key', async () => {
    const { d1, key, check } = await scenario()
    const captured = quiet()
    await checkApiKey(d1.db, `${key.secret}x`, { now: NOW })
    await check({ now: NOW + 400 * DAY })
    d1.sqlite.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(NOW, key.id)
    await check()
    d1.failWhen(() => true)
    await check()
    expect(captured.text()).not.toContain(key.secret)
    expect(captured.text()).not.toContain(key.secret.slice(API_KEY_PREFIX.length))
  })

  test('[upstream] CASE-05: the plaintext secret appears nowhere in the stored row', async () => {
    const { d1, key } = await scenario()
    const row = rowOf(d1, key.id)
    expect(JSON.stringify(row)).not.toContain(key.secret)
    expect(row.hash).toBe(key.hash)
    expect(row.prefix).toBe(key.secret.slice(0, 11))
  })

  test('the source never hands a token or a secret to console', () => {
    for (const file of ['lib/api-key.ts', 'routes/api-keys.ts']) {
      const source = readFileSync(join(import.meta.dir, '..', file), 'utf8')
      const calls = source.match(/console\.\w+\([^)]*\)/g) ?? []
      // 文字の部分（決まった文）は除いて、渡している値の名前だけを見る。
      const values = calls.map((call) => call.replace(/'[^']*'/g, "''"))
      for (const call of values) expect(call).not.toMatch(/token|secret|hash|rows\[0\]\)|Authorization|body/i)
      if (file === 'lib/api-key.ts') expect(calls.length).toBeGreaterThanOrEqual(3)
    }
  })
})
