// `get_events` の待つ読み方（TC-6a。SPEC v08 2b 章 A2 (a)）。本物の `/mcp` の先（OAuth の層も本物）で確かめる。
// 待つ時間は、差し替えた時計（`fakeClock`）で数える（本物の 25 秒を待たない）。「来た時点で返る」は本物の時計でも確かめる。
import { describe, expect, mock, test } from 'bun:test'
import { seedArtifact, seedShare } from '../db/seed'
import { type McpWorld, makeMcpWorld } from '../test/mcp-kit'
import { EVENTS_WAITS_PER_CREDENTIAL, EVENTS_WAIT_MAX_SECONDS, type WaitClock, waitingCount } from './events-wait'

/** 差し替えの時計。`sleep` で時間を進め、進めた後に `hook` を呼ぶ（待つ間に何かを起こす）。 */
function fakeClock() {
  const state = {
    t: 1_000_000,
    sleeps: 0,
    slept: 0,
    hook: undefined as undefined | ((n: number) => Promise<void> | void),
  }
  const clock: WaitClock = {
    now: () => state.t,
    async sleep(ms) {
      state.t += ms
      state.sleeps++
      state.slept += ms
      await state.hook?.(state.sleeps)
    },
  }
  return { clock, state }
}

interface Page {
  mode: string
  events: { artifactId: string; seq: number; type: string; payload: { n?: number } }[]
  next: number | string
  more: boolean
  waited?: { ms: number; ended: string }
}

async function setup(options: Parameters<typeof makeMcpWorld>[1] = {}) {
  const w = await makeMcpWorld(mock.module, { settleMs: 0, ...options })
  await w.person('u-own', { name: 'Owner' })
  await w.person('u-ed', { name: 'Editor' })
  const org = (w.d1.sqlite.query("SELECT id FROM orgs WHERE kind = 'instance'").get() as { id: string }).id
  const docA = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-a' })
  const docB = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-b' })
  const shareA = await seedShare(w.db, { artifactId: docA, userId: 'u-ed', role: 'editor', createdBy: 'u-own' })
  const shareB = await seedShare(w.db, { artifactId: docB, userId: 'u-ed', role: 'editor', createdBy: 'u-own' })
  const agent = await w.key('u-ed', ['artifacts:read'])
  return { w, org, docA, docB, shareA, shareB, agent }
}

/** 中身に入れて、漏れていないかを探す印。 */
const SECRET = 'secret-payload-tc6a'

async function page(w: McpWorld, token: string, args: Record<string, unknown>): Promise<Page> {
  const r = await w.callTool(token, 'get_events', args)
  if (r.isError) throw new Error(`get_events failed: ${r.text}`)
  return r.data as unknown as Page
}

/** 出来事を1つ足す（D1 の時計を1ミリ秒進める。同じミリ秒に重ねない）。 */
async function addEvent(w: McpWorld, artifactId: string, n: number) {
  w.clock.ms += 1
  await w.event(artifactId, 'u-own', 'note.added', { n, secret: SECRET })
}

const waitCalls = (w: McpWorld) => [...w.waitLimiter.counts.values()].reduce((x, y) => x + y, 0)

