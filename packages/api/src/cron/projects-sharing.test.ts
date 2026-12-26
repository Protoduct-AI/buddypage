// 毎時の確かめ直し（cron/projects-sharing.ts）: 組織が 1回の上限を越えても、前の回の続きから回して、全部の組織がいずれ
// 確かめられる（レビューの指摘: 毎回 org_id の頭の 500 だけになっていた）。

import { describe, expect, test } from 'bun:test'
import { sql } from 'drizzle-orm'
import { seedArtifact, seedFolder, seedOrg, seedProject, seedUser } from '../db/seed'
import type { LimitsSlot } from '../slots'
import { makeDb, makeKv } from '../test/harness'
import {
  PROJECTS_SHARING_CURSOR_KEY,
  PROJECTS_SHARING_MAX_ORGS,
  pickProjectsSharingOrgs,
  runProjectsSharing,
} from './projects-sharing'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

/** 共有のプロジェクトが1つある組織を `n` 個（org_id の順に並べて返す）。 */
async function seedSharedOrgs(db: ReturnType<typeof makeDb>, n: number): Promise<string[]> {
  const userId = await seedUser(db)
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const orgId = await seedOrg(db, { id: `org-${String(i).padStart(5, '0')}` })
    const folderId = await seedFolder(db, { orgId, createdBy: userId })
    await seedProject(db, {
      folderId,
      sharedBy: userId,
      sharedAt: NOW - 100,
      createdAt: NOW - 100,
      updatedAt: NOW - 100,
    })
    ids.push(orgId)
  }
  return ids.sort()
}

/** 上限の無いプラン。聞かれた組織を覚える。 */
function recordingPlan(seen: string[]): LimitsSlot {
  return {
    forOrg: async ({ orgId }) => {
      seen.push(orgId)
      return { source: 'plan', plan: 'Paid', sharedProjects: null }
    },
  }
}

const quiet = (async () => ({ delivered: true, status: 200 })) as never

describe('projects-sharing: more organizations than one run takes', () => {
  test(`over ${PROJECTS_SHARING_MAX_ORGS}: each run takes the next ones from the cursor; every org is checked within ceil(n / max) runs`, async () => {
    const db = makeDb()
    const total = PROJECTS_SHARING_MAX_ORGS * 2 + 37
    const all = await seedSharedOrgs(db, total)
    const kv = makeKv()
    const env = { SESSIONS: kv, PROJECTS_MODE: 'on' } as never
    const runs = Math.ceil(total / PROJECTS_SHARING_MAX_ORGS)
    const seenByRun: string[][] = []
    for (let r = 0; r < runs; r++) {
      const seen: string[] = []
      const done = await runProjectsSharing(env, db as never, () => NOW + r * HOUR, recordingPlan(seen), quiet)
      expect(done.orgs).toBe(seen.length)
      expect(seen.length).toBeLessThanOrEqual(PROJECTS_SHARING_MAX_ORGS)
      seenByRun.push(seen)
    }
    // 1回目は頭から 500、2回目は続きの 500、3回目は残り 37 と、頭へ回って 463。
    expect(seenByRun[0]).toEqual(all.slice(0, PROJECTS_SHARING_MAX_ORGS))
    expect(seenByRun[1]).toEqual(all.slice(PROJECTS_SHARING_MAX_ORGS, PROJECTS_SHARING_MAX_ORGS * 2))
    expect(new Set(seenByRun.flat())).toEqual(new Set(all))
    // 回った後も、前の回の続きから（同じ 500 に留まらない）。
    const cursor = kv.store.get(PROJECTS_SHARING_CURSOR_KEY) as string
    expect(cursor).toBe(seenByRun[2]?.at(-1) as string)
    const seen: string[] = []
    await runProjectsSharing(env, db as never, () => NOW + runs * HOUR, recordingPlan(seen), quiet)
    expect(seen[0]).toBe(all[all.indexOf(cursor) + 1] as string)
  })

  test('up to the limit: every org every run; the cursor is cleared; a stale cursor only changes where it starts', async () => {
    const db = makeDb()
    const all = await seedSharedOrgs(db, 5)
    expect(await pickProjectsSharingOrgs(db as never, '', 6)).toEqual({ orgIds: all, next: '' })
    // ちょうど上限なら、ほかにもあるかもしれないので、印を残す（次の回は印の次から。頭へ回って全部）。
    expect(await pickProjectsSharingOrgs(db as never, '', 5)).toEqual({ orgIds: all, next: all[4] })
    // 前の回の印が残っていても、全部が入る（印の次から読み、頭へ回る）。印は空に戻す。
    expect(await pickProjectsSharingOrgs(db as never, all[2] as string, 10)).toEqual({
      orgIds: [...all.slice(3), ...all.slice(0, 3)],
      next: '',
    })
    // 上限 2: 3回で 5つを全部（2、2、残り1と頭の1つ）。
    let cursor = ''
    const seen: string[] = []
    for (let r = 0; r < 3; r++) {
      const pick = await pickProjectsSharingOrgs(db as never, cursor, 2)
      expect(pick.orgIds.length).toBe(2)
      seen.push(...pick.orgIds)
      cursor = pick.next
    }
    expect(new Set(seen)).toEqual(new Set(all))
  })

  test('no KV binding or a broken KV: starts from the head (does not stop)', async () => {
    const db = makeDb()
    const all = await seedSharedOrgs(db, 3)
    const seen: string[] = []
    const broken = {
      get: async () => {
        throw new Error('kv down')
      },
      put: async () => {
        throw new Error('kv down')
      },
    }
    const done = await runProjectsSharing(
      { SESSIONS: broken, PROJECTS_MODE: 'on' } as never,
      db as never,
      () => NOW,
      recordingPlan(seen),
      quiet,
      2,
    )
    expect(done.orgs).toBe(2)
    expect(seen).toEqual(all.slice(0, 2))
    const none: string[] = []
    await runProjectsSharing({ PROJECTS_MODE: 'on' } as never, db as never, () => NOW, recordingPlan(none), quiet, 2)
    expect(none).toEqual(all.slice(0, 2))
  })
})

