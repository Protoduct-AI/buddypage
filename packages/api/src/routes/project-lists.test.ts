// T3c: 一覧の口の足し（SPEC_projects v08 の 4.2、6章、9.1、成功の条件 26・27）。
// - GET /api/artifacts の `projectId`（全部の段）と、行ごとの `project`。ゲストには、自分がメンバーのプロジェクトの中だけ置き場を見せる。
// - GET /api/folders の `guestOrgs=1`（ゲストとして入っているほかの組織の、自分がメンバーの共有のプロジェクト）。
// - GET /api/folders で、メンバーでない組織の管理者に、管理の人が居ない共有のプロジェクトのいちばん上の行だけを出す。
import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { orgs, projectMembers, projects } from '../db/schema'
import { seedArtifact, seedFolder, seedMember, seedProject, seedProjectMember, seedShare } from '../db/seed'
import { routeFixture } from './artifacts.fixture.test'

type Fixture = Awaited<ReturnType<typeof routeFixture>>

/**
 * t.folder を共有のプロジェクトにする（owner はマネージャー、editor と guestEditor は編集、viewer は閲覧）。中に2段のフォルダ。
 * 項目: 上、中、さらに下、整理だけのフォルダ、直下に1つずつ（持ち主は owner）。commenter（プロジェクトのメンバーでない）と
 * guestViewer（メンバーでないゲスト）には、中の項目を1件ずつ共有しておく。
 */
async function world(o: { paused?: boolean } = {}) {
  const t = await routeFixture()
  const { cast } = t
  const project = t.folder
  await seedProject(t.db, {
    folderId: project,
    sharedBy: cast.owner,
    sharedAt: t.clock.now - 10,
    pausedAt: o.paused ? t.clock.now - 1 : null,
  })
  for (const [userId, role] of [
    [cast.owner, 'manager'],
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
    [cast.guestEditor, 'editor'],
  ] as const) {
    await seedProjectMember(t.db, { projectId: project, userId, role, addedBy: cast.owner })
  }
  const inner = await seedFolder(t.db, { orgId: cast.orgId, createdBy: cast.owner, parentId: project })
  const deep = await seedFolder(t.db, { orgId: cast.orgId, createdBy: cast.owner, parentId: inner })
  const plain = await seedFolder(t.db, { orgId: cast.orgId, createdBy: cast.owner })
  const item = async (folderId: string | null) =>
    seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, folderId })
  const items = {
    atTop: await item(project),
    atInner: await item(inner),
    atDeep: await item(deep),
    atPlain: await item(plain),
    loose: await item(null),
  }
  for (const userId of [cast.commenter, cast.guestViewer]) {
    for (const artifactId of [items.atDeep, items.atPlain]) {
      await seedShare(t.db, { artifactId, userId, role: 'viewer', createdBy: cast.owner })
    }
  }
  return { t, project, inner, deep, plain, items }
}

interface Row {
  id: string
  folderId: string | null
  project: { id: string; name: string; shared: boolean } | null
}
const rows = async (t: Fixture, path: string, who: string | Parameters<Fixture['request']>[3]) => {
  const r = await t.request('GET', path, undefined, who)
  expect(r.status).toBe(200)
  return ((await r.json()) as { items: Row[] }).items
}
const idsOf = (list: { id: string }[]) => list.map((i) => i.id).sort()

