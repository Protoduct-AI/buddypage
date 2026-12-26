// 共有のプロジェクトの上限を確かめ直す（T3b。SPEC_projects v08 の 5.5）。毎時（課金の突き合わせ billing-sync の後に並べる）。
// 共有のプロジェクトがある組織を、1つずつ lib/limits の `recheckSharedProjects` に通す（印を書くのは、そこだけ）。
// 差し込みが無ければ（OSS 版）、何もしない（OSS 版の共有は止まらない）。書き込み止めの間も何もしない。
// 止まったプロジェクトの中の部屋へは `access-changed` を送る（多いときは送らずに、部屋の 30 秒の聞き直しに任せる）。
// 1回に確かめるのは `PROJECTS_SHARING_MAX_ORGS` まで。組織は org_id の順に、前の回の続き（KV `SESSIONS` の
// `PROJECTS_SHARING_CURSOR_KEY` に残した最後の org_id の次）から読み、末尾に着いたら頭へ回る。数が上限を越えても、
// ceil(数 / 上限) 回のうちに全部の組織を1回ずつ確かめる。表の列は足さない（D1 の表に印の置き場が無いため。監査の記録は
// 足すだけの表なので、毎時の印を積まない）。KV が読めない・書けないときは、頭から読む（前の作りと同じ。止めない）。
// 切り替え `PROJECTS_MODE` が `on` でない間は、何もしない（SPEC_projects 10章。上限の確かめと、止める・戻すは、off の間は
// 動かさない）。印も読まず、進めず、知らせもしない。

import { type SQL, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { recheckSharedProjects } from '../lib/limits'
import { projectsMode } from '../lib/projects'
import { notifyProjectRooms } from '../lib/project-rooms'
import { notifyRoom } from '../room/notify'
import { type LimitsSlot, limitsSlot } from '../slots'
import type { Bindings } from '../types'
import { CRON, type CronJob } from './types'

/** 1回に確かめる組織の数の上限（残りは次の回に。前の回の続きから、org_id の順に回す。仮）。 */
export const PROJECTS_SHARING_MAX_ORGS = 500
/** 前の回に最後に確かめた組織の ID を置く KV の鍵（`SESSIONS` の中。セッションの鍵とは頭が違う）。 */
export const PROJECTS_SHARING_CURSOR_KEY = 'cron:projects-sharing:cursor'

type SharingEnv = Pick<Bindings, 'ROOM' | 'DB' | 'PROJECTS_MODE'> & {
  readonly SESSIONS?: Pick<KVNamespace, 'get' | 'put'>
}

/** 共有のプロジェクトがある組織のうち `where` に合うものを、org_id の順に `limit` まで。 */
function sharedOrgIds(db: DrizzleD1Database, where: SQL, limit: number) {
  return db.all<{ orgId: string }>(sql`
    SELECT DISTINCT cf."org_id" AS "orgId" FROM "projects" cp INNER JOIN "folders" cf ON cf."id" = cp."folder_id"
    WHERE cf."parent_id" IS NULL AND cp."shared_at" IS NOT NULL AND ${where}
    ORDER BY cf."org_id" LIMIT ${limit}`)
}

/**
 * この回に確かめる組織（多くて `max`）と、次の回の印。前の回の印の次から読み、足りなければ頭から印までを足す（回す）。
 * 全部が入りきったら、印は空にする（次の回も頭から全部）。
 */
export async function pickProjectsSharingOrgs(
  db: DrizzleD1Database,
  cursor: string,
  max: number = PROJECTS_SHARING_MAX_ORGS,
): Promise<{ orgIds: string[]; next: string }> {
  const tail = await sharedOrgIds(db, cursor === '' ? sql`1` : sql`cf."org_id" > ${cursor}`, max)
  const head =
    cursor === '' || tail.length >= max ? [] : await sharedOrgIds(db, sql`cf."org_id" <= ${cursor}`, max - tail.length)
  const orgIds = [...tail, ...head].map((r) => r.orgId)
  return { orgIds, next: orgIds.length < max ? '' : (orgIds[orgIds.length - 1] as string) }
}

async function readCursor(env: SharingEnv): Promise<string> {
  try {
    return (await env.SESSIONS?.get(PROJECTS_SHARING_CURSOR_KEY)) ?? ''
  } catch (err) {
    console.error('projects-sharing: cursor read failed:', err instanceof Error ? err.name : typeof err)
    return ''
  }
}

async function writeCursor(env: SharingEnv, next: string): Promise<void> {
  try {
    await env.SESSIONS?.put(PROJECTS_SHARING_CURSOR_KEY, next)
  } catch (err) {
    console.error('projects-sharing: cursor write failed:', err instanceof Error ? err.name : typeof err)
  }
}

/** 1回分（テストが直に呼ぶ）。切り替えが `on` でないか、差し込みが無ければ何もしない。組織ごとの失敗は数えて、最後に投げる（次の回にやり直す）。 */
export async function runProjectsSharing(
  env: SharingEnv,
  db: DrizzleD1Database,
  now: () => number,
  slot: LimitsSlot | null,
  notify: typeof notifyRoom = notifyRoom,
  maxOrgs: number = PROJECTS_SHARING_MAX_ORGS,
): Promise<{ orgs: number; paused: number; resumed: number }> {
  const done = { orgs: 0, paused: 0, resumed: 0 }
  if (projectsMode(env) !== 'on' || !slot) return done
  const cursor = await readCursor(env)
  const { orgIds, next } = await pickProjectsSharingOrgs(db, cursor, maxOrgs)
  // 印は、確かめる前に進める（1つの組織で毎回つまずいても、ほかの組織が待たされないように。失敗した組織は、一回りした後の
  // 回で、もう一度確かめる）。
  if (next !== cursor) await writeCursor(env, next)
  let failed = 0
  for (const orgId of orgIds) {
    try {
      const result = await recheckSharedProjects(env, db, orgId, now(), slot)
      done.orgs++
      if (result.status !== 'done') continue
      done.paused += result.paused.length
      done.resumed += result.resumed.length
      if (result.paused.length > 0) await notifyProjectRooms(env, db, result.paused, notify)
    } catch (err) {
      failed++
      console.error('projects-sharing: an organization failed:', err instanceof Error ? err.name : typeof err)
    }
  }
  if (failed > 0) throw new Error(`projects-sharing: ${failed} organizations failed`)
  return done
}

export const projectsSharing: CronJob = {
  name: 'projects-sharing',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    if (projectsMode(env) !== 'on') return
    await runProjectsSharing(env, primaryDb(env.DB), Date.now, limitsSlot())
  },
}
