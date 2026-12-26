// T6（SPEC_projects v12 の 7章、9.1、9.4。SPEC_oss_release v01 の 7章）: プロジェクトの道具と、エージェントの置き場。
//
// 判定の行（切り替え `PROJECTS_MODE` が on）:
// - `list_projects`・`project_create`・`move_artifact` を、人（API キー・OAuth）、範囲の足りない鍵、ゲスト、組織の外の人、
//   見えない ID で。見えない ID は、無い ID と同じ答え。
// - 作る道具の置き場（置き場・承認を待つ・止まっている・同じプロジェクト）と、`whoami` の `defaultFolderId`。
// - `move_artifact` の承認: 頼む → 画面の見え方 → 持ち主が承認 → 移る。役割が無くなれば無効。
// - 置き場の口（`GET`・`PUT /api/me/agent-folder`）: 人だけ、使えるフォルダだけ。
// 切り替えが off: 3つは一覧に無く、呼べば `projects_off`。ほかの道具の答えに、プロジェクトの欄が出ない。
import { describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { apiKeyDisplayPrefix } from '../lib/api-key'
import { approvals as approvalsTable, artifacts, auditLog, folders } from '../db/schema'
import { seedArtifact, seedCast, seedFolder, seedProject, seedProjectMember } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { createApprovalRoutes } from '../routes/approvals'
import { createArtifactRoutes } from '../routes/artifacts'
import { auth as authRoutes } from '../routes/auth'
import { createShareRoutes } from '../routes/shares'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person } from '../types'
import { STAGE1_TOOLS } from './tools'
import { createDocCreateTool } from './tools/doc-create'
import { passOnRoute } from './tools/route-call'

const Room = await loadRoomClass(mock.module)
const EDITOR = DOC_RULES.editor
const PROJECT_TOOLS = ['list_projects', 'project_create', 'move_artifact']

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

