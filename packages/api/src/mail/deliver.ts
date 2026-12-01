// 表（`mail_outbox`）のメールを送る（TM-1。SPEC v08 6.1）。毎分の定期実行（cron/mail-send.ts）が呼ぶ。
//
// 1回の流れ:
//   1. 設定を読む。`none` なら何もしない。使えない設定なら、例外（定期実行の失敗として記録に残る）。
//   2. 全体の状態を見る。止めてある（アカウントが止められた・送り元の設定が無い）か、翌日まで待つなら、何もしない。
//   3. 送っている最中のまま時間が過ぎた行は、**送り直さずに**「結果が分からない」で終える（二重に送らないため。
//      送った後、表に書く前に落ちた行を、もう一度送ると二重になる。送らない方を選ぶ）。
//   4. 送る行を取る（1つの UPDATE。`status = 'pending'` の行だけを、印をつけて取る。定期実行が重なっても、
//      同じ行を2つが取らない）。招待を先に（`priority`）。
//   5. 1行ずつ: 宛先を読む → 止めた宛先か → **権限をもう一度見る** → ひな形から作る → 送る → 結果を書く。
//      結果を書く文は、自分の印のある行だけを変える（後から別の処理が上書きしない）。
//
// 断られたとき（transport.ts の `classifySendError`）:
//   daily_limit       → その行と残りを、翌日（UTC の 0:05）に回す。全体を翌日まで待たせる。数（attempts）は増やさない。
//   rate_limit        → その行と残りを、1分後に回す（全体も1分待つ）。
//   suppressed        → その行はやめる。宛先を「届かない」と覚える（30 日）。招待なら、招いた人に知らせる。
//   account_suspended → 全部止める（管理者が戻すまで）。その行と残りは、送らずに待たせる。管理者に知らせる。
//   sender_not_ready  → 同じく全部止めて、管理者に知らせる（送り元のドメインの設定を直すまで、どれも送れない）。
//   transient         → 間を空けて（5分、30分）、3回目の失敗で終わる。
//   code の無い例外     → 届いたかが分からないので、送り直さない（E_UNKNOWN_OUTCOME）。
// 通知は、入れてから 24 時間を過ぎたら送らない（長く止まった後に、古い知らせをまとめて出さない。`stale`）。
//   permanent         → その行はやめる。

import { ARTIFACT_ACTION_RULES, type ArtifactAction, ORG_ACTION_RULES, type OrgAction } from '@app/shared'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import {
  type Principal,
  authorize,
  authorizeOrg,
  emailDomainSql,
  inviteDomainOkSql,
  membersMayInviteSql,
} from '../authz'
import { SYSTEM_ACTOR } from '../db/actor'
import { primaryDb } from '../db/client'
import { sha256Hex } from '../db/hash'
import {
  artifacts,
  auditLog,
  invitations,
  mailBlocks,
  mailOutbox,
  mailState,
  notifications,
  orgMembers,
  users,
} from '../db/schema'
import { type LoginEnv, checkPublicOrigin } from '../auth/config'
import { emailCheckIsStale, syncVerifiedEmail } from '../auth/verified-email'
import { b64urlEncode } from '../lib/hmac'
import { type MailEnv, isEmailShape, readMailConfig } from './config'
import { DAY_MS, MAIL_LIMITS, emailHash, emailKey, isBlocked, readMailState } from './outbox'
import { type MailArtifactKind, type MailTemplate, isMailTemplate, renderMail } from './templates'
import { type MailTransport, type SendFailure, classifySendError, transportFor } from './transport'

export const DELIVER = {
  /** 1回に取る行の数。 */
  batch: 25,
  /** 1回に使ってよい時間（ミリ秒）。毎分の定期実行の中で終わるように。 */
  budgetMs: 25_000,
  /** 取った行を持っていてよい時間。過ぎたら「結果が分からない」で終える。 */
  leaseMs: 5 * 60_000,
  /** 一時的な失敗の後の間（1回目、2回目）。3回目の失敗で終わる。 */
  backoffMs: [5 * 60_000, 30 * 60_000],
  maxAttempts: 3,
  /** 短い間の上限の後の待ち。 */
  rateWaitMs: 60_000,
} as const

