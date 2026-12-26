import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { app } from '../app'
import { artifactPreviews, artifacts, orgs, pins, shares } from '../db/schema'
import { previewUpsert } from '../lib/preview/store'
import { seedArtifact, seedFolder, seedLinkShare, seedMember, seedShare } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import type { AppEnv } from '../types'
import { NOW, ORIGIN, routeFixture } from './artifacts.fixture.test'

const feed = async (r: Response) => {
  expect(r.status).toBe(200)
  return r.json()
}

describe('Upstream feed, search and detail cases on the stage-1 routes', () => {
  test('each feed stays within one query and sorts by the last title update', async () => {
    const t = await routeFixture()
    const { doc, orgId, owner, viewer } = t.cast
    await t.db.update(artifacts).set({ updatedAt: NOW }).where(eq(artifacts.id, doc))
    const newer = await seedArtifact(t.db, { orgId, ownerId: owner, updatedAt: NOW + 10, title: 'Newer' })
    await seedShare(t.db, { artifactId: newer, orgId, role: 'viewer', createdBy: owner })
    await seedShare(t.db, { artifactId: doc, orgId, role: 'viewer', createdBy: owner })
    await t.request('PUT', `/artifacts/${doc}/pin`)
    const modes = [
      ['mine', owner],
      ['all', viewer],
      ['shared', viewer],
    ] as const
    for (const [filter, by] of modes) {
      t.db.resetCounters()
      const first = await feed(await t.request('GET', `/artifacts?filter=${filter}&orgId=${orgId}`, undefined, by))
      expect(first.items.map((item) => [item.id, item.pinned])).toEqual([
        [newer, false],
        [doc, by === owner],
      ])
      expect(t.db.counters).toMatchObject({ batches: 0, loose: 1 })
    }
    t.clock.now += 20
    expect((await t.request('PATCH', `/artifacts/${doc}`, { metaRev: 0, title: 'Moved up' })).status).toBe(200)
    const updated = await feed(await t.request('GET', '/artifacts?filter=shared', undefined, viewer))
    expect(updated.items.map((item) => item.id)).toEqual([doc, newer])
  })

  test('updatedAfter keeps only accessible artifacts strictly newer than the UTC cutoff', async () => {
    const t = await routeFixture()
    const { orgId, owner, doc, editor } = t.cast
    await t.db.update(artifacts).set({ updatedAt: NOW }).where(eq(artifacts.id, doc))
    const newer = await seedArtifact(t.db, { orgId, ownerId: owner, updatedAt: NOW + 1 })
    await seedArtifact(t.db, { orgId, ownerId: editor, updatedAt: NOW + 2 })
    const cutoff = new Date(NOW).toISOString()
    const filtered = await feed(await t.request('GET', `/artifacts?updatedAfter=${encodeURIComponent(cutoff)}`))
    expect(filtered.items.map((item) => item.id)).toEqual([newer])
    const bad = await t.request('GET', '/artifacts?updatedAfter=2026-02-30')
    expect(bad.status).toBe(422)
  })

  test('limit returns distinct rows for overlapping grants, including across page boundaries', async () => {
    const t = await routeFixture()
    const { orgId, owner, viewer } = t.cast
    const expected = []
    for (let i = 0; i < 105; i++) {
      const artifactId = await seedArtifact(t.db, {
        orgId,
        ownerId: owner,
        updatedAt: NOW + i + 1,
        title: '重なる共有',
      })
      expected.unshift({ id: artifactId, role: i % 2 === 0 ? 'editor' : 'viewer' })
      await seedShare(t.db, { artifactId, orgId, role: 'viewer', createdBy: owner })
      if (i % 2 === 0) await seedShare(t.db, { artifactId, userId: viewer, role: 'editor', createdBy: owner })
    }
    t.db.resetCounters()
    const path = `/artifacts?filter=shared&q=${encodeURIComponent('重なる')}&limit=50`
    const first = await feed(await t.request('GET', path, undefined, viewer))
    const second = await feed(
      await t.request('GET', `${path}&cursor=${encodeURIComponent(first.nextCursor)}`, undefined, viewer),
    )
    const third = await feed(
      await t.request('GET', `${path}&cursor=${encodeURIComponent(second.nextCursor)}`, undefined, viewer),
    )
    expect([first.items.length, second.items.length, third.items.length]).toEqual([50, 50, 5])
    expect(third.nextCursor).toBeNull()
    expect([...first.items, ...second.items, ...third.items].map(({ id, role }) => ({ id, role }))).toEqual(expected)
    expect(t.db.counters).toMatchObject({ batches: 0, loose: 3 })
    expect(t.db.peakBinds()).toBeLessThan(100)
  })

  test('search finds owned, named and organization shares and excludes private and trashed rows', async () => {
    const t = await routeFixture()
    const { doc, orgId, owner, viewer, admin, outsider, trashed, guestViewer } = t.cast
    const title = '同じ検索語'
    await t.db.update(artifacts).set({ title }).where(eq(artifacts.orgId, orgId))
    const own = await seedArtifact(t.db, { orgId, ownerId: viewer, title })
    const orgShared = await seedArtifact(t.db, { orgId, ownerId: owner, title })
    const privateId = await seedArtifact(t.db, { orgId, ownerId: owner, title })
    await seedShare(t.db, { artifactId: orgShared, orgId, role: 'viewer', createdBy: owner })
    const query = `/artifacts?q=${encodeURIComponent(title)}`
    const idsFor = async (who: string, queryPath = query) =>
      (await feed(await t.request('GET', queryPath, undefined, who))).items.map((item) => item.id).sort()
    expect(await idsFor(owner)).toEqual([doc, orgShared, privateId].sort())
    expect(await idsFor(viewer)).toEqual([doc, own, orgShared].sort())
    expect(await idsFor(viewer, `${query}&filter=shared`)).toEqual([doc, orgShared].sort())
    expect(await idsFor(admin)).toEqual([orgShared])
    expect(await idsFor(outsider)).toEqual([])
    expect(await idsFor(guestViewer)).toEqual([doc])
    await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, orgId))
    expect(await idsFor(guestViewer)).toEqual([])
    expect(await idsFor(owner)).not.toContain(trashed)
  })

  test('metadata fetch remains one batch with a direct grant, organization grant and per-user pin', async () => {
    const t = await routeFixture()
    const { doc, orgId, owner, editor, viewer, member, admin, outsider } = t.cast
    await seedShare(t.db, { artifactId: doc, orgId, role: 'viewer', createdBy: owner })
    await t.request('PUT', `/artifacts/${doc}/pin`, undefined, editor)
    const path = `/artifacts/${doc}`
    for (const [user, role, pinned] of [
      [owner, 'owner', false],
      [editor, 'editor', true],
      [viewer, 'viewer', false],
      [member, 'viewer', false],
    ] as const) {
      t.db.resetCounters()
      const r = await t.request('GET', path, undefined, user)
      expect(r.status).toBe(200)
      expect(await r.json()).toMatchObject({ id: doc, role, pinned })
      expect(t.db.counters).toMatchObject({ batches: 1, loose: 0 })
    }
    const privateId = await seedArtifact(t.db, { orgId, ownerId: owner })
    for (const who of [admin, outsider]) {
      for (const id of [privateId, 'missing']) {
        const r = await t.request('GET', `/artifacts/${id}`, undefined, who)
        expect(r.status).toBe(404)
        expect(await r.json()).toEqual(NOT_FOUND_BODY)
      }
    }
  })

  test('empty shared and empty pinned feeds cost one filtered query apiece', async () => {
    const t = await routeFixture()
    for (const filter of ['shared', 'pinned']) {
      t.db.resetCounters()
      expect(await feed(await t.request('GET', `/artifacts?filter=${filter}`))).toEqual({
        items: [],
        nextCursor: null,
        orgs: [],
      })
      expect(t.db.counters).toMatchObject({ loose: 1, batches: 0 })
    }
  })

  test('folder listing and artifact filtering both keep unrelated documents hidden', async () => {
    const t = await routeFixture()
    const { doc, orgId, owner, viewer } = t.cast
    await t.db.update(artifacts).set({ folderId: t.folder }).where(eq(artifacts.id, doc))
    const hiddenFolder = await seedFolder(t.db, { orgId, createdBy: owner })
    await seedArtifact(t.db, { orgId, ownerId: owner, folderId: hiddenFolder })
    expect(
      (await feed(await t.request('GET', `/artifacts?folderId=${t.folder}`, undefined, viewer))).items,
    ).toMatchObject([{ id: doc }])
    expect(
      (await feed(await t.request('GET', `/artifacts?folderId=${hiddenFolder}`, undefined, viewer))).items,
    ).toEqual([])
    expect((await feed(await t.request('GET', `/folders?orgId=${orgId}`, undefined, viewer))).items).toHaveLength(2)
  })
})