async function setup(mode: 'on' | 'off' = 'on') {
  const w = await makeMcpWorld(mock.module, {
    tools: [...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'), createDocCreateTool({ docRulesTarget: EDITOR })],
  })
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: EDITOR })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
    PROJECTS_MODE: mode,
  })
  const db = w.db
  const cast = await seedCast(db)
  const orgId = cast.orgId
  // 整理だけのプロジェクト、共有のプロジェクト（中にフォルダ。ゲストもメンバー）、止まっているプロジェクト。
  const organize = await seedFolder(db, { orgId, createdBy: cast.owner, name: 'Organize' })
  const organizeInner = await seedFolder(db, {
    orgId,
    createdBy: cast.owner,
    parentId: organize,
    name: 'Organize inner',
  })
  const shared = await seedFolder(db, { orgId, createdBy: cast.owner, name: 'Shared' })
  await seedProject(db, { folderId: shared, sharedBy: cast.owner, sharedAt: 1 })
  for (const [userId, role] of [
    [cast.owner, 'manager'],
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
    [cast.guestEditor, 'editor'],
  ] as const) {
    await seedProjectMember(db, { projectId: shared, userId, role, addedBy: cast.owner })
  }
  const inner = await seedFolder(db, { orgId, createdBy: cast.owner, parentId: shared, name: 'Shared inner' })
  const paused = await seedFolder(db, { orgId, createdBy: cast.owner, name: 'Paused' })
  await seedProject(db, { folderId: paused, sharedBy: cast.owner, sharedAt: 1, pausedAt: 2 })
  await seedProjectMember(db, { projectId: paused, userId: cast.owner, role: 'manager', addedBy: cast.owner })
  await seedProjectMember(db, { projectId: paused, userId: cast.editor, role: 'editor', addedBy: cast.owner })
  // 別の組織のフォルダ（組織の外の人のもの）。
  const elsewhere = await seedFolder(db, { orgId: cast.otherOrgId, createdBy: cast.outsider, name: 'Elsewhere' })
  // 共有のプロジェクトの中の、持ち主の項目（`editor` が開ける）。
  const inShared = await seedArtifact(db, { orgId, ownerId: cast.owner, folderId: inner, title: 'In shared' })
  const editorDoc = await seedArtifact(db, { orgId, ownerId: cast.editor, title: 'Editor own' })

  // 人（セッション）の画面の経路: 承認と置き場。
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', async (c, next) => {
    const who = people.get(c.req.header('x-who') ?? '')
    if (!who) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', who)
    return next()
  })
  app.route('/api', createApprovalRoutes({ now: () => Date.now(), shareRoutes: createShareRoutes() }))
  app.route('/api', authRoutes)
  // 項目の経路（off のとき、MCP の作る道具と同じ判定・同じ答えかを見る）。
  app.route('/api', createArtifactRoutes())
  async function http(method: string, path: string, body: unknown, as: string | Person) {
    const name = `p${people.size}`
    people.set(name, typeof as === 'string' ? { userId: as, via: 'session', loginProvider: 'access' } : as)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'x-who': name, 'Content-Type': 'application/json', Origin: ORIGIN },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      w.env as never,
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Loose }
  }

  const folderOf = async (id: string) =>
    (await db.select({ folderId: artifacts.folderId }).from(artifacts).where(eq(artifacts.id, id)).get())?.folderId
  const metaRevOf = async (id: string) =>
    (await db.select({ metaRev: artifacts.metaRev }).from(artifacts).where(eq(artifacts.id, id)).get())?.metaRev ?? 0
  const topFolders = async () =>
    (await db.select({ id: folders.id, parentId: folders.parentId }).from(folders)).filter((f) => f.parentId === null)
      .length
  /** 鍵の行の ID（REST を、同じ鍵の人として呼ぶとき）。 */
  const credentialOf = (secret: string) =>
    ((row) => row?.id as string)(
      w.d1.sqlite.query('SELECT id FROM api_keys WHERE prefix = ?').get(apiKeyDisplayPrefix(secret)) as {
        id: string
      } | null,
    )
  const keys = {
    owner: await w.key(cast.owner, ['artifacts:read', 'artifacts:write']),
    ownerRead: await w.key(cast.owner, ['artifacts:read']),
    editor: await w.key(cast.editor, ['artifacts:read', 'artifacts:write']),
    commenter: await w.key(cast.commenter, ['artifacts:read', 'artifacts:write']),
    guest: await w.key(cast.guestEditor, ['artifacts:read', 'artifacts:write']),
    guestNoShare: await w.key(cast.guestNoShare, ['artifacts:read', 'artifacts:write']),
    outsider: await w.key(cast.outsider, ['artifacts:read', 'artifacts:write']),
  }
  return {
    w,
    db,
    cast,
    orgId,
    organize,
    organizeInner,
    shared,
    inner,
    paused,
    elsewhere,
    inShared,
    editorDoc,
    keys,
    credentialOf,
    http,
    folderOf,
    metaRevOf,
    topFolders,
  }
}

type S = Awaited<ReturnType<typeof setup>>
const call = (s: S, key: string, name: string, args: Record<string, unknown> = {}) => s.w.callTool(key, name, args)
const projectNames = (data: Loose) => (data.projects as { name: string }[]).map((p) => p.name).sort()

/** 見えない ID と無い ID の答えが同じ（本文の ID の欄を除く）。 */
function sameAnswer(a: Awaited<ReturnType<S['w']['callTool']>>, b: Awaited<ReturnType<S['w']['callTool']>>) {
  expect(a.isError).toBe(true)
  expect(a.error).toEqual(b.error)
}

