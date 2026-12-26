// T2a-4: MCP の doc_create・doc_read・doc_edit（SPEC v05 3章 T2a-4 の判定、v04 6.1・7.1〜7.4、付録C の B123）。
// 本物の OAuth の層と `/mcp` の入口（mcp-kit）に、本物の部屋（room.ts を偽の実行環境に載せたもの。test/doc-kit.ts）を
// つなぐ。行き先の形は、新しい形（エディター）にして試す（判定の決まり）。切り替え前の動きは、最後の describe で見る。
import { describe, expect, mock, test } from 'bun:test'
import { DOC_RULES, DOC_EDITOR_RULES } from '@app/shared'
import { READ_NOTES, textOf } from '@app/editor'
import { readRoom } from '../doc/read/room'
import { eq } from 'drizzle-orm'
import { LOGIN_PROVIDERS, apiKeys, users } from '../db/schema'
import { seedCast, seedLinkShare } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH, roomRequest } from '../room/wire'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import { type ToolContext, runTool } from './tool'
import { STAGE1_TOOLS } from './tools'
import {
  BUSY_WINDOW_MS,
  EDIT_MAX_CHARS,
  EDIT_MAX_OPS,
  MARKDOWN_LOSSES_NOTE,
  READ_MAX_BLOCKS,
  STREAM_MAX_MS,
} from './tools/doc-core'
import { GET_EVENTS_DESCRIPTION } from './tools/get-events'
import { DOC_CREATE_DESCRIPTION, createDocCreateTool } from './tools/doc-create'
import { DOC_EDIT_DESCRIPTION } from './tools/doc-edit'
import { DOC_MARKDOWN_UNSUPPORTED, IMAGES_CLOUD, IMAGES_SELF_HOST } from './tools/get-guide'
import { docRead } from './tools/doc-read'

const Room = await loadRoomClass(mock.module)
// room.ts は、workerd の部品を差し替えた後に読む（上の loadRoomClass の後）。
const { DEFAULT_TUNING, EDIT_MARK_TTL_MS } = await import('../room/room')
const EDITOR = DOC_RULES.editor

/** 行き先の形を新しい形にした道具の一覧（doc_create だけが、本体の設定を見る）。 */
const toolsFor = (target: 1 | 2) => [
  ...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'),
  createDocCreateTool({ docRulesTarget: target }),
]

async function setup(o: { target?: 1 | 2; freeze?: boolean } = {}) {
  const target = o.target ?? EDITOR
  const w = await makeMcpWorld(mock.module, { tools: toolsFor(target) })
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: target })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding, ...(o.freeze ? { WRITE_FREEZE: '1' } : {}) })
  const key = (who: string, scopes: Parameters<McpWorld['key']>[1] = ['artifacts:read', 'artifacts:write']) =>
    w.key(who, scopes)
  /** 部屋が持っている中身（元の字のまま。見えない字も残る）。 */
  const raw = async (id: string) => {
    const r = await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind: 'doc' })
    if (!r.ok || !r.tabs) throw new Error(`read failed: ${JSON.stringify(r)}`)
    return r
  }
  const rawTexts = async (id: string) => (await raw(id)).tabs?.[0]?.nodes.map((n) => textOf(n)) ?? []
  return { w, cast, rooms, key, raw, rawTexts }
}

type Setup = Awaited<ReturnType<typeof setup>>

/** 持ち主の鍵で、中身を入れる（最初の空の段落を差し替える）。 */
async function fill(s: Setup, markdown: string, id = s.cast.doc) {
  const owner = await s.key(s.cast.owner)
  const read = await s.w.callTool(owner, 'doc_read', { id })
  expect(read.isError).toBe(false)
  const first = ((read.data?.blocks ?? []) as { id: string }[])[0]?.id
  const edit = await s.w.callTool(owner, 'doc_edit', {
    id,
    base_version: read.data?.version,
    ops: [{ op: 'replace_block', id: first, markdown }],
    stream: false,
  })
  expect(edit.error).toBeNull()
  return s.w.callTool(owner, 'doc_read', { id })
}

const blockIds = (data: Record<string, unknown> | null) => ((data?.blocks ?? []) as { id: string }[]).map((b) => b.id)

