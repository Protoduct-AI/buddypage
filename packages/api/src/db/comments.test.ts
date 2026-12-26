import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import { actorOf } from './actor'
import {
  addComment,
  commentByIdStmt,
  createThread,
  removeComment,
  listThreads,
  resolveThread,
  threadByIdStmt,
} from './comments'
import { commentThreads, comments, users } from './schema'
import { seedArtifact, seedComment, seedMember, seedOrg, seedThread, seedUser } from './seed'

// コメントの読み書き（db/comments.ts）。Glance の db/comments.test.ts から戻した（T1-7b）。
// 位置（anchor）は、サーバーが中身を見ない JSON になった。Glance の位置の形（文の前後、要素のセレクター）と
// 音声のテストは、止め置きに残してある（止め置きの台帳（T1-7b））。
// 権限は、ここでは確かめない（経路のテストが確かめる）。

const session = (userId: string) => actorOf({ via: 'session', userId, loginProvider: 'access' })
const NO_NAME = { name: null, email: null }

/** 文書1つと、その持ち主。 */
async function bareDoc() {
  const db = makeDb()
  const user = await seedUser(db, { id: 'u1' })
  const org = await seedOrg(db)
  await seedMember(db, org, user, 'owner')
  const doc = await seedArtifact(db, { orgId: org, ownerId: user })
  return { db, user, org, doc }
}

const getThread = async (db: ReturnType<typeof makeDb>, id: string) => (await threadByIdStmt(db, id))[0] ?? null
const getComment = async (db: ReturnType<typeof makeDb>, id: string) => (await commentByIdStmt(db, id))[0] ?? null

describe('createThread — stores the position without reading it', () => {
  test('create-thread-stores-anchor: no anchor → a whole-document thread; the quote is kept as given', async () => {
    const { db, user, doc } = await bareDoc()
    const whole = await createThread(db, { artifactId: doc, actor: session(user), author: NO_NAME, body: 'general' })
    const quoted = await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'on a phrase',
      quote: 'ｈｅｌｌｏ  world',
    })
    expect((await getThread(db, whole.threadId))?.anchor).toBeNull()
    expect((await getThread(db, whole.threadId))?.quote).toBeNull()
    // 写しは、受け取ったまま（サーバーは、文字を畳んだり詰めたりしない）。
    expect((await getThread(db, quoted.threadId))?.quote).toBe('ｈｅｌｌｏ  world')
  })

  test('create-thread-stores-opaque-anchor: any JSON value comes back exactly as it went in', async () => {
    const { db, user, doc } = await bareDoc()
    const anchor = {
      kind: 'made-up-by-the-client',
      range: { from: 3, to: 9 },
      path: ['a', 1, null, true],
      selector: '<img src=x onerror=alert(1)>',
      nested: { deeper: { v: 2 } },
    }
    const { threadId } = await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'pinned',
      anchor,
    })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.id).toBe(threadId)
    expect(thread.anchor).toEqual(anchor)
  })

  test('create-thread-stores-tab-block-quote: the tab, the block and the quote round-trip', async () => {
    const { db, user, doc } = await bareDoc()
    await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'here',
      tabId: 'tab-1',
      blockId: 'blk_9',
      quote: 'the quick brown fox',
    })
    const [thread] = await listThreads(db, doc, null)
    expect(thread).toMatchObject({ tabId: 'tab-1', blockId: 'blk_9', quote: 'the quick brown fox', anchor: null })
  })

  test('create-thread-anchor-optional: omitted and explicit null both store null', async () => {
    const { db, user, doc } = await bareDoc()
    const a = await createThread(db, { artifactId: doc, actor: session(user), author: NO_NAME, body: 'a' })
    const b = await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'b',
      anchor: null,
    })
    for (const id of [a.threadId, b.threadId]) {
      expect(await getThread(db, id)).toMatchObject({ anchor: null, tabId: null, blockId: null, quote: null })
    }
  })

  test('createThread returns the rows it wrote, and the opening comment belongs to the thread', async () => {
    const { db, user, doc } = await bareDoc()
    const out = await createThread(db, { artifactId: doc, actor: session(user), author: NO_NAME, body: 'opening' })
    expect(await getThread(db, out.threadId)).toEqual(out.thread)
    expect(await getComment(db, out.openingCommentId)).toEqual(out.comment)
    expect(out.comment.threadId).toBe(out.threadId)
  })
})

describe('addComment — flat replies', () => {
  test('reply-appends-flat-row-same-thread: reply lands on the same thread, after the opener', async () => {
    const { db, user, doc } = await bareDoc()
    const { thread } = await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'opening',
    })
    await addComment(db, { thread, actor: session(user), author: NO_NAME, body: 'a reply' })
    const [view] = await listThreads(db, doc, null)
    expect(view.comments.map((c) => c.body)).toEqual(['opening', 'a reply'])
  })
})