describe('Upstream duplication, pin and delete cases on stage-1 routes', () => {
  test('duplicate uses fresh IDs, copies the title by default, and starts private across all source sharing modes', async () => {
    const t = await routeFixture()
    const { doc, owner, orgId, viewer, outsider, trashed } = t.cast
    await seedLinkShare(t.db, { artifactId: doc, createdBy: owner })
    await seedShare(t.db, { artifactId: doc, orgId, role: 'viewer', createdBy: owner })
    const path = `/artifacts/${doc}/duplicate`
    const one = await t.request('POST', path, {}, viewer)
    const two = await t.request('POST', path, { title: 'Custom' }, viewer)
    for (const r of [one, two]) expect(r.status).toBe(201)
    const original = await one.json()
    const custom = await two.json()
    // 直し L: 版の無い元は、1回目の複製の前に部屋が版1を前倒しで作る。2回目は変わっていないので版を足さない。
    expect(original).toMatchObject({ title: doc, sharing: 'private', copiedFrom: { artifactId: doc, version: 1 } })
    expect(custom).toMatchObject({ copiedFrom: { artifactId: doc, version: 1 } })
    expect(custom).toMatchObject({ title: 'Custom', sharing: 'private' })
    expect(new Set([original.id, custom.id, doc]).size).toBe(3)
    for (const copy of [original, custom]) {
      expect(await t.db.select().from(shares).where(eq(shares.artifactId, copy.id))).toEqual([])
    }
    for (const visibility of ['public', 'private', 'junk']) {
      expect((await t.request('POST', path, { visibility })).status).toBe(422)
    }
    for (const [source, person] of [
      [doc, outsider],
      ['missing', owner],
      [trashed, owner],
    ]) {
      const r = await t.request('POST', `/artifacts/${source}/duplicate`, {}, person)
      expect(r.status).toBe(404)
      expect(await r.json()).toEqual(NOT_FOUND_BODY)
    }
    expect((await t.request('POST', path, { orgId: t.cast.otherOrgId }, viewer)).status).toBe(404)
    expect(
      (await t.request('PATCH', `/artifacts/${original.id}`, { title: 'Independent', metaRev: 0 }, viewer)).status,
    ).toBe(200)
    expect((await t.db.select().from(artifacts).where(eq(artifacts.id, doc)))[0]?.title).toBe(doc)
  })

  // 直し H（止め置きの台帳の (イ)。Glance の sites-fork.test.ts の fork.custom.title）: 指定した題は、前後の空白を
  // 詰めて使う（lib/artifact-input.ts の parseTitle。空でもよい＝画面が「無題」と出す）。長すぎ・改行は断り、何も写さない。
  test('duplicate with an explicit title trims it; a too long title or a line break is refused and copies nothing', async () => {
    const t = await routeFixture()
    const { doc, viewer } = t.cast
    const path = `/artifacts/${doc}/duplicate`
    const trimmed = await t.request('POST', path, { title: '  My Copy \t' }, viewer)
    expect(trimmed.status).toBe(201)
    const copy = await trimmed.json()
    expect(copy.title).toBe('My Copy')
    expect((await t.db.select().from(artifacts).where(eq(artifacts.id, copy.id)))[0]?.title).toBe('My Copy')
    const blank = await t.request('POST', path, { title: '   ' }, viewer)
    expect(blank.status).toBe(201)
    expect((await blank.json()).title).toBe('')
    const count = async () => (await t.db.select().from(artifacts)).length
    const before = await count()
    for (const title of ['x'.repeat(10_000), 'two\nlines']) {
      const refused = await t.request('POST', path, { title }, viewer)
      expect(refused.status).toBe(422)
      expect((await refused.json()).error).toBe('invalid_title')
    }
    expect(await count()).toBe(before)
  })

  test('a private own pin stays visible until trash hides it and permanent deletion cleans its row', async () => {
    const t = await routeFixture()
    const { owner, doc, orgId } = t.cast
    const privateId = await seedArtifact(t.db, { orgId, ownerId: owner })
    for (const id of [privateId, doc]) expect((await t.request('PUT', `/artifacts/${id}/pin`)).status).toBe(200)
    await t.db.update(shares).set({ revokedAt: NOW }).where(eq(shares.artifactId, doc))
    expect((await feed(await t.request('GET', '/artifacts?filter=pinned'))).items.map((row) => row.id).sort()).toEqual(
      [privateId, doc].sort(),
    )
    expect((await t.request('DELETE', `/artifacts/${doc}`)).status).toBe(200)
    expect((await feed(await t.request('GET', '/artifacts?filter=pinned'))).items).toMatchObject([
      { id: privateId, pinned: true },
    ])
    expect(
      await t.db
        .select()
        .from(pins)
        .where(and(eq(pins.artifactId, doc), eq(pins.userId, owner))),
    ).toHaveLength(1)
    // 一覧の下見の行（TH-2。SPEC_thumbs_v01 S8）も、完全削除で一緒に消える。
    await previewUpsert(t.db, {
      artifactId: doc,
      rev: 1,
      v: 1,
      json: '{"v":1,"kind":"doc","blocks":[]}',
      at: NOW,
      from: 'room',
    })
    expect(await t.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, doc))).toHaveLength(1)
    expect((await t.request('DELETE', `/trash/${doc}`)).status).toBe(202)
    expect(await t.db.select().from(pins).where(eq(pins.artifactId, doc))).toEqual([])
    expect(await t.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, doc))).toEqual([])
  })

  test('retry never discloses a previously cached response after a member leaves', async () => {
    const t = await routeFixture()
    const { owner, orgId, otherOrgId } = t.cast
    await seedMember(t.db, otherOrgId, owner)
    const body = { kind: 'doc', orgId, title: 'Private result' }
    const headers = { 'Idempotency-Key': 'after-leaving' }
    const a = await t.request('POST', '/artifacts', body, owner, headers)
    expect(a.status).toBe(201)
    const { id } = await a.json()
    await t.db.update(artifacts).set({ ownerId: t.cast.orgOwner }).where(eq(artifacts.id, id))
    const b = await t.request('POST', '/artifacts', body, owner, headers)
    expect(b.status).toBe(404)
    expect(await b.json()).toEqual(NOT_FOUND_BODY)
  })
})