export interface DeliverReport {
  sent: number
  skipped: number
  failed: number
  deferred: number
  /** 全体を止めた・待たせた理由。 */
  stopped: SendFailure['kind'] | null
}

export interface DeliverDeps {
  /** テストが、偽の送る所を渡す。既定は設定から作る。 */
  transport?: MailTransport
  db?: DrizzleD1Database
  /** 時間の残りを測る（テストで差し替える）。 */
  clock?: () => number
}

export class MailConfigError extends Error {
  constructor(
    readonly setting: string,
    readonly reason: string,
  ) {
    super(`mail setting ${setting} ${reason}`)
    this.name = 'MailConfigError'
  }
}

type Row = typeof mailOutbox.$inferSelect

/** 終えた招待の行の、印を消したリンク（TM-2。`/invite#<印>` の印を持ち続けない）。 */
export const INVITE_LINK_DONE = '/invite'
const inviteLinkWiped = sql<string>`CASE WHEN ${mailOutbox.purpose} = 'invite' THEN ${INVITE_LINK_DONE} ELSE ${mailOutbox.linkPath} END`

/** 次の UTC の日の 0:05（1日の上限の回復の時刻は、資料に無い。翌日と読んで、少し後にした）。 */
export function nextDayUtc(now: number): number {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5)
}

const makeToken = () => b64urlEncode(crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer)

/** 止めるページの URL（印つき）。 */
export const unsubscribeUrl = (origin: string, id: string, token: string) =>
  `${origin}/mail/unsubscribe?m=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`

