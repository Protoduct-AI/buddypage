// 文書のページの幅（T2b-13。SPEC v08 3章の D22）。幅は文書に付く（見る人ごとではない）。
// 権限の表（だれが 200・403・404）は artifacts.test.ts の「artifact route permissions」にある。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { artifacts, auditLog } from '../db/schema'
import { seedArtifact, seedLinkShare } from '../db/seed'
import { routeFixture } from './artifacts.fixture.test'
import { shareFixture } from './shares.fixture.test'

const setWidth = (pageWidth: unknown) => ({ pageWidth })

describe('page width (T2b-13, D22)', () => {
  test('a document without a setting reads as "normal"; boards carry no page width', async () => {
    const t = await routeFixture()
    const doc = await (await t.request('GET', `/artifacts/${t.cast.doc}`)).json()
    expect(doc.pageWidth).toBe('normal')
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    const read = await (await t.request('GET', `/artifacts/${board}`)).json()
    expect('pageWidth' in read).toBe(false)
  })

  test('an editor sets the width once and every reader sees it (attached to the document, not to the viewer)', async () => {
    const t = await routeFixture()
    const before = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0]!
    const res = await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth('full'), t.cast.editor)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: t.cast.doc, pageWidth: 'full' })
    for (const who of [t.cast.owner, t.cast.editor, t.cast.viewer, t.cast.commenter]) {
      const view = await (await t.request('GET', `/artifacts/${t.cast.doc}`, undefined, who)).json()
      expect(view.pageWidth).toBe('full')
      const items = (await (await t.request('GET', '/artifacts', undefined, who)).json()).items
      expect(items.find((x: { id: string }) => x.id === t.cast.doc).pageWidth).toBe('full')
    }
    const after = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0]!
    // 見た目の設定: 照合の番号も、一覧の並び（updatedAt）も動かさない。監査にも残さない。
    expect(after.metaRev).toBe(before.metaRev)
    expect(after.updatedAt).toBe(before.updatedAt)
    expect(after.pageWidth).toBe('full')
    expect((await t.db.select().from(auditLog)).filter((r) => r.action.includes('width'))).toEqual([])
  })

  test('only the three values and only the one field are accepted', async () => {
    const t = await routeFixture()
    for (const bad of ['huge', '', null, 3, undefined]) {
      const res = await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth(bad))
      expect(res.status).toBe(422)
      expect((await res.json()).error).toBe('invalid_page_width')
    }
    const extra = await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, { pageWidth: 'wide', title: 'x' })
    expect(extra.status).toBe(422)
    const row = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0]!
    expect(row.pageWidth).toBeNull()
  })

  test('boards are refused; trashed and missing documents look the same (404)', async () => {
    const t = await routeFixture()
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    const res = await t.request('PUT', `/artifacts/${board}/page-width`, setWidth('wide'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('not_a_document')
    expect((await t.request('PUT', `/artifacts/${t.cast.trashed}/page-width`, setWidth('wide'))).status).toBe(404)
    expect((await t.request('PUT', '/artifacts/missing/page-width', setWidth('wide'))).status).toBe(404)
  })

  test('viewers and commenters are refused (403) and nothing changes', async () => {
    const t = await routeFixture()
    for (const who of [t.cast.viewer, t.cast.commenter]) {
      const res = await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth('full'), who)
      expect(res.status).toBe(403)
    }
    const row = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0]!
    expect(row.pageWidth).toBeNull()
  })

  test('agents (API key, OAuth) with write access are refused while the document has a public link', async () => {
    const t = await routeFixture()
    await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    for (const agent of [
      await t.apiKey(['artifacts:read', 'artifacts:write']),
      await t.oauth(['artifacts:read', 'artifacts:write']),
    ]) {
      const res = await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth('full'), agent)
      expect(res.status).toBe(403)
    }
    const row = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0]!
    expect(row.pageWidth).toBeNull()
    // 人（持ち主）は、公開中でも変えられる。
    expect((await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth('full'))).status).toBe(200)
  })

  test('the same idempotency key replays the first answer', async () => {
    const t = await routeFixture()
    const headers = { 'Idempotency-Key': 'width-retry' }
    const path = `/artifacts/${t.cast.doc}/page-width`
    const first = await t.request('PUT', path, setWidth('wide'), t.cast.owner, headers)
    const again = await t.request('PUT', path, setWidth('wide'), t.cast.owner, headers)
    expect(first.status).toBe(200)
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ id: t.cast.doc, pageWidth: 'wide' })
  })

  test('a duplicate keeps the width of the original', async () => {
    const t = await routeFixture()
    await t.request('PUT', `/artifacts/${t.cast.doc}/page-width`, setWidth('wide'))
    const copy = await (await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {})).json()
    expect(copy.pageWidth).toBe('wide')
    const row = (await t.db.select().from(artifacts).where(eq(artifacts.id, copy.id)))[0]!
    expect(row.pageWidth).toBe('wide')
  })

  test('a public link of a document answers with its current width', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'Hello.')
    await t.saveVersion(t.cast.doc)
    const { token } = await t.link(t.cast.doc, { version: 'current' })
    expect(((await (await t.visit(`/s/${token}`)).json()) as { pageWidth: string }).pageWidth).toBe('normal')
    await t.db.update(artifacts).set({ pageWidth: 'full' }).where(eq(artifacts.id, t.cast.doc))
    expect(((await (await t.visit(`/s/${token}`)).json()) as { pageWidth: string }).pageWidth).toBe('full')
  })
})