describe('doc_read', () => {
  test('returns Markdown with block ID markers, the current version, the blocks with their items, and tabs', async () => {
    const s = await setup()
    const read = await fill(s, '# 計画\n\n本文の段落\n\n- 一つ目\n- 二つ目')
    const data = read.data as Record<string, unknown>
    const ids = blockIds(data)
    expect(ids).toHaveLength(3)
    expect(data.markdown).toBe(
      `<!-- b:${ids[0]} -->\n# 計画\n\n<!-- b:${ids[1]} -->\n本文の段落\n\n<!-- b:${ids[2]} -->\n- 一つ目\n- 二つ目\n`,
    )
    expect(data.version).toBeGreaterThan(0)
    expect(data.next_start).toBeNull()
    expect(data.total_blocks).toBe(3)
    const list = (data.blocks as { type: string; items?: { type: string; text: string; id: string }[] }[])[2]
    expect(list?.type).toBe('bullet_list')
    expect(list?.items?.map((i) => [i.type, i.text])).toEqual([
      ['list_item', '一つ目'],
      ['list_item', '二つ目'],
    ])
    expect((data.tabs as unknown[]).length).toBe(1)
    // 人の書いた文字は、データの枠の中（MCP の答え）。
    expect(read.text.startsWith('The JSON between the two data markers')).toBe(true)
  })

  test('large documents come in parts at block boundaries; the parts together are the whole', async () => {
    const s = await setup()
    const paragraphs = Array.from({ length: 30 }, (_, i) => `段落 ${i} ${'あ'.repeat(40)}`)
    const whole = await fill(s, paragraphs.join('\n\n'))
    expect(whole.data?.next_start).toBeNull()
    const owner = await s.key(s.cast.owner)
    const seen: string[] = []
    let start: number | null = 0
    let calls = 0
    while (start !== null) {
      const part = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc, start, max_chars: 300 })
      expect(part.isError).toBe(false)
      seen.push(...blockIds(part.data))
      start = part.data?.next_start as number | null
      calls++
    }
    expect(calls).toBeGreaterThan(5)
    expect(seen).toEqual(blockIds(whole.data))
  })

  test('a key without artifacts:read cannot read, and the room is never asked', async () => {
    const s = await setup()
    await fill(s, '秘密の本文')
    const before = s.rooms.calls.length
    // `/mcp` の入口（OAuth の層）が、`artifacts:read` の無い券を道具より前に断る。
    const writeOnly = await s.key(s.cast.owner, ['artifacts:write'])
    const read = await s.w.callTool(writeOnly, 'doc_read', { id: s.cast.doc })
    expect(read.status).toBe(403)
    expect(JSON.stringify(read.raw ?? '')).not.toContain('秘密')
    // 道具の側の確かめ（入口の決まりが変わっても、道具が自分で断る）。部屋には頼まない。
    const ctx: ToolContext = {
      caller: { via: 'api_key', userId: s.cast.owner, scopes: ['artifacts:write'], credentialId: 'k-test' },
      db: s.w.db,
      env: s.w.env,
      origin: ORIGIN,
      now: () => Date.now(),
      settleMs: 0,
    }
    const direct = await runTool(docRead, { id: s.cast.doc }, ctx)
    expect(direct.isError).toBe(true)
    expect(JSON.parse(direct.content[0]?.text ?? '{}')).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(s.rooms.calls.length).toBe(before)
  })

  test('people without access get not_found (the same for a missing id); viewers can read', async () => {
    const s = await setup()
    await fill(s, '共有された本文')
    for (const who of [s.cast.outsider, s.cast.member, s.cast.admin, s.cast.removed]) {
      const r = await s.w.callTool(await s.key(who), 'doc_read', { id: s.cast.doc })
      expect(r.error).toMatchObject({ error: 'not_found', status: 404 })
    }
    expect((await s.w.callTool(await s.key(s.cast.owner), 'doc_read', { id: 'no-such-doc' })).error).toMatchObject({
      error: 'not_found',
    })
    const viewer = await s.w.callTool(await s.key(s.cast.viewer, ['artifacts:read']), 'doc_read', { id: s.cast.doc })
    expect(viewer.data).toMatchObject({ role: 'viewer' })
    expect(viewer.data?.markdown).toContain('共有された本文')
  })

  test('a never-opened stage 1 document is converted by the room first, then read (the same path as a person)', async () => {
    const s = await setup()
    s.rooms.tuning.docRulesTarget = DOC_RULES.plainText
    const h = s.rooms.harness(s.cast.doc)
    const a = await h.connect(s.cast.owner, { rules: DOC_RULES.plainText })
    a.text.insert(0, '一行目\n二行目')
    await h.settle()
    await h.close(a)
    s.rooms.tuning.docRulesTarget = EDITOR
    h.wake()
    const read = await s.w.callTool(await s.key(s.cast.editor), 'doc_read', { id: s.cast.doc })
    expect(read.error).toBeNull()
    expect(blockIds(read.data)).toHaveLength(2)
    expect(read.data?.markdown).toContain('一行目')
    expect(read.data?.markdown).toContain('二行目')
  })

  test('the ID marker cannot be forged from the text: in text and in code blocks a marker-like line is escaped and flagged', async () => {
    const s = await setup()
    const read = await fill(
      s,
      '\\<!-- b:FAKE1 -->\n\n```\n<!-- b:FAKE2 -->\ncode\n```\n\n- item\n\n  ```\n  <!-- b:FAKE3 -->\n  ```',
    )
    const ids = blockIds(read.data)
    expect(ids).toHaveLength(3)
    for (const fake of ['FAKE1', 'FAKE2', 'FAKE3']) expect(ids).not.toContain(fake)
    // 印として読める行（行の頭、字下げや引用のあと）に「<!-- b:」が無い。本物の印だけがある。
    const lines = String(read.data?.markdown)
      .split('\n')
      .filter((l) => /^[ \t>]*<!--\s*b:/.test(l))
    expect(lines).toEqual(ids.map((id) => `<!-- b:${id} -->`))
    const blocks = read.data?.blocks as { markdown_losses?: string[] }[]
    expect(blocks[1]?.markdown_losses).toContain('marker_like_line')
    expect(blocks[2]?.markdown_losses).toContain('marker_like_line')
    // 文書の中身は変わっていない（逃がしたのは見せる文字だけ）。
    expect((await s.rawTexts(s.cast.doc))[1]).toBe('<!-- b:FAKE2 -->\ncode')
  })

  test(`one call returns at most ${READ_MAX_BLOCKS} blocks; the rest come with next_start`, async () => {
    const s = await setup()
    const made = await s.w.callTool(await s.key(s.cast.owner), 'doc_create', {
      orgId: s.cast.orgId,
      markdown: Array.from({ length: READ_MAX_BLOCKS + 20 }, (_, i) => `p${i}`).join('\n\n'),
    })
    expect(made.error).toBeNull()
    const owner = await s.key(s.cast.owner)
    const first = await s.w.callTool(owner, 'doc_read', { id: made.data?.id })
    expect(blockIds(first.data)).toHaveLength(READ_MAX_BLOCKS)
    expect(first.data?.next_start).toBe(READ_MAX_BLOCKS)
    const rest = await s.w.callTool(owner, 'doc_read', { id: made.data?.id, start: READ_MAX_BLOCKS })
    expect(blockIds(rest.data)).toHaveLength(20)
    expect(rest.data?.next_start).toBeNull()
  })
})

describe('doc_edit: who may write', () => {
  test('a key without artifacts:write cannot write; nothing in the room changes', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    const readOnly = await s.key(s.cast.owner, ['artifacts:read'])
    const before = s.rooms.calls.length
    const edit = await s.w.callTool(readOnly, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '元', replace: '新' }],
    })
    expect(edit.error).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(s.rooms.calls.length).toBe(before)
    expect(await s.rawTexts(s.cast.doc)).toEqual(['元の文'])
  })

  test('agents of viewers and commenters cannot write, even with artifacts:write', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    for (const who of [s.cast.viewer, s.cast.commenter, s.cast.guestViewer, s.cast.guestCommenter]) {
      const edit = await s.w.callTool(await s.key(who), 'doc_edit', {
        id: s.cast.doc,
        base_version: read.data?.version,
        ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '元', replace: '新' }],
      })
      expect(edit.error).toMatchObject({ error: 'role_insufficient', status: 403 })
    }
    expect(await s.rawTexts(s.cast.doc)).toEqual(['元の文'])
  })

  test('an OAuth agent that was only allowed to read cannot write', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    const agent = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read' })
    const edit = await s.w.callTool(agent.access_token, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '元', replace: '新' }],
    })
    expect(edit.error).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['元の文'])
  })

  test('an editor (and an OAuth agent with write) can write; the version moves on', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    const agent = await s.w.connect({ userId: s.cast.editor })
    const edit = await s.w.callTool(agent.access_token, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '元', replace: '新しい' }],
    })
    expect(edit.error).toBeNull()
    expect(edit.data?.version).toBe((read.data?.version as number) + 1)
    expect(edit.data?.results).toEqual([{ op: 0, changed: [blockIds(read.data)[0]] }])
    expect(await s.rawTexts(s.cast.doc)).toEqual(['新しいの文'])
  })

  test('while writes are frozen, doc_edit and doc_create are refused (doc_read still works)', async () => {
    const s = await setup({ freeze: true })
    const owner = await s.key(s.cast.owner)
    const read = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc })
    expect(read.isError).toBe(false)
    const edit = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'insert_after', after: null, markdown: '止めている間' }],
    })
    expect(edit.error).toMatchObject({ error: 'maintenance', status: 503 })
    const made = await s.w.callTool(owner, 'doc_create', { title: 'x', markdown: 'y' })
    expect(made.error).toMatchObject({ error: 'maintenance', status: 503 })
    expect(await s.rawTexts(s.cast.doc)).toEqual([''])
  })

  test('a publicly shared document is not changed by agents without approval: an approval is asked for; the room stays (T2a-13)', async () => {
    const s = await setup()
    const read = await fill(s, '公開中の文')
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner })
    const rev = (await s.raw(s.cast.doc)).rev
    for (const who of [s.cast.owner, s.cast.editor]) {
      const edit = await s.w.callTool(await s.key(who), 'doc_edit', {
        id: s.cast.doc,
        base_version: read.data?.version,
        ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '公開', replace: '非公開' }],
      })
      expect(edit.error).toBeNull()
      expect(edit.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
      expect(String(edit.data?.approvalUrl)).toContain('/approvals/')
    }
    expect((await s.raw(s.cast.doc)).rev).toBe(rev)
    expect(await s.rawTexts(s.cast.doc)).toEqual(['公開中の文'])
    const rows = s.w.d1.sqlite.query(`SELECT action, status FROM approvals`).all()
    expect(rows).toEqual([
      { action: 'doc.edit', status: 'pending' },
      { action: 'doc.edit', status: 'pending' },
    ])
    // 読むのは、公開中でもできる。
    expect((await s.w.callTool(await s.key(s.cast.editor), 'doc_read', { id: s.cast.doc })).isError).toBe(false)
  })

  test('a link that was taken back or has expired does not count as public', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner, revokedAt: Date.now() - 1 })
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner, expiresAt: Date.now() - 1 })
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '元', replace: '新' }],
    })
    expect(edit.error).toBeNull()
  })
})

