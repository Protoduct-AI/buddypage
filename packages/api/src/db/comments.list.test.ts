import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import { actorOf } from './actor'
import { listThreads, resolveThread } from './comments'
import { commentReactions, commentThreads, users } from './schema'
import { seedArtifact, seedComment, seedMember, seedOrg, seedThread, seedUser } from './seed'

// 一覧の形と、D1 への問い合わせの数（Glance の db/comments.list.test.ts から戻した。T1-7b）。
// 一覧は、文3つ（スレッド、コメント、反応）の batch 1つ。ID の並びを渡す文が無いので、スレッドや人が
// 何個でも、D1 の「1つの文に値は100個まで」に当たらない。

const session = (userId: string) => actorOf({ via: 'session', userId, loginProvider: 'access' })

async function bareDoc() {
  const db = makeDb()
  const owner = await seedUser(db, { id: 'owner' })
  const org = await seedOrg(db)
  await seedMember(db, org, owner, 'owner')
  const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
  return { db, owner, org, doc }
}

describe('T8.3 pins — people who left, isolation between documents, empty threads', () => {
  // Glance: 「利用者の行を消すと、名前が null」。新しい表では、利用者は消さず、無効にする。
  // コメント・スレッド・解決にした人の行は、外部キーが守る（消せない）。無効にした人の名前は、残る。
  test('comment author DEACTIVATED → the row cannot be deleted, author and body are kept', async () => {
    const { db, owner, doc } = await bareDoc()
    const gone = await seedUser(db, { id: 'gone-author', name: 'Gone', email: 'gone@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: owner })
    await seedComment(db, { threadId, actorUserId: gone, body: 'left behind' })
    await expect((async () => db.delete(users).where(eq(users.id, gone)))()).rejects.toThrow(/FOREIGN KEY/)
    await db.update(users).set({ isActive: false, deactivatedAt: 1 }).where(eq(users.id, gone))

    const [thread] = await listThreads(db, doc, null)
    expect(thread.comments[0].author).toBe('Gone')
    expect(thread.comments[0].body).toBe('left behind')
  })

  test('thread CREATOR deactivated, resolver active → both names still resolve; the creator cannot be deleted', async () => {
    const { db, doc } = await bareDoc()
    const creator = await seedUser(db, { id: 'dead-creator', name: 'Dead Creator', email: 'dc@example.com' })
    const resolver = await seedUser(db, { id: 'live-resolver', name: 'Live Resolver', email: 'lr@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: creator })
    await resolveThread(db, { id: threadId, artifactId: doc }, session(resolver), { name: null, email: null })
    await expect((async () => db.delete(users).where(eq(users.id, creator)))()).rejects.toThrow(/FOREIGN KEY/)
    await db.update(users).set({ isActive: false, deactivatedAt: 1 }).where(eq(users.id, creator))

    const [thread] = await listThreads(db, doc, null)
    expect(thread.createdByName).toBe('Dead Creator')
    expect(thread.resolvedByName).toBe('Live Resolver')
  })

  test('thread RESOLVER deactivated, creator active → both names still resolve; the resolver cannot be deleted', async () => {
    const { db, doc } = await bareDoc()
    const creator = await seedUser(db, { id: 'live-creator', name: 'Live Creator', email: 'lc@example.com' })
    const resolver = await seedUser(db, { id: 'dead-resolver', name: 'Dead Resolver', email: 'dr@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: creator })
    await resolveThread(db, { id: threadId, artifactId: doc }, session(resolver), { name: null, email: null })
    await expect((async () => db.delete(users).where(eq(users.id, resolver)))()).rejects.toThrow(/FOREIGN KEY/)
    await db.update(users).set({ isActive: false, deactivatedAt: 1 }).where(eq(users.id, resolver))

    const [thread] = await listThreads(db, doc, null)
    expect(thread.resolvedByName).toBe('Dead Resolver')
    expect(thread.createdByName).toBe('Live Creator')
  })

  test('two documents with the SAME tab and block ids → no bleed in either list', async () => {
    const { db, owner, org, doc: docA } = await bareDoc()
    const docB = await seedArtifact(db, { orgId: org, ownerId: owner })
    const tA = await seedThread(db, { id: 'th-a', artifactId: docA, actorUserId: owner, tabId: 't', blockId: 'b' })
    const tB = await seedThread(db, { id: 'th-b', artifactId: docB, actorUserId: owner, tabId: 't', blockId: 'b' })
    const cA = await seedComment(db, { threadId: tA, actorUserId: owner, body: 'on A' })
    const cB = await seedComment(db, { threadId: tB, actorUserId: owner, body: 'on B' })
    await db.insert(commentReactions).values({ commentId: cA, userId: owner, emoji: '🅰️' })
    await db.insert(commentReactions).values({ commentId: cB, userId: owner, emoji: '🅱️' })

    const a = await listThreads(db, docA, owner)
    expect(a.map((t) => t.id)).toEqual(['th-a'])
    expect(a[0].comments.map((c) => c.body)).toEqual(['on A'])
    expect(a[0].comments[0].reactions.map((r) => r.emoji)).toEqual(['🅰️'])
    const b = await listThreads(db, docB, owner)
    expect(b.map((t) => t.id)).toEqual(['th-b'])
    expect(b[0].comments.map((c) => c.body)).toEqual(['on B'])
    expect(b[0].comments[0].reactions.map((r) => r.emoji)).toEqual(['🅱️'])
  })

  test('an EMPTY thread beside a populated one → both present, empty carries comments: []', async () => {
    const { db, owner, doc } = await bareDoc()
    await seedThread(db, { id: 'th-full', artifactId: doc, actorUserId: owner })
    await seedThread(db, { id: 'th-empty', artifactId: doc, actorUserId: owner })
    await seedComment(db, { threadId: 'th-full', actorUserId: owner, body: 'hello' })

    const threads = await listThreads(db, doc, null)
    expect(threads.map((t) => t.id)).toEqual(['th-full', 'th-empty'])
    expect(threads.find((t) => t.id === 'th-empty')?.comments).toEqual([])
    expect(threads.find((t) => t.id === 'th-full')?.comments.map((c) => c.body)).toEqual(['hello'])
  })
})

describe('T8.1 — the list is ONE db.batch of THREE statements', () => {
  test('listThreads: 1 batch, 3 batchStmts, 0 loose', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'a1', name: 'Author', email: 'a1@example.com' })
    const threadId = await seedThread(db, { artifactId: doc, actorUserId: author })
    await seedComment(db, { threadId, actorUserId: author, body: 'hi' })
    db.resetCounters()

    const threads = await listThreads(db, doc, null)
    expect(threads).toHaveLength(1)
    expect(threads[0].comments[0].author).toBe('Author')
    expect(db.counters).toMatchObject({ batches: 1, batchStmts: 3, loose: 0 })
  })

  test('a document with tabs and blocks costs the same: 1 batch, 3 batchStmts, 0 loose', async () => {
    const { db, doc } = await bareDoc()
    const author = await seedUser(db, { id: 'a2', name: 'Author Two', email: 'a2@example.com' })
    for (const tabId of ['a', 'b', 'c']) {
      const threadId = await seedThread(db, { artifactId: doc, actorUserId: author, tabId, blockId: `${tabId}-1` })
      await seedComment(db, { threadId, actorUserId: author, body: 'hi' })
    }
    db.resetCounters()

    const threads = await listThreads(db, doc, null)
    expect(threads).toHaveLength(3)
    expect(threads[0].comments[0].author).toBe('Author Two')
    expect(db.counters).toMatchObject({ batches: 1, batchStmts: 3, loose: 0 })
  })

  test('empty document: still exactly one batch → []', async () => {
    const { db, doc } = await bareDoc()
    db.resetCounters()
    expect(await listThreads(db, doc, null)).toEqual([])
    expect(db.counters).toMatchObject({ batches: 1, batchStmts: 3, loose: 0 })
  })
})

describe('T8.2 — no IN() bind cap; ordering survives the join', () => {
  test('101 threads x 101 distinct authors on one document list without hitting the D1 bind cap', async () => {
    const { db, doc } = await bareDoc()
    const expectedAuthors: string[] = []
    for (let i = 0; i < 101; i++) {
      const name = `Author ${String(i).padStart(3, '0')}`
      const author = await seedUser(db, { id: `wide-u-${i}`, name, email: `wide-u-${i}@example.com` })
      const threadId = await seedThread(db, { id: `wide-th-${i}`, artifactId: doc, actorUserId: author, createdAt: 7 })
      await seedComment(db, { threadId, actorUserId: author, body: `comment ${i}` })
      expectedAuthors.push(name)
    }
    db.resetCounters()

    const threads = await listThreads(db, doc, null)
    expect(threads).toHaveLength(101)
    // 同じ時刻なので、入れた順（rowid）。
    expect(threads.map((t) => t.id)).toEqual(expectedAuthors.map((_, i) => `wide-th-${i}`))
    expect(threads.map((t) => t.createdByName)).toEqual(expectedAuthors)
    expect(threads.map((t) => t.comments[0].author)).toEqual(expectedAuthors)
    expect(db.peakBinds()).toBeLessThan(10)
  })

  test('thread order (createdAt, rowid) + same-ms comment insertion order — hand-coded', async () => {
    const { db, owner, doc } = await bareDoc()
    // 入れた順は、並ぶ順とわざと違えてある。
    await seedThread(db, { id: 't-late', artifactId: doc, actorUserId: owner }) // rowid 1
    await seedThread(db, { id: 't-last', artifactId: doc, actorUserId: owner }) // rowid 2
    await seedThread(db, { id: 't-early', artifactId: doc, actorUserId: owner }) // rowid 3
    await seedThread(db, { id: 't-tie', artifactId: doc, actorUserId: owner }) // rowid 4
    await db.update(commentThreads).set({ createdAt: 5000 }).where(eq(commentThreads.id, 't-late'))
    await db.update(commentThreads).set({ createdAt: 9000 }).where(eq(commentThreads.id, 't-last'))
    await db.update(commentThreads).set({ createdAt: 1000 }).where(eq(commentThreads.id, 't-early'))
    // t-late と同じ時刻。あとから入れたので、rowid で後ろになる。
    await db.update(commentThreads).set({ createdAt: 5000 }).where(eq(commentThreads.id, 't-tie'))
    await seedComment(db, { threadId: 't-last', actorUserId: owner, body: 'first inserted', createdAt: 9500 })
    await seedComment(db, { threadId: 't-last', actorUserId: owner, body: 'second inserted', createdAt: 9500 })

    const threads = await listThreads(db, doc, null)
    expect(threads.map((t) => t.id)).toEqual(['t-early', 't-late', 't-tie', 't-last'])
    expect(threads[3].comments.map((c) => c.body)).toEqual(['first inserted', 'second inserted'])
  })
})

describe('T8.4 — golden vectors (expectations frozen as literals)', () => {
  /** 決まった ID と時刻。消したコメント、解決・未解決、名前のある人・無い人、エージェント、位置つき・全体、
   *  コメントの無いスレッド、反応、を混ぜてある。 */
  async function goldenDoc() {
    const { db, owner, doc } = await bareDoc()
    await seedUser(db, { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com' })
    await seedUser(db, { id: 'u-noname', name: null, email: 'noname@example.com' })
    await seedUser(db, { id: 'u-bot-owner', name: 'Bot Owner', email: 'bo@example.com' })

    await seedThread(db, {
      id: 'th-open',
      artifactId: doc,
      actorUserId: 'u-ada',
      tabId: 'tab-a',
      blockId: 'blk-1',
      quote: 'q-one',
      anchor: { v: 1, from: 2, to: 7, note: 'the server never looks inside' },
      createdAt: 100,
      updatedAt: 160,
    })
    await seedComment(db, {
      id: 'cm-1',
      threadId: 'th-open',
      actorUserId: 'u-ada',
      body: 'looks wrong',
      createdAt: 100,
    })
    await seedComment(db, {
      id: 'cm-2',
      threadId: 'th-open',
      actorUserId: 'u-noname',
      body: '',
      createdAt: 110,
      editedAt: 120,
      deletedAt: 160,
    })
    await db.insert(commentReactions).values({ commentId: 'cm-1', userId: 'u-noname', emoji: '👍', createdAt: 130 })
    await db.insert(commentReactions).values({ commentId: 'cm-1', userId: owner, emoji: '👍', createdAt: 131 })
    await db.insert(commentReactions).values({ commentId: 'cm-1', userId: owner, emoji: '🎉', createdAt: 132 })

    await seedThread(db, {
      id: 'th-resolved',
      artifactId: doc,
      actorVia: 'oauth',
      actorUserId: 'u-bot-owner',
      actorCredentialId: 'grant-9',
      requestedBy: 'u-bot-owner',
      status: 'resolved',
      resolvedBy: 'u-noname',
      resolvedAt: 300,
      createdAt: 200,
      updatedAt: 300,
    })
    await seedComment(db, {
      id: 'cm-3',
      threadId: 'th-resolved',
      actorVia: 'oauth',
      actorUserId: 'u-bot-owner',
      actorCredentialId: 'grant-9',
      requestedBy: 'u-bot-owner',
      body: 'from the agent',
      createdAt: 200,
    })

    await seedThread(db, { id: 'th-empty', artifactId: doc, actorUserId: 'u-ada', createdAt: 400, updatedAt: 400 })
    return { db, owner, doc }
  }

  const golden = (doc: string, viewerIsOwner: boolean) => [
    {
      id: 'th-open',
      artifactId: doc,
      anchor: { v: 1, from: 2, to: 7, note: 'the server never looks inside' },
      tabId: 'tab-a',
      blockId: 'blk-1',
      quote: 'q-one',
      status: 'open',
      resolvedBy: null,
      resolvedByName: null,
      resolvedAt: null,
      createdBy: 'u-ada',
      createdByName: 'Ada Lovelace',
      createdByKind: 'person',
      createdAt: 100,
      updatedAt: 160,
      sentToAgent: null,
      comments: [
        {
          id: 'cm-1',
          authorId: 'u-ada',
          author: 'Ada Lovelace',
          authorDeleted: false,
          authorKind: 'person',
          body: 'looks wrong',
          deleted: false,
          reactions: viewerIsOwner
            ? [
                { emoji: '👍', count: 2, mine: true, names: [] },
                { emoji: '🎉', count: 1, mine: true, names: [] },
              ]
            : [
                { emoji: '👍', count: 2, mine: false, names: [] },
                { emoji: '🎉', count: 1, mine: false, names: [] },
              ],
          createdAt: 100,
          editedAt: null,
          requestedBy: null,
          requestedByName: null,
          agentName: null,
        },
        {
          id: 'cm-2',
          authorId: 'u-noname',
          author: null, // 表示名が無い。メールは出さない（SPEC 6.1）
          authorDeleted: false,
          authorKind: 'person',
          body: null,
          deleted: true,
          reactions: [],
          createdAt: 110,
          editedAt: 120,
          requestedBy: null,
          requestedByName: null,
          agentName: null,
        },
      ],
    },
    {
      id: 'th-resolved',
      artifactId: doc,
      anchor: null,
      tabId: null,
      blockId: null,
      quote: null,
      status: 'resolved',
      resolvedBy: 'u-noname',
      resolvedByName: null,
      resolvedAt: 300,
      createdBy: 'u-bot-owner',
      createdByName: 'Bot Owner',
      createdByKind: 'agent',
      createdAt: 200,
      updatedAt: 300,
      sentToAgent: null,
      comments: [
        {
          id: 'cm-3',
          authorId: 'u-bot-owner',
          author: 'Bot Owner',
          authorDeleted: false,
          authorKind: 'agent',
          body: 'from the agent',
          deleted: false,
          reactions: [],
          createdAt: 200,
          editedAt: null,
          requestedBy: 'u-bot-owner',
          requestedByName: 'Bot Owner',
          agentName: null,
        },
      ],
    },
    {
      id: 'th-empty',
      artifactId: doc,
      anchor: null,
      tabId: null,
      blockId: null,
      quote: null,
      status: 'open',
      resolvedBy: null,
      resolvedByName: null,
      resolvedAt: null,
      createdBy: 'u-ada',
      createdByName: 'Ada Lovelace',
      createdByKind: 'person',
      createdAt: 400,
      updatedAt: 400,
      sentToAgent: null,
      comments: [],
    },
  ]

  test('listThreads with no viewer: exact ThreadView[] deep-equal', async () => {
    const { db, doc } = await goldenDoc()
    expect(await listThreads(db, doc, null)).toEqual(golden(doc, false))
  })

  test('listThreads as one viewer: the same list, with that viewer’s own reactions marked and not named', async () => {
    const { db, owner, doc } = await goldenDoc()
    expect(await listThreads(db, doc, owner)).toEqual(golden(doc, true))
  })
})
