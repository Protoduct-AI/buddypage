// TL-3: 公開共有中のスライドへの、エージェントの書き込みの承認（SPEC v07 5.4 の TL-3、3章「承認」: 結びつけるのは名指しした
// 単位の番号、行き先の番号、`meta_rev`。下見は「どのスライドのどの欄が、どう変わるか」）。
// 本物の OAuth の層と `/mcp` の入口、本物の部屋、本物の承認の経路（ボードの approvals.board.test.ts と同じ組み立て）。
import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { editSlidesRoom } from '../slides/ops/room-edit'
import { holdNextAccess, makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createApprovalRoutes, parseContentChange } from './approvals'
import { createShareRoutes } from './shares'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: テストの中で、答えの JSON をゆるく読む
type Loose = any

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  await seedShare(w.db, { artifactId: deck, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = {
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  }
  w.setEnv(env)
  const hooks: { beforeEdit: (() => Promise<void>) | null } = { beforeEdit: null }
  const editCalls: Record<string, unknown>[] = []
  const approvalRoutes = createApprovalRoutes({
    now: () => Date.now(),
    shareRoutes: createShareRoutes(),
    async editSlidesRoom(e, id, person, body) {
      editCalls.push(body)
      if (hooks.beforeEdit) await hooks.beforeEdit()
      return editSlidesRoom(e, id, person, body)
    },
  })
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', async (c, next) => {
    const who = people.get(c.req.header('x-who') ?? '')
    if (!who) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', w.db)
    c.set('person', who)
    return next()
  })
  app.route('/api', approvalRoutes)
  const call = async (who: Person, method: string, path: string, body?: unknown) => {
    const name = `p${people.size}`
    people.set(name, who)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'x-who': name, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env as never,
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Loose }
  }
  const key = (who: string, scopes: Parameters<McpWorld['key']>[1] = ['artifacts:read', 'artifacts:write']) =>
    w.key(who, scopes)
  const room = async () =>
    (await readRoom({ ROOM: rooms.binding }, deck, { userId: cast.owner, kind: 'slides' })) as Loose
  const person = async (body: Record<string, unknown>) => {
    const r = await editSlidesRoom({ ROOM: rooms.binding }, deck, session(cast.editor), body)
    expect(r.status).toBe(200)
    return r.body as Loose
  }
  const publish = async () => {
    await seedLinkShare(w.db, { artifactId: deck, createdBy: cast.owner })
    w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(deck)
  }
  const audit = (action: string) =>
    w.d1.sqlite.query('SELECT actor_via, detail FROM audit_log WHERE action = ?').all(action) as {
      actor_via: string
      detail: string
    }[]
  return { w, cast, deck, rooms, env, hooks, editCalls, call, key, room, person, publish, audit }
}
type Setup = Awaited<ReturnType<typeof setup>>

/** 3枚を置いてから、公開する。 */
async function seededAndPublished(s: Setup) {
  const owner = await s.key(s.cast.owner)
  const made = await s.w.callTool(owner, 'slides_edit', {
    id: s.deck,
    base_version: 0,
    ops: [
      { op: 'add_slide', layout: 'title', slots: { title: 'Plan', subtitle: '2027' } },
      { op: 'add_slide', layout: 'content', slots: { title: 'Goals', body: '- one\n- two' } },
      { op: 'add_slide', layout: 'content', slots: { title: 'Risks', body: 'None yet' } },
    ],
  })
  expect(made.error).toBeNull()
  const ids = (made.data as Loose).results.map((r: { slide: string }) => r.slide) as [string, string, string]
  await s.publish()
  return { owner, ids }
}

async function ask(s: Setup, owner: string, ops: Loose[], extra: Record<string, unknown> = {}) {
  const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
  const edit = await s.w.callTool(owner, 'slides_edit', { id: s.deck, base_version: read.data?.version, ops, ...extra })
  expect(edit.error).toBeNull()
  expect(edit.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
  return { id: String(edit.data?.approvalId), version: read.data?.version as number }
}

const approve = async (s: Setup, id: string, who = s.cast.owner) => {
  const view = await s.call(session(who), 'GET', `/approvals/${id}`)
  if (view.status !== 200) return view
  return s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: view.body.approval.changeHash })
}

