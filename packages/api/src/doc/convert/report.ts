// 段1の文書を変えられなかった（変えた結果が上限を越える）ことを、組織の管理者に知らせ、監査に残す
// （SPEC v05 3章「形を変える決まり」の 4: 変えない。読むだけで開き、記録と、管理者に分かる知らせを出す）。
//
// 知らせの形は、壊れた記録のとき（room/repair.ts の `reportDamage`）と同じにする: 監査 `room.damaged`（理由つき）と、
// 管理者（admin・owner）への通知 `room.damaged`。管理者の画面の今の作りで、そのまま見える。中身は入れない（数だけ）。
// 失敗したら例外（呼んだ側は、印を残して、次に読み込んだときにもう一度出す）。

import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { SYSTEM_ACTOR } from '../../db/actor'
import { artifacts, auditLog, notifications, orgMembers } from '../../db/schema'

export interface ConversionBlocked {
  /** 変えようとしたときの改訂番号。 */
  rev: number
  /** 変えた後の構造の数（見積もり）。 */
  structs: number
  /** 変えた後の保存の大きさ（見積もり。バイト）。 */
  bytes: number
}

export const CONVERT_BLOCKED_REASON = 'convert_over_limit'

export async function reportConversionBlocked(
  db: DrizzleD1Database,
  artifactId: string,
  info: ConversionBlocked,
  now: number,
): Promise<void> {
  const [artifact] = await db
    .select({ orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!artifact) return
  const admins = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.orgId, artifact.orgId),
        inArray(orgMembers.role, ['admin', 'owner']),
        isNull(orgMembers.removedAt),
      ),
    )
  const audit = db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...SYSTEM_ACTOR,
    action: 'room.damaged',
    targetType: 'artifact',
    targetId: artifactId,
    artifactId,
    detail: { reason: CONVERT_BLOCKED_REASON, rev: info.rev, structs: info.structs, bytes: info.bytes },
    createdAt: now,
  })
  if (admins.length === 0) {
    await audit
    return
  }
  const notes = db.insert(notifications).values(
    admins.map((a) => ({
      id: crypto.randomUUID(),
      recipientId: a.userId,
      type: 'room.damaged',
      artifactId,
      createdAt: now,
    })),
  )
  await db.batch([audit, notes])
}
