// TK-5: 退会の申し込み・取り消し・下見（routes/account.ts）と、猶予の間の門（app.ts の createLoginGate）。
// SPEC v08 の 7.5 の TK-5 の行（猶予の間は入れない・取り消せる）、2a 章 X3（退会の画面に残るものを書く）。
//
// 土台は orgs.leave.test.ts と同じ: 本物の判定を、batch を1つの取引として流す D1 の写しの上で動かす。

import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { authorize } from '../authz'
import { onError } from '../db/client'
import { accountDeletions, auditLog, orgMembers, users } from '../db/schema'
import { seedApiKey, seedArtifact, seedMember, seedOrg, seedUser } from '../db/seed'
import { ACCOUNT_GRACE_MS, pendingDeletionOf } from '../lib/account-deletion'
import { LOGIN_PROVIDERS } from '../login-providers'
import { writeFreeze } from '../middleware/write-freeze'
import type { AccountDeletionSlot } from '../slots'
import { makeD1 } from '../test/api-key-kit'
import type { AppEnv, LoginProvider, Person, PersonResult } from '../types'
import { createAccountRoutes } from './account'
import { createTermsGate } from './terms'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as Exclude<LoginProvider, 'access'>
const cloud = (userId: string): Person => ({ via: 'session', userId, loginProvider: CLOUD })

async function fixture(o: { provider?: string; slot?: AccountDeletionSlot | null; termsFirst?: boolean } = {}) {
  const d1 = makeD1()
  const db = d1.db
  let clock = NOW
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: o.provider ?? CLOUD,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  // 「誰か」は、本物の門（createLoginGate）を通す。門が呼ぶ確かめは、利用者の行と申し込みの行から答える作り物。
  const who = new Map<string, Person>()
  const gate = createLoginGate({
    looksLikeApiKey: () => false,
    verifyApiKey: async () => ({ ok: false, reason: 'anonymous' }),
    async currentPerson(c): Promise<PersonResult> {
      const person = who.get(c.req.header('X-Fixture-Person') ?? '')
      if (!person) return { ok: false, reason: 'anonymous' }
      const [row] = await db.select().from(users).where(eq(users.id, person.userId))
      if (row && !row.isActive) {
        const pending = await pendingDeletionOf(db, person.userId)
        if (pending) return { ok: false, reason: 'deletion_pending', userId: person.userId, ...pending }
        return { ok: false, reason: 'anonymous' }
      }
      return { ok: true, person }
    },
  })
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', writeFreeze)
  app.use('/api/*', async (c, next) => {
    c.set('db', db)
    return next()
  })
  app.use('/api/*', gate)
  // 規約などへの同意の門（TK-6。本物は app.ts でログインの門の後ろ）。`termsFirst` なら、だれにも「まだ同意していない」と答える。
  if (o.termsFirst) {
    const doc = {
      kind: 'terms',
      title: 'Terms',
      version: '2026-11-30',
      url: '/legal/terms',
      changes: null,
      state: 'first',
    }
    app.use(
      '/api/*',
      createTermsGate({ slot: () => ({ pending: async () => [doc], accept: async () => 'ok' }), now: () => clock }),
    )
  }
  app.route('/api', createAccountRoutes({ now: () => clock, blockers: () => o.slot ?? null }))
  app.get('/api/me', (c) => c.json({ ok: true }))
  let n = 0
  const request = async (method: string, path: string, body: unknown, person: Person) => {
    const key = `p${++n}`
    who.set(key, person)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': key, 'content-type': 'application/json' },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as Loose }
  }
  const person = async () => {
    const userId = await seedUser(db, { loginProvider: CLOUD, externalId: `user_${Math.random()}` })
    const personalOrgId = await seedOrg(db, { kind: 'personal', personalOwnerId: userId, name: 'Personal' })
    await seedMember(db, personalOrgId, userId, 'owner')
    return { userId, personalOrgId }
  }
  const setClock = (value: number) => {
    clock = value
  }
  const active = async (userId: string) =>
    (await db.select({ a: users.isActive }).from(users).where(eq(users.id, userId)))[0]?.a
  return { db, env, request, person, setClock, active }
}