describe('doc_edit: checking base_version per block', () => {
  async function twoBlocks() {
    const s = await setup()
    const read = await fill(s, '段落A\n\n段落B\n\n段落C')
    const [a, b, c] = blockIds(read.data) as [string, string, string]
    return { s, read, a, b, c, base: read.data?.version as number }
  }

  test('a fix to a block that changed after base_version refuses the whole request, with every reason', async () => {
    const { s, a, b, c, base } = await twoBlocks()
    // ほかのエージェント（編集者）が A と B を変える。
    const other = await s.key(s.cast.editor)
    const changed = await s.w.callTool(other, 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [
        { op: 'replace_text', id: a, find: 'A', replace: 'A2' },
        { op: 'replace_text', id: b, find: 'B', replace: 'B2' },
      ],
    })
    expect(changed.error).toBeNull()
    const stale = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [
        { op: 'replace_text', id: c, find: 'C', replace: 'C3' },
        { op: 'replace_block', id: a, markdown: '古い元の上の A' },
        { op: 'delete_block', id: b },
      ],
    })
    expect(stale.error).toMatchObject({ error: 'conflict', status: 409, version: base + 1 })
    const problems = (stale.error as unknown as { problems: { op: number; reason: string; block: string }[] }).problems
    expect(problems.map((p) => [p.op, p.reason, p.block])).toEqual([
      [1, 'block_changed', a],
      [2, 'block_changed', b],
    ])
    // 1つも書いていない（C も変わっていない）。
    expect(await s.rawTexts(s.cast.doc)).toEqual(['段落A2', '段落B2', '段落C'])
  })

  test('when only other blocks changed, the request goes through', async () => {
    const { s, a, c, base } = await twoBlocks()
    await s.w.callTool(await s.key(s.cast.editor), 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [{ op: 'replace_text', id: a, find: 'A', replace: 'A2' }],
    })
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [
        { op: 'replace_text', id: c, find: 'C', replace: 'C3' },
        { op: 'insert_after', after: a, markdown: '足した段落' },
      ],
    })
    expect(edit.error).toBeNull()
    expect(await s.rawTexts(s.cast.doc)).toEqual(['段落A2', '足した段落', '段落B', '段落C3'])
  })

  test('replace_text: found twice → refused unless "occurrence" says which; then only that one changes', async () => {
    const s = await setup()
    const read = await fill(s, '赤と赤')
    const id = blockIds(read.data)[0]
    const owner = await s.key(s.cast.owner)
    const twice = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id, find: '赤', replace: '青' }],
    })
    expect(twice.error).toMatchObject({ error: 'invalid', status: 422 })
    expect(JSON.stringify(twice.error)).toContain('find_ambiguous')
    const second = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id, find: '赤', replace: '青', occurrence: 2 }],
    })
    expect(second.error).toBeNull()
    expect(await s.rawTexts(s.cast.doc)).toEqual(['赤と青'])
  })

  test('limits: more than 200 operations, or more than 200,000 characters, are refused before the room is asked', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const owner = await s.key(s.cast.owner)
    const before = s.rooms.calls.length
    const many = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: Array.from({ length: EDIT_MAX_OPS + 1 }, () => ({ op: 'insert_after', after: null, markdown: 'x' })),
    })
    expect(many.error).toMatchObject({ error: 'too_large', status: 413 })
    const big = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'insert_after', after: null, markdown: 'あ'.repeat(EDIT_MAX_CHARS + 1) }],
    })
    expect(big.error).toMatchObject({ error: 'too_large', status: 413 })
    expect(s.rooms.calls.length).toBe(before)
    expect(await s.rawTexts(s.cast.doc)).toEqual(['本文'])
  })

  // T2b-17（SPEC v08 2f 章 F14）: 文書の道具の答えには構造の数の印が無いので、いっぱいの断りの文で「複製」を案内する。
  test('a document at the struct limit: the refusal tells the agent to duplicate it and what the copy does not carry', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const owner = await s.key(s.cast.owner)
    s.rooms.tuning.maxStructs = 1
    const full = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'insert_after', after: null, markdown: 'もう1段落' }],
    })
    expect(full.error).toMatchObject({ error: 'too_large', status: 413 })
    expect(full.error?.fix).toContain('duplicate the document')
    expect(full.error?.fix).toContain('comments, version history and sharing are not copied')
    expect(await s.rawTexts(s.cast.doc)).toEqual(['本文'])
  })

  test('streaming (the default) shows the writing to an open screen, and the content is saved once', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const h = s.rooms.harness(s.cast.doc)
    const watcher = await h.connect(s.cast.viewer, { rules: DOC_EDITOR_RULES })
    const before = watcher.docMessages
    // 画面（T2a-5）が読む形: `user.kind === 'agent'` と、`cursor` の anchor・head（Yjs の相対位置の JSON）。
    const agentStates: Record<string, unknown>[] = []
    watcher.awareness.on('change', () => {
      for (const st of watcher.awareness.getStates().values()) {
        if ((st as { user?: { kind?: string } }).user?.kind === 'agent') agentStates.push(st as Record<string, unknown>)
      }
    })
    // 鍵の名前（鍵の持ち主が自由に付ける）はカーソルに出さない。頼んだ人の名前を出す（SPEC v05 5章）。
    const secret = await s.key(s.cast.owner)
    await s.w.db.update(apiKeys).set({ name: '社外秘の鍵の名前' }).where(eq(apiKeys.userId, s.cast.owner))
    await s.w.db.update(users).set({ name: 'うめ' }).where(eq(users.id, s.cast.owner))
    const edit = await s.w.callTool(secret, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [
        { op: 'insert_after', after: blockIds(read.data)[0], markdown: 'ながれて書かれる長い段落です。'.repeat(3) },
      ],
    })
    expect(edit.error).toBeNull()
    expect(edit.data?.streamed).toBeGreaterThan(1)
    expect(edit.data?.version).toBe((read.data?.version as number) + 1)
    expect(watcher.docMessages - before).toBeGreaterThan(1)
    const withCursor = agentStates.filter((st) => st.cursor)
    expect(withCursor.length).toBeGreaterThan(0)
    // toMatchObject は、確かめた相手の値を expect.any の物に書き換えるので、名前の確かめを先に置く（全部の状態を見る）。
    expect(withCursor.map((st) => (st.user as { name?: unknown }).name).every((n) => n === 'うめ')).toBe(true)
    expect(withCursor[0]).toMatchObject({
      user: { id: s.cast.owner, kind: 'agent', name: expect.any(String) },
      cursor: { anchor: expect.any(Object), head: expect.any(Object) },
    })
    expect(JSON.stringify(agentStates)).not.toContain('社外秘の鍵の名前')
    await h.close(watcher)
  })
})