describe('get_events wait_seconds (TC-6a): returns', () => {
  test('with events already there, it returns at once (A and B), without sleeping or counting a wait', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    await addEvent(w, docA, 1)
    const a = await page(w, agent, { artifactId: docA, after: 0, wait_seconds: 25 })
    expect(a.events.map((e) => e.payload.n)).toEqual([1])
    expect(a.waited).toEqual({ ms: 0, ended: 'events' })
    const b = await page(w, agent, { wait_seconds: 25 })
    expect(b.events.map((e) => e.payload.n)).toEqual([1])
    expect(b.waited).toEqual({ ms: 0, ended: 'events' })
    expect(state.sleeps).toBe(0)
    expect(waitCalls(w)).toBe(0)
  })

  test('(A) with nothing new, it returns when a new event arrives, before the time is up', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    await addEvent(w, docA, 1)
    state.hook = async (n) => {
      if (n === 3) await addEvent(w, docA, 2)
    }
    const r = await page(w, agent, { artifactId: docA, after: 1, wait_seconds: 25 })
    expect(r.events.map((e) => e.payload.n)).toEqual([2])
    expect(r.next).toBe(2)
    expect(r.waited).toEqual({ ms: 3000, ended: 'events' })
    expect(state.sleeps).toBe(3)
    expect(waitCalls(w)).toBe(1)
  })

  test('(B) with nothing new, it returns when a new event arrives (any item you can read)', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, docB, agent } = await setup({ eventsWait: { clock } })
    await addEvent(w, docA, 1)
    const first = await page(w, agent, {})
    state.hook = async (n) => {
      if (n === 5) await addEvent(w, docB, 2)
    }
    const r = await page(w, agent, { cursor: first.next, wait_seconds: 10 })
    expect(r.events.map((e) => [e.artifactId, e.payload.n])).toEqual([[docB, 2]])
    expect(r.waited).toEqual({ ms: 5000, ended: 'events' })
  })

  test('(B) "now" with waiting: only events after the call starts', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    await addEvent(w, docA, 1)
    state.hook = async (n) => {
      if (n === 2) await addEvent(w, docA, 2)
    }
    const r = await page(w, agent, { cursor: 'now', wait_seconds: 10 })
    expect(r.events.map((e) => e.payload.n)).toEqual([2])
    expect(r.waited?.ended).toBe('events')
  })

  test('with nothing arriving, it returns no events after exactly 25 seconds; nothing is lost for the next call', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    const a = await page(w, agent, { artifactId: docA, after: 0, wait_seconds: EVENTS_WAIT_MAX_SECONDS })
    expect(a.events).toEqual([])
    expect(a.next).toBe(0)
    expect(a.waited).toEqual({ ms: 25_000, ended: 'timeout' })
    expect(state.slept).toBe(25_000)
    // 25 回読み直す（1秒ごと）。
    expect(state.sleeps).toBe(25)
    const b = await page(w, agent, { wait_seconds: EVENTS_WAIT_MAX_SECONDS })
    expect(b.events).toEqual([])
    expect(b.waited).toEqual({ ms: 25_000, ended: 'timeout' })
    // 期限の後に来た出来事は、同じ after / cursor の次の呼び出しで返る。
    await addEvent(w, docA, 9)
    const c = await page(w, agent, { artifactId: docA, after: a.next })
    expect(c.events.map((e) => e.payload.n)).toEqual([9])
    const d = await page(w, agent, { cursor: b.next })
    expect(d.events.map((e) => e.payload.n)).toEqual([9])
  })

  test('real clock: an event that comes 0.3 s later ends a 3 s wait early', async () => {
    const { w, docA, agent } = await setup({ eventsWait: { pollMs: 50 } })
    const started = Date.now()
    setTimeout(() => void addEvent(w, docA, 1), 300)
    const r = await page(w, agent, { artifactId: docA, after: 0, wait_seconds: 3 })
    const took = Date.now() - started
    expect(r.events.map((e) => e.payload.n)).toEqual([1])
    expect(r.waited?.ended).toBe('events')
    expect(took).toBeGreaterThanOrEqual(250)
    expect(took).toBeLessThan(2000)
  })

  test('real clock: with nothing arriving, a 1 s wait returns empty after about 1 s', async () => {
    const { w, docA, agent } = await setup({ eventsWait: { pollMs: 100 } })
    const started = Date.now()
    const r = await page(w, agent, { artifactId: docA, after: 0, wait_seconds: 1 })
    const took = Date.now() - started
    expect(r.events).toEqual([])
    expect(r.waited?.ended).toBe('timeout')
    expect(took).toBeGreaterThanOrEqual(950)
    expect(took).toBeLessThan(2500)
  })
})

describe('get_events wait_seconds (TC-6a): the cost of waiting in (B)', () => {
  test('many events the caller cannot read: re-reads do not walk them again (the inner cursor moves to the watermark)', async () => {
    const { clock, state } = fakeClock()
    const { w, org, agent } = await setup({ eventsWait: { clock } })
    // 読めない文書（共有していない）に、たくさんの出来事を、今より前の時刻で入れる。
    const hidden = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-hidden' })
    const ROWS = 60_000
    const insert = w.d1.sqlite.prepare(
      "INSERT INTO events (artifact_id, seq, type, payload, actor_via, actor_user_id, created_at) VALUES (?, ?, 'note.added', '{}', 'session', 'u-own', ?)",
    )
    w.d1.sqlite.transaction(() => {
      for (let i = 1; i <= ROWS; i++) insert.run(hidden, i, w.clock.ms - ROWS + i)
    })()
    // 待たない1回は、前と同じ（表をたどり、空、next は "0"）。
    const t0 = performance.now()
    const plain = await page(w, agent, {})
    const single = performance.now() - t0
    expect(plain.events).toEqual([])
    expect(plain.next).toBe('0')
    // 25 秒の待ち（25 回の読み直し）。読み直しは新しい行だけをたどる。
    const t1 = performance.now()
    const waited = await page(w, agent, { wait_seconds: 25 })
    const whole = performance.now() - t1
    expect(waited.events).toEqual([])
    expect(waited.waited).toEqual({ ms: 25_000, ended: 'timeout' })
    expect(state.sleeps).toBe(25)
    // 時間切れの next は水位（D1 の時計 − 待ち幅 0）。続きは、そこから。
    expect(waited.next).toBe(String(w.clock.ms))
    // 直した後: 待たない1回より短い（約 0.85 倍）。直す前: 約 16 倍だった。
    expect(whole).toBeLessThan(single * 3 + 50)
    // 水位の後に来た、読める出来事は、次の呼び出しで返る。
    await addEvent(w, 'doc-a', 1)
    const after = await page(w, agent, { cursor: waited.next })
    expect(after.events.map((e) => e.payload.n)).toEqual([1])
  }, 60_000)
})

