// fix 58: 1つの文書・ボードの R2 の中身が多く、1つ分が1回の予算を越えても、いつかは消し終える。
// 予算に届きそうになったら止め、どこまで消したか（版の番号・添付の ID）を文書の行（purge_progress）に書き、
// 次の回が続きから消す。監査に残すのは、消し始めたこと（started）と終わったこと（done、消した数）だけ。本物の runTrashPurge を、生の D1 の代わり（本物の移行を当てた SQLite）で動かし、
// D1・R2・部屋への呼び出しを本番と同じ数え方で数える。時刻は固定（時計に頼らない）。
import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { artifacts, auditLog, versions } from '../db/schema'
import { seedArtifact, seedAttachment, seedCast, seedVersion } from '../db/seed'
import { contentKey } from '../lib/storage'
import { TRASH_RETENTION_MS } from '../lib/trash'
import { makeD1 } from '../test/api-key-kit'
import { makeR2 } from '../test/harness'
import { runTrashPurge } from './trash-purge'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 25, 3)
const BUDGET = 12
const PAGE = 4

async function setup() {
  const d1 = makeD1()
  const cast = await seedCast(d1.db, { now: NOW })
  const bucket = makeR2()
  const big = await seedArtifact(d1.db, {
    orgId: cast.orgId,
    ownerId: cast.owner,
    deletedAt: NOW - TRASH_RETENTION_MS - DAY,
    deletedBy: cast.owner,
  })
  const live = await seedArtifact(d1.db, { orgId: cast.orgId, ownerId: cast.owner })
  const own: string[] = []
  // 版 21 個（どれも、この文書だけの中身）と、生きている文書と分け合う版 1 個。
  for (let i = 0; i < 21; i++) {
    const { storageKey } = await versionWithObject(d1, bucket, big)
    own.push(storageKey)
  }
  const shared = await versionWithObject(d1, bucket, big)
  await seedVersion(d1.db, { artifactId: live, storageKey: shared.storageKey, contentHash: shared.contentHash })
  // 添付 9 個（版 1 の分）。
  for (let i = 0; i < 9; i++) {
    const { contentHash } = await seedAttachment(d1.db, { artifactId: big, versionNo: 1 })
    await bucket.put(contentKey(contentHash), new Uint8Array([i]))
    own.push(contentKey(contentHash))
  }
  // 部屋の修復が退避した記録 3 つ。
  const quarantine = [0, 1, 2].map((i) => `room-quarantine/${big}/${i}.bin`)
  for (const key of quarantine) await bucket.put(key, new Uint8Array([1]))
  const env = { DB: d1.binding, FILES: bucket as unknown as R2Bucket, ROOM: {} } as never
  const notify = async () => ({ delivered: true })
  const present = async (keys: string[]) =>
    (await Promise.all(keys.map(async (k) => (await bucket.head(k)) !== null))).filter(Boolean).length
  const audits = async () =>
    (
      await d1.db
        .select({ detail: auditLog.detail })
        .from(auditLog)
        .where(and(eq(auditLog.artifactId, big), eq(auditLog.action, 'artifact.purge')))
    ).map((r) => r.detail as Record<string, unknown>)
  return { d1, big, env, notify, own, shared, quarantine, present, audits }
}

async function versionWithObject(d1: ReturnType<typeof makeD1>, bucket: ReturnType<typeof makeR2>, artifactId: string) {
  const versionNo = await seedVersion(d1.db, { artifactId })
  const [stored] = await d1.db
    .select()
    .from(versions)
    .where(and(eq(versions.artifactId, artifactId), eq(versions.versionNo, versionNo)))
  if (!stored) throw new Error('seedVersion did not write the row')
  await bucket.put(stored.storageKey, new Uint8Array([1]))
  return { storageKey: stored.storageKey, contentHash: stored.contentHash }
}

describe('trash purge: one item larger than a run’s budget is finished over several runs (fix 58)', () => {
  test('each run stays inside the budget, records where it stopped, and the next run continues from there', async () => {
    const t = await setup()
    const runs: Awaited<ReturnType<typeof runTrashPurge>>[] = []
    const positions: unknown[] = []
    const row = async () => (await t.d1.db.select().from(artifacts).where(eq(artifacts.id, t.big)))[0]
    for (let i = 0; i < 20 && (await row()); i++) {
      runs.push(await runTrashPurge(t.env, { now: NOW, notify: t.notify as never, budget: BUDGET, pageSize: PAGE }))
      const now = await row()
      if (now) positions.push(now.purgeProgress)
    }
    // 1回では終わらない。どの回も予算（＋冪等キーの掃除の1回）の内。
    expect(runs.length).toBeGreaterThan(1)
    for (const run of runs) expect(run.subrequests).toBeLessThanOrEqual(BUDGET + 1)
    // 途中の回は「途中で止めた」で、失敗ではない。最後の回で消し終える。
    for (const run of runs.slice(0, -1)) {
      expect(run.partial).toEqual([t.big])
      expect(run.failed).toEqual([])
      expect(run.remaining).toBe(true)
    }
    expect(runs.at(-1)?.purged).toEqual([t.big])
    // 中身: この文書だけのものは全部消え、分け合っているものは残る。退避した記録も消える。
    expect(await t.present(t.own)).toBe(0)
    expect(await t.present([t.shared.storageKey])).toBe(1)
    expect(await t.present(t.quarantine)).toBe(0)
    // 続きの位置は文書の行にある（番号と ID と真偽と数だけ。鍵やハッシュは入れない）。前に戻らない。
    expect(positions).toHaveLength(runs.length - 1)
    for (const p of positions) expect(JSON.stringify(p)).not.toMatch(/sha256\/|versions\/|[0-9a-f]{64}/)
    const versionsAfter = positions.map((p) => Number((p as { versionsAfter: number }).versionsAfter))
    expect(versionsAfter).toEqual([...versionsAfter].sort((x, y) => x - y))
    expect(new Set(versionsAfter).size).toBeGreaterThan(1)
    expect(versionsAfter[0]).toBeGreaterThan(0)
    // 監査: 消し始めたこと（1回）と、終わったこと（消した数の合計）だけ。回ごとの途中の記録は無い。
    const audits = await t.audits()
    expect(audits.map((d) => d.stage)).toEqual(['started', 'done'])
    expect(audits[1]).toMatchObject({ stage: 'done', objects: t.own.length, quarantined: t.quarantine.length })
  })

  test('with a budget large enough, the item is purged in one run with no partial record', async () => {
    const t = await setup()
    const run = await runTrashPurge(t.env, { now: NOW, notify: t.notify as never, budget: 400, pageSize: PAGE })
    expect(run.purged).toEqual([t.big])
    expect(run.partial).toEqual([])
    expect((await t.audits()).map((d) => d.stage)).toEqual(['started', 'done'])
    expect(await t.present(t.own)).toBe(0)
  })
})
