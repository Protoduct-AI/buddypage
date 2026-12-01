// TK-6: 規約などへの同意の門と経路（routes/terms.ts、lib/terms.ts）。差し込み口は作り物。
// 本物の差し込み（D1 の記録）と、差し込んだログインを通した確かめは、差し込む側のテストにある。
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { LOGIN_PROVIDERS, type LoginProvider } from '../login-providers'
import { MAX_TERMS_DOCUMENTS, readAccepted, readTermsDocuments } from '../lib/terms'
import { termsSlot } from '../slots'
import type { AppEnv, Person } from '../types'
import { createTermsGate, createTermsRoutes, termsRoutes } from './terms'

const restorers: Array<() => void> = []
afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore()
})
const quiet = () => {
  const spy = spyOn(console, 'warn').mockImplementation(() => {})
  restorers.push(() => spy.mockRestore())
  return spy
}

const DOC = {
  kind: 'terms',
  title: '利用規約',
  version: '2026-11-30',
  url: '/legal/terms',
  changes: null,
  state: 'first',
}
/** 差し込んだログイン（Access でない出どころ）の人。 */
const SLOT_PROVIDER = LOGIN_PROVIDERS.find((p) => p !== 'access') as Exclude<LoginProvider, 'access'>
const SESSION: Person = { via: 'session', userId: 'u1', loginProvider: SLOT_PROVIDER }

function world(slot: unknown, person: Person = SESSION) {
  const calls: { pending: number; accept: unknown[] } = { pending: 0, accept: [] }
  const s = slot as { pending: () => Promise<unknown>; accept: (x: unknown) => Promise<unknown> } | null
  const wrapped = s && {
    pending: async (input: unknown) => {
      calls.pending++
      return (s.pending as (x: unknown) => Promise<unknown>)(input)
    },
    accept: async (input: unknown) => {
      calls.accept.push((input as { accepted: unknown }).accepted)
      return s.accept(input)
    },
  }
  const deps = { slot: () => wrapped as never, now: () => 5 }
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('person', person)
    c.set('db', {} as never)
    await next()
  })
  app.use('/api/*', createTermsGate(deps))
  app.route('/api', createTermsRoutes(deps))
  app.get('/api/me', (c) => c.json({ ok: true }))
  app.post('/api/api-keys', (c) => c.json({ ok: true }))
  const post = (body: unknown) =>
    app.request('/api/terms/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  return { app, calls, post }
}

describe('the answer of the slot is read again by the core (closed when unreadable)', () => {
  test('a good answer is kept as it is', () => {
    expect(readTermsDocuments([])).toEqual([])
    expect(
      readTermsDocuments([DOC, { ...DOC, kind: 'privacy', url: '/legal/privacy', changes: 'x', state: 'updated' }]),
    ).toEqual([DOC, { ...DOC, kind: 'privacy', url: '/legal/privacy', changes: 'x', state: 'updated' }])
  })

  test('unreadable answers: wrong types, off-origin or odd links, bad dates, duplicates, too many', () => {
    const bad: unknown[] = [
      null,
      'yes',
      { pending: [] },
      [null],
      [{ ...DOC, kind: 'Terms' }],
      [{ ...DOC, title: '' }],
      [{ ...DOC, title: 'x'.repeat(101) }],
      [{ ...DOC, version: '2026-11-31x' }],
      [{ ...DOC, version: '30/11/2026' }],
      [{ ...DOC, url: 'https://evil.test/legal/terms' }],
      [{ ...DOC, url: '//evil.test/legal/terms' }],
      [{ ...DOC, url: '/\\evil.test' }],
      [{ ...DOC, url: 'javascript:alert(1)' }],
      [{ ...DOC, url: '/legal/../api/x' }],
      // F15 の条件 (1): 同じオリジンでも `/legal/` の外の道は通さない。
      [{ ...DOC, url: '/api/me' }],
      [{ ...DOC, url: '/s/abc' }],
      [{ ...DOC, url: '/legal/' }],
      [{ ...DOC, url: '/legal/terms/more' }],
      [{ ...DOC, url: '/legal/terms?x=<b>' }],
      [{ ...DOC, changes: 42 }],
      [{ ...DOC, changes: 'x'.repeat(501) }],
      [{ ...DOC, state: 'done' }],
      [DOC, DOC],
      Array.from({ length: MAX_TERMS_DOCUMENTS + 1 }, (_, i) => ({ ...DOC, kind: `k${i}` })),
    ]
    for (const value of bad) expect({ value, read: readTermsDocuments(value) }).toEqual({ value, read: null })
  })

  test('the accept body is exactly { accepted: [{ kind, version }] }', () => {
    expect(readAccepted({ accepted: [{ kind: 'terms', version: '2026-11-30' }] })).toEqual([
      { kind: 'terms', version: '2026-11-30' },
    ])
    for (const body of [
      null,
      [],
      { accepted: [] },
      { accepted: [{ kind: 'terms', version: '2026-11-30' }], ip: '1.2.3.4' },
      { accepted: [{ kind: 'terms', version: '2026-11-30', at: 1 }] },
      { accepted: [{ kind: 'terms' }] },
      { accepted: [{ kind: 'terms', version: 'latest' }] },
      {
        accepted: [
          { kind: 'terms', version: '2026-11-30' },
          { kind: 'terms', version: '2026-11-30' },
        ],
      },
      { accepted: 'all' },
    ])
      expect(readAccepted(body)).toBeNull()
  })
})

