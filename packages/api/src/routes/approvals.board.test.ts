// T3a-4: 公開共有中のボードへの、エージェントの書き込みの承認（SPEC v06 3章 T3a-4、2.5、3a 章 R3）。
// 本物の OAuth の層と `/mcp` の入口（mcp-kit）、本物の部屋（room.ts を偽の実行環境に載せたもの）、本物の承認の経路。
// 人の書き込みは、部屋の書く口を人（セッション）として呼ぶ（承認なしで書ける道）。
import { describe, expect, mock, test } from 'bun:test'
import type { BoardElement } from '@app/board'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { editBoardRoom } from '../board/ops/room-edit'
import { onError } from '../db/client'
import { apiKeys, users } from '../db/schema'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { holdNextAccess, makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createApprovalRoutes } from './approvals'
import { createShareRoutes } from './shares'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: テストの中で、答えの JSON をゆるく読む
type Loose = any

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const board = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board', title: '計画' })
  await seedShare(w.db, { artifactId: board, userId: cast.editor, role: 'editor', createdBy: cast.owner })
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
    async editBoardRoom(e, id, person, body) {
      editCalls.push(body)
      if (hooks.beforeEdit) await hooks.beforeEdit()
      return editBoardRoom(e, id, person, body)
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
  const state = async () => {
    const r = (await readRoom({ ROOM: rooms.binding }, board, { userId: cast.owner, kind: 'board' })) as Loose
    return r as { rev: number; elements: BoardElement[] }
  }
  const person = async (body: Record<string, unknown>) => {
    const r = await editBoardRoom({ ROOM: rooms.binding }, board, session(cast.editor), body)
    expect(r.status).toBe(200)
    return r.body as Loose
  }
  /** 公開リンクを作る（共有の経路と同じく、meta_rev を1つ進める）。 */
  const publish = async () => {
    await seedLinkShare(w.db, { artifactId: board, createdBy: cast.owner })
    w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(board)
  }
  const audit = (action: string) =>
    w.d1.sqlite.query('SELECT actor_via, detail FROM audit_log WHERE action = ?').all(action) as {
      actor_via: string
      detail: string
    }[]
  return { w, cast, board, rooms, env, hooks, editCalls, call, key, state, person, publish, audit }
}

type Setup = Awaited<ReturnType<typeof setup>>

/** セクション2つ（付箋つき）を置いてから、公開する。 */
async function seededAndPublished(s: Setup) {
  const owner = await s.key(s.cast.owner)
  const made = await s.w.callTool(owner, 'board_edit', {
    id: s.board,
    base_version: 0,
    ops: [
      {
        op: 'add_unit',
        unit: { type: 'section', id: 'sec_a', title: '課題', notes: [{ id: 'n_a1', text: '一つ目' }] },
      },
      { op: 'add_unit', unit: { type: 'section', id: 'sec_b', title: '案', notes: ['別の付箋'] } },
    ],
  })
  expect(made.error).toBeNull()
  await s.publish()
  return owner
}

const noteTexts = (els: BoardElement[]) =>
  els
    .filter((e) => e.type === 'text' && (e.customData as Loose)?.sem?.kind === 'note-text')
    .map((e) => e.originalText ?? e.text)

async function ask(s: Setup, owner: string, ops: Loose[], extra: Record<string, unknown> = {}) {
  const read = await s.w.callTool(owner, 'board_read', { id: s.board })
  const edit = await s.w.callTool(owner, 'board_edit', { id: s.board, base_version: read.data?.version, ops, ...extra })
  expect(edit.error).toBeNull()
  expect(edit.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
  return { id: String(edit.data?.approvalId), version: read.data?.version as number }
}

const approve = async (s: Setup, id: string, who = s.cast.owner) => {
  const view = await s.call(session(who), 'GET', `/approvals/${id}`)
  if (view.status !== 200) return view
  return s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: view.body.approval.changeHash })
}

