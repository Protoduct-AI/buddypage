import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { commentReactions, commentThreads, comments, events } from '../db/schema'
import { MAX_COMMENT_BODY, MAX_REQUEST_BYTES } from './comments'
import { type Caller, json, makeWorld, type World } from './comments-kit.test'

// 直し H（止め置きの台帳の整理。SPEC v03 10.2 の T1-11 の行の (イ)）。
// Glance のコメントのテスト（止め置きの `routes/comments-access.test.ts` と `routes/comments.test.ts`）のうち、
// 本製品に同じ働きがあるのに、新しいテストが見ていなかったものを、新しい表と経路に合わせて書き直した。
// 台帳の行は 止め置きの台帳（T1-7b） の、`#…` の部分の行（restored）。

const listPath = (id: string) => `/api/artifacts/${id}/threads`
const threadPath = (id: string) => `/api/threads/${id}`
const commentPath = (threadId: string, commentId: string) => `${threadPath(threadId)}/comments/${commentId}`

async function open(actor: Caller, doc: string, text = 'A whole document comment') {
  const response = await actor.post(listPath(doc), { body: text })
  expect(response.status).toBe(201)
  return json(response) as Promise<{ threadId: string; openingCommentId: string }>
}

/** コメントの表と出来事の、いまの中身（書いていないことを比べる）。 */
const snapshot = async ({ db }: World) => ({
  threads: await db.select().from(commentThreads),
  comments: await db.select().from(comments),
  reactions: await db.select().from(commentReactions),
  events: await db.select().from(events),
})

