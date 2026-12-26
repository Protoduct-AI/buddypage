// 道具の組織（TK-1c。SPEC v08 2f 章 F6「TK-1 の決め」の 1・2・6）。
//
// 1. 道具は全部の組織をまたぐ。`list_artifacts` の行と `get_artifact` に組織（ID・名前・種類）。`orgId` で、その組織のものだけ。
// 2. 組織の一覧は `whoami` の `orgs`（owner・admin・member だけ。ゲスト・外された・消した組織は出さない）と `defaultOrgId`。
// 3. 作る道具: `orgId` を言えば、その組織（メンバー以上でなければ断り、何も作らない）。言わなければ、1つの既定の関数の答え
//    （`whoami` の `defaultOrgId` と同じ）。画面で覚えた「今の組織」（users.preferences）は使わない（申し送り 30 (b)）。
// 4. セルフホスト（組織は1つ）: 答えに組織の欄が増えるだけ。
import { describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { eq } from 'drizzle-orm'
import { defaultOrgFor } from '../db/my-orgs'
import { artifacts, orgs, users } from '../db/schema'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { makeMcpWorld } from '../test/mcp-kit'
import { STAGE1_TOOLS } from './tools'
import { createDocCreateTool } from './tools/doc-create'

const Room = await loadRoomClass(mock.module)
const EDITOR = DOC_RULES.editor

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

async function setup() {
  const w = await makeMcpWorld(mock.module, {
    tools: [...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'), createDocCreateTool({ docRulesTarget: EDITOR })],
  })
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: EDITOR })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding })
  const db = w.db
  // 自分の組織 P（owner）、チーム T（member）、チーム A（admin）、別の人の組織 G（ゲスト。共有されたものが1つ）、
  // 入っていない X、外された R、消した D。
  const me = await seedUser(db, { name: 'Me' })
  const mate = await seedUser(db, { name: 'Mate' })
  const stranger = await seedUser(db, { name: 'Stranger' })
  const P = await seedOrg(db, { kind: 'personal', personalOwnerId: me, name: 'Me (old name)', createdAt: 1 })
  await seedMember(db, P, me, 'owner')
  const T = await seedOrg(db, { kind: 'team', name: 'Team T', createdAt: 2 })
  await seedMember(db, T, me, 'member')
  await seedMember(db, T, mate, 'owner')
  const A = await seedOrg(db, { kind: 'team', name: 'Team A', createdAt: 3 })
  await seedMember(db, A, me, 'admin')
  const G = await seedOrg(db, { kind: 'team', name: 'Guest G', createdAt: 4 })
  await seedMember(db, G, stranger, 'owner')
  await seedMember(db, G, me, 'guest')
  const X = await seedOrg(db, { kind: 'team', name: 'Not mine', createdAt: 5 })
  await seedMember(db, X, stranger, 'owner')
  const R = await seedOrg(db, { kind: 'team', name: 'Removed R', createdAt: 6 })
  await seedMember(db, R, me, 'member', { removedAt: 1 })
  // 消した組織は、所属も外してある（TK-1a の消す経路と同じ形）。
  const D = await seedOrg(db, { kind: 'team', name: 'Deleted D', createdAt: 7, deletedAt: 10 })
  await seedMember(db, D, me, 'member', { removedAt: 10 })

  const at = (orgId: string, ownerId: string, title: string) =>
    seedArtifact(db, { orgId, ownerId, title, updatedAt: 1_700_000_000_000 })
  const items = {
    pMine: await at(P, me, 'p-mine'),
    tMine: await at(T, me, 't-mine'),
    tMate: await at(T, mate, 't-mate'),
    aMine: await at(A, me, 'a-mine'),
    gShared: await at(G, stranger, 'g-shared'),
    gHidden: await at(G, stranger, 'g-hidden'),
    xHidden: await at(X, stranger, 'x-hidden'),
  }
  await seedShare(db, { artifactId: items.gShared, userId: me, createdBy: stranger })
  await seedShare(db, { artifactId: items.tMate, orgId: T, createdBy: mate })
  const key = await w.key(me, ['artifacts:read', 'artifacts:write'])
  return { w, db, me, mate, stranger, P, T, A, G, X, R, D, items, key }
}

