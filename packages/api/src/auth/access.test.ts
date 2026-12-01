import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import {
  ACCESS_AUD,
  ACCESS_ISSUER,
  type SigningKey,
  accessClaims,
  makeSigningKey,
  nowSecs,
} from '../../test/workerd/auth-keys'
import {
  CERTS_REFRESH_STALE_MS,
  CERTS_TTL_MS,
  FAILURE_RETRY_MIN_MS,
  KID_REFRESH_MIN_MS,
  certsWait,
  checkAccessJwt,
} from './access'

let key: SigningKey
let otherKey: SigningKey
beforeAll(() => {
  key = makeSigningKey()
  otherKey = makeSigningKey('rotated')
})

afterEach(() => {
  // Restore only these spies. Other test files use their own mocks.
  for (const restore of restorers.splice(0).reverse()) restore()
})

const restorers: (() => void)[] = []
let caseNumber = 0
function config() {
  return {
    issuer: ACCESS_ISSUER,
    audience: ACCESS_AUD,
    certsUrl: `${ACCESS_ISSUER}/cdn-cgi/access/certs?case=${++caseNumber}`,
  }
}

function serveKeys(response = () => Response.json({ keys: [key.jwk] })) {
  const spy = spyOn(globalThis, 'fetch').mockImplementation(async () => response())
  restorers.push(() => spy.mockRestore())
  return spy
}

function clock() {
  let now = Date.now()
  const spy = spyOn(Date, 'now').mockImplementation(() => now)
  restorers.push(() => spy.mockRestore())
  return (ms: number) => {
    now += ms
  }
}

