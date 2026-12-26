// TP-3: 公開共有中のページへの、エージェントの書き込みの承認（SPEC v07 4.7 の TP-3、3b 章の V7: 下見は「違う所だけ」（前後の
// 数行つき）。結びつけは、replace は `meta_rev` と実行の時の「ちょうど1か所」、rewrite・set_format は `meta_rev` とページの番号）。
// 本物の OAuth の層と `/mcp` の入口、本物の部屋、本物の承認の経路（スライドの approvals.slides.test.ts と同じ組み立て）。
import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { editPageRoom } from '../page/ops/room-edit'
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
  const page = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page', title: 'ページ' })
  await seedShare(w.db, { artifactId: page, userId: cast.editor, role: 'editor', createdBy: cast.owner })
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
    async editPageRoom(e, id, person, body) {
      editCalls.push(body)
      if (hooks.beforeEdit) await hooks.beforeEdit()
      return editPageRoom(e, id, person, body)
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
    (await readRoom({ ROOM: rooms.binding }, page, { userId: cast.owner, kind: 'page' })) as Loose
  const person = async (body: Record<string, unknown>) => {
    const r = await editPageRoom({ ROOM: rooms.binding }, page, session(cast.editor), body)
    expect(r.status).toBe(200)
    return r.body as Loose
  }
  const publish = async () => {
    await seedLinkShare(w.db, { artifactId: page, createdBy: cast.owner })
    w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(page)
  }
  const audit = (action: string) =>
    w.d1.sqlite.query('SELECT actor_via, detail FROM audit_log WHERE action = ?').all(action) as {
      actor_via: string
      detail: string
    }[]
  return { w, cast, page, rooms, env, hooks, editCalls, call, key, room, person, publish, audit }
}
type Setup = Awaited<ReturnType<typeof setup>>

const SOURCE = `${'<p>keep</p>\n'.repeat(40)}<p>Hello</p>\n${'<p>keep</p>\n'.repeat(40)}<p>World</p>\n`

/** ソースを入れてから、公開する。 */
async function seededAndPublished(s: Setup) {
  const owner = await s.key(s.cast.owner)
  const made = await s.w.callTool(owner, 'page_edit', {
    id: s.page,
    base_version: 0,
    ops: [{ op: 'rewrite', source: SOURCE }],
  })
  expect(made.error).toBeNull()
  await s.publish()
  return { owner }
}

async function ask(s: Setup, owner: string, ops: Loose[], extra: Record<string, unknown> = {}) {
  const read = await s.w.callTool(owner, 'page_read', { id: s.page })
  const edit = await s.w.callTool(owner, 'page_edit', { id: s.page, base_version: read.data?.version, ops, ...extra })
  expect(edit.error).toBeNull()
  expect(edit.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
  return { id: String(edit.data?.approvalId), version: read.data?.version as number }
}

const approve = async (s: Setup, id: string, who = s.cast.owner) => {
  const view = await s.call(session(who), 'GET', `/approvals/${id}`)
  if (view.status !== 200) return view
  return s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: view.body.approval.changeHash })
}

