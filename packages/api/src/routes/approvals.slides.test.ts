// TL-3: 公開共有中のスライドへの、エージェントの書き込みの承認（SPEC v07 5.4 の TL-3、3章「承認」: 結びつけるのは名指しした
// 単位の番号、行き先の番号、`meta_rev`。下見は「どのスライドのどの欄が、どう変わるか」）。
// 本物の OAuth の層と `/mcp` の入口、本物の部屋、本物の承認の経路（ボードの approvals.board.test.ts と同じ組み立て）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { approvals } from '../db/schema'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { editSlidesRoom } from '../slides/ops/room-edit'
import { holdNextAccess, makeRoomNamespace } from '../test/doc-kit'
import {
  CLOSED_TUNING,
  closeHtmlGate,
  HTML_ONLY_TUNING,
  HTML_TUNING,
  htmlOnlyGate,
  openHtmlGate,
  shutHtmlGate,
} from '../test/html-gate'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createApprovalRoutes, parseContentChange } from './approvals'
import { createShareRoutes } from './shares'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: テストの中で、答えの JSON をゆるく読む
type Loose = any

// M2: HTML のスライド・テーマ・CSS の承認を見るテストだけ `html: true` で、部屋（版 4）と本体の門を開ける。
afterEach(closeHtmlGate)

