// メールを表（`mail_outbox`）に入れる口（TM-1。SPEC v08 6.1）。招待（TM-2）と通知（TM-3）は、ここだけを呼ぶ。
// 送るのは定期実行（deliver.ts）。ここでは送らない。
//
// 決まり:
// - `none`・使えない設定のときは、何も入れずに「メールは無い」と答える（呼ぶ側は、リンクのコピーやアプリの中の
//   知らせで続ける。6.1「none でも、全部の機能が成り立つ」）。
// - **送りすぎない**（仮の値。`MAIL_LIMITS`）: 1人が 24 時間に入れられる招待は 20、1つの組織は 200、1つの住所が受け取る
//   招待は 3。1人の受け取る通知は 24 時間に 50。配置の設定 `MAIL_CAPS` があれば（TU-3）、招待メールの全体の数
//   （`invitesPerDay`）と、登録から `newAccountDays` 日の人の文書などへの招待（`invite.artifact`）の数も見る（組織への招待は
//   今の 20 のまま）。越えた分は `refused`（`limit_global`・`limit_actor`）で、招待そのものはできていてリンクで渡せる。数えるのと入れるのは、**1つの文**（D1 の1文は1つの取引）。同時に2つ入れても越えない。
// - 同じ `dedupeKey` は1つだけ（2回目は `duplicate`）。
// - 止めた宛先（止めるリンク・「届かない」と覚えたもの）には入れない（`blocked`）。
// - 自分あてには入れない（`self`）。
// - 中身は入れない。入れるのは ID・ひな形の名前・開く道だけ。題・本文は、送る時に作る。
// - 招待の宛先のメールは、小文字にして持つ（照らすための SHA-256 も）。

import type { ArtifactAction, OrgAction } from '@app/shared'
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { sha256Hex } from '../db/hash'
import { mailBlocks, mailState, users } from '../db/schema'
import { type MailEnv, isEmailShape, readMailConfig } from './config'
import { type MailLocale, legacyLocaleColumn, mailLocaleOf } from './locale'
import { MAIL_TEMPLATES, type MailTemplate } from './templates'

export const MAIL_LIMITS = {
  /** 1人が 24 時間に入れられる招待（仮）。 */
  invitesPerActorPerDay: 20,
  /** 1つの組織が 24 時間に入れられる招待（仮）。 */
  invitesPerOrgPerDay: 200,
  /** 1つの住所が 24 時間に受け取る招待（仮。組織が増えても、1つの住所に送り続けられないように。レビュー1）。 */
  invitesPerRecipientPerDay: 3,
  /** 通知は、入れてからこの時間を過ぎたら送らない（長く止まった後に、古い知らせをまとめて出さない）。 */
  noticeMaxAgeMs: 24 * 60 * 60 * 1000,
  /** 1人が 24 時間に受け取る通知（仮。まとめ（TM-3）の外側の歯止め）。 */
  noticesPerRecipientPerDay: 50,
  /** 「届かない」と覚える日数（仮。Cloudflare の止める一覧も、跳ね返りは 7 日〜期限なし）。 */
  undeliverableDays: 30,
  /** 送り終えた行の宛先のメールを消すまでの日数（仮。6.1）。 */
  keepEmailDays: 30,
  /** 送り終えた行を消すまでの日数（止めるリンクが効く間。仮）。 */
  keepRowDays: 180,
} as const

export const DAY_MS = 24 * 60 * 60 * 1000

/**
 * だれの、何の権限を、送る前にもう一度見るか。文書などの操作（`artifact.read` など。対象は `artifactId`）か、
 * 組織の操作（対象は `orgId`）。
 */
export type MailCheck = { userId: string; artifactAction: ArtifactAction } | { userId: string; orgAction: OrgAction }

export interface EnqueueMail {
  orgId: string
  template: MailTemplate
  locale: MailLocale
  /** 利用者あて（通知）か、メールあて（招待）。 */
  to: { userId: string } | { email: string }
  actorUserId: string | null
  artifactId?: string | null
  check: MailCheck
  /** 開く道（`/` で始まる当方の道）。 */
  linkPath: string
  /** 同じものを二重に入れない印。 */
  dedupeKey: string
  /** この時刻より前には送らない（まとめのため。既定は今）。 */
  notBefore?: number
  now: number
}

export type EnqueueResult =
  | {
      status: 'queued'
      id: string /** 全体が止まっている・翌日まで待っている。画面は「メールが遅れています」。 */
      delayed: boolean
    }
  | { status: 'duplicate' }
  /** メールが無い配置（none）か、使えない設定。 */
  | { status: 'off'; mode: 'none' | 'unavailable' }
  | {
      status: 'refused'
      reason: 'limit_actor' | 'limit_org' | 'limit_recipient' | 'limit_global' | 'blocked' | 'self' | 'no_email'
    }