export async function deliverMail(
  env: MailEnv & LoginEnv & { DB: D1Database; PUBLIC_ORIGIN?: string; WRITE_FREEZE?: string },
  now: number,
  deps: DeliverDeps = {},
) {
  const report: DeliverReport = { sent: 0, skipped: 0, failed: 0, deferred: 0, stopped: null }
  const config = readMailConfig(env)
  if (!config.ok) throw new MailConfigError(config.problem.setting, config.problem.reason)
  const transport = deps.transport ?? transportFor(config.config)
  if (transport === null) return report
  const origin = checkPublicOrigin(env.PUBLIC_ORIGIN)
  if (!origin.ok) throw new MailConfigError('PUBLIC_ORIGIN', origin.detail)
  const db = deps.db ?? primaryDb(env.DB)
  const clock = deps.clock ?? Date.now
  const started = clock()

  // 2. 全体の状態。
  const state = await readMailState(db)
  if (state?.pausedReason) return { ...report, stopped: state.pausedReason }
  if ((state?.holdUntil ?? 0) > now) return { ...report, stopped: 'daily_limit' }

  // 3. 時間の過ぎた「送っている最中」は、送り直さずに終える。
  await db
    .update(mailOutbox)
    .set({ status: 'failed', lastError: 'E_UNKNOWN_OUTCOME', claimId: null, claimedUntil: null, finishedAt: now })
    .where(and(eq(mailOutbox.status, 'sending'), sql`${mailOutbox.claimedUntil} < ${now}`))

  // 4. 取る。
  const token = crypto.randomUUID()
  const claimed = await db.all<{ id: string }>(sql`
    UPDATE "mail_outbox" SET "status" = 'sending', "claim_id" = ${token}, "claimed_until" = ${now + DELIVER.leaseMs}
    WHERE "status" = 'pending' AND "id" IN (
      SELECT "id" FROM "mail_outbox" WHERE "status" = 'pending' AND "next_attempt_at" <= ${now}
      ORDER BY "priority", "next_attempt_at", "id" LIMIT ${DELIVER.batch})
    RETURNING "id"`)
  if (claimed.length === 0) return report
  const rows = (
    await db
      .select()
      .from(mailOutbox)
      .where(
        and(
          inArray(
            mailOutbox.id,
            claimed.map((r) => r.id),
          ),
          eq(mailOutbox.claimId, token),
        ),
      )
  ).sort((a, b) => a.priority - b.priority || a.nextAttemptAt - b.nextAttemptAt || a.id.localeCompare(b.id))

  const mine = and(eq(mailOutbox.claimId, token), eq(mailOutbox.status, 'sending'))
  const finish = (id: string, set: Partial<Row>) =>
    db
      .update(mailOutbox)
      .set({
        claimId: null,
        claimedUntil: null,
        ...set,
        // 招待のリンクは印を持つ（TM-2）。終えた行からは、印を消す（表に、使える印を残さない）。
        ...(set.status !== undefined && set.status !== 'pending' ? { linkPath: inviteLinkWiped } : {}),
      })
      .where(and(eq(mailOutbox.id, id), mine))
  /** 残りを、送らずに待たせる（数は増やさない）。 */
  const release = async (ids: string[], at: number) => {
    if (ids.length === 0) return
    await db
      .update(mailOutbox)
      .set({ status: 'pending', claimId: null, claimedUntil: null, nextAttemptAt: at })
      .where(and(inArray(mailOutbox.id, ids), mine))
    report.deferred += ids.length
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Row
    if (clock() - started > DELIVER.budgetMs) {
      await release(
        rows.slice(i).map((r) => r.id),
        now,
      )
      break
    }

    const prepared = await prepare(env, db, row, origin.origin, now)
    if (!prepared.ok && prepared.retry) {
      // 宛先のメールを、ログインの提供元に聞き直せなかった（TM-4）。送らずに、次の回へ（数は増やさない。通知は 24 時間で古くなる）。
      await finish(row.id, { status: 'pending', lastError: prepared.reason, nextAttemptAt: now + DELIVER.backoffMs[0] })
      report.deferred++
      continue
    }
    if (!prepared.ok) {
      await finish(row.id, { status: 'skipped', lastError: prepared.reason, finishedAt: now })
      report.skipped++
      continue
    }

    // 止めるリンクの印は、送る直前に作る（表には SHA-256 だけ）。
    const unsubscribe = makeToken()
    await db
      .update(mailOutbox)
      .set({ unsubscribeHash: await sha256Hex(unsubscribe) })
      .where(and(eq(mailOutbox.id, row.id), mine))
    const url = unsubscribeUrl(origin.origin, row.id, unsubscribe)
    const rendered = renderMail({ ...prepared.input, unsubscribeUrl: url })
    const headers: Record<string, string> = { 'Auto-Submitted': 'auto-generated' }
    // 資料: List-Unsubscribe は https の URI だけ。List-Unsubscribe-Post は、その https の URI があるときだけ。
    if (url.startsWith('https://')) {
      headers['List-Unsubscribe'] = `<${url}>`
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
    }

    let failure: SendFailure | null = null
    let messageId = ''
    try {
      messageId = (await transport.send({ to: prepared.to, ...rendered, headers })).messageId
    } catch (err) {
      failure = classifySendError(err)
    }

    if (failure === null) {
      await finish(row.id, { status: 'sent', messageId, sentAt: now, finishedAt: now, lastError: null })
      report.sent++
      continue
    }

    const rest = rows.slice(i + 1).map((r) => r.id)
    switch (failure.kind) {
      case 'daily_limit': {
        const at = nextDayUtc(now)
        await release([row.id, ...rest], at)
        await setHold(db, at, failure.code, now)
        report.stopped = 'daily_limit'
        return report
      }
      case 'rate_limit': {
        const at = now + DELIVER.rateWaitMs
        await release([row.id, ...rest], at)
        await setHold(db, at, failure.code, now)
        report.stopped = 'rate_limit'
        return report
      }
      case 'account_suspended':
      case 'sender_not_ready': {
        await release([row.id, ...rest], now)
        await pauseAll(db, failure.kind, failure.code, now)
        report.stopped = failure.kind
        console.error(`mail sending paused: ${failure.code}`)
        return report
      }
      case 'suppressed': {
        await finish(row.id, { status: 'failed', lastError: failure.code, finishedAt: now })
        await markUndeliverable(db, row, prepared.emailHash, now)
        report.failed++
        continue
      }
      case 'transient': {
        const attempts = row.attempts + 1
        if (attempts >= DELIVER.maxAttempts) {
          await finish(row.id, { status: 'failed', attempts, lastError: failure.code, finishedAt: now })
          report.failed++
        } else {
          await finish(row.id, {
            status: 'pending',
            attempts,
            lastError: failure.code,
            nextAttemptAt: now + (DELIVER.backoffMs[attempts - 1] ?? DELIVER.backoffMs[1]),
          })
          report.deferred++
        }
        continue
      }
      case 'permanent': {
        await finish(row.id, { status: 'failed', lastError: failure.code, finishedAt: now })
        report.failed++
        continue
      }
    }
  }
  return report
}

