// 通知メール（TM-3。SPEC v08 6.3 の TM-3 の行）。本物のメールは送らない: 束ねは、受けたものを覚える偽物。
// 判定の言葉: 共有を外された人に、送られない。10 分のまとめ。種類ごとに切れる。自分のしたことは、自分に送らない。
// エージェントの返信も知らせる。中身（コメントの文）はメールに入らない。題は、受け取る人が見られるときだけ。
import { describe, expect, spyOn, test } from 'bun:test'
import { eq, inArray, sql } from 'drizzle-orm'
import { artifacts, comments, commentThreads, mailOutbox, notifications, shares, users } from '../db/schema'
import { notifyQuestion } from '../db/notifications'
import { type AgentPerson, askQuestion, cleanAsk, isAskProblem } from '../db/questions'
import { approvalFixture, NOW as APPROVAL_NOW } from '../routes/approvals.fixture.test'
import { json, makeWorld, type World } from '../routes/comments-kit.test'
import { notificationRoutes } from '../routes/notifications'
import type { Person } from '../types'
import { deliverMail } from './deliver'
import { NOTIFY_MAIL, enqueueNoticeMails, groupKey, windowOf } from './notify'

const ORIGIN = 'https://app.example.com'
const W = NOTIFY_MAIL.windowMs
const SECRET_TITLE = 'Quarterly plan'
const BODY = 'THE-SECRET-COMMENT-BODY'

type Sent = { to: unknown; subject: string; text: string; html: string }

function fakeMail() {
  const sent: Sent[] = []
  const binding = {
    async send(msg: Sent) {
      sent.push(msg)
      return { messageId: `<m${sent.length}@example.com>` }
    },
  }
  const env = {
    MAIL_PROVIDER: 'cloudflare',
    MAIL_FROM: 'notify@example.com',
    MAIL: binding as unknown as SendEmail,
    DB: {} as D1Database,
    PUBLIC_ORIGIN: ORIGIN,
  }
  return { sent, env }
}

/** 区切りの頭にそろえた、過去の時刻（コメントの時刻を、テストが決める）。 */
const BASE = Math.floor(Date.now() / W) * W - 3 * 60 * 60_000

async function world() {
  const w = await makeWorld()
  w.app.route('/api', notificationRoutes)
  await w.db.update(artifacts).set({ title: SECRET_TITLE }).where(eq(artifacts.id, w.cast.doc))
  // このファイルの文の確かめは日本語のメール。設定の無い人は英語（SPEC_i18n_v01 4.5 M2）なので、全員に日本語を入れる。
  // 設定の無い人の分は、下の「言語」の組で見る。
  await w.db.run(sql`UPDATE "users" SET "preferences" = json_set(coalesce("preferences", '{}'), '$.mailLocale', 'ja')`)
  const mail = fakeMail()
  /** 時刻 `at` の定期実行の1回（入れて、送る）。 */
  const tick = async (at: number) => {
    const report = await enqueueNoticeMails(w.db, mail.env, at)
    await deliverMail(mail.env, at, { db: w.db })
    return report
  }
  const outbox = () => w.db.select().from(mailOutbox)
  const emailOf = async (userId: string) =>
    (await w.db.select({ email: users.email }).from(users).where(eq(users.id, userId)))[0]?.email
  const sentTo = async (userId: string) => {
    const email = await emailOf(userId)
    return mail.sent.filter((m) => m.to === email)
  }
  return { w, mail, tick, outbox, sentTo }
}

async function newThread(w: World, who: Person, body = BODY): Promise<string> {
  const res = await w.as(who).post(`/api/artifacts/${w.cast.doc}/threads`, { body })
  expect(res.status).toBe(201)
  return (await json(res)).threadId as string
}

async function reply(w: World, who: Person, threadId: string, body = BODY): Promise<string> {
  const res = await w.as(who).post(`/api/threads/${threadId}/replies`, { body })
  expect(res.status).toBe(201)
  return (await json(res)).id as string
}

/**
 * スレッドのコメント（と知らせの行）の時刻を決める。`times` は書いた順（入れた順 = rowid。TF-8: 前は時刻と乱数の ID で
 * 並べていて、スレッドと返信が同じミリ秒に入ると順が入れ替わり、持ち主のコメントが返信より後になることがあった）。
 */