const titles = (data: Loose): string[] => (data.items as { title: string }[]).map((i) => i.title).sort()

describe('whoami lists owner, admin and member organizations (F6 2)', () => {
  test('roles, kinds and names; guest, removed, deleted and other organizations are not listed', async () => {
    const s = await setup()
    const who = await s.w.callTool(s.key, 'whoami')
    expect(who.isError).toBe(false)
    const data = who.data as Loose
    expect(data.orgs).toEqual([
      { id: s.P, name: null, kind: 'personal', role: 'owner' },
      { id: s.T, name: 'Team T', kind: 'team', role: 'member' },
      { id: s.A, name: 'Team A', kind: 'team', role: 'admin' },
    ])
    expect(data.defaultOrgId).toBe(s.P)
    expect(data.defaultOrgId).toBe(await defaultOrgFor(s.db, s.me))
    expect(data).not.toHaveProperty('orgsTruncated')
    // 人ごとの組織の、作った時の名前は出さない。
    expect(who.text).not.toContain('Me (old name)')
  })

  test('defaultOrgId: one team only is that team; two teams and no personal organization is null', async () => {
    const s = await setup()
    const solo = await seedUser(s.db)
    await seedMember(s.db, s.T, solo, 'member')
    await seedMember(s.db, s.G, solo, 'guest')
    const one = await s.w.callTool(await s.w.key(solo), 'whoami')
    expect((one.data as Loose).defaultOrgId).toBe(s.T)
    await seedMember(s.db, s.A, solo, 'member')
    const two = await s.w.callTool(await s.w.key(solo), 'whoami')
    expect((two.data as Loose).orgs.map((o: Loose) => o.id)).toEqual([s.T, s.A])
    expect((two.data as Loose).defaultOrgId).toBeNull()
  })

  test('the organization remembered in the app does not change defaultOrgId (note 30 (b))', async () => {
    const s = await setup()
    await s.db
      .update(users)
      .set({ preferences: { currentOrgId: s.T } })
      .where(eq(users.id, s.me))
    expect(((await s.w.callTool(s.key, 'whoami')).data as Loose).defaultOrgId).toBe(s.P)
  })
})