describe('get_events wait_seconds (TC-6a): losing access while waiting', () => {
  test('(A) unshared while waiting: the refusal (same as without waiting), no events and no content', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, shareA, agent } = await setup({ eventsWait: { clock } })
    state.hook = async (n) => {
      if (n === 2) {
        w.d1.sqlite.run('UPDATE shares SET revoked_at = ? WHERE id = ?', [Date.now(), shareA])
        await addEvent(w, docA, 1)
      }
    }
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0, wait_seconds: 25 })
    expect(r.isError).toBe(true)
    const plain = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0 })
    expect(plain.isError).toBe(true)
    expect(r.error?.error).toBe(plain.error?.error as string)
    expect(r.error?.status).toBe(plain.error?.status as number)
    expect(r.text).not.toContain(SECRET)
    // 外れた次の読み直しで返る（25 秒は待たない）。
    expect(state.sleeps).toBe(2)
  })

  test('(A) lowered to viewer while waiting: not_found, no content', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, shareA, agent } = await setup({ eventsWait: { clock } })
    state.hook = async (n) => {
      if (n === 1) {
        w.d1.sqlite.run("UPDATE shares SET role = 'viewer' WHERE id = ?", [shareA])
        await addEvent(w, docA, 1)
      }
    }
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0, wait_seconds: 25 })
    expect(r.isError).toBe(true)
    expect(r.error?.error).toBe('not_found')
    expect(r.text).not.toContain(SECRET)
  })

  test('(A) the API key is revoked while waiting: refused, no content', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    state.hook = async (n) => {
      if (n === 1) {
        w.d1.sqlite.run("UPDATE api_keys SET revoked_at = ? WHERE user_id = 'u-ed'", [Date.now()])
        await addEvent(w, docA, 1)
      }
    }
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0, wait_seconds: 25 })
    expect(r.isError).toBe(true)
    expect(r.text).not.toContain(SECRET)
  })

  test('(B) unshared while waiting: events of that item never come back; others still do', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, docB, shareB, agent } = await setup({ eventsWait: { clock } })
    const first = await page(w, agent, { cursor: 'now' })
    state.hook = async (n) => {
      if (n === 1) {
        w.d1.sqlite.run('UPDATE shares SET revoked_at = ? WHERE id = ?', [Date.now(), shareB])
        await addEvent(w, docB, 1)
      }
      if (n === 4) await addEvent(w, docA, 2)
    }
    const r = await w.callTool(agent, 'get_events', { cursor: first.next, wait_seconds: 25 })
    expect(r.isError).toBe(false)
    const data = r.data as unknown as Page
    expect(data.events.map((e) => [e.artifactId, e.payload.n])).toEqual([[docA, 2]])
    expect(r.text).not.toContain(`"artifactId":"${docB}"`)
    expect(data.waited).toEqual({ ms: 4000, ended: 'events' })
  })

  test('(B) the key is revoked while waiting: no events (to the end of the wait)', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    const first = await page(w, agent, { cursor: 'now' })
    state.hook = async (n) => {
      if (n === 1) {
        w.d1.sqlite.run("UPDATE api_keys SET revoked_at = ? WHERE user_id = 'u-ed'", [Date.now()])
        await addEvent(w, docA, 1)
      }
    }
    const r = await w.callTool(agent, 'get_events', { cursor: first.next, wait_seconds: 5 })
    // 鍵の取り消しは /mcp の入口が先に断ることもある（呼び出しの頭で確かめる）。どちらでも中身は出ない。
    expect(r.text).not.toContain(SECRET)
    if (!r.isError) expect((r.data as unknown as Page).events).toEqual([])
  })
})