describe('権限（止め置きの comments-access.test.ts から）', () => {
  // 元: 「authed outsider … 403」と、T9.1 の状態の確かめ。新しい役割の表（routes/comments.test.ts）に、
  // 無効にされた人の行が無かった。
  test('a deactivated person is refused on every comment endpoint, learns nothing, and writes nothing', async () => {
    const world = await makeWorld()
    const { as, people, cast } = world
    const { threadId, openingCommentId } = await open(as(people.owner), cast.doc)
    await as(people.owner).put(`${commentPath(threadId, openingCommentId)}/reactions`, { emoji: '👍' })
    const before = await snapshot(world)
    const inactive = as(people.inactive)
    const reaches = [
      () => inactive.get(listPath(cast.doc)),
      () => inactive.post(listPath(cast.doc), { body: 'x' }),
      () => inactive.post(`${threadPath(threadId)}/replies`, { body: 'x' }),
      () => inactive.patch(threadPath(threadId), { status: 'resolved' }),
      () => inactive.patch(commentPath(threadId, openingCommentId), { body: 'x' }),
      () => inactive.del(commentPath(threadId, openingCommentId)),
      () => inactive.put(`${commentPath(threadId, openingCommentId)}/reactions`, { emoji: '🎉' }),
      () => inactive.del(`${commentPath(threadId, openingCommentId)}/reactions`, { emoji: '👍' }),
    ]
    const statuses: number[] = []
    for (const reach of reaches) {
      const response = await reach()
      statuses.push(response.status)
      const text = await response.text()
      expect(text).not.toContain('A whole document comment')
      expect(text).not.toContain(threadId)
    }
    // 文書の道は「無効にされた人」（403）、スレッドの道は「無いスレッド」と同じ（404）。どちらも 2xx にならない。
    expect(statuses).toEqual([403, 403, 404, 404, 404, 404, 404, 404])
    // スレッドの道の 404 は、本当に無いスレッドと同じ本文（あることを教えない）。
    const real = await inactive.post(`${threadPath(threadId)}/replies`, { body: 'x' })
    const missing = await inactive.post(`${threadPath('no-thread')}/replies`, { body: 'x' })
    expect(await json(real)).toEqual(await json(missing))
    expect(await snapshot(world)).toEqual(before)
  })

  // 元: 「inaccessible site + INVALID filePath → 403 never 400」と、外の人の音声の POST の、音声でない半分。
  test('the permission check comes before the input check: bad input from someone without a role is a plain 404 and writes nothing', async () => {
    const world = await makeWorld()
    const { as, people, cast } = world
    const { threadId, openingCommentId } = await open(as(people.owner), cast.doc)
    const before = await snapshot(world)
    const comment = commentPath(threadId, openingCommentId)
    const multipart = new FormData()
    multipart.append('body', 'x')
    for (const who of ['viewer', 'outsider'] as const) {
      const caller = as(people[who])
      const tries: [() => Promise<Response>, () => Promise<Response>][] = [
        [
          () => caller.post(listPath(cast.doc), { body: ' ' }),
          () => caller.post(listPath('no-document'), { body: 'x' }),
        ],
        [
          () => caller.post(listPath(cast.doc), { body: 'a'.repeat(MAX_COMMENT_BODY + 1) }),
          () => caller.post(listPath('no-document'), { body: 'x' }),
        ],
        [
          () =>
            caller.raw(listPath(cast.doc), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{',
            }),
          () => caller.post(listPath('no-document'), { body: 'x' }),
        ],
        [
          () => caller.raw(listPath(cast.doc), { method: 'POST', body: multipart }),
          () => caller.post(listPath('no-document'), { body: 'x' }),
        ],
        [
          () =>
            caller.raw(listPath(cast.doc), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ body: 'b'.repeat(MAX_REQUEST_BYTES + 1) }),
            }),
          () => caller.post(listPath('no-document'), { body: 'x' }),
        ],
        [
          () => caller.post(`${threadPath(threadId)}/replies`, { body: ' ' }),
          () => caller.post(`${threadPath('no-thread')}/replies`, { body: 'x' }),
        ],
        [
          () => caller.patch(threadPath(threadId), { status: 'bogus' }),
          () => caller.patch(threadPath('no-thread'), { status: 'open' }),
        ],
        [
          () => caller.patch(comment, { body: '' }),
          () => caller.patch(commentPath('no-thread', 'no-comment'), { body: 'x' }),
        ],
        [
          () => caller.put(`${comment}/reactions`, { emoji: '' }),
          () => caller.put(`${commentPath('no-thread', 'no-comment')}/reactions`, { emoji: '👍' }),
        ],
      ]
      for (const [bad, missing] of tries) {
        const refused = await bad()
        expect([who, refused.status]).toEqual([who, 404])
        expect(await json(refused)).toEqual(await json(await missing()))
      }
    }
    expect(await snapshot(world)).toEqual(before)

    // 読めるが書けない鍵: 悪い入力でも、答えは「書けない」（403）。入力の誤り（422）は言わない。
    const readOnly = as(people.keyReadOnly)
    const refused = await readOnly.post(listPath(cast.doc), { body: ' ' })
    expect(refused.status).toBe(403)
    expect((await json(refused)).error).not.toBe('invalid_body')
    expect(await snapshot(world)).toEqual(before)
  })

  // 元: T9.4 の「本人でない人の直し → 403、書き込み0、本文はそのまま」。
  test('a refused edit by someone who is not the author changes nothing (body, edited time, events)', async () => {
    const world = await makeWorld()
    const { as, people, cast } = world
    const { threadId, openingCommentId } = await open(as(people.owner), cast.doc, 'the owner wrote this')
    const before = await snapshot(world)
    for (const who of ['editor', 'commenter', 'guestEditor'] as const) {
      const response = await as(people[who]).patch(commentPath(threadId, openingCommentId), { body: 'rewritten' })
      expect(response.status).toBe(403)
      expect((await json(response)).error).toBe('not_author')
    }
    expect(await snapshot(world)).toEqual(before)
    const list = await json(await as(people.owner).get(listPath(cast.doc)))
    expect(list.threads[0].comments[0]).toMatchObject({ body: 'the owner wrote this', editedAt: null })
  })
})

describe('書いたものが、次に読むときに見える（止め置きの comments-access.test.ts の T9.2 から）', () => {
  test('after an edit the list shows the new text and when it was edited; after resolve then reopen, no resolver is left', async () => {
    const { as, people, cast } = await makeWorld()
    const commenter = as(people.commenter)
    const { threadId, openingCommentId } = await open(commenter, cast.doc, 'first words')
    expect((await commenter.patch(commentPath(threadId, openingCommentId), { body: 'second words' })).status).toBe(200)
    let list = await json(await commenter.get(listPath(cast.doc)))
    expect(list.threads[0].comments[0].body).toBe('second words')
    expect(typeof list.threads[0].comments[0].editedAt).toBe('number')

    expect((await as(people.editor).patch(threadPath(threadId), { status: 'resolved' })).status).toBe(200)
    list = await json(await commenter.get(listPath(cast.doc)))
    expect(list.threads[0]).toMatchObject({ status: 'resolved', resolvedBy: cast.editor })
    expect(typeof list.threads[0].resolvedAt).toBe('number')

    expect((await commenter.patch(threadPath(threadId), { status: 'open' })).status).toBe(200)
    list = await json(await commenter.get(listPath(cast.doc)))
    expect(list.threads[0]).toMatchObject({ status: 'open', resolvedBy: null, resolvedByName: null, resolvedAt: null })
  })
})

