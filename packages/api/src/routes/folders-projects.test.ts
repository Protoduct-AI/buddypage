// T3a: フォルダの口と項目の出し入れを、フォルダのプロジェクトの形で判定する（SPEC_projects v07 5.3、6章、7章、9.1）。
// 整理だけのフォルダは今と同じ（routes/folders.test.ts の表）。ここでは、共有（止まっているときも）のプロジェクトの判定、
// 境（project_shared・project_boundary）、消すときの行き先、project_id の手入れ（切り替えが切のときも）、上限（入のときだけ）、
// 一覧の見え方、項目を共有のプロジェクトへ入れるとき（作る・移す・道具）を見る。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { artifacts, folders, projects } from '../db/schema'
import { seedArtifact, seedFolder, seedProject, seedProjectMember } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { routeFixture } from './artifacts.fixture.test'

type Fixture = Awaited<ReturnType<typeof routeFixture>>

/** t.folder を共有のプロジェクトにする。owner はマネージャー、editor と guestEditor は編集、viewer は閲覧。 */
async function sharedWorld(o: { paused?: boolean } = {}) {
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
  const plain = await seedFolder(t.db, { orgId: cast.orgId, createdBy: cast.owner })
  return { t, project, inner, plain }
}

const folderRow = (t: Fixture, id: string) => t.db.select().from(folders).where(eq(folders.id, id)).get()
const artifactFolder = async (t: Fixture, id: string) =>
  (await t.db.select({ folderId: artifacts.folderId }).from(artifacts).where(eq(artifacts.id, id)).get())?.folderId

describe('shared projects: people only for shape changes', () => {
  for (const paused of [false, true]) {
    test(`API keys and OAuth get 403 session_required in a ${paused ? 'paused' : 'live'} shared project`, async () => {
      const { t, inner, plain } = await sharedWorld({ paused })
      for (const person of [
        await t.apiKey(['artifacts:read', 'artifacts:write']),
        await t.oauth(['artifacts:read', 'artifacts:write']),
      ]) {
        const create = await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'x', parentId: inner }, person)
        const rename = await t.request('PATCH', `/folders/${inner}`, { name: 'x' }, person)
        const remove = await t.request('DELETE', `/folders/${inner}`, undefined, person)
        for (const r of [create, rename, remove]) {
          expect(r.status).toBe(403)
          expect(await r.json()).toMatchObject({ error: 'session_required' })
        }
        // 整理だけのフォルダは今と同じ（キーでも作れる）
        const organize = await t.request(
          'POST',
          '/folders',
          { orgId: t.cast.orgId, name: 'y', parentId: plain },
          person,
        )
        expect(organize.status).toBe(201)
      }
      expect((await folderRow(t, inner))?.name).not.toBe('x')
    })
  }
})

test('renaming the top folder is project.update (managers); inner folders are project.folder.rename (editors)', async () => {
  const { t, project, inner } = await sharedWorld()
  const top = await t.request('PATCH', `/folders/${project}`, { name: 'Top' }, t.cast.editor)
  expect(top.status).toBe(403)
  expect((await t.request('PATCH', `/folders/${inner}`, { name: 'Inner' }, t.cast.editor)).status).toBe(200)
  expect((await t.request('PATCH', `/folders/${project}`, { name: 'Top' }, t.cast.owner)).status).toBe(200)
  expect((await t.request('PATCH', `/folders/${inner}`, { name: 'x' }, t.cast.viewer)).status).toBe(403)
  // 組織のメンバーでも、プロジェクトのメンバーでなければ見えない（無いと同じ答え）
  const hidden = await t.request('PATCH', `/folders/${inner}`, { name: 'x' }, t.cast.commenter)
  expect(hidden.status).toBe(404)
  expect(await hidden.json()).toEqual(NOT_FOUND_BODY)
})

test('while paused: the top can still be renamed by a manager; inner changes get 409 project_paused', async () => {
  const { t, project, inner } = await sharedWorld({ paused: true })
  expect((await t.request('PATCH', `/folders/${project}`, { name: 'Top' }, t.cast.owner)).status).toBe(200)
  for (const r of [
    await t.request('PATCH', `/folders/${inner}`, { name: 'x' }, t.cast.editor),
    await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'x', parentId: inner }, t.cast.owner),
    await t.request('DELETE', `/folders/${inner}`, undefined, t.cast.owner),
  ]) {
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ error: 'project_paused' })
  }
})

