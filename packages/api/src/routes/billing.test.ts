// 課金の口（TK-3）の、本体の側の決まり。差し込み口は作り物（クラウド版の中身は packages/cloud のテスト）。
// - 差し込みが無い（OSS 版）と、どの口も 404。定期実行も何もしない。
// - 申し込み・請求の画面は owner の人だけ。本文の余分な項目は 422。差し込みの答えの URL は https だけ。
// - 知らせの口は、差し込みの答えの状態をそのまま返す（投げたら 503）。本文の上限。書き込み止めの間は 503。

import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { billingSync } from '../cron/billing-sync'
import { onError } from '../db/client'
import { seedMember, seedOrg, seedUser } from '../db/seed'
import type { BillingSlot } from '../slots'
import { makeDb } from '../test/harness'
import type { AppEnv, Bindings, Person } from '../types'
import { MAX_NOTICE_BYTES, cleanSummary, createBillingNotices, createBillingRoutes, safeRedirect } from './billing'
import { app as realApp } from '../app'

const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文
type Json = Record<string, any>

function fakeSlot(overrides: Partial<BillingSlot> = {}) {
  const seen: { kind: string; input: Record<string, unknown> }[] = []
  const slot: BillingSlot = {
    signatureHeader: 'x-test-signature',
    async summary(input) {
      seen.push({ kind: 'summary', input })
      return {
        configured: true,
        plan: 'personal',
        status: 'active',
        cancelAtPeriodEnd: false,
        periodEnd: 1,
        hasAccount: true,
        plans: ['personal'],
        assigned: false,
      }
    },
    async checkout(input) {
      seen.push({ kind: 'checkout', input })
      return { ok: true, url: 'https://pay.example/c' }
    },
    async portal(input) {
      seen.push({ kind: 'portal', input })
      return { ok: true, url: 'https://pay.example/p' }
    },
    async receive(input) {
      seen.push({ kind: 'receive', input })
      return { status: 200 }
    },
    async reconcile(input) {
      seen.push({ kind: 'reconcile', input })
    },
    async blocksOrgDeletion(input) {
      seen.push({ kind: 'blocksOrgDeletion', input })
      return false
    },
    ...overrides,
  }
  return { slot, seen }
}

async function world(slot: BillingSlot | null) {
  const db = makeDb()
  const orgId = await seedOrg(db)
  const owner = await seedUser(db)
  await seedMember(db, orgId, owner, 'owner')
  const admin = await seedUser(db)
  await seedMember(db, orgId, admin, 'admin')
  const allow = { limit: async () => ({ success: true }) }
  const env = { RL_WRITE: allow } as unknown as AppEnv['Bindings']
  const app = new Hono<AppEnv>()
  app.onError(onError)
  const people = new Map<string, Person>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    return next()
  })
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('person', person)
    return next()
  })
  const deps = { slot: () => slot, now: () => 1_000 }
  app.route('/api', createBillingRoutes(deps))
  app.route('/billing', createBillingNotices(deps))
  let n = 0
  async function call(method: string, path: string, body?: unknown, as: string | Person = owner) {
    const name = String(++n)
    people.set(name, typeof as === 'string' ? { via: 'session', userId: as, loginProvider: 'access' } : as)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': name, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    )
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json }
  }
  async function notice(body: string, headers: Record<string, string> = {}) {
    return app.request(`${ORIGIN}/billing/webhook`, { method: 'POST', body, headers }, env)
  }
  return { db, orgId, owner, admin, call, notice }
}

describe('without a billing slot (the OSS build)', () => {
  test('every billing address answers 404', async () => {
    const t = await world(null)
    expect((await t.call('GET', '/org/billing')).status).toBe(404)
    expect((await t.call('POST', '/org/billing/checkout', { plan: 'personal' })).status).toBe(404)
    expect((await t.call('POST', '/org/billing/portal', {})).status).toBe(404)
    expect((await t.notice('{}')).status).toBe(404)
  })

  test('the real app answers 404 at /billing/webhook and the hourly job does nothing', async () => {
    const session = {
      prepare: () => {
        throw new Error('no query expected')
      },
      batch: () => {
        throw new Error('no query expected')
      },
      getBookmark: () => null,
    }
    const env = { PUBLIC_ORIGIN: ORIGIN, LOGIN_PROVIDER: 'access', DB: { withSession: () => session } }
    const res = await realApp.request(`${ORIGIN}/billing/webhook`, { method: 'POST', body: '{}' }, env)
    expect(res.status).toBe(404)
    await billingSync.run({ ...env, DB: { withSession: () => session } } as unknown as Bindings, {} as ExecutionContext)
  })

  test('under WRITE_FREEZE the notice address answers 503 before anything else', async () => {
    const res = await realApp.request(
      `${ORIGIN}/billing/webhook`,
      { method: 'POST', body: '{}' },
      { PUBLIC_ORIGIN: ORIGIN, LOGIN_PROVIDER: 'access', WRITE_FREEZE: '1' },
    )
    expect(res.status).toBe(503)
  })
})