describe('approval of page changes on a publicly shared page', () => {
  test('nothing changes without approval; the approval shows only the changed places with a few lines and the format change; approving writes once', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const before = await s.room()
    const a = await ask(s, owner, [
      { op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' },
      { op: 'set_format', format: 'react' },
    ])
    expect((await s.room()).rev).toBe(before.rev)
    expect((await s.room()).source).toBe(SOURCE)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    expect(view.status).toBe(200)
    const change = view.body.approval.change
    expect(change.kind).toBe('page.edit')
    expect(change.boundToVersion).toBe(true)
    expect(change.format).toEqual({ before: 'html', after: 'react' })
    expect(change.summary).toEqual({ replaced: 1, rewritten: 0, format_set: 1 })
    expect(change.hunks).toHaveLength(1)
    // 変わった文字だけ（頭の同じ「H」は添えの側）。前後に3行まで。
    expect(change.hunks[0]).toMatchObject({ line: 41, removed: 'ello', added: 'i' })
    expect(change.hunks[0].context_before).toBe('<p>keep</p>\n<p>keep</p>\n<p>keep</p>\n<p>H')
    expect(change.hunks[0].context_after).toBe('</p>\n<p>keep</p>\n<p>keep</p>\n<p>keep</p>\n')
    // ソースの全部は見せない。
    expect(JSON.stringify(change).length).toBeLessThan(SOURCE.length)
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    expect(done.body.approval.state).toBe('approved')
    const after = await s.room()
    expect(after.source).toBe(SOURCE.replace('<p>Hello</p>', '<p>Hi</p>'))
    expect(after.format).toBe('react')
    expect(s.editCalls).toHaveLength(1)
    expect(s.editCalls[0]).toMatchObject({ expect_meta_rev: expect.any(Number), expect_page_rev: expect.any(Number) })
    const rows = s.audit('page.edit')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.actor_via).toBe('api_key')
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toMatchObject({ approvedBy: s.cast.owner })
    const again = await approve(s, a.id)
    expect(again.status).toBe(409)
    expect((await s.room()).source).toBe(after.source)
  })

  test('replace only: a person typing elsewhere after asking does not stop it (bound to meta_rev and "exactly one place")', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${a.id}`)
    expect(view.body.approval.change.boundToVersion).toBe(false)
    const st = await s.room()
    await s.person({ base_version: st.rev, ops: [{ op: 'replace', find: '<p>World</p>', replace: '<p>World!</p>' }] })
    const done = await approve(s, a.id)
    expect(done.status).toBe(200)
    const after = (await s.room()).source
    expect(after).toContain('<p>Hi</p>')
    expect(after).toContain('<p>World!</p>')
    expect(s.editCalls[0]?.expect_page_rev).toBeUndefined()
  })

  test('replace only: the text moved to another place (inside a script at the end) after asking: not carried out (review 1, must fix 1)', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
    const st = await s.room()
    // 人が、真ん中の <p>Hello</p> を消し、末尾の script の文字の中へ移した（ちょうど1か所のまま）。
    await s.person({
      base_version: st.rev,
      ops: [
        { op: 'replace', find: '<p>Hello</p>\n', replace: '' },
        {
          op: 'replace',
          find: '<p>World</p>\n',
          replace: '<p>World</p>\n<script>var msg = "<p>Hello</p>";</script>\n',
        },
      ],
    })
    const moved = (await s.room()).source
    const done = await approve(s, a.id)
    expect(done.status).toBe(409)
    expect(done.body.approval.state).toBe('invalid')
    expect(done.body.approval.invalidReason).toBe('content_changed')
    expect((await s.room()).source).toBe(moved)
    expect(s.editCalls[0]?.expect_anchors).toEqual([
      { op: 0, before: expect.stringMatching(/<p>keep<\/p>\n$/), after: expect.stringMatching(/^\n<p>keep<\/p>/) },
    ])
  })

  test('replace only: a change near the place (inside the 64 characters around it) stops it; farther away does not', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
    let st = await s.room()
    // 直前の行（64 字の内）を変える → 止まる。
    await s.person({
      base_version: st.rev,
      ops: [{ op: 'replace', find: '<p>keep</p>\n<p>Hello</p>', replace: '<p>kept</p>\n<p>Hello</p>' }],
    })
    expect((await approve(s, a.id)).body.approval.state).toBe('invalid')
    const b = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
    st = await s.room()
    // 10 行前（64 字の外）を変える → 通る。
    const src = st.source as string
    const at = src.indexOf('<p>Hello</p>') - 12 * 10
    expect(src.slice(at, at + 11)).toBe('<p>keep</p>')
    await s.person({
      base_version: st.rev,
      ops: [{ op: 'rewrite', source: `${src.slice(0, at)}<p>KEEP</p>${src.slice(at + 11)}` }],
    })
    expect((await approve(s, b.id)).status).toBe(200)
    expect((await s.room()).source).toContain('<p>Hi</p>')
  })

  test('replace only: "find" gone or duplicated after asking: not carried out, nothing written', async () => {
    for (const change of [
      { op: 'replace', find: '<p>Hello</p>', replace: '<p>changed by a person</p>' },
      { op: 'replace', find: '<p>World</p>', replace: '<p>World</p><p>Hello</p>' },
    ]) {
      const s = await setup()
      const { owner } = await seededAndPublished(s)
      const a = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
      const st = await s.room()
      await s.person({ base_version: st.rev, ops: [change] })
      const personal = (await s.room()).source
      const done = await approve(s, a.id)
      expect(done.status).toBe(409)
      expect(done.body.approval.state).toBe('invalid')
      expect(done.body.approval.invalidReason).toBe('content_changed')
      expect((await s.room()).source).toBe(personal)
    }
  })

  test('rewrite: the source changed by one character after asking: not carried out', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'rewrite', source: SOURCE.replace('<p>World</p>', '<p>Earth</p>') }])
    const st = await s.room()
    await s.person({ base_version: st.rev, ops: [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hello.</p>' }] })
    const done = await approve(s, a.id)
    expect(done.body.approval.state).toBe('invalid')
    expect(done.body.approval.invalidReason).toBe('content_changed')
    expect((await s.room()).source).toContain('<p>Hello.</p>')
    expect((await s.room()).source).toContain('<p>World</p>')
  })

  test('a change that lands between the owner approving and the room writing is caught too', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'set_format', format: 'svg' }])
    s.hooks.beforeEdit = async () => {
      s.hooks.beforeEdit = null
      const st = await s.room()
      await s.person({ base_version: st.rev, ops: [{ op: 'replace', find: '<p>World</p>', replace: 'x' }] })
    }
    const done = await approve(s, a.id)
    expect(done.body.approval.state).toBe('invalid')
    expect((await s.room()).format).toBe('html')
  })

  test('sharing changing (meta_rev) after asking makes the approval unusable; nothing is written', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const a = await ask(s, owner, [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }])
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.page)
    const done = await approve(s, a.id)
    expect(done.status).toBe(409)
    expect((await s.room()).source).toBe(SOURCE)
  })

  test('a change too large to show is refused without an approval: split it', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const read = await s.w.callTool(owner, 'page_read', { id: s.page })
    const huge = Array.from({ length: 12_000 }, (_, i) => `<p>row ${i}</p>`).join('\n')
    const edit = await s.w.callTool(owner, 'page_edit', {
      id: s.page,
      base_version: read.data?.version,
      ops: [{ op: 'rewrite', source: huge }],
    })
    expect(edit.error).toMatchObject({ error: 'approval_too_large', status: 413 })
    expect(String(edit.error?.fix)).toContain('replace')
    expect(s.w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
    expect((await s.room()).source).toBe(SOURCE)
  })

  test('the same idempotency key returns the same approval, and after approval the written result (not twice)', async () => {
    const s = await setup()
    const { owner } = await seededAndPublished(s)
    const ops = [{ op: 'replace', find: '<p>World</p>', replace: '<p>World</p>\n<p>World 2</p>' }]
    const a = await ask(s, owner, ops, { idempotency_key: 'twice-1' })
    const b = await ask(s, owner, ops, { idempotency_key: 'twice-1' })
    expect(b.id).toBe(a.id)
    expect((await approve(s, a.id)).status).toBe(200)
    const after = await s.w.callTool(owner, 'page_edit', {
      id: s.page,
      base_version: a.version,
      ops,
      idempotency_key: 'twice-1',
    })
    expect(after.error).toBeNull()
    expect((after.data as Loose).status).toBeUndefined()
    expect((after.data as Loose).replayed).toBe(true)
    expect((await s.room()).source.match(/World 2/g)).toHaveLength(1)
  })

  test('a stored page change with a bad shape is read as nothing (the approval is invalid)', () => {
    const good = {
      kind: 'page.edit',
      request: { base_version: 1, ops: [{ op: 'rewrite', source: 'x' }] },
      idem: null,
      pageRev: 3,
      anchors: [],
      preview: {
        format: null,
        hunks: [{ line: 1, lineAfter: 1, context_before: '', removed: 'a', added: 'x', context_after: '' }],
      },
      summary: { replaced: 0, rewritten: 1, format_set: 0 },
    }
    expect(parseContentChange('page.edit', good)).not.toBeNull()
    const replaceOnly = {
      ...good,
      request: { base_version: 1, ops: [{ op: 'replace', find: 'a', replace: 'b' }] },
      pageRev: null,
      anchors: [{ op: 0, before: 'x', after: 'y' }],
    }
    expect(parseContentChange('page.edit', replaceOnly)).not.toBeNull()
    // replace に前後の字が無い・数が合わない・長すぎる。
    for (const anchors of [
      [],
      [{ op: 1, before: '', after: '' }],
      [{ op: 0, before: 'x'.repeat(80), after: '' }],
      undefined,
    ]) {
      expect(parseContentChange('page.edit', { ...replaceOnly, anchors })).toBeNull()
    }
    for (const bad of [
      { ...good, kind: 'slides.edit' },
      // rewrite なのに、番号に結びついていない。
      { ...good, pageRev: null },
      { ...good, preview: { format: { before: 'html', after: 'markdown' }, hunks: [] } },
      { ...good, preview: { format: null, hunks: [{ ...good.preview.hunks[0], removed: 1 }] } },
      { ...good, preview: { format: null, hunks: [{ ...good.preview.hunks[0], line: 0 }] } },
      { ...good, request: { create: { format: 'html', source: 'x', extra: 1 } } },
      { ...good, summary: { replaced: 0, rewritten: 1 } },
    ]) {
      expect(parseContentChange('page.edit', bad)).toBeNull()
    }
  })
})

// TX-1b（守りの一覧 G7・N5）: 判定（公開でない）の後、部屋が書く前の聞き直しの間に公開リンクができたら、書かずに承認へ回る。
describe('a public link made between the check and the room write (G7)', () => {
  test('N5: the sharing changed after the check and before the room write: the check is done again and an approval is asked for', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'page_edit', {
      id: s.page,
      base_version: 0,
      ops: [{ op: 'rewrite', source: SOURCE }],
    })
    expect(made.error).toBeNull()
    const read = await s.w.callTool(owner, 'page_read', { id: s.page })
    const before = await s.room()
    const hold = holdNextAccess(s.rooms.harness(s.page))
    const pending = s.w.callTool(owner, 'page_edit', {
      id: s.page,
      base_version: read.data?.version,
      ops: [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }],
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
