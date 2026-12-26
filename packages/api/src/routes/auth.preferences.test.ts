// 画面の設定（GET /api/me の `preferences` と PATCH /api/me/preferences。段2a 波2の小さな直し）。
// 守りは本体と同じ順（書き込み止め → CSRF → D1 → ログインの門）。違うのはセッションの確かめだけ。
import { describe, expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { onError, withDb } from '../db/client'
import { orgs, users } from '../db/schema'
import { seedMember, seedOrg, seedUser } from '../db/seed'
import { looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { asKey, makeD1, makeEnv, mintKey, ORIGIN } from '../test/api-key-kit'
import type { AppEnv, PersonResult } from '../types'
import { auth, readPreferences } from './auth'

const HEADER = 'x-test-session-user'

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
          ? { ok: true, person: { via: 'session', userId, loginProvider: 'access' } }
          : { ok: false, reason: 'anonymous' }
      },
    }),
  )
  app.route('/api', auth)
  const env = makeEnv(d1, { RL_WRITE: { limit: async () => ({ success: true }) }, ...overrides })
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const res = await app.request(
      `${ORIGIN}${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const as = (userId: string) => ({ [HEADER]: userId, Origin: ORIGIN, 'Content-Type': 'application/json' })
  const stored = async (userId: string) =>
    (await d1.db.select({ p: users.preferences }).from(users).where(eq(users.id, userId)))[0]?.p ?? null
  return { d1, db: d1.db, call, as, stored }
}

describe('screen preferences', () => {
  test('listPreviews (TH-4): default on; turning it off keeps toolbarLabels and other stored values', async () => {
    const t = setup()
    const org = await seedOrg(t.db)
    const me = await seedUser(t.db, { preferences: { listView: 'list', toolbarLabels: true } })
    await seedMember(t.db, org, me)
    const off = await t.call('PATCH', '/api/me/preferences', t.as(me), { listPreviews: false })
    expect(off.status).toBe(200)
    expect(off.body).toEqual({ preferences: { toolbarLabels: true, listPreviews: false } })
    expect(await t.stored(me)).toEqual({ listView: 'list', toolbarLabels: true, listPreviews: false })
    const both = await t.call('PATCH', '/api/me/preferences', t.as(me), { listPreviews: true, toolbarLabels: false })
    expect(both.body).toEqual({ preferences: { toolbarLabels: false, listPreviews: true } })
    expect((await t.call('GET', '/api/me', t.as(me))).body.preferences).toEqual({
      toolbarLabels: false,
      listPreviews: true,
    })
  })

  test('a new person reads the defaults (pictures only); saving toolbarLabels keeps it for that person only', async () => {
    const t = setup()
    const me = await seedUser(t.db)
    const other = await seedUser(t.db)
    const read = await t.call('GET', '/api/me', t.as(me))
    expect(read.status).toBe(200)
    expect(read.body.preferences).toEqual({ toolbarLabels: false, listPreviews: true })

    const saved = await t.call('PATCH', '/api/me/preferences', t.as(me), { toolbarLabels: true })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ preferences: { toolbarLabels: true, listPreviews: true } })
    expect((await t.call('GET', '/api/me', t.as(me))).body.preferences).toEqual({
      toolbarLabels: true,
      listPreviews: true,
    })
    // ほかの人は既定のまま。
    expect((await t.call('GET', '/api/me', t.as(other))).body.preferences).toEqual({
      toolbarLabels: false,
      listPreviews: true,
    })
    expect(await t.stored(other)).toBe(null)

    // 戻せる。
    const off = await t.call('PATCH', '/api/me/preferences', t.as(me), { toolbarLabels: false })
    expect(off.body).toEqual({ preferences: { toolbarLabels: false, listPreviews: true } })
    expect(await t.stored(me)).toEqual({ toolbarLabels: false })
  })

  test('other stored settings are kept; unknown stored values are not returned', async () => {
    const t = setup()
    const me = await seedUser(t.db, { preferences: { listView: 'list', toolbarLabels: 'yes' } })
    // 形の違う値は既定に読む。
    expect((await t.call('GET', '/api/me', t.as(me))).body.preferences).toEqual({
      toolbarLabels: false,
      listPreviews: true,
    })
    await t.call('PATCH', '/api/me/preferences', t.as(me), { toolbarLabels: true })
    expect(await t.stored(me)).toEqual({ listView: 'list', toolbarLabels: true })
  })

  test('bad bodies are refused (422/400) and change nothing', async () => {
    const t = setup()
    const me = await seedUser(t.db)
    for (const body of [
      {},
      { toolbarLabels: 'true' },
      { toolbarLabels: 1 },
      { toolbarLabels: null },
      { listPreviews: 'false' },
      { listPreviews: 0 },
      { toolbarLabels: true, theme: 'dark' },
      { isAdmin: true },
      [true],
      'not json',
    ]) {
      const res = await t.call('PATCH', '/api/me/preferences', t.as(me), body)
      expect([400, 422]).toContain(res.status)
      expect(typeof res.body.error).toBe('string')
      expect(typeof res.body.fix).toBe('string')
    }
    expect(await t.stored(me)).toBe(null)
  })

  test('only a person (session) changes them: an API key is refused; a cross-site request is refused', async () => {
    const t = setup()
    const me = await seedUser(t.db)
    const key = await mintKey(t.db, { userId: me })
    const byKey = await t.call('PATCH', '/api/me/preferences', asKey(key.secret), { toolbarLabels: true })
    expect(byKey.status).toBe(403)
    const crossSite = await t.call(
      'PATCH',
      '/api/me/preferences',
      { ...t.as(me), Origin: 'https://evil.example' },
      { toolbarLabels: true },
    )
    expect(crossSite.status).toBe(403)
    const anonymous = await t.call(
      'PATCH',
      '/api/me/preferences',
      { Origin: ORIGIN, 'Content-Type': 'application/json' },
      {
        toolbarLabels: true,
      },
    )
    expect(anonymous.status).toBe(401)
    expect(await t.stored(me)).toBe(null)
  })

  test('a deactivated person cannot write; write freeze and a missing rate limiter refuse too', async () => {
    const t = setup()
    const me = await seedUser(t.db)
    await t.db.run(sql`UPDATE users SET is_active = 0 WHERE id = ${me}`)
    expect((await t.call('PATCH', '/api/me/preferences', t.as(me), { toolbarLabels: true })).status).toBe(401)
    expect(await t.stored(me)).toBe(null)

    const frozen = setup({ WRITE_FREEZE: '1' })
    const you = await seedUser(frozen.db)
    expect((await frozen.call('PATCH', '/api/me/preferences', frozen.as(you), { toolbarLabels: true })).status).toBe(
      503,
    )
    const unlimited = setup({ RL_WRITE: undefined })
    const them = await seedUser(unlimited.db)
    expect(
      (await unlimited.call('PATCH', '/api/me/preferences', unlimited.as(them), { toolbarLabels: true })).status,
    ).toBe(503)
    expect(await frozen.stored(you)).toBe(null)
    expect(await unlimited.stored(them)).toBe(null)
  })

  test('readPreferences fills the defaults and ignores anything else', () => {
    expect(readPreferences(null)).toEqual({ toolbarLabels: false, listPreviews: true })
    expect(readPreferences([true])).toEqual({ toolbarLabels: false, listPreviews: true })
    expect(readPreferences({ toolbarLabels: true, x: 1 })).toEqual({ toolbarLabels: true, listPreviews: true })
    // 一覧の下見（TH-4）: false だけが効く（形の違う値は既定の「出す」）。
    expect(readPreferences({ listPreviews: false })).toEqual({ toolbarLabels: false, listPreviews: false })
    expect(readPreferences({ listPreviews: 'no' })).toEqual({ toolbarLabels: false, listPreviews: true })
  })
})

describe('pages in the default org (TP-4 × TC-3)', () => {
  test('/api/me says whether the org that new items go to allows pages; no org yet means true', async () => {
    const s = setup()
    const userId = await seedUser(s.db)
    const none = await s.call('GET', '/api/me', s.as(userId))
    expect(none.status).toBe(200)
    expect(none.body.pagesEnabled).toBe(true)
    const orgId = await seedOrg(s.db)
    await seedMember(s.db, orgId, userId, 'member')
    expect((await s.call('GET', '/api/me', s.as(userId))).body.pagesEnabled).toBe(true)
    await s.db.update(orgs).set({ pagesEnabled: false }).where(eq(orgs.id, orgId))
    expect((await s.call('GET', '/api/me', s.as(userId))).body.pagesEnabled).toBe(false)
  })
})