describe('characters you cannot see: removed only for showing; matching and writing use the stored text (B123)', () => {
  const IVS = '\u{E0100}' // 異体字を選ぶ印（葛󠄀 など）
  const NAME = `葛${IVS}城さんと渡${'\u{E0101}'}邉さん`

  test('doc_read shows no variation selectors, but the document keeps them', async () => {
    const s = await setup()
    const read = await fill(s, NAME)
    expect(read.data?.markdown).toContain('葛城さんと渡邉さん')
    expect(read.text).not.toContain(IVS)
    expect(await s.rawTexts(s.cast.doc)).toEqual([NAME])
  })

  test('replace_text of another word, found in what the agent read, keeps the variation selectors', async () => {
    const s = await setup()
    const read = await fill(s, NAME)
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: 'さんと', replace: '様と', occurrence: 1 }],
    })
    expect(edit.error).toBeNull()
    expect(await s.rawTexts(s.cast.doc)).toEqual([`葛${IVS}城様と渡${'\u{E0101}'}邉さん`])
  })

  test('replace_text can find words across a variation selector (it searches what you can see)', async () => {
    const s = await setup()
    const read = await fill(s, NAME)
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      // 「葛城さん」は、元の文字では 葛・印・城 と並ぶ（印をまたぐ）。見える文字で探すので見つかり、印は残る。
      ops: [{ op: 'replace_text', id: blockIds(read.data)[0], find: '葛城さん', replace: '葛城様' }],
    })
    expect(edit.error).toBeNull()
    expect(await s.rawTexts(s.cast.doc)).toEqual([`葛${IVS}城様と渡${'\u{E0101}'}邉さん`])
  })

  test('replace_block with the text as read plus a change keeps the selectors where the text did not change', async () => {
    const s = await setup()
    const read = await fill(s, NAME)
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_block', id: blockIds(read.data)[0], markdown: '葛城さんと渡邉さんが来た' }],
    })
    expect(edit.error).toBeNull()
    expect(await s.rawTexts(s.cast.doc)).toEqual([`${NAME}が来た`])
  })

  test('replace_block that changes the formatting keeps the selectors too', async () => {
    const s = await setup()
    const read = await fill(s, NAME)
    const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_block', id: blockIds(read.data)[0], markdown: '**葛城さん**と渡邉さん' }],
    })
    expect(edit.error).toBeNull()
    const r = await s.raw(s.cast.doc)
    const para = r.tabs?.[0]?.nodes[0]
    expect(para?.content?.map((n) => [n.text, (n.marks ?? []).map((m) => m.type)])).toEqual([
      [`葛${IVS}城さん`, ['bold']],
      [`と渡${'\u{E0101}'}邉さん`, []],
    ])
  })
})

describe('doc_create', () => {
  test('creates a document owned by the caller with the content; doc_read returns it', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'doc_create', {
      title: '議事録',
      markdown: '# 議題\n\n- 一つ目\n- 二つ目\n\n[資料](https://example.com/)',
      orgId: s.cast.orgId,
    })
    expect(made.error).toBeNull()
    const id = made.data?.id as string
    expect(made.data).toMatchObject({ title: '議事録', tab: { title: expect.any(String) } })
    expect(made.data?.url).toContain(id)
    expect(((made.data?.blocks ?? []) as string[]).length).toBe(3)
    const row = s.w.d1.sqlite.query('SELECT kind, owner_id, title, org_id FROM artifacts WHERE id = ?').get(id)
    expect(row).toEqual({ kind: 'doc', owner_id: s.cast.owner, title: '議事録', org_id: s.cast.orgId })
    const audit = s.w.d1.sqlite
      .query("SELECT actor_via FROM audit_log WHERE action = 'artifact.create' AND target_id = ?")
      .get(id) as { actor_via: string }
    expect(audit.actor_via).toBe('api_key')
    const read = await s.w.callTool(owner, 'doc_read', { id })
    expect(blockIds(read.data)).toEqual(made.data?.blocks as string[])
    expect(read.data?.version).toBe(made.data?.version)
    expect(read.data?.markdown).toContain('# 議題')
    expect(read.data?.markdown).toContain('[資料](https://example.com/)')
  })

  test('without content, the document has one empty paragraph', async () => {
    const s = await setup()
    const made = await s.w.callTool(await s.key(s.cast.owner), 'doc_create', { orgId: s.cast.orgId })
    expect(made.error).toBeNull()
    expect(await s.rawTexts(made.data?.id as string)).toEqual([''])
  })

  test('a key without artifacts:write cannot create; no row is added', async () => {
    const s = await setup()
    const count = () => s.w.d1.sqlite.query('SELECT count(*) AS n FROM artifacts').get()
    const before = count()
    const made = await s.w.callTool(await s.key(s.cast.owner, ['artifacts:read']), 'doc_create', {
      orgId: s.cast.orgId,
      markdown: 'x',
    })
    expect(made.error).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(count()).toEqual(before)
  })

  test('an unsafe link is refused before anything is created', async () => {
    const s = await setup()
    const count = () => s.w.d1.sqlite.query('SELECT count(*) AS n FROM artifacts').get()
    const before = count()
    const made = await s.w.callTool(await s.key(s.cast.owner), 'doc_create', {
      orgId: s.cast.orgId,
      markdown: '[click](javascript:alert(1))',
    })
    expect(made.error).toMatchObject({ error: 'invalid', status: 422 })
    expect(count()).toEqual(before)
  })

  test('someone outside the organization cannot create in it', async () => {
    const s = await setup()
    const made = await s.w.callTool(await s.key(s.cast.outsider), 'doc_create', { orgId: s.cast.orgId })
    expect(made.isError).toBe(true)
    expect(made.error?.status).toBe(404)
  })
})

describe('before the target form is switched (production default until T2a-5)', () => {
  test('doc_read and doc_edit refuse a plain text document with the reason; doc_create creates nothing', async () => {
    const s = await setup({ target: DOC_RULES.plainText })
    const h = s.rooms.harness(s.cast.doc)
    const a = await h.connect(s.cast.owner, { rules: DOC_RULES.plainText })
    a.text.insert(0, '素の文字')
    await h.settle()
    await h.close(a)
    const owner = await s.key(s.cast.owner)
    const read = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc })
    expect(read.error).toMatchObject({ error: 'not_editor_form', status: 409 })
    expect(read.text).not.toContain('素の文字')
    const edit = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: 0,
      ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
    })
    expect(edit.error).toMatchObject({ error: 'not_editor_form', status: 409 })
    expect(h.room.document.getText('body').toString()).toBe('素の文字')
    const count = () => s.w.d1.sqlite.query('SELECT count(*) AS n FROM artifacts').get()
    const before = count()
    const made = await s.w.callTool(owner, 'doc_create', { orgId: s.cast.orgId, markdown: 'x' })
    expect(made.error).toMatchObject({ error: 'not_editor_form', status: 409 })
    expect(count()).toEqual(before)
  })
})