// Restores the JWKS and JWT tests from Glance's routes/auth-access.test.ts for the new verifier.
describe('Access application JWTs', () => {
  test('valid token returns the verified, normalized email and the subject', async () => {
    serveKeys()
    expect(await checkAccessJwt(config(), key.sign(accessClaims({ email: ' OWNER@EXAMPLE.TEST ' })))).toEqual({
      ok: true,
      claims: { email: 'owner@example.test', sub: 'access-person' },
    })
  })

  test.each([
    ['wrong_audience', () => ({ aud: ['different-app'] })],
    ['wrong_audience', () => ({ aud: [ACCESS_AUD, {}] })],
    ['wrong_issuer', () => ({ iss: 'https://other.cloudflareaccess.com' })],
    ['expired', () => ({ exp: nowSecs() - 1 })],
    ['expired', () => ({ exp: undefined })],
    ['not_yet_valid', () => ({ nbf: nowSecs() + 120 })],
    ['malformed', () => ({ nbf: 'later' })],
    ['not_a_person', () => ({ email: undefined })],
    ['not_a_person', () => ({ email: ['owner@example.test'] })],
    ['not_a_person', () => ({ email: 'bad-email' })],
    ['not_a_person', () => ({ sub: '' })],
  ] as const)('refuses the signed claim with reason %s (%#)', async (reason, overrides) => {
    serveKeys()
    expect(await checkAccessJwt(config(), key.sign(accessClaims(overrides())))).toEqual({ ok: false, reason })
  })

  test('rejects a different signing key with the expected key ID', async () => {
    serveKeys()
    const token = otherKey.sign(accessClaims(), { kid: key.jwk.kid })
    expect(await checkAccessJwt(config(), token)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  test('rejects missing and malformed tokens, none, HS256, and missing key IDs before fetching', async () => {
    const fetcher = serveKeys()
    const conf = config()
    for (const [token, reason] of [
      [undefined, 'no_token'],
      ['garbage', 'malformed'],
      [key.sign(accessClaims(), { alg: 'none' }).replace(/[^.]+$/, ''), 'unsupported_alg'],
      [key.sign(accessClaims(), { alg: 'HS256' }), 'unsupported_alg'],
      [key.sign(accessClaims(), { kid: undefined }), 'missing_kid'],
    ] as const) {
      expect(await checkAccessJwt(conf, token)).toEqual({ ok: false, reason })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  test('reuses cached keys and limits refreshes for unknown key IDs; rotates after the interval', async () => {
    const advance = clock()
    let keys = [key.jwk]
    const fetcher = serveKeys(() => Response.json({ keys }))
    const conf = config()
    for (let i = 0; i < 4; i++) expect((await checkAccessJwt(conf, key.sign(accessClaims()))).ok).toBe(true)
    for (let i = 0; i < 4; i++) {
      const token = key.sign(accessClaims(), { kid: `unknown-${i}` })
      expect(await checkAccessJwt(conf, token)).toEqual({ ok: false, reason: 'unknown_key' })
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe(conf.certsUrl)
    expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
    keys = [key.jwk, otherKey.jwk]
    advance(KID_REFRESH_MIN_MS)
    expect((await checkAccessJwt(conf, otherKey.sign(accessClaims()))).ok).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  test('JWKS failure is unavailable and fetch retries back off', async () => {
    const advance = clock()
    const fetcher = serveKeys(() => new Response(null, { status: 503 }))
    const conf = config()
    const token = () => key.sign(accessClaims())
    for (let i = 0; i < 3; i++) {
      expect(await checkAccessJwt(conf, token())).toEqual({ ok: false, reason: 'keys_unavailable' })
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
    advance(FAILURE_RETRY_MIN_MS)
    expect(await checkAccessJwt(conf, token())).toEqual({ ok: false, reason: 'keys_unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  test('expired cached keys are refused when the JWKS is down', async () => {
    const advance = clock()
    let up = true
    serveKeys(() => (up ? Response.json({ keys: [key.jwk] }) : new Response(null, { status: 503 })))
    const conf = config()
    expect((await checkAccessJwt(conf, key.sign(accessClaims()))).ok).toBe(true)
    up = false
    advance(CERTS_TTL_MS)
    expect(await checkAccessJwt(conf, key.sign(accessClaims()))).toEqual({ ok: false, reason: 'keys_unavailable' })
  })

  // 直しG（T1-11 の通しで見つけた）: 取得の最中に来た要求は、503 で断らず、進行中の1つの取得を待つ（single-flight）。
  /** 1回目の取得を、テストが放すまで止める。2回目からは `later`。 */
  function holdFirstFetch(later: () => Response = () => Response.json({ keys: [key.jwk] })) {
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    const fetcher = spyOn(globalThis, 'fetch')
      .mockImplementation(async () => later())
      .mockImplementationOnce(() => {
        started.resolve()
        return response.promise
      })
    restorers.push(() => fetcher.mockRestore())
    return { fetcher, started: started.promise, respond: response.resolve, fail: response.reject }
  }
  /** 待つ上限を、テストが鳴らす（時刻に頼らない）。 */
  function manualWaitLimit() {
    const timers: (() => void)[] = []
    const spy = spyOn(certsWait, 'limit').mockImplementation(() => {
      const fired = Promise.withResolvers<void>()
      timers.push(() => fired.resolve())
      return { elapsed: fired.promise, cancel: () => {} }
    })
    restorers.push(() => spy.mockRestore())
    return {
      fire: () => {
        for (const f of timers.splice(0)) f()
      },
      waiting: () => timers.length,
    }
  }

  test('fix G: three requests during a cold refresh share one fetch and all pass', async () => {
    const held = holdFirstFetch()
    const conf = config()
    const first = checkAccessJwt(conf, key.sign(accessClaims()))
    await held.started
    const others = [checkAccessJwt(conf, key.sign(accessClaims())), checkAccessJwt(conf, key.sign(accessClaims()))]
    held.respond(Response.json({ keys: [key.jwk] }))
    const results = await Promise.all([first, ...others])
    expect(results.map((r) => r.ok)).toEqual([true, true, true])
    expect(held.fetcher).toHaveBeenCalledTimes(1)
  })

  test('fix G: a request that joined a refresh does not fetch again for an unknown key ID', async () => {
    const held = holdFirstFetch()
    const conf = config()
    const first = checkAccessJwt(conf, key.sign(accessClaims()))
    await held.started
    const unknown = checkAccessJwt(conf, key.sign(accessClaims(), { kid: 'not-served' }))
    held.respond(Response.json({ keys: [key.jwk] }))
    expect((await first).ok).toBe(true)
    expect(await unknown).toEqual({ ok: false, reason: 'unknown_key' })
    expect(held.fetcher).toHaveBeenCalledTimes(1)
  })

  test('fix G: a request that waits past the limit is refused (503) without another fetch; the one that fetched still passes', async () => {
    const limit = manualWaitLimit()
    const held = holdFirstFetch()
    const conf = config()
    const first = checkAccessJwt(conf, key.sign(accessClaims()))
    await held.started
    const waiter = checkAccessJwt(conf, key.sign(accessClaims()))
    await Promise.resolve()
    expect(limit.waiting()).toBe(1)
    limit.fire()
    expect(await waiter).toEqual({ ok: false, reason: 'keys_unavailable' })
    expect(held.fetcher).toHaveBeenCalledTimes(1)
    held.respond(Response.json({ keys: [key.jwk] }))
    expect((await first).ok).toBe(true)
  })

  test('fix G: a failed refresh refuses everyone who waited, and the next fetch keeps the failure interval', async () => {
    const advance = clock()
    const held = holdFirstFetch()
    const conf = config()
    const token = () => key.sign(accessClaims())
    const all = [checkAccessJwt(conf, token())]
    await held.started
    all.push(checkAccessJwt(conf, token()), checkAccessJwt(conf, token()))
    held.respond(new Response(null, { status: 503 }))
    expect(await Promise.all(all)).toEqual(Array(3).fill({ ok: false, reason: 'keys_unavailable' }))
    expect(held.fetcher).toHaveBeenCalledTimes(1)
    // 失敗の後は、5秒たつまで取りに行かない。
    advance(FAILURE_RETRY_MIN_MS - 1)
    expect(await checkAccessJwt(conf, token())).toEqual({ ok: false, reason: 'keys_unavailable' })
    expect(held.fetcher).toHaveBeenCalledTimes(1)
    advance(1)
    expect((await checkAccessJwt(conf, token())).ok).toBe(true)
    expect(held.fetcher).toHaveBeenCalledTimes(2)
  })

  test('fix G: a refresh that never ends is dropped after the stale time; its late answer changes nothing', async () => {
    const advance = clock()
    const held = holdFirstFetch()
    const conf = config()
    const token = () => key.sign(accessClaims())
    const abandoned = checkAccessJwt(conf, token())
    await held.started
    // 捨てるまでは、待つ（ここでは待たずに、時刻だけ進める）。
    advance(CERTS_REFRESH_STALE_MS)
    expect((await checkAccessJwt(conf, token())).ok).toBe(true)
    expect(held.fetcher).toHaveBeenCalledTimes(2)
    // 捨てた取得が後から別の鍵で答えても、記憶は書き換えない。
    held.respond(Response.json({ keys: [otherKey.jwk] }))
    expect((await abandoned).ok).toBe(true)
    expect((await checkAccessJwt(conf, token())).ok).toBe(true)
    expect(held.fetcher).toHaveBeenCalledTimes(2)
  })

  test('fix G: a stale refresh does not bypass the failure interval', async () => {
    const advance = clock()
    const held = holdFirstFetch(() => new Response(null, { status: 503 }))
    const conf = config()
    const token = () => key.sign(accessClaims())
    void checkAccessJwt(conf, token())
    await held.started
    advance(CERTS_REFRESH_STALE_MS)
    expect(await checkAccessJwt(conf, token())).toEqual({ ok: false, reason: 'keys_unavailable' })
    expect(held.fetcher).toHaveBeenCalledTimes(2)
    // 2回目も失敗した。次は、また5秒の後。
    expect(await checkAccessJwt(conf, token())).toEqual({ ok: false, reason: 'keys_unavailable' })
    expect(held.fetcher).toHaveBeenCalledTimes(2)
    held.respond(Response.json({ keys: [key.jwk] }))
  })

  test.each([
    () => new Response('{not json}'),
    () => Response.json({ keys: [] }),
    () => new Response(JSON.stringify({ keys: [key.jwk], padding: 'x'.repeat(300 * 1024) })),
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test' } }),
  ])('malformed, oversized and redirected key responses are unavailable (%#)', async (response) => {
    serveKeys(response)
    expect(await checkAccessJwt(config(), key.sign(accessClaims()))).toEqual({ ok: false, reason: 'keys_unavailable' })
  })
})
