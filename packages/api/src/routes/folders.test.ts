import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { artifacts, auditLog, folders } from '../db/schema'
import { seedFolder } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { routeFixture } from './artifacts.fixture.test'
import { FOLDER_MAX_DEPTH } from './folders'

const people = [
  'viewer',
  'commenter',
  'editor',
  'owner',
  'admin',
  'outsider',
  'read-key',
  'write-key',
  'oauth',
  'guest',
] as const
const cases = [
  ['GET', '/folders', undefined, [200, 200, 200, 200, 200, 404, 200, 200, 200, 403]],
  ['POST', '/folders', { name: 'Folder' }, [201, 201, 201, 201, 201, 404, 403, 201, 201, 403]],
  ['PATCH', '/folders/:id', { name: 'New' }, [200, 200, 200, 200, 200, 404, 403, 200, 200, 404]],
  ['DELETE', '/folders/:id', undefined, [200, 200, 200, 200, 200, 404, 403, 200, 200, 404]],
] as const
for (const [method, template, body, statuses] of cases) {
  describe(`${method} ${template}`, () => {
    for (const [i, who] of people.entries()) {
      test(who, async () => {
        const t = await routeFixture()
        const person =
          who === 'read-key'
            ? await t.apiKey(['artifacts:read'])
            : who === 'write-key'
              ? await t.apiKey(['artifacts:read', 'artifacts:write'])
              : who === 'oauth'
                ? await t.oauth(['artifacts:read', 'artifacts:write'])
                : who === 'guest'
                  ? t.cast.guestViewer
                  : t.cast[who]
        const path = template.replace(':id', t.folder) + (method === 'GET' ? `?orgId=${t.cast.orgId}` : '')
        const response = await t.request(
          method,
          path,
          method === 'POST' ? { ...body, orgId: t.cast.orgId } : body,
          person,
        )
        expect(response.status).toBe(statuses[i])
        if (response.status === 404) expect(await response.json()).toEqual(NOT_FOUND_BODY)
        if (response.status === 200 && method === 'GET') {
          expect(await response.json()).toMatchObject({ items: [{ id: t.folder, orgId: t.cast.orgId }] })
        }
      })
    }
  })
}

test('foreign and absent parents get the same answer at create and move', async () => {
  const t = await routeFixture()
  for (const [method, path, body] of [
    ['POST', '/folders', { name: 'Child' }],
    ['PATCH', `/folders/${t.folder}`, {}],
  ] as const) {
    const a = await t.request(method, path, { ...body, parentId: t.otherFolder })
    const b = await t.request(method, path, { ...body, parentId: 'missing' })
    expect(a.status).toBe(422)
    expect(b.status).toBe(422)
    expect(await a.json()).toEqual(await b.json())
  }
})

test('self and descendant cannot become a parent', async () => {
  const t = await routeFixture()
  const orgId = t.cast.orgId
  const child = await seedFolder(t.db, { orgId, createdBy: t.cast.owner, parentId: t.folder })
  const descendant = await seedFolder(t.db, { orgId, createdBy: t.cast.owner, parentId: child })
  for (const parentId of [t.folder, child, descendant]) {
    const r = await t.request('PATCH', `/folders/${t.folder}`, { parentId })
    expect(r.status).toBe(422)
    expect(await r.json()).toMatchObject({ error: 'folder_cycle' })
  }
  expect(await t.db.select().from(auditLog)).toEqual([])
})

test('depth checks include a moved subtree and apply on create', async () => {
  const t = await routeFixture()
  const orgId = t.cast.orgId
  const createdBy = t.cast.owner
  let parentId = t.folder
  for (let depth = 1; depth < FOLDER_MAX_DEPTH; depth++) {
    parentId = await seedFolder(t.db, { orgId, createdBy, parentId })
  }
  const another = await seedFolder(t.db, { orgId, createdBy })
  await seedFolder(t.db, { orgId, createdBy, parentId: another })
  const create = await t.request('POST', '/folders', { name: 'Too deep', parentId })
  const move = await t.request('PATCH', `/folders/${another}`, { parentId })
  for (const r of [create, move]) {
    expect(r.status).toBe(422)
    expect(await r.json()).toMatchObject({ error: 'folder_too_deep' })
  }
})