type Prepared =
  | {
      ok: true
      to: string
      emailHash: string
      input: Omit<Parameters<typeof renderMail>[0], 'unsubscribeUrl'>
    }
  | { ok: false; reason: string; retry?: boolean }

/** 送る前の確かめ（宛先、止めた宛先、権限）と、ひな形に入れる値。 */
/** 招待のメールの印（`invite:<招待の ID>`）が指す招待が、まだ受けられるか（TM-2）。ほかの形の印は、招待の表を見ない。 */
async function inviteStillOpen(db: DrizzleD1Database, dedupeKey: string, now: number): Promise<boolean> {
  if (!dedupeKey.startsWith('invite:')) return true
  const [row] = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.id, dedupeKey.slice('invite:'.length)),
        isNull(invitations.revokedAt),
        isNull(invitations.acceptedAt),
        sql`${invitations.expiresAt} > ${now}`,
        // 組織の決まり（TC-3）: 招ける相手のドメイン。組織への招待をメンバーが作っていたら、「メンバーも招ける」のままか。
        // 受ける時は招待の経路がもう一度見るので、ここは「受けられない招待のメールを出さない」ため（レビュー1の気づき1）。
        inviteDomainOkSql(sql`"invitations"."org_id"`, emailDomainSql(sql`"invitations"."email"`)),
        sql`(${invitations.kind} <> 'org'
          OR EXISTS (
            SELECT 1 FROM "org_members" im WHERE im."org_id" = "invitations"."org_id"
              AND im."user_id" = "invitations"."invited_by" AND im."removed_at" IS NULL AND im."role" IN ('admin', 'owner')
          )
          OR ${membersMayInviteSql(sql`"invitations"."org_id"`)})`,
      ),
    )
    .limit(1)
  return row !== undefined
}