async function setTimes(w: World, threadId: string, times: number[]) {
  const rows = await w.db.all<{ id: string }>(
    sql`SELECT "id" FROM "comments" WHERE "thread_id" = ${threadId} ORDER BY "created_at", rowid`,
  )
  for (const [i, row] of rows.entries()) {
    const at = times[i]
    if (at === undefined) continue
    await w.db.update(comments).set({ createdAt: at }).where(eq(comments.id, row.id))
    await w.db.update(notifications).set({ createdAt: at }).where(eq(notifications.commentId, row.id))
    if (i === 0) await w.db.update(commentThreads).set({ createdAt: at }).where(eq(commentThreads.id, threadId))
  }
}

describe('TM-3 — 新しいスレッドは持ち主へ。区切りが閉じてから1通', () => {
  test('区切りの間は送らない。閉じて1分たったら1通。中身は入らず、題は持ち主が見られるので入る', async () => {
    const { w, mail, tick, sentTo } = await world()
    const threadId = await newThread(w, w.people.commenter)
    await setTimes(w, threadId, [BASE + 60_000])
    expect((await tick(BASE + W - 1)).queued).toBe(0)
    expect((await tick(BASE + W + 30_000)).queued).toBe(0) // 閉じた直後は待つ（書き込みの遅れの分）
    expect((await tick(BASE + W + NOTIFY_MAIL.graceMs)).queued).toBe(1)
    const got = await sentTo(w.cast.owner)
    expect(got).toHaveLength(1)
    const m = got[0] as Sent
    expect(m.subject).toBe(`「${SECRET_TITLE}」に新しいコメントがありました`)
    expect(m.text).toContain(`${ORIGIN}/d/${w.cast.doc}`)
    for (const part of [m.subject, m.text, m.html]) expect(part).not.toContain(BODY)
    // ほかのだれにも送らない。
    expect(mail.sent).toHaveLength(1)
  })

  test('持ち主が自分で作ったスレッドは、送らない', async () => {
    const { w, tick, outbox } = await world()
    const threadId = await newThread(w, w.people.owner)
    await setTimes(w, threadId, [BASE])
    await tick(BASE + 2 * W)
    expect(await outbox()).toEqual([])
  })
})

