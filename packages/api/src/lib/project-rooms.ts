// プロジェクトの中の項目の部屋への知らせ（T3b。SPEC_projects v08 の 6章）。プロジェクトの口（routes/projects.ts）と、
// 毎時の確かめ直し（cron/projects-sharing.ts）の両方が使うので、経路の外に置く（定期の処理が経路を import しない）。

import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { notifyRoom } from '../room/notify'
import type { Bindings } from '../types'

/** 部屋へ `access-changed` を送る項目の数の上限。越えたら送らない（部屋の 30 秒の聞き直しに任せる。仮）。 */
export const PROJECT_ROOM_NOTICE_MAX = 50

/**
 * プロジェクトの中の項目（全部の段。ごみ箱の中は除く）の部屋へ `access-changed` を送る。数が上限を越えたら、送らない
 * （部屋は 30 秒ごとに権限を聞き直す。6章）。失敗は飲む（書いた変更は戻さない）。毎時の定期の処理からも呼ぶ。
 */
export async function notifyProjectRooms(
  env: Pick<Bindings, 'ROOM' | 'DB'>,
  db: DrizzleD1Database,
  projectIds: readonly string[],
  notify: typeof notifyRoom = notifyRoom,
): Promise<{ sent: number; skipped: boolean }> {
  if (projectIds.length === 0) return { sent: 0, skipped: false }
  try {
    const ids = JSON.stringify(projectIds)
    const rows = await db.all<{ id: string }>(sql`
      SELECT na."id" AS "id" FROM "artifacts" na
      WHERE na."deleted_at" IS NULL AND na."folder_id" IN (
        SELECT nf."id" FROM "folders" nf
        WHERE nf."id" IN (SELECT "value" FROM json_each(${ids})) OR nf."project_id" IN (SELECT "value" FROM json_each(${ids}))
      )
      LIMIT ${PROJECT_ROOM_NOTICE_MAX + 1}`)
    if (rows.length > PROJECT_ROOM_NOTICE_MAX) return { sent: 0, skipped: true }
    let sent = 0
    for (const { id } of rows) {
      try {
        await notify(env, id, { kind: 'access-changed' })
        sent++
      } catch (err) {
        console.error('project room notice failed:', err instanceof Error ? err.name : typeof err)
      }
    }
    return { sent, skipped: false }
  } catch (err) {
    console.error('project room notices failed:', err instanceof Error ? err.name : typeof err)
    return { sent: 0, skipped: true }
  }
}
