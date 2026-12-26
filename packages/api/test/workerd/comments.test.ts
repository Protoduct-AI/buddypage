import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Cast } from '../../src/db/seed'
import { type DevServer, startDevServer } from './dev-server'

const apiDir = join(import.meta.dir, '..', '..')
const wrangler = join(apiDir, '..', '..', 'node_modules', '.bin', 'wrangler')
const config = 'test/workerd/fixtures/wrangler.t1-7b.jsonc'
let server: DevServer
let stateDir: string
let cast: Cast

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-comments-'))
  const migrate = Bun.spawnSync(
    [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', stateDir],
    {
      cwd: apiDir,
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  if (migrate.exitCode !== 0) throw new Error(migrate.stderr.toString())
  server = await startDevServer({ config, stateDir })
  const setup = await fetch(`${server.base}/fixture/setup`, { method: 'POST' })
  if (!setup.ok) throw new Error(`seed failed: ${await setup.text()}\n${server.logs()}`)
  cast = (await setup.json()) as Cast
})

afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

function call(user: string, path: string, method = 'GET', body?: object) {
  return fetch(`${server.base}${path}`, {
    method,
    headers: { 'x-test-user': user, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

test('local D1 assigns one new sequence number for each of 32 simultaneous comment writes', async () => {
  const path = `/api/artifacts/${cast.doc}/threads`
  const count = 32
  const writes = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      call(cast.commenter, path, 'POST', { body: `Comment ${i}`, anchor: [i, false] }),
    ),
  )
  expect(writes.map((response) => response.status)).toEqual(Array.from({ length: count }, () => 201))
  const writtenBodies = await Promise.all(writes.map((res) => res.json() as Promise<{ openingCommentId: string }>))
  const list = await call(cast.commenter, path)
  expect(list.status).toBe(200)
  const { threads, eventSeq } = (await list.json()) as {
    threads: { comments: { id: string }[] }[]
    eventSeq: number | null
  }
  expect(new Set(threads.map((thread) => thread.comments[0].id))).toEqual(
    new Set(writtenBodies.map((v) => v.openingCommentId)),
  )
  expect(eventSeq).toBeNull()
  expect((await call(cast.viewer, path)).status).toBe(404)

  const read = await call(cast.editor, `/api/artifacts/${cast.doc}/events?after=0`)
  expect(read.status).toBe(200)
  const page = (await read.json()) as {
    events: { seq: number; type: string; payload: { thread: { comments: { id: string }[] } } }[]
    next: number
    more: boolean
  }
  expect(page.next).toBe(count)
  expect(page.more).toBe(false)
  expect(page.events.map((entry) => entry.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
  expect(page.events.every((entry) => entry.type === 'thread.created')).toBe(true)
  expect(new Set(page.events.map((entry) => entry.payload.thread.comments[0].id))).toEqual(
    new Set(writtenBodies.map((v) => v.openingCommentId)),
  )
  expect((await call(cast.commenter, `/api/artifacts/${cast.doc}/events`)).status).toBe(404)
})

test('D1 keeps another person’s reply on opening deletion, then removes an empty thread and redacts prior events', async () => {
  const path = `/api/artifacts/${cast.doc}/threads`
  const opened = await call(cast.owner, path, 'POST', {
    body: 'redact this opening',
    anchor: { excerpt: 'redact this anchor' },
  })
  const { threadId, openingCommentId } = (await opened.json()) as { threadId: string; openingCommentId: string }
  const threads = `/api/threads/${threadId}`
  const posted = await call(cast.commenter, `${threads}/replies`, 'POST', { body: 'keep this reply' })
  const { id } = (await posted.json()) as { id: string }
  const opening = `${threads}/comments/${openingCommentId}`
  const reply = `${threads}/comments/${id}`

  const reaction = await call(cast.commenter, `${opening}/reactions`, 'PUT', { emoji: '👍' })
  expect(reaction.status).toBe(200)
  expect(await reaction.json()).toMatchObject([{ emoji: '👍', count: 1, mine: true }])
  expect(await (await call(cast.owner, opening, 'DELETE')).json()).toEqual({ ok: true, removed: 'body' })
  // ほかの人の返信は、持ち主でも直せない。持ち主でない人（編集の人）は消せない（T2a-8。持ち主が消す道は下のテスト）。
  expect((await call(cast.owner, reply, 'PATCH', { body: 'rewrite' })).status).toBe(403)
  expect((await call(cast.editor, reply, 'DELETE')).status).toBe(403)
  expect(await (await call(cast.commenter, reply, 'DELETE')).json()).toEqual({ ok: true, removed: 'thread' })
  expect((await call(cast.owner, opening, 'PATCH', { body: 'no resurrection' })).status).toBe(404)
  const history = await (await call(cast.owner, `/api/artifacts/${cast.doc}/events`)).text()
  expect(history).not.toContain('redact this opening')
  expect(history).not.toContain('redact this anchor')
  expect(history).not.toContain('keep this reply')
  expect(history).toContain('thread.deleted')
})

test("D1: the owner deletes someone else's comment; the event says so, without the text (T2a-8)", async () => {
  const path = `/api/artifacts/${cast.doc}/threads`
  const opened = await call(cast.commenter, path, 'POST', { body: 'spam by commenter' })
  const { threadId, openingCommentId } = (await opened.json()) as { threadId: string; openingCommentId: string }
  const res = await call(cast.owner, `/api/threads/${threadId}/comments/${openingCommentId}`, 'DELETE')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, removed: 'thread', byOwner: true })
  const page = (await (await call(cast.owner, `/api/artifacts/${cast.doc}/events?after=0&limit=500`)).json()) as {
    events: { type: string; payload: Record<string, unknown>; actor: { userId: string } }[]
  }
  const removal = page.events.find((e) => e.type === 'thread.deleted' && e.payload.threadId === threadId)
  expect(removal?.payload).toEqual({ threadId, byOwner: true, authorId: cast.commenter })
  expect(removal?.actor.userId).toBe(cast.owner)
  expect(JSON.stringify(page.events)).not.toContain('spam by commenter')
})