describe('descriptions and the guide', () => {
  // TO-1a: クラウド版の文の確かめは packages/cloud/src/guide.test.ts（差し込み口のある入口）へ移した。本体だけ（OSS 版の入口）
  // では、どの設定でもセルフホストの文。
  test('images: the self-hosted deployment (Access) says to point to images people added, on the OSS entry whatever the setting', async () => {
    const s = await setup()
    const read = async () => {
      const guide = await s.w.callTool(await s.key(s.cast.owner, ['artifacts:read']), 'get_guide', { kind: 'doc' })
      return ((guide.data?.docs ?? []) as string[]).join('\n')
    }
    // セルフホスト（Access）: /api/* は Access のログインの後ろで、API キーの HTTP の要求は通らない（5a 章）。
    s.w.setEnv({ LOGIN_PROVIDER: 'access' })
    const selfHost = await read()
    expect(selfHost).toContain(IMAGES_SELF_HOST)
    expect(selfHost).not.toContain(IMAGES_CLOUD)
    expect(selfHost).not.toContain('POST /api/artifacts/:id/attachments')
    // 設定が無い・ほかの値も、セルフホストの文（HTTP を勧めない側に倒す）。
    s.w.setEnv({ LOGIN_PROVIDER: undefined })
    expect(await read()).toContain(IMAGES_SELF_HOST)
    // クラウド版のログインの値でも、差し込み口が無ければ、セルフホストの文（HTTP を勧めない側に倒す）。
    s.w.setEnv({ LOGIN_PROVIDER: LOGIN_PROVIDERS.find((v) => v !== 'access') })
    const misplaced = await read()
    expect(misplaced).toBe(selfHost)
    expect(misplaced).not.toContain(IMAGES_CLOUD)
  })

  test('doc_edit and get_guide state the known behaviour, streaming, busy blocks and calling at the same time', async () => {
    const s = await setup()
    const guide = await s.w.callTool(await s.key(s.cast.owner, ['artifacts:read']), 'get_guide', { kind: 'doc' })
    const docs = ((guide.data?.docs ?? []) as string[]).join('\n')
    expect(docs).toContain('cannot undo your change with their own undo') // 条件 f
    expect(docs).toContain('one doc_edit at a time') // 同時に呼ぶとき
    expect(docs).toContain('only the showing stops') // 流す途中の取り消し（T2a-3 の 2.5）
    expect(docs).toContain('saved once, all or nothing')
    expect(docs).toContain('access is checked at that')
    expect(docs).toContain(`at most about ${STREAM_MAX_MS / 1000} seconds`)
    for (const name of ['text.rescued', 'text.lost', 'ids.repaired']) expect(docs).toContain(`"${name}"`)
    expect(docs).toContain('its "version" is not the current one') // 冪等キーの送り直し（レビュー2回目）
    expect(docs).toContain('"block_busy"')
    expect(docs).toContain(`last ${BUSY_WINDOW_MS / 1000} seconds`)
    expect(docs).toContain('approval_required')
    expect(docs).toContain('only for showing')
    // 画像の決まりは配置ごと（SPEC v05 5a 章）。この試しの配置はセルフホスト（Access）: HTTP の経路は使えないので、
    // 人が上げた画像の ID を指す。クラウド版の文は、下の「images: …」の試し。
    expect(docs).toContain(IMAGES_SELF_HOST)
    expect(docs).not.toContain('/api/')
    expect(docs).toContain('(attachment:ID)')
    for (const words of [
      'undo',
      'one doc_edit at a time',
      'only the showing stops',
      'saved once, all or nothing',
      'access is checked at that moment',
      'about 2.4 seconds',
      `last ${BUSY_WINDOW_MS / 1000} seconds`,
      'block_busy',
      'approval_required',
    ]) {
      expect(DOC_EDIT_DESCRIPTION).toContain(words)
    }
  })

  test('the busy window and the longest streaming wait in the texts are the room defaults', () => {
    expect(BUSY_WINDOW_MS).toBe(DEFAULT_TUNING.busyWindowMs)
    expect(STREAM_MAX_MS).toBe(DEFAULT_TUNING.streamStepMs * DEFAULT_TUNING.streamMaxBatches)
  })

  test('get_events explains the three document events, one line each', () => {
    const lines = GET_EVENTS_DESCRIPTION.split('\n')
    for (const name of ['text.rescued', 'text.lost', 'ids.repaired']) {
      expect(lines.filter((l) => l.startsWith(`- "${name}": `))).toHaveLength(1)
    }
  })
})

describe('document events use the "thing.what_happened" names', () => {
  test('get_events returns the new names; a row stored under an old name (before the rename) reads the same', async () => {
    // 部屋が新しい名前で残すことは、T2a-3 のテスト（src/doc/ops/room-edit.test.ts、inflight.test.ts、workerd doc-ops）が見る。
    const s = await setup()
    for (const [seq, type] of [
      [900, 'text.rescued'],
      [901, 'text_lost'],
      [902, 'ids.repaired'],
    ] as const) {
      s.w.d1.sqlite.run(
        "INSERT INTO events (artifact_id, seq, type, payload, actor_via, created_at) VALUES (?, ?, ?, '{}', 'system', ?)",
        [s.cast.doc, seq, type, Date.now()],
      )
    }
    const ev = await s.w.callTool(await s.key(s.cast.owner), 'get_events', { artifactId: s.cast.doc, after: 899 })
    expect(((ev.data?.events ?? []) as { type: string }[]).map((e) => e.type)).toEqual([
      'text.rescued',
      'text.lost',
      'ids.repaired',
    ])
  })
})

