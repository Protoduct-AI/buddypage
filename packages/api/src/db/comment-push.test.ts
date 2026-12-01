import { describe, expect, test } from 'bun:test'
import { asc, eq } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import { actorOf } from './actor'
import {
  COMMENT_EVENT,
  addComment,
  appendEvent,
  appendEventStatement,
  buildCommentView,
  buildThreadCreatedView,
  commentByIdStmt,
  createThread,
  editComment,
  removeComment,
  listThreads,
  reopenThread,
  resolveThread,
  threadByIdStmt,
} from './comments'
import { events } from './schema'
import { seedArtifact, seedComment, seedMember, seedOrg, seedThread, seedUser } from './seed'

// 出来事の中身（payload）を作る関数と、出来事を足す文（T1-7b）。
// 前半は、Glance の db/comment-push.test.ts から戻した: 出来事の中身は、一覧と同じ組み立てで作る
// （流れてきたものと、読み直したものが食い違わない）。見る人ごとに変わるものは入れない。
// 後半は、新しく足した: 連番、同時に足す、直した・消した本文を出来事に残さない。

const session = (userId: string) => actorOf({ via: 'session', userId, loginProvider: 'access' })

async function bareDoc() {
  const db = makeDb()
  const owner = await seedUser(db, { id: 'owner' })
  const org = await seedOrg(db)
  await seedMember(db, org, owner, 'owner')
  const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
  return { db, owner, org, doc }
}

/** どの深さにあるキーも全部。「このキーは、どこにも無い」を言うため。 */
function keysDeep(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) keysDeep(v, out)
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k)
      keysDeep(v, out)
    }
  }
  return out
}

const eventsOf = (db: ReturnType<typeof makeDb>, artifactId: string) =>
  db.select().from(events).where(eq(events.artifactId, artifactId)).orderBy(asc(events.seq))

describe('buildThreadCreatedView — a just-created thread, via the SAME assembler the list uses', () => {
  test('returns the exact ThreadView shape, reactions: []', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'author1', name: 'Author One', email: 'author1@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: author })
    const commentId = await seedComment(db, { threadId, actorUserId: author, body: 'opening comment' })
    const thread = (await threadByIdStmt(db, threadId))[0]
    const comment = (await commentByIdStmt(db, commentId))[0]

    const view = buildThreadCreatedView(
      {
        thread,
        creatorName: 'Author One',
        creatorEmail: 'author1@example.com',
        resolverName: null,
        resolverEmail: null,
      },
      { comment, authorName: 'Author One', authorEmail: 'author1@example.com' },
    )

    expect(view).toEqual({
      id: threadId,
      artifactId: doc,
      anchor: null,
      tabId: null,
      blockId: null,
      quote: null,
      status: 'open',
      resolvedBy: null,
      resolvedByName: null,
      resolvedAt: null,
      createdBy: author,
      createdByName: 'Author One',
      createdByKind: 'person',
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      sentToAgent: null,
      comments: [
        {
          id: commentId,
          authorId: author,
          author: 'Author One',
          authorDeleted: false,
          authorKind: 'person',
          body: 'opening comment',
          deleted: false,
          reactions: [],
          createdAt: comment.createdAt,
          editedAt: null,
          requestedBy: null,
          requestedByName: null,
          agentName: null,
        },
      ],
    })
  })

  test('author display name fallback: null name -> null (never the email), same as the list join', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'noname1', name: null, email: 'noname1@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: author })
    const commentId = await seedComment(db, { threadId, actorUserId: author, body: 'hi' })
    const thread = (await threadByIdStmt(db, threadId))[0]
    const comment = (await commentByIdStmt(db, commentId))[0]

    const view = buildThreadCreatedView(
      { thread, creatorName: null, creatorEmail: 'noname1@example.com', resolverName: null, resolverEmail: null },
      { comment, authorName: null, authorEmail: 'noname1@example.com' },
    )

    expect(view.createdByName).toBeNull()
    expect(view.comments[0].author).toBeNull()
    expect(JSON.stringify(view)).not.toContain('@example.com')
  })
})

