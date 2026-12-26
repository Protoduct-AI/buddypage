import { expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { users } from '../db/schema'
import { json, makeWorld } from './comments-kit.test'

// Glance S4 C5: use the actual list and event endpoints, including an author without a display name.
for (const name of ['Author One', null]) {
  test(`thread.created is identical to the listed thread with author name ${name}`, async () => {
    const { as, cast, db, people } = await makeWorld()
    await db.update(users).set({ name }).where(eq(users.id, cast.commenter))
    const list = `/api/artifacts/${cast.doc}/threads`
    const writer = as(people.commenter)
    const opened = await writer.post(list, { body: 'hello', anchor: { external: 42 } })
    expect(opened.status).toBe(201)
    const { thread: created } = await json(opened)
    const {
      threads: [listed],
    } = await json(await writer.get(list))
    const {
      events: [entry],
    } = await json(await as(people.editor).get(`/api/artifacts/${cast.doc}/events`))
    expect(entry.type).toBe('thread.created')
    expect(entry.payload.thread).toEqual(listed)
    expect(created).toEqual(listed)
    // 表示名が無ければ null（画面は「利用者」と出す）。メールは、一覧にも出来事の中身にも入れない（SPEC 6.1）。
    expect(listed.comments[0].author).toBe(name)
    expect(JSON.stringify(entry)).not.toContain('@example.com')
  })
}