describe('idempotency keys (doc_edit and doc_create)', () => {
  // 印は、だれの・どの鍵の要求かで分かれる（同じ人でも、別の鍵からの同じキーは別の依頼）。同じ鍵で送り直す。
  const ownerKeys = new WeakMap<Setup, Promise<string>>()
  const ownerKey = (s: Setup) => {
    let k = ownerKeys.get(s)
    if (!k) {
      k = s.key(s.cast.owner)
      ownerKeys.set(s, k)
    }
    return k
  }
  const insert = (s: Setup, base: number, key?: string, text = '足した段落') =>
    ownerKey(s).then((owner) =>
      s.w.callTool(owner, 'doc_edit', {
        id: s.cast.doc,
        base_version: base,
        ops: [{ op: 'insert_after', after: null, markdown: text }],
        stream: false,
        ...(key ? { idempotency_key: key } : {}),
      }),
    )

  test('doc_edit insert_after sent twice with the same key adds one paragraph; the second answer is the first one', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    const first = await insert(s, base, 'key-edit-1')
    expect(first.error).toBeNull()
    const second = await insert(s, base, 'key-edit-1')
    expect(second.error).toBeNull()
    expect(second.data).toMatchObject({ version: first.data?.version, results: first.data?.results, replayed: true })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '本文'])
    // キーなしでは、送り直すと2つ入る（だからキーを勧める）。
    await insert(s, base)
    await insert(s, base)
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '足した段落', '足した段落', '本文'])
  })

  test('the same key with a different change is refused (422) and writes nothing', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    await insert(s, base, 'key-edit-2', '一つ目')
    const other = await insert(s, base, 'key-edit-2', '別の中身')
    expect(other.error).toMatchObject({ error: 'idempotency_key_reused', status: 422 })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['一つ目', '本文'])
  })

  test('saved, then the answer was lost (and the room restarted): the second call returns the first result', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    s.rooms.loseAnswers['/internal/edit'] = 1
    const lost = await insert(s, base, 'key-edit-3')
    expect(lost.error).toMatchObject({ status: 503 })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '本文']) // 1回目は保存されている
    s.rooms.harness(s.cast.doc).wake() // 部屋が落ちて起き直した（印は SQLite に残る）
    const again = await insert(s, base, 'key-edit-3')
    expect(again.error).toBeNull()
    expect(again.data).toMatchObject({ version: base + 1, replayed: true })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '本文'])
  })

  test('the same key from another key of the same person is a different request', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    await insert(s, base, 'per-key')
    const other = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [{ op: 'insert_after', after: null, markdown: '足した段落' }],
      stream: false,
      idempotency_key: 'per-key',
    })
    expect(other.data?.replayed).toBeUndefined()
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '足した段落', '本文'])
  })

  test('the same key from another person, or on another document, is a different request', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    await insert(s, base, 'shared-key')
    const editor = await s.key(s.cast.editor)
    const byEditor = await s.w.callTool(editor, 'doc_edit', {
      id: s.cast.doc,
      base_version: base,
      ops: [{ op: 'insert_after', after: null, markdown: '足した段落' }],
      stream: false,
      idempotency_key: 'shared-key',
    })
    expect(byEditor.error).toBeNull()
    expect(byEditor.data?.replayed).toBeUndefined()
    expect(await s.rawTexts(s.cast.doc)).toEqual(['足した段落', '足した段落', '本文'])
  })

  test('a person who lost edit access does not get the stored answer', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const base = read.data?.version as number
    const editor = await s.key(s.cast.editor)
    const call = () =>
      s.w.callTool(editor, 'doc_edit', {
        id: s.cast.doc,
        base_version: base,
        ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
        stream: false,
        idempotency_key: 'key-edit-5',
      })
    expect((await call()).error).toBeNull()
    s.w.d1.sqlite.run("UPDATE shares SET role = 'viewer' WHERE artifact_id = ? AND subject_id = ?", [
      s.cast.doc,
      s.cast.editor,
    ])
    expect((await call()).error).toMatchObject({ error: 'role_insufficient', status: 403 })
  })

  test('doc_create sent twice with the same key creates one document with its content once', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const count = () =>
      (s.w.d1.sqlite.query("SELECT count(*) AS n FROM artifacts WHERE kind = 'doc'").get() as { n: number }).n
    const before = count()
    const args = {
      title: '一つだけ',
      markdown: '# 見出し\n\n本文',
      orgId: s.cast.orgId,
      idempotency_key: 'key-create-1',
    }
    const first = await s.w.callTool(owner, 'doc_create', args)
    const second = await s.w.callTool(owner, 'doc_create', args)
    expect(first.error).toBeNull()
    expect(second.error).toBeNull()
    expect(second.data?.id).toBe(first.data?.id)
    expect(second.data?.replayed).toBe(true)
    expect(count()).toBe(before + 1)
    expect(await s.rawTexts(first.data?.id as string)).toEqual(['見出し', '本文'])
    const different = await s.w.callTool(owner, 'doc_create', { ...args, markdown: '別の中身' })
    expect(different.error).toMatchObject({ error: 'idempotency_key_reused', status: 422 })
    expect(count()).toBe(before + 1)
  })

  test('doc_create: the content was saved but the answer was lost; the same key returns the same document, content once', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const args = { markdown: '中身の段落', orgId: s.cast.orgId, idempotency_key: 'key-create-2' }
    s.rooms.loseAnswers['/internal/edit'] = 1
    const lost = await s.w.callTool(owner, 'doc_create', args)
    expect(lost.isError).toBe(true)
    const made = (lost.error as unknown as { created: { id: string } }).created
    expect(await s.rawTexts(made.id)).toEqual(['中身の段落'])
    // 送り直す前に、ほかのだれかが中身を直した。印が無ければ、送り直しが最初の段落を入れ直して、この直しを消す。
    const now = await s.w.callTool(owner, 'doc_read', { id: made.id })
    await s.w.callTool(owner, 'doc_edit', {
      id: made.id,
      base_version: now.data?.version,
      ops: [{ op: 'replace_text', id: blockIds(now.data)[0], find: '中身', replace: '人が直した' }],
      stream: false,
    })
    const again = await s.w.callTool(owner, 'doc_create', args)
    expect(again.error).toBeNull()
    expect(again.data).toMatchObject({ id: made.id, replayed: true })
    expect(await s.rawTexts(made.id)).toEqual(['人が直したの段落'])
  })

  test('a malformed key is refused before anything is written', async () => {
    const s = await setup()
    const read = await fill(s, '本文')
    const bad = await insert(s, read.data?.version as number, 'スペース を 含む')
    expect(bad.error).toMatchObject({ error: 'invalid_idempotency_key', status: 422 })
    expect(await s.rawTexts(s.cast.doc)).toEqual(['本文'])
  })
})

describe('idempotency marks in the room are cleaned up (review 2)', () => {
  const hex = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')

  test('with more live marks than one sweep looks at, in random key order, every expired mark is still removed; live ones stay', async () => {
    const s = await setup()
    await fill(s, '本文')
    const h = s.rooms.harness(s.cast.doc)
    const T = Date.now()
    h.control.now = T
    const write = async () => {
      const res = await s.rooms.binding.get(s.rooms.binding.idFromName(s.cast.doc)).fetch(
        roomRequest(s.cast.doc, ROOM_PATH.edit, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [ROOM_HEADER.user]: s.cast.owner, [ROOM_HEADER.kind]: 'doc' },
          body: JSON.stringify({
            base_version: 0,
            ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
            idem: { mark: hex(), hash: hex() },
          }),
        }),
      )
      expect(res.status).toBe(200)
    }
    const store = () => (h.room as unknown as { store: { kvList(prefix: string): { key: string }[] } }).store
    const marks = () => store().kvList('docedit:').length
    const index = () => store().kvList('docedit-exp:').length
    for (let i = 0; i < 250; i++) await write() // 古い印（あとで切れる）
    h.control.now = T + EDIT_MARK_TTL_MS - 60 * 60_000
    for (let i = 0; i < 300; i++) await write() // 新しい印（まだ生きている。1回の掃除が見る数より多い）
    expect(marks()).toBe(550)
    expect(index()).toBe(550)
    h.control.now = T + EDIT_MARK_TTL_MS + 1 // 古い250個だけが切れた
    await write() // 掃除1回目（期限の順に200個まで）
    await write() // 掃除2回目
    await write() // 掃除3回目（もう切れたものは無い）
    expect(marks()).toBe(303)
    expect(index()).toBe(303)
  }, 60_000)
})

