import { expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { artifacts, commentThreads, comments, events, users, versions } from '../db/schema'
import { seedLinkShare, seedOAuthGrant, seedVersion } from '../db/seed'
import { MAX_ANCHOR_CHARS, MAX_COMMENT_BODY, MAX_QUOTE, MAX_REQUEST_BYTES } from './comments'
import { type Caller, json, makeWorld } from './comments-kit.test'

const body = { body: 'A whole document comment' }
const listPath = (id: string) => `/api/artifacts/${id}/threads`
const threadPath = (id: string) => `/api/threads/${id}`
const commentPath = (threadId: string, commentId: string) => `${threadPath(threadId)}/comments/${commentId}`

const endpoints = [
  (as: Caller, doc: string) => as.get(listPath(doc)),
  (as: Caller, doc: string) => as.post(listPath(doc), body),
  (as: Caller, _: string, thread: string) => as.post(`${threadPath(thread)}/replies`, body),
  (as: Caller, _: string, thread: string) => as.patch(threadPath(thread), { status: 'resolved' }),
  (as: Caller, _: string, thread: string, comment: string) => as.patch(commentPath(thread, comment), body),
  (as: Caller, _: string, thread: string, comment: string) => as.del(commentPath(thread, comment)),
  (as: Caller, _: string, thread: string, comment: string) =>
    as.put(`${commentPath(thread, comment)}/reactions`, { emoji: '👍' }),
  (as: Caller, _: string, thread: string, comment: string) =>
    as.del(`${commentPath(thread, comment)}/reactions`, { emoji: '👍' }),
] as const

const hidden = [404, 404, 404, 404, 404, 404, 404, 404]
const refused = [401, 401, 401, 401, 401, 401, 401, 401]
const participant = [200, 201, 201, 200, 403, 403, 200, 200]
const agent = [200, 201, 403, 403, 403, 403, 403, 403]
const readOnly = [200, 403, 403, 403, 403, 403, 403, 403]

const matrix = {
  owner: [200, 201, 201, 200, 200, 200, 200, 200],
  editor: participant,
  commenter: participant,
  viewer: hidden,
  admin: hidden,
  orgOwner: hidden,
  member: hidden,
  outsider: hidden,
  removed: hidden,
  guestEditor: participant,
  guestCommenter: participant,
  guestViewer: hidden,
  guestNoShare: hidden,
  keyCommenter: agent,
  keyEditor: agent,
  keyViewer: hidden,
  keyMember: hidden,
  keyReadOnly: readOnly,
  keyRevoked: refused,
  keyExpired: refused,
  oauthCommenter: agent,
  oauthEditor: agent,
  oauthViewer: hidden,
  oauthReadOnly: readOnly,
  oauthRevoked: refused,
} as const

async function open(actor: Caller, doc: string, fields = body) {
  const response = await actor.post(listPath(doc), fields)
  expect(response.status).toBe(201)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return json(response)
}

for (const [who, statuses] of Object.entries(matrix)) {
  test(`every comment endpoint applies the rules to ${who}`, async () => {
    const { as, people, cast } = await makeWorld()
    const caller = as(people[who])
    for (const [index, reach] of endpoints.entries()) {
      const { threadId, openingCommentId } = await open(as(people.owner), cast.doc)
      const response = await reach(caller, cast.doc, threadId, openingCommentId)
      expect(response.status).toBe(statuses[index])
      if (response.status === 404 || response.status === 401) {
        const missing = await reach(caller, 'no-document', 'no-thread', 'no-comment')
        expect(missing.status).toBe(response.status)
        expect(await json(missing)).toEqual(await json(response))
      }
    }
  })
}

test('a public link cannot enter the comment endpoints even with a real link token', async () => {
  const { db, as, people, cast } = await makeWorld()
  const { token } = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
  const { threadId, openingCommentId } = await open(as(people.owner), cast.doc)
  const publicOnly = as(null)
  for (const reach of endpoints) {
    expect((await reach(publicOnly, cast.doc, threadId, openingCommentId)).status).toBe(401)
  }
  const response = await publicOnly.raw(`${listPath(cast.doc)}?token=${token}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(response.status).toBe(401)
  expect(await response.text()).not.toContain(body.body)
})

test('all writes by a commenter leave the artifact and its stored version unchanged', async () => {
  const { as, db, cast, people } = await makeWorld()
  await seedVersion(db, { artifactId: cast.doc })
  const before = await Promise.all([db.select().from(artifacts), db.select().from(versions)])
  const commenter = as(people.commenter)
  const { threadId, openingCommentId } = await open(commenter, cast.doc)
  const base = commentPath(threadId, openingCommentId)
  expect((await commenter.post(`${threadPath(threadId)}/replies`, { body: 'reply' })).status).toBe(201)
  expect((await commenter.patch(threadPath(threadId), { status: 'resolved' })).status).toBe(200)
  expect((await commenter.patch(base, { body: 'edit' })).status).toBe(200)
  expect((await commenter.put(`${base}/reactions`, { emoji: '👍' })).status).toBe(200)
  expect((await commenter.del(`${base}/reactions`, { emoji: '👍' })).status).toBe(200)
  expect((await commenter.del(base)).status).toBe(200)
  expect(await Promise.all([db.select().from(artifacts), db.select().from(versions)])).toEqual(before)
  const list = await json(await commenter.get(listPath(cast.doc)))
  expect(list.eventSeq).toBeNull()
  expect(list.threads[0]).toMatchObject({
    status: 'resolved',
    comments: [{ body: null, deleted: true }, { body: 'reply' }],
  })
})

test('opening / reply / last live comment deletion and reactions preserve thread shape', async () => {
  const { as, db, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const commenter = as(people.commenter)
  const { threadId, openingCommentId } = await open(owner, cast.doc)
  const replyPath = `${threadPath(threadId)}/replies`
  const firstReply = await json(await commenter.post(replyPath, { body: 'keep this one' }))
  const secondReply = await json(await owner.post(replyPath, { body: 'remove this one' }))
  const original = commentPath(threadId, openingCommentId)
  const keep = commentPath(threadId, firstReply.id)
  const remove = commentPath(threadId, secondReply.id)
  expect(await json(await owner.del(remove))).toEqual({ ok: true, removed: 'comment' })
  expect(await json(await owner.del(original))).toEqual({ ok: true, removed: 'body' })
  expect((await owner.patch(original, body)).status).toBe(404)
  expect((await owner.del(original)).status).toBe(404)
  // ほかの人のコメントは、持ち主でも直せない。消すのは、持ち主なら消せる（T2a-8。下の moderation のテスト）が、
  // 持ち主でない人（編集の人）は消せない。
  expect((await owner.patch(keep, body)).status).toBe(403)
  expect((await as(people.editor).del(keep)).status).toBe(403)
  expect(await json(await commenter.del(keep))).toEqual({ ok: true, removed: 'thread' })
  expect(await db.select().from(commentThreads)).toEqual([])
  expect(await db.select().from(comments)).toEqual([])
  const data = JSON.stringify(await db.select().from(events))
  for (const text of [body.body, 'keep this one', 'remove this one']) expect(data).not.toContain(text)
})

test('a comment ID from another thread is indistinguishable from a missing ID', async () => {
  const { as, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const a = await open(owner, cast.doc)
  const b = await open(owner, cast.doc)
  for (const reach of endpoints.slice(4)) {
    const mismatched = await reach(owner, cast.doc, a.threadId, b.openingCommentId)
    const missing = await reach(owner, cast.doc, a.threadId, 'missing')
    expect(mismatched.status).toBe(404)
    expect(await json(mismatched)).toEqual(await json(missing))
  }
})

test('a write made with OAuth stores all four actor columns and the UI name', async () => {
  const { as, cast, db, people } = await makeWorld()
  const oauth = people.oauthCommenter
  if (oauth.via !== 'oauth') throw new Error('fixture must be OAuth')
  const actor = as(oauth)
  const { threadId, openingCommentId, thread } = await open(actor, cast.doc)
  const columns = {
    actorVia: 'oauth',
    actorUserId: oauth.userId,
    actorCredentialId: oauth.credentialId,
    requestedBy: oauth.userId,
  }
  expect((await db.select().from(commentThreads).where(eq(commentThreads.id, threadId)))[0]).toMatchObject(columns)
  expect((await db.select().from(comments).where(eq(comments.id, openingCommentId)))[0]).toMatchObject(columns)
  expect((await db.select().from(events).where(eq(events.artifactId, cast.doc)))[0]).toMatchObject(columns)
  expect(thread.comments[0]).toMatchObject({ authorId: oauth.userId, authorKind: 'agent' })

  const differentGrant = await seedOAuthGrant(db, { userId: oauth.userId })
  const wrong = as({ ...oauth, credentialId: differentGrant })
  expect((await wrong.patch(commentPath(threadId, openingCommentId), body)).status).toBe(403)
  expect((await wrong.del(commentPath(threadId, openingCommentId))).status).toBe(403)
  expect((await actor.patch(commentPath(threadId, openingCommentId), body)).status).toBe(200)
  expect((await as(people.commenter).del(commentPath(threadId, openingCommentId))).status).toBe(200)
})

test('agent replies and resolution require a person to have sent the thread', async () => {
  const { as, cast, db, people } = await makeWorld()
  const { threadId } = await open(as(people.owner), cast.doc)
  const oauth = as(people.oauthCommenter)
  const path = threadPath(threadId)
  expect((await oauth.post(`${path}/replies`, body)).status).toBe(403)
  expect((await oauth.patch(path, { status: 'resolved' })).status).toBe(403)
  await db
    .update(commentThreads)
    .set({ sentToAgentAt: Date.now(), sentToAgentBy: cast.owner })
    .where(eq(commentThreads.id, threadId))
  const reply = await oauth.post(`${path}/replies`, body)
  expect(reply.status).toBe(201)
  expect(
    (
      await db
        .select()
        .from(comments)
        .where(eq(comments.id, (await json(reply)).id))
    )[0],
  ).toMatchObject({
    actorVia: 'oauth',
    actorUserId: cast.commenter,
    requestedBy: cast.owner,
  })
  expect((await oauth.patch(path, { status: 'resolved' })).status).toBe(200)
  expect((await oauth.patch(path, { status: 'open' })).status).toBe(200)
})

test('opaque JSON round-trips; the text, quote, IDs and request bytes have independent limits', async () => {
  const { as, cast, people } = await makeWorld()
  const owner = as(people.owner)
  const path = listPath(cast.doc)
  for (const anchor of [{ foreign: { element: 42 } }, [1, false], 'verbatim', false, 0, null]) {
    const response = await owner.post(path, { body: '  text\t\n\u001f  ', quote: 'a\u202eb', anchor, tabId: 'tab_1' })
    expect(response.status).toBe(201)
    expect((await json(response)).thread).toMatchObject({
      anchor,
      quote: 'ab',
      tabId: 'tab_1',
      comments: [{ body: 'text' }],
    })
  }
  for (const fields of [
    { body: ' ' },
    { body: 'a'.repeat(MAX_COMMENT_BODY + 1) },
    { ...body, quote: 'b'.repeat(MAX_QUOTE + 1) },
    { ...body, anchor: { text: 'x'.repeat(MAX_ANCHOR_CHARS) } },
    { ...body, blockId: '../invalid' },
  ])
    expect((await owner.post(path, fields)).status).toBe(422)
  expect((await owner.post(path, { ...body, ignored: '日'.repeat(MAX_REQUEST_BYTES / 2) })).status).toBe(413)
  expect((await owner.raw(path, { method: 'POST', body: '{' })).status).toBe(422)
})

test('text-only replacement for W2-1 rejects multipart before making a thread or touching storage', async () => {
  const { as, cast, db, people } = await makeWorld()
  const form = new FormData()
  form.set('body', 'audio transcript')
  form.set('audio', new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: 'audio/webm' }), 'comment.webm')
  expect((await as(people.owner).raw(listPath(cast.doc), { method: 'POST', body: form })).status).toBe(422)
  expect(await db.select().from(commentThreads)).toEqual([])
  expect(await db.select().from(events)).toEqual([])
})

test('write rate limit fails closed; the same person has the same key for session and credentials', async () => {
  const { as, cast, db, people, limiter, limited } = await makeWorld()
  const path = listPath(cast.doc)
  limiter.missing = true
  expect((await as(people.commenter).post(path, body)).status).toBe(503)
  limiter.missing = false
  limiter.throws = true
  expect((await as(people.keyCommenter).post(path, body)).status).toBe(503)
  limiter.throws = false
  limiter.success = false
  const response = await as(people.commenter).post(path, body)
  expect(response.status).toBe(429)
  expect(response.headers.get('retry-after')).toBe('60')
  expect(limited).toEqual([`write:${cast.commenter}`, `write:${cast.commenter}`])
  expect(await db.select().from(commentThreads)).toEqual([])
  expect(await db.select().from(events)).toEqual([])
})

test('a person without a display name is never shown by their email, in comments, reactions or events (SPEC 6.1)', async () => {
  const { as, db, cast, people } = await makeWorld()
  // seedCast の人は、表示名が無く、メールだけを持つ。空白だけの名前も、無いとみなす。
  await db.update(users).set({ name: '   ' }).where(eq(users.id, cast.editor))
  const owner = as(people.owner)
  const editor = as(people.editor)
  const { threadId, openingCommentId } = await open(owner, cast.doc)
  const base = commentPath(threadId, openingCommentId)
  expect((await editor.post(`${threadPath(threadId)}/replies`, { body: 'reply' })).status).toBe(201)
  expect((await editor.put(`${base}/reactions`, { emoji: '👍' })).status).toBe(200)
  expect((await editor.patch(threadPath(threadId), { status: 'resolved' })).status).toBe(200)
  const guest = as(people.guestEditor)
  const list = await json(await guest.get(listPath(cast.doc)))
  expect(list.threads[0]).toMatchObject({ createdByName: null, resolvedByName: null })
  expect(list.threads[0].comments.map((c: { author: unknown }) => c.author)).toEqual([null, null])
  expect(list.threads[0].comments[0].reactions).toMatchObject([{ emoji: '👍', count: 1, names: [] }])
  const feed = await json(await guest.get(`/api/artifacts/${cast.doc}/events`))
  expect(feed.events.length).toBeGreaterThan(0)
  for (const body of [list, feed]) expect(JSON.stringify(body)).not.toContain('@example.com')
})