describe('board_edit on a publicly shared board', () => {
  test('nothing changes without approval; the approval lists the kind and text of each element; approving writes once', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const rev = (await s.state()).rev
    const { id } = await ask(s, owner, [
      { op: 'add_note', section: 'sec_a', text: '新しい付箋 <script>alert(1)</script>' },
      { op: 'patch', id: 'sec_b', props: { name: '案（直した）' } },
    ])
    expect((await s.state()).rev).toBe(rev)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${id}`)
    expect(view.status).toBe(200)
    const change = view.body.approval.change
    expect(change).toMatchObject({ kind: 'board.edit', create: false })
    const rows = change.changes as Loose[]
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          change: 'add',
          type: 'text',
          kind: 'note-text',
          text: '新しい付箋 <script>alert(1)</script>',
        }),
        expect.objectContaining({ change: 'add', type: 'rectangle', kind: 'note' }),
        expect.objectContaining({ change: 'edit', type: 'frame', kind: 'section', text: '案（直した）' }),
      ]),
    )
    expect(change.summary.added).toBe(2)
    // 持ち主でない人は決められない。
    expect([403, 404]).toContain((await approve(s, id, s.cast.editor)).status)
    const ok = await approve(s, id)
    expect(ok.status).toBe(200)
    expect(ok.body.approval.state).toBe('approved')
    const after = await s.state()
    expect(after.rev).toBeGreaterThan(rev)
    expect(noteTexts(after.elements)).toContain('新しい付箋 <script>alert(1)</script>')
    // 実行には、要素ごとの番号と meta_rev が添えられた（R3）。
    expect(s.editCalls[0]).toMatchObject({ expect_meta_rev: expect.any(Number) })
    expect(Object.keys(s.editCalls[0]?.expect_elements as object)).toEqual(expect.arrayContaining(['sec_a', 'sec_b']))
    // 2回目の承認は無い（1回きり）。
    const again = await approve(s, id)
    expect(again.status).toBe(409)
    expect((await s.state()).rev).toBe(after.rev)
    // 変更の記録: だれが＝頼んだエージェント、承認した人は細目。
    const rec = s.audit('board.edit')
    expect(rec.length).toBe(1)
    expect(rec[0]?.actor_via).toBe('api_key')
    expect(JSON.parse(rec[0]?.detail ?? '{}')).toMatchObject({ approvedBy: s.cast.owner })
  })

  test('the approved write carries the agent name for the writing mark, never the key name (T3a-6 W18)', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    await s.w.db.update(apiKeys).set({ name: '社外秘の鍵の名前' }).where(eq(apiKeys.userId, s.cast.owner))
    await s.w.db.update(users).set({ name: 'うめ' }).where(eq(users.id, s.cast.owner))
    const { id } = await ask(s, owner, [{ op: 'add_note', section: 'sec_a', text: '承認の後' }])
    expect((await approve(s, id)).status).toBe(200)
    expect(s.editCalls[0]).toMatchObject({ agent: { name: 'うめ' } })
    expect(JSON.stringify(s.editCalls)).not.toContain('社外秘の鍵の名前')
  })

  // R3: 承認の後、実行の前に、行き先（足すセクション）・名指しした要素が変わったら、実行しない。
  const stale: [string, (s: Setup, version: number) => Promise<void>][] = [
    [
      'the target section moved',
      async (s, v) => {
        await s.person({ base_version: v, ops: [{ op: 'move', id: 'sec_a', x: 3000, y: 3000 }] })
      },
    ],
    [
      'the target section was renamed',
      async (s, v) => {
        await s.person({ base_version: v, ops: [{ op: 'patch', id: 'sec_a', props: { name: '名前を変えた' } }] })
      },
    ],
    [
      'the target section was deleted',
      async (s, v) => {
        await s.person({ base_version: v, ops: [{ op: 'delete', id: 'sec_a' }] })
      },
    ],
  ]
  for (const [name, change] of stale) {
    test(`R3: when ${name} after the approval was asked, it is not carried out`, async () => {
      const s = await setup()
      const owner = await seededAndPublished(s)
      const { id, version } = await ask(s, owner, [{ op: 'add_note', section: 'sec_a', text: '入れたい付箋' }])
      await change(s, version)
      const before = await s.state()
      const res = await approve(s, id)
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({
        error: 'approval_invalid',
        approval: { state: 'invalid', invalidReason: 'content_changed' },
      })
      const after = await s.state()
      expect(after.rev).toBe(before.rev)
      expect(noteTexts(after.elements)).not.toContain('入れたい付箋')
    })
  }

  test('R3: a change that lands between the owner approving and the room writing is caught too', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const { id, version } = await ask(s, owner, [{ op: 'add_note', section: 'sec_a', text: '入れたい付箋' }])
    s.hooks.beforeEdit = async () => {
      s.hooks.beforeEdit = null
      await s.person({ base_version: version, ops: [{ op: 'move', id: 'sec_a', x: 2500, y: 10 }] })
    }
    const res = await approve(s, id)
    expect(res.status).toBe(409)
    expect(res.body.cause).toBe('approval_stale')
    expect(noteTexts((await s.state()).elements)).not.toContain('入れたい付箋')
  })

  test('R3: the named element changed (set_text on a note a person then edited) is not carried out', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const { id, version } = await ask(s, owner, [{ op: 'set_text', id: 'n_a1', text: 'エージェントの文' }])
    await s.person({ base_version: version, ops: [{ op: 'set_text', id: 'n_a1', text: '人の文' }] })
    const res = await approve(s, id)
    expect(res.status).toBe(409)
    expect(res.body.approval.invalidReason).toBe('content_changed')
    expect(noteTexts((await s.state()).elements)).toContain('人の文')
  })

  test('R3: sharing or the title changing (meta_rev) makes the approval invalid', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const { id } = await ask(s, owner, [{ op: 'add_note', section: 'sec_a', text: '入れたい付箋' }])
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.board)
    const res = await approve(s, id)
    expect(res.status).toBe(409)
    expect(res.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'meta_rev_changed' })
    expect(noteTexts((await s.state()).elements)).not.toContain('入れたい付箋')
  })

  test('a change elsewhere on the board does not stop it (positions are outside what is approved)', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const { id, version } = await ask(s, owner, [{ op: 'add_note', section: 'sec_a', text: '入れたい付箋' }])
    await s.person({ base_version: version, ops: [{ op: 'patch', id: 'sec_b', props: { name: 'ほかのセクション' } }] })
    const res = await approve(s, id)
    expect(res.status).toBe(200)
    expect(noteTexts((await s.state()).elements)).toContain('入れたい付箋')
  })

  test('the same idempotency key returns the same approval, and after approval the written result (no second write)', async () => {
    const s = await setup()
    const owner = await seededAndPublished(s)
    const ops = [{ op: 'add_note', section: 'sec_a', text: '一度だけ' }]
    const first = await ask(s, owner, ops, { idempotency_key: 'k-board-1' })
    const second = await s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: first.version,
      ops,
      idempotency_key: 'k-board-1',
    })
    expect(second.data?.approvalId).toBe(first.id)
    expect((await approve(s, first.id)).status).toBe(200)
    const third = await s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: first.version,
      ops,
      idempotency_key: 'k-board-1',
    })
    expect(third.error).toBeNull()
    expect(third.data?.status).toBeUndefined()
    expect(noteTexts((await s.state()).elements).filter((t) => t === '一度だけ').length).toBe(1)
    const other = await s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: first.version,
      ops: [{ op: 'add_note', text: '別' }],
      idempotency_key: 'k-board-1',
    })
    expect(other.error).toMatchObject({ error: 'idempotency_key_reused' })
  })

  test('a change too large to show (more than 1,000 elements to check) is refused without an approval', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const notes = Array.from({ length: 300 }, (_, i) => `付箋 ${i}`)
    let version = 0
    for (const sec of ['s1', 's2']) {
      const r = await s.w.callTool(owner, 'board_edit', {
        id: s.board,
        base_version: version,
        ops: [{ op: 'add_unit', unit: { type: 'section', id: sec, title: sec, notes } }],
      })
      expect(r.error).toBeNull()
      version = r.data?.version as number
    }
    await s.publish()
    const big = await s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: version,
      ops: [
        { op: 'delete', id: 's1' },
        { op: 'delete', id: 's2' },
      ],
    })
    expect(big.error).toMatchObject({ error: 'approval_too_large', status: 413 })
    expect(s.w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
    expect((await s.state()).rev).toBe(version)
  })
})

// TX-1b（守りの一覧 G7・N5）: 判定（公開でない）の後、部屋が書く前の聞き直しの間に公開リンクができたら、書かずに承認へ回る。
describe('a public link made between the check and the room write (G7)', () => {
  test('N5: the sharing changed after the check and before the room write: the check is done again and an approval is asked for', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: 0,
      ops: [
        {
          op: 'add_unit',
          unit: { type: 'section', id: 'sec_a', title: '課題', notes: [{ id: 'n_a1', text: 'すき間' }] },
        },
      ],
    })
    expect(made.error).toBeNull()
    const read = await s.w.callTool(owner, 'board_read', { id: s.board })
    const hold = holdNextAccess(s.rooms.harness(s.board))
    const pending = s.w.callTool(owner, 'board_edit', {
      id: s.board,
      base_version: read.data?.version,
      ops: [{ op: 'set_text', id: 'n_a1', text: '公開された' }],
    })
    await hold.reached
    await s.publish()
    hold.release()
    const edit = await pending
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    expect(noteTexts((await s.state()).elements)).toEqual(['すき間'])
  })
})
