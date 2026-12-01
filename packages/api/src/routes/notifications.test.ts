// アプリの中の知らせ（T2b-1。SPEC v06 の T2b-1 の行と6章「知らせ」）の経路。
// 判定の言葉: 持ち主に「承認を頼まれた」、編集できる人に「質問のカードが出た」、送った人に「エージェントが答えた」。
// 開いていない文書の分も出る。中身を入れない。**権限の無くなった人に、中身も文書の題も出ない**（共有を取り消した後）。
// 自分あてでない知らせは読めない。既読にできる。人だけ。
import { describe, expect, test } from 'bun:test'
import { and, eq, isNull } from 'drizzle-orm'
import { type AgentPerson, askQuestion, cleanAsk, isAskProblem } from '../db/questions'
import { artifacts, commentThreads, notifications, orgMembers, shares } from '../db/schema'
import { notifyQuestion } from '../db/notifications'
import type { Person } from '../types'
import { approvalFixture, session } from './approvals.fixture.test'
import { json, makeWorld, type World } from './comments-kit.test'
import { notificationRoutes } from './notifications'

const SECRET_TITLE = 'Quarterly plan — secret title'

async function world() {
  const w = await makeWorld()
  w.app.route('/api', notificationRoutes)
  await w.db.update(artifacts).set({ title: SECRET_TITLE }).where(eq(artifacts.id, w.cast.doc))
  const list = async (who: Person) => {
    const res = await w.as(who).get('/api/notifications')
    return { status: res.status, text: await res.clone().text(), body: await json(res) }
  }
  const count = async (who: Person) => (await json(await w.as(who).get('/api/notifications/count'))).unread as number
  return { w, list, count }
}

/** 持ち主がスレッドを作って、エージェントに送った形にする（送った人 = sender）。 */
async function sentThread(w: World, sender: string) {
  const created = await json(
    await w.as(session(sender)).post(`/api/artifacts/${w.cast.doc}/threads`, { body: 'please check this' }),
  )
  const threadId = created.threadId as string
  await w.db
    .update(commentThreads)
    .set({ sentToAgentAt: Date.now(), sentToAgentBy: sender })
    .where(eq(commentThreads.id, threadId))
  return threadId
}

/** エージェント（編集の人の鍵）が質問のカードを出し、知らせを書く（ask_user の後半と同じ）。 */
async function askAsAgent(w: World) {
  const agent = w.people.keyEditor as AgentPerson
  const ask = cleanAsk({ prompt: 'Which layout?', options: ['A', 'B'], allow_other: false })
  if (isAskProblem(ask)) throw new Error('bad ask')
  const asked = await askQuestion(
    w.db,
    agent,
    { artifactId: w.cast.doc, ask, timeoutMinutes: 30, idempotencyKey: null },
    Date.now(),
  )
  if (!asked.ok) throw new Error(asked.reason)
  await notifyQuestion(w.db, { artifactId: w.cast.doc, questionId: asked.question.id, now: Date.now() })
  return asked.question.id
}