describe('the gate', () => {
  test('first: every /api path but the two terms routes is refused with 403 terms_required', async () => {
    const w = world({ pending: async () => [DOC], accept: async () => 'ok' })
    for (const [method, path] of [
      ['GET', '/api/me'],
      ['POST', '/api/api-keys'],
      ['GET', '/api/terms/'],
      ['GET', '/api/terms/x'],
    ] as const) {
      const res = await w.app.request(path, { method })
      expect({ path, status: res.status }).toEqual({ path, status: 403 })
      expect((await res.json()).error).toBe('terms_required')
    }
    expect((await w.app.request('/api/terms')).status).toBe(200)
  })

  test('updated only: the API is not stopped (the screen asks on the next start)', async () => {
    const w = world({ pending: async () => [{ ...DOC, state: 'updated' }], accept: async () => 'ok' })
    expect((await w.app.request('/api/me')).status).toBe(200)
    expect((await (await w.app.request('/api/terms')).json()).pending[0].state).toBe('updated')
  })

  test('a slot that throws or answers in a wrong shape closes (503), with a fixed log line', async () => {
    const warn = quiet()
    for (const slot of [
      {
        pending: async () => {
          throw new Error('D1 says user u1 secret')
        },
        accept: async () => 'ok',
      },
      { pending: async () => [{ ...DOC, url: '//evil' }], accept: async () => 'ok' },
    ]) {
      const w = world(slot)
      const res = await w.app.request('/api/me')
      expect(res.status).toBe(503)
      expect((await res.json()).error).toBe('terms_unavailable')
    }
    expect(warn.mock.calls.flat().join(' ')).not.toContain('secret')
  })

  test('no slot (OSS): the gate does nothing and the terms routes are 404', async () => {
    const w = world(null)
    expect((await w.app.request('/api/me')).status).toBe(200)
    expect((await w.app.request('/api/terms')).status).toBe(404)
    expect((await w.post({ accepted: [{ kind: 'terms', version: '2026-11-30' }] })).status).toBe(404)
  })

  test('API keys, OAuth and Access people are never asked', async () => {
    for (const person of [
      { via: 'api_key', userId: 'u1', scopes: ['artifacts:read'], credentialId: 'k' },
      { via: 'oauth', userId: 'u1', scopes: ['artifacts:read'], credentialId: 'g', clientId: 'c' },
      { via: 'session', userId: 'u1', loginProvider: 'access' },
    ] as Person[]) {
      const w = world({ pending: async () => [DOC], accept: async () => 'ok' }, person)
      expect((await w.app.request('/api/me')).status).toBe(200)
      expect((await w.app.request('/api/terms')).status).toBe(404)
      expect(w.calls.pending).toBe(0)
    }
  })
})

describe('POST /api/terms/accept', () => {
  test('records through the slot and answers what is still pending', async () => {
    let left: unknown[] = [DOC]
    const w = world({
      pending: async () => left,
      accept: async () => {
        left = []
        return 'ok'
      },
    })
    const res = await w.post({ accepted: [{ kind: 'terms', version: '2026-11-30' }] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pending: [] })
    expect(w.calls.accept).toEqual([[{ kind: 'terms', version: '2026-11-30' }]])
  })

  test('outdated → 409; bad body → 422 (slot not called); too large → 413; odd answer or throw → 503', async () => {
    quiet()
    const outdated = world({ pending: async () => [DOC], accept: async () => 'outdated' })
    expect((await outdated.post({ accepted: [{ kind: 'terms', version: '2026-11-29' }] })).status).toBe(409)
    const ok = world({ pending: async () => [DOC], accept: async () => 'ok' })
    expect((await ok.post('not json')).status).toBe(422)
    expect((await ok.post({ accepted: [{ kind: 'terms' }] })).status).toBe(422)
    expect(
      (await ok.post({ accepted: [{ kind: 'terms', version: '2026-11-30' }], pad: 'x'.repeat(3000) })).status,
    ).toBe(413)
    expect(ok.calls.accept).toEqual([])
    for (const accept of [
      async () => true,
      async () => {
        throw new Error('down')
      },
    ]) {
      const w = world({ pending: async () => [DOC], accept })
      expect((await w.post({ accepted: [{ kind: 'terms', version: '2026-11-30' }] })).status).toBe(503)
    }
  })
})

describe('the slot itself', () => {
  test('nothing installed (OSS) means no terms slot', () => {
    expect(termsSlot()).toBeNull()
    expect(termsRoutes).toBeDefined()
  })
})
