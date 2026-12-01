// T2a-13: 文書の書き込みと、版の復元の承認（SPEC v05 3章 T2a-13 の判定、v04 7.4）。
// 本物の OAuth の層と `/mcp` の入口（mcp-kit）、本物の部屋（room.ts を偽の実行環境に載せたもの。test/doc-kit.ts）、
// 本物の承認の経路（approvals.ts）と共有の経路（shares.ts）。行き先の形は新しい形（エディター）。
import { describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { textOf } from '@app/editor'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { apiKeys, approvals as approvalsTable, shares } from '../db/schema'
import { seedCast, seedLinkShare } from '../db/seed'
import { withVersionDoc } from '../doc/read/form'
import { readRoom } from '../doc/read/room'
import { readDocContent } from '../doc/read/tabs'
import { editRoom } from '../doc/room-edit'
import { createDocCreateTool } from '../mcp/tools/doc-create'
import { STAGE1_TOOLS } from '../mcp/tools'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { holdNextAccess, makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'
import { APPROVAL_PREVIEW_MAX_CHARS, APPROVAL_TTL_MS, createApprovalRoutes } from './approvals'
import { createPublicRoutes } from './public'
import { createShareRoutes } from './shares'

const Room = await loadRoomClass(mock.module)
const EDITOR = DOC_RULES.editor
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: テストの中で、答えの JSON をゆるく読む
type Loose = any

async function setup() {
  const tools = [
    ...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'),
    createDocCreateTool({ docRulesTarget: EDITOR }),
  ]
  const w = await makeMcpWorld(mock.module, { tools })
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: EDITOR })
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
  const clock = { shift: 0 }
  /** 承認の実行の前に差し込む（共有を変える、など）。 */
  const hooks: { beforeEdit: (() => Promise<void>) | null; editAnswer: ((a: Loose) => Loose) | null } = {
    beforeEdit: null,
    editAnswer: null,
  }
  const editCalls: Record<string, unknown>[] = []
  const approvalRoutes = createApprovalRoutes({
    now: () => Date.now() + clock.shift,
    shareRoutes: createShareRoutes(),
    async editRoom(e, id, person, body) {
      editCalls.push(body)
      if (hooks.beforeEdit) await hooks.beforeEdit()
      const answer = await editRoom(e, id, person, body)
      return hooks.editAnswer ? hooks.editAnswer(answer) : answer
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
  app.route('/api', createShareRoutes())
  const as = (who: Person) => {
    const name = `p${people.size}`
    people.set(name, who)
    return name
  }
  const call = async (who: Person, method: string, path: string, body?: unknown) => {
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'x-who': as(who), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env as never,
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Loose }
  }
  const key = (who: string, scopes: Parameters<McpWorld['key']>[1] = ['artifacts:read', 'artifacts:write']) =>
    w.key(who, scopes)
  const raw = async (id = cast.doc) => {
    const r = await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind: 'doc' })
    if (!r.ok || !r.tabs) throw new Error(`read failed: ${JSON.stringify(r)}`)
    return r
  }
  const texts = async (id = cast.doc) => (await raw(id)).tabs?.[0]?.nodes.map((n) => textOf(n)) ?? []
  /** 人が（画面から）1つのブロックを書き換えたのと同じ（部屋の書く口を、人として呼ぶ）。 */
  const personEdits = async (blockId: string, find: string, replace: string) => {
    const r = await raw()
    const answer = await editRoom(env as never, cast.doc, session(cast.editor), {
      base_version: r.rev,
      ops: [{ op: 'replace_text', id: blockId, find, replace }],
      stream: false,
    })
    expect(answer.status).toBe(200)
  }
  /** 中身を入れて（持ち主の鍵で）、ID を返す。 */
  const fill = async (markdown: string) => {
    const owner = await key(cast.owner)
    const read = await w.callTool(owner, 'doc_read', { id: cast.doc })
    const first = ((read.data?.blocks ?? []) as { id: string }[])[0]?.id
    const edit = await w.callTool(owner, 'doc_edit', {
      id: cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_block', id: first, markdown }],
      stream: false,
    })
    expect(edit.error).toBeNull()
    const again = await w.callTool(owner, 'doc_read', { id: cast.doc })
    return {
      version: again.data?.version as number,
      ids: ((again.data?.blocks ?? []) as { id: string }[]).map((b) => b.id),
    }
  }
  /** 公開リンクを作る（共有の経路と同じく、meta_rev を1つ進める）。 */
  const publish = async (id = cast.doc) => {
    await seedLinkShare(w.db, { artifactId: id, createdBy: cast.owner })
    w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(id)
  }
  const approvalRows = () => w.d1.sqlite.query('SELECT id, action, status FROM approvals ORDER BY created_at').all()
  const audit = (action: string) =>
    w.d1.sqlite
      .query('SELECT actor_via, actor_credential_id, detail FROM audit_log WHERE action = ? ORDER BY created_at')
      .all(action) as { actor_via: string; actor_credential_id: string | null; detail: string }[]
  return {
    w,
    cast,
    rooms,
    r2,
    env,
    clock,
    hooks,
    editCalls,
    call,
    key,
    raw,
    texts,
    personEdits,
    fill,
    publish,
    approvalRows,
    audit,
  }
}

