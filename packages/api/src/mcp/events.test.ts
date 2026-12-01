// `get_events`（SPEC 7.1、T1-8a2 の判定 (1a)〜(6)）。T1-7b の2つの読み方を、MCP の道具から確かめる。
// 待ち幅は、本物の時間を待たずに確かめる: D1 の時計（`julianday('now')`）をテストの時計に差し替えてある（mcp-kit）。
import { describe, expect, mock, test } from 'bun:test'
import { ALL_EVENTS_SETTLE_MS } from '../routes/events'
import { seedArtifact, seedShare } from '../db/seed'
import { type McpWorld, makeMcpWorld } from '../test/mcp-kit'

const T0 = 1_800_000_000_000

interface Ev {
  artifactId: string
  seq: number
  type: string
  payload: unknown
  createdAt: number
}

const keyOf = (e: Ev) => `${e.artifactId}#${e.seq}`

async function setup() {
  const w = await makeMcpWorld(mock.module)
  await w.person('u-own', { name: 'Owner' })
  await w.person('u-ed', { name: 'Editor' })
  await w.person('u-view', { name: 'Viewer' })
  await w.person('u-com', { name: 'Commenter' })
  const org = (w.d1.sqlite.query("SELECT id FROM orgs WHERE kind = 'instance'").get() as { id: string }).id
  const docA = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-a' })
  const docB = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-b' })
  const docC = await seedArtifact(w.db, { orgId: org, ownerId: 'u-own', id: 'doc-c' }) // 後で共有する
  const shareA = await seedShare(w.db, { artifactId: docA, userId: 'u-ed', role: 'editor', createdBy: 'u-own' })
  const shareB = await seedShare(w.db, { artifactId: docB, userId: 'u-ed', role: 'editor', createdBy: 'u-own' })
  for (const doc of [docA, docB]) {
    await seedShare(w.db, { artifactId: doc, userId: 'u-view', role: 'viewer', createdBy: 'u-own' })
    await seedShare(w.db, { artifactId: doc, userId: 'u-com', role: 'commenter', createdBy: 'u-own' })
  }
  const agent = await w.key('u-ed', ['artifacts:read'])
  return { w, org, docA, docB, docC, shareA, shareB, agent }
}

/** 時刻 `at` に、出来事を1つ足す。 */
async function eventAt(w: McpWorld, at: number, artifactId: string, n: number) {
  w.clock.ms = at
  await w.event(artifactId, 'u-own', 'note.added', { n })
}

async function readAll(w: McpWorld, token: string, args: Record<string, unknown> = {}) {
  const r = await w.callTool(token, 'get_events', args)
  if (r.isError) throw new Error(`get_events failed: ${r.text}`)
  return r.data as { mode: string; events: Ev[]; next: string; more: boolean }
}