const preview = (t: Awaited<ReturnType<typeof fixture>>, p: Person) =>
  t.request('GET', '/account/deletion', undefined, p)
const ask = (t: Awaited<ReturnType<typeof fixture>>, p: Person, body: unknown = { deleteOrgIds: [] }) =>
  t.request('POST', '/account/deletion', body, p)
const cancel = (t: Awaited<ReturnType<typeof fixture>>, p: Person) =>
  t.request('DELETE', '/account/deletion', undefined, p)

describe('TK-5: request, the grace period and cancel', () => {
  test('the preview lists what goes and what stays; a request locks the account for 30 days; cancel restores it', async () => {
    const t = await fixture()
    const a = await t.person()
    const b = await t.person()
    await seedArtifact(t.db, { orgId: a.personalOrgId, ownerId: a.userId })
    await seedApiKey(t.db, { userId: a.userId, createdAt: NOW })
    // Alice だけが owner のチームの組織（Bob はメンバー）。Bob の組織で Alice が持つ文書。
    const team = await seedOrg(t.db, { kind: 'team', name: 'Only Alice', createdBy: a.userId })
    await seedMember(t.db, team, a.userId, 'owner')
    await seedMember(t.db, team, b.userId, 'member')
    const bobTeam = await seedOrg(t.db, { kind: 'team', name: 'Bob team', createdBy: b.userId })
    await seedMember(t.db, bobTeam, b.userId, 'owner')
    await seedMember(t.db, bobTeam, a.userId, 'member')
    await seedArtifact(t.db, { orgId: bobTeam, ownerId: a.userId })

    const look = await preview(t, cloud(a.userId))
    expect(look.status).toBe(200)
    expect(look.body).toEqual({
      state: 'none',
      graceDays: 30,
      soleOwnedOrgs: [{ id: team, name: 'Only Alice', others: 1, items: 0 }],
      personalItems: 1,
      ownedElsewhere: 1,
      keys: 1,
      agents: 0,
      blockers: [],
      retained: ['audit_ids', 'billing_records', 'consent_records'],
    })

    // 自分だけが owner の組織を選ばないと、断る（何も書かない）。
    const refused = await ask(t, cloud(a.userId))
    expect([refused.status, refused.body.error, refused.body.orgs]).toEqual([
      409,
      'owned_orgs_unresolved',
      [{ id: team, name: 'Only Alice' }],
    ])
    expect(await t.db.select().from(accountDeletions)).toEqual([])
    // 選べない組織（ほかの人が owner）を入れても、断る。
    expect((await ask(t, cloud(a.userId), { deleteOrgIds: [team, bobTeam] })).status).toBe(409)

    const ok = await ask(t, cloud(a.userId), { deleteOrgIds: [team] })
    expect(ok).toEqual({ status: 200, body: { state: 'pending', requestedAt: NOW, purgeAt: NOW + ACCOUNT_GRACE_MS } })
    expect(await t.active(a.userId)).toBe(false)
    const [row] = await t.db.select().from(accountDeletions)
    expect(row).toMatchObject({ userId: a.userId, state: 'pending', deleteOrgIds: [team] })

    // 猶予の間: 入れない（ほかの道は 403 と消える時刻）。状態は読める。
    const me = await t.request('GET', '/me', undefined, cloud(a.userId))
    expect([me.status, me.body.error, me.body.purgeAt]).toEqual([
      403,
      'account_deletion_pending',
      NOW + ACCOUNT_GRACE_MS,
    ])
    expect((await ask(t, cloud(a.userId))).body.error).toBe('account_deletion_pending')
    const state = await preview(t, cloud(a.userId))
    expect(state.body).toEqual({ state: 'pending', requestedAt: NOW, purgeAt: NOW + ACCOUNT_GRACE_MS })
    // 鍵も、判定で止まる（利用者が無効）。
    const key = await seedApiKey(t.db, { userId: a.userId, createdAt: NOW })
    const doc = await seedArtifact(t.db, { orgId: a.personalOrgId, ownerId: a.userId })
    const agent: Person = { via: 'api_key', userId: a.userId, scopes: ['artifacts:read'], credentialId: key }
    expect((await authorize(t.db, agent, doc, 'artifact.read', NOW)).ok).toBe(false)
    expect((await authorize(t.db, cloud(a.userId), doc, 'artifact.read', NOW)).ok).toBe(false)

    // 取り消す: 元どおり使える。
    t.setClock(NOW + 1000)
    expect(await cancel(t, cloud(a.userId))).toEqual({ status: 200, body: { state: 'none' } })
    expect(await t.active(a.userId)).toBe(true)
    expect(await t.db.select().from(accountDeletions)).toEqual([])
    expect((await t.request('GET', '/me', undefined, cloud(a.userId))).status).toBe(200)
    expect((await authorize(t.db, cloud(a.userId), doc, 'artifact.read', NOW)).ok).toBe(true)
    // 監査: 申し込みと取り消し（人を指す値は無い）。
    const audits = (await t.db.select().from(auditLog)).map((r) => [r.action, r.actorUserId, r.targetId])
    expect(audits).toEqual([
      ['account.deletion.request', a.userId, a.userId],
      ['account.deletion.cancel', a.userId, a.userId],
    ])
    // 取り消した後は、取り消すものが無い。
    expect((await cancel(t, cloud(a.userId))).body.error).toBe('deletion_not_pending')
  })

  test('after the grace period (or once the purge started) the deletion cannot be cancelled', async () => {
    const t = await fixture()
    const a = await t.person()
    expect((await ask(t, cloud(a.userId))).status).toBe(200)
    t.setClock(NOW + ACCOUNT_GRACE_MS + 1)
    const late = await cancel(t, cloud(a.userId))
    expect([late.status, late.body.error]).toEqual([409, 'deletion_in_progress'])
    expect(await t.active(a.userId)).toBe(false)
    // 消し始めた（purging）人は、門でも「猶予の間」ではない（ただの無効の人）。
    await t.db
      .update(accountDeletions)
      .set({ state: 'purging', claimId: 'c' })
      .where(eq(accountDeletions.userId, a.userId))
    t.setClock(NOW + 1)
    expect((await cancel(t, cloud(a.userId))).status).toBe(401)
  })

  test('a person deactivated for another reason is not re-activated by a cancel', async () => {
    const t = await fixture()
    const a = await t.person()
    await ask(t, cloud(a.userId))
    // 申し込みの後に、ほかの理由で無効にされた（無効にした時刻が違う）。
    await t.db
      .update(users)
      .set({ deactivatedAt: NOW + 5 })
      .where(eq(users.id, a.userId))
    t.setClock(NOW + 10)
    expect((await cancel(t, cloud(a.userId))).status).toBe(200)
    expect(await t.active(a.userId)).toBe(false)
  })

  test('two requests at once write one row; a second request is refused', async () => {
    const t = await fixture()
    const a = await t.person()
    const [r1, r2] = await Promise.all([ask(t, cloud(a.userId)), ask(t, cloud(a.userId))])
    // 後の方は、門の後に書く文の条件で断られる（409）か、先の方が書いた後なら門で断られる（403）。
    const statuses = [r1.status, r2.status].sort()
    expect(statuses[0]).toBe(200)
    expect([403, 409]).toContain(statuses[1] as number)
    expect(await t.db.select().from(accountDeletions)).toHaveLength(1)
    expect((await t.db.select().from(auditLog)).filter((r) => r.action === 'account.deletion.request')).toHaveLength(1)
  })

  test('a team organization handed over first is not asked about', async () => {
    const t = await fixture()
    const a = await t.person()
    const b = await t.person()
    const team = await seedOrg(t.db, { kind: 'team', name: 'Shared', createdBy: a.userId })
    await seedMember(t.db, team, a.userId, 'owner')
    await seedMember(t.db, team, b.userId, 'member')
    expect((await ask(t, cloud(a.userId))).status).toBe(409)
    // 渡した（Bob が owner、Alice は管理者）。
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, team), eq(orgMembers.userId, b.userId)))
    await t.db
      .update(orgMembers)
      .set({ role: 'admin' })
      .where(and(eq(orgMembers.orgId, team), eq(orgMembers.userId, a.userId)))
    expect((await ask(t, cloud(a.userId))).status).toBe(200)
  })
})