type Setup = Awaited<ReturnType<typeof setup>>

/** 公開共有中の文書に、エージェントが書こうとして、承認を頼む。 */
async function askEdit(
  s: Setup,
  ops: Loose[],
  extra: Record<string, unknown> = {},
  who = s.cast.owner,
  bearer?: string,
) {
  const token = bearer ?? (await s.key(who))
  const read = await s.w.callTool(token, 'doc_read', { id: s.cast.doc })
  const edit = await s.w.callTool(token, 'doc_edit', {
    id: s.cast.doc,
    base_version: read.data?.version,
    ops,
    stream: false,
    ...extra,
  })
  return edit
}

const approve = async (s: Setup, id: string, who = s.cast.owner) => {
  const view = await s.call(session(who), 'GET', `/approvals/${id}`)
  if (view.status !== 200) return view
  return s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: view.body.approval.changeHash })
}

describe('doc_edit on a publicly shared document', () => {
  test('without approval nothing changes; the approval shows the touched blocks before and after; approving makes the change once', async () => {
    const s = await setup()
    const { ids } = await s.fill('一つ目の段落\n\n二つ目の段落')
    await s.publish()
    const rev = (await s.raw()).rev
    const asked = await askEdit(s, [
      { op: 'replace_text', id: ids[0], find: '一つ目', replace: '最初' },
      { op: 'insert_after', after: ids[1], markdown: '足した段落 [リンク](https://example.com/x)' },
    ])
    expect(asked.error).toBeNull()
    expect(asked.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
    // 承認なしでは、変わらない。
    expect((await s.raw()).rev).toBe(rev)
    expect(await s.texts()).toEqual(['一つ目の段落', '二つ目の段落'])

    const id = String(asked.data?.approvalId)
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${id}`)
    expect(view.status).toBe(200)
    expect(view.body.approval).toMatchObject({ state: 'pending', change: { kind: 'doc.edit' } })
    const blocks = view.body.approval.change.blocks as Loose[]
    expect(blocks.map((b) => [b.before, b.after])).toEqual([
      ['一つ目の段落', '最初の段落'],
      [null, '足した段落 [リンク](https://example.com/x)'],
    ])

    const ok = await s.call(session(s.cast.owner), 'POST', `/approvals/${id}/approve`, {
      changeHash: view.body.approval.changeHash,
    })
    expect(ok.status).toBe(200)
    expect(ok.body.approval.state).toBe('approved')
    expect(await s.texts()).toEqual(['最初の段落', '二つ目の段落', '足した段落 リンク'])
    // 実行に、判定の時の meta_rev と、触るブロックの番号を添えた。
    expect(s.editCalls[0]).toMatchObject({
      expect_meta_rev: expect.any(Number),
      expect_blocks: { [ids[0] as string]: expect.any(Number) },
    })
    // 流すカーソルに、API キーの名前を出さない（SPEC v05 5章）。
    const keyNames = (s.w.d1.sqlite.query('SELECT name FROM api_keys').all() as { name: string }[]).map((r) => r.name)
    const cursor = (s.editCalls[0]?.agent as { name?: string } | undefined)?.name ?? null
    expect(cursor === null || !keyNames.includes(cursor)).toBe(true)
    // 変更そのものの記録: だれが ＝ 頼んだエージェント（API キー）、細目に承認した人。
    const rows = s.audit('doc.edit')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.actor_via).toBe('api_key')
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toMatchObject({ approvalId: id, approvedBy: s.cast.owner })
    // 同じ承認は、2回使えない（2回目は何もしない）。
    const again = await s.call(session(s.cast.owner), 'POST', `/approvals/${id}/approve`, {
      changeHash: view.body.approval.changeHash,
    })
    expect(again).toMatchObject({ status: 409, body: { error: 'approval_decided' } })
    expect(await s.texts()).toEqual(['最初の段落', '二つ目の段落', '足した段落 リンク'])
    // 時間がたっても「実行されなかった」とは出ない（本文の変更は meta_rev を進めないので、別の印で見る）。
    s.clock.shift = 5 * 60 * 1000
    const later = await s.call(session(s.cast.owner), 'GET', `/approvals/${id}`)
    expect(later.body.approval.notCarriedOut).toBe(false)
  })

  test('a touched block changed after the request: the approval is invalid and nothing is written; a change to another block does not matter', async () => {
    const s = await setup()
    const { ids } = await s.fill('Aの段落\n\nBの段落')
    await s.publish()
    const first = await askEdit(s, [{ op: 'replace_text', id: ids[0], find: 'A', replace: 'エー' }])
    const second = await askEdit(s, [{ op: 'replace_text', id: ids[1], find: 'B', replace: 'ビー' }])
    // 人が、1つ目のブロックだけを直す。
    await s.personEdits(ids[0] as string, 'の段落', 'の文')
    const bad = await approve(s, String(first.data?.approvalId))
    expect(bad.status).toBe(409)
    expect(bad.body).toMatchObject({
      error: 'approval_invalid',
      approval: { state: 'invalid', invalidReason: 'content_changed' },
    })
    expect(await s.texts()).toEqual(['Aの文', 'Bの段落'])
    // 2つ目の承認は、触るブロックが変わっていないので通る。
    const good = await approve(s, String(second.data?.approvalId))
    expect(good.status).toBe(200)
    expect(await s.texts()).toEqual(['Aの文', 'ビーの段落'])
  })

  test('moving a block binds to that block too: a person editing the moved block makes the approval invalid', async () => {
    const s = await setup()
    const { ids } = await s.fill('上\n\n下')
    await s.publish()
    const asked = await askEdit(s, [{ op: 'move_block', id: ids[1], after: null }])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${asked.data?.approvalId}`)
    expect(view.body.approval.change.blocks).toEqual([
      { id: ids[1], tab: expect.any(String), before: '下', after: '下', moved: true, placedAfter: null },
    ])
    await s.personEdits(ids[1] as string, '下', '下の段')
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res.body.approval.invalidReason).toBe('content_changed')
    expect(await s.texts()).toEqual(['上', '下の段'])
  })

  test('inserting after a block binds that block: the screen shows where it goes; a person rewriting or moving it makes the approval invalid (review 1, note 1)', async () => {
    const s = await setup()
    const { ids } = await s.fill('Aの段落\n\nBの段落\n\nCの段落')
    await s.publish()
    const asked = await askEdit(s, [{ op: 'insert_after', after: ids[0], markdown: 'Aの後に足す' }])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${asked.data?.approvalId}`)
    expect(view.body.approval.change.blocks).toEqual([
      { id: expect.any(String), tab: expect.any(String), before: null, after: 'Aの後に足す', placedAfter: 'Aの段落' },
    ])
    // 承認の前に、人が目印（A）を書き換える。入る位置の意味が変わるので、無効。
    await s.personEdits(ids[0] as string, 'Aの段落', 'まったく別の話')
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res.status).toBe(409)
    expect(res.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'content_changed' })
    expect(await s.texts()).toEqual(['まったく別の話', 'Bの段落', 'Cの段落'])
    // 動かす先の目印も同じ。
    const move = await askEdit(s, [{ op: 'move_block', id: ids[2], after: ids[1] }])
    await s.personEdits(ids[1] as string, 'B', 'ビー')
    expect((await approve(s, String(move.data?.approvalId))).body.approval.invalidReason).toBe('content_changed')
  })

  test('only the owner, signed in, can approve; an editor or an agent cannot', async () => {
    const s = await setup()
    const { ids } = await s.fill('持ち主だけ')
    await s.publish()
    const asked = await askEdit(
      s,
      [{ op: 'replace_text', id: ids[0], find: '持ち主', replace: '誰でも' }],
      {},
      s.cast.editor,
    )
    const id = String(asked.data?.approvalId)
    const owner = await s.call(session(s.cast.owner), 'GET', `/approvals/${id}`)
    const hash = owner.body.approval.changeHash
    for (const who of [s.cast.editor, s.cast.viewer, s.cast.outsider]) {
      const res = await s.call(session(who), 'POST', `/approvals/${id}/approve`, { changeHash: hash })
      expect([403, 404]).toContain(res.status)
    }
    const keyRow = (await s.w.db.select({ id: apiKeys.id, userId: apiKeys.userId }).from(apiKeys).limit(1))[0]
    const asAgent: Person = {
      via: 'api_key',
      userId: s.cast.owner,
      scopes: ['artifacts:write', 'sharing:write'],
      credentialId: keyRow?.id ?? 'x',
    }
    const byAgent = await s.call(asAgent, 'POST', `/approvals/${id}/approve`, { changeHash: hash })
    expect([403, 404]).toContain(byAgent.status)
    expect(await s.texts()).toEqual(['持ち主だけ'])
    // 持ち主が承認すると、頼んだ編集者のエージェントとして書く。
    expect((await approve(s, id)).status).toBe(200)
    expect(await s.texts()).toEqual(['誰でもだけ'])
  })

  test('the sharing changed after the request (meta_rev): invalid; the sharing changed between the check and the room write: invalid, nothing written', async () => {
    const s = await setup()
    const { ids } = await s.fill('共有の番号')
    await s.publish()
    const a = await askEdit(s, [{ op: 'replace_text', id: ids[0], find: '共有', replace: '題' }])
    const b = await askEdit(s, [{ op: 'replace_text', id: ids[0], find: '番号', replace: '数' }])
    // 1つ目: 頼んだ後に、題や共有が変わる（meta_rev が進む）→ 読むときに無効。
    await s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.cast.doc)
    const first = await approve(s, String(a.data?.approvalId))
    expect(first.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'meta_rev_changed' })
    // 2つ目は、もう meta_rev が違うので無効（頼み直す）。頼み直して、印を付けた後・部屋に書く前に、共有を変える。
    expect((await approve(s, String(b.data?.approvalId))).body.approval.invalidReason).toBe('meta_rev_changed')
    const c = await askEdit(s, [{ op: 'replace_text', id: ids[0], find: '番号', replace: '数' }])
    s.hooks.beforeEdit = async () => {
      s.hooks.beforeEdit = null
      await s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.cast.doc)
    }
    const third = await approve(s, String(c.data?.approvalId))
    expect(third.status).toBe(409)
    expect(third.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'meta_rev_changed' })
    expect(await s.texts()).toEqual(['共有の番号'])
  })

  test('the agent lost access after the request (key revoked): invalid', async () => {
    const s = await setup()
    const { ids } = await s.fill('鍵')
    await s.publish()
    const bearer = await s.key(s.cast.owner)
    const read = await s.w.callTool(bearer, 'doc_read', { id: s.cast.doc })
    const asked = await s.w.callTool(bearer, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: ids[0], find: '鍵', replace: '錠' }],
    })
    const row = (
      await s.w.db
        .select()
        .from(approvalsTable)
        .where(eq(approvalsTable.id, String(asked.data?.approvalId)))
    )[0]
    await s.w.db
      .update(apiKeys)
      .set({ revokedAt: Date.now() })
      .where(eq(apiKeys.id, row?.actorCredentialId ?? ''))
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'agent_access_changed' })
    expect(await s.texts()).toEqual(['鍵'])
  })

  test('an approval expires after 24 hours', async () => {
    const s = await setup()
    const { ids } = await s.fill('期限')
    await s.publish()
    const asked = await askEdit(s, [{ op: 'replace_text', id: ids[0], find: '期限', replace: '締め切り' }])
    s.clock.shift = APPROVAL_TTL_MS + 1000
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res).toMatchObject({ status: 409, body: { error: 'approval_expired' } })
    expect(await s.texts()).toEqual(['期限'])
  })

  test('idempotency key: the same request returns the same approval; different operations are refused; after approval, sending it again is not applied twice', async () => {
    const s = await setup()
    const { ids } = await s.fill('冪等')
    await s.publish()
    const ops = [{ op: 'insert_after', after: ids[0], markdown: '一度だけ' }]
    const bearer = await s.key(s.cast.owner)
    const base = (await s.raw()).rev
    const one = await askEdit(s, ops, { idempotency_key: 'k-1', base_version: base }, s.cast.owner, bearer)
    const two = await askEdit(s, ops, { idempotency_key: 'k-1', base_version: base }, s.cast.owner, bearer)
    expect(two.data?.approvalId).toBe(one.data?.approvalId)
    const other = await askEdit(
      s,
      [{ op: 'insert_after', after: ids[0], markdown: '別の中身' }],
      { idempotency_key: 'k-1', base_version: base },
      s.cast.owner,
      bearer,
    )
    expect(other.error).toMatchObject({ error: 'idempotency_key_reused', status: 422 })
    expect((await approve(s, String(one.data?.approvalId))).status).toBe(200)
    expect(await s.texts()).toEqual(['冪等', '一度だけ'])
    // 承認の後に、同じキーで送り直しても、もう1度は入らない（部屋が1回目の結果を返す）。
    const three = await askEdit(s, ops, { idempotency_key: 'k-1', base_version: base }, s.cast.owner, bearer)
    expect(three.error).toBeNull()
    expect(three.data?.replayed).toBe(true)
    // 公開リンクを止めた後でも、同じ。
    await s.w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.artifactId, s.cast.doc))
    const four = await askEdit(s, ops, { idempotency_key: 'k-1', base_version: base }, s.cast.owner, bearer)
    expect(four.data?.replayed).toBe(true)
    expect(await s.texts()).toEqual(['冪等', '一度だけ'])
  })

  test('the room answer was lost while carrying out: the approval goes back to waiting; approving again does not apply it twice', async () => {
    const s = await setup()
    const { ids } = await s.fill('一回')
    await s.publish()
    const asked = await askEdit(s, [{ op: 'insert_after', after: ids[0], markdown: '足すのは一回' }])
    s.hooks.editAnswer = () => {
      s.hooks.editAnswer = null
      return { status: 503, body: null }
    }
    const lost = await approve(s, String(asked.data?.approvalId))
    expect(lost.status).toBe(503)
    expect(s.approvalRows()).toEqual([{ id: asked.data?.approvalId, action: 'doc.edit', status: 'pending' }])
    expect(await s.texts()).toEqual(['一回', '足すのは一回']) // 部屋は書いていた
    const again = await approve(s, String(asked.data?.approvalId))
    expect(again.status).toBe(200)
    expect(await s.texts()).toEqual(['一回', '足すのは一回'])
  })

  test('a person typing in a touched block: the approval stays waiting (block_busy); approving later works', async () => {
    const s = await setup()
    const { ids } = await s.fill('入れ直す')
    await s.publish()
    // 種類を変える（入れ直し）操作は、人が触っているブロックでは断られる。
    const asked = await askEdit(s, [{ op: 'replace_block', id: ids[0], markdown: '# 入れ直す' }])
    s.hooks.editAnswer = () => {
      s.hooks.editAnswer = null
      return { status: 409, body: { ok: false, error: 'busy', message: 'busy', problems: [] } }
    }
    const busy = await approve(s, String(asked.data?.approvalId))
    expect(busy).toMatchObject({ status: 409, body: { error: 'block_busy', approval: { state: 'pending' } } })
    expect((await approve(s, String(asked.data?.approvalId))).status).toBe(200)
    expect((await s.raw()).tabs?.[0]?.nodes[0]?.type).toBe('heading')
  })

  test('a change too large to show is refused without an approval', async () => {
    const s = await setup()
    const { ids } = await s.fill('大きい')
    await s.publish()
    const big = 'あ'.repeat(APPROVAL_PREVIEW_MAX_CHARS + 10)
    const asked = await askEdit(s, [{ op: 'insert_after', after: ids[0], markdown: big }])
    expect(asked.error).toMatchObject({ error: 'approval_too_large', status: 413 })
    expect(s.approvalRows()).toEqual([])
  })

  test('the sharing changed after the check and before the room write: the check is done again (a new link means an approval is asked for)', async () => {
    const s = await setup()
    const { ids } = await s.fill('すき間')
    // 判定（公開でない）の後、部屋が書く直前の聞き直しの間に、公開リンクが作られる。
    const harness = s.rooms.harness(s.cast.doc)
    const base = (await s.raw()).rev
    let release: () => void = () => undefined
    let calls = 0
    const original = harness.control.accessCalls.length
    harness.control.accessGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const bearer = await s.key(s.cast.owner)
    const pending = s.w.callTool(bearer, 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [{ op: 'replace_text', id: ids[0], find: 'すき間', replace: '公開された' }],
    })
    // 部屋が権限を聞くのを待っている間に、リンクを作る。
    while (harness.control.accessCalls.length === original && calls++ < 200) await new Promise((r) => setTimeout(r, 5))
    await s.publish()
    harness.control.accessGate = null
    release()
    const edit = await pending
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    expect(await s.texts()).toEqual(['すき間'])
  })
})

describe('doc_create into a document that became public', () => {
  test('the content of a resent doc_create waits for approval when a public link was made in between', async () => {
    const s = await setup()
    const bearer = await s.key(s.cast.owner)
    s.rooms.loseAnswers['/internal/edit'] = 1
    const lost = await s.w.callTool(bearer, 'doc_create', { title: 't', markdown: '中身', idempotency_key: 'c-1' })
    expect(lost.isError).toBe(true)
    const id = String((lost.error as Loose)?.created?.id)
    expect(id.length).toBeGreaterThan(0)
    // 1回目は部屋に書けていた（答えだけが失われた）。送り直しは、同じ結果を返す（承認は作らない）。
    await s.publish(id)
    const again = await s.w.callTool(bearer, 'doc_create', { title: 't', markdown: '中身', idempotency_key: 'c-1' })
    expect(again.error).toBeNull()
    expect(again.data?.replayed).toBe(true)
    expect(s.approvalRows()).toEqual([])
  })

  test('when the first content write did not happen, the resent content asks for approval (it is not written without one)', async () => {
    const s = await setup()
    const bearer = await s.key(s.cast.owner)
    // 1回目: 文書の行はできたが、部屋の読む口の答えが失われて、中身は書いていない。
    s.rooms.loseAnswers['/internal/read'] = 1
    const lost = await s.w.callTool(bearer, 'doc_create', {
      title: 't',
      markdown: '公開の後の中身',
      idempotency_key: 'c-2',
    })
    expect(lost.isError).toBe(true)
    const id = String((lost.error as Loose)?.created?.id)
    // その間に、持ち主が公開リンクを作った。送り直すと、中身は承認待ちになる（書かない）。
    await s.publish(id)
    const again = await s.w.callTool(bearer, 'doc_create', {
      title: 't',
      markdown: '公開の後の中身',
      idempotency_key: 'c-2',
    })
    expect(again.error).toBeNull()
    expect(again.data).toMatchObject({ id, status: 'approval_required', replayed: true })
    expect(await s.texts(id)).toEqual([''])
    const ok = await approve(s, String(again.data?.approvalId))
    expect(ok.status).toBe(200)
    expect(await s.texts(id)).toEqual(['公開の後の中身'])
  })
})

describe('restore_version', () => {
  async function withVersions(s: Setup) {
    const { ids } = await s.fill('版1の文')
    const owner = await s.key(s.cast.owner)
    // 版1を写す（公開の前）。
    const { requestSnapshot } = await import('../room/snapshot')
    const snap = await requestSnapshot(s.env as never, s.cast.doc, {
      trigger: 'manual',
      actor: { actorVia: 'session', actorUserId: s.cast.owner, actorCredentialId: null, requestedBy: null },
    })
    expect(snap.ok).toBe(true)
    const read = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc })
    await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: ids[0], find: '版1', replace: '今' }],
      stream: false,
    })
    return { versionNo: (snap as { versionNo: number }).versionNo, ids }
  }

  test('not public: an agent restores directly; public: an approval with before and after; approving restores, the audit names the agent and the approver', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    const owner = await s.key(s.cast.owner)
    await s.publish()
    const asked = await s.w.callTool(owner, 'restore_version', { id: s.cast.doc, version: versionNo })
    expect(asked.error).toBeNull()
    expect(asked.data).toMatchObject({ status: 'approval_required', restoredFrom: versionNo })
    expect(await s.texts()).toEqual(['今の文'])
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${asked.data?.approvalId}`)
    expect(view.body.approval.change).toMatchObject({
      kind: 'version.restore',
      restoredFrom: versionNo,
      truncated: false,
      blocks: [{ before: '今の文', after: '版1の文' }],
    })
    const ok = await approve(s, String(asked.data?.approvalId))
    expect(ok.status).toBe(200)
    expect(await s.texts()).toEqual(['版1の文'])
    const rows = s.audit('version.restore')
    expect(rows.at(-1)?.actor_via).toBe('api_key')
    expect(JSON.parse(rows.at(-1)?.detail ?? '{}')).toMatchObject({
      approvalId: asked.data?.approvalId,
      approvedBy: s.cast.owner,
    })
  })

  /** 版 n の中身（最初のタブの段落の文字）と、その版の行。 */
  async function versionTexts(s: Setup, n: number) {
    const row = s.w.d1.sqlite
      .query('SELECT storage_key, trigger, actor_via FROM versions WHERE artifact_id = ? AND version_no = ?')
      .get(s.cast.doc, n) as { storage_key: string; trigger: string; actor_via: string } | null
    if (!row) return null
    const object = await s.r2.get(row.storage_key)
    const bytes = new Uint8Array(await (object as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer())
    const texts = withVersionDoc(bytes, (doc) => readDocContent(doc).tabs[0]?.nodes.map((node) => textOf(node)) ?? [])
    return { texts, trigger: row.trigger, actorVia: row.actor_via }
  }
  const lastVersionNo = (s: Setup) =>
    (
      s.w.d1.sqlite.query('SELECT max(version_no) AS n FROM versions WHERE artifact_id = ?').get(s.cast.doc) as {
        n: number
      }
    ).n

  test('a person types after the request: the restore approval still works, and what they typed is kept as a version first (SPEC v05 T2a-13, decision by spec design)', async () => {
    const s = await setup()
    const { versionNo, ids } = await withVersions(s)
    await s.publish()
    const asked = await s.w.callTool(await s.key(s.cast.owner), 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
    })
    // 承認の画面の「前」は、頼まれた時点の中身。
    const view = await s.call(session(s.cast.owner), 'GET', `/approvals/${asked.data?.approvalId}`)
    expect(view.body.approval.change.blocks).toEqual([
      { id: ids[0], tab: expect.any(String), before: '今の文', after: '版1の文' },
    ])
    // 頼んだ後に、人が1字（以上）打つ。承認はまだ有効。
    await s.personEdits(ids[0] as string, '今', '今日')
    const before = lastVersionNo(s)
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res.status).toBe(200)
    expect(res.body.approval.state).toBe('approved')
    expect(await s.texts()).toEqual(['版1の文'])
    // 戻す前に、打った分が版として写され（自動の写し・作った人なし）、その次が戻した版。
    expect(await versionTexts(s, before + 1)).toEqual({ texts: ['今日の文'], trigger: 'auto', actorVia: 'system' })
    expect(await versionTexts(s, before + 2)).toMatchObject({
      texts: ['版1の文'],
      trigger: 'restore',
      actorVia: 'api_key',
    })
  })

  test('an approved restore with nothing unsaved adds only the restored version; a restore without approval adds no extra version', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    const { requestSnapshot } = await import('../room/snapshot')
    await requestSnapshot(s.env as never, s.cast.doc, {
      trigger: 'manual',
      actor: { actorVia: 'session', actorUserId: s.cast.owner, actorCredentialId: null, requestedBy: null },
    })
    // 承認の無い復元（公開でない）は、今までどおり（版になっていない変更を先に写さない）。
    const before = lastVersionNo(s)
    const direct = await s.w.callTool(await s.key(s.cast.owner), 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
    })
    // TC-8: 答えに、戻す直前の中身の版（変わっていないので、いちばん新しい版）。
    expect(direct.data).toMatchObject({ status: 'restored', versionNo: before + 1, beforeRestore: before })
    // 公開して、承認つきで、もう1度戻す（版になっていない変更は無い）→ 戻した版だけが足される。
    await s.publish()
    const asked = await s.w.callTool(await s.key(s.cast.owner), 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
    })
    expect((await approve(s, String(asked.data?.approvalId))).status).toBe(200)
    expect(lastVersionNo(s)).toBe(before + 2)
  })

  test('the sharing or the title changed after the request (meta_rev): the restore approval is invalid', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    await s.publish()
    const asked = await s.w.callTool(await s.key(s.cast.owner), 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
    })
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.cast.doc)
    const res = await approve(s, String(asked.data?.approvalId))
    expect(res.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'meta_rev_changed' })
    expect(await s.texts()).toEqual(['今の文'])
  })

  test('an approval cannot restore another version: changing the stored target makes it invalid', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    await s.publish()
    const asked = await s.w.callTool(await s.key(s.cast.owner), 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
    })
    const id = String(asked.data?.approvalId)
    const shown = await s.call(session(s.cast.owner), 'GET', `/approvals/${id}`)
    // 保存した戻す先を、別の版に書き換える（すり替え）。見せたハッシュと合わないので、何もしない。
    s.w.d1.sqlite
      .query(`UPDATE approvals SET change = json_set(change, '$.restoredFrom', ?) WHERE id = ?`)
      .run(versionNo + 1, id)
    const res = await s.call(session(s.cast.owner), 'POST', `/approvals/${id}/approve`, {
      changeHash: shown.body.approval.changeHash,
    })
    expect(res.status).toBe(409)
    expect(res.body.approval).toMatchObject({ state: 'invalid', invalidReason: 'changed' })
    expect(await s.texts()).toEqual(['今の文'])
  })

  test('an idempotency key returns the first answer; without public sharing the restore happens once', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    const owner = await s.key(s.cast.owner)
    const one = await s.w.callTool(owner, 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
      idempotency_key: 'r-1',
    })
    expect(one.data).toMatchObject({ status: 'restored', restoredFrom: versionNo })
    const two = await s.w.callTool(owner, 'restore_version', {
      id: s.cast.doc,
      version: versionNo,
      idempotency_key: 'r-1',
    })
    expect(two.data).toMatchObject({ status: 'restored', versionNo: one.data?.versionNo, replayed: true })
    const other = await s.w.callTool(owner, 'restore_version', {
      id: s.cast.doc,
      version: versionNo + 1,
      idempotency_key: 'r-1',
    })
    expect(other.error?.status).toBe(422)
  })

  test('the same idempotency key after the approval was decided returns the approval with its current state (review 1, note 3)', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    await s.publish()
    const owner = await s.key(s.cast.owner)
    const args = { id: s.cast.doc, version: versionNo, idempotency_key: 'r-ap' }
    const one = await s.w.callTool(owner, 'restore_version', args)
    expect(one.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
    expect((await approve(s, String(one.data?.approvalId))).status).toBe(200)
    const two = await s.w.callTool(owner, 'restore_version', args)
    expect(two.data).toMatchObject({ approvalId: one.data?.approvalId, approvalState: 'approved', replayed: true })
    expect(await s.texts()).toEqual(['版1の文'])
  })

  test('a key without artifacts:write, or a viewer, cannot restore', async () => {
    const s = await setup()
    const { versionNo } = await withVersions(s)
    const readOnly = await s.key(s.cast.owner, ['artifacts:read'])
    expect(
      (await s.w.callTool(readOnly, 'restore_version', { id: s.cast.doc, version: versionNo })).error?.status,
    ).toBe(403)
    const viewer = await s.key(s.cast.viewer)
    expect((await s.w.callTool(viewer, 'restore_version', { id: s.cast.doc, version: versionNo })).error?.status).toBe(
      403,
    )
    expect(await s.texts()).toEqual(['今の文'])
  })
})

