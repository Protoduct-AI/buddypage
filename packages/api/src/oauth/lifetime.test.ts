// 許可の寿命（SPEC v08 2g.10。TA-4）: 使っている間はずっと延び（上限なし）、30日使わないと切れる。
// 時計は bun の setSystemTime で進める（ライブラリ・KV の代わり・台帳が、同じ Date.now を読む）。
// 名前の頭の D1〜D7 は 2g.10 の決めの番号。

import { afterEach, describe, expect, mock, setSystemTime, test } from 'bun:test'
import { type World, makeWorld } from '../test/oauth-kit'

afterEach(() => setSystemTime())

const DAY = 86_400_000
const IDLE = 30 * DAY

interface Tokens {
  clientId: string
  access_token: string
  refresh_token?: string
}

const grantOf = (w: World, clientId: string) =>
  w.d1.sqlite
    .query(
      'SELECT id, user_id, created_at, expires_at, revoked_at, revoke_reason FROM oauth_grants WHERE client_id = ?1',
    )
    .get(clientId) as {
    id: string
    user_id: string
    created_at: number
    expires_at: number
    revoked_at: number | null
    revoke_reason: string | null
  }

/** ライブラリ（KV）の許可の期限（ミリ秒）。無ければ null。 */
const kvExpiry = (w: World, clientId: string): number | null => {
  const g = grantOf(w, clientId)
  const raw = w.kv.store.get(`grant:${g.user_id}:${g.id}`)?.value
  if (!raw) return null
  const seconds = (JSON.parse(raw) as { expiresAt?: number }).expiresAt
  return seconds === undefined ? null : seconds * 1000
}

const listed = async (w: World, userId: string) =>
  (await w.provider.ledgerFor(w.env).listLiveGrants(userId, Date.now(), 50)).map((g) => g.clientId)

async function refreshOk(w: World, c: Tokens) {
  const res = await w.refresh(c.clientId, c.refresh_token ?? '')
  expect(res.status).toBe(200)
  const next = (await res.json()) as { access_token: string; refresh_token: string }
  c.access_token = next.access_token
  c.refresh_token = next.refresh_token
  return c
}

/** 台帳と KV の期限が、どちらも「今から30日」で、互いに数秒の内で合っている。 */
function expectExtendedFromNow(w: World, clientId: string, now: number) {
  const d1 = grantOf(w, clientId).expires_at
  const kv = kvExpiry(w, clientId)
  expect(d1).toBeGreaterThanOrEqual(now + IDLE - 2000)
  expect(d1).toBeLessThanOrEqual(now + IDLE + 2000)
  expect(kv).not.toBeNull()
  expect(Math.abs((kv ?? 0) - d1)).toBeLessThanOrEqual(2000)
}

describe('D1/D2 a grant in use keeps going, with no upper limit', () => {
  test('a refresh on day 29 moves the expiry to 30 days from then; 29 days later it still works', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    expectExtendedFromNow(w, c.clientId, t0) // つないだ時から30日

    setSystemTime(new Date(t0 + 29 * DAY))
    await refreshOk(w, c)
    expectExtendedFromNow(w, c.clientId, t0 + 29 * DAY)

    setSystemTime(new Date(t0 + 58 * DAY)) // 前の作り（つないでから30日で切れる）なら、もう切れている
    await refreshOk(w, c)
    expect((await w.caller(c.access_token)).status).toBe(200)
    expect(await listed(w, 'u-1')).toEqual([c.clientId])
  })

  test('refreshing every 28 days, 14 times (over a year), the grant is still alive and never revoked', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    for (let i = 1; i <= 14; i++) {
      const at = t0 + i * 28 * DAY
      setSystemTime(new Date(at))
      await refreshOk(w, c)
      expectExtendedFromNow(w, c.clientId, at)
    }
    expect(14 * 28 * DAY).toBeGreaterThan(365 * DAY)
    expect((await w.caller(c.access_token)).status).toBe(200)
    expect(grantOf(w, c.clientId).revoked_at).toBeNull()
  })

  test('D7 a grant made by the previous version (fixed 30 days from the exchange) is extended by its first refresh after the upgrade', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    // 1.0.1 が書いた形: 期限は交換から30日、最後に使った時刻は無し。KV の許可には、その時の期限だけ。
    const g = grantOf(w, c.clientId)
    w.d1.sqlite.run('UPDATE oauth_grants SET expires_at = ?1, last_used_at = NULL WHERE id = ?2', [t0 + IDLE, g.id])
    const key = `grant:${g.user_id}:${g.id}`
    const entry = w.kv.store.get(key)
    if (!entry) throw new Error('no KV grant')
    w.kv.store.set(key, {
      ...entry,
      value: JSON.stringify({ ...JSON.parse(entry.value), expiresAt: Math.floor((t0 + IDLE) / 1000) }),
    })

    setSystemTime(new Date(t0 + 20 * DAY))
    await refreshOk(w, c)
    expectExtendedFromNow(w, c.clientId, t0 + 20 * DAY)
    setSystemTime(new Date(t0 + 45 * DAY))
    await refreshOk(w, c)
  })
})