describe('GET /artifacts: projectId and project', () => {
  test('projectId returns every level of the project, only what the person can open', async () => {
    const { t, project, items } = await world()
    const all = [items.atTop, items.atInner, items.atDeep].sort()
    for (const who of [t.cast.owner, t.cast.editor, t.cast.viewer, t.cast.guestEditor]) {
      expect(idsOf(await rows(t, `/artifacts?projectId=${project}`, who))).toEqual(all)
    }
    // 開けるかどうかは変えない: 同じ人の、絞りの無い一覧の中の、そのプロジェクトの分と同じ。
    const everything = await rows(t, '/artifacts', t.cast.viewer)
    expect(idsOf(everything.filter((r) => r.project?.id === project))).toEqual(all)
    // 組織のメンバーでもプロジェクトのメンバーでない人、メンバーでないゲスト: 共有された項目は開けるが、プロジェクトで絞っても
    // 当たらない（プロジェクトが見えない）。
    for (const who of [t.cast.commenter, t.cast.guestViewer, t.cast.admin]) {
      expect(await rows(t, `/artifacts?projectId=${project}`, who)).toEqual([])
    }
  })

  test('organize project filter and an unknown project', async () => {
    const { t, plain, items } = await world()
    expect(idsOf(await rows(t, `/artifacts?projectId=${plain}`, t.cast.owner))).toEqual([items.atPlain])
    expect(idsOf(await rows(t, `/artifacts?projectId=${plain}`, t.cast.commenter))).toEqual([items.atPlain])
    expect(await rows(t, `/artifacts?projectId=${plain}`, t.cast.guestViewer)).toEqual([])
    expect(await rows(t, '/artifacts?projectId=missing', t.cast.owner)).toEqual([])
    const bad = await t.request('GET', '/artifacts?projectId=%20', undefined, t.cast.owner)
    expect(bad.status).toBe(422)
  })

  test('each row carries the project it is in, when the person can see that project', async () => {
    const { t, project, plain, items } = await world()
    const byId = new Map((await rows(t, '/artifacts', t.cast.owner)).map((r) => [r.id, r]))
    for (const id of [items.atTop, items.atInner, items.atDeep]) {
      expect(byId.get(id)?.project).toEqual({ id: project, name: project, shared: true })
    }
    expect(byId.get(items.atPlain)?.project).toEqual({ id: plain, name: plain, shared: false })
    expect(byId.get(items.loose)?.project).toBeNull()
    // プロジェクトのメンバーでない組織のメンバー: 共有のプロジェクトの名前は出さない（置き場の ID は今と同じに出る）。
    const other = new Map((await rows(t, '/artifacts', t.cast.commenter)).map((r) => [r.id, r]))
    expect(other.get(items.atDeep)?.project).toBeNull()
    expect(other.get(items.atPlain)?.project).toEqual({ id: plain, name: plain, shared: false })
  })

  test('guests see the place only inside a shared project they are a member of', async () => {
    const { t, project, inner, deep, items } = await world()
    // メンバーのゲスト: プロジェクトの中の項目は、プロジェクトの役割で開け、置き場も見える。
    const member = new Map((await rows(t, '/artifacts', t.cast.guestEditor)).map((r) => [r.id, r]))
    expect(member.get(items.atTop)).toMatchObject({ folderId: project })
    expect(member.get(items.atInner)).toMatchObject({ folderId: inner })
    expect(member.get(items.atDeep)).toMatchObject({ folderId: deep, project: { id: project, shared: true } })
    expect(idsOf(await rows(t, `/artifacts?folderId=${inner}`, t.cast.guestEditor))).toEqual([items.atInner])
    // 1件の読みも同じ置き場を返す。
    const detail = await t.request('GET', `/artifacts/${items.atDeep}`, undefined, t.cast.guestEditor)
    expect(await detail.json()).toMatchObject({ folderId: deep })
    // メンバーでないゲスト: 共有された項目は開けるが、置き場とプロジェクトは見えない（今と同じ）。
    const outsider = new Map((await rows(t, '/artifacts', t.cast.guestViewer)).map((r) => [r.id, r]))
    expect(outsider.get(items.atDeep)).toMatchObject({ folderId: null, project: null })
    expect(outsider.get(items.atPlain)).toMatchObject({ folderId: null, project: null })
    expect(await rows(t, `/artifacts?folderId=${deep}`, t.cast.guestViewer)).toEqual([])
    // メンバーのゲストでも、整理だけのフォルダの置き場は見えない。
    await seedShare(t.db, {
      artifactId: items.atPlain,
      userId: t.cast.guestEditor,
      role: 'viewer',
      createdBy: t.cast.owner,
    })
    const again = new Map((await rows(t, '/artifacts', t.cast.guestEditor)).map((r) => [r.id, r]))
    expect(again.get(items.atPlain)).toMatchObject({ folderId: null, project: null })
  })

  test('removed members and turned-off external sharing hide the place again', async () => {
    const { t, items } = await world()
    await seedShare(t.db, {
      artifactId: items.atInner,
      userId: t.cast.guestEditor,
      role: 'viewer',
      createdBy: t.cast.owner,
    })
    await t.db
      .update(projectMembers)
      .set({ removedAt: t.clock.now - 1 })
      .where(and(eq(projectMembers.projectId, t.folder), eq(projectMembers.userId, t.cast.guestEditor)))
    const list = await rows(t, '/artifacts', t.cast.guestEditor)
    // 名指しの共有がある項目だけ開け、置き場は見えない。
    expect(idsOf(list)).toEqual([items.atInner, t.cast.doc].sort())
    expect(list.find((r) => r.id === items.atInner)).toMatchObject({ folderId: null, project: null })
    await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, t.cast.orgId))
    expect(await rows(t, '/artifacts', t.cast.guestEditor)).toEqual([])
  })

  test('paused: the project role opens nothing; the place stays visible to members of the project', async () => {
    const { t, project, deep, items } = await world({ paused: true })
    // 止まっている間、メンバーのゲストは、プロジェクトの役割では何も開けない。
    expect(await rows(t, `/artifacts?projectId=${project}`, t.cast.guestEditor)).toEqual([])
    await seedShare(t.db, {
      artifactId: items.atDeep,
      userId: t.cast.guestEditor,
      role: 'viewer',
      createdBy: t.cast.owner,
    })
    const list = await rows(t, `/artifacts?projectId=${project}`, t.cast.guestEditor)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: items.atDeep, folderId: deep, project: { id: project, shared: true } })
    // 閲覧のメンバー（組織のメンバー）も、名指しの共有が無ければ開けない。
    expect(await rows(t, `/artifacts?projectId=${project}`, t.cast.viewer)).toEqual([])
  })

  test('the "everyone in the organization" role shows the project to org members, not to guests', async () => {
    const { t, project, items } = await world()
    await t.db.update(projects).set({ orgRole: 'viewer' }).where(eq(projects.folderId, project))
    const list = await rows(t, `/artifacts?projectId=${project}`, t.cast.commenter)
    expect(idsOf(list)).toEqual([items.atTop, items.atInner, items.atDeep].sort())
    expect(await rows(t, `/artifacts?projectId=${project}`, t.cast.guestViewer)).toEqual([])
  })
})