describe('buildCommentView — a reply, via the SAME per-row mapping the list uses (C6)', () => {
  test('C6: { threadId, comment } with reactions: []', async () => {
    const { db, owner, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'author2', name: 'Author Two', email: 'author2@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: owner })
    const commentId = await seedComment(db, { threadId, actorUserId: author, body: 'a reply' })
    const comment = (await commentByIdStmt(db, commentId))[0]

    const payload = buildCommentView(threadId, {
      comment,
      authorName: 'Author Two',
      authorEmail: 'author2@example.com',
    })

    expect(payload).toEqual({
      threadId,
      comment: {
        id: commentId,
        authorId: author,
        author: 'Author Two',
        authorDeleted: false,
        authorKind: 'person',
        body: 'a reply',
        deleted: false,
        reactions: [],
        createdAt: comment.createdAt,
        editedAt: null,
        requestedBy: null,
        requestedByName: null,
        agentName: null,
      },
    })
  })

  test('author display name fallback: null name -> null (never the email), same as the list join', async () => {
    const { db, owner, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'noname2', name: null, email: 'noname2@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: owner })
    const commentId = await seedComment(db, { threadId, actorUserId: author, body: 'hi' })
    const comment = (await commentByIdStmt(db, commentId))[0]

    const payload = buildCommentView(threadId, { comment, authorName: null, authorEmail: 'noname2@example.com' })
    expect(payload.comment.author).toBeNull()
    expect(JSON.stringify(payload)).not.toContain('@example.com')
  })
})

describe('C7 — no built payload carries a reactor id or a true `mine`, provable on the wire', () => {
  test('thread.created payload: deep scan finds no `mine` key and no `userId` key anywhere', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'author3', name: 'Author Three', email: 'author3@example.com' })
    const out = await createThread(db, {
      artifactId: doc,
      actor: session(author),
      author: { name: 'Author Three', email: 'author3@example.com' },
      body: 'hi',
    })
    const [event] = await eventsOf(db, doc)
    expect(event.type).toBe(COMMENT_EVENT.threadCreated)
    expect(event.payload).toEqual({ thread: out.view })
    const keys = keysDeep(event.payload)
    expect(keys).not.toContain('mine')
    expect(keys).not.toContain('userId')
    expect(JSON.stringify(event.payload)).not.toContain('"mine"')
  })

  test('comment.created payload: deep scan finds no `mine` key and no `userId` key anywhere', async () => {
    const { db, owner, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'author4', name: 'Author Four', email: 'author4@example.com' })
    const { thread } = await createThread(db, {
      artifactId: doc,
      actor: session(owner),
      author: { name: null, email: null },
      body: 'o',
    })
    const added = await addComment(db, {
      thread,
      actor: session(author),
      author: { name: 'Author Four', email: 'author4@example.com' },
      body: 'a reply',
    })
    const [, event] = await eventsOf(db, doc)
    expect(event.type).toBe(COMMENT_EVENT.commentCreated)
    expect(event.payload).toEqual({ threadId: thread.id, comment: added.view })
    const keys = keysDeep(event.payload)
    expect(keys).not.toContain('mine')
    expect(keys).not.toContain('userId')
    expect(JSON.stringify(event.payload)).not.toContain('"mine"')
  })
})

