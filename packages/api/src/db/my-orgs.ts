// 自分の組織（メンバー以上）と、既定の組織（TK-1b。SPEC v08 2f 章 F6 の 6）。
//
// 既定の組織を決める関数は、ここの `defaultOrgFor` の1つだけ。作る経路（`routes/artifacts.ts` の `defaultOrgIdIn`）も、
// 組織の経路（`routes/org.ts` の `pickOrgId`）も、`GET /api/me` の「今の組織」の決まらないときも、これを呼ぶ。
// 前は2つの関数で選び方が違い、チームの組織を見ているのに、言わずに作ると本人の組織に入る取り違えがありえた
// （TK-0 の危ない所2）。画面は、作るときに必ず `orgId` を送る（ここは、言わなかった要求の既定）。
//
// 決め方（順に）: セルフホストの組織 → 本人の組織（personal）→ メンバー以上の組織がちょうど1つなら、そこ → 決めない（null）。
// ゲストとしてだけ居る組織・外された組織・消した組織は、選ばない。ここは権限の判定ではない（決めた組織に対して、authz が判定する）。
//
// 「最後に開いた組織」（users.preferences の currentOrgId）は、ここでは見ない。エージェントの言わない作る先が、画面の
// 見えない状態で変わらないようにするため（仮の決め。申し送り 30）。
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { orgMembers, orgs } from './schema'

/** 一度に返す組織の数の上限（`GET /api/orgs`・`GET /api/me`）。 */
export const MAX_LISTED_ORGS = 200

/** 自分が入っている組織の一覧（メンバー以上。消した組織は、所属を外してあるので出ない。念のため列も見る）。 */
export function listMyOrgs(db: DrizzleD1Database, userId: string, limit = MAX_LISTED_ORGS) {
  return (
    db
      .select({
        id: orgs.id,
        name: orgs.name,
        kind: orgs.kind,
        role: orgMembers.role,
        personalOwnerId: orgs.personalOwnerId,
        createdAt: orgs.createdAt,
      })
      .from(orgMembers)
      .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
      .where(
        and(
          eq(orgMembers.userId, userId),
          isNull(orgMembers.removedAt),
          isNull(orgs.deletedAt),
          sql`${orgMembers.role} IN ('member', 'admin', 'owner')`,
        ),
      )
      // 既定の組織の選び方と同じ順: セルフホスト、本人の組織、ほか（古い順）。
      .orderBy(
        sql`CASE WHEN ${orgs.kind} = 'instance' THEN 0
          WHEN ${orgs.kind} = 'personal' AND ${orgs.personalOwnerId} = ${userId} THEN 1 ELSE 2 END`,
        asc(orgs.createdAt),
        asc(orgs.id),
      )
      .limit(limit)
  )
}

/** 既定の組織を、並んだ自分の組織（`listMyOrgs` の順）から選ぶ。決まらなければ null。 */
export function chooseDefaultOrg(
  rows: readonly { id: string; kind: string; personalOwnerId: string | null }[],
  userId: string,
): string | null {
  const instance = rows.find((r) => r.kind === 'instance')
  if (instance) return instance.id
  const own = rows.find((r) => r.kind === 'personal' && r.personalOwnerId === userId)
  if (own) return own.id
  return rows.length === 1 ? (rows[0]?.id ?? null) : null
}

/** 既定の組織（上の決め方）。決まらなければ null。 */
export async function defaultOrgFor(db: DrizzleD1Database, userId: string): Promise<string | null> {
  // 2つ目の「ほか」があるかを見るため、頭の3行まで読めば足りる（セルフホスト・本人の組織は頭に並ぶ）。
  return chooseDefaultOrg(await listMyOrgs(db, userId, 3), userId)
}
