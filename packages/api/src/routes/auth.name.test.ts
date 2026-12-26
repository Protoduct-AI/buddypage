// 表示名（TV-2。GET /api/me の `nameEditable` と PUT /api/me/name）。12/9 本番の通し試験のつまずき2:
// メールのコードで登録した人には名前が無く、その人が招くと、招待のメールの件名が「ほかの利用者が…」になる。
// 守りは本体と同じ順（書き込み止め → CSRF → D1 → ログインの門）。違うのはセッションの確かめだけ。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { users } from '../db/schema'
import { seedMember, seedOrg, seedUser } from '../db/seed'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { asKey, makeD1, makeEnv, mintKey, ORIGIN } from '../test/api-key-kit'
import type { AppEnv, PersonResult } from '../types'
import { cleanUserText } from '../mail/templates'
import { auth, parseDisplayName } from './auth'

const HEADER = 'x-test-session-user'
const NAMED = 'x-test-name-from-login'

function setup(overrides: Record<string, unknown> = {}) {
  const d1 = makeD1()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', writeFreeze)
  app.use('/api/*', requireSameOrigin)
  app.use('/api/*', withDb)
  app.use(
    '/api/*',
    createLoginGate({
      looksLikeApiKey,
      verifyApiKey,
      currentPerson: async (c): Promise<PersonResult> => {
        const userId = c.req.header(HEADER)
        return userId
          ? {
              ok: true,
              person: {
                via: 'session',
                userId,
                loginProvider: 'access',
                nameFromLogin: c.req.header(NAMED) === '1',
              },
            }
          : { ok: false, reason: 'anonymous' }
      },
    }),
  )
  app.route('/api', auth)
  const env = makeEnv(d1, { RL_WRITE: { limit: async () => ({ success: true }) }, ...overrides })
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const res = await app.request(
      `${ORIGIN}${path}`,
      { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
      env,
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const as = (userId: string, nameFromLogin = false) => ({
    [HEADER]: userId,
    ...(nameFromLogin ? { [NAMED]: '1' } : {}),
    Origin: ORIGIN,
    'Content-Type': 'application/json',
  })
  const nameOf = async (userId: string) =>
    (await d1.db.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0]?.name ?? null
  return { db: d1.db, call, as, nameOf }
}

async function person(t: ReturnType<typeof setup>, name: string | null = null) {
  const org = await seedOrg(t.db)
  const me = await seedUser(t.db, { name })
  await seedMember(t.db, org, me)
  return me
}

describe('display name (TV-2)', () => {
  test('a person without a name from the sign-in sets one; /api/me shows it and nameEditable', async () => {
    const t = setup()
    const me = await person(t)
    const before = await t.call('GET', '/api/me', t.as(me))
    expect((before.body.user as Record<string, unknown>).name).toBeNull()
    expect((before.body.user as Record<string, unknown>).nameEditable).toBe(true)

    const set = await t.call('PUT', '/api/me/name', t.as(me), { name: '  山田  花子 ' })
    expect(set.status).toBe(200)
    expect(set.body).toEqual({ name: '山田 花子' })
    expect(await t.nameOf(me)).toBe('山田 花子')
    const after = await t.call('GET', '/api/me', t.as(me))
    expect((after.body.user as Record<string, unknown>).name).toBe('山田 花子')
  })

  test('a person whose sign-in gives a name cannot change it here (409), and /api/me says so', async () => {
    const t = setup()
    const me = await person(t, 'Google Name')
    const me1 = await t.call('GET', '/api/me', t.as(me, true))
    expect((me1.body.user as Record<string, unknown>).nameEditable).toBe(false)
    const refused = await t.call('PUT', '/api/me/name', t.as(me, true), { name: 'Other' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toBe('name_from_login')
    expect(await t.nameOf(me)).toBe('Google Name')
  })

  test('bad names are refused (422) and nothing is written', async () => {
    const t = setup()
    const me = await person(t)
    for (const body of [
      { name: '' },
      { name: '   ' },
      { name: 'a'.repeat(41) },
      { name: 'line\nbreak' },
      { name: 'tab\there' },
      { name: 'rtl‮evil' },
      { name: 'see https://evil.example' },
      { name: 'www.evil.example' },
      { name: 'ｗｗｗ．evil' },
      { name: 'me@example.com' },
      { name: 'evil.example' },
      { name: 'J. Smith' },
      { name: 42 },
      { name: 'ok', extra: true },
      {},
    ]) {
      const res = await t.call('PUT', '/api/me/name', t.as(me), body)
      expect(res.status).toBe(422)
      expect(res.body.error).toBe('invalid_name')
    }
    expect(await t.nameOf(me)).toBeNull()
    // 40 文字ちょうどは通る（絵文字は1文字として数える）。
    expect((await t.call('PUT', '/api/me/name', t.as(me), { name: '🙂'.repeat(40) })).status).toBe(200)
  })

  test('API keys cannot change the name; without the same origin it is refused', async () => {
    const t = setup()
    const me = await person(t)
    const key = await mintKey(t.db, { userId: me })
    const byKey = await t.call('PUT', '/api/me/name', asKey(key.secret), { name: 'Agent' })
    expect(byKey.status).toBe(403)
    const { Origin: _origin, ...noOrigin } = t.as(me)
    const cross = await t.call('PUT', '/api/me/name', { ...noOrigin, Origin: 'https://evil.example' }, { name: 'X' })
    expect(cross.status).toBe(403)
    expect(await t.nameOf(me)).toBeNull()
  })

  test('parseDisplayName keeps ordinary names', () => {
    expect(parseDisplayName('Ana María')).toBe('Ana María')
    expect(parseDisplayName('李 小龍')).toBe('李 小龍')
    expect(parseDisplayName("O'Brien-Smith")).toBe("O'Brien-Smith")
    expect(parseDisplayName('山田 太郎')).toBe('山田 太郎')
    // 招待のメールが「ほかの利用者」に替える形は、ここでも断る（入れたのに件名に出ない、を作らない）。
    expect(parseDisplayName('やまだ.たろう')).toBeNull()
  })

  test('parseDisplayName returns what the invite subject shows (cleanUserText: NFKC, hidden marks)', () => {
    const subjectName = (name: string) => cleanUserText(name, 40)
    for (const raw of ['ＡＢＣ 商店', '山田\u3000太郎', '山田\u3164太郎', '花子\uFE0F', '㍿ 山田']) {
      const saved = parseDisplayName(raw)
      expect(saved).not.toBeNull()
      expect(subjectName(saved as string)).toBe(saved)
    }
    expect(parseDisplayName('ＡＢＣ 商店')).toBe('ABC 商店')
    // 広がって 40 字を超える（㍿ は「株式会社」の4字）なら断る。切って「…」を付けた名前は保存しない。
    expect(parseDisplayName('㍿'.repeat(11))).toBeNull()
    expect(parseDisplayName('あ'.repeat(40))).toBe('あ'.repeat(40))
    expect(parseDisplayName('あ'.repeat(41))).toBeNull()
  })
})