// `closed: true` は門が閉じた版 3（M3 より前、前のコードへ戻した時）。M3 から本番の設定は開いている。
async function setup(o: { html?: boolean; closed?: boolean } = {}) {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  await seedShare(w.db, { artifactId: deck, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  if (o.html) openHtmlGate()
  else if (o.closed) shutHtmlGate()
  // 写しを渡す（TJ-11 のテストが版 5 へ書き換えるので、共有の定数を汚さない）。
  const rooms = makeRoomNamespace(Room, w.db, { ...(o.html ? HTML_TUNING : o.closed ? CLOSED_TUNING : {}) })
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

  test('TQ-11: notes and a chapter wait for approval too; the preview shows the notes and the chapter from what to what; a person changing those notes stops it', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const before = await s.room()
    const a = await ask(s, owner, [
      { op: 'set_notes', slide: ids[1], markdown: 'Say **why**' },
      { op: 'set_chapter', slide: ids[1], title: 'Goals part' },
    ])
    expect((await s.room()).rev).toBe(before.rev)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    const change = view.body.approval.change
    expect(change.summary).toEqual({ added: 0, edited: 1, moved: 0, deleted: 0 })
    expect(change.changes[0]).toMatchObject({
      slide: ids[1],
      change: 'edit',
      slots: [{ name: 'notes', before: null, after: 'Say **why**' }],
      chapter: { before: null, after: 'Goals part' },
    })
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    const st = await s.room()
    expect(st.slides[1].chapter).toBe('Goals part')
    expect(JSON.stringify(st.slides[1].notes.nodes)).toContain('why')
    // 下見の後に人が同じノートを書いた: 承認しても書かれない。
    const b = await ask(s, owner, [{ op: 'set_notes', slide: ids[1], markdown: 'agent notes' }])
    await s.person({ base_version: st.rev, ops: [{ op: 'set_notes', slide: ids[1], markdown: 'person notes' }] })
    const no = await approve(s, b.id)
    expect(no.body.approval.state).toBe('invalid')
    expect(JSON.stringify((await s.room()).slides[1].notes.nodes)).toContain('person notes')
    // 下見の後に人が同じスライドの章を変えた: 承認しても書かれない。
    const c = await ask(s, owner, [{ op: 'set_chapter', slide: ids[1], title: 'Agent chapter' }])
    const st2 = await s.room()
    await s.person({ base_version: st2.rev, ops: [{ op: 'set_chapter', slide: ids[1], title: 'Person chapter' }] })
    const no2 = await approve(s, c.id)
    expect(no2.body.approval.state).toBe('invalid')
    expect((await s.room()).slides[1].chapter).toBe('Person chapter')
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
    const withNotes = {
      ...good,
      preview: [
        {
          ...good.preview[0],
          change: 'edit',
          slots: [{ name: 'notes', before: null, after: 'x' }],
          chapter: { before: 'A', after: null },
        },
      ],
    }
    expect(parseContentChange('slides.edit', withNotes)).not.toBeNull()
    for (const bad of [
      { ...good, kind: 'board.edit' },
      { ...good, slideRevs: { 'not an id': 1 } },
      { ...good, preview: [{ ...good.preview[0], layout: 'free' }] },
      { ...good, preview: [{ ...good.preview[0], slots: [{ name: 'footer', before: null, after: 'x' }] }] },
      { ...good, request: { base_version: 1, ops: [], extra: 1 } },
      { ...good, preview: [{ ...good.preview[0], chapter: { before: 'A' } }] },
      { ...good, preview: [{ ...good.preview[0], chapter: { before: 'A', after: 1 } }] },
      { ...good, preview: [{ ...good.preview[0], chapter: { before: null, after: null, extra: 1 } }] },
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

// TG-3: HTML のスライドのソース・テーマ・共通の CSS の変化も、承認する人に見える（SPEC_slides_ext_v02 7.2「下見はソースの
// 文字の違い」）。承認の後でデッキ（テーマ・CSS）が変わったら、実行しない。
describe('approval of HTML slide, theme and CSS changes (TG-3)', () => {
  const colors = { bg: '#ffffff', text: '#111111', muted: '#555555', accent: '#1d4ed8', onAccent: '#ffffff' }

  test('the preview shows what changes in an HTML source, the theme keys and the shared CSS; approving writes them', async () => {
    const s = await setup({ html: true })
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: 0,
      ops: [{ op: 'add_slide', layout: 'html', html: '<h1>Revenue</h1>\n<p>42</p>\n' }],
    })
    expect(made.error).toBeNull()
    const htmlId = (made.data as Loose).results[0].slide as string
    await s.publish()
    const a = await ask(s, owner, [
      { op: 'replace_html', slide: htmlId, find: '42', replace: '<script>x()</script>43' },
      { op: 'add_slide', layout: 'html', html: '<h2>New one</h2>' },
      { op: 'set_theme', theme: { colors } },
      { op: 'set_css', css: 'h1 { margin: 0; }' },
    ])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    expect(view.status).toBe(200)
    const change = view.body.approval.change
    const edited = change.changes.find((c: Loose) => c.slide === htmlId)
    expect(edited).toMatchObject({ change: 'edit', layout: 'html', slots: [] })
    expect(edited.html[0]).toMatchObject({ removed: '42', added: '<script>x()</script>43' })
    const added = change.changes.find((c: Loose) => c.change === 'add')
    expect(added).toMatchObject({ layout: 'html' })
    expect(added.html[0].added).toContain('<h2>New one</h2>')
    expect(change.deck.theme).toEqual([{ key: 'colors', before: null, after: JSON.stringify(colors) }])
    expect(change.deck.css[0]).toMatchObject({ removed: '', added: 'h1 { margin: 0; }' })
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    expect(done.body.approval.state).toBe('approved')
    const r = await s.room()
    expect(r.slides.find((x: Loose) => x.id === htmlId).html).toContain('<script>x()</script>43')
    expect(r.theme).toEqual({ colors })
    expect(r.css).toBe('h1 { margin: 0; }')
  })

  test('a theme or CSS change by a person after the request makes a set_css approval stale; nothing is written', async () => {
    const s = await setup({ html: true })
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_css', css: 'p { margin: 0; }' }])
    const now = await s.room()
    await s.person({ base_version: now.rev, ops: [{ op: 'set_theme', theme: { radius: 'none' } }] })
    const done = await approve(s, a.id)
    expect(done.body.approval.state).not.toBe('approved')
    expect((await s.room()).css).toBe('')
  })

  test('a CSS change by a person after a set_theme request makes the approval stale (only the deck rev guards set_theme); nothing is written', async () => {
    const s = await setup({ html: true })
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_theme', theme: { radius: 'none' } }])
    const now = await s.room()
    await s.person({ base_version: now.rev, ops: [{ op: 'set_css', css: 'p { margin: 0; }' }] })
    const done = await approve(s, a.id)
    expect(done.body.approval.state).not.toBe('approved')
    expect((await s.room()).theme).toEqual({})
  })

  test('a large HTML slide (over the preview size) can still be deleted or duplicated on a public deck; the preview shows its head', async () => {
    const s = await setup({ html: true })
    const owner = await s.key(s.cast.owner)
    const big = `<h1>Big</h1>\n<p>${'a '.repeat(60_000)}</p>\n`
    const made = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: 0,
      ops: [{ op: 'add_slide', layout: 'html', html: big }],
    })
    expect(made.error).toBeNull()
    const htmlId = (made.data as Loose).results[0].slide as string
    await s.publish()
    for (const op of [
      { op: 'duplicate_slide', slide: htmlId },
      { op: 'delete_slide', slide: htmlId },
    ]) {
      const a = await ask(s, owner, [op])
      const shown = JSON.stringify((await s.w.db.select().from(approvals).where(eq(approvals.id, a.id)))[0])
      expect(shown).toContain('more characters')
      expect(shown.length).toBeLessThan(200_000)
    }
    // 新しい中身（写しでない）は、全部を見せる: 大きすぎれば、今までどおり下見の上限で断る
    const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
    const add = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: read.data?.version,
      ops: [{ op: 'add_slide', layout: 'html', html: `<p>${'b '.repeat(60_000)}</p>` }],
    })
    expect(JSON.stringify(add)).toContain('approval_too_large')
  })

  for (const change of ['set_html', 'delete_slide'] as const) {
    test(`add_slide with the same source as a large slide shows only its head; ${change} on the original makes the approval stale`, async () => {
      const s = await setup({ html: true })
      const owner = await s.key(s.cast.owner)
      const big = `<h1>Big</h1>\n<p>${'a '.repeat(60_000)}</p>\n<p>SECRET-TAIL</p>\n`
      const made = await s.w.callTool(owner, 'slides_edit', {
        id: s.deck,
        base_version: 0,
        ops: [{ op: 'add_slide', layout: 'html', html: big }],
      })
      expect(made.error).toBeNull()
      const original = (made.data as Loose).results[0].slide as string
      await s.publish()
      const a = await ask(s, owner, [{ op: 'add_slide', layout: 'html', html: big }])
      // 人に見せる下見（変更の行）だけを見る。保存した依頼の全文は、実行のためにあるので比べない。
      const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
      const shown = JSON.stringify(view.body.approval.change.changes)
      expect(shown).toContain('more characters')
      expect(shown).not.toContain('SECRET-TAIL')
      const now = await s.room()
      await s.person({
        base_version: now.rev,
        ops: [
          change === 'set_html'
            ? { op: 'set_html', slide: original, html: '<h1>Big</h1><p>cleaned</p>' }
            : { op: 'delete_slide', slide: original },
        ],
      })
      const done = await approve(s, a.id)
      expect(done.body.approval.state).not.toBe('approved')
      expect(JSON.stringify(await s.room())).not.toContain('SECRET-TAIL')
    })
  }

  test('an approval whose stored request would not fit one D1 row is refused before it is asked for', async () => {
    const s = await setup({ html: true })
    const owner = await s.key(s.cast.owner)
    const ids: string[] = []
    for (let i = 0; i < 8; i++) {
      const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
      const made = await s.w.callTool(owner, 'slides_edit', {
        id: s.deck,
        base_version: read.data?.version,
        ops: [{ op: 'add_slide', layout: 'html', html: `<p>${i}</p>${'x'.repeat(240_000)}` }],
      })
      expect(made.error).toBeNull()
      ids.push((made.data as Loose).results[0].slide as string)
    }
    await s.publish()
    const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
    const edit = await s.w.callTool(owner, 'slides_edit', {
      id: s.deck,
      base_version: read.data?.version,
      ops: ids.map((slide, i) => ({ op: 'set_html', slide, html: `<p>${i}!</p>${'x'.repeat(240_000)}` })),
    })
    expect(JSON.stringify(edit)).toContain('approval_too_large')
    expect(JSON.stringify(edit)).toContain('bytes to keep for the approval')
  })
})