describe('the sender is told when an agent answers a thread they sent', () => {
  test('an agent reply on a sent thread makes one notice for the sender, with no comment text', async () => {
    const { w, list, count } = await world()
    const threadId = await sentThread(w, w.cast.commenter)
    expect(
      (
        await w
          .as(w.people.oauthCommenter)
          .post(`/api/threads/${threadId}/replies`, { body: 'Here is my answer: THE-BODY' })
      ).status,
    ).toBe(201)
    const seen = await list(w.people.commenter)
    expect(seen.status).toBe(200)
    expect(seen.body.unread).toBe(1)
    expect(seen.body.items).toHaveLength(1)
    const [item] = seen.body.items
    expect(item.type).toBe('agent.replied')
    expect(item.read).toBe(false)
    expect(item.done).toBe(false)
    expect(item.artifact).toEqual({ id: w.cast.doc, kind: 'doc', title: SECRET_TITLE })
    expect(item.approvalId).toBeNull()
    // 中身（コメントの文、スレッドの最初の文）は返さない。
    expect(seen.text).not.toContain('THE-BODY')
    expect(seen.text).not.toContain('please check this')
    // T2b-7: 開く先のためにスレッドの ID を足した（ID だけ。中身ではない）。
    expect(Object.keys(item).sort()).toEqual([
      'approvalId',
      'artifact',
      'createdAt',
      'done',
      'id',
      'read',
      'threadId',
      'type',
    ])
    expect(item.threadId).toBe(threadId)
    expect(await count(w.people.commenter)).toBe(1)
    // ほかの人（持ち主・編集の人）には出ない（TM-3: 持ち主には、新しいスレッドの知らせ comment.thread だけが出る）。
    const agentNotices = (body: { items: { type: string }[] }) => body.items.filter((i) => i.type === 'agent.replied')
    expect(agentNotices((await list(w.people.owner)).body)).toEqual([])
    expect((await list(w.people.owner)).body.items.map((i: { type: string }) => i.type)).toEqual(['comment.thread'])
    expect((await list(w.people.editor)).body.items).toEqual([])
  })

  test('more agent replies on the same thread keep one unread notice; after reading, a new reply makes a new one', async () => {
    const { w, list } = await world()
    const threadId = await sentThread(w, w.cast.commenter)
    const agent = w.as(w.people.keyCommenter)
    for (const body of ['one', 'two', 'three']) {
      expect((await agent.post(`/api/threads/${threadId}/replies`, { body })).status).toBe(201)
    }
    const first = await list(w.people.commenter)
    expect(first.body.items).toHaveLength(1)
    expect((await w.as(w.people.commenter).post(`/api/notifications/${first.body.items[0].id}/read`)).status).toBe(200)
    expect((await agent.post(`/api/threads/${threadId}/replies`, { body: 'four' })).status).toBe(201)
    const after = await list(w.people.commenter)
    expect(after.body.items.map((i: { read: boolean }) => i.read)).toEqual([false, true])
    expect(after.body.unread).toBe(1)
  })

  test('a person replying, or an agent replying on a thread that was not sent, makes no notice', async () => {
    const { w, list } = await world()
    const sent = await sentThread(w, w.cast.commenter)
    expect((await w.as(w.people.editor).post(`/api/threads/${sent}/replies`, { body: 'person' })).status).toBe(201)
    // エージェントの返信の知らせ（agent.replied）は無い。人の返信は、TM-3 の comment.reply（行は書かない）で知らせる。
    expect((await list(w.people.commenter)).body.items.map((i: { type: string }) => i.type)).toEqual(['comment.reply'])
    expect(await w.db.select().from(notifications)).toEqual([])
  })
})

describe('a reply refused when it is written leaves no notice', () => {
  test('the thread is taken back from the agent between the check and the write: no reply, no notice', async () => {
    const { w } = await world()
    const threadId = await sentThread(w, w.cast.commenter)
    // 次に「コメントを書く batch」が流れる直前に、送った印を消す（comments-write-guard.test.ts と同じ手）。
    const realBatch = w.db.batch.bind(w.db)
    let fired = false
    ;(w.db as { batch: unknown }).batch = async (items: { toSQL?: () => { sql: string } }[]) => {
      if (!fired && items.some((item) => /insert into "comments"/i.test(item.toSQL?.().sql ?? ''))) {
        fired = true
        await w.db
          .update(commentThreads)
          .set({ sentToAgentAt: null, sentToAgentBy: null })
          .where(eq(commentThreads.id, threadId))
      }
      return realBatch(items as never)
    }
    const res = await w.as(w.people.keyCommenter).post(`/api/threads/${threadId}/replies`, { body: 'late' })
    expect(fired).toBe(true)
    expect(res.status).toBe(403)
    expect(await w.db.select().from(notifications)).toEqual([])
  })
})

