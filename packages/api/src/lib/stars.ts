// スター（自分だけの印。SPEC_projects v03 T1、5.2）。HTTP の経路（routes/artifacts.ts の `/star` と前の名前 `/pin`）と、
// MCP の道具 `set_star` が同じ文を使う（決まりを2つに書かない）。
//
// - 表は前の名前のまま `pins`（データを1行も動かさない。移行に RENAME を書かない決まり。drizzle/README.md）。
// - 付ける・外すは、判定（`artifact.star`）を先に通した後で、同じ判定を SQL でもう一度掛ける（判定と書き込みの間に
//   共有が取り消されても、書かない）。
// - 監査の記録には残さない（中身・権限・共有に関わらないため。SPEC_projects v03 5章「スターは記録しない」）。

import { and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { visibleArtifacts } from '../authz'
import { artifacts, pins as stars } from '../db/schema'
import type { Person } from '../types'

/** スターを付ける（外す）文と、「まだ開ける」の条件。batch に入れて使う。 */
export function starStatements(db: DrizzleD1Database, person: Person, id: string, starred: boolean, now: number) {
  const visible = and(eq(artifacts.id, id), visibleArtifacts(person, now, 'artifact.star').where)
  const allowed = sql`EXISTS (SELECT 1 FROM "artifacts" WHERE ${visible})`
  const change = starred
    ? db.insert(stars).select(sql`SELECT ${person.userId}, ${id}, ${now} WHERE ${allowed}`).onConflictDoNothing()
    : db.delete(stars).where(and(eq(stars.userId, person.userId), eq(stars.artifactId, id), allowed))
  return { change, visible, allowed }
}