describe('events — what a write leaves behind', () => {
  test('the payload of thread.created and comment.created equals what the list returns afterwards', async () => {
    const { db, doc } = await bareDoc()
    const ada = await seedUser(db, { id: 'ada', name: 'Ada', email: 'ada@example.com' })
    const { thread } = await createThread(db, {
      artifactId: doc,
      actor: session(ada),
      author: { name: 'Ada', email: 'ada@example.com' },
      body: 'opening',
      anchor: { any: ['shape', 1] },
      tabId: 't1',
      blockId: 'b1',
      quote: 'quoted',
    })
    const afterCreate = await listThreads(db, doc, null)
    const [created] = await eventsOf(db, doc)
    expect(created.payload).toEqual({ thread: afterCreate[0] })

    await addComment(db, {
      thread,
      actor: session(ada),
      author: { name: 'Ada', email: 'ada@example.com' },
      body: 'reply',
    })
    const afterReply = await listThreads(db, doc, null)
    const [, replied] = await eventsOf(db, doc)
    expect(replied.payload).toEqual({ threadId: thread.id, comment: afterReply[0].comments[1] })
  })

  test('each kind of write appends exactly one event, numbered 1, 2, 3 … with the actor on it', async () => {
    const { db, owner, doc } = await bareDoc()
    const nobody = { name: null, email: null }
    const agent = actorOf({
      via: 'oauth',
      userId: owner,
      scopes: ['artifacts:write'],
      credentialId: 'grant-1',
      clientId: 'c1',
    })
    const { thread, comment: opening } = await createThread(db, {
      artifactId: doc,
      actor: session(owner),
      author: nobody,
      body: 'o',
    })
    const { comment: reply } = await addComment(db, { thread, actor: agent, author: nobody, body: 'r' })
    const { comment: finalReply } = await addComment(db, { thread, actor: agent, author: nobody, body: 'last' })
    await editComment(db, { thread, comment: opening, body: 'o2', actor: session(owner), author: nobody })
    await resolveThread(db, thread, session(owner), nobody)
    await reopenThread(db, thread, session(owner))
    expect(await removeComment(db, thread, reply.id, agent)).toBe('comment')
    expect(await removeComment(db, thread, opening.id, session(owner))).toBe('body')
    expect(await removeComment(db, thread, finalReply.id, agent)).toBe('thread')

    const rows = await eventsOf(db, doc)
    expect(rows.map((e) => [e.seq, e.type])).toEqual([
      [1, 'thread.created'],
      [2, 'comment.created'],
      [3, 'comment.created'],
      [4, 'comment.edited'],
      [5, 'thread.resolved'],
      [6, 'thread.reopened'],
      [7, 'comment.deleted'],
      [8, 'comment.deleted'],
      [9, 'thread.deleted'],
    ])
    expect(rows[1]).toMatchObject({
      actorVia: 'oauth',
      actorUserId: owner,
      actorCredentialId: 'grant-1',
      requestedBy: owner,
    })
    expect(rows[0]).toMatchObject({
      actorVia: 'session',
      actorUserId: owner,
      actorCredentialId: null,
      requestedBy: null,
    })
    expect(rows[4].payload).toMatchObject({ threadId: thread.id, status: 'resolved', resolvedBy: owner })
    expect(rows[5].payload).toEqual({
      threadId: thread.id,
      status: 'open',
      resolvedBy: null,
      resolvedByName: null,
      resolvedAt: null,
    })
    expect(rows[6].payload).toEqual({ threadId: thread.id, commentId: reply.id, tombstone: false })
    expect(rows[7].payload).toEqual({ threadId: thread.id, commentId: opening.id, tombstone: true })
    expect(rows[8].payload).toEqual({ threadId: thread.id })
    // 時刻は、D1 の時計で入る（いまの時刻のミリ秒）。
    for (const e of rows) expect(Math.abs(e.createdAt - Date.now())).toBeLessThan(60_000)
  })

  test('numbers are per document: two documents each count from 1', async () => {
    const { db, owner, org, doc } = await bareDoc()
    const other = await seedArtifact(db, { orgId: org, ownerId: owner })
    const nobody = { name: null, email: null }
    await createThread(db, { artifactId: doc, actor: session(owner), author: nobody, body: 'a' })
    await createThread(db, { artifactId: other, actor: session(owner), author: nobody, body: 'b' })
    await createThread(db, { artifactId: doc, actor: session(owner), author: nobody, body: 'c' })
    expect((await eventsOf(db, doc)).map((e) => e.seq)).toEqual([1, 2])
    expect((await eventsOf(db, other)).map((e) => e.seq)).toEqual([1])
  })

  test('50 writers at once: numbers 1..50, no gap, no clash, one event per write', async () => {
    const { db, owner, doc } = await bareDoc()
    const nobody = { name: null, email: null }
    const { thread } = await createThread(db, { artifactId: doc, actor: session(owner), author: nobody, body: 'o' })
    const results = await Promise.allSettled(
      Array.from({ length: 49 }, (_, i) =>
        i % 2 === 0
          ? addComment(db, { thread, actor: session(owner), author: nobody, body: `r${i}` })
          : appendEvent(db, { artifactId: doc, type: 'test.other', payload: { i }, actor: session(owner) }),
      ),
    )
    expect(results.filter((r) => r.status === 'rejected')).toEqual([])
    const rows = await eventsOf(db, doc)
    expect(rows.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
  })

  test('appendEventStatement is lazy: it runs only inside the batch it is put in', async () => {
    const { db, owner, doc } = await bareDoc()
    const stmt = appendEventStatement(db, { artifactId: doc, type: 'test.lazy', payload: {}, actor: session(owner) })
    expect(await eventsOf(db, doc)).toHaveLength(0)
    await db.batch([stmt])
    expect((await eventsOf(db, doc)).map((e) => [e.seq, e.type])).toEqual([[1, 'test.lazy']])
  })

  test('a payload with quotes, newlines and non-ASCII text is stored and read back unchanged', async () => {
    const { db, owner, doc } = await bareDoc()
    const payload = { text: 'He said "hi"\n\tそして   ' + "'; DROP TABLE events; --", n: [1, null, true] }
    await appendEvent(db, { artifactId: doc, type: 'test.payload', payload, actor: session(owner) })
    expect((await eventsOf(db, doc))[0].payload).toEqual(payload)
  })
})

describe('events — a body that was edited away or deleted does not stay in the log', () => {
  const SECRET = 'SECRET-pasted-by-mistake'

  test('edit: the old body is gone from every earlier event; the newest event has the new body', async () => {
    const { db, owner, doc } = await bareDoc()
    const nobody = { name: null, email: null }
    const { thread, comment: opening } = await createThread(db, {
      artifactId: doc,
      actor: session(owner),
      author: nobody,
      body: SECRET,
    })
    const { comment: reply } = await addComment(db, {
      thread,
      actor: session(owner),
      author: nobody,
      body: `${SECRET} again`,
    })
    await editComment(db, { thread, comment: opening, body: 'clean opening', actor: session(owner), author: nobody })
    await editComment(db, { thread, comment: reply, body: `${SECRET} still`, actor: session(owner), author: nobody })
    const replyNow = (await commentByIdStmt(db, reply.id))[0]
    await editComment(db, { thread, comment: replyNow, body: 'clean reply', actor: session(owner), author: nobody })

    const rows = await eventsOf(db, doc)
    expect(JSON.stringify(rows.map((e) => e.payload))).not.toContain('SECRET')
    expect(rows.map((e) => e.type)).toEqual([
      'thread.created',
      'comment.created',
      'comment.edited',
      'comment.edited',
      'comment.edited',
    ])
    expect(rows[0].payload).toMatchObject({
      thread: { id: thread.id, comments: [{ id: opening.id, body: null, redacted: true }] },
    })
    expect(rows[1].payload).toMatchObject({ comment: { id: reply.id, body: null, redacted: true } })
    expect(rows[2].payload).toMatchObject({ comment: { id: opening.id, body: 'clean opening' } })
    expect(rows[3].payload).toMatchObject({ comment: { id: reply.id, body: null, redacted: true } })
    expect(rows[4].payload).toMatchObject({ comment: { id: reply.id, body: 'clean reply' } })
    // 連番は変わらない（本文を空にしても、行は消えない）。
    expect(rows.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
  })

  test('delete (a reply, the opening comment, the whole thread): the body is gone from the log each time', async () => {
    const { db, owner, doc } = await bareDoc()
    const nobody = { name: null, email: null }
    const make = () =>
      createThread(db, {
        artifactId: doc,
        actor: session(owner),
        author: nobody,
        body: `${SECRET} opening`,
        quote: `${SECRET} quote`,
      })

    const a = await make()
    const { comment: replyA } = await addComment(db, {
      thread: a.thread,
      actor: session(owner),
      author: nobody,
      body: `${SECRET} reply`,
    })
    expect(await removeComment(db, a.thread, replyA.id, session(owner))).toBe('comment')
    const afterReplyDelete = JSON.stringify((await eventsOf(db, doc)).map((e) => e.payload))
    expect(afterReplyDelete).not.toContain(`${SECRET} reply`)
    expect(afterReplyDelete).toContain(`${SECRET} opening`) // 消していないコメントは、そのまま

    await addComment(db, { thread: a.thread, actor: session(owner), author: nobody, body: 'kept reply' })
    expect(await removeComment(db, a.thread, a.comment.id, session(owner))).toBe('body')
    const afterOpeningDelete = JSON.stringify((await eventsOf(db, doc)).map((e) => e.payload))
    expect(afterOpeningDelete).not.toContain(`${SECRET} opening`)
    expect(afterOpeningDelete).toContain('kept reply')

    const b = await make()
    const { comment: replyB } = await addComment(db, {
      thread: b.thread,
      actor: session(owner),
      author: nobody,
      body: `${SECRET} b-reply`,
    })
    expect(await removeComment(db, b.thread, b.comment.id, session(owner))).toBe('body')
    expect(await removeComment(db, b.thread, replyB.id, session(owner))).toBe('thread')
    const rows = await eventsOf(db, doc)
    const all = JSON.stringify(rows.map((e) => e.payload))
    expect(all).not.toContain(`${SECRET} b-reply`)
    expect(all).not.toContain(`${SECRET} opening`)
    // スレッドを丸ごと消したら、文の写しも出来事から消える。残っているスレッドの写しは、そのまま。
    const quotes = rows
      .filter((e) => e.type === 'thread.created')
      .map((e) => (e.payload as { thread: { quote: unknown } }).thread.quote)
    expect(quotes).toEqual([`${SECRET} quote`, null])
    // ほかの文書の出来事には触らない。
    expect(rows.map((e) => e.seq)).toEqual(rows.map((_, i) => i + 1))
  })

  test('redaction stays inside the document: another document’s events are not touched', async () => {
    const { db, owner, org, doc } = await bareDoc()
    const other = await seedArtifact(db, { orgId: org, ownerId: owner })
    const nobody = { name: null, email: null }
    const mine = await createThread(db, { artifactId: doc, actor: session(owner), author: nobody, body: 'mine' })
    await createThread(db, { artifactId: other, actor: session(owner), author: nobody, body: 'theirs' })
    // 別の文書の出来事に、同じコメントの ID を持つ中身を、わざと入れておく。
    await appendEvent(db, {
      artifactId: other,
      type: COMMENT_EVENT.commentCreated,
      payload: { threadId: mine.thread.id, comment: { id: mine.comment.id, body: 'untouched' } },
      actor: session(owner),
    })
    expect(await removeComment(db, mine.thread, mine.comment.id, session(owner))).toBe('thread')
    const theirs = await eventsOf(db, other)
    expect(JSON.stringify(theirs.map((e) => e.payload))).toContain('theirs')
    expect(JSON.stringify(theirs.map((e) => e.payload))).toContain('untouched')
  })
})
