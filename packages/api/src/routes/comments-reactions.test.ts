import { expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { commentReactions, users } from '../db/schema'
import { seedArtifact, seedMember, seedShare, seedUser } from '../db/seed'
import { MAX_EMOJI_LENGTH, MAX_REACTIONS_PER_COMMENT } from './comments'
import { type Caller, json, makeWorld, session } from './comments-kit.test'

async function fixture() {
  const world = await makeWorld()
  const { as, cast, people } = world
  const owner = as(people.owner)
  const reader = as(people.commenter)
  const list = `/api/artifacts/${cast.doc}/threads`
  const { threadId, openingCommentId } = await json(await owner.post(list, { body: 'First comment' }))
  const target = `/api/threads/${threadId}/comments/${openingCommentId}`
  const path = `${target}/reactions`
  const put = (actor: Caller, emoji: unknown) => actor.put(path, { emoji })
  const del = (actor: Caller, emoji: unknown) => actor.del(path, { emoji })
  return { ...world, owner, reader, list, path, target, threadId, openingCommentId, put, del }
}

test('adding a reaction gives the full set and adding it again leaves one row', async () => {
  const { db, owner, put } = await fixture()
  await put(owner, '👍')
  const second = await json(await put(owner, '✨'))
  expect(second.map((r) => r.emoji)).toEqual(['👍', '✨'])
  expect(await json(await put(owner, '👍'))).toEqual(second)
  expect(await db.select().from(commentReactions)).toHaveLength(2)
})

test('removing an absent reaction succeeds and returns the current set', async () => {
  const { del, owner, put } = await fixture()
  expect(await json(await del(owner, '👍'))).toEqual([])
  const current = await json(await put(owner, '✨'))
  expect(await json(await del(owner, '👍'))).toEqual(current)
})

test('removing one of a person’s reactions leaves the other emoji', async () => {
  const { del, owner, put } = await fixture()
  await put(owner, '👍')
  await put(owner, '✨')
  expect(await json(await del(owner, '👍'))).toEqual([{ emoji: '✨', count: 1, mine: true, names: [] }])
})

test('two people using the same emoji count as two and only their own reaction is marked', async () => {
  const { as, list, owner, people, put, reader, cast } = await fixture()
  await put(owner, '👍')
  // 表示名の無い人は、数にだけ入り、メールを名前の代わりに出さない（SPEC 6.1）。
  expect(await json(await put(reader, '👍'))).toEqual([{ emoji: '👍', count: 2, mine: true, names: [] }])
  const editor = await json(await as(people.editor).get(list))
  expect(editor.threads[0].comments[0].reactions[0]).toMatchObject({ emoji: '👍', count: 2, mine: false })
})

test('family emoji round-trips without stripping its joins', async () => {
  const { owner, put } = await fixture()
  const emoji = '👨‍👩‍👧‍👦'
  expect(await json(await put(owner, emoji))).toEqual([{ emoji, count: 1, mine: true, names: [] }])
})

test('invalid emoji types or empty strings do not write any rows', async () => {
  const { db, owner, put } = await fixture()
  for (const value of [null, 42, '', ' ', {}, []]) expect((await put(owner, value)).status).toBe(422)
  expect(await db.select().from(commentReactions)).toEqual([])
})

test('exactly 32 UTF-16 units are accepted and 33 are refused', async () => {
  const { owner, put } = await fixture()
  expect((await put(owner, 'x'.repeat(MAX_EMOJI_LENGTH))).status).toBe(200)
  expect((await put(owner, 'x'.repeat(MAX_EMOJI_LENGTH + 1))).status).toBe(422)
})

test('control characters are stripped; an input of only control characters is refused', async () => {
  const { owner, put } = await fixture()
  expect((await put(owner, '\u0001\u0002')).status).toBe(422)
  expect(await json(await put(owner, '\u0001👍\u0002'))).toMatchObject([{ emoji: '👍' }])
})

test('a person has at most 20 different emojis per comment even on concurrent writes', async () => {
  const { db, del, owner, put, reader, cast } = await fixture()
  for (let n = 1; n < MAX_REACTIONS_PER_COMMENT; n++) expect((await put(owner, `emoji-${n}`)).status).toBe(200)
  const responses = await Promise.all([put(owner, '👍'), put(owner, '✨')])
  expect(responses.map((response) => response.status).sort()).toEqual([200, 422])
  expect(await db.select().from(commentReactions).where(eq(commentReactions.userId, cast.owner))).toHaveLength(20)
  expect((await put(owner, 'emoji-1')).status).toBe(200)
  expect((await put(reader, 'emoji-21')).status).toBe(200)
  await del(owner, 'emoji-1')
  expect((await put(owner, 'emoji-22')).status).toBe(200)
})

test('an outsider cannot add or delete a reaction', async () => {
  const { as, db, del, people, put } = await fixture()
  expect((await put(as(people.outsider), '👍')).status).toBe(404)
  expect((await del(as(people.outsider), '👍')).status).toBe(404)
  expect(await db.select().from(commentReactions)).toEqual([])
})

test('wrong thread or missing comment return the same answer', async () => {
  const { owner, openingCommentId, threadId } = await fixture()
  const r = await owner.put(`/api/threads/missing/comments/${openingCommentId}/reactions`, { emoji: '👍' })
  const s = await owner.put(`/api/threads/${threadId}/comments/missing/reactions`, { emoji: '👍' })
  expect(r.status).toBe(404)
  expect(s.status).toBe(404)
  expect(await json(r)).toEqual(await json(s))
})

test('an opening comment whose body was removed cannot receive or lose a reaction', async () => {
  const { owner, reader, put, target, del, threadId } = await fixture()
  await reader.post(`/api/threads/${threadId}/replies`, { body: 'keep the thread' })
  await owner.del(target)
  expect((await put(reader, '👍')).status).toBe(404)
  expect((await del(reader, '👍')).status).toBe(404)
})

test('reactor names stay in reaction order without the reading person’s name', async () => {
  const { cast, db, owner, reader, put } = await fixture()
  await db.update(users).set({ name: 'Commenter' }).where(eq(users.id, cast.commenter))
  await put(owner, '👍')
  await put(reader, '👍')
  expect(await json(await put(owner, '👍'))).toMatchObject([{ names: ['Commenter'] }])
})

test('all reactors are named without summarising the list', async () => {
  const { as, cast, db, owner, put } = await fixture()
  const names = Array.from({ length: 12 }, (_, i) => `Reader ${i}`)
  for (const name of names) {
    const userId = await seedUser(db, { name })
    await seedMember(db, cast.orgId, userId)
    await seedShare(db, { artifactId: cast.doc, userId, createdBy: cast.owner, role: 'commenter' })
    expect((await put(as(session(userId)), '👍')).status).toBe(200)
  }
  expect(await json(await put(owner, '👍'))).toEqual([{ emoji: '👍', count: names.length + 1, mine: true, names }])
})

test('a reactor’s display name is shown, and their email never is', async () => {
  const { cast, db, owner, put, reader } = await fixture()
  await db.update(users).set({ name: 'Person' }).where(eq(users.id, cast.owner))
  await put(owner, '👍')
  expect(await json(await put(reader, '👍'))).toMatchObject([{ names: ['Person'] }])
})

test('the whole response includes reactions, with an empty array on a comment without any', async () => {
  const { owner, reader, put, list, threadId } = await fixture()
  await put(owner, '👍')
  await reader.post(`/api/threads/${threadId}/replies`, { body: 'no reactions on this one' })
  expect((await json(await reader.get(list))).threads[0].comments).toMatchObject([
    { reactions: [{ emoji: '👍' }] },
    { reactions: [] },
  ])
})

test('folding reactions into the list still uses one D1 batch and no loose reads', async () => {
  const { db, list, owner, put } = await fixture()
  await put(owner, '👍')
  db.resetCounters()
  expect((await owner.get(list)).status).toBe(200)
  expect(db.counters).toMatchObject({ batches: 1, loose: 0 })
})

test('reactions in one artifact never leak into another artifact’s thread list', async () => {
  const { cast, db, owner, put, list } = await fixture()
  await put(owner, '👍')
  const other = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
  const otherPath = `/api/artifacts/${other}/threads`
  await owner.post(otherPath, { body: 'other artifact' })
  expect((await json(await owner.get(otherPath))).threads[0].comments[0].reactions).toEqual([])
  expect((await json(await owner.get(list))).threads[0].comments[0].reactions).toHaveLength(1)
})
