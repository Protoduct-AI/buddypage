// 監査の記録（`audit_log`。SPEC 5.2）を足す文を作る。T1-5a の経路と、ごみ箱の30日後の削除が使う。
//
// 決まり:
// - **足すだけ。** このファイルにも、ほかのファイルにも、監査の記録を消す・書き換える道を作らない
//   （SPEC 5.2）。
// - **題・フォルダの名前・本文・メール・券は入れない。** 組織の管理者は、監査の記録を読めるが、共有されて
//   いない文書の中身は読めない（SPEC 9.1）。題を入れると、ここから題が漏れる。入れるのは、ID・種類・番号だけ。
// - 「だれがしたか」は `db/actor.ts` の `actorOf(person)`（サーバー自身は `SYSTEM_ACTOR`）。
// - 変更と同じ batch（1つの取引）に入れる。「変更は入ったが、記録が無い」を作らない。

import type { SQL } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { ActorColumns } from '../db/actor'
import { auditLog } from '../db/schema'

/** 記録の言葉（T1-5a。共有の3つは T1-6a、fix 14）。 */
export const AUDIT_ACTIONS = [
  'artifact.create',
  'artifact.duplicate',
  /** ほかの組織へ複製された（元の組織の記録。TK-1c。先の組織の名前・ID と写しの ID は入れない。元の ID と版だけ）。 */
  'artifact.copied_out',
  'artifact.rename',
  'artifact.move',
  'artifact.trash',
  'artifact.restore',
  'artifact.purge',
  'folder.create',
  'folder.update',
  'folder.delete',
  'version.restore',
  'share.create',
  'share.update',
  'share.revoke',
  /** 持ち主が、ほかの人のコメントを消した（T2a-8。本文は入れない。ID だけ）。 */
  'comment.remove_others',
  /** 人が、エージェントの質問のカードに答えた・答えずに閉じた（T2a-10。問いと答えの文は入れない。番号だけ）。 */
  'question.answer',
  'question.decline',
  /** 人・エージェントが、画像（添付）を取り消した（T2b-5。v06 R25。添付の ID だけ）。 */
  'attachment.remove',
  /** 取り消しの直後に、本文が同じ画像を指していたので、取り消しを戻した（T2b-5。添付の ID だけ）。 */
  'attachment.restore',
  /** 招待（TM-2）: 招いた・取り消した・受けた・リンクを作り直した。宛先のメールと印は入れない（招待の ID と種類・役割だけ）。 */
  'invite.create',
  'invite.revoke',
  'invite.accept',
  'invite.relink',
  /**
   * 退会（TK-5）: 申し込んだ・取り消した・完全に消した（始めた・終えた）。人を指す値（名前・メール・組織の名前）は入れない
   * （利用者の ID と、消した数だけ）。
   */
  'account.deletion.request',
  'account.deletion.cancel',
  'account.purge',
  /**
   * プロジェクト（T3b。SPEC v08 5.1・5.5・5.6）: 共有を入れた・やめた、説明と組織の全員の役割を変えた、メンバーを
   * 足した・変えた・外した、ピン留めを並べ直した、人の項目を直下へ戻した、上限で止まった・戻った、確かめ直した。
   * 名前・説明の文は入れない（ID・役割・数だけ）。
   */
  'project.share',
  'project.unshare',
  'project.update',
  'project.member.add',
  'project.member.update',
  'project.member.remove',
  'project.pins.update',
  'project.items.remove',
  'project.pause',
  'project.resume',
  'project.recheck',
] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/** 記録に入れてよい値（ID・種類・番号・真偽だけ。文は入れない）。 */
export type AuditDetail = Record<string, string | number | boolean | null>

export interface AuditEntry {
  /** どの組織の記録か。 */
  orgId: string | null
  actor: ActorColumns
  action: AuditAction
  targetType:
    | 'artifact'
    | 'folder'
    | 'project'
    | 'share'
    | 'comment'
    | 'question'
    | 'attachment'
    | 'invitation'
    | 'user'
    | 'org'
  targetId: string
  /** 対象が文書・ボードなら、その ID。 */
  artifactId?: string | null
  detail?: AuditDetail | null
  /** 時刻（ミリ秒）。 */
  now: number
}

/** 記録を1行足す文。 */
export function auditStatement(db: DrizzleD1Database, entry: AuditEntry) {
  return db.insert(auditLog).values({
    id: crypto.randomUUID(),
    orgId: entry.orgId,
    ...entry.actor,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    artifactId: entry.artifactId ?? null,
    detail: entry.detail ?? null,
    createdAt: entry.now,
  })
}

/**
 * 「`source` の表に、`where` に当たる行があるときだけ」記録を1行足す文。
 *
 * 番号の照合つきの変更（`UPDATE … WHERE meta_rev = ?`）と同じ条件を渡し、**その UPDATE より前**に、同じ batch に
 * 入れる。1つの取引の中では、間に何も入らないので、「記録が入る ⇔ 変更が入る」になる
 * （変更の後に「行が変わったか」を見る書き方は、別の人が先に同じ番号まで進めていたときに、偽の記録を残す）。
 * `where` は、主キーで1行に絞ること（当たった行の数だけ、記録が入る）。
 */
export function auditWhenStatement(
  db: DrizzleD1Database,
  entry: AuditEntry,
  source: SQLiteTable,
  where: SQL | undefined,
) {
  const detail = entry.detail == null ? null : JSON.stringify(entry.detail)
  // 列は、表の定義と同じ順・同じ名前で並べる（Drizzle の `insert().select()` の決まり）。
  return db.insert(auditLog).select(
    db
      .select({
        id: sql<string>`${crypto.randomUUID()}`.as('id'),
        orgId: sql<string | null>`${entry.orgId}`.as('org_id'),
        actorVia: sql<ActorColumns['actorVia']>`${entry.actor.actorVia}`.as('actor_via'),
        actorUserId: sql<string | null>`${entry.actor.actorUserId}`.as('actor_user_id'),
        actorCredentialId: sql<string | null>`${entry.actor.actorCredentialId}`.as('actor_credential_id'),
        requestedBy: sql<string | null>`${entry.actor.requestedBy}`.as('requested_by'),
        action: sql<string>`${entry.action}`.as('action'),
        targetType: sql<string>`${entry.targetType}`.as('target_type'),
        targetId: sql<string>`${entry.targetId}`.as('target_id'),
        artifactId: sql<string | null>`${entry.artifactId ?? null}`.as('artifact_id'),
        detail: sql<unknown>`${detail}`.as('detail'),
        createdAt: sql<number>`${entry.now}`.as('created_at'),
      })
      .from(source)
      .where(where),
  )
}
