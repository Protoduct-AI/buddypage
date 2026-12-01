// 組織をまたぐ複製の監査の記録（TK-1c。SPEC v08 2f 章 F6「TK-1 の決め」の 5）。
// - 先の組織に「複製で作った」（`artifact.duplicate`。元の ID と版）。
// - 元の組織に「複製された」（`artifact.copied_out`。元の ID と版だけ）。元の組織の行に、先の組織の ID・名前も、写しの ID も書かない。
// - 同じ組織の中の複製は、今までどおり1行。断られた複製は、どちらの組織にも何も残さない。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { auditLog, orgs } from '../db/schema'
import { seedMember } from '../db/seed'
import { routeFixture } from './artifacts.fixture.test'

const rowsOf = async (t: Awaited<ReturnType<typeof routeFixture>>, orgId: string) =>
  t.db
    .select({
      action: auditLog.action,
      targetId: auditLog.targetId,
      artifactId: auditLog.artifactId,
      actorUserId: auditLog.actorUserId,
      detail: auditLog.detail,
    })
    .from(auditLog)
    .where(eq(auditLog.orgId, orgId))

describe('cross-organization copy is audited on both sides (F6 5)', () => {
  test('a member of two organizations copies from one to the other', async () => {
    const t = await routeFixture()
    const { doc, orgId, otherOrgId, owner } = t.cast
    await seedMember(t.db, otherOrgId, owner)
    await t.db.update(orgs).set({ name: 'Secret destination' }).where(eq(orgs.id, otherOrgId))
    const res = await t.request('POST', `/artifacts/${doc}/duplicate`, { orgId: otherOrgId }, owner)
    expect(res.status).toBe(201)
    const copy = (await res.json()) as { id: string; orgId: string }
    expect(copy.orgId).toBe(otherOrgId)

    const dest = await rowsOf(t, otherOrgId)
    expect(dest).toHaveLength(1)
    expect(dest[0]).toMatchObject({ action: 'artifact.duplicate', targetId: copy.id, artifactId: copy.id })
    expect(dest[0]?.detail).toMatchObject({ fromArtifactId: doc })

    const source = await rowsOf(t, orgId)
    expect(source).toHaveLength(1)
    expect(source[0]).toMatchObject({
      action: 'artifact.copied_out',
      targetId: doc,
      artifactId: doc,
      actorUserId: owner,
    })
    expect(source[0]?.detail).toEqual({ version: expect.any(Number) })
    // 元の組織の行のどこにも、先の組織の ID・名前と写しの ID が無い。
    const text = JSON.stringify(source)
    for (const secret of [otherOrgId, 'Secret destination', copy.id]) expect(text).not.toContain(secret)
  })

  test('a guest copies a shared item into their own organization', async () => {
    const t = await routeFixture()
    const guest = t.cast.guestViewer
    await seedMember(t.db, t.cast.otherOrgId, guest)
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, guest)
    expect(res.status).toBe(201)
    expect((await rowsOf(t, t.cast.orgId)).map((r) => r.action)).toEqual(['artifact.copied_out'])
    expect((await rowsOf(t, t.cast.otherOrgId)).map((r) => r.action)).toEqual(['artifact.duplicate'])
  })

  test('a copy inside the same organization keeps one row; a refused copy leaves none', async () => {
    const t = await routeFixture()
    const { doc, orgId, otherOrgId, owner } = t.cast
    const same = await t.request('POST', `/artifacts/${doc}/duplicate`, { orgId }, owner)
    expect(same.status).toBe(201)
    expect((await rowsOf(t, orgId)).map((r) => r.action)).toEqual(['artifact.duplicate'])

    // owner は otherOrg のメンバーではない: 作れないので断られ（組織ごと見えない 404）、どちらにも行が増えない。
    const refused = await t.request('POST', `/artifacts/${doc}/duplicate`, { orgId: otherOrgId }, owner)
    expect(refused.status).toBe(404)
    expect(await rowsOf(t, orgId)).toHaveLength(1)
    expect(await rowsOf(t, otherOrgId)).toHaveLength(0)
  })
})