const titles = async (s: Setup) =>
  ((await s.room()).slides as Loose[]).map((x) => JSON.stringify(x.slots[0].nodes).match(/"text":"([^"]*)"/)?.[1])

describe('approval of slide changes on a publicly shared deck', () => {
  test('nothing changes without approval; the approval shows which slot of which slide changes, from what to what; approving writes once', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const before = await s.room()
    const a = await ask(s, owner, [
      { op: 'set_slot', slide: ids[1], slot: 'title', markdown: 'Goals for 2027' },
      { op: 'add_slide', after: ids[2], layout: 'section', slots: { title: 'Q&A' } },
      { op: 'set_layout', slide: ids[2], layout: 'title' },
    ])
    expect((await s.room()).rev).toBe(before.rev)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    expect(view.status).toBe(200)
    const change = view.body.approval.change
    expect(change.kind).toBe('slides.edit')
    expect(change.summary).toEqual({ added: 1, edited: 2, moved: 0, deleted: 0 })
    const edited = change.changes.find((c: Loose) => c.slide === ids[1])
    expect(edited).toMatchObject({
      change: 'edit',
      number: 2,
      slots: [{ name: 'title', before: 'Goals', after: 'Goals for 2027' }],
    })
    const lay = change.changes.find((c: Loose) => c.slide === ids[2])
    expect(lay).toMatchObject({ change: 'edit', layout: 'title', layoutBefore: 'content' })
    expect(change.changes.find((c: Loose) => c.change === 'add')).toMatchObject({
      number: 4,
      layout: 'section',
      slots: [{ name: 'title', before: null, after: 'Q&A' }],
    })
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    expect(done.body.approval.state).toBe('approved')
    expect(await titles(s)).toEqual(['Plan', 'Goals for 2027', 'Risks', 'Q&A'])
    expect(s.editCalls).toHaveLength(1)
    expect(s.editCalls[0]).toMatchObject({ expect_meta_rev: expect.any(Number), expect_slides: expect.any(Object) })
    const rows = s.audit('slides.edit')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.actor_via).toBe('api_key')
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toMatchObject({ approvedBy: s.cast.owner })
    // 2回目の承認は何もしない。
    const again = await approve(s, a.id)
    expect(again.status).toBe(409)
    expect(await titles(s)).toEqual(['Plan', 'Goals for 2027', 'Risks', 'Q&A'])
  })

  test('the target (the slide placed after) moved after the approval was asked: not carried out', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'add_slide', after: ids[0], layout: 'section', slots: { title: 'New' } }])
    const st = await s.room()
    await s.person({ base_version: st.rev, ops: [{ op: 'move_slide', slide: ids[0], after: ids[2] }] })
    const done = await approve(s, a.id)
    expect(done.status).toBe(409)
    expect(done.body.approval.state).toBe('invalid')
    expect(done.body.approval.invalidReason).toBe('content_changed')
    expect((await s.room()).slides).toHaveLength(3)
  })

  test('the named slot changed after asking: not carried out; a change in another slot does not stop it', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_slot', slide: ids[1], slot: 'body', markdown: '- agent' }])
    let st = await s.room()
    await s.person({
      base_version: st.rev,
      ops: [{ op: 'set_slot', slide: ids[1], slot: 'body', markdown: '- person' }],
    })
    const no = await approve(s, a.id)
    expect(no.body.approval.state).toBe('invalid')
    expect(JSON.stringify((await s.room()).slides[1].slots[1].nodes)).toContain('person')
    // 別の欄（同じスライドの題）が変わっても、承認は生きる。
    const b = await ask(s, owner, [{ op: 'set_slot', slide: ids[1], slot: 'body', markdown: '- agent' }])
    st = await s.room()
    await s.person({
      base_version: st.rev,
      ops: [{ op: 'set_slot', slide: ids[1], slot: 'title', markdown: 'Goals!' }],
    })
    await s.person({ base_version: st.rev + 1, ops: [{ op: 'set_slot', slide: ids[2], slot: 'body', markdown: 'x' }] })
    const yes = await approve(s, b.id)
    expect(yes.status).toBe(200)
    expect(JSON.stringify((await s.room()).slides[1].slots[1].nodes)).toContain('agent')
  })

  test('a change that lands between the owner approving and the room writing is caught too; the slide being deleted too', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_layout', slide: ids[1], layout: 'two_column' }])
    s.hooks.beforeEdit = async () => {
      s.hooks.beforeEdit = null
      const st = await s.room()
      await s.person({ base_version: st.rev, ops: [{ op: 'delete_slide', slide: ids[1] }] })
    }
    const done = await approve(s, a.id)
    expect(done.body.approval.state).toBe('invalid')
    expect(((await s.room()).slides as Loose[]).map((x) => x.id)).toEqual([ids[0], ids[2]])
  })

  test('sharing changing (meta_rev) after asking makes the approval unusable; nothing is written', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'delete_slide', slide: ids[2] }])
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.deck)
    const done = await approve(s, a.id)
    expect(done.status).toBe(409)
    expect((await s.room()).slides).toHaveLength(3)
  })

  test('the same idempotency key returns the same approval, and after approval the written result', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const ops = [{ op: 'duplicate_slide', slide: ids[0] }]
    const a = await ask(s, owner, ops, { idempotency_key: 'dup-1' })
    const b = await ask(s, owner, ops, { idempotency_key: 'dup-1' })
    expect(b.id).toBe(a.id)
    expect((await approve(s, a.id)).status).toBe(200)
    const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
    const after = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: a.version,
      ops,
      idempotency_key: 'dup-1',
    })
    expect(after.error).toBeNull()
    expect((after.data as Loose).status).toBeUndefined()
    expect((after.data as Loose).replayed).toBe(true)
    expect(((read.data as Loose).slides as Loose[]).length).toBe(4)
    expect((await s.room()).slides).toHaveLength(4)
  })

  test('a stored slides change with a bad shape is read as nothing (the approval is invalid)', () => {
    const good = {
      kind: 'slides.edit',
      request: { base_version: 1, ops: [{ op: 'delete_slide', slide: 'lAAAAAAAAAA' }] },
      idem: null,
      slideRevs: { lAAAAAAAAAA: 2 },
      preview: [{ slide: 'lAAAAAAAAAA', change: 'delete', number: 1, layout: 'title', slots: [] }],
      summary: { added: 0, edited: 0, moved: 0, deleted: 1 },
    }
    expect(parseContentChange('slides.edit', good)).not.toBeNull()
    for (const bad of [
      { ...good, kind: 'board.edit' },
      { ...good, slideRevs: { 'not an id': 1 } },
      { ...good, preview: [{ ...good.preview[0], layout: 'free' }] },
      { ...good, preview: [{ ...good.preview[0], slots: [{ name: 'notes', before: null, after: 'x' }] }] },
      { ...good, request: { base_version: 1, ops: [], extra: 1 } },
    ]) {
      expect(parseContentChange('slides.edit', bad)).toBeNull()
    }
  })
})

// TX-1b（守りの一覧 G7・N5）: 判定（公開でない）の後、部屋が書く前の聞き直しの間に公開リンクができたら、書かずに承認へ回る。
describe('a public link made between the check and the room write (G7)', () => {
  test('N5: the sharing changed after the check and before the room write: the check is done again and an approval is asked for', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: 0,
      ops: [
        { op: 'add_slide', layout: 'title', slots: { title: 'Plan', subtitle: '2027' } },
        { op: 'add_slide', layout: 'content', slots: { title: 'Goals', body: '- one' } },
      ],
    })
    expect(made.error).toBeNull()
    const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
    const before = await s.room()
    const hold = holdNextAccess(s.rooms.harness(s.deck))
    const pending = s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: read.data?.version,
      ops: [{ op: 'set_slot', slide: (made.data as Loose).results[1].slide, slot: 'body', markdown: '- agent' }],
    })
    await hold.reached
    await s.publish()
    hold.release()
    const edit = await pending
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    expect((await s.room()).rev).toBe(before.rev)
  })
})