describe('list_artifacts spans organizations and filters by orgId (F6 1)', () => {
  test('every item carries its organization; no orgId lists all organizations', async () => {
    const s = await setup()
    const all = await s.w.callTool(s.key, 'list_artifacts')
    expect(all.isError).toBe(false)
    expect(titles(all.data)).toEqual(['a-mine', 'g-shared', 'p-mine', 't-mate', 't-mine'])
    const byTitle = new Map((all.data as Loose).items.map((i: Loose) => [i.title, i.org]))
    expect(byTitle.get('p-mine')).toEqual({ id: s.P, name: null, kind: 'personal' })
    expect(byTitle.get('t-mine')).toEqual({ id: s.T, name: 'Team T', kind: 'team' })
    expect(byTitle.get('g-shared')).toEqual({ id: s.G, name: 'Guest G', kind: 'team' })
    expect(all.text).not.toContain('Me (old name)')
  })

  test('orgId narrows to that organization, with the other filters; unknown or foreign organizations are empty', async () => {
    const s = await setup()
    const list = async (args: Record<string, unknown>) => {
      const res = await s.w.callTool(s.key, 'list_artifacts', args)
      expect(res.isError).toBe(false)
      return titles(res.data)
    }
    expect(await list({ orgId: s.T })).toEqual(['t-mate', 't-mine'])
    expect(await list({ orgId: s.T, filter: 'mine' })).toEqual(['t-mine'])
    expect(await list({ orgId: s.T, filter: 'shared' })).toEqual(['t-mate'])
    expect(await list({ orgId: s.T, query: 'mate' })).toEqual(['t-mate'])
    expect(await list({ orgId: s.P })).toEqual(['p-mine'])
    expect(await list({ orgId: s.A, kind: 'board' })).toEqual([])
    // ゲストの組織: 自分に共有されたものだけ（ほかは見えない）。
    expect(await list({ orgId: s.G })).toEqual(['g-shared'])
    // 入っていない組織・無い組織: 空（あるかを分けない）。
    expect(await list({ orgId: s.X })).toEqual([])
    expect(await list({ orgId: 'no-such-org' })).toEqual([])
  })

  test('a bad orgId is refused like other ids', async () => {
    const s = await setup()
    const res = await s.w.callTool(s.key, 'list_artifacts', { orgId: 'bad id!' })
    expect(res.isError).toBe(true)
  })

  test('get_artifact carries the same org as the list', async () => {
    const s = await setup()
    for (const [id, org] of [
      [s.items.tMine, { id: s.T, name: 'Team T', kind: 'team' }],
      [s.items.pMine, { id: s.P, name: null, kind: 'personal' }],
      [s.items.gShared, { id: s.G, name: 'Guest G', kind: 'team' }],
    ] as const) {
      const one = await s.w.callTool(s.key, 'get_artifact', { id })
      expect(one.isError).toBe(false)
      expect((one.data as Loose).org).toEqual(org)
    }
    expect((await s.w.callTool(s.key, 'get_artifact', { id: s.items.xHidden })).error?.error).toBe('not_found')
  })
})

describe('create tools: orgId picks the organization; owner, admin or member only (F6 6)', () => {
  const KINDS = [
    ['doc_create', { title: 'n', stream: false }],
    ['board_create', { title: 'n' }],
    ['slides_create', { title: 'n' }],
    ['sheet_create', { title: 'n' }],
    ['page_create', { title: 'n' }],
  ] as const

  test('a member or admin organization by orgId; no orgId is defaultOrgId', async () => {
    const s = await setup()
    for (const [tool, args] of KINDS) {
      for (const orgId of [s.T, s.A]) {
        const made = await s.w.callTool(s.key, tool, { ...args, orgId })
        expect(made.isError, `${tool} ${made.text}`).toBe(false)
        const id = (made.data as Loose).id as string
        const [row] = await s.db.select({ orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, id))
        expect(row?.orgId).toBe(orgId)
      }
      const plain = await s.w.callTool(s.key, tool, args)
      expect(plain.isError, `${tool} ${plain.text}`).toBe(false)
      const [row] = await s.db
        .select({ orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, (plain.data as Loose).id))
      expect(row?.orgId).toBe(s.P)
    }
  })

  test('guest, removed, deleted, foreign and unknown organizations are refused and nothing is made', async () => {
    const s = await setup()
    const count = async () => (await s.db.select({ id: artifacts.id }).from(artifacts)).length
    const before = await count()
    for (const [tool, args] of KINDS) {
      for (const orgId of [s.G, s.R, s.D, s.X, 'no-such-org']) {
        const res = await s.w.callTool(s.key, tool, { ...args, orgId })
        expect(res.isError, `${tool} ${orgId}`).toBe(true)
        expect(['role_insufficient', 'not_found']).toContain(res.error?.error as string)
      }
    }
    expect(await count()).toBe(before)
  })
})

