// 段1の文書を変えられなかった（変えた結果が上限を越える）ことを、組織の管理者に知らせ、監査に残す
// （SPEC v05 3章「形を変える決まり」の 4: 変えない。読むだけで開き、記録と、管理者に分かる知らせを出す）。
//
// 知らせの形は、壊れた記録のとき（room/repair.ts の `reportDamage`）と同じにする: 監査 `room.damaged`（理由つき）と、
// 管理者（admin・owner）への通知 `room.damaged`（スライドの移し替えは、デッキの持ち主にも）。管理者の画面の今の作りで、そのまま見える。中身は入れない（数だけ）。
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
  /** 理由の名前（書かなければ `convert_over_limit`）。スライドの移し替え（TJ-10）は `slides_convert_failed`。 */
  reason?: string
  /** スライドの移し替えで、通らなかった訳（`SlidesConvertCause` か `snapshot`・`refused`）。中身は入れない。 */
  cause?: string
  /** 合わなかったスライドの並びの番号（1から。多ければ先頭の 20 だけ）。 */
  slides?: number[]
  /** 移し替えようとした型のスライドの数。 */
  count?: number
}

export const CONVERT_BLOCKED_REASON = 'convert_over_limit'
/** スライドを HTML へ移し替えられなかった（TJ-10）。 */
export const SLIDES_CONVERT_FAILED_REASON = 'slides_convert_failed'

export async function reportConversionBlocked(
  db: DrizzleD1Database,
  artifactId: string,
  info: ConversionBlocked,
  now: number,
): Promise<void> {
  const [artifact] = await db
    .select({ orgId: artifacts.orgId, ownerId: artifacts.ownerId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!artifact) return
  const members = await db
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
    detail: {
      reason: info.reason ?? CONVERT_BLOCKED_REASON,
      rev: info.rev,
      structs: info.structs,
      bytes: info.bytes,
      ...(info.cause !== undefined ? { cause: info.cause } : {}),
      ...(info.slides !== undefined ? { slides: info.slides.slice(0, 20) } : {}),
      ...(info.count !== undefined ? { count: info.count } : {}),
    },
    createdAt: now,
  })
  // スライドの移し替え（TJ-10。5.5-6）は、デッキの持ち主にも知らせる（管理者でなくても。直す・頼むのは持ち主）。
  // 段1の文書（T2a-2）は今までどおり管理者だけ。
  const admins = members.map((m) => m.userId)
  if (info.reason === SLIDES_CONVERT_FAILED_REASON && artifact.ownerId && !admins.includes(artifact.ownerId))
    admins.push(artifact.ownerId)
  if (admins.length === 0) {
    await audit
    return
  }
  const notes = db.insert(notifications).values(
    admins.map((userId) => ({
      id: crypto.randomUUID(),
      recipientId: userId,
      type: 'room.damaged',
      artifactId,
      createdAt: now,
    })),
  )
  await db.batch([audit, notes])
}

/** スライドを HTML へ移し替えた（TJ-10。SPEC_slides_ext_v03 5.5-5）。監査に残す（後から「移す前の版」を探せる）。中身は入れない。 */
export interface SlidesConverted {
  /** 移す前の中身を写した版の番号（保存が空で、写す物が無かったときは null）。 */
  versionNo: number | null
  /** 移す前の改訂番号。 */
  fromRev: number
  /** 移した後の改訂番号。 */
  rev: number
  /** HTML にした生きたスライドの数。 */
  converted: number
  /** 型の印を外した消したスライドの数。 */
  deleted: number
}

export const SLIDES_CONVERTED_ACTION = 'slides.converted'

/** 監査に1行（`slides.converted`）。知らせは出さない（変えたのは見た目の持ち方だけ。中身の文字は同じ）。失敗したら例外。 */
export async function reportSlidesConverted(
  db: DrizzleD1Database,
  artifactId: string,
  info: SlidesConverted,
  now: number,
): Promise<void> {
  const [artifact] = await db
    .select({ orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!artifact) return
  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: artifact.orgId,
    ...SYSTEM_ACTOR,
    action: SLIDES_CONVERTED_ACTION,
    targetType: 'artifact',
    targetId: artifactId,
    artifactId,
    detail: {
      versionNo: info.versionNo,
      fromRev: info.fromRev,
      rev: info.rev,
      converted: info.converted,
      deleted: info.deleted,
    },
    createdAt: now,
  })
}