describe('PROJECTS_MODE on: list_projects', () => {
  test('a person (API key and OAuth) sees organize projects and the shared projects they are in, with folders, counts and guests', async () => {
    const s = await setup()
    const oauth = (await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read' })).access_token
    for (const [bearer, canCreate] of [
      [s.keys.owner, true],
      // 書く範囲が無ければ、project_create は通らない。
      [s.keys.ownerRead, false],
      [oauth, false],
    ] as const) {
      const res = await call(s, bearer, 'list_projects', { orgId: s.orgId })
      expect(res.error).toBeNull()
      expect(res.data?.org).toMatchObject({ id: s.orgId })
      expect(projectNames(res.data)).toEqual(['Organize', 'Paused', 'Shared'])
      const shared = ((res.data as Loose).projects as Loose[]).find((p) => p.id === s.shared)
      expect(shared).toMatchObject({ state: 'on', role: 'manager', memberCount: 4, hasGuests: true, itemCount: 1 })
      expect(shared.folders).toEqual([{ id: s.inner, name: 'Shared inner', parentId: s.shared }])
      const organize = ((res.data as Loose).projects as Loose[]).find((p) => p.id === s.organize)
      expect(organize).toMatchObject({ state: 'off', role: null, hasGuests: false })
      expect(((res.data as Loose).projects as Loose[]).find((p) => p.id === s.paused)).toMatchObject({
        state: 'paused',
      })
      expect(res.data?.canCreate).toBe(canCreate)
    }
  })

  test('a member not in the shared project does not learn it exists; a guest sees only the shared project they are in', async () => {
    const s = await setup()
    const member = await call(s, s.keys.commenter, 'list_projects', { orgId: s.orgId })
    expect(projectNames(member.data)).toEqual(['Organize'])
    expect(member.text).not.toContain('Shared')
    expect(member.data?.canCreate).toBe(true)
    const guest = await call(s, s.keys.guest, 'list_projects', { orgId: s.orgId })
    expect(projectNames(guest.data)).toEqual(['Shared'])
    expect(guest.data?.canCreate).toBe(false)
    const guestNoProject = await call(s, s.keys.guestNoShare, 'list_projects', { orgId: s.orgId })
    expect(guestNoProject.data?.projects ?? []).toEqual([])
  })

  test('an organization the caller is not in gives the same answer as one that does not exist', async () => {
    const s = await setup()
    const hidden = await call(s, s.keys.outsider, 'list_projects', { orgId: s.orgId })
    const missing = await call(s, s.keys.outsider, 'list_projects', { orgId: 'org_missing' })
    sameAnswer(hidden, missing)
    expect(hidden.text).not.toContain('Organize')
  })
})

describe('PROJECTS_MODE on: project_create', () => {
  test('creates an organize-only project for a member (key and OAuth); it shows in list_projects', async () => {
    const s = await setup()
    const before = await s.topFolders()
    const res = await call(s, s.keys.commenter, 'project_create', { orgId: s.orgId, name: 'New one' })
    expect(res.error).toBeNull()
    expect(res.data).toMatchObject({ name: 'New one', orgId: s.orgId, state: 'off' })
    const oauth = (await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })).access_token
    expect((await call(s, oauth, 'project_create', { orgId: s.orgId, name: 'By OAuth' })).error).toBeNull()
    expect(await s.topFolders()).toBe(before + 2)
    const listed = await call(s, s.keys.commenter, 'list_projects', { orgId: s.orgId })
    expect(projectNames(listed.data)).toContain('New one')
  })

  test('refused without artifacts:write, for a guest, and outside the organization (same as a missing one); nothing is made', async () => {
    const s = await setup()
    const before = await s.topFolders()
    const readOnly = await call(s, s.keys.ownerRead, 'project_create', { orgId: s.orgId, name: 'x' })
    expect(readOnly.isError).toBe(true)
    expect(JSON.stringify(readOnly.error ?? readOnly.raw)).toContain('artifacts:write')
    const guest = await call(s, s.keys.guest, 'project_create', { orgId: s.orgId, name: 'x' })
    expect(guest.isError).toBe(true)
    const hidden = await call(s, s.keys.outsider, 'project_create', { orgId: s.orgId, name: 'x' })
    const missing = await call(s, s.keys.outsider, 'project_create', { orgId: 'org_missing', name: 'x' })
    sameAnswer(hidden, missing)
    expect(await s.topFolders()).toBe(before)
  })

  test('limit_reached: the route answer (403 with message and fix) is passed on as it is', () => {
    // 上限そのもの（topFolders）は、クラウド版の差し込み（slots）でだけ決まる。経路の断りは routes/folders-projects.test.ts で見る。
    const res = passOnRoute({
      status: 403,
      body: {
        error: 'limit_reached',
        message: 'This organization has 2 projects.',
        fix: 'Upgrade.',
        limit: 'topFolders',
      },
    } as never)
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({
      status: 403,
      body: { error: 'limit_reached', message: 'This organization has 2 projects.', fix: 'Upgrade.' },
    })
  })
})