describe('get_events wait_seconds (TC-6a): how many waits', () => {
  test('waiting calls are counted per person; over the limit: too_many_waits (429); calls that return at once are not counted', async () => {
    const { clock } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock }, waitLimit: 2 })
    const other = await w.key('u-ed', ['artifacts:read'])
    expect((await page(w, agent, { artifactId: docA, wait_seconds: 1 })).waited?.ended).toBe('timeout')
    expect((await page(w, other, { artifactId: docA, wait_seconds: 1 })).waited?.ended).toBe('timeout')
    // 同じ人の3つめ（鍵を替えても、人ごとに数える）。
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, wait_seconds: 1 })
    expect(r.isError).toBe(true)
    expect(r.error?.error).toBe('too_many_waits')
    expect(r.error?.status).toBe(429)
    // 待たない呼び出しと、出来事がもうある待つ呼び出しは、通る。
    expect((await page(w, agent, { artifactId: docA })).events).toEqual([])
    await addEvent(w, docA, 1)
    expect((await page(w, agent, { artifactId: docA, wait_seconds: 1 })).events).toHaveLength(1)
    expect([...w.waitLimiter.counts.keys()]).toEqual(['mcp-wait:u-ed'])
  })

  test('without RL_MCP_WAIT: a call that would wait is refused (503); others work', async () => {
    const { clock } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock }, waitLimit: null })
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, wait_seconds: 5 })
    expect(r.isError).toBe(true)
    expect(r.error?.error).toBe('rate_limit_unavailable')
    expect(r.error?.status).toBe(503)
    expect((await page(w, agent, { artifactId: docA })).events).toEqual([])
    await addEvent(w, docA, 1)
    expect((await page(w, agent, { artifactId: docA, wait_seconds: 5 })).events).toHaveLength(1)
  })

  test(`one connection holds at most ${EVENTS_WAITS_PER_CREDENTIAL} waits here: a newer one ends the oldest early ("replaced", no events)`, async () => {
    const { w, docA, agent } = await setup({ eventsWait: { pollMs: 20 } })
    const other = await w.key('u-ed', ['artifacts:read'])
    const started = Date.now()
    const calls = [0, 1, 2].map((i) =>
      (async () => {
        await new Promise((r) => setTimeout(r, i * 100))
        return page(w, agent, { artifactId: docA, wait_seconds: 2 })
      })(),
    )
    const otherCall = page(w, other, { artifactId: docA, wait_seconds: 2 })
    const first = await calls[0]
    expect(first.waited?.ended).toBe('replaced')
    expect(first.events).toEqual([])
    expect(Date.now() - started).toBeLessThan(1500)
    // 残りの2つと、別の鍵の待ちは、ふつうに続く。来た出来事で全部返る。
    await addEvent(w, docA, 1)
    const rest = await Promise.all([calls[1], calls[2], otherCall])
    for (const r of rest) {
      expect(r.waited?.ended).toBe('events')
      expect(r.events.map((e) => e.payload.n)).toEqual([1])
    }
    expect(waitingCount()).toBe(0)
  })
})

describe('get_events wait_seconds (TC-6a): the shape of the call', () => {
  test('without wait_seconds (or 0) nothing changes: no "waited", no sleeping, the same answer', async () => {
    const { clock, state } = fakeClock()
    const { w, docA, agent } = await setup({ eventsWait: { clock } })
    const plainA = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0 })
    const zeroA = await w.callTool(agent, 'get_events', { artifactId: docA, after: 0, wait_seconds: 0 })
    expect(zeroA.data).toEqual(plainA.data as never)
    expect(plainA.data).not.toHaveProperty('waited')
    const plainB = await w.callTool(agent, 'get_events', {})
    const zeroB = await w.callTool(agent, 'get_events', { wait_seconds: 0 })
    expect(zeroB.data).toEqual(plainB.data as never)
    expect(plainB.data).not.toHaveProperty('waited')
    expect(state.sleeps).toBe(0)
    expect(waitCalls(w)).toBe(0)
  })

  test('more than 25 is refused (invalid_wait), not rounded; negative and fractions are refused by the schema', async () => {
    const { w, docA, agent } = await setup()
    const r = await w.callTool(agent, 'get_events', { artifactId: docA, wait_seconds: 26 })
    expect(r.error?.error).toBe('invalid_wait')
    expect(r.error?.status).toBe(422)
    for (const bad of [-1, 1.5, '5']) {
      const x = await w.callTool(agent, 'get_events', { artifactId: docA, wait_seconds: bad })
      expect(x.isError).toBe(true)
    }
    expect(waitCalls(w)).toBe(0)
  })

  test('tools/list and get_guide explain waiting', async () => {
    const { w, agent } = await setup()
    const listed = await w.listTools(agent)
    const tool = listed.tools.find((t) => t.name === 'get_events')
    if (!tool) throw new Error('get_events is not listed')
    expect(tool.description).toContain('"wait_seconds"')
    expect(tool.description).toContain('too_many_waits')
    expect((tool.inputSchema.properties as Record<string, unknown>).wait_seconds).toBeDefined()
    const guide = await w.callTool(agent, 'get_guide', { kind: 'all' })
    const text = JSON.stringify(guide.data)
    expect(text).toContain('wait_seconds')
    expect(text).toContain('replaced')
    expect(text).toContain('too_many_waits')
  })
})
