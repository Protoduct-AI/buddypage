// 添付の下書きの行を足す・引く文（T2a-7 の画像の経路と、TD-1 のファイルの経路が同じ文を使う。決まりを2つに書かない）。
// 決まりそのものは lib/attachments.ts の頭の説明のとおり。ここは文の形だけ。

import type { ArtifactKind, OrgLimits } from '@app/shared'
import { and, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { artifacts, attachments } from '../db/schema'
import { ATTACHMENTS_PER_DOC, hashRangeOf } from './attachments'
import { attachmentRoomSql } from './limits'

/** 文: その文書の下書きの行で、添付の ID に当たるもの（索引（文書, ハッシュ）で引く）。 */
export function draftByRefStmt(db: DrizzleD1Database, artifactId: string, ref: string) {
  const { lo, hi } = hashRangeOf(ref)
  return db
    .select({
      rowId: attachments.id,
      contentHash: attachments.contentHash,
      mediaType: attachments.mediaType,
      sizeBytes: attachments.sizeBytes,
      fileName: attachments.fileName,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.artifactId, artifactId),
        isNull(attachments.versionNo),
        gte(attachments.contentHash, lo),
        lt(attachments.contentHash, hi),
      ),
    )
    .limit(1)
}

export interface DraftRowInput {
  rowId: string
  artifactId: string
  orgId: string
  contentHash: string
  mediaType: string
  sizeBytes: number
  fileName: string | null
  createdBy: string
  now: number
  /** 足してよい文書の種類（画像は文書とスライド、ファイルは文書だけ）。 */
  kinds: readonly ArtifactKind[]
  limits: OrgLimits
}

/**
 * 文: 下書きの行を足す。**ごみ箱・完全に消している最中の文書には足さない**（`deleted_at IS NULL` を同じ文の中で確かめる）。
 * 数の上限（300）と組織の合計（TC-4）も、同じ文の中で数える（X6）。同じ中身の下書きがもうあれば足さない
 * （索引 attachments_draft_hash_unq）。同じ ID（頭の32字）で中身の違う行が、この文書にもうあれば足さない。
 */
export function addDraftStmt(db: DrizzleD1Database, o: DraftRowInput) {
  const { lo, hi } = hashRangeOf(o.contentHash.slice(0, 32))
  return db
    .insert(attachments)
    .select(
      db
        .select({
          id: sql<string>`${o.rowId}`.as('id'),
          artifactId: artifacts.id,
          versionNo: sql<null>`NULL`.as('version_no'),
          contentHash: sql<string>`${o.contentHash}`.as('content_hash'),
          mediaType: sql<string>`${o.mediaType}`.as('media_type'),
          sizeBytes: sql<number>`${o.sizeBytes}`.as('size_bytes'),
          fileName: sql<string | null>`${o.fileName}`.as('file_name'),
          createdBy: sql<string>`${o.createdBy}`.as('created_by'),
          createdAt: sql<number>`${o.now}`.as('created_at'),
        })
        .from(artifacts)
        .where(
          and(
            eq(artifacts.id, o.artifactId),
            // 守り: ごみ箱の中（deleted_at に時刻）と、完全に消している最中（PURGE_CLAIMED）の文書には足さない。
            sql`"artifacts"."deleted_at" IS NULL`,
            inArray(artifacts.kind, [...o.kinds]),
            sql`(SELECT COUNT(*) FROM "attachments" d WHERE d."artifact_id" = ${o.artifactId} AND d."version_no" IS NULL) < ${ATTACHMENTS_PER_DOC}`,
            attachmentRoomSql(o.orgId, o.contentHash, o.sizeBytes, o.limits),
            // 同じ ID（頭の32字）で中身の違う添付が、この文書にもうあれば足さない（下書きでも版の添付でも）。
            // 同じ ID が2つの中身を指さないため（SPEC v05 T2a-7 の条件）。
            sql`NOT EXISTS (SELECT 1 FROM "attachments" x WHERE x."artifact_id" = ${o.artifactId} AND x."content_hash" >= ${lo} AND x."content_hash" < ${hi} AND x."content_hash" <> ${o.contentHash})`,
          ),
        ),
    )
    .onConflictDoNothing()
}

/** 文: 足したばかりの下書きの行（行の ID で）を消す（足した後に中身が無かったとき）。 */
export function removeDraftRowStmt(db: DrizzleD1Database, rowId: string) {
  return db.delete(attachments).where(and(eq(attachments.id, rowId), isNull(attachments.versionNo)))
}