describe('D1 a grant nobody uses for 30 days ends', () => {
  test('30 days without a refresh: the refresh is refused, /mcp does not pass, and it leaves the list', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    setSystemTime(new Date(t0 + 10 * DAY))
    await refreshOk(w, c)

    // 最後の更新から29日と23時間: まだ生きている（一覧にも出る）。
    setSystemTime(new Date(t0 + 10 * DAY + IDLE - 3600_000))
    expect(await listed(w, 'u-1')).toEqual([c.clientId])

    // 最後の更新から30日と1分: 切れる。
    setSystemTime(new Date(t0 + 10 * DAY + IDLE + 60_000))
    const late = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(late.status).toBe(400)
    expect(await late.text()).not.toContain('access_token')
    expect((await w.caller(c.access_token)).status).toBe(401)
    expect(await listed(w, 'u-1')).toEqual([])
  })

  test('a grant without a refresh token (offline_access not given) is never extended: it ends with its access token', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    // 更新の方式を名乗らないクライアント（名乗れば、画面が「離れている間も使う」を足して見せる）。
    const clientId = (await w.register({ grant_types: ['authorization_code'] })).client_id
    const c = await w.connect({ userId: 'u-1', clientId, scope: 'artifacts:read artifacts:write' })
    expect(c.refresh_token).toBeUndefined()
    const g = grantOf(w, c.clientId)
    expect(g.expires_at).toBeLessThanOrEqual(t0 + 3600_000 + 2000)
    // 使っても（/mcp を呼んでも）延びない。
    setSystemTime(new Date(t0 + 30 * 60_000))
    expect((await w.caller(c.access_token)).status).toBe(200)
    expect(grantOf(w, c.clientId).expires_at).toBe(g.expires_at)
    setSystemTime(new Date(t0 + 61 * 60_000))
    expect((await w.caller(c.access_token)).status).toBe(401)
    expect(await listed(w, 'u-1')).toEqual([])
  })
})

describe('D2 the library (KV) and the ledger (D1) move together', () => {
  test('when the ledger cannot record the refresh: no tokens, and the ledger expiry does not move (the shorter one rules)', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const before = grantOf(w, c.clientId).expires_at

    setSystemTime(new Date(t0 + 20 * DAY))
    w.d1.failWhen((sql) => sql.includes('SET expires_at = MAX(expires_at'))
    const failed = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('access_token')
    w.d1.heal()
    expect(grantOf(w, c.clientId).expires_at).toBe(before)
    // 1つの取引なので、券の行も変わっていない（古い券は予約のまま。30秒たてば、同じ券でやり直せる）。
    const states = w.d1.sqlite.query('SELECT state FROM oauth_refresh_tokens').all() as { state: string }[]
    expect(states.map((s) => s.state)).toEqual(['pending'])
    expect(w.count('oauth_access_tokens')).toBe(1)

    // 台帳の期限（短いほう）を過ぎると、KV が延びていても通らない。
    setSystemTime(new Date(before + 60_000))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBeGreaterThanOrEqual(400)
    expect(await listed(w, 'u-1')).toEqual([])
  })

  test('the retry after a failed record works and extends both', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    setSystemTime(new Date(t0 + 20 * DAY))
    w.d1.failWhen((sql) => sql.includes('SET expires_at = MAX(expires_at'))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    w.d1.heal()
    setSystemTime(new Date(t0 + 20 * DAY + 31_000))
    await refreshOk(w, c)
    expectExtendedFromNow(w, c.clientId, t0 + 20 * DAY + 31_000)
  })
})