describe('editors are told when an agent puts a question card on a document', () => {
  test('owner and editors get it; commenters, viewers, removed and inactive people do not', async () => {
    const { w, list } = await world()
    await askAsAgent(w)
    const rows = await w.db.select({ to: notifications.recipientId }).from(notifications)
    const to = new Set(rows.map((r) => r.to))
    expect(to.has(w.cast.owner)).toBe(true)
    expect(to.has(w.cast.editor)).toBe(true)
    for (const not of [w.cast.commenter, w.cast.viewer, w.cast.removed, w.cast.inactive, w.cast.outsider]) {
      expect(to.has(not)).toBe(false)
    }
    const seen = await list(w.people.editor)
    expect(seen.body.items).toHaveLength(1)
    expect(seen.body.items[0].type).toBe('question.asked')
    expect(seen.body.items[0].done).toBe(false)
    expect(seen.text).not.toContain('Which layout')
  })

  test('an org-wide editor share reaches the members who can edit', async () => {
    const { w } = await world()
    await w.db.insert(shares).values({
      id: crypto.randomUUID(),
      artifactId: w.cast.doc,
      subjectType: 'org',
      subjectId: w.cast.orgId,
      role: 'editor',
      createdBy: w.cast.owner,
    })
    await askAsAgent(w)
    const to = new Set((await w.db.select({ to: notifications.recipientId }).from(notifications)).map((r) => r.to))
    for (const yes of [w.cast.owner, w.cast.editor, w.cast.member, w.cast.admin, w.cast.orgOwner]) {
      expect(to.has(yes)).toBe(true)
    }
    // ゲストに組織の全員あての共有は効かない。外された人・止めた人も。
    for (const no of [w.cast.guestNoShare, w.cast.removed, w.cast.inactive]) expect(to.has(no)).toBe(false)
  })
})

describe('people who lost access see neither the notice nor the title', () => {
  test('after the share is taken back, the editor sees nothing: no item, no count, no title; reading it is 404', async () => {
    const { w, list, count } = await world()
    await askAsAgent(w)
    const before = await list(w.people.editor)
    expect(before.text).toContain(SECRET_TITLE)
    const id = before.body.items[0].id as string
    await w.db
      .update(shares)
      .set({ revokedAt: Date.now(), revokedBy: w.cast.owner })
      .where(and(eq(shares.artifactId, w.cast.doc), eq(shares.subjectId, w.cast.editor), isNull(shares.revokedAt)))
    const after = await list(w.people.editor)
    expect(after.status).toBe(200)
    expect(after.body).toEqual({ items: [], unread: 0 })
    expect(after.text).not.toContain(SECRET_TITLE)
    expect(await count(w.people.editor)).toBe(0)
    expect((await w.as(w.people.editor).post(`/api/notifications/${id}/read`)).status).toBe(404)
    // 持ち主には、出たまま。
    expect((await list(w.people.owner)).body.items).toHaveLength(1)
  })

  test('a share lowered to commenter hides the question notice (it needs edit), but keeps the reply notice (comment read)', async () => {
    const { w, list } = await world()
    await askAsAgent(w)
    const threadId = await sentThread(w, w.cast.editor)
    expect((await w.as(w.people.keyEditor).post(`/api/threads/${threadId}/replies`, { body: 'x' })).status).toBe(201)
    expect((await list(w.people.editor)).body.items).toHaveLength(2)
    await w.db
      .update(shares)
      .set({ role: 'commenter' })
      .where(and(eq(shares.artifactId, w.cast.doc), eq(shares.subjectId, w.cast.editor), isNull(shares.revokedAt)))
    const after = await list(w.people.editor)
    expect(after.body.items.map((i: { type: string }) => i.type)).toEqual(['agent.replied'])
  })

  test('removed from the org, or the document in the trash: nothing shows', async () => {
    const { w, list } = await world()
    await askAsAgent(w)
    await w.db.update(orgMembers).set({ removedAt: Date.now() }).where(eq(orgMembers.userId, w.cast.editor))
    expect((await list(w.people.editor)).body).toEqual({ items: [], unread: 0 })
    await w.db
      .update(artifacts)
      .set({ deletedAt: Date.now(), deletedBy: w.cast.owner })
      .where(eq(artifacts.id, w.cast.doc))
    const owner = await list(w.people.owner)
    expect(owner.body).toEqual({ items: [], unread: 0 })
    expect(owner.text).not.toContain(SECRET_TITLE)
  })
})