describe('TK-5 with TK-6: the terms gate behind the login gate', () => {
  test('a person in the grace period can still read the state and cancel; the terms are asked again after the cancel', async () => {
    const t = await fixture({ termsFirst: true })
    const a = await t.person()
    // 同意していない人は、退会の道も含めて同意を先に聞かれる（TK-6 の門のまま）。
    expect((await ask(t, cloud(a.userId))).body.error).toBe('terms_required')
    // 申し込んだ後（ここでは直に書く）、猶予の間の2つの道は、同意の門で落ちずに通る。
    const { requestAccountDeletion } = await import('../lib/account-deletion')
    expect((await requestAccountDeletion(t.db, { userId: a.userId, deleteOrgIds: [], now: NOW })).ok).toBe(true)
    const state = await preview(t, cloud(a.userId))
    expect([state.status, state.body.state]).toEqual([200, 'pending'])
    expect((await t.request('GET', '/me', undefined, cloud(a.userId))).body.error).toBe('account_deletion_pending')
    t.setClock(NOW + 1)
    expect((await cancel(t, cloud(a.userId))).status).toBe(200)
    expect((await t.request('GET', '/me', undefined, cloud(a.userId))).body.error).toBe('terms_required')
  })
})

describe('TK-5: who may ask, and the billing slot', () => {
  test('self-hosting (Access) has no account deletion: all three are 404', async () => {
    const t = await fixture({ provider: 'access' })
    const a = await seedUser(t.db, { loginProvider: 'access' })
    const p: Person = { via: 'session', userId: a, loginProvider: 'access' }
    expect((await preview(t, p)).status).toBe(404)
    expect((await ask(t, p)).status).toBe(404)
    expect((await cancel(t, p)).status).toBe(404)
    expect(await t.db.select().from(accountDeletions)).toEqual([])
  })

  test('agents (API keys, OAuth) cannot preview or ask', async () => {
    const t = await fixture()
    const a = await t.person()
    const agent: Person = { via: 'api_key', userId: a.userId, scopes: ['artifacts:read'], credentialId: 'k' }
    expect((await preview(t, agent)).body.error).toBe('session_required')
    expect((await ask(t, agent)).body.error).toBe('session_required')
    expect(await t.db.select().from(accountDeletions)).toEqual([])
  })

  test('bad bodies are refused', async () => {
    const t = await fixture()
    const a = await t.person()
    for (const body of [
      '[]',
      '{',
      { deleteOrgIds: 'x' },
      { deleteOrgIds: [1] },
      { extra: 1 },
      { deleteOrgIds: Array(21).fill('o') },
    ]) {
      expect((await ask(t, cloud(a.userId), body)).status).toBe(422)
    }
    expect(await t.db.select().from(accountDeletions)).toEqual([])
  })

  test('the billing slot can refuse (an active subscription); it fails closed when it throws or answers badly', async () => {
    const seen: unknown[] = []
    const t = await fixture({
      slot: {
        async blockers(input) {
          seen.push({ userId: input.userId, orgIds: [...input.orgIds] })
          return ['subscription_active']
        },
      },
    })
    const a = await t.person()
    const look = await preview(t, cloud(a.userId))
    expect(look.body.blockers).toEqual(['subscription_active'])
    const refused = await ask(t, cloud(a.userId))
    expect([refused.status, refused.body.error, refused.body.blockers]).toEqual([
      409,
      'account_deletion_blocked',
      ['subscription_active'],
    ])
    expect(seen[0]).toEqual({ userId: a.userId, orgIds: [a.personalOrgId] })
    expect(await t.db.select().from(accountDeletions)).toEqual([])

    for (const slot of [
      { blockers: async () => Promise.reject(new Error('down')) },
      { blockers: async () => 'subscription_active' },
      { blockers: async () => ['Not A Code'] },
      { blockers: async () => [1] },
    ] as AccountDeletionSlot[]) {
      const f = await fixture({ slot })
      const p = await f.person()
      expect((await ask(f, cloud(p.userId))).status).toBe(503)
      expect((await preview(f, cloud(p.userId))).status).toBe(503)
      expect(await f.db.select().from(accountDeletions)).toEqual([])
      expect(await f.active(p.userId)).toBe(true)
    }
  })
})