describe('本文の確かめ（止め置きの comments.test.ts から）', () => {
  // 元: RR-empty-400、RR-oversize-400、body-length-cap。新しいテストは、作るときだけを見ていた。
  test('a reply or an edit with blank or too long text is refused (422) and writes nothing; so is an unknown status', async () => {
    const world = await makeWorld()
    const { as, people, cast } = world
    const owner = as(people.owner)
    const { threadId, openingCommentId } = await open(owner, cast.doc)
    const before = await snapshot(world)
    for (const text of ['   ', '\u0001\u0002', 'a'.repeat(MAX_COMMENT_BODY + 1)]) {
      const reply = await owner.post(`${threadPath(threadId)}/replies`, { body: text })
      expect(reply.status).toBe(422)
      expect((await json(reply)).error).toBe('invalid_body')
      const edit = await owner.patch(commentPath(threadId, openingCommentId), { body: text })
      expect(edit.status).toBe(422)
      expect((await json(edit)).error).toBe('invalid_body')
    }
    const status = await owner.patch(threadPath(threadId), { status: 'closed' })
    expect(status.status).toBe(422)
    expect((await json(status)).error).toBe('invalid_status')
    expect(await snapshot(world)).toEqual(before)
    // 上限ちょうどは通る。
    expect((await owner.post(`${threadPath(threadId)}/replies`, { body: 'a'.repeat(MAX_COMMENT_BODY) })).status).toBe(
      201,
    )
  })

  // 元: control-chars-stripped。
  test('line breaks and tabs inside the text are kept; terminal control characters are removed, in a thread, a reply and an edit', async () => {
    const { as, people, cast } = await makeWorld()
    const owner = as(people.owner)
    const { threadId, openingCommentId } = await open(owner, cast.doc, 'multi\nline\tkept')
    const reply = await json(await owner.post(`${threadPath(threadId)}/replies`, { body: '\u001b[31mred' }))
    expect((await owner.patch(commentPath(threadId, openingCommentId), { body: 'edited\n\u0007bell' })).status).toBe(
      200,
    )
    const list = await json(await owner.get(listPath(cast.doc)))
    const bodies = Object.fromEntries(list.threads[0].comments.map((c: { id: string; body: string }) => [c.id, c.body]))
    expect(bodies[openingCommentId]).toBe('edited\nbell')
    expect(bodies[reply.id]).toBe('[31mred')
    const stored = await open(owner, cast.doc, 'multi\nline\tkept')
    const again = await json(await owner.get(listPath(cast.doc)))
    const thread = again.threads.find((t: { id: string }) => t.id === stored.threadId)
    expect(thread.comments[0].body).toBe('multi\nline\tkept')
  })

  // 元: 「a hard-deleted comment takes its reactions with it」（通知の半分は段2）。
  test('deleting a reply removes the reactions on it, and only those', async () => {
    const { as, people, cast, db } = await makeWorld()
    const owner = as(people.owner)
    const commenter = as(people.commenter)
    const { threadId, openingCommentId } = await open(owner, cast.doc)
    const reply = await json(await commenter.post(`${threadPath(threadId)}/replies`, { body: 'a reply' }))
    expect((await owner.put(`${commentPath(threadId, reply.id)}/reactions`, { emoji: '👍' })).status).toBe(200)
    expect((await commenter.put(`${commentPath(threadId, reply.id)}/reactions`, { emoji: '🎉' })).status).toBe(200)
    expect((await owner.put(`${commentPath(threadId, openingCommentId)}/reactions`, { emoji: '👀' })).status).toBe(200)
    expect(await db.select().from(commentReactions).where(eq(commentReactions.commentId, reply.id))).toHaveLength(2)

    expect(await json(await commenter.del(commentPath(threadId, reply.id)))).toEqual({ ok: true, removed: 'comment' })
    expect(await db.select().from(commentReactions).where(eq(commentReactions.commentId, reply.id))).toEqual([])
    expect(
      await db.select().from(commentReactions).where(eq(commentReactions.commentId, openingCommentId)),
    ).toHaveLength(1)
  })
})