describe('言語（SPEC_i18n_v01 4.5 M1・M2）', () => {
  const ownerLocale = (w: World, value: string | null) =>
    w.db.run(
      value === null
        ? sql`UPDATE "users" SET "preferences" = json_remove("preferences", '$.mailLocale') WHERE "id" = ${w.cast.owner}`
        : sql`UPDATE "users" SET "preferences" = json_set(coalesce("preferences", '{}'), '$.mailLocale', ${value}) WHERE "id" = ${w.cast.owner}`,
    )

  test('設定の無い人は英語。10 の言語のどれでも、その言語で届く。止めるリンクに言語の印', async () => {
    for (const [value, subject, l] of [
      [null, `New comment in "${SECRET_TITLE}"`, 'en'],
      ['fr', `Nouveau commentaire dans «\u00a0${SECRET_TITLE}\u00a0»`, 'fr'],
      ['zh-Hans', `“${SECRET_TITLE}”中有新评论`, 'zh-Hans'],
    ] as const) {
      const { w, tick, sentTo, outbox } = await world()
      await ownerLocale(w, value)
      const threadId = await newThread(w, w.people.commenter)
      await setTimes(w, threadId, [BASE + 60_000])
      await tick(BASE + W + NOTIFY_MAIL.graceMs)
      const m = (await sentTo(w.cast.owner))[0] as Sent
      expect(m.subject).toBe(subject)
      expect(m.html).toContain(`<html lang="${l}">`)
      expect(m.text).toContain(`&l=${l}`)
      // 表の古い列は ja・en だけ（前の版のコードが読む）。正は locale_v2。
      const [row] = await outbox()
      expect(row?.localeV2).toBe(l)
      expect(row?.locale).toBe('en')
    }
  })

  test('知らない値は英語で、記録に1行', async () => {
    const { w, tick, sentTo } = await world()
    await ownerLocale(w, 'tlh')
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const threadId = await newThread(w, w.people.commenter)
      await setTimes(w, threadId, [BASE + 60_000])
      await tick(BASE + W + NOTIFY_MAIL.graceMs)
      expect(((await sentTo(w.cast.owner))[0] as Sent).subject).toBe(`New comment in "${SECRET_TITLE}"`)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('TM-3 — 10 分のまとめ（重ならない・抜けない）', () => {
  test('同じ区切りの返信3つは1通。次の区切りの返信は、もう1通。何度読んでも増えない', async () => {
    const { w, tick, outbox, sentTo } = await world()
    const threadId = await newThread(w, w.people.owner)
    for (const who of [w.people.commenter, w.people.editor, w.people.commenter]) await reply(w, who, threadId)
    await reply(w, w.people.editor, threadId)
    await setTimes(w, threadId, [BASE, BASE + 1000, BASE + 2000, BASE + W - 1, BASE + W])
    await tick(BASE + 2 * W + NOTIFY_MAIL.graceMs)
    const got = await sentTo(w.cast.owner)
    expect(got).toHaveLength(2)
    expect(got.every((m) => m.subject === `「${SECRET_TITLE}」のコメントに返信がありました`)).toBe(true)
    // 同じ区切りを、もう一度・重ねて読んでも増えない。
    await Promise.all([tick(BASE + 2 * W + 90_000), tick(BASE + 2 * W + 90_000)])
    await tick(BASE + 3 * W)
    expect(await sentTo(w.cast.owner)).toHaveLength(2)
    const keys = (await outbox()).map((r) => r.dedupeKey)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('印は、人・種類・文書・スレッド・区切りから作る（返信は別のスレッドなら別のメール。新しいスレッドは文書ごとに1通）', async () => {
    const { w, tick, sentTo } = await world()
    // 1つの区切りに新しいスレッドを6つ → 持ち主に1通（レビュー1の気づき1）。
    for (let i = 0; i < 6; i++) {
      const t = await newThread(w, w.people.commenter, `t${i}`)
      await setTimes(w, t, [BASE + 10 + i])
    }
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    expect(await sentTo(w.cast.owner)).toHaveLength(1)
    // 返信は、スレッドごと（持ち主が書いた2つのスレッドに返信 → 2通）。
    const a = await newThread(w, w.people.owner, 'a')
    const b = await newThread(w, w.people.owner, 'b')
    await reply(w, w.people.commenter, a)
    await reply(w, w.people.commenter, b)
    await setTimes(w, a, [BASE + W, BASE + W + 10])
    await setTimes(w, b, [BASE + W, BASE + W + 20])
    await tick(BASE + 2 * W + NOTIFY_MAIL.graceMs)
    expect(await sentTo(w.cast.owner)).toHaveLength(3)
    const key = groupKey({
      recipientId: 'u',
      type: 'comment.reply',
      orgId: 'o',
      artifactId: 'a',
      kind: 'doc',
      threadId: 't',
      approvalId: null,
      at: BASE + 5,
      actorUserId: null,
    })
    expect(key).toBe(`n:u:reply:a:t:${windowOf(BASE)}`)
  })

  test('定期実行が止まっていた区切りも、lookback の間なら拾う。それより前は送らない', async () => {
    const { w, tick, sentTo } = await world()
    const old = await newThread(w, w.people.commenter, 'old')
    const recent = await newThread(w, w.people.editor, 'recent')
    await setTimes(w, old, [BASE - NOTIFY_MAIL.lookbackMs - W])
    await setTimes(w, recent, [BASE - NOTIFY_MAIL.lookbackMs + W])
    await tick(BASE + NOTIFY_MAIL.graceMs)
    expect(await sentTo(w.cast.owner)).toHaveLength(1)
  })
})

describe('TM-3 — 共有を外された人には送らない', () => {
  test('入れる前に外された → 入れない。入れた後・送る前に外された → 送らない', async () => {
    const { w, tick, outbox, sentTo, mail } = await world()
    const t1 = await newThread(w, w.people.editor, 'one')
    await reply(w, w.people.owner, t1)
    await setTimes(w, t1, [BASE, BASE + 1000])
    // 入れる前に外す。
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.editor))
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    expect(await sentTo(w.cast.editor)).toEqual([])
    expect((await outbox()).filter((r) => r.recipientUserId === w.cast.editor)).toEqual([])

    // 入れた後・送る前に外す（commenter の返信 → 前に書いた guestCommenter へ）。
    const t2 = await newThread(w, w.people.guestCommenter, 'two')
    await reply(w, w.people.commenter, t2)
    await setTimes(w, t2, [BASE + W, BASE + W + 1000])
    const at = BASE + 2 * W + NOTIFY_MAIL.graceMs
    await enqueueNoticeMails(w.db, mail.env, at)
    const queued = (await outbox()).filter((r) => r.recipientUserId === w.cast.guestCommenter)
    expect(queued).toHaveLength(1)
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.guestCommenter))
    await deliverMail(mail.env, at, { db: w.db })
    expect(await sentTo(w.cast.guestCommenter)).toEqual([])
    const [row] = (await outbox()).filter((r) => r.recipientUserId === w.cast.guestCommenter)
    expect(row?.status).toBe('skipped')
    expect(row?.lastError).toBe('denied')
  })

  test('ごみ箱に入った文書の知らせは送らない', async () => {
    const { w, tick, outbox } = await world()
    const t = await newThread(w, w.people.commenter)
    await setTimes(w, t, [BASE])
    await w.db.update(artifacts).set({ deletedAt: Date.now() }).where(eq(artifacts.id, w.cast.doc))
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    expect(await outbox()).toEqual([])
  })
})

describe('TM-3 — アプリで読んだものは送らない。種類ごとに切れる', () => {
  test('区切りが閉じる前にアプリで読んだら、送らない', async () => {
    const { w, tick, outbox } = await world()
    const t = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, t)
    await setTimes(w, t, [BASE, BASE + 1000])
    expect((await w.as(w.people.owner).post(`/api/notifications/cr-${t}/read`)).status).toBe(200)
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    expect(await outbox()).toEqual([])
  })

  test('設定で「返信」を切ると、返信は送らず、新しいスレッドは送る。戻すとまた送る', async () => {
    const { w, tick, sentTo } = await world()
    const off = await w.as(w.people.owner).put('/api/notifications/mail', { categories: { reply: false } })
    expect(off.status).toBe(200)
    const t = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, t)
    const t2 = await newThread(w, w.people.editor)
    await setTimes(w, t, [BASE, BASE + 1000])
    await setTimes(w, t2, [BASE + 2000])
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    const got = await sentTo(w.cast.owner)
    expect(got.map((m) => m.subject)).toEqual([`「${SECRET_TITLE}」に新しいコメントがありました`])
    expect((await w.as(w.people.owner).put('/api/notifications/mail', { categories: { reply: true } })).status).toBe(
      200,
    )
    await reply(w, w.people.commenter, t)
    await setTimes(w, t, [BASE, BASE + 1000, BASE + W + 5])
    await tick(BASE + 2 * W + NOTIFY_MAIL.graceMs)
    expect((await sentTo(w.cast.owner)).map((m) => m.subject)).toContain(
      `「${SECRET_TITLE}」のコメントに返信がありました`,
    )
  })
})