describe('T2b-7: 承認を待つ書き込みの中のメンション', () => {
  test('承認されて入ったときに、今その文書を見られる人に知らせる（待つ間は出さない）。見られなくなった人には出さない', async () => {
    const s = await setup()
    const { notifications } = await import('../db/schema')
    const { ids } = await s.fill('段落')
    await s.publish()
    const asked = await askEdit(
      s,
      [
        {
          op: 'insert_after',
          after: ids[0],
          markdown: `@[x](person:${s.cast.viewer}) と @[y](person:${s.cast.commenter}) 見て`,
        },
      ],
      {},
      s.cast.editor,
    )
    expect(asked.data).toMatchObject({ status: 'approval_required' })
    const mentionRows = async () =>
      (await s.w.db.select().from(notifications)).filter((n) => n.type === 'mention.body').map((n) => n.recipientId)
    expect(await mentionRows()).toEqual([])
    // 承認までの間に、コメントの人の共有を外す。
    await s.w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, s.cast.commenter))
    const ok = await approve(s, String(asked.data?.approvalId))
    expect(ok.status).toBe(200)
    expect(await mentionRows()).toEqual([s.cast.viewer])
  })
})

describe('T2b-7（レビュー1の軽1）: 承認の後の知らせは、前から文書にあった人に出さない', () => {
  test('前からのチップを含むブロックを承認つきで書き直す: 前からの人には出ず、足した人にだけ出る', async () => {
    const s = await setup()
    const { notifications } = await import('../db/schema')
    const { ids } = await s.fill(`前から @[x](person:${s.cast.viewer})`)
    await s.w.db.delete(notifications)
    await s.publish()
    const asked = await askEdit(
      s,
      [
        {
          op: 'replace_block',
          id: ids[0],
          markdown: `書き直し @[x](person:${s.cast.viewer}) と @[y](person:${s.cast.commenter})`,
        },
      ],
      {},
      s.cast.editor,
    )
    expect(asked.data).toMatchObject({ status: 'approval_required' })
    expect((await approve(s, String(asked.data?.approvalId))).status).toBe(200)
    const rows = (await s.w.db.select().from(notifications)).filter((n) => n.type === 'mention.body')
    expect(rows.map((n) => n.recipientId)).toEqual([s.cast.commenter])
  })
})