describe('markdown_losses: Markdown that documents do not support is named, not refused (T2b-6, SPEC v08 2d B7)', () => {
  const UNSUPPORTED =
    '本文[^1]です。\n\n[^1]: 出典\n\n<details>\n<summary>開く</summary>\n\n中身\n\n</details>\n\n> [!DANGER]\n> 注意'

  test('doc_create: written, and the answer has every kind with its count', async () => {
    const s = await setup()
    const made = await s.w.callTool(await s.key(s.cast.owner), 'doc_create', {
      orgId: s.cast.orgId,
      markdown: UNSUPPORTED,
    })
    expect(made.error).toBeNull()
    expect(made.data?.markdown_losses).toEqual([
      { kind: 'details_as_text', count: 1 },
      { kind: 'footnote_as_text', count: 2 },
      { kind: 'callout_as_quote', count: 1 },
    ])
    expect(made.data?.markdown_losses_note).toBe(MARKDOWN_LOSSES_NOTE)
    // 文字として残った（黙って消えていない）。
    const texts = await s.rawTexts(String(made.data?.id))
    expect(texts[0]).toBe('本文[^1]です。')
    expect(texts[1]).toBe('[^1]: 出典')
  })

  test('doc_edit: counts are added up over the operations; an edit with nothing unsupported has no markdown_losses', async () => {
    const s = await setup()
    const read = await fill(s, '元の文')
    const owner = await s.key(s.cast.owner)
    const id = blockIds(read.data)[0]
    const edit = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [
        { op: 'replace_block', id, markdown: '新しい文[^1]' },
        { op: 'insert_after', after: id, markdown: '後の文[^2] と <u>下線</u>\n\n[^2]: 説明' },
      ],
      stream: false,
    })
    expect(edit.error).toBeNull()
    expect(edit.data?.markdown_losses).toEqual([
      { kind: 'html_as_text', count: 2 },
      { kind: 'footnote_as_text', count: 3 },
    ])
    const plain = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: edit.data?.version,
      ops: [{ op: 'replace_text', id, find: '新しい', replace: '直した' }],
      stream: false,
    })
    expect(plain.error).toBeNull()
    expect(plain.data).not.toHaveProperty('markdown_losses')
    expect(plain.data).not.toHaveProperty('markdown_losses_note')
  })

  test('a document read back and written back block by block reports nothing and changes nothing (trailing line breaks too)', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    // 段落の終わりの改行2つ（リストの中。L7）と、文字として残った脚注。
    const made = await s.w.callTool(owner, 'doc_create', { orgId: s.cast.orgId, markdown: '- 文<br><br>\n\n本文[^1]' })
    expect(made.error).toBeNull()
    const docId = String(made.data?.id)
    const before = await s.raw(docId)
    const read = await s.w.callTool(owner, 'doc_read', { id: docId })
    const parts = String(read.data?.markdown)
      .split(/\n?<!-- b:[^ ]+ -->\n/)
      .filter((p) => p.trim() !== '')
    const ids = blockIds(read.data)
    for (const b of (read.data?.blocks ?? []) as { markdown_losses?: string[] }[])
      expect(b.markdown_losses).toBeUndefined()
    const back = await s.w.callTool(owner, 'doc_edit', {
      id: docId,
      base_version: read.data?.version,
      ops: ids.map((bid, i) => ({ op: 'replace_block', id: bid, markdown: parts[i]!.trim() })),
      stream: false,
    })
    expect(back.error).toBeNull()
    expect(back.data).not.toHaveProperty('markdown_losses')
    const after = await s.raw(docId)
    const strip = (r: typeof before) => JSON.stringify(r.tabs?.[0]?.nodes.map((n) => textOf(n)))
    expect(strip(after)).toBe(strip(before))
    expect(after.tabs?.[0]?.nodes.length).toBe(before.tabs?.[0]?.nodes.length)
  })

  test('get_guide lists every kind that markdown_losses can name; doc_create and doc_edit point to it', async () => {
    const s = await setup()
    const guide = await s.w.callTool(await s.key(s.cast.owner, ['artifacts:read']), 'get_guide', { kind: 'doc' })
    const docs = ((guide.data?.docs ?? []) as string[]).join('\n')
    expect(docs).toContain(DOC_MARKDOWN_UNSUPPORTED)
    for (const kind of READ_NOTES) expect(docs).toContain(`"${kind}"`)
    expect(DOC_EDIT_DESCRIPTION).toContain('"markdown_losses"')
    expect(DOC_CREATE_DESCRIPTION).toContain('"markdown_losses"')
  })
})

describe('タブ（T2b-9）', () => {
  test('add_tab・rename_tab で足して名前を変え、tab を名指しして読み・書きできる', async () => {
    const s = await setup()
    const read = await fill(s, '一つめ')
    const owner = await s.key(s.cast.owner)
    const add = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [{ op: 'add_tab', title: '付録', markdown: '付録の文' }],
      stream: false,
    })
    expect(add.error).toBeNull()
    const tab = ((add.data?.results ?? []) as { tab: string }[])[0]?.tab as string
    const rename = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: add.data?.version,
      ops: [{ op: 'rename_tab', tab, title: '付録 A' }],
    })
    expect(rename.error).toBeNull()
    const second = await s.w.callTool(owner, 'doc_read', { id: s.cast.doc, tab })
    expect(second.data?.tab).toEqual({ id: tab, title: '付録 A' })
    expect(String(second.data?.markdown)).toContain('付録の文')
    expect(((second.data?.tabs ?? []) as { title: string }[]).map((t) => t.title)).toEqual(['', '付録 A'])
    const write = await s.w.callTool(owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: second.data?.version,
      tab,
      ops: [{ op: 'insert_after', after: null, markdown: '先頭に足した' }],
      stream: false,
    })
    expect(write.error).toBeNull()
    expect((await s.raw(s.cast.doc)).tabs?.[1]?.nodes.map((n) => textOf(n))).toEqual(['先頭に足した', '付録の文'])
    expect(await s.rawTexts(s.cast.doc)).toEqual(['一つめ'])
  })

  test('道具では、タブを消す・並べ替えるはできない（形で断る。部屋は変わらない）', async () => {
    const s = await setup()
    const read = await fill(s, '一つめ')
    const tab = ((read.data?.tabs ?? []) as { id: string }[])[0]?.id
    for (const op of [
      { op: 'delete_tab', tab },
      { op: 'move_tab', tab, after: null },
    ]) {
      const edit = await s.w.callTool(await s.key(s.cast.owner), 'doc_edit', {
        id: s.cast.doc,
        base_version: read.data?.version,
        ops: [op],
      })
      expect(edit.isError).toBe(true)
    }
    expect((await s.raw(s.cast.doc)).tabs).toHaveLength(1)
  })

  test('頼んだ人の権限を超えない: 閲覧・コメントの人のエージェントは、タブを足せない', async () => {
    const s = await setup()
    const read = await fill(s, '一つめ')
    for (const who of [s.cast.viewer, s.cast.commenter]) {
      const edit = await s.w.callTool(await s.key(who), 'doc_edit', {
        id: s.cast.doc,
        base_version: read.data?.version,
        ops: [{ op: 'add_tab', title: 'x' }],
      })
      expect(edit.error).toMatchObject({ error: 'role_insufficient', status: 403 })
    }
    expect((await s.raw(s.cast.doc)).tabs).toHaveLength(1)
  })

  test('公開中の文書では、タブの操作も承認を頼む。承認の下見に、タブの行（足す・名前）が入る', async () => {
    const s = await setup()
    const read = await fill(s, '公開中の文')
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner })
    const tab = ((read.data?.tabs ?? []) as { id: string }[])[0]?.id
    const edit = await s.w.callTool(await s.key(s.cast.editor), 'doc_edit', {
      id: s.cast.doc,
      base_version: read.data?.version,
      ops: [
        { op: 'rename_tab', tab, title: '本文' },
        { op: 'add_tab', title: '新しいタブ', markdown: '新しい文' },
      ],
    })
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    expect((await s.raw(s.cast.doc)).tabs).toHaveLength(1)
    const row = s.w.d1.sqlite.query(`SELECT change FROM approvals`).get() as { change: string } | null
    const change = JSON.parse(String(row?.change ?? '{}'))
    const blocks = (change.preview ?? []) as Record<string, unknown>[]
    expect(blocks.filter((b) => b.tabTitle === true).map((b) => [b.before, b.after])).toEqual([
      ['', '本文'],
      [null, '新しいタブ'],
    ])
    expect(blocks.some((b) => b.tabTitle === undefined && b.after === '新しい文')).toBe(true)
  })
})

