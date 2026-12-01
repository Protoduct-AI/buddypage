// 持ち主が、ほかの人のコメントを消す（T2a-8。SPEC v05 の T2a-8 の行と 6章「コメントの削除」。v04 付録C の B105 を改める）。
// 消せるのは持ち主の人（セッション）だけ。直すことはできない。消したことは、監査と出来事に残る。
import { expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { artifacts, auditLog, events } from '../db/schema'
import { seedApiKey, seedOAuthGrant } from '../db/seed'
import type { Person } from '../types'
import { type Caller, json, makeWorld } from './comments-kit.test'

const listPath = (id: string) => `/api/artifacts/${id}/threads`
const threadPath = (id: string) => `/api/threads/${id}`
const commentPath = (threadId: string, commentId: string) => `${threadPath(threadId)}/comments/${commentId}`

async function thread(as: Caller, doc: string, body = 'opening') {
  const res = await as.post(listPath(doc), { body })
  expect(res.status).toBe(201)
  return (await json(res)) as { threadId: string; openingCommentId: string }
}

test("the owner deletes someone else's reply: kept in the audit log and the event, without the text", async () => {
  const { as, db, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const commenter = as(people.commenter)
  const t = await thread(commenter, cast.doc)
  const reply = await json(await commenter.post(`${threadPath(t.threadId)}/replies`, { body: 'spam spam spam' }))
  const res = await owner.del(commentPath(t.threadId, reply.id))
  expect(res.status).toBe(200)
  expect(await json(res)).toEqual({ ok: true, removed: 'comment', byOwner: true })

  const [event] = await db.select().from(events).where(eq(events.type, 'comment.deleted'))
  expect(event.actorUserId).toBe(cast.owner)
  expect(event.payload).toEqual({
    threadId: t.threadId,
    commentId: reply.id,
    tombstone: false,
    byOwner: true,
    authorId: cast.commenter,
  })
  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'comment.remove_others'))
  expect(audits).toHaveLength(1)
  expect(audits[0]).toMatchObject({
    actorVia: 'session',
    actorUserId: cast.owner,
    targetType: 'comment',
    targetId: reply.id,
    artifactId: cast.doc,
    detail: { threadId: t.threadId, authorId: cast.commenter },
  })
  const [doc] = await db.select({ orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, cast.doc))
  expect(audits[0].orgId).toBe(doc.orgId)
  // 本文は、監査にも出来事にも残らない。
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain('spam')
  expect(JSON.stringify(await db.select().from(events))).not.toContain('spam')
})

test("the owner removes someone else's whole thread, and an opening comment with replies becomes a tombstone", async () => {
  const { as, db, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const editor = as(people.editor)
  const lonely = await thread(editor, cast.doc, 'only me')
  expect(await json(await owner.del(commentPath(lonely.threadId, lonely.openingCommentId)))).toEqual({
    ok: true,
    removed: 'thread',
    byOwner: true,
  })
  const busy = await thread(editor, cast.doc, 'has a reply')
  await as(people.commenter).post(`${threadPath(busy.threadId)}/replies`, { body: 'answer' })
  expect(await json(await owner.del(commentPath(busy.threadId, busy.openingCommentId)))).toEqual({
    ok: true,
    removed: 'body',
    byOwner: true,
  })
  const types = (await db.select().from(events)).map((e) => [e.type, (e.payload as { byOwner?: boolean }).byOwner])
  expect(types).toContainEqual(['thread.deleted', true])
  expect(types).toContainEqual(['comment.deleted', true])
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'comment.remove_others'))).toHaveLength(2)
})

test("the owner still cannot edit someone else's comment", async () => {
  const { as, cast, people } = await makeWorld()
  const t = await thread(as(people.commenter), cast.doc)
  const res = await as(people.owner).patch(commentPath(t.threadId, t.openingCommentId), { body: 'rewritten' })
  expect(res.status).toBe(403)
  expect((await json(res)).error).toBe('not_author')
})

test("people who are not the owner cannot delete someone else's comment, and nothing is recorded", async () => {
  const { as, db, cast, people } = await makeWorld()
  const t = await thread(as(people.commenter), cast.doc)
  for (const who of ['editor', 'guestEditor', 'guestCommenter'] as const) {
    const res = await as(people[who]).del(commentPath(t.threadId, t.openingCommentId))
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe('not_author')
  }
  for (const who of ['viewer', 'admin', 'outsider'] as const) {
    expect((await as(people[who]).del(commentPath(t.threadId, t.openingCommentId))).status).toBe(404)
  }
  expect(await db.select().from(auditLog)).toEqual([])
})

test("the owner's agent (API key or OAuth) cannot delete someone else's comment", async () => {
  const { as, db, cast, people } = await makeWorld()
  const t = await thread(as(people.commenter), cast.doc)
  const scopes = ['artifacts:read', 'artifacts:write'] as const
  const keyId = await seedApiKey(db, { userId: cast.owner, scopes: [...scopes] })
  const grantId = await seedOAuthGrant(db, { userId: cast.owner, scopes: [...scopes] })
  const agents: Person[] = [
    { via: 'api_key', userId: cast.owner, scopes: [...scopes], credentialId: keyId },
    { via: 'oauth', userId: cast.owner, scopes: [...scopes], credentialId: grantId, clientId: 'client-1' },
  ]
  for (const agent of agents) {
    const res = await as(agent).del(commentPath(t.threadId, t.openingCommentId))
    expect(res.status).toBe(403)
  }
  expect(await db.select().from(auditLog)).toEqual([])
})

test('deleting your own comment as the owner is not a moderation (no audit row, no byOwner)', async () => {
  const { as, db, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const t = await thread(owner, cast.doc)
  expect(await json(await owner.del(commentPath(t.threadId, t.openingCommentId)))).toEqual({
    ok: true,
    removed: 'thread',
  })
  expect(await db.select().from(auditLog)).toEqual([])
  const [event] = await db.select().from(events).where(eq(events.type, 'thread.deleted'))
  expect(event.payload).toEqual({ threadId: t.threadId })
})

test('if the owner lost ownership before the write, nothing is deleted or recorded', async () => {
  const { as, db, cast, people } = await makeWorld()
  const t = await thread(as(people.commenter), cast.doc)
  // ごみ箱に入れた（持ち主でも、ごみ箱の中のコメントは消せない）。
  await db.update(artifacts).set({ deletedAt: Date.now(), deletedBy: cast.owner }).where(eq(artifacts.id, cast.doc))
  expect((await as(people.owner).del(commentPath(t.threadId, t.openingCommentId))).status).toBe(404)
  expect(await db.select().from(auditLog)).toEqual([])
})