async function prepare(
  env: LoginEnv & { WRITE_FREEZE?: string },
  db: DrizzleD1Database,
  row: Row,
  origin: string,
  now: number,
): Promise<Prepared> {
  if (!isMailTemplate(row.template)) return { ok: false, reason: 'bad_template' }
  if (row.purpose === 'notify' && now - row.createdAt > MAIL_LIMITS.noticeMaxAgeMs)
    return { ok: false, reason: 'stale' }
  // 招待は、その招待が今も生きているときだけ（取り消した・受けた・期限の過ぎた招待のメールは送らない。TM-2）。
  if (row.purpose === 'invite' && !(await inviteStillOpen(db, row.dedupeKey, now)))
    return { ok: false, reason: 'invite_closed' }

  // 宛先。利用者あては、今のメールを読む（メールを変えた人に、前のメールで送らない）。
  // 印にメールが無いログイン（クラウド版）で、行のメールが聞き直す時を過ぎていれば、送る前に聞き直す（TM-4 レビュー1。
  // 来ない人のメールが、古いまま宛先であり続けないように）。聞けなければ、送らずに次の回へ（閉じる側）。
  let to: string | null = null
  if (row.recipientUserId) {
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        isActive: users.isActive,
        loginProvider: users.loginProvider,
        externalId: users.externalId,
        emailCheckedAt: users.emailCheckedAt,
      })
      .from(users)
      .where(eq(users.id, row.recipientUserId))
      .limit(1)
    let email = user?.email ?? null
    if (user?.isActive && user.loginProvider !== 'access' && emailCheckIsStale(user.emailCheckedAt, now)) {
      const synced = await syncVerifiedEmail(env, db, user, { force: true, now })
      if (!synced.ok) return { ok: false, reason: 'email_check_failed', retry: true }
      email = synced.email
    }
    to = user?.isActive && isEmailShape(email) ? email : null
  } else {
    to = isEmailShape(row.recipientEmail) ? row.recipientEmail : null
  }
  if (to === null) return { ok: false, reason: 'no_email' }
  const hash = await emailHash(to)

  if (
    await isBlocked(db, {
      userId: row.recipientUserId,
      emailHash: hash,
      category: row.category,
      actorUserId: row.purpose === 'invite' ? row.actorUserId : null,
      now,
    })
  )
    return { ok: false, reason: 'blocked' }

  // 権限をもう一度見る（送る時点で、見られない・招けないなら送らない）。
  const principal: Principal = { via: 'session', userId: row.checkUserId }
  if (Object.hasOwn(ARTIFACT_ACTION_RULES, row.checkAction)) {
    if (!row.artifactId) return { ok: false, reason: 'denied' }
    const decision = await authorize(db, principal, row.artifactId, row.checkAction as ArtifactAction, now)
    if (!decision.ok) return { ok: false, reason: 'denied' }
  } else if (Object.hasOwn(ORG_ACTION_RULES, row.checkAction)) {
    const decision = await authorizeOrg(db, principal, row.orgId, row.checkAction as OrgAction, now)
    if (!decision.ok) return { ok: false, reason: 'denied' }
  } else {
    return { ok: false, reason: 'denied' }
  }
  // 通知は、受け取る人の権限を見たときだけ題を出す（ほかの人の権限で見た題は、出さない）。
  const titleAllowed = row.purpose === 'notify' && row.checkUserId === row.recipientUserId

  let actorName: string | null = null
  if (row.actorUserId) {
    const [actor] = await db
      .select({ name: users.name, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, row.actorUserId))
      .limit(1)
    if (!actor?.isActive) return { ok: false, reason: 'actor_inactive' }
    actorName = actor.name
  }
  let title: string | null = null
  let artifactKind: MailArtifactKind | null = null
  if (row.artifactId) {
    const [artifact] = await db
      .select({ title: artifacts.title, kind: artifacts.kind })
      .from(artifacts)
      .where(eq(artifacts.id, row.artifactId))
      .limit(1)
    if (!artifact) return { ok: false, reason: 'gone' }
    title = titleAllowed ? artifact.title : null
    artifactKind = artifact.kind as MailArtifactKind
  }

  return {
    ok: true,
    to,
    emailHash: hash,
    input: {
      template: row.template as MailTemplate,
      locale: row.locale,
      actorName,
      // 通知で、したことの主が空なのはエージェント（mail/notify.ts が、エージェントのしたことを空で入れる）。
      actorIsAgent: row.purpose === 'notify' && row.actorUserId === null,
      title,
      artifactKind,
      openUrl: `${origin}${row.linkPath}`,
    },
  }
}

async function setHold(db: DrizzleD1Database, until: number, code: string, now: number) {
  await db
    .insert(mailState)
    .values({ key: 'sending', holdUntil: until, holdError: code, updatedAt: now })
    .onConflictDoUpdate({ target: mailState.key, set: { holdUntil: until, holdError: code, updatedAt: now } })
}