describe('callouts, captions, image rows and images in cells (TE-2, SPEC_doc_rich_v01 S3)', () => {
  const ids = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'].map((x) => `${x.repeat(4)}-${x.repeat(2)}-4aaa-8aaa-${x.repeat(6)}`)
  const RICH = [
    '> [!WARNING]',
    '> Take a backup first.',
    '',
    `![Home](attachment:${ids[0]} "The home screen") ![List](attachment:${ids[1]}) ![Settings](attachment:${ids[2]})`,
    `![Search](attachment:${ids[3]}) ![Share](attachment:${ids[4]}) ![Notices](attachment:${ids[5]})`,
    '',
    '| Screen | About |',
    '| --- | --- |',
    `| ![Home](attachment:${ids[0]}) | The first screen |`,
  ].join('\n')

  test('doc_create with the spec example makes the parts with no markdown_losses; doc_read gives the same form back', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'doc_create', { orgId: s.cast.orgId, markdown: RICH })
    expect(made.error).toBeNull()
    expect(made.data).not.toHaveProperty('markdown_losses')
    const docId = String(made.data?.id)
    const nodes = (await s.raw(docId)).tabs?.[0]?.nodes ?? []
    expect(nodes.map((n) => n.type)).toEqual(['callout', 'gallery', 'table'])
    expect(nodes[0]?.attrs?.kind).toBe('warning')
    expect(nodes[1]?.attrs?.columns).toBe(3)
    expect(nodes[1]?.content).toHaveLength(6)
    expect(nodes[1]?.content?.[0]?.attrs?.caption).toBe('The home screen')
    const cell = nodes[2]?.content?.[1]?.content?.[0]
    expect(cell?.content?.[0]?.type).toBe('image')
    const read = await s.w.callTool(owner, 'doc_read', { id: docId })
    const blocks = (read.data?.blocks ?? []) as { type: string; markdown_losses?: string[] }[]
    expect(blocks.map((b) => b.type)).toEqual(['callout', 'gallery', 'table'])
    for (const b of blocks) expect(b.markdown_losses).toBeUndefined()
    const body = String(read.data?.markdown).replace(/<!-- b:[^ ]+ -->\n/g, '')
    expect(body.trim()).toBe(
      [
        '> [!WARNING]',
        '> Take a backup first.',
        '',
        `![Home](attachment:${ids[0]} "The home screen") ![List](attachment:${ids[1]}) ![Settings](attachment:${ids[2]})`,
        `![Search](attachment:${ids[3]}) ![Share](attachment:${ids[4]}) ![Notices](attachment:${ids[5]})`,
        '',
        '| Screen | About |',
        '| --- | --- |',
        `| ![Home](attachment:${ids[0]}) | The first screen |`,
      ].join('\n'),
    )
  })

  test('a callout and an image row are blocks with IDs: replace_block on them works; read back and written back changes nothing', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const made = await s.w.callTool(owner, 'doc_create', { orgId: s.cast.orgId, markdown: RICH })
    const docId = String(made.data?.id)
    const read = await s.w.callTool(owner, 'doc_read', { id: docId })
    const [calloutId, galleryId] = blockIds(read.data)
    const before = (await s.raw(docId)).tabs?.[0]?.nodes ?? []
    // 読んだ各ブロックの Markdown を、そのまま書き戻す: 中身は一字も変わらない（ID・種類・列・キャプションも）。
    // 読んだ Markdown を、ID の印（`<!-- b:ID -->`）で、ブロックごとに分ける。
    const parts = String(read.data?.markdown)
      .split(/<!-- b:([^ ]+) -->\n/)
      .slice(1)
    const ops: { op: string; id: string; markdown: string }[] = []
    for (let i = 0; i < parts.length; i += 2) ops.push({ op: 'replace_block', id: parts[i]!, markdown: parts[i + 1]!.trim() })
    expect(ops.map((o) => o.id)).toEqual(blockIds(read.data))
    const back = await s.w.callTool(owner, 'doc_edit', { id: docId, base_version: read.data?.version, ops, stream: false })
    expect(back.isError).toBeFalsy()
    expect(back.error).toBeNull()
    expect((await s.raw(docId)).tabs?.[0]?.nodes ?? []).toEqual(before)
    const reread = await s.w.callTool(owner, 'doc_read', { id: docId })
    expect(reread.data?.markdown).toBe(read.data?.markdown)
    // 変わらない書き戻しは、版も増やさない。
    expect(reread.data?.version).toBe(read.data?.version)
    // replace_text は、画像の代替の文字・キャプションを探さない（並びには文字が無い）。
    const text = await s.w.callTool(owner, 'doc_edit', {
      id: docId,
      base_version: reread.data?.version,
      ops: [{ op: 'replace_text', id: galleryId, find: 'The home screen', replace: 'Home' }],
      stream: false,
    })
    expect(text.error?.problems).toEqual([{ op: 0, reason: 'find_not_found', block: galleryId }])
    // 囲みの種類と中身、並び（2枚。1行めの枚数が列の数）を replace_block で入れ替える。ID は同じ。
    const edit = await s.w.callTool(owner, 'doc_edit', {
      id: docId,
      base_version: reread.data?.version,
      ops: [
        { op: 'replace_block', id: calloutId, markdown: '> [!TIP]\n> Back up every day.' },
        {
          op: 'replace_block',
          id: galleryId,
          markdown: `![Home](attachment:${ids[0]} "Home") ![List](attachment:${ids[1]})`,
        },
      ],
      stream: false,
    })
    expect(edit.isError).toBeFalsy()
    expect(edit.error).toBeNull()
    const nodes = (await s.raw(docId)).tabs?.[0]?.nodes ?? []
    expect(nodes[0]?.type).toBe('callout')
    expect(nodes[0]?.attrs?.kind).toBe('tip')
    expect(nodes[0]?.attrs?.id).toBe(calloutId)
    expect(nodes[1]?.type).toBe('gallery')
    expect(nodes[1]?.attrs?.id).toBe(galleryId)
    expect(nodes[1]?.attrs?.columns).toBe(2)
    expect(nodes[1]?.content?.map((n) => n.attrs?.attachment)).toEqual([ids[0], ids[1]])
    expect(nodes[1]?.content?.[0]?.attrs?.caption).toBe('Home')
  })

  test('get_guide teaches callouts, captions, image rows and images in cells (English only)', async () => {
    const s = await setup()
    const guide = await s.w.callTool(await s.key(s.cast.owner, ['artifacts:read']), 'get_guide', { kind: 'doc' })
    const docs = ((guide.data?.docs ?? []) as string[]).join('\n')
    expect(docs).toContain('[!WARNING]')
    expect(docs).toContain('"Caption"')
    expect(docs).toContain('side by side')
    expect(docs).toContain('| ![alt](attachment:ID) | text |')
    expect(docs).not.toContain('callouts > [!NOTE] ("callout_as_quote"')
    expect(/[぀-ヿ一-鿿]/.test(docs)).toBe(false)
  })
})
