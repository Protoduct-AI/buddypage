// 最後に開いた時刻（左のメニューの「最近使ったもの」）。表は `recent_opens`（移行 0021）。
//
// 決まり:
// - 書くのは、人がブラウザーで開いたときだけ（`PUT /api/artifacts/:id/opened`。セッションだけ）。エージェントの読みは数えない。
// - 書く文の中で、もう一度「今も開けるか」を確かめる（判定の後にごみ箱へ入った・共有が外れたものは、書かない）。
// - 開き直しは、同じ行の時刻を進める。ただし前の記録から `RECENT_OPEN_THROTTLE_MS` より短ければ、書かない（読み直しのたびに
//   書き込みを増やさない）。
// - 1人あたりの行は `RECENT_OPENS_KEEP` まで。書く文と同じ batch で、古いものから消す（表が人ごとに伸び続けない）。
// - 見せるときは、一覧（`lib/artifact-list.ts` の `filter: 'recent'`）が、ほかの一覧と同じ権限の条件で絞る。ごみ箱の中のもの・
//   もう開けないものは、行が残っていても出ない（行は、文書を完全に消すと CASCADE で、退会すると最後の取引で消える）。

import { type SQL, and, desc, eq, notInArray, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { recentOpens } from '../db/schema'

/** 1人あたりに覚えておく数（組織をまたいで。メニューに出すのは、今の組織の新しいものから数件）。 */
export const RECENT_OPENS_KEEP = 50
/** 同じものを続けて開いたとき、時刻を進めない間（ミリ秒）。 */
export const RECENT_OPEN_THROTTLE_MS = 10_000

/**
 * 開いた時刻を書く文（2つ。同じ batch に入れる）。`allowed` は、`artifacts` を別名なしで引く条件（今も開けるか）。
 * 1つめ: 無ければ足し、あれば時刻を進める（間引きつき）。2つめ: その人の古い行を、`RECENT_OPENS_KEEP` を越えた分だけ消す。
 * D1 の batch は Drizzle の組み立てしか受けないので、生の `db.run(sql)` ではなく、ピン留めと同じ `insert().select()` で書く。
 */
export function recordOpenStatements(
  db: DrizzleD1Database,
  userId: string,
  artifactId: string,
  now: number,
  allowed: SQL,
) {
  // SELECT に WHERE があるので、`ON CONFLICT` を SELECT の続きと読み違えない（SQLite の INSERT … SELECT の決まり）。
  // 列の並びは表の定義の順（user_id, artifact_id, opened_at）。
  const upsert = db
    .insert(recentOpens)
    .select(sql`SELECT ${userId}, ${artifactId}, ${now} WHERE ${allowed}`)
    .onConflictDoUpdate({
      target: [recentOpens.userId, recentOpens.artifactId],
      set: { openedAt: sql`excluded."opened_at"` },
      setWhere: sql`${recentOpens.openedAt} <= excluded."opened_at" - ${RECENT_OPEN_THROTTLE_MS}`,
    })
  const keep = db
    .select({ artifactId: recentOpens.artifactId })
    .from(recentOpens)
    .where(eq(recentOpens.userId, userId))
    .orderBy(desc(recentOpens.openedAt), desc(recentOpens.artifactId))
    .limit(RECENT_OPENS_KEEP)
  const trim = db
    .delete(recentOpens)
    .where(and(eq(recentOpens.userId, userId), notInArray(recentOpens.artifactId, keep)))
  return [upsert, trim] as const
}

/** 一覧の行ごとの「自分が最後に開いた時刻」（`artifacts` を別名なしで引く文の中で使う）。開いていなければ NULL。 */
export function openedAtSql(userId: string): SQL<number | null> {
  return sql<number | null>`(
    SELECT ro."opened_at" FROM "recent_opens" ro WHERE ro."artifact_id" = "artifacts"."id" AND ro."user_id" = ${userId}
  )`
}