describe('PROJECTS_MODE on: move_artifact', () => {
  test('into an organize project and back to the top: moved, with the project', async () => {
    const s = await setup()
    const into = await call(s, s.keys.owner, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.organizeInner,
    })
    expect(into.error).toBeNull()
    expect(into.data).toMatchObject({ status: 'moved', folderId: s.organizeInner })
    expect(into.data?.project).toMatchObject({ id: s.organize })
    expect(await s.folderOf(s.cast.doc)).toBe(s.organizeInner)
    const back = await call(s, s.keys.owner, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: null,
    })
    expect(back.data).toMatchObject({ status: 'moved', folderId: null, project: null })
    expect(await s.folderOf(s.cast.doc)).toBeNull()
    // 承認の無い移動の監査には、承認の印が無い。
    const moves = await s.db.select().from(auditLog).where(eq(auditLog.action, 'artifact.move'))
    expect(moves.length).toBeGreaterThan(0)
    for (const row of moves) expect(row.detail).not.toHaveProperty('approvalId')
  })

  test('into a shared project from outside: approval_required, nothing moved; the owner approves in the app and it moves', async () => {
    const s = await setup()
    const metaRev = await s.metaRevOf(s.cast.doc)
    const asked = await call(s, s.keys.owner, 'move_artifact', { id: s.cast.doc, metaRev, folderId: s.inner })
    expect(asked.error).toBeNull()
    expect(asked.data).toMatchObject({ status: 'approval_required', folderId: s.inner })
    expect(String(asked.data?.approvalUrl)).toStartWith(`${ORIGIN}/`)
    expect(await s.folderOf(s.cast.doc)).toBeNull()
    // 同じ頼みは、同じ承認。
    const again = await call(s, s.keys.owner, 'move_artifact', { id: s.cast.doc, metaRev, folderId: s.inner })
    expect(again.data?.approvalId).toBe(asked.data?.approvalId)

    const id = asked.data?.approvalId as string
    const view = await s.http('GET', `/approvals/${id}`, undefined, s.cast.owner)
    expect(view.status).toBe(200)
    expect(view.body.approval.change).toMatchObject({
      kind: 'artifact.move',
      folder: { id: s.inner, name: 'Shared inner' },
      project: { id: s.shared, name: 'Shared', memberCount: 4, hasGuests: true },
    })
    // 持ち主でない人には、ほかの承認と同じく見せない（403。行き先の名前も出さない）。
    const other = await s.http('GET', `/approvals/${id}`, undefined, s.cast.editor)
    expect(other.status).toBe(403)
    expect(JSON.stringify(other.body)).not.toContain('Shared')
    const approved = await s.http(
      'POST',
      `/approvals/${id}/approve`,
      { changeHash: view.body.approval.changeHash },
      s.cast.owner,
    )
    expect(approved.status).toBe(200)
    expect(await s.folderOf(s.cast.doc)).toBe(s.inner)
    // 移動の監査は、共有の承認と同じく、頼んだエージェント（鍵）を「だれが」にし、承認の ID と承認した人を残す。
    const moves = await s.db.select().from(auditLog).where(eq(auditLog.action, 'artifact.move'))
    expect(moves).toHaveLength(1)
    expect(moves[0]).toMatchObject({
      actorVia: 'api_key',
      actorUserId: s.cast.owner,
      actorCredentialId: s.credentialOf(s.keys.owner),
      artifactId: s.cast.doc,
    })
    expect(moves[0]?.detail).toMatchObject({ approvalId: id, approvedBy: s.cast.owner, toFolderId: s.inner })
  })

  test('the approval becomes invalid when the agent can no longer move it (the owner lost the project role)', async () => {
    const s = await setup()
    const asked = await call(s, s.keys.owner, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.inner,
    })
    const id = asked.data?.approvalId as string
    s.w.d1.sqlite.run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', [s.shared, s.cast.owner])
    const view = await s.http('GET', `/approvals/${id}`, undefined, s.cast.owner)
    expect(view.body.approval.state).toBe('invalid')
    // 見えなくなった行き先は、名前を出さない。
    expect(JSON.stringify(view.body.approval.change)).not.toContain('Shared')
    expect(await s.folderOf(s.cast.doc)).toBeNull()
  })

  test('into the folder the person chose for agents: moved without approval', async () => {
    const s = await setup()
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.shared }, s.cast.owner)).status).toBe(
      200,
    )
    const res = await call(s, s.keys.owner, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.inner,
    })
    expect(res.data).toMatchObject({ status: 'moved', folderId: s.inner })
    expect(s.w.d1.sqlite.query('SELECT COUNT(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })

  test('within the same shared project: no approval', async () => {
    const s = await setup()
    const res = await call(s, s.keys.owner, 'move_artifact', {
      id: s.inShared,
      metaRev: await s.metaRevOf(s.inShared),
      folderId: s.shared,
    })
    expect(res.data).toMatchObject({ status: 'moved', folderId: s.shared })
  })

  test('a paused project: project_paused, nothing moved', async () => {
    const s = await setup()
    const res = await call(s, s.keys.owner, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.paused,
    })
    expect(res.error?.error).toBe('project_paused')
    expect(await s.folderOf(s.cast.doc)).toBeNull()
  })

  test('hidden folders and items give the same answer as missing ones; only the owner moves; read-only keys cannot', async () => {
    const s = await setup()
    // `commenter` は共有のプロジェクトのメンバーでない: その中のフォルダは、無いフォルダと同じ。
    const commenterDoc = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.cast.commenter, title: 'Mine' })
    const rev = await s.metaRevOf(commenterDoc)
    sameAnswer(
      await call(s, s.keys.commenter, 'move_artifact', { id: commenterDoc, metaRev: rev, folderId: s.inner }),
      await call(s, s.keys.commenter, 'move_artifact', { id: commenterDoc, metaRev: rev, folderId: 'folder_missing' }),
    )
    // 別の組織のフォルダも、無いフォルダと同じ答えか、組織の違う断り（どちらも何も動かない）。
    const other = await call(s, s.keys.commenter, 'move_artifact', {
      id: commenterDoc,
      metaRev: rev,
      folderId: s.elsewhere,
    })
    expect(other.isError).toBe(true)
    // 見えない項目は、無い項目と同じ。
    sameAnswer(
      await call(s, s.keys.outsider, 'move_artifact', { id: s.cast.doc, metaRev: 0, folderId: null }),
      await call(s, s.keys.outsider, 'move_artifact', { id: 'art_missing', metaRev: 0, folderId: null }),
    )
    // 編集の共有があっても、持ち主でなければ移せない。
    const editor = await call(s, s.keys.editor, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.organize,
    })
    expect(editor.isError).toBe(true)
    // ゲストは、組織の直下にも整理だけのフォルダにも移せない（自分のものも無い）。
    const guest = await call(s, s.keys.guest, 'move_artifact', { id: s.inShared, metaRev: 0, folderId: null })
    expect(guest.isError).toBe(true)
    const readOnly = await call(s, s.keys.ownerRead, 'move_artifact', {
      id: s.cast.doc,
      metaRev: await s.metaRevOf(s.cast.doc),
      folderId: s.organize,
    })
    expect(JSON.stringify(readOnly.error ?? readOnly.raw)).toContain('artifacts:write')
    expect(await s.folderOf(s.cast.doc)).toBeNull()
    expect(await s.folderOf(commenterDoc)).toBeNull()
    expect(await s.folderOf(s.inShared)).toBe(s.inner)
  })
})