describe('listThreads — ordering + soft-delete shape', () => {
  test('list-threads-returns-ordered-comments: comments come back in createdAt order', async () => {
    const { db, user, doc } = await bareDoc()
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: user })
    await seedComment(db, { threadId, actorUserId: user, body: 'first', createdAt: 1000 })
    await seedComment(db, { threadId, actorUserId: user, body: 'third', createdAt: 3000 })
    await seedComment(db, { threadId, actorUserId: user, body: 'second', createdAt: 2000 })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments.map((c) => c.body)).toEqual(['first', 'second', 'third'])
  })

  test('same-millisecond-comments-stay-chronological: identical createdAt orders by insertion, not random id', async () => {
    const { db, user, doc } = await bareDoc()
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: user })
    for (const body of ['one', 'two', 'three'])
      await seedComment(db, { threadId, actorUserId: user, body, createdAt: 5000 })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments.map((c) => c.body)).toEqual(['one', 'two', 'three'])
  })

  test('soft-delete-keeps-thread-shape: deleted comment row stays, body redacted', async () => {
    const { db, user, doc } = await bareDoc()
    const { thread, comment: opening } = await createThread(db, {
      artifactId: doc,
      actor: session(user),
      author: NO_NAME,
      body: 'delete me',
    })
    await addComment(db, { thread, actor: session(user), author: NO_NAME, body: 'keep me' })
    expect(await removeComment(db, thread, opening.id, session(user))).toBe('body')
    const [view] = await listThreads(db, doc, null)
    expect(view.comments).toHaveLength(2)
    const deleted = view.comments.find((c) => c.id === opening.id)
    expect(deleted?.deleted).toBe(true)
    expect(deleted?.body).toBeNull()
    // 行にも、消した文は残っていない。
    expect((await getComment(db, opening.id))?.body).toBe('')
  })
})

describe('listThreads — the whole document', () => {
  test('list-mixed-tabs: every thread, in the order it was made — the tab does not group them', async () => {
    const { db, user, doc } = await bareDoc()
    await seedThread(db, { id: 'tb1', artifactId: doc, actorUserId: user, tabId: 'b' })
    await seedThread(db, { id: 'ta1', artifactId: doc, actorUserId: user, tabId: 'a' })
    await seedThread(db, { id: 'tb2', artifactId: doc, actorUserId: user, tabId: 'b' })
    await db.update(commentThreads).set({ createdAt: 9000 }).where(eq(commentThreads.id, 'ta1'))
    await db.update(commentThreads).set({ createdAt: 2000 }).where(eq(commentThreads.id, 'tb1'))
    await db.update(commentThreads).set({ createdAt: 1000 }).where(eq(commentThreads.id, 'tb2'))
    const threads = await listThreads(db, doc, null)
    expect(threads.map((t) => t.id)).toEqual(['tb2', 'tb1', 'ta1'])
    expect(threads.map((t) => t.tabId)).toEqual(['b', 'b', 'a'])
  })

  test('list-keeps-comments-for-missing-block: a thread whose block is gone still lists', async () => {
    const { db, user, doc } = await bareDoc()
    const ghost = await seedThread(db, {
      artifactId: doc,
      actorUserId: user,
      blockId: 'block-that-was-deleted',
      quote: 'ghost quote',
    })
    await seedComment(db, { threadId: ghost, actorUserId: user, body: 'survives' })
    const threads = await listThreads(db, doc, null)
    const t = threads.find((x) => x.blockId === 'block-that-was-deleted')
    expect(t?.quote).toBe('ghost quote')
    expect(t?.comments.map((c) => c.body)).toEqual(['survives'])
  })
})