describe('get_events (B) everything: paging, retries, the settle window, sharing changes', () => {
  test('(1a) pages chained with "next" have no duplicates and no gaps, across items and equal times', async () => {
    const { w, docA, docB, agent } = await setup()
    // 同じ時刻の行を、文書をまたいで混ぜる。
    const plan: [number, string][] = [
      [T0, docA],
      [T0, docB],
      [T0, docA],
      [T0 + 1, docB],
      [T0 + 1, docB],
      [T0 + 5, docA],
      [T0 + 5, docB],
      [T0 + 9, docA],
    ]
    for (const [i, [at, doc]] of plan.entries()) await eventAt(w, at, doc, i)
    w.clock.ms = T0 + 9 + ALL_EVENTS_SETTLE_MS + 1
    const whole = await readAll(w, agent, { limit: 500 })
    expect(whole.events).toHaveLength(plan.length)
    for (const limit of [1, 2, 3, 7]) {
      const seen: Ev[] = []
      let cursor: string | undefined
      for (let guard = 0; guard < 50; guard++) {
        const page = await readAll(w, agent, cursor === undefined ? { limit } : { limit, cursor })
        seen.push(...page.events)
        cursor = page.next
        if (!page.more) break
      }
      expect(seen.map(keyOf)).toEqual(whole.events.map(keyOf))
      expect(new Set(seen.map(keyOf)).size).toBe(plan.length)
    }
    // 並びは (時刻, 文書, 連番)。
    const order = whole.events.map((e) => [e.createdAt, e.artifactId, e.seq])
    expect(order).toEqual(
      [...order].sort(
        (a, b) =>
          (a[0] as number) - (b[0] as number) ||
          String(a[1]).localeCompare(String(b[1])) ||
          (a[2] as number) - (b[2] as number),
      ),
    )
  })

  test('(1b) the same cursor again returns the same rows while access is unchanged (a retry loses nothing)', async () => {
    const { w, docA, docB, agent } = await setup()
    for (let i = 0; i < 6; i++) await eventAt(w, T0 + i, i % 2 ? docA : docB, i)
    w.clock.ms = T0 + 10 + ALL_EVENTS_SETTLE_MS
    const first = await readAll(w, agent, { limit: 2 })
    expect((await readAll(w, agent, { limit: 2 })).events).toEqual(first.events)
    const second = await readAll(w, agent, { limit: 2, cursor: first.next })
    // 新しい出来事が後ろに増えても、同じ印のページは同じ行。
    await eventAt(w, T0 + 20, docA, 99)
    w.clock.ms = T0 + 20 + ALL_EVENTS_SETTLE_MS
    const retry = await readAll(w, agent, { limit: 2, cursor: first.next })
    expect(retry.events).toEqual(second.events)
    expect(retry.next).toBe(second.next)
  })

  test('(2) an event just written is not in (B) until the settle window has passed; (A) has it at once', async () => {
    const { w, docA, agent } = await setup()
    await eventAt(w, T0, docA, 1)
    const start = await readAll(w, agent)
    expect(start.events.map((e) => e.seq)).toEqual([]) // 書いた直後
    w.clock.ms = T0 + ALL_EVENTS_SETTLE_MS - 1
    expect((await readAll(w, agent)).events).toEqual([]) // 待ち幅の1ミリ秒前
    expect((await readAll(w, agent, { cursor: start.next })).events).toEqual([])
    w.clock.ms = T0 + ALL_EVENTS_SETTLE_MS
    const after = await readAll(w, agent, { cursor: start.next })
    expect(after.events.map((e) => [e.artifactId, e.seq])).toEqual([[docA, 1]]) // 待ち幅の後
    // (A) は遅れない。
    w.clock.ms = T0 + 100_000
    await eventAt(w, T0 + 100_000, docA, 2)
    const one = await w.callTool(agent, 'get_events', { artifactId: docA, after: 1 })
    expect(((one.data?.events ?? []) as Ev[]).map((e) => e.seq)).toEqual([2])
    expect((await readAll(w, agent, { cursor: after.next })).events).toEqual([])
  })

  test('(3) after the cursor has moved past them, older events of an item shared later stay out of (B) but are in (A)', async () => {
    const { w, docA, docC, agent } = await setup()
    await eventAt(w, T0, docC, 1) // 共有の前の出来事（まだ読めない文書）
    await eventAt(w, T0 + 1, docC, 2)
    await eventAt(w, T0 + 10, docA, 3)
    w.clock.ms = T0 + 10 + ALL_EVENTS_SETTLE_MS
    const page = await readAll(w, agent)
    expect(page.events.map((e) => e.artifactId)).toEqual([docA]) // 印は docC の出来事より先へ進んだ
    // ここで docC を共有する。
    await seedShare(w.db, { artifactId: docC, userId: 'u-ed', role: 'editor', createdBy: 'u-own' })
    expect((await readAll(w, agent, { cursor: page.next })).events).toEqual([])
    // 文書を指定すれば、過去の全部が読める。
    const exact = await w.callTool(agent, 'get_events', { artifactId: docC })
    expect(((exact.data?.events ?? []) as Ev[]).map((e) => e.seq)).toEqual([1, 2])
    // 共有の後の新しい出来事は (B) に出る。
    await eventAt(w, T0 + 50, docC, 4)
    w.clock.ms = T0 + 50 + ALL_EVENTS_SETTLE_MS
    expect((await readAll(w, agent, { cursor: page.next })).events.map((e) => [e.artifactId, e.seq])).toEqual([
      [docC, 3],
    ])
    // 印を省いた初回は、今読める文書の過去分も出る（SPEC 7.1 の注のとおり）。
    expect((await readAll(w, agent)).events.map(keyOf)).toEqual([`${docC}#1`, `${docC}#2`, `${docA}#1`, `${docC}#3`])
  })

  test("(4) after sharing is taken back, none of that item's events appear in (B), including ones already written", async () => {
    const { w, docA, docB, shareB, agent } = await setup()
    await eventAt(w, T0, docB, 1)
    await eventAt(w, T0 + 1, docA, 2)
    await eventAt(w, T0 + 2, docB, 3)
    w.clock.ms = T0 + 2 + ALL_EVENTS_SETTLE_MS
    const before = await readAll(w, agent, { limit: 1 })
    expect(before.events.map((e) => e.artifactId)).toEqual([docB])
    w.d1.sqlite.run('UPDATE shares SET revoked_at = ? WHERE id = ?', [Date.now(), shareB])
    // 最初から読んでも、同じ印で読み直しても、docB は出ない（ページごとに今の権限で絞る）。
    expect((await readAll(w, agent)).events.map((e) => e.artifactId)).toEqual([docA])
    expect((await readAll(w, agent, { cursor: before.next })).events.map((e) => e.artifactId)).toEqual([docA])
    expect((await w.callTool(agent, 'get_events', { artifactId: docB })).error).toMatchObject({ error: 'not_found' })
  })

  test('(5) a broken cursor is refused with a 4xx answer and no events', async () => {
    const { w, docA, agent } = await setup()
    await eventAt(w, T0, docA, 1)
    w.clock.ms = T0 + ALL_EVENTS_SETTLE_MS
    for (const cursor of ['abc', '-1', '1.2', '', '1.x.doc-a', '99999999999999999.1.a']) {
      const r = await w.callTool(agent, 'get_events', { cursor })
      expect(r.error).toMatchObject({ error: 'invalid_cursor', status: 422 })
      expect(r.text).not.toContain('note.added')
    }
    const tooLong = await w.callTool(agent, 'get_events', { cursor: '1'.repeat(300) })
    expect(tooLong.isError).toBe(true)
    expect(tooLong.data).toBeNull()
  })

  test('(6) limit: more than 500 is refused (not silently cut); 500 works; default 100', async () => {
    const { w, docA, agent } = await setup()
    for (let i = 0; i < 101; i++) await eventAt(w, T0 + i, docA, i)
    w.clock.ms = T0 + 200 + ALL_EVENTS_SETTLE_MS
    for (const args of [{ limit: 501 }, { limit: 10_000 }, { artifactId: docA, limit: 501 }]) {
      const r = await w.callTool(agent, 'get_events', args)
      expect(r.error).toMatchObject({ error: 'invalid_limit', status: 422 })
    }
    expect((await w.callTool(agent, 'get_events', { limit: 0 })).isError).toBe(true)
    expect((await readAll(w, agent, { limit: 500 })).events).toHaveLength(101)
    const byDefault = await readAll(w, agent)
    expect(byDefault.events).toHaveLength(100)
    expect(byDefault.more).toBe(true)
  })

  test('"now" starts from now; mixing the two ways is refused', async () => {
    const { w, docA, agent } = await setup()
    await eventAt(w, T0, docA, 1)
    w.clock.ms = T0 + 10 * ALL_EVENTS_SETTLE_MS
    const fromNow = await readAll(w, agent, { cursor: 'now' })
    expect(fromNow.events).toEqual([])
    expect((await readAll(w, agent, { cursor: fromNow.next })).events).toEqual([])
    await eventAt(w, T0 + 10 * ALL_EVENTS_SETTLE_MS + 1, docA, 2)
    w.clock.ms += ALL_EVENTS_SETTLE_MS
    expect((await readAll(w, agent, { cursor: fromNow.next })).events.map((e) => e.seq)).toEqual([2])
    for (const args of [{ artifactId: docA, cursor: fromNow.next }, { after: 3 }]) {
      expect((await w.callTool(agent, 'get_events', args)).error).toMatchObject({ error: 'invalid_arguments' })
    }
  })
})