describe('PROJECTS_MODE on: where create tools put things, and whoami', () => {
  test('no placement: top of the organization, project null; whoami defaultFolderId null', async () => {
    const s = await setup()
    const who = await call(s, s.keys.owner, 'whoami')
    const org = ((who.data as Loose).orgs as Loose[]).find((o) => o.id === s.orgId)
    expect(org.defaultFolderId).toBeNull()
    const made = await call(s, s.keys.owner, 'doc_create', { title: 'Top', stream: false, orgId: s.orgId })
    expect(made.error).toBeNull()
    expect(made.data?.project).toBeNull()
    expect(await s.folderOf(made.data?.id as string)).toBeNull()
  })

  test('the chosen shared folder: created there without approval; whoami shows it', async () => {
    const s = await setup()
    await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.inner }, s.cast.owner)
    const who = await call(s, s.keys.owner, 'whoami')
    expect(((who.data as Loose).orgs as Loose[]).find((o) => o.id === s.orgId).defaultFolderId).toBe(s.inner)
    const made = await call(s, s.keys.owner, 'doc_create', { title: 'Placed', stream: false, orgId: s.orgId })
    expect(made.error).toBeNull()
    expect(made.data?.project).toMatchObject({ id: s.shared })
    expect(made.data?.pendingApproval).toBeUndefined()
    expect(await s.folderOf(made.data?.id as string)).toBe(s.inner)
    // 同じ置き場のプロジェクトの、ほかのフォルダを言っても、承認は要らない。
    const there = await call(s, s.keys.owner, 'doc_create', {
      title: 'Same project',
      stream: false,
      orgId: s.orgId,
      folderId: s.shared,
    })
    expect(await s.folderOf(there.data?.id as string)).toBe(s.shared)
    expect(s.w.d1.sqlite.query('SELECT COUNT(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })

  test('a shared folder that is not the placement: created at the top with pendingApproval', async () => {
    const s = await setup()
    const made = await call(s, s.keys.owner, 'doc_create', {
      title: 'Wants in',
      stream: false,
      orgId: s.orgId,
      folderId: s.inner,
    })
    expect(made.error).toBeNull()
    expect(made.data?.pendingApproval).toMatchObject({ folderId: s.inner, project: { id: s.shared } })
    expect(await s.folderOf(made.data?.id as string)).toBeNull()
    const rows = await s.db.select().from(approvalsTable)
    expect(rows.map((r) => r.action)).toEqual(['artifact.move'])
  })

  test('a paused placement: created at the top with reason project_paused; whoami defaultFolderId null; no approval', async () => {
    const s = await setup()
    await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.shared }, s.cast.owner)
    s.w.d1.sqlite.run('UPDATE projects SET paused_at = 3 WHERE folder_id = ?', [s.shared])
    const who = await call(s, s.keys.owner, 'whoami')
    expect(((who.data as Loose).orgs as Loose[]).find((o) => o.id === s.orgId).defaultFolderId).toBeNull()
    const made = await call(s, s.keys.owner, 'doc_create', { title: 'Paused', stream: false, orgId: s.orgId })
    expect(made.data).toMatchObject({ reason: 'project_paused', project: null })
    expect(await s.folderOf(made.data?.id as string)).toBeNull()
    expect(s.w.d1.sqlite.query('SELECT COUNT(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })

  test('a placement the agent can no longer use (role removed) falls back to the top', async () => {
    const s = await setup()
    await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.shared }, s.cast.editor)
    s.w.d1.sqlite.run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', [s.shared, s.cast.editor])
    const made = await call(s, s.keys.editor, 'doc_create', { title: 'Lost', stream: false, orgId: s.orgId })
    expect(made.error).toBeNull()
    expect(made.data?.project).toBeNull()
    expect(await s.folderOf(made.data?.id as string)).toBeNull()
    expect((await s.http('GET', `/me/agent-folder?orgId=${s.orgId}`, undefined, s.cast.editor)).body).toEqual({
      orgId: s.orgId,
      folderId: null,
      state: 'lost',
    })
  })

  test('list_artifacts filters by projectId and shows each item project; get_artifact shows project and pinnedInProject', async () => {
    const s = await setup()
    const listed = await call(s, s.keys.owner, 'list_artifacts', { projectId: s.shared })
    expect(((listed.data as Loose).items as Loose[]).map((i) => i.id)).toEqual([s.inShared])
    expect(((listed.data as Loose).items as Loose[])[0].project).toMatchObject({ id: s.shared })
    const hidden = await call(s, s.keys.commenter, 'list_artifacts', { projectId: s.shared })
    const missing = await call(s, s.keys.commenter, 'list_artifacts', { projectId: 'folder_missing' })
    expect(hidden.data?.items).toEqual(missing.data?.items)
    const got = await call(s, s.keys.owner, 'get_artifact', { id: s.inShared })
    expect(got.data).toMatchObject({ project: { id: s.shared }, pinnedInProject: false, starred: false })
  })

  test('get_guide explains projects and names the three tools', async () => {
    const s = await setup()
    const guide = JSON.stringify((await call(s, s.keys.owner, 'get_guide', {})).data)
    expect(guide).toContain('Projects:')
    for (const name of PROJECT_TOOLS) expect(guide).toContain(name)
  })
})

describe('the placement routes (people only)', () => {
  test('GET and PUT: a session sets and clears; agents cannot; unusable folders are refused like missing ones', async () => {
    const s = await setup()
    const get = () => s.http('GET', `/me/agent-folder?orgId=${s.orgId}`, undefined, s.cast.owner)
    expect((await get()).body).toEqual({ orgId: s.orgId, folderId: null, state: 'none' })
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.inner }, s.cast.owner)).body).toEqual(
      { orgId: s.orgId, folderId: s.inner, state: 'ok' },
    )
    expect((await get()).body).toEqual({ orgId: s.orgId, folderId: s.inner, state: 'ok' })
    // 止まっているプロジェクトは 409。
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.paused }, s.cast.owner)).status).toBe(
      409,
    )
    // 見えない・別の組織・無いフォルダは、同じ 404。
    const answers = []
    for (const folderId of [s.inner, s.elsewhere, 'folder_missing']) {
      const r = await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId }, s.cast.commenter)
      answers.push([r.status, r.body])
    }
    expect(answers[0]).toEqual(answers[2])
    expect(answers[1]).toEqual(answers[2])
    expect(answers[2][0]).toBe(404)
    // 閲覧の役割では、置き場にできない。
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: s.inner }, s.cast.viewer)).status).toBe(
      404,
    )
    // エージェント（API キー）は読めも書けもしない。
    const agent: Person = {
      via: 'api_key',
      userId: s.cast.owner,
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: 'k',
    }
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: null }, agent)).status).toBe(403)
    expect((await s.http('GET', `/me/agent-folder?orgId=${s.orgId}`, undefined, agent)).status).toBe(403)
    // 外す。
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: null }, s.cast.owner)).body).toEqual({
      orgId: s.orgId,
      folderId: null,
      state: 'none',
    })
    expect((await get()).body.state).toBe('none')
  })

  test('off: both routes answer 404', async () => {
    const s = await setup('off')
    expect((await s.http('GET', `/me/agent-folder?orgId=${s.orgId}`, undefined, s.cast.owner)).status).toBe(404)
    expect((await s.http('PUT', '/me/agent-folder', { orgId: s.orgId, folderId: null }, s.cast.owner)).status).toBe(404)
  })
})