/** 全部止める。管理者（送る前のメールがある組織の admin・owner）に、アプリの中で知らせ、監査に残す。 */
async function pauseAll(
  db: DrizzleD1Database,
  reason: 'account_suspended' | 'sender_not_ready',
  code: string,
  now: number,
) {
  await db
    .insert(mailState)
    .values({ key: 'sending', pausedReason: reason, pausedError: code, pausedAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: mailState.key,
      set: { pausedReason: reason, pausedError: code, pausedAt: now, updatedAt: now },
    })
  const orgRows = await db
    .selectDistinct({ orgId: mailOutbox.orgId })
    .from(mailOutbox)
    .where(eq(mailOutbox.status, 'pending'))
    .limit(50)
  const orgIds = orgRows.map((r) => r.orgId)
  if (orgIds.length === 0) return
  const admins = await db
    .selectDistinct({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(
        inArray(orgMembers.orgId, orgIds),
        inArray(orgMembers.role, ['admin', 'owner']),
        isNull(orgMembers.removedAt),
      ),
    )
  const audits = orgIds.map((orgId) =>
    db.insert(auditLog).values({
      id: crypto.randomUUID(),
      orgId,
      ...SYSTEM_ACTOR,
      action: 'mail.paused',
      targetType: 'mail',
      targetId: 'sending',
      detail: { reason, code },
      createdAt: now,
    }),
  )
  const notes =
    admins.length > 0
      ? [
          db.insert(notifications).values(
            admins.map((a) => ({
              id: crypto.randomUUID(),
              recipientId: a.userId,
              type: 'mail.paused',
              createdAt: now,
            })),
          ),
        ]
      : []
  const [first, ...more] = [...audits, ...notes]
  if (first) await db.batch([first, ...more])
}

/** 送り先に止められた宛先を「届かない」と覚える。招待なら、招いた人に知らせる（中身・宛先は入れない）。 */
async function markUndeliverable(db: DrizzleD1Database, row: Row, hash: string, now: number) {
  const expiresAt = now + MAIL_LIMITS.undeliverableDays * DAY_MS
  await db
    .insert(mailBlocks)
    .values({ recipientKey: emailKey(hash), scope: 'all', reason: 'undeliverable', createdAt: now, expiresAt })
    .onConflictDoUpdate({
      target: [mailBlocks.recipientKey, mailBlocks.scope],
      set: {
        reason: sql`CASE WHEN ${mailBlocks.reason} = 'unsubscribed' THEN 'unsubscribed' ELSE 'undeliverable' END`,
        expiresAt: sql`CASE WHEN ${mailBlocks.reason} = 'unsubscribed' THEN ${mailBlocks.expiresAt} ELSE ${expiresAt} END`,
      },
    })
  if (row.purpose === 'invite' && row.actorUserId) {
    await db.insert(notifications).values({
      id: crypto.randomUUID(),
      recipientId: row.actorUserId,
      type: 'mail.undeliverable',
      artifactId: row.artifactId,
      createdAt: now,
    })
  }
}

/** 片づけ（1日1回）: 宛先のメールを消す、古い行を消す、期限の過ぎた「届かない」を消す、待ちを解く。 */
export async function purgeMail(db: DrizzleD1Database, now: number): Promise<void> {
  // 終えた招待の行に、印つきのリンクが残っていれば消す（送っている最中に時間が過ぎた行など。TM-2）。
  await db
    .update(mailOutbox)
    .set({ linkPath: INVITE_LINK_DONE })
    .where(
      and(
        eq(mailOutbox.purpose, 'invite'),
        inArray(mailOutbox.status, ['sent', 'failed', 'skipped']),
        sql`${mailOutbox.linkPath} <> ${INVITE_LINK_DONE}`,
      ),
    )
  await db
    .update(mailOutbox)
    .set({ recipientEmail: null })
    .where(
      and(
        inArray(mailOutbox.status, ['sent', 'failed', 'skipped']),
        sql`${mailOutbox.finishedAt} < ${now - MAIL_LIMITS.keepEmailDays * DAY_MS}`,
        sql`${mailOutbox.recipientEmail} IS NOT NULL`,
      ),
    )
  await db
    .delete(mailOutbox)
    .where(
      and(
        inArray(mailOutbox.status, ['sent', 'failed', 'skipped']),
        sql`${mailOutbox.finishedAt} < ${now - MAIL_LIMITS.keepRowDays * DAY_MS}`,
      ),
    )
  await db.delete(mailBlocks).where(sql`${mailBlocks.expiresAt} IS NOT NULL AND ${mailBlocks.expiresAt} < ${now}`)
}