describe('D3 reuse detection, the 30 s grace and revocation do not extend anything', () => {
  test('a grant the person revoked is not extended by a refresh', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const g = grantOf(w, c.clientId)
    await w.provider.ledgerFor(w.env).revokeByPerson({ userId: 'u-1', grantId: g.id, now: t0 })
    setSystemTime(new Date(t0 + DAY))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
    expect(grantOf(w, c.clientId).expires_at).toBe(g.expires_at)
  })

  test('a grant ended by reuse is not extended, and the grace "wait" does not extend either', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const first = c.refresh_token ?? ''
    setSystemTime(new Date(t0 + 5 * DAY))
    await refreshOk(w, c)
    const afterRefresh = grantOf(w, c.clientId).expires_at
    const kvAfterRefresh = kvExpiry(w, c.clientId)

    // 猶予の内（同じクライアントの直前の世代）: 「待って」。期限は D1 も KV も動かない。
    setSystemTime(new Date(t0 + 5 * DAY + 10_000))
    expect((await w.refresh(c.clientId, first)).status).toBe(503)
    expect(grantOf(w, c.clientId).expires_at).toBe(afterRefresh)
    expect(kvExpiry(w, c.clientId)).toBe(kvAfterRefresh)

    // 猶予の後: 許可ごと止まる。期限は延びない。今の券でも、もう更新できない。
    setSystemTime(new Date(t0 + 5 * DAY + 40_000))
    expect((await w.refresh(c.clientId, first)).status).toBe(400)
    const ended = grantOf(w, c.clientId)
    expect(ended.revoke_reason).toBe('refresh_token_reused')
    expect(ended.expires_at).toBe(afterRefresh)
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
    expect(grantOf(w, c.clientId).expires_at).toBe(afterRefresh)
  })
})

describe('D4 a person who is stopped cannot refresh', () => {
  test('inactive: 503, no tokens, no extension, the grant is not revoked; active again: the next refresh works', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const before = grantOf(w, c.clientId)
    const kvBefore = kvExpiry(w, c.clientId)
    const rowsBefore = w.ledgerRows()

    setSystemTime(new Date(t0 + 3 * DAY))
    w.d1.sqlite.run("UPDATE users SET is_active = 0 WHERE id = 'u-1'")
    for (let i = 0; i < 2; i++) {
      const res = await w.refresh(c.clientId, c.refresh_token ?? '')
      expect(res.status).toBe(503)
      expect(res.headers.get('Retry-After')).toBeNull()
      const body = await res.text()
      expect(body).not.toContain('access_token')
      expect(body).toContain('temporarily_unavailable')
    }
    const during = grantOf(w, c.clientId)
    expect(during.expires_at).toBe(before.expires_at)
    expect(during.revoked_at).toBeNull()
    expect(kvExpiry(w, c.clientId)).toBe(kvBefore)
    expect(w.ledgerRows()).toEqual(rowsBefore)
    const states = w.d1.sqlite.query('SELECT state FROM oauth_refresh_tokens').all() as { state: string }[]
    expect(states.map((s) => s.state)).toEqual(['current']) // 予約もしていない

    // 戻れば、期限の内なら、同じ券で続けられる。
    setSystemTime(new Date(t0 + 4 * DAY))
    w.d1.sqlite.run("UPDATE users SET is_active = 1 WHERE id = 'u-1'")
    await refreshOk(w, c)
    expectExtendedFromNow(w, c.clientId, t0 + 4 * DAY)
    expect((await w.caller(c.access_token)).status).toBe(200)
  })

  test('inactive past the expiry: the grant ends as usual (nothing kept it alive while stopped)', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    w.d1.sqlite.run("UPDATE users SET is_active = 0 WHERE id = 'u-1'")
    setSystemTime(new Date(t0 + 29 * DAY))
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(503)
    setSystemTime(new Date(t0 + IDLE + 60_000))
    w.d1.sqlite.run("UPDATE users SET is_active = 1 WHERE id = 'u-1'")
    expect((await w.refresh(c.clientId, c.refresh_token ?? '')).status).toBe(400)
  })

  test('a person stopped between the claim and the record gets no tokens and no extension', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const before = grantOf(w, c.clientId).expires_at
    setSystemTime(new Date(t0 + DAY))
    // ライブラリが券を作っている間に、利用者が止められた（KV の許可を書く時に止める。書き込みは失敗させない）。
    w.kv.failPuts((key) => {
      if (key.startsWith('grant:')) w.d1.sqlite.run("UPDATE users SET is_active = 0 WHERE id = 'u-1'")
      return false
    })
    const res = await w.refresh(c.clientId, c.refresh_token ?? '')
    expect(res.status).toBe(503)
    expect(await res.text()).not.toContain('access_token')
    expect(grantOf(w, c.clientId).expires_at).toBe(before)
    expect(grantOf(w, c.clientId).revoked_at).toBeNull()
  })

  test('reuse is still detected for a stopped person (D3 comes first)', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const first = c.refresh_token ?? ''
    await refreshOk(w, c)
    await refreshOk(w, c) // first は2世代前
    w.d1.sqlite.run("UPDATE users SET is_active = 0 WHERE id = 'u-1'")
    expect((await w.refresh(c.clientId, first)).status).toBe(400)
    expect(grantOf(w, c.clientId).revoke_reason).toBe('refresh_token_reused')
  })
})

