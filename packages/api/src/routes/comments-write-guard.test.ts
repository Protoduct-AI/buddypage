// fix 7: コメントを書く時点で、今の権限を強制する（書く文に「コメント以上の役割」の条件）。門で確かめた後、書く前に
// 共有が取り消されても、何も書かない（出来事も足さない）。
// fix 8: コメントの作成・返信に、冪等キー（lib/idempotency.ts）と、書き込みの回数制限（lib/write-limit.ts）をつなぐ。
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { commentReactions, commentThreads, comments, events, shares } from '../db/schema'
import { IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { type World, makeWorld } from './comments-kit.test'

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any
const json = async (res: Response) => (await res.json()) as Loose

const WRITE_SQL = /^\s*(insert into|update|delete from) "(comment_threads|comments|comment_reactions)"/i

/** コメントの表と出来事の中身を、まるごと文字にする。 */
async function snapshot(w: World) {
  return JSON.stringify([
    await w.db.select().from(commentThreads).orderBy(commentThreads.id),
    await w.db.select().from(comments).orderBy(comments.id),
    await w.db.select().from(commentReactions).orderBy(commentReactions.commentId, commentReactions.emoji),
    await w.db.select().from(events).orderBy(events.artifactId, events.seq),
  ])
}

/**
 * 次に「コメントを書く batch」が流れる直前に、コメントの役割の人の共有を取り消す（門は通った後、書く前）。
 * 取り消しは batch の外（その前）で、すぐに入る。
 */
function revokeBeforeNextWrite(w: World) {
  const realBatch = w.db.batch.bind(w.db)
  let fired = false
  ;(w.db as { batch: unknown }).batch = async (items: { toSQL?: () => { sql: string } }[]) => {
    if (!fired && items.some((item) => WRITE_SQL.test(item.toSQL?.().sql ?? ''))) {
      fired = true
      w.db.run(
        sql`UPDATE "shares" SET "revoked_at" = 1 WHERE "artifact_id" = ${w.cast.doc} AND "subject_id" = ${w.cast.commenter}`,
      )
    }
    return realBatch(items as never)
  }
  return () => fired
}

async function setup() {
  const w = await makeWorld()
  const me = w.as(w.people.commenter)
  const created = await json(await me.post(`/api/artifacts/${w.cast.doc}/threads`, { body: 'first' }))
  const threadId = created.threadId as string
  const commentId = created.openingCommentId as string
  // 返信を1つ（消すときに、スレッドごと消えない形にする）と、反応を1つ。
  await me.post(`/api/threads/${threadId}/replies`, { body: 'second' })
  await me.put(`/api/threads/${threadId}/comments/${commentId}/reactions`, { emoji: '👍' })
  return { w, me, threadId, commentId }
}

describe('a comment write checks the permission again when it writes (fix 7)', () => {
  const cases: [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<Response>][] = [
    ['create a thread', (t) => t.me.post(`/api/artifacts/${t.w.cast.doc}/threads`, { body: 'late' })],
    ['reply', (t) => t.me.post(`/api/threads/${t.threadId}/replies`, { body: 'late' })],
    ['resolve', (t) => t.me.patch(`/api/threads/${t.threadId}`, { status: 'resolved' })],
    ['edit', (t) => t.me.patch(`/api/threads/${t.threadId}/comments/${t.commentId}`, { body: 'late' })],
    ['delete', (t) => t.me.del(`/api/threads/${t.threadId}/comments/${t.commentId}`)],
    [
      'add a reaction',
      (t) => t.me.put(`/api/threads/${t.threadId}/comments/${t.commentId}/reactions`, { emoji: '🎉' }),
    ],
    [
      'remove a reaction',
      (t) => t.me.del(`/api/threads/${t.threadId}/comments/${t.commentId}/reactions`, { emoji: '👍' }),
    ],
  ]
  for (const [name, write] of cases) {
    test(`${name}: a share revoked after the check and before the write leaves everything as it was`, async () => {
      const t = await setup()
      const before = await snapshot(t.w)
      const fired = revokeBeforeNextWrite(t.w)
      const res = await write(t)
      expect(fired()).toBe(true)
      expect(res.status).toBe(404) // もう見られない人には、無いのと同じ答え
      expect(await snapshot(t.w)).toBe(before)
      const [share] = await t.w.db
        .select()
        .from(shares)
        .where(and(eq(shares.artifactId, t.w.cast.doc), eq(shares.subjectId, t.w.cast.commenter)))
      expect(share?.revokedAt).not.toBeNull()
    })
  }

  test('without a change in between, the same writes go through', async () => {
    const t = await setup()
    expect((await t.me.post(`/api/threads/${t.threadId}/replies`, { body: 'ok' })).status).toBe(201)
    expect((await t.me.patch(`/api/threads/${t.threadId}`, { status: 'resolved' })).status).toBe(200)
  })
})

// fix 56: エージェントの返信・解決を許す条件（スレッドがエージェントに送られている）も、書く文の条件に入れる。
// 門で確かめた後、書く前に、送るのを取りやめたら（送った印を消したら）、何も書かない。
describe('an agent answer checks, when it writes, that the thread is still sent to agents (fix 56)', () => {
  /** 次に「コメントを書く batch」が流れる直前に、スレッドの「エージェントに送った」印を消す。 */
  function unsendBeforeNextWrite(w: World, threadId: string) {
    const realBatch = w.db.batch.bind(w.db)
    let fired = false
    ;(w.db as { batch: unknown }).batch = async (items: { toSQL?: () => { sql: string } }[]) => {
      if (!fired && items.some((item) => WRITE_SQL.test(item.toSQL?.().sql ?? ''))) {
        fired = true
        w.db.run(
          sql`UPDATE "comment_threads" SET "sent_to_agent_at" = NULL, "sent_to_agent_by" = NULL WHERE "id" = ${threadId}`,
        )
      }
      return realBatch(items as never)
    }
    return () => fired
  }

  async function sentThread() {
    const w = await makeWorld()
    const created = await json(
      await w.as(w.people.owner).post(`/api/artifacts/${w.cast.doc}/threads`, { body: 'for the agent' }),
    )
    const threadId = created.threadId as string
    await w.db
      .update(commentThreads)
      .set({ sentToAgentAt: 1, sentToAgentBy: w.cast.owner })
      .where(eq(commentThreads.id, threadId))
    return { w, threadId }
  }

  const answers: [
    string,
    (w: World, threadId: string, agent: 'oauthCommenter' | 'keyCommenter') => Promise<Response>,
  ][] = [
    ['reply', (w, id, agent) => w.as(w.people[agent]).post(`/api/threads/${id}/replies`, { body: 'late answer' })],
    ['resolve', (w, id, agent) => w.as(w.people[agent]).patch(`/api/threads/${id}`, { status: 'resolved' })],
  ]
  for (const agent of ['oauthCommenter', 'keyCommenter'] as const) {
    for (const [name, answer] of answers) {
      test(`${agent} ${name}: sending taken back after the check and before the write leaves everything as it was`, async () => {
        const { w, threadId } = await sentThread()
        const before = await snapshot(w)
        const fired = unsendBeforeNextWrite(w, threadId)
        const res = await answer(w, threadId, agent)
        expect(fired()).toBe(true)
        expect(res.status).toBe(403)
        expect((await json(res)).error).toBe('thread_not_sent_to_agent')
        // 消した印のほかは、何も変わっていない（返信も、解決も、出来事も無い）。
        await w.db
          .update(commentThreads)
          .set({ sentToAgentAt: 1, sentToAgentBy: w.cast.owner })
          .where(eq(commentThreads.id, threadId))
        expect(await snapshot(w)).toBe(before)
      })
    }
  }

  test('a person (session) is not held by the agent condition, and an agent answers a thread that stays sent', async () => {
    const { w, threadId } = await sentThread()
    const fired = unsendBeforeNextWrite(w, threadId)
    expect(
      (await w.as(w.people.commenter).post(`/api/threads/${threadId}/replies`, { body: 'by a person' })).status,
    ).toBe(201)
    expect(fired()).toBe(true)
    const again = await sentThread()
    const agent = again.w.as(again.w.people.oauthCommenter)
    expect((await agent.post(`/api/threads/${again.threadId}/replies`, { body: 'ok' })).status).toBe(201)
    expect((await agent.patch(`/api/threads/${again.threadId}`, { status: 'resolved' })).status).toBe(200)
  })
})

describe('creating and replying use the shared write limit and idempotency keys (fix 8)', () => {
  test('the comment routes use lib/write-limit.ts and lib/idempotency.ts, not copies of their own', () => {
    const source = readFileSync(join(import.meta.dir, 'comments.ts'), 'utf8')
    expect(source).toContain("from '../lib/write-limit'")
    expect(source).toContain("from '../lib/idempotency'")
    expect(source).not.toMatch(/RL_WRITE/)
  })

  for (const [what, path, body] of [
    ['a thread', (t: Awaited<ReturnType<typeof setup>>) => `/api/artifacts/${t.w.cast.doc}/threads`, { body: 'once' }],
    ['a reply', (t: Awaited<ReturnType<typeof setup>>) => `/api/threads/${t.threadId}/replies`, { body: 'once' }],
  ] as const) {
    test(`${what}: the same Idempotency-Key twice writes once and answers the same; another body with it is refused`, async () => {
      const t = await setup()
      const send = (payload: unknown, key: string) =>
        t.me.raw(path(t), {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify(payload),
        })
      const before = (await t.w.db.select().from(comments)).length
      const eventsBefore = (await t.w.db.select().from(events)).length
      const first = await send(body, 'key-1')
      expect(first.status).toBe(201)
      const firstBody = await json(first)
      const second = await send(body, 'key-1')
      expect(second.status).toBe(201)
      expect(second.headers.get(IDEMPOTENCY_REPLAY_HEADER)).toBe('true')
      expect(await json(second)).toEqual(firstBody)
      expect((await t.w.db.select().from(comments)).length).toBe(before + 1)
      expect((await t.w.db.select().from(events)).length).toBe(eventsBefore + 1)
      const reused = await send({ body: 'different' }, 'key-1')
      expect(reused.status).toBe(422)
      expect((await json(reused)).error).toBe('idempotency_key_reused')
      // キーが違えば、もう1つ書ける。
      expect((await send(body, 'key-2')).status).toBe(201)
      expect((await t.w.db.select().from(comments)).length).toBe(before + 2)
    })
  }

  test('a refused write does not keep the key: after the permission comes back, the same key writes', async () => {
    const t = await setup()
    const send = () =>
      t.me.raw(`/api/threads/${t.threadId}/replies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-back' },
        body: JSON.stringify({ body: 'after' }),
      })
    revokeBeforeNextWrite(t.w)
    expect((await send()).status).toBe(404)
    await t.w.db
      .update(shares)
      .set({ revokedAt: null })
      .where(and(eq(shares.artifactId, t.w.cast.doc), eq(shares.subjectId, t.w.cast.commenter)))
    expect((await send()).status).toBe(201)
  })

  test('the write limit is checked for creating and replying (429, and 503 without the binding)', async () => {
    const t = await setup()
    t.w.limiter.success = false
    expect((await t.me.post(`/api/artifacts/${t.w.cast.doc}/threads`, { body: 'x' })).status).toBe(429)
    expect((await t.me.post(`/api/threads/${t.threadId}/replies`, { body: 'x' })).status).toBe(429)
    t.w.limiter.success = true
    t.w.limiter.missing = true
    expect((await t.me.post(`/api/threads/${t.threadId}/replies`, { body: 'x' })).status).toBe(503)
  })
})
