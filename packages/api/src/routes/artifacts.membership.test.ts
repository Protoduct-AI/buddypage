// 作成・複製と、所属の変更（T1-3 の `changeMembership`。外す・ゲストに替える）が重なったとき
// （T1-3 の結果の文書の追記4、16.1 の最後の項）。
// - 所属の変更が先: 作成・複製の INSERT は `liveMemberSql(orgId, ownerId)` で0行になり、外された人の持ち物は残らない。
// - 作成・複製が先: できた文書は、所属の変更の「持ち物」に数えられ、移す先が無ければ断られ、あれば移される。
import { describe, expect, test } from 'bun:test'
import { and, eq, inArray } from 'drizzle-orm'
import { actorOf } from '../db/actor'
import { artifacts, auditLog, idempotencyKeys } from '../db/schema'
import { makeDb } from '../test/harness'
import { changeMembership } from '../test/membership-audit'
import { routeFixture, session } from './artifacts.fixture.test'

type Fixture = Awaited<ReturnType<typeof routeFixture>>
type Change = 'remove' | 'guest'

const isArtifactInsert = (stmt: unknown) =>
  /^insert into "artifacts"/i.test((stmt as { toSQL?: () => { sql: string } }).toSQL?.().sql ?? '')

/** 次の「文書・ボードを作る INSERT」の batch の直前に、所属の変更を1回だけ割り込ませる。 */
function interleaveBeforeInsert(t: Fixture, run: () => Promise<unknown>) {
  const original = t.db.batch.bind(t.db)
  let armed = true
  const fired = { count: 0 }
  t.db.batch = (async (stmts: unknown[]) => {
    if (armed && stmts.some(isArtifactInsert)) {
      armed = false
      fired.count++
      await run()
    }
    return original(stmts as never)
  }) as typeof t.db.batch
  return fired
}

const changeOf = (t: Fixture, userId: string, change: Change, transferTo: string | null) =>
  changeMembership(t.db, {
    orgId: t.cast.orgId,
    userId,
    change,
    transferTo,
    actor: actorOf(session(t.cast.admin)),
  })

const owned = (t: Fixture, userId: string) =>
  t.db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, t.cast.orgId), eq(artifacts.ownerId, userId)))

describe('membership change lands between authorization and the INSERT', () => {
  for (const change of ['remove', 'guest'] as const) {
    for (const operation of ['create', 'duplicate'] as const) {
      test(`${change} before ${operation}: no row, no audit, key released`, async () => {
        const t = await routeFixture(makeDb())
        const who = t.cast.viewer
        const path = operation === 'create' ? '/artifacts' : `/artifacts/${t.cast.doc}/duplicate`
        const body = operation === 'create' ? { kind: 'doc', orgId: t.cast.orgId } : { orgId: t.cast.orgId }
        const headers = { 'Idempotency-Key': `race-${change}-${operation}` }
        const membership = { result: undefined as unknown }
        const fired = interleaveBeforeInsert(t, async () => {
          membership.result = await changeOf(t, who, change, null)
        })

        const res = await t.request('POST', path, body, who, headers)
        expect(fired.count).toBe(1)
        expect(membership.result).toMatchObject({ ok: true, moved: 0 })
        // 外された人には、組織ごと見えない（404）。ゲストには、作れない（403）。
        expect(res.status).toBe(change === 'remove' ? 404 : 403)

        expect(await owned(t, who)).toEqual([])
        expect(
          await t.db
            .select({ id: auditLog.id })
            .from(auditLog)
            .where(
              and(eq(auditLog.actorUserId, who), inArray(auditLog.action, ['artifact.create', 'artifact.duplicate'])),
            ),
        ).toEqual([])
        // 断った結果は覚えない（同じキーで送り直しても、前の 201 は出ない）。
        expect(await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.userId, who))).toEqual([])
        const again = await t.request('POST', path, body, who, headers)
        expect(again.status).toBe(res.status)
        expect(await owned(t, who)).toEqual([])
      })
    }
  }
})

describe('creation and duplication commit first, then the membership change', () => {
  for (const change of ['remove', 'guest'] as const) {
    test(`${change}: the new items count as owned, block without a recipient and move with one`, async () => {
      const t = await routeFixture(makeDb())
      const who = t.cast.viewer
      const created = await t.request('POST', '/artifacts', { kind: 'doc', orgId: t.cast.orgId }, who)
      expect(created.status).toBe(201)
      const copied = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, { orgId: t.cast.orgId }, who)
      expect(copied.status).toBe(201)
      const ids = [(await created.json()).id, (await copied.json()).id].sort()

      expect(await changeOf(t, who, change, null)).toMatchObject({ ok: false, block: 'has_artifacts', owned: 2 })
      expect((await owned(t, who)).map((r) => r.id).sort()).toEqual(ids)

      const moved = await changeOf(t, who, change, t.cast.owner)
      expect(moved).toMatchObject({ ok: true, moved: 2 })
      expect([...(moved as { movedArtifactIds: string[] }).movedArtifactIds].sort()).toEqual(ids)
      expect(await owned(t, who)).toEqual([])
      expect((await owned(t, t.cast.owner)).map((r) => r.id)).toEqual(expect.arrayContaining(ids))

      // 移した後: 前の持ち主は、作った物を一覧でも1件でも見られない。新しい持ち主には見える。
      const listed = (await (await t.request('GET', '/artifacts', undefined, who)).json()).items.map(
        (i: { id: string }) => i.id,
      )
      for (const id of ids) {
        expect(listed).not.toContain(id)
        expect((await t.request('GET', `/artifacts/${id}`, undefined, who)).status).toBe(404)
        expect(await (await t.request('GET', `/artifacts/${id}`, undefined, t.cast.owner)).json()).toMatchObject({
          id,
          role: 'owner',
        })
      }
    })
  }
})
