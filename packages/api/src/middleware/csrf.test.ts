import { describe, expect, test } from 'bun:test'
import { SESSION_COOKIE } from '@app/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { requireSameOrigin } from './csrf'

const APP_URL = 'https://app.example.com'
const env = { PUBLIC_ORIGIN: APP_URL } as AppEnv['Bindings']

const app = new Hono<AppEnv>()
app.use('/api/*', requireSameOrigin)
app.all('/api/thing', (c) => c.json({ ok: true }))

const request = (method: string, headers?: HeadersInit) => app.request('/api/thing', { method, headers }, env)
const FOREIGN = 'https://elsewhere.example.test'

describe('requireSameOrigin', () => {
  test.each(['CF_Authorization=token', '__session=token', `${SESSION_COOKIE}=token`, ''])(
    'foreign POST with only %s or no cookie is refused',
    async (cookie) => {
      const res = await request('POST', { cookie, Origin: FOREIGN })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({
        error: 'csrf',
        message: 'This request came from a different or unknown origin.',
        fix: 'Open the app and try again.',
      })
    },
  )

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('matching Origin passes %s', async (method) => {
    expect((await request(method, { Origin: APP_URL })).status).toBe(200)
  })

  test.each(['PUT', 'PATCH', 'DELETE'])('foreign Origin refuses %s', async (method) => {
    expect((await request(method, { Origin: FOREIGN })).status).toBe(403)
  })

  test('Sec-Fetch-Site cannot supply or override Origin', async () => {
    for (const headers of [
      { 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Site': 'same-origin', Origin: FOREIGN },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'null' },
      {},
    ])
      expect((await request('POST', new Headers(headers as Record<string, string>))).status).toBe(403)
  })

  test('Bearer requests can reach the login gate, other authorization forms cannot skip the Origin check', async () => {
    for (const authorization of ['Bearer api-token', 'bearer api-token']) {
      expect((await request('POST', { Origin: FOREIGN, Authorization: authorization })).status).toBe(200)
    }
    for (const authorization of ['Basic something', 'Bearer', 'Bearer two tokens']) {
      expect((await request('POST', { Origin: FOREIGN, Authorization: authorization })).status).toBe(403)
    }
  })

  test('a foreign GET passes and Host does not define the application Origin', async () => {
    expect((await request('GET', { Origin: FOREIGN, cookie: '__session=token' })).status).toBe(200)
    expect((await request('POST', { Origin: FOREIGN, Host: 'elsewhere.example.test' })).status).toBe(403)
  })

  test('invalid configured origin fails closed without throwing', async () => {
    const res = await app.request(
      '/api/thing',
      { method: 'POST', headers: { Origin: APP_URL } },
      {
        ...env,
        PUBLIC_ORIGIN: 'invalid',
      },
    )
    expect(res.status).toBe(403)
  })
})