// TX-1b（守りの一覧 G7・N5、10章の5）: 部屋が `meta_rev` を D1 から聞き直してから保存するまで（問い合わせの往復1回ぶん）に
// 公開リンクができると、その1回の書き込みは承認なしで入る（受け入れた残るリスク。記録だけ）。版を固定したリンクには出ない。
describe('the moment a public link is made (G7, accepted residual risk)', () => {
  test('N5 (record only): a link made inside the last recheck lets that one write in without approval; a link pinned to a version never shows it', async () => {
    const s = await setup()
    const { ids } = await s.fill('すき間')
    const owner = await s.key(s.cast.owner)
    const harness = s.rooms.harness(s.cast.doc)
    const edit = async (find: string, replace: string) => {
      const read = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc })
      return s.w.callTool(owner, 'doc_edit', {
        id: s.cast.doc,
        base_version: read.data?.version,
        ops: [{ op: 'replace_text', id: ids[0], find, replace }],
        stream: false,
      })
    }
    // 1回の書き込みで、部屋が権限を読み終える回数を数える（最後の1回が、保存の直前の聞き直し）。
    let reads = 0
    harness.control.accessWait = async (stage) => {
      if (stage === 'after') reads++
    }
    expect((await edit('すき間', 'すき間です')).error).toBeNull()
    harness.control.accessWait = null
    expect(reads).toBeGreaterThan(0)

    const { requestSnapshot } = await import('../room/snapshot')
    const actor = {
      actorVia: 'session',
      actorUserId: s.cast.owner,
      actorCredentialId: null,
      requestedBy: null,
    } as const
    const v1 = await requestSnapshot(s.env as never, s.cast.doc, { trigger: 'manual', actor })
    expect(v1.ok).toBe(true)
    const pinnedTo = (v1 as { versionNo: number }).versionNo

    // 最後の聞き直しが D1 を読んだ後・部屋が答えを受け取る前に、版1に固定した公開リンクができる。
    const hold = holdNextAccess(harness, 'after', reads - 1)
    const pending = edit('すき間です', '公開された')
    await hold.reached
    const { token } = await seedLinkShare(s.w.db, {
      artifactId: s.cast.doc,
      createdBy: s.cast.owner,
      pinnedVersion: pinnedTo,
    })
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.cast.doc)
    hold.release()
    const slipped = await pending
    // 記録だけ: 承認なしで入る（このすき間を閉じたら、この期待を「承認を頼む」に替える）。
    expect(slipped.error).toBeNull()
    expect(slipped.data?.status).not.toBe('approval_required')
    expect(s.approvalRows()).toEqual([])
    expect(await s.texts()).toEqual(['公開された'])

    // 次の版に写しても、版1に固定したリンクの答えは版1のまま。
    const v2 = await requestSnapshot(s.env as never, s.cast.doc, { trigger: 'manual', actor })
    expect(v2.ok).toBe(true)
    const app = new Hono<AppEnv>()
    app.use('/s/*', async (c, next) => {
      c.set('db', s.w.db)
      return next()
    })
    app.route('/s', createPublicRoutes({ now: () => Date.now(), bucket: () => s.r2 as unknown as R2Bucket }))
    const env = { ...s.env, RL_PUBLIC: { limit: async () => ({ success: true }) } }
    const res = await app.request(`${ORIGIN}/s/~/content`, { headers: { 'X-Link-Token': token } }, env as never)
    expect(res.status).toBe(200)
    const shown = await res.text()
    expect(shown).toContain('すき間です')
    expect(shown).not.toContain('公開された')
  })
})