test('boundaries: project_shared and project_boundary move nothing', async () => {
  const { t, project, inner, plain } = await sharedWorld()
  const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: inner })
  const cases = [
    [project, plain, 'project_shared'],
    [inner, null, 'project_boundary'],
    [inner, plain, 'project_boundary'],
    [plain, inner, 'project_boundary'],
  ] as const
  for (const [id, parentId, error] of cases) {
    const r = await t.request('PATCH', `/folders/${id}`, { parentId }, t.cast.owner)
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ error })
  }
  // 見えない共有のプロジェクトの中へは、無い親と同じ答え
  const hidden = await t.request('PATCH', `/folders/${plain}`, { parentId: inner }, t.cast.commenter)
  const missing = await t.request('PATCH', `/folders/${plain}`, { parentId: 'missing' }, t.cast.commenter)
  expect(hidden.status).toBe(422)
  expect(await hidden.json()).toEqual(await missing.json())
  expect((await folderRow(t, project))?.parentId).toBeNull()
  expect((await folderRow(t, inner))?.parentId).toBe(project)
  expect((await folderRow(t, plain))?.parentId).toBeNull()
  expect(await artifactFolder(t, item)).toBe(inner)
})

describe('delete: where the items go', () => {
  test('mode off, organize: to the top level (as today)', async () => {
    const { t, plain } = await sharedWorld()
    const child = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner, parentId: plain })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: child })
    expect((await t.request('DELETE', `/folders/${child}`)).status).toBe(200)
    expect(await artifactFolder(t, item)).toBeNull()
  })
  test('mode on, organize inner folder: to the parent', async () => {
    const { t, plain } = await sharedWorld()
    t.env.PROJECTS_MODE = 'on'
    const child = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner, parentId: plain })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: child })
    expect((await t.request('DELETE', `/folders/${child}`)).status).toBe(200)
    expect(await artifactFolder(t, item)).toBe(plain)
  })
  test('shared inner folder: to the parent even with mode off', async () => {
    const { t, project, inner } = await sharedWorld()
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: inner })
    expect((await t.request('DELETE', `/folders/${inner}`, undefined, t.cast.editor)).status).toBe(200)
    expect(await artifactFolder(t, item)).toBe(project)
  })
})

test('project_id follows the tree with mode off (create, promote, demote; an organize row goes away)', async () => {
  const { t, plain } = await sharedWorld()
  const orgId = t.cast.orgId
  const child = await seedFolder(t.db, { orgId, createdBy: t.cast.owner, parentId: plain })
  const grandchild = await seedFolder(t.db, { orgId, createdBy: t.cast.owner, parentId: child })
  const made = await t.request('POST', '/folders', { orgId, name: 'n', parentId: grandchild })
  const madeId = ((await made.json()) as { id: string; projectId: string }).id
  expect((await folderRow(t, madeId))?.projectId).toBe(plain)

  // 上へ出す: 下の全部が、新しいいちばん上を指す
  expect((await t.request('PATCH', `/folders/${child}`, { parentId: null })).status).toBe(200)
  for (const id of [child, grandchild, madeId]) expect((await folderRow(t, id))?.projectId).toBe(child)

  // いちばん上を、ほかのフォルダの中へ: 整理だけの行は消え、project_id は入った先のもの
  await seedProject(t.db, { folderId: plain, sharedAt: null, description: 'memo' })
  const moved = await t.request('PATCH', `/folders/${plain}`, { parentId: grandchild })
  expect(moved.status).toBe(200)
  expect(await moved.json()).toMatchObject({ projectId: child })
  expect((await folderRow(t, plain))?.projectId).toBe(child)
  expect(await t.db.select().from(projects).where(eq(projects.folderId, plain)).all()).toEqual([])
})

