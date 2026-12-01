// fix 3: ごみ箱の30日後の削除は、1回の定期実行で、外へ出す要求の予算に収まるだけ消す（前は1回6件の固定で、
// 1日に7件以上入ると積み残しが増え続けた）。消す期限を PURGE_OVERDUE_DAYS より過ぎたものが残れば、その回は失敗。
// 本物の runTrashPurge を、生の D1 の代わり（api-key-kit の makeD1。本物の移行を当てた SQLite）で動かし、
// D1・R2・部屋への呼び出しを、本番と同じ数え方で数える。時刻は固定（時計に頼らない）。
import { describe, expect, test } from 'bun:test'
import { eq, inArray } from 'drizzle-orm'
import { artifacts } from '../db/schema'
import { seedArtifact, seedCast } from '../db/seed'
import { PURGE_OVERDUE_DAYS, PURGE_SUBREQUEST_BUDGET, TRASH_RETENTION_MS } from '../lib/trash'
import { makeD1 } from '../test/api-key-kit'
import { makeR2 } from '../test/harness'
import { runTrashPurge, trashPurgeFailure } from './trash-purge'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 25, 3)
/** Workers の無料の枠の、1回の呼び出しで外へ出せる要求の数。 */
const FREE_PLAN_SUBREQUESTS = 50

async function setup(count: number, daysPastDue: number) {
  const d1 = makeD1()
  const cast = await seedCast(d1.db, { now: NOW })
  const bucket = makeR2()
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const id = await seedArtifact(d1.db, {
      orgId: cast.orgId,
      ownerId: cast.owner,
      deletedAt: NOW - TRASH_RETENTION_MS - daysPastDue * DAY - i,
      deletedBy: cast.owner,
    })
    ids.push(id)
    // 部屋の修復が退避した記録も1つずつ（消す処理が R2 を読んで消す）。
    await bucket.put(`room-quarantine/${id}/1-0.bin`, new Uint8Array([1]))
  }
  const env = { DB: d1.binding, FILES: bucket as unknown as R2Bucket, ROOM: {} } as never
  const notified: string[] = []
  const notify = async (_env: unknown, id: string) => {
    notified.push(id)
    return { delivered: true }
  }
  const left = async () =>
    (await d1.db.select({ id: artifacts.id }).from(artifacts).where(inArray(artifacts.id, ids))).length
  return { d1, cast, bucket, env, ids, notify, notified, left }
}

describe('trash purge: as many as the subrequest budget allows (fix 3)', () => {
  test('one run purges more than the old fixed 6 and stays inside the free plan’s 50 subrequests', async () => {
    const t = await setup(12, 1)
    const result = await runTrashPurge(t.env, { now: NOW, notify: t.notify as never })
    expect(result.purged.length).toBeGreaterThan(6)
    expect(result.subrequests).toBeLessThanOrEqual(FREE_PLAN_SUBREQUESTS)
    expect(result.subrequests).toBeLessThanOrEqual(PURGE_SUBREQUEST_BUDGET + 1) // + 冪等キーの掃除
    expect(result.failed).toEqual([])
    expect(result.remaining).toBe(true)
    expect(await t.left()).toBe(12 - result.purged.length)
    // 古い順に消している。
    expect(result.purged).toEqual(t.ids.slice().reverse().slice(0, result.purged.length))
  })

  test('with a larger budget, one run keeps reading and purges the whole backlog', async () => {
    const t = await setup(12, 1)
    const result = await runTrashPurge(t.env, { now: NOW, notify: t.notify as never, budget: 400 })
    expect(result.purged.length).toBe(12)
    expect(result.remaining).toBe(false)
    expect(result.overdue).toBe(0)
    expect(await t.left()).toBe(0)
    expect(trashPurgeFailure(result)).toBeNull()
  })

  test(`a backlog more than ${PURGE_OVERDUE_DAYS} days past due makes the run fail; the times of the rows are not changed`, async () => {
    const t = await setup(12, PURGE_OVERDUE_DAYS + 1)
    const before = await t.d1.db.select({ id: artifacts.id, deletedAt: artifacts.deletedAt }).from(artifacts)
    const result = await runTrashPurge(t.env, { now: NOW, notify: t.notify as never })
    expect(result.failed).toEqual([])
    expect(result.overdue).toBe(12 - result.purged.length)
    expect(result.overdue).toBeGreaterThan(0)
    expect(trashPurgeFailure(result)).toContain(`overdue by more than ${PURGE_OVERDUE_DAYS} days`)
    // 残った行の時刻は、そのまま（印も付けない）。
    const after = await t.d1.db.select({ id: artifacts.id, deletedAt: artifacts.deletedAt }).from(artifacts)
    for (const row of after) expect(row.deletedAt).toBe(before.find((b) => b.id === row.id)?.deletedAt ?? null)
  })

  test('a backlog that is due but not yet overdue is carried to the next run without failing it', async () => {
    const t = await setup(12, PURGE_OVERDUE_DAYS - 1)
    const result = await runTrashPurge(t.env, { now: NOW, notify: t.notify as never })
    expect(result.remaining).toBe(true)
    expect(result.overdue).toBe(0)
    expect(trashPurgeFailure(result)).toBeNull()
  })

  test('items that fail are not picked again in the same run, and the run stops after failures in a row', async () => {
    const t = await setup(5, 1)
    const result = await runTrashPurge(t.env, {
      now: NOW,
      notify: (async () => ({ delivered: false })) as never,
      budget: 400,
    })
    expect(result.failed.length).toBe(3)
    expect(new Set(result.failed).size).toBe(3)
    expect(result.purged).toEqual([])
    expect(trashPurgeFailure(result)).not.toBeNull()
    expect(await t.left()).toBe(5)
    expect(
      (
        await t.d1.db
          .select()
          .from(artifacts)
          .where(eq(artifacts.id, result.failed[0] ?? ''))
      ).length,
    ).toBe(1)
  })
})