describe('with a billing slot', () => {
  test('summary: admins read it, only the owner may manage; unknown fields from the slot are dropped', async () => {
    const { slot } = fakeSlot({
      async summary() {
        return {
          configured: true,
          plan: 'team',
          status: 'active',
          cancelAtPeriodEnd: false,
          periodEnd: 5,
          hasAccount: true,
          plans: ['team'],
          assigned: true,
          secret: 'x',
        } as never
      },
    })
    const t = await world(slot)
    const owner = await t.call('GET', '/org/billing')
    expect(owner.status).toBe(200)
    expect(owner.body).toEqual({
      configured: true,
      plan: 'team',
      status: 'active',
      cancelAtPeriodEnd: false,
      periodEnd: 5,
      hasAccount: true,
      plans: ['team'],
      assigned: true,
      canManage: true,
    })
    const admin = await t.call('GET', '/org/billing', undefined, t.admin)
    expect(admin.body.canManage).toBe(false)
  })

  test('checkout and portal: only the owner, only the listed fields; the slot gets the org and the seats, never a URL', async () => {
    const { slot, seen } = fakeSlot()
    const t = await world(slot)
    expect((await t.call('POST', '/org/billing/checkout', { plan: 'personal' }, t.admin)).status).toBe(403)
    expect(
      (await t.call('POST', '/org/billing/checkout', { plan: 'personal', successUrl: 'https://evil.example' })).status,
    ).toBe(422)
    expect((await t.call('POST', '/org/billing/checkout', '[]')).status).toBe(422)
    expect((await t.call('POST', '/org/billing/checkout', 'not json')).status).toBe(422)
    expect((await t.call('POST', '/org/billing/checkout', { plan: 7 })).status).toBe(422)
    expect((await t.call('POST', '/org/billing/portal', { plan: 'x' })).status).toBe(422)
    const ok = await t.call('POST', '/org/billing/checkout', { plan: 'personal' })
    expect(ok).toEqual({ status: 200, body: { url: 'https://pay.example/c' } })
    const input = seen.find((s) => s.kind === 'checkout')?.input
    expect(input?.orgId).toBe(t.orgId)
    expect(input?.plan).toBe('personal')
    expect(input?.seats).toBe(2)
    expect(Object.keys(input ?? {}).sort()).toEqual(['db', 'env', 'now', 'orgId', 'plan', 'seats'])
    expect((await t.call('POST', '/org/billing/portal', {})).body).toEqual({ url: 'https://pay.example/p' })
  })

  test('an agent of the owner is refused', async () => {
    const { slot, seen } = fakeSlot()
    const t = await world(slot)
    const key: Person = {
      via: 'api_key',
      userId: t.owner,
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: 'k',
    }
    expect([401, 403, 404]).toContain((await t.call('POST', '/org/billing/checkout', { plan: 'personal' }, key)).status)
    expect(seen).toEqual([])
  })

  test('a URL from the slot that is not plain https is not passed on (503)', async () => {
    for (const url of [
      'http://pay.example',
      'javascript:alert(1)',
      'https://u:p@pay.example',
      '//pay.example',
      'data:text/html,x',
    ]) {
      const { slot } = fakeSlot({
        async checkout() {
          return { ok: true, url }
        },
      })
      const t = await world(slot)
      const res = await t.call('POST', '/org/billing/checkout', { plan: 'personal' })
      expect(res.status).toBe(503)
      expect(JSON.stringify(res.body)).not.toContain('pay.example')
    }
  })

  test('refusals from the slot map to fixed statuses; a throw is 503 without the message', async () => {
    const cases = [
      ['not_configured', 503],
      ['unavailable', 503],
      ['invalid_plan', 400],
      ['already_subscribed', 409],
      ['plan_assigned', 409],
      ['no_account', 404],
    ] as const
    for (const [code, status] of cases) {
      const { slot } = fakeSlot({
        async portal() {
          return { ok: false, code }
        },
      })
      const t = await world(slot)
      const res = await t.call('POST', '/org/billing/portal', {})
      expect(res.status).toBe(status)
      expect(res.body.error).toBe(code)
      expect(typeof res.body.message).toBe('string')
      expect(typeof res.body.fix).toBe('string')
    }
    for (const odd of ['toString', '__proto__', 'constructor', 'nope', 7]) {
      const { slot } = fakeSlot({ portal: async () => ({ ok: false, code: odd as never }) })
      const t = await world(slot)
      const res = await t.call('POST', '/org/billing/portal', {})
      expect(res.status).toBe(503)
      expect(res.body.error).toBe('unavailable')
    }
    const { slot } = fakeSlot({
      async checkout() {
        throw new Error('secret detail sk_test_x')
      },
    })
    const t = await world(slot)
    const res = await t.call('POST', '/org/billing/checkout', { plan: 'personal' })
    expect(res.status).toBe(503)
    expect(JSON.stringify(res.body)).not.toContain('secret detail')
  })

  test('the notice address passes the raw body and the named signature header, and returns the slot status', async () => {
    const seen: { input: Record<string, unknown> }[] = []
    const { slot } = fakeSlot({
      async receive(input) {
        seen.push({ input })
        return { status: 400 }
      },
    })
    const t = await world(slot)
    const raw = '{"a": 1,  "b":"\\u00e9"}'
    const res = await t.notice(raw, { 'X-Test-Signature': 't=1,v1=ab' })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('')
    const input = seen[0]?.input
    expect(input?.body).toBe(raw)
    expect(input?.signature).toBe('t=1,v1=ab')
  })

  test('the notice address: a throw is 503, an odd status is 500, a body over the cap is 413', async () => {
    const thrower = fakeSlot({
      async receive() {
        throw new Error('x')
      },
    })
    expect((await (await world(thrower.slot)).notice('{}')).status).toBe(503)
    const odd = fakeSlot({
      async receive() {
        return { status: 302 as never }
      },
    })
    expect((await (await world(odd.slot)).notice('{}')).status).toBe(500)
    const big = fakeSlot()
    expect(
      (
        await (
          await world(big.slot)
        ).notice('x'.repeat(MAX_NOTICE_BYTES + 1), { 'Content-Length': String(MAX_NOTICE_BYTES + 1) })
      ).status,
    ).toBe(413)
    expect(big.seen).toEqual([])
  })
})