describe('GET /folders?guestOrgs=1', () => {
  type FolderItem = {
    id: string
    orgId: string
    parentId: string | null
    projectId: string | null
    project?: Record<string, unknown>
    org?: { id: string; name: string }
  }
  const folderList = async (t: Fixture, path: string, who: string | Parameters<Fixture['request']>[3]) => {
    const r = await t.request('GET', path, undefined, who)
    return { status: r.status, items: r.status === 200 ? ((await r.json()) as { items: FolderItem[] }).items : [] }
  }
  /** guestEditor を、ほかの組織（otherOrgId）のメンバーにする（そこが自分の組織。orgId にはゲストとして居る）。 */
  async function guestWorld(o: { paused?: boolean } = {}) {
    const w = await world(o)
    await seedMember(w.t.db, w.t.cast.otherOrgId, w.t.cast.guestEditor, 'member')
    // ゲストとして居る組織の、メンバーでない共有のプロジェクト（出ない）。
    const secret = await seedFolder(w.t.db, { orgId: w.t.cast.orgId, createdBy: w.t.cast.owner })
    await seedProject(w.t.db, { folderId: secret, sharedBy: w.t.cast.owner })
    await seedProjectMember(w.t.db, {
      projectId: secret,
      userId: w.t.cast.owner,
      role: 'manager',
      addedBy: w.t.cast.owner,
    })
    return { ...w, secret }
  }

  test('adds the shared projects of other organizations where the person is a guest member, with the org name', async () => {
    const { t, project, inner, deep } = await guestWorld()
    const home = `/folders?orgId=${t.cast.otherOrgId}`
    const plainList = await folderList(t, home, t.cast.guestEditor)
    expect(idsOf(plainList.items)).toEqual([t.otherFolder])
    const withGuests = await folderList(t, `${home}&guestOrgs=1`, t.cast.guestEditor)
    expect(withGuests.status).toBe(200)
    // 自分の組織の行が先、ゲストの組織の行が後。
    expect(withGuests.items[0]?.id).toBe(t.otherFolder)
    expect(withGuests.items[0]?.org).toBeUndefined()
    const added = withGuests.items.slice(1)
    expect(idsOf(added)).toEqual([project, inner, deep].sort())
    for (const row of added) {
      expect(row).toMatchObject({
        orgId: t.cast.orgId,
        projectId: project,
        org: { id: t.cast.orgId, name: t.cast.orgId },
      })
    }
    expect(added.find((r) => r.id === project)?.project).toEqual({
      state: 'on',
      role: 'editor',
      description: null,
      memberCount: 4,
      hasGuests: true,
      needsManager: false,
    })
  })

  test('nothing is added without membership, with external sharing off, for a bound OAuth grant, or for its own org', async () => {
    const { t, project } = await guestWorld({ paused: true })
    const path = `/folders?orgId=${t.cast.otherOrgId}&guestOrgs=1`
    // 止まっている間も出る（名前と「停止中」は見える）。
    const paused = await folderList(t, path, t.cast.guestEditor)
    expect(paused.items.find((r) => r.id === project)?.project).toMatchObject({ state: 'paused', role: 'editor' })
    // ほかの組織に結びついた OAuth には出ない。API キーには出る（読む操作）。
    const bound = await t.oauth(['artifacts:read'], t.cast.guestEditor, t.cast.otherOrgId)
    expect(idsOf((await folderList(t, path, bound)).items)).toEqual([t.otherFolder])
    const key = await t.apiKey(['artifacts:read'], t.cast.guestEditor)
    expect((await folderList(t, path, key)).items.some((r) => r.id === project)).toBe(true)
    // 自分の組織として開いた組織は、足さない（重ねない）。
    const own = await folderList(t, `/folders?orgId=${t.cast.orgId}&guestOrgs=1`, t.cast.guestEditor)
    expect(own.items.filter((r) => r.id === project)).toHaveLength(1)
    expect(own.items.every((r) => r.org === undefined)).toBe(true)
    // 外部共有が切: 出ない。
    await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, t.cast.orgId))
    expect(idsOf((await folderList(t, path, t.cast.guestEditor)).items)).toEqual([t.otherFolder])
    await t.db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, t.cast.orgId))
    // メンバーを外された: 出ない。
    await t.db
      .update(projectMembers)
      .set({ removedAt: t.clock.now - 1 })
      .where(and(eq(projectMembers.projectId, project), eq(projectMembers.userId, t.cast.guestEditor)))
    expect(idsOf((await folderList(t, path, t.cast.guestEditor)).items)).toEqual([t.otherFolder])
  })

  test('only guest memberships count (a member of both orgs gets nothing extra)', async () => {
    const { t, project } = await guestWorld()
    await seedMember(t.db, t.cast.otherOrgId, t.cast.editor, 'member')
    const list = await folderList(t, `/folders?orgId=${t.cast.otherOrgId}&guestOrgs=1`, t.cast.editor)
    expect(list.items.some((r) => r.id === project)).toBe(false)
    expect((await t.request('GET', '/folders?guestOrgs=2', undefined, t.cast.editor)).status).toBe(422)
  })
})