describe('Upstream application gate regressions on the new routes', () => {
  const noDb = {
    prepare() {
      throw new Error('authorization must run first')
    },
    batch() {
      throw new Error('authorization must run first')
    },
  }
  const env = { DB: noDb, PUBLIC_ORIGIN: ORIGIN } as unknown as AppEnv['Bindings']
  test('all documented changes stop during maintenance, but GET still reaches the login gate', async () => {
    const routes = [
      ['POST', '/api/artifacts'],
      ['PATCH', '/api/artifacts/doc-id'],
      ['DELETE', '/api/artifacts/doc-id'],
      ['POST', '/api/artifacts/doc-id/restore'],
      ['POST', '/api/artifacts/doc-id/duplicate'],
      ['PUT', '/api/artifacts/doc-id/pin'],
      ['DELETE', '/api/artifacts/doc-id/pin'],
      ['DELETE', '/api/trash/doc-id'],
      ['POST', '/api/folders'],
      ['PATCH', '/api/folders/folder-id'],
      ['DELETE', '/api/folders/folder-id'],
    ] as const
    for (const [method, path] of routes) {
      const r = await app.request(ORIGIN + path, { method, headers: { Origin: ORIGIN } }, { ...env, WRITE_FREEZE: '1' })
      expect(r.status).toBe(503)
      expect(r.headers.get('Retry-After')).toBe('300')
      expect(await r.json()).toMatchObject({ error: 'maintenance' })
    }
    const read = await app.request(`${ORIGIN}/api/artifacts`, {}, { ...env, WRITE_FREEZE: '1' })
    expect(await read.json()).toMatchObject({ error: 'login_unavailable' })
  })

  for (const freeze of [undefined, '0']) {
    test('write freeze off reaches the closed login gate with no known-ID oracle', async () => {
      for (const path of ['/api/artifacts/example', '/api/artifacts/missing', '/api/artifacts/example/pin']) {
        const method = path.endsWith('/pin') ? 'PUT' : 'GET'
        const r = await app.request(
          ORIGIN + path,
          { method, headers: { Origin: ORIGIN } },
          { ...env, WRITE_FREEZE: freeze },
        )
        expect(r.status).toBe(503)
        expect(await r.json()).toMatchObject({ error: 'login_unavailable' })
      }
    })
  }
})