describe('M2: with the gate closed (rules version 3) an agent request for HTML slides, the theme or CSS on a public deck makes no approval', () => {
  test('each HTML op is refused with html_not_enabled before an approval is made; a layout change still asks', async () => {
    const s = await setup({ closed: true })
    const { owner, ids } = await seededAndPublished(s)
    const rows = () => s.w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get() as { n: number }
    const before = rows().n
    for (const op of [
      { op: 'add_slide', layout: 'html', html: '<h2>New one</h2>' },
      { op: 'set_html', slide: ids[0], html: '<h1>A</h1>' },
      { op: 'replace_html', slide: ids[0], find: 'A', replace: 'B' },
      { op: 'set_theme', theme: { radius: 'none' } },
      { op: 'set_css', css: 'h1 { margin: 0; }' },
      { op: 'set_layout', slide: ids[0], layout: 'html' },
    ]) {
      const read = await s.w.callTool(owner, 'slides_read', { id: s.deck })
      const edit = await s.w.callTool(owner, 'slides_edit', { id: s.deck, base_version: read.data?.version, ops: [op] })
      expect(edit.error).toMatchObject({ error: 'html_not_enabled' })
    }
    expect(rows().n).toBe(before)
    await ask(s, owner, [{ op: 'set_notes', slide: ids[1], markdown: 'Say hi' }])
    expect(rows().n).toBe(before + 1)
  })
})

describe('TJ-11: an approval asked for a layout change before version 5 is not carried out after it', () => {
  test('approving it gives approval_invalid with the cause layout_removed; the room is not called and nothing is written', async () => {
    const s = await setup()
    const { owner, ids } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_slot', slide: ids[1], slot: 'title', markdown: 'Aims' }])
    const b = await ask(s, owner, [{ op: 'add_slide', layout: 'content', slots: { title: 'More' } }])
    // M4 の後（版 5）に、承認を押す。
    htmlOnlyGate()
    Object.assign(s.rooms.tuning, HTML_ONLY_TUNING)
    const calls = s.editCalls.length
    for (const id of [a.id, b.id]) {
      const done = await approve(s, id)
      expect(done.status).toBe(409)
      expect(done.body).toMatchObject({ error: 'approval_invalid', cause: 'layout_removed' })
      expect(done.body.fix).toContain('again')
    }
    expect(s.editCalls.length).toBe(calls)
    expect((await s.room()).slides).toHaveLength(3)
  })
})
