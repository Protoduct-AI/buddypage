// T2b-7: MCP の道具とメンション（`@[名前](person:ID)`）。本物の部屋（test/doc-kit.ts）で。
// 判定: 見られない人の ID を直に書いても断られる（何も書かない）。エージェントは、頼んだ人が見られる人だけをメンション
// できる。共有を外された人のチップは、名前を出さずに `(hidden)`。メンションで共有が広がらない。知らせは今見られる人に。
import { describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { mentionedPeople } from '@app/editor'
import { and, eq, isNull } from 'drizzle-orm'
import { events, notifications, shares, users } from '../db/schema'
import { seedCast, seedLinkShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { type McpWorld, makeMcpWorld } from '../test/mcp-kit'
import { STAGE1_TOOLS } from './tools'
import { createDocCreateTool } from './tools/doc-create'

const Room = await loadRoomClass(mock.module)
const EDITOR = DOC_RULES.editor

async function setup() {
  const w = await makeMcpWorld(mock.module, {
    tools: [...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'), createDocCreateTool({ docRulesTarget: EDITOR })],
  })
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: EDITOR })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding })
  for (const [who, name] of [
    ['owner', '持ち主の織田'],
    ['editor', '編集の江藤'],
    ['viewer', '閲覧の伊藤'],
    ['commenter', 'コメントの小森'],
    ['member', 'メンバーの目黒'],
  ] as const) {
    await w.db.update(users).set({ name }).where(eq(users.id, cast[who]))
  }
  const key = (who: string, scopes: Parameters<McpWorld['key']>[1] = ['artifacts:read', 'artifacts:write']) =>
    w.key(who, scopes)
  const raw = async (id = cast.doc) => {
    const r = await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind: 'doc' })
    if (!r.ok || !r.tabs) throw new Error('read failed')
    return r
  }
  const editor = await key(cast.editor)
  const read = async (bearer = editor, id = cast.doc) => w.callTool(bearer, 'doc_read', { id })
  const edit = async (markdown: string, bearer = editor) => {
    const r = await read(bearer)
    const first = ((r.data?.blocks ?? []) as { id: string }[])[0]?.id
    return w.callTool(bearer, 'doc_edit', {
      id: cast.doc,
      base_version: r.data?.version,
      ops: [{ op: 'replace_block', id: first, markdown }],
      stream: false,
    })
  }
  const notices = async (recipient: string) =>
    (await w.db.select().from(notifications).where(eq(notifications.recipientId, recipient))).filter((n) =>
      n.type.startsWith('mention.'),
    )
  const liveShares = async () => (await w.db.select().from(shares).where(isNull(shares.revokedAt))).length
  return { w, cast, key, raw, read, edit, editor, notices, liveShares }
}

describe('doc_edit とメンション', () => {
  test('見られる人: 書ける。文書には ID だけ。その人に知らせ、出来事に ID だけ。頼んだ人（鍵の持ち主）には知らせない', async () => {
    const s = await setup()
    const res = await s.edit(`確認を @[だれか](person:${s.cast.viewer}) と @[自分](person:${s.cast.editor})`)
    expect(res.error).toBeNull()
    const nodes = (await s.raw()).tabs?.[0]?.nodes ?? []
    expect(mentionedPeople(nodes)).toEqual([s.cast.viewer, s.cast.editor])
    expect(JSON.stringify(nodes)).not.toContain('だれか')
    expect((await s.notices(s.cast.viewer)).map((n) => n.type)).toEqual(['mention.body'])
    expect(await s.notices(s.cast.editor)).toEqual([])
    const ev = (await s.w.db.select().from(events).where(eq(events.type, 'mention.added')))[0]
    expect(ev?.payload).toEqual({ people: [s.cast.viewer], in: 'body' })
  })

  test('見られない人の ID は断る（mention_not_allowed）。何も書かない。共有は広がらない', async () => {
    const s = await setup()
    const before = await s.read()
    const shareCount = await s.liveShares()
    for (const id of [s.cast.member, s.cast.admin, s.cast.outsider, s.cast.guestNoShare, s.cast.removed, 'nobody']) {
      const res = await s.edit(`@[x](person:${id}) さん`)
      expect(`${id}: ${res.error?.error}`).toBe(`${id}: mention_not_allowed`)
      expect(res.text).not.toContain('目黒')
    }
    const after = await s.read()
    expect(after.data?.version).toBe(before.data?.version)
    expect(after.data?.markdown).toBe(before.data?.markdown)
    expect(await s.liveShares()).toBe(shareCount)
    expect((await s.w.db.select().from(notifications)).length).toBe(0)
  })

  test('閲覧の鍵は書けない（メンションの確かめの前に、権限で断る）', async () => {
    const s = await setup()
    const viewerKey = await s.key(s.cast.viewer)
    const res = await s.edit(`@[x](person:${s.cast.owner})`, viewerKey)
    expect(res.error?.error).not.toBe('mention_not_allowed')
    expect(res.isError).toBe(true)
  })
})