// 切り替え `PROJECTS_MODE` が off の間は、上限の確かめも、止める・戻すも動かさない（SPEC_projects 10章。レビューの指摘:
// 毎時の定期実行が、off の間もプロジェクトを止めて・戻していた）。
describe('projects-sharing: does nothing while the projects switch is off', () => {
  /** 共有のプロジェクトが2つ（2つ目に項目が1つ）ある組織。2つ目は `pausedAt` で止めておける。 */
  async function seedTwoShared(db: ReturnType<typeof makeDb>, pausedAt: number | null) {
    const userId = await seedUser(db)
    const orgId = await seedOrg(db, { id: 'org-off' })
    const first = await seedFolder(db, { orgId, createdBy: userId })
    const second = await seedFolder(db, { orgId, createdBy: userId })
    await seedProject(db, {
      folderId: first,
      sharedBy: userId,
      sharedAt: NOW - 200,
      createdAt: NOW - 200,
      updatedAt: NOW - 200,
    })
    await seedProject(db, {
      folderId: second,
      sharedBy: userId,
      sharedAt: NOW - 100,
      pausedAt,
      createdAt: NOW - 100,
      updatedAt: NOW - 100,
    })
    await seedArtifact(db, { orgId, ownerId: userId, folderId: second })
    return { orgId, second }
  }
  const plan = (sharedProjects: number | null): LimitsSlot => ({
    forOrg: async () => ({ source: 'plan', plan: 'Free', sharedProjects }),
  })
  const pausedAtOf = async (db: ReturnType<typeof makeDb>, id: string) =>
    (await db.all<{ p: number | null }>(sql`SELECT "paused_at" AS "p" FROM "projects" WHERE "folder_id" = ${id}`))[0]
      ?.p ?? null
  const count = async (db: ReturnType<typeof makeDb>, table: string) =>
    (await db.all<{ n: number }>(sql`SELECT count(*) AS "n" FROM ${sql.identifier(table)}`))[0]?.n ?? 0
  const recordingNotify = (calls: string[]) =>
    (async (_env: unknown, id: string) => {
      calls.push(id)
      return { delivered: true, status: 200 }
    }) as never

  test('shared while on, then off and the plan goes down: not paused, no notices, the cursor stays; on again pauses', async () => {
    const db = makeDb()
    const { second } = await seedTwoShared(db, null)
    const kv = makeKv()
    kv.store.set(PROJECTS_SHARING_CURSOR_KEY, 'org-a')
    const calls: string[] = []
    const notices = await count(db, 'notifications')
    const audits = await count(db, 'audit_log')
    for (const mode of [undefined, 'off', 'OFF', ' no ']) {
      const done = await runProjectsSharing(
        { SESSIONS: kv, PROJECTS_MODE: mode } as never,
        db as never,
        () => NOW,
        plan(1),
        recordingNotify(calls),
        1,
      )
      expect(done).toEqual({ orgs: 0, paused: 0, resumed: 0 })
    }
    expect(await pausedAtOf(db, second)).toBeNull()
    expect(calls).toEqual([])
    expect(await count(db, 'notifications')).toBe(notices)
    expect(await count(db, 'audit_log')).toBe(audits)
    expect(kv.store.get(PROJECTS_SHARING_CURSOR_KEY)).toBe('org-a')

    // 戻すと、同じ材料で止める（上の確かめが、材料の不足で通ったのではないこと）。
    const done = await runProjectsSharing(
      { SESSIONS: kv, PROJECTS_MODE: 'on' } as never,
      db as never,
      () => NOW,
      plan(1),
      recordingNotify(calls),
      1,
    )
    expect(done.paused).toBe(1)
    expect(await pausedAtOf(db, second)).toBe(NOW)
    expect(calls.length).toBe(1)
    expect(kv.store.get(PROJECTS_SHARING_CURSOR_KEY)).toBe('org-off')
  })

  test('paused, then off and the plan goes up: not resumed while off; on again resumes', async () => {
    const db = makeDb()
    const { second } = await seedTwoShared(db, NOW - 50)
    const kv = makeKv()
    const notices = await count(db, 'notifications')
    const done = await runProjectsSharing(
      { SESSIONS: kv, PROJECTS_MODE: 'off' } as never,
      db as never,
      () => NOW,
      plan(null),
      quiet,
    )
    expect(done).toEqual({ orgs: 0, paused: 0, resumed: 0 })
    expect(await pausedAtOf(db, second)).toBe(NOW - 50)
    expect(await count(db, 'notifications')).toBe(notices)
    expect(kv.store.has(PROJECTS_SHARING_CURSOR_KEY)).toBe(false)

    const on = await runProjectsSharing(
      { SESSIONS: kv, PROJECTS_MODE: 'on' } as never,
      db as never,
      () => NOW,
      plan(null),
      quiet,
    )
    expect(on.resumed).toBe(1)
    expect(await pausedAtOf(db, second)).toBeNull()
  })
})