// `project_id`（いちばん上の先祖の写し。0022）は、動かす口が子孫まで書き直す。外部キーに消したときの動きが
// 無いので、古い値が残ると、もとのいちばん上のフォルダが「外部キー」で消せなくなる。
test('after moving an inner folder to the top, the old top folder can be deleted', async () => {
  const t = await routeFixture()
  const a = await t.request('POST', '/folders', { name: 'A' })
  const { id: aId } = (await a.json()) as { id: string }
  const b = await t.request('POST', '/folders', { name: 'B', parentId: aId })
  const { id: bId } = (await b.json()) as { id: string }
  const c = await t.request('POST', '/folders', { name: 'C', parentId: bId })
  const { id: cId } = (await c.json()) as { id: string }
  const projectOf = async (id: string) =>
    (await t.db.select({ p: folders.projectId }).from(folders).where(eq(folders.id, id)))[0]?.p
  expect([await projectOf(aId), await projectOf(bId), await projectOf(cId)]).toEqual([aId, aId, aId])

  const moved = await t.request('PATCH', `/folders/${bId}`, { parentId: null })
  expect(moved.status).toBe(200)
  expect([await projectOf(bId), await projectOf(cId)]).toEqual([bId, bId])
  const deleted = await t.request('DELETE', `/folders/${aId}`)
  expect(deleted.status).toBe(200)
  expect(await deleted.json()).toEqual({ id: aId, deleted: true })

  // 中へ戻すと、新しい親のものになる。名前だけ変えても、変わらない。
  const top = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner })
  expect((await t.request('PATCH', `/folders/${bId}`, { parentId: top })).status).toBe(200)
  expect([await projectOf(bId), await projectOf(cId)]).toEqual([top, top])
  expect((await t.request('PATCH', `/folders/${cId}`, { name: 'C2' })).status).toBe(200)
  expect(await projectOf(cId)).toBe(top)
})

test("after several moves, every row's project_id equals its true top ancestor", async () => {
  const t = await routeFixture()
  let seed = 20_261_216
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % n
  }
  const ids: string[] = []
  for (let i = 0; i < 12; i++) {
    const parentId = ids.length > 0 && rand(3) > 0 ? ids[rand(ids.length)] : null
    const r = await t.request('POST', '/folders', { name: `F${i}`, parentId })
    if (r.status === 200 || r.status === 201) ids.push(((await r.json()) as { id: string }).id)
  }
  expect(ids.length).toBeGreaterThan(8)
  let moves = 0
  for (let i = 0; i < 40; i++) {
    const id = ids[rand(ids.length)] as string
    const parentId = rand(4) === 0 ? null : (ids[rand(ids.length)] as string)
    const r = await t.request('PATCH', `/folders/${id}`, { parentId })
    if (r.status === 200) moves++
    else expect(r.status).toBe(422) // 輪・深すぎ
  }
  expect(moves).toBeGreaterThan(10)
  const rows = await t.db
    .select({ id: folders.id, parentId: folders.parentId, projectId: folders.projectId })
    .from(folders)
    .where(eq(folders.orgId, t.cast.orgId))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const topOf = (id: string): string => {
    let row = byId.get(id)
    while (row?.parentId) row = byId.get(row.parentId)
    return row?.id as string
  }
  for (const row of rows)
    expect({ id: row.id, projectId: row.projectId }).toEqual({ id: row.id, projectId: topOf(row.id) })
})

test('deleting a nonempty folder is refused; deleting a leaf moves its documents and advances metaRev', async () => {
  const t = await routeFixture()
  const child = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner, parentId: t.folder })
  await t.db.update(artifacts).set({ folderId: child }).where(eq(artifacts.id, t.cast.doc))
  const blocked = await t.request('DELETE', `/folders/${t.folder}`)
  expect(blocked.status).toBe(409)
  expect(await blocked.json()).toMatchObject({ error: 'folder_not_empty' })
  expect(await t.db.select().from(auditLog)).toEqual([])
  const response = await t.request('DELETE', `/folders/${child}`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ id: child, deleted: true })
  expect(await t.db.select().from(folders).where(eq(folders.id, child))).toEqual([])
  expect(await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc))).toMatchObject([
    { folderId: null, metaRev: 1 },
  ])
  expect(await t.db.select().from(auditLog)).toMatchObject([{ action: 'folder.delete', actorUserId: t.cast.owner }])
})

test('folder names are trimmed, normalized and absent from audit details', async () => {
  const t = await routeFixture()
  const headers = { 'Idempotency-Key': 'folder-key' }
  const response = await t.request('POST', '/folders', { name: '  e\u0301quipe  ' }, t.cast.owner, headers)
  expect(response.status).toBe(201)
  const folder = await response.json()
  expect(folder).toMatchObject({ name: 'équipe', parentId: null })
  const again = await t.request('POST', '/folders', { name: '  e\u0301quipe  ' }, t.cast.owner, headers)
  expect(again.status).toBe(201)
  expect(await again.json()).toEqual(folder)
  const update = await t.request('PATCH', `/folders/${folder.id}`, { name: '会議資料', parentId: t.folder })
  expect(update.status).toBe(200)
  expect(await update.json()).toMatchObject({ name: '会議資料', parentId: t.folder })
  const audits = await t.db.select().from(auditLog)
  expect(audits.map((row) => row.action)).toEqual(['folder.create', 'folder.update'])
  expect(JSON.stringify(audits)).not.toMatch(/équipe|会議資料/)
})

for (const body of [
  null,
  [],
  {},
  { name: ' ' },
  { name: 3 },
  { name: '名'.repeat(101) },
  { name: 'a\nb' },
  { name: 'ok', parentId: '../bad' },
]) {
  test(`invalid folder body ${JSON.stringify(body).slice(0, 30)}`, async () => {
    const t = await routeFixture()
    expect((await t.request('POST', '/folders', body)).status).toBe(422)
    expect(await t.db.select().from(auditLog)).toEqual([])
  })
}