describe('TF-8 — 同じミリ秒のコメントは、書いた順（rowid）で前後を決める', () => {
  test('持ち主のスレッドと編集の人の返信が同じミリ秒: 編集の人に「返信」を送らない（持ち主のは、編集の人が書く前）', async () => {
    const { w, tick, outbox } = await world()
    const t = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, t)
    await setTimes(w, t, [BASE, BASE])
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    // 持ち主には編集の人の返信が1通。編集の人には何も無い。
    const rows = await outbox()
    expect(rows.map((r) => r.recipientUserId)).toEqual([w.cast.owner])
  })

  test('ほかの人のスレッドに持ち主が同じミリ秒で返信: 最初のコメントはスレッドを作った人のもの（持ち主に新しいスレッドの1通）', async () => {
    const { w, tick, sentTo } = await world()
    const t = await newThread(w, w.people.commenter)
    await reply(w, w.people.owner, t)
    await setTimes(w, t, [BASE, BASE])
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    expect((await sentTo(w.cast.owner)).map((m) => m.subject)).toEqual([
      `「${SECRET_TITLE}」に新しいコメントがありました`,
    ])
  })
})

describe('TM-3 — エージェントの返信も知らせる。名前は「エージェント」', () => {
  test('送った人（agent.replied）と、前に書いた人（comment.reply）に1通ずつ', async () => {
    const { w, tick, sentTo } = await world()
    await w.db.update(users).set({ name: 'Commenter Person' }).where(eq(users.id, w.cast.commenter))
    const t = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, t, 'earlier')
    expect((await w.as(w.people.owner).post(`/api/threads/${t}/send-to-agent`, {})).status).toBe(200)
    await reply(w, w.people.keyCommenter, t, 'agent answer')
    await setTimes(w, t, [BASE, BASE + 1000, BASE + W + 10])
    // 最初の区切り（編集の人の返信）の分は、持ち主が読んでおく。
    expect((await w.as(w.people.owner).post(`/api/notifications/cr-${t}/read`)).status).toBe(200)
    await w.db.update(notifications).set({ readAt: null }).where(eq(notifications.type, 'agent.replied'))
    await tick(BASE + 2 * W + NOTIFY_MAIL.graceMs)
    const owner = await sentTo(w.cast.owner)
    const editor = await sentTo(w.cast.editor)
    expect(owner).toHaveLength(1)
    expect(editor).toHaveLength(1)
    for (const m of [...owner, ...editor]) {
      expect(m.text).toContain('エージェントが')
      expect(m.text).not.toContain('Commenter Person')
      expect(m.text).not.toContain('agent answer')
    }
  })
})

