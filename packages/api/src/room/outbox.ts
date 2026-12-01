// 部屋への知らせの、定期のやり直し（SPEC 6.2「知らせが欠けたとき」、9.4）。
//
// notify.ts が、その場で3回送っても届かなかった知らせを `room_outbox` に入れる。ここは、時刻の来た行を
// 1回ずつ送り直す。届いたら行を消す。届かなければ、間を倍にして（1時間まで）次の時刻を書く。
// 何度やっても届かない行は、`OUTBOX_MAX_ATTEMPTS` で諦めて消す（部屋は30秒ごとの聞き直しで追いつくので、
// 古い知らせを持ち続けても得が無い）。記録には、種類と回数だけを出す。
//
// 定期実行（cron/room-outbox-retry.ts）から呼ぶ。cron/ は T1-4b の持ち物ではないので、つなぐ1行は
// 「頼みたい変更」として報告に書いた。

import { and, asc, eq, lte } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { roomOutbox } from '../db/schema'
import type { Bindings } from '../types'
import { type RoomNotice, failureMark, isRoomNotice, outboxDelayMs, sendNoticeOnce } from './notify'

/** 1回の定期実行で送り直す行の数。 */
export const OUTBOX_BATCH = 50
/** 送った回数がこれに達したら、諦めて消す（その場の3回を含む）。 */
export const OUTBOX_MAX_ATTEMPTS = 20

export interface OutboxReport {
  delivered: number
  retried: number
  dropped: number
}

export async function retryRoomOutbox(
  env: Pick<Bindings, 'ROOM' | 'DB'>,
  options: { db?: DrizzleD1Database; now?: number } = {},
): Promise<OutboxReport> {
  const db = options.db ?? primaryDb(env.DB)
  const now = options.now ?? Date.now()
  const report: OutboxReport = { delivered: 0, retried: 0, dropped: 0 }
  const due = await db
    .select()
    .from(roomOutbox)
    .where(lte(roomOutbox.nextAttemptAt, now))
    .orderBy(asc(roomOutbox.nextAttemptAt))
    .limit(OUTBOX_BATCH)
  for (const row of due) {
    const notice: unknown =
      row.kind === 'title-changed' ? { kind: row.kind, ...(row.payload as object | null) } : { kind: row.kind }
    if (!isRoomNotice(notice)) {
      // 読めない行は、送っても受け取られない。
      await db.delete(roomOutbox).where(eq(roomOutbox.id, row.id))
      report.dropped++
      continue
    }
    const result = await sendNoticeOnce(env, row.artifactId, notice as RoomNotice)
    const attempts = row.attempts + 1
    // 送っている間に、同じ種類の新しい知らせがこの行にまとめられたら（時刻が書き換わる）、その行は残す。
    const unchanged = and(eq(roomOutbox.id, row.id), eq(roomOutbox.nextAttemptAt, row.nextAttemptAt))
    const permanent = result.status !== undefined && result.status >= 400 && result.status < 500
    if (result.delivered || permanent || attempts >= OUTBOX_MAX_ATTEMPTS) {
      await db.delete(roomOutbox).where(unchanged)
      if (result.delivered) report.delivered++
      else {
        report.dropped++
        console.warn('room notice given up:', row.kind, attempts)
      }
      continue
    }
    await db
      .update(roomOutbox)
      .set({ attempts, nextAttemptAt: now + outboxDelayMs(attempts), lastError: failureMark(result.status) })
      .where(unchanged)
    report.retried++
  }
  return report
}