describe('get_events (A) one item, and who may read events', () => {
  test('(A) reads by seq with "after"/"next"/"more", exactly, from the start', async () => {
    const { w, docA, agent } = await setup()
    for (let i = 0; i < 5; i++) await eventAt(w, T0, docA, i)
    const first = await w.callTool(agent, 'get_events', { artifactId: docA, limit: 2 })
    expect(first.data).toMatchObject({ mode: 'artifact', artifactId: docA, next: 2, more: true })
    const rest = await w.callTool(agent, 'get_events', { artifactId: docA, after: first.data?.next, limit: 10 })
    expect(((rest.data?.events ?? []) as Ev[]).map((e) => e.seq)).toEqual([3, 4, 5])
    expect(rest.data).toMatchObject({ next: 5, more: false })
  })

  test('viewers and commenters read no events (no comment text reaches them): (A) is not_found, (B) is empty', async () => {
    const { w, docA, docB } = await setup()
    await eventAt(w, T0, docA, 1)
    w.clock.ms = T0
    await w.event(docB, 'u-com', 'comment.created', { comment: { body: 'private remark' } })
    w.clock.ms = T0 + ALL_EVENTS_SETTLE_MS
    for (const who of ['u-view', 'u-com']) {
      const token = await w.key(who, ['artifacts:read'])
      for (const doc of [docA, docB]) {
        expect((await w.callTool(token, 'get_events', { artifactId: doc })).error).toEqual({
          error: 'not_found',
          message: 'There is nothing at this address.',
          status: 404,
        })
      }
      const all = await w.callTool(token, 'get_events', {})
      expect(all.data?.events).toEqual([])
      expect(all.text).not.toContain('private remark')
    }
    // 編集の人には見える。
    const editor = await w.key('u-ed', ['artifacts:read'])
    expect((await w.callTool(editor, 'get_events', { artifactId: docB })).text).toContain('private remark')
  })
})