describe('PROJECTS_MODE off (SPEC_oss_release v01 ch. 7)', () => {
  test('the three tools are not listed and answer projects_off; set_star stays', async () => {
    const s = await setup('off')
    const listed = await s.w.listTools(s.keys.owner)
    const names = listed.tools.map((t) => t.name)
    for (const name of PROJECT_TOOLS) expect(names).not.toContain(name)
    expect(names).toContain('set_star')
    for (const [name, args] of [
      ['list_projects', { orgId: s.orgId }],
      ['project_create', { orgId: s.orgId, name: 'x' }],
      ['move_artifact', { id: s.cast.doc, metaRev: 0, folderId: null }],
    ] as const) {
      const res = await call(s, s.keys.owner, name, args)
      expect(res.error).toMatchObject({ error: 'projects_off', status: 404 })
    }
    const before = await s.topFolders()
    expect(await s.topFolders()).toBe(before)
    for (const t of listed.tools) expect(`${t.name} ${t.description}`).not.toMatch(/defaultFolderId|list_projects/)
  })

  test('list_artifacts refuses projectId and adds no project; get_artifact has starred but no project fields', async () => {
    const s = await setup('off')
    const refused = await call(s, s.keys.owner, 'list_artifacts', { projectId: s.shared })
    expect(refused.error).toMatchObject({ error: 'unknown_field' })
    const listed = await call(s, s.keys.owner, 'list_artifacts', {})
    for (const item of (listed.data as Loose).items as Loose[]) {
      expect('project' in item).toBe(false)
      expect('starred' in item).toBe(true)
    }
    const got = await call(s, s.keys.owner, 'get_artifact', { id: s.cast.doc })
    expect(got.data && 'project' in got.data).toBe(false)
    expect(got.data && 'pinnedInProject' in got.data).toBe(false)
    expect(got.data?.starred).toBe(false)
  })

  test('whoami has no defaultFolderId; get_guide has no projects section', async () => {
    const s = await setup('off')
    // 置き場が残っていても、読まない。
    s.w.d1.sqlite.run(
      `UPDATE users SET preferences = json_object('agentFolderByOrg', json_object(?, ?)) WHERE id = ?`,
      [s.orgId, s.organize, s.cast.owner],
    )
    const who = await call(s, s.keys.owner, 'whoami')
    for (const org of (who.data as Loose).orgs as Loose[]) expect('defaultFolderId' in org).toBe(false)
    const guide = JSON.stringify((await call(s, s.keys.owner, 'get_guide', {})).data)
    expect(guide).not.toContain('Projects:')
    for (const name of PROJECT_TOOLS) expect(guide).not.toContain(name)
  })

  test('create tools keep the old folderId: no placement, no project or pendingApproval fields, no approvals', async () => {
    const s = await setup('off')
    s.w.d1.sqlite.run(
      `UPDATE users SET preferences = json_object('agentFolderByOrg', json_object(?, ?)) WHERE id = ?`,
      [s.orgId, s.organize, s.cast.owner],
    )
    const listed = await s.w.listTools(s.keys.owner)
    const docCreate = listed.tools.find((t) => t.name === 'doc_create') as Loose
    expect(docCreate.inputSchema.properties.folderId.description).toBe('A folder in that organization.')
    const top = await call(s, s.keys.owner, 'doc_create', { title: 'Top', stream: false, orgId: s.orgId })
    expect(top.error).toBeNull()
    expect(await s.folderOf(top.data?.id as string)).toBeNull()
    const organize = await call(s, s.keys.owner, 'doc_create', {
      title: 'Organize',
      stream: false,
      orgId: s.orgId,
      folderId: s.organize,
    })
    expect(await s.folderOf(organize.data?.id as string)).toBe(s.organize)
    for (const res of [top, organize]) {
      expect(res.data && 'project' in res.data).toBe(false)
      expect(res.data && 'pendingApproval' in res.data).toBe(false)
    }
    // 共有のプロジェクトの中のフォルダ: 項目の経路と同じ答え（承認は頼まない）。
    const intoShared = await call(s, s.keys.owner, 'doc_create', {
      title: 'Shared',
      stream: false,
      orgId: s.orgId,
      folderId: s.inner,
    })
    expect(intoShared.text).not.toContain('pendingApproval')
    // 同じ条件の REST（同じ API キーの人として POST /artifacts）と、同じ判定・同じ答え（SPEC_oss_release 7章）。
    const asKey: Person = {
      via: 'api_key',
      userId: s.cast.owner,
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: s.credentialOf(s.keys.owner),
    }
    const rest = await s.http(
      'POST',
      '/artifacts',
      { kind: 'doc', title: 'Shared', orgId: s.orgId, folderId: s.inner },
      asKey,
    )
    expect(intoShared.error).toEqual({ ...rest.body, status: rest.status })
    expect(intoShared.error?.status).toBe(rest.status)
    expect(rest.status).toBe(403)
    expect(rest.body.error).toBe('approval_required')
    expect(s.w.d1.sqlite.query("SELECT COUNT(*) AS n FROM artifacts WHERE title = 'Shared'").get()).toEqual({ n: 0 })
    expect(s.w.d1.sqlite.query('SELECT COUNT(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })
})