describe('doc_read とメンションの名前', () => {
  test('見られる人は名前、共有を外された人は (hidden)。外された人のチップは、書き直しで残せる。足すのは断る', async () => {
    const s = await setup()
    expect((await s.edit(`a @[x](person:${s.cast.viewer}) b`)).error).toBeNull()
    const md = String((await s.read()).data?.markdown)
    expect(md).toContain(`@[閲覧の伊藤](person:${s.cast.viewer})`)
    await s.w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, s.cast.viewer))
    const hidden = await s.read()
    expect(String(hidden.data?.markdown)).toContain(`@[(hidden)](person:${s.cast.viewer})`)
    expect(hidden.text).not.toContain('伊藤')
    // 読んだまま書き戻す（チップを残す）のは通る。
    const kept = await s.edit(`a2 @[(hidden)](person:${s.cast.viewer}) b`)
    expect(kept.error).toBeNull()
    // 共有を外された後は、知らせも見えない（一覧の条件）。
    // 外された人を新しく足す（別のブロック）は断る。
    const r = await s.read()
    const added = await s.w.callTool(s.editor, 'doc_edit', {
      id: s.cast.doc,
      base_version: r.data?.version,
      ops: [{ op: 'insert_after', after: null, markdown: `新しく @[x](person:${s.cast.member})` }],
      stream: false,
    })
    expect(added.error?.error).toBe('mention_not_allowed')
  })

  test('日付のチップは @[日付](date:日付) で読み書きできる', async () => {
    const s = await setup()
    expect((await s.edit('締切 @[x](date:2026-12-01)')).error).toBeNull()
    expect(String((await s.read()).data?.markdown)).toContain('@[2026-12-01](date:2026-12-01)')
  })
})

describe('doc_create とメンション', () => {
  test('新しい文書は作った人だけが見られる: ほかの人のメンションは、作る前に断る（文書を残さない）', async () => {
    const s = await setup()
    const owner = await s.key(s.cast.owner)
    const { artifacts } = await import('../db/schema')
    const count = (await s.w.db.select().from(artifacts)).length
    const res = await s.w.callTool(owner, 'doc_create', {
      title: 'x',
      markdown: `@[x](person:${s.cast.editor}) 見て`,
    })
    expect(res.error?.error).toBe('mention_not_allowed')
    expect(res.error && 'created' in res.error).toBe(false)
    expect((await s.w.db.select().from(artifacts)).length).toBe(count)
    // 自分のメンションと日付は書ける。
    const ok = await s.w.callTool(owner, 'doc_create', {
      title: 'y',
      markdown: `@[me](person:${s.cast.owner}) @[d](date:2026-01-02)`,
    })
    expect(ok.error).toBeNull()
  })
})