describe('only your own notices, and only people', () => {
  test("someone else's notice id is 404 and stays unread", async () => {
    const { w, list } = await world()
    await askAsAgent(w)
    const ownerItem = (await list(w.people.owner)).body.items[0]
    for (const who of [w.people.editor, w.people.commenter, w.people.outsider]) {
      expect((await w.as(who).post(`/api/notifications/${ownerItem.id}/read`)).status).toBe(404)
    }
    // read-all は自分の分だけ。
    expect((await w.as(w.people.editor).post('/api/notifications/read-all')).status).toBe(200)
    expect((await list(w.people.owner)).body.items[0].read).toBe(false)
    expect((await list(w.people.editor)).body.unread).toBe(0)
  })

  test('agents (API key, OAuth) get 403 people_only on every route', async () => {
    const { w } = await world()
    await askAsAgent(w)
    const [row] = await w.db.select().from(notifications).where(eq(notifications.recipientId, w.cast.editor))
    for (const agent of [w.people.keyEditor, w.people.oauthEditor]) {
      const as = w.as(agent)
      for (const res of [
        await as.get('/api/notifications'),
        await as.get('/api/notifications/count'),
        await as.post('/api/notifications/read-all'),
        await as.post(`/api/notifications/${row?.id}/read`),
      ]) {
        expect(res.status).toBe(403)
        expect((await json(res)).error).toBe('people_only')
      }
    }
    expect((await w.db.select().from(notifications).where(isNull(notifications.readAt))).length).toBeGreaterThan(0)
  })

  test('mark one read, then all read; a bad id is 404; signed-out is refused', async () => {
    const { w, list, count } = await world()
    await askAsAgent(w)
    await askAsAgent(w)
    expect(await count(w.people.owner)).toBe(2)
    const items = (await list(w.people.owner)).body.items
    expect((await w.as(w.people.owner).post(`/api/notifications/${items[0].id}/read`)).status).toBe(200)
    // 2回目も 200（読んだ時刻は変えない）。
    const [first] = await w.db.select().from(notifications).where(eq(notifications.id, items[0].id))
    expect((await w.as(w.people.owner).post(`/api/notifications/${items[0].id}/read`)).status).toBe(200)
    const [again] = await w.db.select().from(notifications).where(eq(notifications.id, items[0].id))
    expect(again?.readAt).toBe(first?.readAt as number)
    expect(await count(w.people.owner)).toBe(1)
    expect((await w.as(w.people.owner).post('/api/notifications/read-all')).status).toBe(200)
    expect(await count(w.people.owner)).toBe(0)
    expect((await w.as(w.people.owner).post('/api/notifications/no%20such/read')).status).toBe(404)
    expect((await w.as(null).get('/api/notifications')).status).toBe(401)
  })
})

describe('the owner is told when an agent asks for approval', () => {
  test('a waiting approval makes one notice for the owner (none for others); deciding it marks it done', async () => {
    const t = await approvalFixture()
    t.app.route('/api', notificationRoutes)
    const agent = await t.apiKey()
    const id = await t.ask(agent, { subject: { type: 'org' } })
    // 同じ頼みをもう一度（同じ承認が返る）: 知らせは1つのまま。
    expect(await t.ask(agent, { subject: { type: 'org' } })).toBe(id)
    const owner = await t.request('GET', '/notifications')
    expect(owner.status).toBe(200)
    expect(owner.body.unread).toBe(1)
    expect(owner.body.items).toHaveLength(1)
    expect(owner.body.items[0]).toMatchObject({ type: 'approval.requested', approvalId: id, done: false, read: false })
    for (const who of [t.cast.editor, t.cast.admin, t.cast.member]) {
      expect((await t.request('GET', '/notifications', undefined, who)).body.items).toEqual([])
    }
    expect((await t.approve(id)).status).toBe(200)
    const after = await t.request('GET', '/notifications')
    expect(after.body.items[0].done).toBe(true)
  })

  test('an approval that could not be made leaves no notice', async () => {
    const t = await approvalFixture()
    t.app.route('/api', notificationRoutes)
    const agent = await t.apiKey()
    const res = await t.agentCall(agent, { id: t.cast.doc, metaRev: 999, action: 'add', subject: { type: 'org' } })
    expect(res.ok).toBe(false)
    expect(await t.db.select().from(notifications)).toEqual([])
  })
})