/** 開く道の形。当方の中の道だけ（`//…`・`/\…`・制御文字・空白は断る）。 */
export function isMailLinkPath(path: string): boolean {
  return /^\/(?![/\\])[A-Za-z0-9\-._~/?=&%#:@!$'()*+,;]{0,500}$/.test(path)
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase()
export const emailHash = (email: string): Promise<string> => sha256Hex(`mail:${normalizeEmail(email)}`)
export const userKey = (userId: string): string => `u:${userId}`
export const emailKey = (hash: string): string => `e:${hash}`

/** この宛先に、このひな形を送らない理由があるか（止めた・届かない）。 */
export async function isBlocked(
  db: DrizzleD1Database,
  o: { userId: string | null; emailHash: string; category: string; actorUserId: string | null; now: number },
): Promise<boolean> {
  const keys = [emailKey(o.emailHash), ...(o.userId ? [userKey(o.userId)] : [])]
  const scopes = ['all', `category:${o.category}`, ...(o.actorUserId ? [`from:${o.actorUserId}`] : [])]
  const rows = await db
    .select({ id: mailBlocks.id })
    .from(mailBlocks)
    .where(
      and(
        inArray(mailBlocks.recipientKey, keys),
        inArray(mailBlocks.scope, scopes),
        or(isNull(mailBlocks.expiresAt), gt(mailBlocks.expiresAt, o.now)),
      ),
    )
    .limit(1)
  return rows.length > 0
}

export async function readMailState(db: DrizzleD1Database) {
  const [row] = await db.select().from(mailState).where(eq(mailState.key, 'sending')).limit(1)
  return row ?? null
}

export async function enqueueMail(db: DrizzleD1Database, env: MailEnv, input: EnqueueMail): Promise<EnqueueResult> {
  const config = readMailConfig(env)
  if (!config.ok) return { status: 'off', mode: 'unavailable' }
  if (config.config.provider === 'none') return { status: 'off', mode: 'none' }

  const spec = MAIL_TEMPLATES[input.template]
  if (!spec) throw new Error('unknown mail template')
  if (!isMailLinkPath(input.linkPath)) throw new Error('mail link path must be an app path')
  if (input.dedupeKey.length < 1 || input.dedupeKey.length > 255) throw new Error('bad dedupe key')
  if ('artifactAction' in input.check ? !input.artifactId : !('orgAction' in input.check))
    throw new Error('mail needs a check on its artifact or org')
  if ('userId' in input.to && spec.kind === 'invite') throw new Error('invites go to an email')
  if ('email' in input.to && spec.kind === 'notify') throw new Error('notices go to a user')
  // 招待は、招く人が要る（1人の上限は招く人で数える。空だと数えられない。レビュー1）。
  if (spec.kind === 'invite' && !input.actorUserId) throw new Error('invites need the inviting person')

  // 宛先。
  let recipientUserId: string | null = null
  let recipientEmail: string | null = null
  let hash: string
  if ('userId' in input.to) {
    recipientUserId = input.to.userId
    if (recipientUserId === input.actorUserId) return { status: 'refused', reason: 'self' }
    const [user] = await db
      .select({ email: users.email, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, recipientUserId))
      .limit(1)
    if (!user?.isActive || !isEmailShape(user.email)) return { status: 'refused', reason: 'no_email' }
    hash = await emailHash(user.email)
  } else {
    if (!isEmailShape(input.to.email.trim())) return { status: 'refused', reason: 'no_email' }
    recipientEmail = normalizeEmail(input.to.email)
    hash = await emailHash(recipientEmail)
    if (input.actorUserId) {
      const [actor] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, input.actorUserId))
        .limit(1)
      if (actor?.email && normalizeEmail(actor.email) === recipientEmail) return { status: 'refused', reason: 'self' }
    }
  }

  if (
    await isBlocked(db, {
      userId: recipientUserId,
      emailHash: hash,
      category: spec.category,
      actorUserId: spec.kind === 'invite' ? input.actorUserId : null,
      now: input.now,
    })
  )
    return { status: 'refused', reason: 'blocked' }

  const id = crypto.randomUUID()
  const purpose = spec.kind
  const priority = purpose === 'invite' ? 0 : 1
  const since = input.now - DAY_MS
  const check = input.check
  // 言語は2つの列に（古い列は前の版のコードが読む ja・en。正は locale_v2。drizzle/0017_mail_locale.sql）。
  const locale = mailLocaleOf(input.locale, 'enqueue')
  const checkAction = 'artifactAction' in check ? check.artifactAction : check.orgAction
  const nextAttemptAt = Math.max(input.now, input.notBefore ?? input.now)

  // 配置の上限（TU-3。`MAIL_CAPS`）。全体の数と、登録したての人の文書などへの招待の数。
  const caps = config.config.caps
  const globalCount = sql`(SELECT count(*) FROM "mail_outbox" WHERE "purpose" = 'invite' AND "created_at" > ${since})`
  const newAccount =
    caps?.newAccount && (input.template === 'invite.artifact' || input.template === 'invite.project')
      ? caps.newAccount
      : null
  const isNewActor = newAccount
    ? sql`EXISTS (SELECT 1 FROM "users" WHERE "id" = ${input.actorUserId} AND "created_at" > ${input.now - newAccount.days * DAY_MS})`
    : sql`0`
  const actorArtifactCount = sql`(SELECT count(*) FROM "mail_outbox" WHERE "actor_user_id" = ${input.actorUserId} AND "purpose" = 'invite' AND "template" IN ('invite.artifact', 'invite.project') AND "created_at" > ${since})`
  const capsGuard = sql`${caps?.invitesPerDay ? sql`AND ${globalCount} < ${caps.invitesPerDay}` : sql``}
    ${newAccount ? sql`AND (NOT ${isNewActor} OR ${actorArtifactCount} < ${newAccount.invitesPerDay})` : sql``}`

  // 数の上限を、入れる文の条件にする（数えるのと入れるのが、1つの取引）。
  const guard =
    spec.kind === 'invite'
      ? sql`(SELECT count(*) FROM "mail_outbox" WHERE "actor_user_id" = ${input.actorUserId} AND "purpose" = 'invite' AND "created_at" > ${since}) < ${MAIL_LIMITS.invitesPerActorPerDay}
          AND (SELECT count(*) FROM "mail_outbox" WHERE "org_id" = ${input.orgId} AND "purpose" = 'invite' AND "created_at" > ${since}) < ${MAIL_LIMITS.invitesPerOrgPerDay}
          AND (SELECT count(*) FROM "mail_outbox" WHERE "recipient_email_hash" = ${hash} AND "purpose" = 'invite' AND "created_at" > ${since}) < ${MAIL_LIMITS.invitesPerRecipientPerDay}
          ${capsGuard}`
      : sql`(SELECT count(*) FROM "mail_outbox" WHERE "recipient_user_id" = ${recipientUserId} AND "purpose" = 'notify' AND "created_at" > ${since}) < ${MAIL_LIMITS.noticesPerRecipientPerDay}`

  const inserted = await db.all<{ id: string }>(sql`
    INSERT INTO "mail_outbox" ("id", "org_id", "purpose", "template", "category", "locale", "locale_v2", "recipient_user_id",
      "recipient_email", "recipient_email_hash", "actor_user_id", "artifact_id", "check_user_id", "check_action",
      "link_path", "dedupe_key", "priority", "status", "attempts", "next_attempt_at", "created_at")
    SELECT ${id}, ${input.orgId}, ${purpose}, ${input.template}, ${spec.category}, ${legacyLocaleColumn(locale)}, ${locale}, ${recipientUserId},
      ${recipientEmail}, ${hash}, ${input.actorUserId}, ${input.artifactId ?? null}, ${check.userId}, ${checkAction},
      ${input.linkPath}, ${input.dedupeKey}, ${priority}, 'pending', 0, ${nextAttemptAt}, ${input.now}
    WHERE ${guard}
    ON CONFLICT ("dedupe_key") DO NOTHING
    RETURNING "id"`)

  if (inserted.length === 0) {
    const dup = await db.all<{ n: number }>(
      sql`SELECT count(*) AS n FROM "mail_outbox" WHERE "dedupe_key" = ${input.dedupeKey}`,
    )
    if ((dup[0]?.n ?? 0) > 0) return { status: 'duplicate' }
    if (spec.kind === 'notify') return { status: 'refused', reason: 'limit_recipient' }
    const counted = await db.all<{ actor: number; org: number; global: number; isNew: number; actorArtifact: number }>(
      sql`SELECT
        (SELECT count(*) FROM "mail_outbox" WHERE "actor_user_id" = ${input.actorUserId} AND "purpose" = 'invite' AND "created_at" > ${since}) AS actor,
        (SELECT count(*) FROM "mail_outbox" WHERE "org_id" = ${input.orgId} AND "purpose" = 'invite' AND "created_at" > ${since}) AS org,
        ${globalCount} AS global, ${isNewActor} AS isNew, ${actorArtifactCount} AS actorArtifact`,
    )
    const c = counted[0] ?? { actor: 0, org: 0, global: 0, isNew: 0, actorArtifact: 0 }
    return {
      status: 'refused',
      reason:
        c.actor >= MAIL_LIMITS.invitesPerActorPerDay ||
        (newAccount !== null && Number(c.isNew) === 1 && c.actorArtifact >= newAccount.invitesPerDay)
          ? 'limit_actor'
          : c.org >= MAIL_LIMITS.invitesPerOrgPerDay
            ? 'limit_org'
            : caps?.invitesPerDay && c.global >= caps.invitesPerDay
              ? 'limit_global'
              : 'limit_recipient',
    }
  }

  const state = await readMailState(db)
  const delayed = Boolean(state?.pausedReason) || (state?.holdUntil ?? 0) > input.now
  return { status: 'queued', id, delayed }
}