describe('top folder limit (only with PROJECTS_MODE on)', () => {
  const zero = { forOrg: async () => ({ source: 'plan', plan: 'Free', topFolders: 0 }) }
  test('mode off: no check', async () => {
    const { t } = await sharedWorld()
    t.limits.slot = zero
    expect((await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'top' })).status).toBe(201)
  })
  test('mode on, limit 0: no new top folder and no inner folder either (5.4); renaming still works', async () => {
    const { t, project, plain } = await sharedWorld()
    t.limits.slot = zero
    t.env.PROJECTS_MODE = 'on'
    for (const r of [
      await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'top' }),
      await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'in', parentId: plain }),
    ]) {
      expect(r.status).toBe(403)
      expect(await r.json()).toMatchObject({ error: 'limit_reached', limit: 'topFolders', max: 0 })
    }
    expect((await t.request('PATCH', `/folders/${project}`, { name: 'still' })).status).toBe(200)
  })
  test('mode on, at the limit: a new top folder and a promotion are refused; inner folders are not counted', async () => {
    const { t, plain } = await sharedWorld()
    t.limits.slot = { forOrg: async () => ({ source: 'plan', plan: 'Free', topFolders: 2 }) }
    t.env.PROJECTS_MODE = 'on'
    const top = await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'top' })
    expect(top.status).toBe(403)
    expect(await top.json()).toMatchObject({ error: 'limit_reached', limit: 'topFolders', max: 2, used: 2 })
    const inner = await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'in', parentId: plain })
    expect(inner.status).toBe(201)
    const id = ((await inner.json()) as { id: string }).id
    const promote = await t.request('PATCH', `/folders/${id}`, { parentId: null })
    expect(promote.status).toBe(403)
    expect(await promote.json()).toMatchObject({ error: 'limit_reached', limit: 'topFolders' })
    expect((await folderRow(t, id))?.parentId).toBe(plain)
  })
  test('mode on: the count includes the existing top folders', async () => {
    const { t } = await sharedWorld()
    t.env.PROJECTS_MODE = 'on'
    t.limits.slot = { forOrg: async () => ({ source: 'plan', plan: 'Free', topFolders: 3 }) }
    expect((await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'third' })).status).toBe(201)
    expect((await t.request('POST', '/folders', { orgId: t.cast.orgId, name: 'fourth' })).status).toBe(403)
  })
})

describe('GET /folders: who sees a shared project', () => {
  type Item = { id: string; projectId: string | null; project?: Record<string, unknown> }
  const list = async (t: Fixture, who: string) => {
    const r = await t.request('GET', `/folders?orgId=${t.cast.orgId}`, undefined, who)
    return { status: r.status, items: r.status === 200 ? ((await r.json()) as { items: Item[] }).items : [] }
  }
  test('members see it with a summary; other org members do not; a guest member sees only that project', async () => {
    const { t, project, inner, plain } = await sharedWorld()
    const owner = await list(t, t.cast.owner)
    expect(owner.items.map((i) => i.id).sort()).toEqual([project, inner, plain].sort())
    expect(owner.items.find((i) => i.id === project)?.project).toEqual({
      state: 'on',
      role: 'manager',
      description: null,
      memberCount: 4,
      hasGuests: true,
      needsManager: false,
    })
    expect(owner.items.find((i) => i.id === inner)).toMatchObject({ projectId: project })
    expect(owner.items.find((i) => i.id === inner)?.project).toBeUndefined()
    expect(owner.items.find((i) => i.id === plain)?.project).toEqual({
      state: 'off',
      role: null,
      description: null,
      memberCount: 0,
      hasGuests: false,
      needsManager: false,
    })
    expect((await list(t, t.cast.commenter)).items.map((i) => i.id)).toEqual([plain])
    const guest = await list(t, t.cast.guestEditor)
    expect(guest.status).toBe(200)
    expect(guest.items.map((i) => i.id).sort()).toEqual([project, inner].sort())
    expect((await list(t, t.cast.guestViewer)).status).toBe(403)
  })
  test('a paused project says so', async () => {
    const { t, project } = await sharedWorld({ paused: true })
    const { items } = await list(t, t.cast.viewer)
    expect(items.find((i) => i.id === project)?.project).toMatchObject({ state: 'paused', role: 'viewer' })
  })
})

