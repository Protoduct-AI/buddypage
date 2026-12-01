// アプリの中の知らせの芯（T2b-1。db/notifications.ts）: 数の上限、古いものの片づけ、段1の room.damaged を触らないこと、
// 質問・承認の行が消えたら知らせも消えること、同じ質問の知らせを2つ作らないこと。経路の判定は routes/notifications.test.ts。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import {
  NOTICE_LIMITS,
  NOTICE_TYPE,
  countUnread,
  listNotices,
  notifyQuestion,
  sweepNotices,
  trimStatement,
} from './notifications'
import { type AgentPerson, askQuestion, cleanAsk, isAskProblem, sweepQuestions } from './questions'
import { notifications, questions } from './schema'
import { seedApiKey, seedCast } from './seed'

const DAY = 24 * 60 * 60 * 1000

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db)
  const me = { via: 'session', userId: cast.owner, loginProvider: 'access' } as const
  const put = (o: { type?: string; createdAt: number; readAt?: number | null; recipientId?: string }) =>
    db.insert(notifications).values({
      id: crypto.randomUUID(),
      recipientId: o.recipientId ?? cast.owner,
      type: o.type ?? NOTICE_TYPE.reply,
      artifactId: cast.doc,
      readAt: o.readAt ?? null,
      createdAt: o.createdAt,
    })
  const agent: AgentPerson = {
    via: 'api_key',
    userId: cast.editor,
    credentialId: await seedApiKey(db, { userId: cast.editor, scopes: ['artifacts:read', 'artifacts:write'] }),
    scopes: ['artifacts:read', 'artifacts:write'],
  }
  const ask = async (now = Date.now()) => {
    const clean = cleanAsk({ prompt: 'Pick one', options: ['A', 'B'], allow_other: false })
    if (isAskProblem(clean)) throw new Error('bad ask')
    const asked = await askQuestion(
      db,
      agent,
      { artifactId: cast.doc, ask: clean, timeoutMinutes: 5, idempotencyKey: null },
      now,
    )
    if (!asked.ok) throw new Error(asked.reason)
    return asked.question.id
  }
  return { db, cast, me, put, ask }
}

describe('a cap per person', () => {
  test(`each person keeps the newest ${NOTICE_LIMITS.perRecipient}; room.damaged and other people are not counted or removed`, async () => {
    const { db, cast, me, put } = await setup()
    for (let i = 0; i < NOTICE_LIMITS.perRecipient + 20; i++) await put({ createdAt: 1_000 + i })
    for (let i = 0; i < 5; i++) await put({ type: 'room.damaged', createdAt: i })
    for (let i = 0; i < 3; i++) await put({ recipientId: cast.editor, createdAt: i })
    await trimStatement(db, eq(notifications.recipientId, cast.owner))
    const mine = await db.select().from(notifications).where(eq(notifications.recipientId, cast.owner))
    const notices = mine.filter((r) => r.type === NOTICE_TYPE.reply)
    expect(notices).toHaveLength(NOTICE_LIMITS.perRecipient)
    // 残ったのは新しいほう。
    expect(Math.min(...notices.map((r) => r.createdAt))).toBe(1_000 + 20)
    expect(mine.filter((r) => r.type === 'room.damaged')).toHaveLength(5)
    expect(await db.select().from(notifications).where(eq(notifications.recipientId, cast.editor))).toHaveLength(3)
    // 一覧は最大 listMax、room.damaged は出さない。
    const list = await listNotices(db, me, Date.now())
    expect(list.items).toHaveLength(Math.min(NOTICE_LIMITS.listMax, NOTICE_LIMITS.perRecipient))
    expect(list.items.every((i) => i.type === NOTICE_TYPE.reply)).toBe(true)
    expect(await countUnread(db, me, Date.now())).toBe(NOTICE_LIMITS.perRecipient)
  })

  test('writing a question notice applies the cap to the people it was written for', async () => {
    const { db, cast, put, ask } = await setup()
    for (let i = 0; i < NOTICE_LIMITS.perRecipient; i++) await put({ createdAt: 1_000 + i })
    const id = await ask()
    expect(await notifyQuestion(db, { artifactId: cast.doc, questionId: id, now: Date.now() })).toBeGreaterThan(0)
    const mine = await db.select().from(notifications).where(eq(notifications.recipientId, cast.owner))
    expect(mine).toHaveLength(NOTICE_LIMITS.perRecipient)
    expect(mine.some((r) => r.questionId === id)).toBe(true)
    expect(mine.some((r) => r.createdAt === 1_000)).toBe(false)
  })
})

describe('cleaning up old notices', () => {
  test(`read ones go after ${NOTICE_LIMITS.keepReadDays} days, unread ones after ${NOTICE_LIMITS.keepDays}; room.damaged stays`, async () => {
    const { db, put } = await setup()
    const now = 400 * DAY
    await put({ createdAt: now - 10 * DAY, readAt: now - (NOTICE_LIMITS.keepReadDays + 1) * DAY }) // 消える
    await put({ createdAt: now - 10 * DAY, readAt: now - (NOTICE_LIMITS.keepReadDays - 1) * DAY }) // 残る
    await put({ createdAt: now - (NOTICE_LIMITS.keepDays + 1) * DAY }) // 消える（読んでいなくても）
    await put({ createdAt: now - (NOTICE_LIMITS.keepDays - 1) * DAY }) // 残る
    await put({ type: 'room.damaged', createdAt: now - 1000 * DAY, readAt: now - 1000 * DAY }) // 触らない
    await sweepNotices(db, now)
    const left = await db.select().from(notifications)
    expect(left).toHaveLength(3)
    expect(left.filter((r) => r.type === 'room.damaged')).toHaveLength(1)
  })

  test('when the questions sweep removes an old question, its notices go with it (ON DELETE CASCADE)', async () => {
    const { db, cast, ask } = await setup()
    const start = Date.now() - 60 * DAY
    const id = await ask(start)
    await notifyQuestion(db, { artifactId: cast.doc, questionId: id, now: start })
    expect((await db.select().from(notifications)).length).toBeGreaterThan(0)
    await sweepQuestions(db, Date.now())
    expect(await db.select().from(questions).where(eq(questions.id, id))).toEqual([])
    expect(await db.select().from(notifications)).toEqual([])
  })
})

describe('no doubles, no content', () => {
  test('the same question notified twice makes one notice per person; nothing but ids and times is stored', async () => {
    const { db, cast, ask } = await setup()
    const id = await ask()
    const first = await notifyQuestion(db, { artifactId: cast.doc, questionId: id, now: Date.now() })
    await notifyQuestion(db, { artifactId: cast.doc, questionId: id, now: Date.now() })
    const rows = await db.select().from(notifications)
    expect(rows).toHaveLength(first)
    for (const r of rows) {
      expect(r.snippet).toBeNull()
      expect(r.actorUserId).toBeNull()
      expect(JSON.stringify(r)).not.toContain('Pick one')
    }
  })

  test('a question on a missing document or a document with no editors writes nothing', async () => {
    const { db, cast, ask } = await setup()
    const id = await ask()
    expect(await notifyQuestion(db, { artifactId: 'no-such-doc', questionId: id, now: Date.now() })).toBe(0)
    expect(await notifyQuestion(db, { artifactId: cast.trashed, questionId: id, now: Date.now() })).toBe(0)
    expect(await db.select().from(notifications)).toEqual([])
  })
})