describe('GET /folders: org admins and projects without a manager (9.1, condition 26)', () => {
  type FolderItem = { id: string; name: string; project?: Record<string, unknown> }
  const list = async (t: Fixture, who: string | Parameters<Fixture['request']>[3]) => {
    const r = await t.request('GET', `/folders?orgId=${t.cast.orgId}`, undefined, who)
    expect(r.status).toBe(200)
    return ((await r.json()) as { items: FolderItem[] }).items
  }
  const dropManager = (t: Fixture) =>
    t.db
      .update(projectMembers)
      .set({ removedAt: t.clock.now - 1 })
      .where(and(eq(projectMembers.projectId, t.folder), eq(projectMembers.userId, t.cast.owner)))

  test('with a manager: a non-member admin sees nothing of the project', async () => {
    const { t, project, plain } = await world()
    for (const who of [t.cast.admin, t.cast.orgOwner]) {
      expect(idsOf(await list(t, who))).toEqual([plain])
    }
    expect(idsOf(await list(t, t.cast.admin)).includes(project)).toBe(false)
  })

  for (const paused of [false, true]) {
    test(`without a manager (${paused ? 'paused' : 'live'}): only the top row, with no role and no description`, async () => {
      const { t, project, plain } = await world({ paused })
      await t.db.update(projects).set({ description: '秘密の説明' }).where(eq(projects.folderId, project))
      await dropManager(t)
      for (const who of [t.cast.admin, t.cast.orgOwner]) {
        const items = await list(t, who)
        expect(idsOf(items)).toEqual([project, plain].sort())
        expect(items.find((i) => i.id === project)).toEqual({
          id: project,
          orgId: t.cast.orgId,
          name: project,
          parentId: null,
          projectId: project,
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
          project: {
            state: paused ? 'paused' : 'on',
            role: null,
            description: null,
            memberCount: 3,
            hasGuests: false,
            needsManager: true,
          },
        })
      }
      // 管理者でないメンバー（プロジェクトのメンバーでない）には出ない。
      expect(idsOf(await list(t, t.cast.commenter))).toEqual([plain])
      // プロジェクトのメンバーには、今までどおり全部の段。管理者でなければ needsManager は false。
      const member = await list(t, t.cast.editor)
      expect(member.find((i) => i.id === project)?.project).toMatchObject({
        role: 'editor',
        description: '秘密の説明',
        needsManager: false,
      })
    })
  }

  test('API keys and OAuth do not get the row', async () => {
    const { t, plain } = await world()
    await dropManager(t)
    for (const who of [
      await t.apiKey(['artifacts:read'], t.cast.admin),
      await t.oauth(['artifacts:read'], t.cast.admin),
    ]) {
      expect(idsOf(await list(t, who))).toEqual([plain])
    }
  })

  test('an admin who is a member sees everything, with needsManager', async () => {
    const { t, project, inner, deep, plain } = await world()
    await seedProjectMember(t.db, { projectId: project, userId: t.cast.admin, role: 'viewer', addedBy: t.cast.owner })
    await dropManager(t)
    const items = await list(t, t.cast.admin)
    expect(idsOf(items)).toEqual([project, inner, deep, plain].sort())
    expect(items.find((i) => i.id === project)?.project).toMatchObject({ role: 'viewer', needsManager: true })
  })
})