describe('TM-3 — メンション（行の知らせ）と、コメントの知らせが重ならない', () => {
  test('新しいスレッドで持ち主をメンション → メンションのメール1通だけ', async () => {
    const { w, tick, sentTo } = await world()
    const t = await newThread(w, w.people.commenter, `@[x](person:${w.cast.owner}) ${BODY}`)
    await setTimes(w, t, [BASE])
    await tick(BASE + W + NOTIFY_MAIL.graceMs)
    const got = await sentTo(w.cast.owner)
    expect(got).toHaveLength(1)
    expect(got[0]?.subject).toContain('メンション')
    expect(got[0]?.text).not.toContain(BODY)
  })
})

describe('TM-3 — 承認を頼まれた・質問のカードが出た', () => {
  test('承認: 持ち主に1通（開く先は承認の画面）。済んだ承認は送らない', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey()
    const id = await t.ask(agent, { subject: { type: 'org' } })
    const mail = fakeMail()
    const at = APPROVAL_NOW + W + NOTIFY_MAIL.graceMs
    expect((await enqueueNoticeMails(t.db, mail.env, at)).queued).toBe(1)
    await deliverMail(mail.env, at, { db: t.db })
    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0]?.text).toContain(`${ORIGIN}/approvals/${id}`)
    // 設定の無い人は英語（SPEC_i18n_v01 4.5 M2）。エージェントは「An agent」。
    expect(mail.sent[0]?.text).toContain('An agent asked you to approve')

    const t2 = await approvalFixture()
    const id2 = await t2.ask(await t2.apiKey(), { subject: { type: 'org' } })
    expect((await t2.approve(id2)).status).toBe(200)
    expect((await enqueueNoticeMails(t2.db, fakeMail().env, at)).queued).toBe(0)
  })

  test('質問: 編集できる人に1通ずつ。閲覧の人には送らない', async () => {
    const { w, mail } = await world()
    const agent = w.people.keyEditor as AgentPerson
    const ask = cleanAsk({ prompt: 'Which layout? SECRET-PROMPT', options: ['A', 'B'], allow_other: false })
    if (isAskProblem(ask)) throw new Error('bad ask')
    const asked = await askQuestion(
      w.db,
      agent,
      { artifactId: w.cast.doc, ask, timeoutMinutes: 600, idempotencyKey: null },
      Date.now(),
    )
    if (!asked.ok) throw new Error(asked.reason)
    await notifyQuestion(w.db, { artifactId: w.cast.doc, questionId: asked.question.id, now: Date.now() })
    const rows = await w.db.select().from(notifications).where(eq(notifications.type, 'question.asked'))
    expect(rows.length).toBeGreaterThan(0)
    const at = Date.now() + W + NOTIFY_MAIL.graceMs
    await enqueueNoticeMails(w.db, mail.env, at)
    await deliverMail(mail.env, at, { db: w.db })
    const recipients = new Set(rows.map((r) => r.recipientId))
    expect(mail.sent.length).toBe(recipients.size)
    const viewerEmail = (await w.db.select().from(users).where(eq(users.id, w.cast.viewer)))[0]?.email
    expect(mail.sent.some((m) => m.to === viewerEmail)).toBe(false)
    for (const m of mail.sent) expect(m.text).not.toContain('SECRET-PROMPT')
  })
})

describe('TM-3 — メールが無い配置（none）では、何も入れない', () => {
  test('none なら知らせの元を読みもしない', async () => {
    const { w, outbox } = await world()
    const t = await newThread(w, w.people.commenter)
    await setTimes(w, t, [BASE])
    const report = await enqueueNoticeMails(w.db, { MAIL_PROVIDER: 'none' }, BASE + 2 * W)
    expect(report.sources).toBe(0)
    expect(await outbox()).toEqual([])
    // ほかのだれかの印が混ざっていないこと（inArray の型の確かめ）。
    expect(
      await w.db
        .select()
        .from(mailOutbox)
        .where(inArray(mailOutbox.recipientUserId, [w.cast.owner])),
    ).toEqual([])
  })
})