describe('author legibility — display name resolution', () => {
  test('author-name-preferred-over-email: comment.author is the user name', async () => {
    const { db, doc, org } = await bareDoc()
    const author = await seedUser(db, { id: 'au1', name: 'Ada Lovelace', email: 'ada@example.com' })
    await seedMember(db, org, author)
    await createThread(db, { artifactId: doc, actor: session(author), author: NO_NAME, body: 'hi' })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments[0].author).toBe('Ada Lovelace')
  })

  test('author-never-the-email: name null → author is null, not the email (SPEC 6.1)', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'au2', name: null, email: 'noname@example.com' })
    await createThread(db, { artifactId: doc, actor: session(author), author: NO_NAME, body: 'hi' })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments[0].author).toBeNull()
  })

  // Glance: 「書いた人の ID が空のコメントは、名前が null」。新しい表では、書いた人の無いコメントは作れない
  // （「だれがしたか」の CHECK）。だから、作れないことを確かめる。名前もメールも無い人は null。
  test('author-null-when-id-null: a comment cannot be stored without an author; a nameless author reads as null', async () => {
    const { db, user, doc } = await bareDoc()
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: user })
    await expect(
      (async () => db.insert(comments).values({ threadId, body: 'anon', actorVia: 'session', actorUserId: null }))(),
    ).rejects.toThrow(/CHECK constraint failed: comments_actor_user_chk/)
    await expect(
      (async () => db.insert(comments).values({ threadId, body: 'by the server', actorVia: 'system' }))(),
    ).rejects.toThrow(/CHECK constraint failed: comments_actor_not_system_chk/)
    const nameless = await seedUser(db, { id: 'nobody', name: null, email: null })
    await seedComment(db, { threadId, actorUserId: nameless, body: 'who' })
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments[0].author).toBeNull()
    expect(thread.comments[0].authorId).toBe('nobody')
  })

  // Glance: 「書いた人を消すと、名前が null」。新しい表では、利用者は消さない（無効にする）。コメントを書いた人の
  // 行は消せず（外部キー）、無効にしても、名前は残る。
  test('author-kept-after-user-deactivated: an author cannot be deleted, and a deactivated one keeps the name', async () => {
    const { db, user, doc } = await bareDoc()
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: user })
    const author = await seedUser(db, { id: 'leaver', name: 'Leaver', email: 'leaver@example.com' })
    await seedComment(db, { threadId, actorUserId: author, body: 'still here' })
    await expect((async () => db.delete(users).where(eq(users.id, author)))()).rejects.toThrow(/FOREIGN KEY/)
    await db.update(users).set({ isActive: false, deactivatedAt: Date.now() }).where(eq(users.id, author))
    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments[0].author).toBe('Leaver')
    expect(thread.comments[0].body).toBe('still here')
  })

  test('author-retained-on-soft-delete: deleted comment redacts body but keeps author', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'au3', name: 'Grace Hopper', email: 'grace@example.com' })
    const { thread, comment: opening } = await createThread(db, {
      artifactId: doc,
      actor: session(author),
      author: NO_NAME,
      body: 'delete me',
    })
    await addComment(db, { thread, actor: session(author), author: NO_NAME, body: 'keep' })
    expect(await removeComment(db, thread, opening.id, session(author))).toBe('body')
    const [view] = await listThreads(db, doc, null)
    const del = view.comments.find((c) => c.id === opening.id)
    expect(del?.body).toBeNull()
    expect(del?.author).toBe('Grace Hopper')
  })

  test('thread-createdBy-resolvedBy-names: both actors resolve, raw ids retained', async () => {
    const { db, doc } = await bareDoc()
    const creator = await seedUser(db, { id: 'creator1', name: 'Creator One', email: 'c1@example.com' })
    const resolver = await seedUser(db, { id: 'resolver1', name: null, email: 'resolver@example.com' })
    const { thread } = await createThread(db, { artifactId: doc, actor: session(creator), author: NO_NAME, body: 'hi' })
    await resolveThread(db, thread, session(resolver), NO_NAME)
    const [view] = await listThreads(db, doc, null)
    expect(view.createdByName).toBe('Creator One')
    expect(view.resolvedByName).toBeNull() // 名前が無ければ null。メールは出さない
    expect(view.createdBy).toBe('creator1')
    expect(view.resolvedBy).toBe('resolver1')
    expect(view.status).toBe('resolved')
  })
})

describe('who wrote it — a person or an agent', () => {
  test('a comment written through an API key or OAuth reads as an agent, with the issuing person as the author', async () => {
    const { db, user, doc } = await bareDoc()
    await db.update(users).set({ name: 'Key Owner' }).where(eq(users.id, user))
    const { thread } = await createThread(db, {
      artifactId: doc,
      actor: actorOf({ via: 'api_key', userId: user, scopes: ['artifacts:write'], credentialId: 'key-1' }),
      author: NO_NAME,
      body: 'from a script',
    })
    await addComment(db, {
      thread,
      actor: actorOf({
        via: 'oauth',
        userId: user,
        scopes: ['artifacts:write'],
        credentialId: 'grant-1',
        clientId: 'c',
      }),
      author: NO_NAME,
      body: 'from an agent',
    })
    await addComment(db, { thread, actor: session(user), author: NO_NAME, body: 'from a person' })
    const [view] = await listThreads(db, doc, null)
    expect(view.createdByKind).toBe('agent')
    expect(view.comments.map((c) => [c.authorKind, c.author, c.authorId])).toEqual([
      ['agent', 'Key Owner', user],
      ['agent', 'Key Owner', user],
      ['person', 'Key Owner', user],
    ])
    // 鍵・許可の ID は、外に出る形に入っていない。
    expect(JSON.stringify(view)).not.toContain('key-1')
    expect(JSON.stringify(view)).not.toContain('grant-1')
  })
})