describe('D5 used refresh tokens are swept 30 days after use', () => {
  test('only used rows older than 30 days go; current and pending stay; a swept old token is refused and the grant lives; a recent old token still ends it', async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    const w = await makeWorld(mock.module)
    await w.person('u-1')
    const c: Tokens = await w.connect({ userId: 'u-1' })
    const gen1 = c.refresh_token ?? ''
    setSystemTime(new Date(t0 + DAY))
    await refreshOk(w, c) // gen1 used at day 1
    setSystemTime(new Date(t0 + 20 * DAY))
    await refreshOk(w, c) // gen2 used at day 20
    const gen3 = c.refresh_token ?? ''
    setSystemTime(new Date(t0 + 40 * DAY))
    await refreshOk(w, c) // gen3 used at day 40; gen4 is current

    // 別の許可の、予約中の券（放っておかれた予約）も消さない。
    const other: Tokens = await w.connect({ userId: 'u-1' })
    w.d1.sqlite.run(
      "UPDATE oauth_refresh_tokens SET state = 'pending', reservation_id = 'r', claimed_at = ?1 WHERE grant_id = ?2",
      [t0 + 40 * DAY, grantOf(w, other.clientId).id],
    )

    setSystemTime(new Date(t0 + 40 * DAY + 3600_000))
    const { oauthLedgerSweep } = await import('../cron/oauth-ledger-sweep')
    await oauthLedgerSweep.run(w.env, w.context.ctx)
    const rows = w.d1.sqlite
      .query('SELECT generation, state FROM oauth_refresh_tokens ORDER BY grant_id = ?1 DESC, generation')
      .all(grantOf(w, c.clientId).id) as { generation: number; state: string }[]
    // gen1（使って39日）は消え、gen2（使って20日）・gen3（使ったばかり）・gen4（今）・ほかの許可の予約は残る。
    expect(rows).toEqual([
      { generation: 2, state: 'used' },
      { generation: 3, state: 'used' },
      { generation: 4, state: 'current' },
      { generation: 1, state: 'pending' },
    ])

    // 消えた古い券: 断られるだけ。許可は生きたまま。
    expect((await w.refresh(c.clientId, gen1)).status).toBe(400)
    expect(grantOf(w, c.clientId).revoked_at).toBeNull()
    await refreshOk(w, c)

    // 30日の内の古い券（gen3）: 今までどおり、許可ごと止まる。
    expect((await w.refresh(c.clientId, gen3)).status).toBe(400)
    expect(grantOf(w, c.clientId).revoke_reason).toBe('refresh_token_reused')
  })
})