describe('small parts', () => {
  test('safeRedirect accepts only https without credentials', () => {
    expect(safeRedirect('https://pay.example/a?b=1')).toBe('https://pay.example/a?b=1')
    expect(safeRedirect('http://pay.example')).toBeNull()
    expect(safeRedirect('https://a:b@pay.example')).toBeNull()
    expect(safeRedirect(`https://pay.example/${'x'.repeat(5000)}`)).toBeNull()
    expect(safeRedirect(42)).toBeNull()
  })

  test('cleanSummary keeps the known fields only', () => {
    expect(cleanSummary(null)).toBeNull()
    expect(cleanSummary({ configured: 'yes' })).toBeNull()
    expect(cleanSummary({ configured: false, plans: ['a', 3, 'x'.repeat(40)], periodEnd: Number.NaN })).toEqual({
      configured: false,
      plan: null,
      status: null,
      cancelAtPeriodEnd: false,
      periodEnd: null,
      hasAccount: false,
      plans: ['a'],
      assigned: false,
    })
    // `assigned` は true のときだけ true（文字の "true" や 1 は false）。
    for (const v of ['true', 1, null, undefined]) {
      expect(cleanSummary({ configured: true, assigned: v })?.assigned).toBe(false)
    }
    expect(cleanSummary({ configured: true, assigned: true })?.assigned).toBe(true)
  })

  test('an assigned organization: the checkout refusal from the slot is 409 plan_assigned with a fix', async () => {
    let asked = 0
    const { slot } = fakeSlot({
      async checkout() {
        asked++
        return { ok: false, code: 'plan_assigned' }
      },
    })
    const t = await world(slot)
    const res = await t.call('POST', '/org/billing/checkout', { plan: 'team' })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'plan_assigned' })
    expect(res.body.message).toContain('assigned by the operator')
    expect(res.body.fix).toContain('ask the operator')
    expect(res.body.url).toBeUndefined()
    expect(asked).toBe(1)
  })
})
