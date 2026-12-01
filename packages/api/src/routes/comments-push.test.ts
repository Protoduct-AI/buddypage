// その場の配信の合図（T2a-8）: 書けたときだけ、その文書・ボードの部屋に1回合図を送る。断った書き込みと、読むだけの
// 要求では送らない。冪等キーの2回目（書かずに前の答えを返す）でも送らない。合図に中身は無い（部屋の側の
// 権限の確かめは room/room-comments.test.ts）。
// 位置つきのコメント: 位置（Yjs の相対の位置）は、本文の外（D1）に、サーバーが中身を見ないまま持つ。コメントの
// 役割の人が付けても、本文（文書の行・版）は変わらない。
import { expect, test } from 'bun:test'
import { artifacts, versions } from '../db/schema'
import { json, makeWorld } from './comments-kit.test'

const listPath = (id: string) => `/api/artifacts/${id}/threads`
const threadPath = (id: string) => `/api/threads/${id}`
const commentPath = (threadId: string, commentId: string) => `${threadPath(threadId)}/comments/${commentId}`

/** 画面が送る位置の形（packages/editor の `CommentAnchor`。サーバーは中身を見ない）。 */
const anchor = {
  v: 1,
  start: { type: { client: 12, clock: 3 }, item: { client: 99, clock: 41 }, assoc: 0 },
  end: { type: { client: 12, clock: 3 }, item: { client: 99, clock: 47 }, assoc: -1 },
}

test('every successful write sends exactly one signal for its document; reads send none', async () => {
  const { as, cast, people, nudges } = await makeWorld()
  const commenter = as(people.commenter)
  await commenter.get(listPath(cast.doc))
  expect(nudges).toEqual([])
  const created = await json(await commenter.post(listPath(cast.doc), { body: 'first' }))
  const reply = await json(await commenter.post(`${threadPath(created.threadId)}/replies`, { body: 'second' }))
  const opening = commentPath(created.threadId, created.openingCommentId)
  const steps = [
    () => commenter.patch(threadPath(created.threadId), { status: 'resolved' }),
    () => commenter.patch(threadPath(created.threadId), { status: 'open' }),
    () => commenter.patch(opening, { body: 'first, edited' }),
    () => commenter.put(`${opening}/reactions`, { emoji: '👍' }),
    () => commenter.del(`${opening}/reactions`, { emoji: '👍' }),
    () => commenter.del(commentPath(created.threadId, reply.id)),
    () => as(people.owner).del(opening),
  ]
  for (const step of steps) expect((await step()).status).toBe(200)
  expect(nudges).toEqual(Array(2 + steps.length).fill(cast.doc))
})

test('refused writes send no signal', async () => {
  const { as, cast, people, nudges } = await makeWorld()
  const created = await json(await as(people.commenter).post(listPath(cast.doc), { body: 'first' }))
  nudges.length = 0
  const opening = commentPath(created.threadId, created.openingCommentId)
  expect((await as(people.viewer).post(listPath(cast.doc), { body: 'x' })).status).toBe(404)
  expect((await as(people.commenter).post(listPath(cast.doc), { body: '' })).status).toBe(422)
  expect((await as(people.editor).patch(opening, { body: 'not mine' })).status).toBe(403)
  expect((await as(people.editor).del(opening)).status).toBe(403)
  expect((await as(people.keyCommenter).post(`${threadPath(created.threadId)}/replies`, { body: 'x' })).status).toBe(
    403,
  )
  expect(nudges).toEqual([])
})

test('a replayed request with the same idempotency key does not signal again', async () => {
  const { as, cast, people, nudges } = await makeWorld()
  const send = () =>
    as(people.commenter).raw(listPath(cast.doc), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'push-once-1' },
      body: JSON.stringify({ body: 'once' }),
    })
  const first = await send()
  const second = await send()
  expect(first.status).toBe(201)
  expect(second.status).toBe(201)
  expect(await json(second)).toEqual(await json(first))
  expect(nudges).toEqual([cast.doc])
})

test('an anchored thread keeps its relative-position anchor as given, outside the document', async () => {
  const { as, db, cast, people } = await makeWorld()
  const before = await Promise.all([db.select().from(artifacts), db.select().from(versions)])
  const commenter = as(people.commenter)
  const res = await commenter.post(listPath(cast.doc), {
    body: 'about these words',
    anchor,
    quote: 'these words',
    blockId: 'b1a2c3d4e5',
    tabId: 't0',
  })
  expect(res.status).toBe(201)
  const list = await json(await commenter.get(listPath(cast.doc)))
  expect(list.threads[0]).toMatchObject({ anchor, quote: 'these words', blockId: 'b1a2c3d4e5', tabId: 't0' })
  // コメントの役割の人が位置つきのコメントを書いても、本文（文書の行と版）は変わらない。
  expect(await Promise.all([db.select().from(artifacts), db.select().from(versions)])).toEqual(before)
})