describe('GET /folders: projectsMode (v10, success condition 28)', () => {
  // 答える相手の全部（人、API キー、OAuth、ゲスト。ほかの組織のプロジェクトを足す頼みでも）に、配置の切り替えを返す。
  const callers = async (t: Fixture) =>
    [
      ['person', t.cast.owner, ''],
      ['api key', await t.apiKey(['artifacts:read']), ''],
      ['oauth', await t.oauth(['artifacts:read', 'artifacts:write']), ''],
      ['guest member', t.cast.guestEditor, ''],
      ['guestOrgs=1', t.cast.owner, '&guestOrgs=1'],
    ] as const
  for (const [setting, expected] of [
    [undefined, 'off'],
    ['off', 'off'],
    ['on', 'on'],
    [' ON ', 'on'],
    ['yes', 'off'],
  ] as const) {
    test(`PROJECTS_MODE=${JSON.stringify(setting)} answers "${expected}" to every caller`, async () => {
      const { t, project } = await sharedWorld()
      if (setting === undefined) delete t.env.PROJECTS_MODE
      else t.env.PROJECTS_MODE = setting
      for (const [label, who, extra] of await callers(t)) {
        const r = await t.request('GET', `/folders?orgId=${t.cast.orgId}${extra}`, undefined, who)
        expect({ label, status: r.status }).toEqual({ label, status: 200 })
        const body = (await r.json()) as { orgId: string; projectsMode: string; items: { id: string }[] }
        expect({ label, mode: body.projectsMode }).toEqual({ label, mode: expected })
        expect(body.orgId).toBe(t.cast.orgId)
        // 行は切り替えによらず今のまま（projectId と project を返す）
        expect(body.items.find((i) => i.id === project)).toMatchObject({ projectId: project, project: { state: 'on' } })
      }
    })
  }
  test('refusals (403, 404) do not carry it', async () => {
    const { t } = await sharedWorld()
    t.env.PROJECTS_MODE = 'on'
    const guest = await t.request('GET', `/folders?orgId=${t.cast.orgId}`, undefined, t.cast.guestViewer)
    expect(guest.status).toBe(403)
    expect(await guest.json()).not.toHaveProperty('projectsMode')
    const outsider = await t.request('GET', `/folders?orgId=${t.cast.orgId}`, undefined, t.cast.outsider)
    expect(outsider.status).toBe(404)
    expect(await outsider.json()).toEqual(NOT_FOUND_BODY)
  })
})

describe('items entering a shared project', () => {
  test('create: project editors can; viewers cannot; non-members get folder_not_found; keys need approval', async () => {
    const { t, inner } = await sharedWorld()
    const body = { kind: 'doc', orgId: t.cast.orgId, folderId: inner }
    expect((await t.request('POST', '/artifacts', body, t.cast.editor)).status).toBe(201)
    expect((await t.request('POST', '/artifacts', body, t.cast.viewer)).status).toBe(403)
    const hidden = await t.request('POST', '/artifacts', body, t.cast.commenter)
    const missing = await t.request('POST', '/artifacts', { ...body, folderId: 'missing' }, t.cast.commenter)
    expect(hidden.status).toBe(422)
    expect(await hidden.json()).toEqual(await missing.json())
    const key = await t.request('POST', '/artifacts', body, await t.apiKey(['artifacts:read', 'artifacts:write']))
    expect(key.status).toBe(403)
    expect(await key.json()).toMatchObject({ error: 'approval_required' })
  })
  test('create into a paused project: 409 project_paused', async () => {
    const { t, inner } = await sharedWorld({ paused: true })
    const r = await t.request('POST', '/artifacts', { kind: 'doc', orgId: t.cast.orgId, folderId: inner })
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ error: 'project_paused' })
  })
  test('move: into a shared project is checked there; leaving a paused project is allowed', async () => {
    const { t, inner, plain } = await sharedWorld({ paused: true })
    const outside = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: plain })
    const paused = await t.request('PATCH', `/artifacts/${outside}`, { metaRev: 0, folderId: inner })
    expect(paused.status).toBe(409)
    expect(await paused.json()).toMatchObject({ error: 'project_paused' })
    expect(await artifactFolder(t, outside)).toBe(plain)

    const insider = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: inner })
    const leave = await t.request('PATCH', `/artifacts/${insider}`, { metaRev: 0, folderId: plain })
    expect(leave.status).toBe(200)
    expect(await artifactFolder(t, insider)).toBe(plain)
  })
  test('move into a live shared project: a key needs approval; a person with the role can', async () => {
    const { t, inner, plain } = await sharedWorld()
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: plain })
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const byKey = await t.request('PATCH', `/artifacts/${item}`, { metaRev: 0, folderId: inner }, key)
    expect(byKey.status).toBe(403)
    expect(await byKey.json()).toMatchObject({ error: 'approval_required' })
    expect(await artifactFolder(t, item)).toBe(plain)
    expect((await t.request('PATCH', `/artifacts/${item}`, { metaRev: 0, folderId: inner })).status).toBe(200)
    expect(await artifactFolder(t, item)).toBe(inner)
  })
})