describe('find_people', () => {
  test('本文: 編集の鍵に、見られる人だけ（ID と名前だけ、メールなし、鍵の持ち主は除く）。書く形も返す', async () => {
    const s = await setup()
    const res = await s.w.callTool(s.editor, 'find_people', { id: s.cast.doc })
    expect(res.error).toBeNull()
    const people = res.data?.people as { id: string; name: string | null }[]
    const ids = new Set(people.map((p) => p.id))
    expect(ids.has(s.cast.viewer)).toBe(true)
    expect(ids.has(s.cast.owner)).toBe(true)
    expect(ids.has(s.cast.editor)).toBe(false)
    expect(ids.has(s.cast.member)).toBe(false)
    expect(ids.has(s.cast.guestNoShare)).toBe(false)
    expect(res.text).not.toContain('@example.com')
    expect(res.data?.write_as).toContain(`@[閲覧の伊藤](person:${s.cast.viewer})`)
  })

  test('本文に書けない鍵（閲覧）は断る。コメントなら、コメントを見られる人だけ', async () => {
    const s = await setup()
    const viewerKey = await s.key(s.cast.viewer)
    expect((await s.w.callTool(viewerKey, 'find_people', { id: s.cast.doc })).isError).toBe(true)
    const commenterKey = await s.key(s.cast.commenter)
    const res = await s.w.callTool(commenterKey, 'find_people', { id: s.cast.doc, in: 'comment' })
    expect(res.error).toBeNull()
    const ids = new Set(((res.data?.people ?? []) as { id: string }[]).map((p) => p.id))
    expect(ids.has(s.cast.viewer)).toBe(false)
    expect(ids.has(s.cast.editor)).toBe(true)
    // 読むだけの範囲の鍵は、本文の候補を出せない（書けない）。
    const readOnly = await s.key(s.cast.editor, ['artifacts:read'])
    expect((await s.w.callTool(readOnly, 'find_people', { id: s.cast.doc })).isError).toBe(true)
  })
})

describe('公開リンクで共有中: 承認を待つ間は知らせず、承認されて入ったら知らせる', () => {
  test('approval_required の間は、知らせが出ない', async () => {
    const s = await setup()
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner })
    const res = await s.edit(`@[x](person:${s.cast.viewer}) 承認ください`)
    expect(res.data).toMatchObject({ status: 'approval_required' })
    expect(await s.notices(s.cast.viewer)).toEqual([])
    // 見られない人は、承認を頼む前に断る。
    const no = await s.edit(`@[x](person:${s.cast.member})`)
    expect(no.error?.error).toBe('mention_not_allowed')
  })
})

describe('list_comments とメンションの名前', () => {
  test('今コメントを見られる人の名前だけ。外された人は (hidden)', async () => {
    const s = await setup()
    const { comments: commentsTable, commentThreads } = await import('../db/schema')
    const threadId = crypto.randomUUID()
    await s.w.db.insert(commentThreads).values({
      id: threadId,
      artifactId: s.cast.doc,
      actorVia: 'session',
      actorUserId: s.cast.owner,
      actorCredentialId: null,
      requestedBy: null,
    } as never)
    await s.w.db.insert(commentsTable).values({
      threadId,
      body: `@[](person:${s.cast.commenter}) と @[](person:${s.cast.editor})`,
      actorVia: 'session',
      actorUserId: s.cast.owner,
      actorCredentialId: null,
      requestedBy: null,
    } as never)
    await s.w.db
      .update(shares)
      .set({ revokedAt: Date.now() })
      .where(and(eq(shares.subjectId, s.cast.commenter), eq(shares.artifactId, s.cast.doc)))
    const res = await s.w.callTool(s.editor, 'list_comments', { id: s.cast.doc })
    expect(res.error).toBeNull()
    expect(res.text).toContain(`@[(hidden)](person:${s.cast.commenter})`)
    expect(res.text).toContain(`@[編集の江藤](person:${s.cast.editor})`)
    expect(res.text).not.toContain('小森')
  })
})