describe('self-hosted: one organization, only the fields are new (F6, OSS)', () => {
  test('whoami lists the one organization; list items carry it', async () => {
    const w = await makeMcpWorld(mock.module)
    await seedOrg(w.db, { kind: 'instance', name: 'Our place' })
    const [instance] = await w.db.select({ id: orgs.id, name: orgs.name }).from(orgs).where(eq(orgs.kind, 'instance'))
    expect(instance).toBeDefined()
    const user = await seedUser(w.db, { name: 'Self' })
    await seedMember(w.db, instance?.id as string, user, 'member')
    await seedArtifact(w.db, { orgId: instance?.id as string, ownerId: user, title: 'here' })
    const key = await w.key(user)
    const who = (await w.callTool(key, 'whoami')).data as Loose
    expect(who.orgs).toEqual([{ id: instance?.id, name: 'Our place', kind: 'instance', role: 'member' }])
    expect(who.defaultOrgId).toBe(instance?.id)
    const list = (await w.callTool(key, 'list_artifacts')).data as Loose
    expect(list.items.map((i: Loose) => [i.title, i.org.id, i.org.kind])).toEqual([['here', instance?.id, 'instance']])
  })
})

// ---------------------------------------------------------------------------------------------
// 道具を並べた見張り（F6 の 1。HTTP の一覧の経路の表 `routes/current-org.test.ts` の、道具の側）
// ---------------------------------------------------------------------------------------------

/**
 * どの道具が、組織をどう扱うか。新しい道具を足したら、ここに載せて決める（載せないと落ちる）。
 * - `org-filter`: 全部の組織をまたぐ一覧・検索。`orgId` で絞れる。行に `org`。
 * - `create`: 作る。`orgId` で作る先を選べる（メンバー以上だけ）。言わなければ `whoami` の `defaultOrgId`。
 * - `one-item`: ID で1つを名指す（その物の組織で判定する。組織を言う必要が無い）。
 * - `across`: 組織をまたぐままの流れ（理由つき）。HTTP の `/api/events`・知らせと同じ扱い（TK-1b の表）。
 * - `account`: 人・配置のこと。
 */
const TOOL_ORG_TABLE: Record<string, 'org-filter' | 'create' | 'one-item' | 'across' | 'account'> = {
  whoami: 'account',
  get_guide: 'account',
  list_artifacts: 'org-filter',
  get_artifact: 'one-item',
  list_versions: 'one-item',
  // 文書を言わなければ、見られるもの全部の出来事（エージェントが待つ流れ。行の artifactId から get_artifact で組織が分かる）。
  get_events: 'across',
  set_sharing: 'one-item',
  doc_create: 'create',
  doc_read: 'one-item',
  doc_edit: 'one-item',
  upload_image: 'one-item',
  upload_file: 'one-item',
  restore_version: 'one-item',
  board_create: 'create',
  board_read: 'one-item',
  board_edit: 'one-item',
  slides_create: 'create',
  slides_read: 'one-item',
  slides_edit: 'one-item',
  sheet_create: 'create',
  sheet_read: 'one-item',
  sheet_edit: 'one-item',
  page_create: 'create',
  page_read: 'one-item',
  page_edit: 'one-item',
  // 文書を言わなければ、エージェントに送られたスレッドの受け取り箱（全部の組織。送られた物を取りこぼさないため）。
  list_comments: 'across',
  reply_comment: 'one-item',
  ask_user: 'one-item',
  find_people: 'one-item',
  set_star: 'one-item',
  // プロジェクトの道具（T6）。一覧と作るは1つの組織を言う（`orgId` は要る）。移すは項目の組織。
  list_projects: 'org-filter',
  project_create: 'create',
  move_artifact: 'one-item',
}

describe('every tool is on the organization table (F6 1)', () => {
  const shapeOf = (t: { input: unknown }) => ((t.input as Loose).shape ?? {}) as Record<string, unknown>

  test('the table names exactly the tools', () => {
    expect(Object.keys(TOOL_ORG_TABLE).sort()).toEqual(STAGE1_TOOLS.map((t) => t.name).sort())
  })

  test('orgId is taken by the list and create tools, and by no other tool', () => {
    for (const t of STAGE1_TOOLS) {
      const kind = TOOL_ORG_TABLE[t.name]
      const takes = 'orgId' in shapeOf(t)
      expect(takes, `${t.name} (${kind})`).toBe(kind === 'org-filter' || kind === 'create')
      if (kind === 'org-filter') expect(t.description, t.name).toContain('"org"')
    }
  })
})
