// 退会（TK-5。SPEC v08 の 7.5、2a 章 X3）。申し込み・取り消し・下見（routes/account.ts）と、猶予の後の完全削除
// （cron/account-purge.ts）の中身。クラウド版（人ごとの組織の配置）だけで使う。セルフホスト（Access）には道が無い。
//
// 流れ:
//   1. 申し込む: 表 `account_deletions` に `pending` の行を足し、同じ取引で利用者を無効にする（`is_active = 0`）。
//      無効の人は、権限の判定・API キー・OAuth・メールのどれでも止まる（今の作りのまま）。画面の入口だけは、取り消しの
//      道を通す（auth/person.ts と app.ts の門）。
//   2. 猶予（30 日）の間なら取り消せる: 行を消し、申し込みで無効にした分だけ `is_active` を戻す。
//   3. 猶予が切れたら、定期実行が消す（`purgeAccount`）。重なっても1つだけが進む（`claim_id`）。途中で止まっても、
//      次の回が続きから進める（どの段も、何回しても同じ結果になる書き方）。
//
// 消すもの（X3 の (c)）と、残すもの（(a)(b)）:
//   - 消す: その人の人ごとの組織と、「組織ごと消す」と選んだチームの組織の中身（文書・版・添付・部屋の保存・フォルダ）。
//     中身は、今のごみ箱の完全削除の道（lib/trash.ts の `purgeArtifact`）で消す（部屋に「消す」を知らせ、R2 を消し、
//     D1 の行を最後に消す）。鍵、OAuth の許可（D1 と KV の両方）、同意の記録、ピン、反応、冪等キー、知らせ、
//     メールの控え（宛先・送った人・送らない宛先）、招待（招いた・受けた・その人あて）、その人への指名の共有、所属、
//     ログインの提供元の側の利用者（差し込み口 `deleteUser`）。利用者の行は、名前・メール・アイコン・設定・外の ID を
//     消し、ID だけを残す（`deleted_at` を入れる）。
//   - 残す: 監査の記録（書き換えを断る表。ID は残るが、人を指す値は利用者の行から消えるので「退会した人」としか分からない）。
//     ほかの人の組織に書いたコメント・版・出来事（書いた人の ID だけ。画面は「退会した人」と出す）。お金の記録は、
//     本体には無い（課金はクラウド版。TK-3）。
//   - クラウド版だけの表（運営の止め TK-4、規約への同意の記録 TK-6 など。本体の利用者の行へ外部キーを持たない）は、
//     ここでは名前を書かず、消しも数えもしない（SPEC v08 の 2f 章 F15: 同意の記録は退会の後も残す）。
//   - ほかの人のチームの組織で、その人が持ち主の文書は、その組織の生きている owner → 管理者 → メンバーの順の最初の人に
//     移す（監査 `artifact.owner.transfer`、理由 `account.delete`）。移す相手が居なければ、消す。
//
// 決まり:
//   - 監査の記録に、名前・メール・組織の名前を入れない（ID と数だけ）。
//   - 外へ出す要求の数は、定期実行の予算（`subrequests`・`budget`）に収める。足りなければ、そこで止めて、次の回に続ける。
//   - 記録（console）には、数とエラーの種類だけを出す。

import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { SYSTEM_ACTOR } from '../db/actor'
import {
  accountDeletions,
  apiKeys,
  approvals,
  artifacts,
  auditLog,
  commentReactions,
  folders,
  idempotencyKeys,
  invitations,
  mailBlocks,
  mailOutbox,
  notifications,
  oauthConsents,
  oauthGrants,
  orgMembers,
  orgs,
  pins,
  projectInvitations,
  projectMembers,
  questions,
  recentOpens,
  shares,
  uploadTickets,
  users,
} from '../db/schema'
import { emailHash } from '../mail/outbox'
import { auditWhenStatement } from './audit'
import { batchAll } from './d1'
import { PURGE_CLAIMED } from './storage'
import { PURGE_MIN_CALLS, purgeArtifact } from './trash'

const DAY_MS = 24 * 60 * 60 * 1000

/** 退会の猶予（SPEC v08 の 7.5）。 */
export const ACCOUNT_GRACE_MS = 30 * DAY_MS
/** 定期実行の1つが、1人を消している間の印の長さ。切れたら、次の回が続きから進める。 */
export const ACCOUNT_CLAIM_MS = 10 * 60 * 1000
/** 1回の定期実行で、退会の完全削除に使ってよい外への要求の数（無料の枠は 50。同じ時刻のほかの処理の分を残す）。 */
export const ACCOUNT_PURGE_BUDGET = 40
/** 1回の申し込みで「組織ごと消す」に選べる組織の数（1人が owner になれるチームの組織は 10 まで。TK-1a）。 */
export const MAX_DELETE_ORGS = 20
/** 消した人の外の ID の頭（`users.external_id`。同じ出どころ・同じ ID の一意の決まりを保ったまま、外の ID を消す）。 */
export const DELETED_EXTERNAL_PREFIX = 'deleted:'
/** ほかの組織で持ち物を移したときの、監査の理由。 */
export const ACCOUNT_TRANSFER_REASON = 'account.delete'

/** 生きている（外されておらず、無効でない）、その組織の owner のうち、`userId` でない人がいるか。 */
const otherLiveOwner = (orgColumn: ReturnType<typeof sql>, userId: string) => sql`EXISTS (
  SELECT 1 FROM "org_members" xo JOIN "users" xu ON xu."id" = xo."user_id"
  WHERE xo."org_id" = ${orgColumn} AND xo."user_id" <> ${userId} AND xo."removed_at" IS NULL
    AND xo."role" = 'owner' AND xu."is_active" = 1)`

// ---------------------------------------------------------------------------------------------
// 下見・申し込み・取り消し
// ---------------------------------------------------------------------------------------------

/** その人が owner の、消していない組織（人ごと・チーム）。`sole` は、ほかに生きている owner が居ない（チームだけ意味がある）。 */
export interface OwnedOrg {
  id: string
  name: string
  kind: 'personal' | 'team' | 'instance'
  sole: boolean
  /** 自分のほかの、外していないメンバー（ゲストを含む）の数。 */
  others: number
  /** 中の文書など（ごみ箱を含む）の数。 */
  items: number
}

export async function ownedOrgsOf(db: DrizzleD1Database, userId: string): Promise<OwnedOrg[]> {
  const rows = await db.all<{ id: string; name: string; kind: string; sole: number; others: number; items: number }>(
    sql`SELECT "orgs"."id" AS "id", "orgs"."name" AS "name", "orgs"."kind" AS "kind",
        CASE WHEN ${otherLiveOwner(sql`"orgs"."id"`, userId)} THEN 0 ELSE 1 END AS "sole",
        (SELECT count(*) FROM "org_members" om WHERE om."org_id" = "orgs"."id" AND om."removed_at" IS NULL
          AND om."user_id" <> ${userId}) AS "others",
        (SELECT count(*) FROM "artifacts" oa WHERE oa."org_id" = "orgs"."id") AS "items"
      FROM "org_members" m JOIN "orgs" ON "orgs"."id" = m."org_id"
      WHERE m."user_id" = ${userId} AND m."removed_at" IS NULL AND m."role" = 'owner' AND "orgs"."deleted_at" IS NULL
      ORDER BY "orgs"."personal_owner_id" IS NULL, "orgs"."created_at", "orgs"."id"`,
  )
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    kind: r.kind === 'personal' ? 'personal' : r.kind === 'team' ? 'team' : 'instance',
    sole: Number(r.sole) === 1,
    others: Number(r.others),
    items: Number(r.items),
  }))
}

/** 退会の確かめの窓に出す数（下見）。 */
export interface DeletionPreview {
  /** 自分だけが owner のチームの組織（先に渡すか、組織ごと消すかを選ぶ）。 */
  soleOwnedOrgs: { id: string; name: string; others: number; items: number }[]
  /** 人ごとの組織の中の文書など（ごみ箱を含む）。 */
  personalItems: number
  /** ほかの人のチームの組織で、自分が持ち主の文書など（その組織の人に移す）。 */
  ownedElsewhere: number
  /** 生きている API キーと、つないだエージェント（OAuth の許可）。 */
  keys: number
  agents: number
}

export async function deletionPreview(db: DrizzleD1Database, userId: string, now: number): Promise<DeletionPreview> {
  const owned = await ownedOrgsOf(db, userId)
  const sole = owned.filter((o) => o.kind === 'team' && o.sole)
  const personal = owned.filter((o) => o.kind === 'personal')
  const goneIds = JSON.stringify([...sole, ...personal].map((o) => o.id))
  const [counts] = await db.all<{ elsewhere: number; keys: number; agents: number }>(
    sql`SELECT
        (SELECT count(*) FROM "artifacts" a WHERE a."owner_id" = ${userId}
          AND a."org_id" NOT IN (SELECT "value" FROM json_each(${goneIds}))) AS "elsewhere",
        (SELECT count(*) FROM "api_keys" k WHERE k."user_id" = ${userId} AND k."revoked_at" IS NULL
          AND k."expires_at" > ${now}) AS "keys",
        (SELECT count(*) FROM "oauth_grants" g WHERE g."user_id" = ${userId} AND g."revoked_at" IS NULL
          AND g."expires_at" > ${now}) AS "agents"`,
  )
  return {
    soleOwnedOrgs: sole.map((o) => ({ id: o.id, name: o.name, others: o.others, items: o.items })),
    personalItems: personal.reduce((n, o) => n + o.items, 0),
    ownedElsewhere: Number(counts?.elsewhere ?? 0),
    keys: Number(counts?.keys ?? 0),
    agents: Number(counts?.agents ?? 0),
  }
}

/** 猶予の間の申し込み（`pending`）。無ければ null。 */
export async function pendingDeletionOf(
  db: DrizzleD1Database,
  userId: string,
): Promise<{ requestedAt: number; purgeAt: number } | null> {
  const [row] = await db
    .select({ requestedAt: accountDeletions.requestedAt, purgeAfter: accountDeletions.purgeAfter })
    .from(accountDeletions)
    .where(and(eq(accountDeletions.userId, userId), eq(accountDeletions.state, 'pending')))
    .limit(1)
  return row ? { requestedAt: row.requestedAt, purgeAt: row.purgeAfter } : null
}

export type RequestResult =
  | { ok: true; requestedAt: number; purgeAt: number }
  /** もう申し込んである（または、もう消した・無効の人）。 */
  | { ok: false; reason: 'not_active' }
  /** 自分だけが owner のチームの組織のうち、「組織ごと消す」に選んでいないものがある（または、選べないものを選んだ）。 */
  | { ok: false; reason: 'orgs_unresolved'; orgs: { id: string; name: string }[] }

/**
 * 退会を申し込む。`deleteOrgIds` は、自分だけが owner のチームの組織の全部（先に渡したものは入れない）。
 * 1つの取引で: 監査 → 申し込みの行を足す（その人が生きていて、まだ申し込んでおらず、選んでいない「自分だけが owner」の
 * 組織が無いときだけ。監査も同じ条件）→ 利用者を無効にする。条件は全部、書く文の中で見る（読んでから書く、をしない）。
 */
export async function requestAccountDeletion(
  db: DrizzleD1Database,
  input: { userId: string; deleteOrgIds: readonly string[]; now: number },
): Promise<RequestResult> {
  const { userId, now } = input
  const wanted = [...new Set(input.deleteOrgIds)]
  // 選べるのは、自分だけが owner の、消していないチームの組織だけ（先回りの確かめ。最後に決めるのは下の文の条件）。
  const owned = await ownedOrgsOf(db, userId)
  const soleTeams = owned.filter((o) => o.kind === 'team' && o.sole)
  const soleIds = new Set(soleTeams.map((o) => o.id))
  const missing = soleTeams.filter((o) => !wanted.includes(o.id))
  if (missing.length > 0 || wanted.some((id) => !soleIds.has(id))) {
    return { ok: false, reason: 'orgs_unresolved', orgs: missing.map((o) => ({ id: o.id, name: o.name })) }
  }
  const json = JSON.stringify(wanted)
  const purgeAt = now + ACCOUNT_GRACE_MS
  // 書く時にも「選んでいない、自分だけが owner のチームの組織が無い」こと（間に組織を作った・渡された、を拾う）。
  const unresolved = sql`EXISTS (
    SELECT 1 FROM "org_members" um JOIN "orgs" ON "orgs"."id" = um."org_id"
    WHERE um."user_id" = ${userId} AND um."removed_at" IS NULL AND um."role" = 'owner'
      AND "orgs"."kind" = 'team' AND "orgs"."deleted_at" IS NULL
      AND "orgs"."id" NOT IN (SELECT "value" FROM json_each(${json}))
      AND NOT ${otherLiveOwner(sql`"orgs"."id"`, userId)})`
  // 申し込める条件（書く文の条件）。監査はこの条件で、足す文より前に入れる（同じ取引。記録が入る ⇔ 行が入る。
  // 同じミリ秒に2回来ても、後の取引では行がもうあるので、どちらも入らない）。
  const eligible = sql`${users.id} = ${userId} AND ${users.isActive} = 1 AND ${users.deletedAt} IS NULL
    AND NOT EXISTS (SELECT 1 FROM "account_deletions" d WHERE d."user_id" = ${userId})
    AND NOT ${unresolved}`
  const [, rows] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: null,
        actor: { actorVia: 'session', actorUserId: userId, actorCredentialId: null, requestedBy: null },
        action: 'account.deletion.request',
        targetType: 'user',
        targetId: userId,
        detail: { purgeAt, deleteOrgs: wanted.length },
        now,
      },
      users,
      eligible,
    ),
    db
      .insert(accountDeletions)
      .select(
        db
          .select({
            userId: users.id,
            state: sql<'pending'>`'pending'`.as('state'),
            requestedAt: sql<number>`${now}`.as('requested_at'),
            purgeAfter: sql<number>`${purgeAt}`.as('purge_after'),
            deleteOrgIds: sql<string>`${json}`.as('delete_org_ids'),
            claimId: sql<null>`NULL`.as('claim_id'),
            claimedUntil: sql<null>`NULL`.as('claimed_until'),
            externalDeletedAt: sql<null>`NULL`.as('external_deleted_at'),
            finishedAt: sql<null>`NULL`.as('finished_at'),
          })
          .from(users)
          .where(eligible),
      )
      .returning({ userId: accountDeletions.userId }),
    db
      .update(users)
      .set({ isActive: false, deactivatedAt: now, updatedAt: now })
      .where(
        sql`${users.id} = ${userId} AND EXISTS (SELECT 1 FROM "account_deletions" d WHERE d."user_id" = ${userId}
          AND d."state" = 'pending' AND d."requested_at" = ${now})`,
      ),
  ] as const)
  if ((rows as unknown[]).length === 1) return { ok: true, requestedAt: now, purgeAt }
  // 断った理由を分ける（先に申し込んであるか、間に組織が増えたか）。
  const again = (await ownedOrgsOf(db, userId)).filter((o) => o.kind === 'team' && o.sole && !wanted.includes(o.id))
  if (again.length > 0) {
    return { ok: false, reason: 'orgs_unresolved', orgs: again.map((o) => ({ id: o.id, name: o.name })) }
  }
  return { ok: false, reason: 'not_active' }
}

export type CancelResult = 'cancelled' | 'not_pending'

/**
 * 退会を取り消す（猶予の間だけ。もう消し始めたら取り消せない）。1つの取引で: 監査 → 申し込みで無効にした分だけ
 * 利用者を戻す（無効にした時刻が申し込みの時刻と同じとき）→ 行を消す。
 */
export async function cancelAccountDeletion(
  db: DrizzleD1Database,
  input: { userId: string; now: number },
): Promise<CancelResult> {
  const { userId, now } = input
  const live = and(
    eq(accountDeletions.userId, userId),
    eq(accountDeletions.state, 'pending'),
    sql`${accountDeletions.purgeAfter} > ${now}`,
  )
  const [, , removed] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: null,
        actor: { actorVia: 'session', actorUserId: userId, actorCredentialId: null, requestedBy: null },
        action: 'account.deletion.cancel',
        targetType: 'user',
        targetId: userId,
        now,
      },
      accountDeletions,
      live,
    ),
    db
      .update(users)
      .set({ isActive: true, deactivatedAt: null, updatedAt: now })
      .where(
        sql`${users.id} = ${userId} AND ${users.isActive} = 0 AND ${users.deletedAt} IS NULL AND ${users.deactivatedAt} = (
          SELECT d."requested_at" FROM "account_deletions" d WHERE d."user_id" = ${userId} AND d."state" = 'pending'
            AND d."purge_after" > ${now})`,
      ),
    db.delete(accountDeletions).where(live).returning({ userId: accountDeletions.userId }),
  ] as const)
  return removed.length === 1 ? 'cancelled' : 'not_pending'
}

// ---------------------------------------------------------------------------------------------
// 完全削除（猶予の後。cron/account-purge.ts）
// ---------------------------------------------------------------------------------------------

export interface AccountPurgeDeps {
  db: DrizzleD1Database
  bucket: R2Bucket
  /** OAuth のライブラリの保存先（`grant:<利用者>:…`・`token:<利用者>:…`）。 */
  oauthKv: KVNamespace
  /** 部屋に「完全に消す」を知らせる（lib/trash.ts と同じ）。 */
  notifyPurged(artifactId: string): Promise<{ delivered: boolean }>
  /** ログインの提供元の側の利用者を消す。差し込みに無ければ null。 */
  deleteExternal: ((externalId: string) => Promise<{ ok: true } | { ok: false; reason: string }>) | null
  now: number
  /** これまでに外へ出した要求の数。 */
  subrequests(): number
  /** この回に使ってよい要求の数。 */
  budget: number
}

/** 消している1人（申し込みの行から）。 */
export interface ClaimedDeletion {
  userId: string
  claimId: string
  deleteOrgIds: string[]
  externalDeletedAt: number | null
}

export type AccountPurgeOutcome =
  | { outcome: 'done'; artifacts: number; remains: Record<string, number>; external: 'deleted' | 'unsupported' }
  /** 予算に届いた、部屋に届かなかった、提供元に聞けなかった（次の回が続ける）。 */
  | { outcome: 'partial'; artifacts: number; stage: string; reason?: string }

const readOrgIds = (value: unknown): string[] => {
  const parsed = typeof value === 'string' ? safeJson(value) : value
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, MAX_DELETE_ORGS) : []
}
const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** 猶予の切れた申し込みを、古い順に（消している途中で印の切れたものを含む）。 */
export async function dueDeletions(db: DrizzleD1Database, now: number, limit: number): Promise<string[]> {
  const rows = await db.all<{ user_id: string }>(
    sql`SELECT "user_id" FROM "account_deletions"
      WHERE "purge_after" <= ${now}
        AND ("state" = 'pending' OR ("state" = 'purging' AND ("claimed_until" IS NULL OR "claimed_until" < ${now})))
      ORDER BY "purge_after", "user_id" LIMIT ${limit}`,
  )
  return rows.map((r) => String(r.user_id))
}

/**
 * 1人を消す印を取る（1つの取引）。初めて取るとき（`pending` から）だけ、監査に「始めた」を足す。
 * ほかの回が持っている（印の期限の内）、まだ猶予の内、取り消した、もう消し終えた、なら null。
 */
export async function claimDeletion(
  db: DrizzleD1Database,
  userId: string,
  now: number,
  claimId: string = crypto.randomUUID(),
): Promise<ClaimedDeletion | null> {
  const first = and(
    eq(accountDeletions.userId, userId),
    eq(accountDeletions.state, 'pending'),
    sql`${accountDeletions.purgeAfter} <= ${now}`,
  )
  const [, claimed] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: null,
        actor: SYSTEM_ACTOR,
        action: 'account.purge',
        targetType: 'user',
        targetId: userId,
        detail: { stage: 'started' },
        now,
      },
      accountDeletions,
      first,
    ),
    db
      .update(accountDeletions)
      .set({ state: 'purging', claimId, claimedUntil: now + ACCOUNT_CLAIM_MS })
      .where(
        sql`${accountDeletions.userId} = ${userId} AND ${accountDeletions.purgeAfter} <= ${now}
          AND (${accountDeletions.state} = 'pending' OR (${accountDeletions.state} = 'purging'
            AND (${accountDeletions.claimedUntil} IS NULL OR ${accountDeletions.claimedUntil} < ${now})))`,
      )
      .returning({
        deleteOrgIds: accountDeletions.deleteOrgIds,
        externalDeletedAt: accountDeletions.externalDeletedAt,
      }),
  ] as const)
  const row = claimed[0]
  if (!row) return null
  return {
    userId,
    claimId,
    deleteOrgIds: readOrgIds(row.deleteOrgIds),
    externalDeletedAt: row.externalDeletedAt ?? null,
  }
}

/** 印を手放す（途中で止めたとき。次の回が、すぐ続きから取れる）。 */
export async function releaseDeletion(db: DrizzleD1Database, claim: ClaimedDeletion): Promise<void> {
  await db
    .update(accountDeletions)
    .set({ claimedUntil: 0 })
    .where(
      and(
        eq(accountDeletions.userId, claim.userId),
        eq(accountDeletions.state, 'purging'),
        eq(accountDeletions.claimId, claim.claimId),
      ),
    )
}

/**
 * 消す組織: その人の人ごとの組織と、申し込みで選んだチームの組織のうち、まだその人だけが owner のもの（もう消し始めた
 * もの＝`deleted_at` が入ったものを含む。続きのため）。猶予の間に、ほかの人が owner になった組織は消さない（その人は
 * 抜けるだけ）。
 */
export async function targetOrgIds(db: DrizzleD1Database, userId: string, deleteOrgIds: readonly string[]) {
  const json = JSON.stringify(deleteOrgIds)
  const rows = await db.all<{ id: string }>(
    sql`SELECT "orgs"."id" AS "id" FROM "orgs"
      WHERE ("orgs"."kind" = 'personal' AND "orgs"."personal_owner_id" = ${userId})
        OR ("orgs"."kind" = 'team' AND "orgs"."id" IN (SELECT "value" FROM json_each(${json}))
          AND ("orgs"."deleted_at" IS NOT NULL OR (
            EXISTS (SELECT 1 FROM "org_members" tm WHERE tm."org_id" = "orgs"."id" AND tm."user_id" = ${userId}
              AND tm."removed_at" IS NULL AND tm."role" = 'owner')
            AND NOT ${otherLiveOwner(sql`"orgs"."id"`, userId)})))
      ORDER BY "orgs"."id"`,
  )
  return rows.map((r) => String(r.id))
}

/** ほかの組織で、持ち物を移す相手（生きている owner → 管理者 → メンバー。古い順）。無ければ NULL。 */
const recipientSql = (userId: string) => sql`(
  SELECT rm."user_id" FROM "org_members" rm JOIN "users" ru ON ru."id" = rm."user_id"
  WHERE rm."org_id" = "artifacts"."org_id" AND rm."user_id" <> ${userId} AND rm."removed_at" IS NULL
    AND rm."role" IN ('owner', 'admin', 'member') AND ru."is_active" = 1
  ORDER BY CASE rm."role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, rm."created_at", rm."user_id"
  LIMIT 1)`

/**
 * 1人を消す（印を持っている間に呼ぶ）。どの段も、何回しても同じ結果。予算に届いたら `partial` で返す（印は呼ぶ側が手放す）。
 * 段: 組織を閉じる → ほかの組織の持ち物を移す → 中身を消す（ごみ箱の完全削除の道）→ KV の許可 → 提供元の利用者 →
 * 最後の1つの取引（人に結びつく行を消し、利用者の行の値を消し、終わりの印と監査）→ 数え直す。
 */
export async function purgeAccount(deps: AccountPurgeDeps, claim: ClaimedDeletion): Promise<AccountPurgeOutcome> {
  const { db, now } = deps
  const userId = claim.userId
  const left = () => deps.budget - deps.subrequests()
  let purgedCount = 0
  const partial = (stage: string, reason?: string): AccountPurgeOutcome => ({
    outcome: 'partial',
    artifacts: purgedCount,
    stage,
    ...(reason ? { reason } : {}),
  })

  // 0. 利用者の行（メールは、送らない宛先と招待の照合に要る。外の ID は提供元の利用者を消すのに要る）。
  const [user] = await db.all<{ email: string | null; external_id: string; deleted_at: number | null }>(
    sql`SELECT "email", "external_id", "deleted_at" FROM "users" WHERE "id" = ${userId}`,
  )
  if (!user) return partial('user', 'missing')

  // 1. 組織を閉じる（消す組織: 消した印・名前を空に・メンバーを外す・招待を取り消し・送っていない招待のメールを止める・
  //    中身に削除中の印・フォルダを消す）。何回しても同じ。
  const targets = await targetOrgIds(db, userId, claim.deleteOrgIds)
  const tj = JSON.stringify(targets)
  const inTargets = (column: ReturnType<typeof sql>) => sql`${column} IN (SELECT "value" FROM json_each(${tj}))`
  if (targets.length > 0) {
    await batchAll(db, [
      db
        .update(orgs)
        .set({ deletedAt: sql`COALESCE(${orgs.deletedAt}, ${now})`, name: '', updatedAt: now })
        .where(sql`${inTargets(sql`${orgs.id}`)} AND (${orgs.deletedAt} IS NULL OR ${orgs.name} <> '')`),
      db
        .update(mailOutbox)
        .set({ status: 'skipped', finishedAt: now, lastError: 'org_deleted' })
        .where(sql`${mailOutbox.status} = 'pending' AND ${inTargets(sql`${mailOutbox.orgId}`)}`),
      db
        .update(invitations)
        .set({ revokedAt: now, revokedBy: userId })
        .where(
          sql`${inTargets(sql`${invitations.orgId}`)} AND ${invitations.revokedAt} IS NULL AND ${invitations.acceptedAt} IS NULL`,
        ),
      db
        .update(projectInvitations)
        .set({ revokedAt: now, revokedBy: userId })
        .where(
          sql`${inTargets(sql`${projectInvitations.orgId}`)} AND ${projectInvitations.revokedAt} IS NULL AND ${projectInvitations.acceptedAt} IS NULL`,
        ),
      db
        .update(orgMembers)
        .set({ removedAt: now })
        .where(sql`${inTargets(sql`${orgMembers.orgId}`)} AND ${orgMembers.removedAt} IS NULL`),
      db
        .update(artifacts)
        .set({ deletedAt: PURGE_CLAIMED })
        .where(
          sql`${inTargets(sql`${artifacts.orgId}`)} AND (${artifacts.deletedAt} IS NULL OR ${artifacts.deletedAt} <> ${PURGE_CLAIMED})`,
        ),
      db.delete(folders).where(inTargets(sql`${folders.orgId}`)),
    ] as const)
  }

  // 2. ほかの組織の持ち物を移す（相手が居なければ、削除中の印を付けて、3で消す）。監査は移す文より前（同じ条件）。
  const elsewhere = sql`${artifacts.ownerId} = ${userId} AND NOT ${inTargets(sql`${artifacts.orgId}`)}
    AND (${artifacts.deletedAt} IS NULL OR ${artifacts.deletedAt} <> ${PURGE_CLAIMED})`
  const recipient = recipientSql(userId)
  await batchAll(db, [
    db.insert(auditLog).select(
      db
        .select({
          id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
          orgId: sql<string>`${artifacts.orgId}`.as('org_id'),
          actorVia: sql<'system'>`'system'`.as('actor_via'),
          actorUserId: sql<null>`NULL`.as('actor_user_id'),
          actorCredentialId: sql<null>`NULL`.as('actor_credential_id'),
          requestedBy: sql<null>`NULL`.as('requested_by'),
          action: sql<string>`'artifact.owner.transfer'`.as('action'),
          targetType: sql<string>`'artifact'`.as('target_type'),
          targetId: sql<string>`${artifacts.id}`.as('target_id'),
          artifactId: sql<string>`${artifacts.id}`.as('artifact_id'),
          detail: sql<unknown>`json_object('from', ${userId}, 'to', ${recipient}, 'reason', ${ACCOUNT_TRANSFER_REASON},
            'trashed', json(CASE WHEN ${artifacts.deletedAt} IS NULL THEN 'false' ELSE 'true' END))`.as('detail'),
          createdAt: sql<number>`${now}`.as('created_at'),
        })
        .from(artifacts)
        .where(sql`${elsewhere} AND ${recipient} IS NOT NULL`),
    ),
    db
      .update(artifacts)
      .set({ ownerId: sql`${recipient}`, updatedAt: now })
      .where(sql`${elsewhere} AND ${recipient} IS NOT NULL`),
    db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(sql`${elsewhere} AND ${recipient} IS NULL`),
  ] as const)

  // 3. 中身を消す（今のごみ箱の完全削除の道。部屋 → R2 → D1）。予算に収まるだけ。
  const seen = new Set<string>()
  while (true) {
    if (left() < PURGE_MIN_CALLS + 1) return partial('artifacts', 'budget')
    const page = await db.all<{ id: string; org_id: string }>(
      sql`SELECT "id", "org_id" FROM "artifacts"
        WHERE "deleted_at" = ${PURGE_CLAIMED} AND (${inTargets(sql`"org_id"`)} OR "owner_id" = ${userId})
        ORDER BY "id" LIMIT 20`,
    )
    if (page.length === 0) break
    // 同じ行が2度出た（消したはずが残った）なら、空回りせずに次の回へ回す。
    if (page.some((a) => seen.has(String(a.id)))) return partial('artifacts', 'stuck')
    for (const a of page) {
      seen.add(String(a.id))
      // 1ページも消せない予算なら、次の回へ（1つが大きくても、purgeArtifact が続きの位置を残して少しずつ進める）。
      if (left() < PURGE_MIN_CALLS + 1) return partial('artifacts', 'budget')
      let outcome: Awaited<ReturnType<typeof purgeArtifact>>
      try {
        outcome = await purgeArtifact(
          { db, bucket: deps.bucket, notifyPurged: deps.notifyPurged, now, subrequests: deps.subrequests },
          { id: String(a.id), orgId: String(a.org_id) },
          SYSTEM_ACTOR,
          'account',
          { maxCalls: left() - 1 },
        )
      } catch (err) {
        return partial('artifacts', err instanceof Error ? err.name : 'error')
      }
      if (outcome === 'purged' || outcome === 'skipped') {
        if (outcome === 'purged') purgedCount++
        continue
      }
      return partial('artifacts', outcome)
    }
  }

  // 4. OAuth のライブラリの保存先（KV）。許可と券の鍵を、その人の頭で探して消す。KV の一覧は、消した直後にも古い鍵を
  //    返すことがある（結果の整う遅れ）ので、続きの印（cursor）で1回ずつ読み進める（読み直して空回りしない）。
  for (const prefix of [`grant:${userId}:`, `token:${userId}:`]) {
    let cursor: string | undefined
    while (true) {
      if (left() < 3) return partial('oauth_kv', 'budget')
      const listed = await deps.oauthKv.list({ prefix, limit: 100, ...(cursor ? { cursor } : {}) })
      for (const key of listed.keys) {
        if (left() < 2) return partial('oauth_kv', 'budget')
        await deps.oauthKv.delete(key.name)
      }
      if (listed.list_complete || listed.keys.length === 0) break
      cursor = (listed as { cursor?: string }).cursor
      if (!cursor) break
    }
  }

  // 5. ログインの提供元の側の利用者（消し終えるまで、利用者の行の外の ID を消さない）。
  let external: 'deleted' | 'unsupported' = 'deleted'
  if (claim.externalDeletedAt === null && !user.external_id.startsWith(DELETED_EXTERNAL_PREFIX)) {
    if (deps.deleteExternal === null) {
      external = 'unsupported'
    } else {
      if (left() < 3) return partial('external', 'budget')
      let result: { ok: true } | { ok: false; reason: string }
      try {
        result = await deps.deleteExternal(user.external_id)
      } catch {
        result = { ok: false, reason: 'threw' }
      }
      // 答えの形を確かめ直す（`ok === true` のときだけ消せたとする）。
      if (result?.ok !== true)
        return partial('external', typeof result?.reason === 'string' ? result.reason : 'unreadable')
      await db
        .update(accountDeletions)
        .set({ externalDeletedAt: now })
        .where(and(eq(accountDeletions.userId, userId), isNull(accountDeletions.externalDeletedAt)))
    }
  }

  // 6. 最後の1つの取引。人に結びつく行を消し、利用者の行の値を消し、終わりの印と監査を入れる。
  if (left() < 3) return partial('final', 'budget')
  const hash = user.email ? await emailHash(user.email) : null
  const done = and(
    eq(accountDeletions.userId, userId),
    eq(accountDeletions.state, 'purging'),
    eq(accountDeletions.claimId, claim.claimId),
  )
  const blockKeys = hash === null ? [`u:${userId}`] : [`u:${userId}`, `e:${hash}`]
  await batchAll(db, [
    db.delete(apiKeys).where(eq(apiKeys.userId, userId)),
    db.delete(oauthGrants).where(eq(oauthGrants.userId, userId)),
    db.delete(oauthConsents).where(eq(oauthConsents.userId, userId)),
    // エージェントの上げる券（TD-6）。鍵と許可が消えれば使えないが、行に人の ID が残らないように消す。
    db.delete(uploadTickets).where(or(eq(uploadTickets.actorUserId, userId), eq(uploadTickets.requestedBy, userId))),
    db.delete(pins).where(eq(pins.userId, userId)),
    // 最後に開いた時刻（左のメニューの「最近使ったもの」）。ピン留めと同じ、本人だけの印。
    db.delete(recentOpens).where(eq(recentOpens.userId, userId)),
    db.delete(commentReactions).where(eq(commentReactions.userId, userId)),
    db.delete(idempotencyKeys).where(eq(idempotencyKeys.userId, userId)),
    db.delete(notifications).where(eq(notifications.recipientId, userId)),
    db
      .delete(mailOutbox)
      .where(
        or(
          eq(mailOutbox.recipientUserId, userId),
          eq(mailOutbox.actorUserId, userId),
          eq(mailOutbox.checkUserId, userId),
          hash === null ? undefined : eq(mailOutbox.recipientEmailHash, hash),
        ),
      ),
    db
      .delete(mailBlocks)
      .where(or(inArray(mailBlocks.recipientKey, blockKeys), eq(mailBlocks.scope, `from:${userId}`))),
    db
      .delete(invitations)
      .where(
        or(
          eq(invitations.invitedBy, userId),
          eq(invitations.acceptedBy, userId),
          hash === null ? undefined : eq(invitations.emailHash, hash),
        ),
      ),
    // プロジェクトの招待も同じ決まりで消す（招いた・受けた・宛先がその人）。プロジェクトのメンバーの行も消す。
    db
      .delete(projectInvitations)
      .where(
        or(
          eq(projectInvitations.invitedBy, userId),
          eq(projectInvitations.acceptedBy, userId),
          hash === null ? undefined : eq(projectInvitations.emailHash, hash),
        ),
      ),
    db.delete(projectMembers).where(eq(projectMembers.userId, userId)),
    db.delete(shares).where(and(eq(shares.subjectType, 'user'), eq(shares.subjectId, userId))),
    db.delete(orgMembers).where(eq(orgMembers.userId, userId)),
    // その人（のエージェント）が頼んで、まだ決まっていない承認と、答えを待つ質問は、期限切れにする（ほかの人の画面に、
    // 決められないものとして残さない。行と「だれが」の ID は残す）。
    db
      .update(approvals)
      .set({ status: 'expired' })
      .where(
        and(eq(approvals.status, 'pending'), or(eq(approvals.actorUserId, userId), eq(approvals.requestedBy, userId))),
      ),
    db
      .update(questions)
      .set({ status: 'expired' })
      .where(
        and(eq(questions.status, 'pending'), or(eq(questions.actorUserId, userId), eq(questions.requestedBy, userId))),
      ),
    db
      .update(users)
      .set({
        email: null,
        name: null,
        avatarUrl: null,
        preferences: null,
        emailCheckedAt: null,
        externalId: sql`${DELETED_EXTERNAL_PREFIX} || ${users.id}`,
        isActive: false,
        deletedAt: sql`COALESCE(${users.deletedAt}, ${now})`,
        updatedAt: now,
      })
      .where(eq(users.id, userId)),
    auditWhenStatement(
      db,
      {
        orgId: null,
        actor: SYSTEM_ACTOR,
        action: 'account.purge',
        targetType: 'user',
        targetId: userId,
        detail: { stage: 'done', orgs: targets.length, external },
        now,
      },
      accountDeletions,
      done,
    ),
    db.update(accountDeletions).set({ state: 'done', finishedAt: now, claimId: null, claimedUntil: null }).where(done),
  ] as const)

  // 7. 数え直す（残るのは、決めて残すもの＝監査の記録と、ほかの人の組織のコメント・版・出来事の ID だけ）。
  const remains = await countAccountRemains(db, deps.oauthKv, userId, { orgIds: targets, emailHash: hash })
  return { outcome: 'done', artifacts: purgedCount, remains, external }
}

// ---------------------------------------------------------------------------------------------
// 数える（完全削除の終わりの確かめと、テスト）
// ---------------------------------------------------------------------------------------------

/**
 * その人のものが、どこに何行残っているか（消し終えた後は、全部 0 のはず）。数えないもの（X3 で残すと決めたもの）:
 * 監査の記録、ほかの人の組織に書いたコメント・スレッド・版・出来事・承認・質問の「だれが」の ID、作った・取り消した・
 * 直した人の ID（`created_by` など）。R2 と部屋の保存は、文書ごとの完全削除が消す（文書の行が無くなる＝`artifacts` の数）。
 * `orgIds` は消した組織（人ごと・チーム）、`emailHash` は消す前のメールの印（あれば、メールあての控えも数える）。
 */
export async function countAccountRemains(
  db: DrizzleD1Database,
  oauthKv: KVNamespace | null,
  userId: string,
  extra: { orgIds?: readonly string[]; emailHash?: string | null } = {},
): Promise<Record<string, number>> {
  const oj = JSON.stringify(extra.orgIds ?? [])
  const hash = extra.emailHash ?? null
  const [row] = await db.all<Record<string, number>>(
    sql`SELECT
      (SELECT count(*) FROM "users" WHERE "id" = ${userId} AND ("email" IS NOT NULL OR "name" IS NOT NULL
        OR "avatar_url" IS NOT NULL OR "preferences" IS NOT NULL OR "email_checked_at" IS NOT NULL
        OR substr("external_id", 1, ${DELETED_EXTERNAL_PREFIX.length}) <> ${DELETED_EXTERNAL_PREFIX}
        OR "deleted_at" IS NULL OR "is_active" <> 0)) AS "user_values",
      (SELECT count(*) FROM "org_members" WHERE "user_id" = ${userId}) AS "org_members",
      (SELECT count(*) FROM "orgs" WHERE ("id" IN (SELECT "value" FROM json_each(${oj})) OR "personal_owner_id" = ${userId})
        AND ("deleted_at" IS NULL OR "name" <> '')) AS "orgs_open",
      (SELECT count(*) FROM "artifacts" WHERE "owner_id" = ${userId}
        OR "org_id" IN (SELECT "value" FROM json_each(${oj}))
        OR "org_id" IN (SELECT "id" FROM "orgs" WHERE "personal_owner_id" = ${userId})) AS "artifacts",
      (SELECT count(*) FROM "folders" WHERE "org_id" IN (SELECT "value" FROM json_each(${oj}))
        OR "org_id" IN (SELECT "id" FROM "orgs" WHERE "personal_owner_id" = ${userId})) AS "folders",
      (SELECT count(*) FROM "api_keys" WHERE "user_id" = ${userId}) AS "api_keys",
      (SELECT count(*) FROM "oauth_grants" WHERE "user_id" = ${userId}) AS "oauth_grants",
      (SELECT count(*) FROM "oauth_consents" WHERE "user_id" = ${userId}) AS "oauth_consents",
      (SELECT count(*) FROM "pins" WHERE "user_id" = ${userId}) AS "pins",
      (SELECT count(*) FROM "recent_opens" WHERE "user_id" = ${userId}) AS "recent_opens",
      (SELECT count(*) FROM "comment_reactions" WHERE "user_id" = ${userId}) AS "comment_reactions",
      (SELECT count(*) FROM "idempotency_keys" WHERE "user_id" = ${userId}) AS "idempotency_keys",
      (SELECT count(*) FROM "upload_tickets" WHERE "actor_user_id" = ${userId} OR "requested_by" = ${userId})
        AS "upload_tickets",
      (SELECT count(*) FROM "notifications" WHERE "recipient_id" = ${userId}) AS "notifications",
      (SELECT count(*) FROM "mail_outbox" WHERE "recipient_user_id" = ${userId} OR "actor_user_id" = ${userId}
        OR "check_user_id" = ${userId} OR "recipient_email_hash" = ${hash}) AS "mail_outbox",
      (SELECT count(*) FROM "mail_blocks" WHERE "recipient_key" = ${`u:${userId}`} OR "scope" = ${`from:${userId}`}
        OR "recipient_key" = ${hash === null ? null : `e:${hash}`}) AS "mail_blocks",
      (SELECT count(*) FROM "invitations" WHERE "invited_by" = ${userId} OR "accepted_by" = ${userId}
        OR "email_hash" = ${hash}) AS "invitations",
      (SELECT count(*) FROM "project_invitations" WHERE "invited_by" = ${userId} OR "accepted_by" = ${userId}
        OR "email_hash" = ${hash}) AS "project_invitations",
      (SELECT count(*) FROM "project_members" WHERE "user_id" = ${userId}) AS "project_members",
      (SELECT count(*) FROM "shares" WHERE "subject_type" = 'user' AND "subject_id" = ${userId}) AS "shares",
      (SELECT count(*) FROM "approvals" WHERE "status" = 'pending'
        AND ("actor_user_id" = ${userId} OR "requested_by" = ${userId})) AS "approvals_pending",
      (SELECT count(*) FROM "questions" WHERE "status" = 'pending'
        AND ("actor_user_id" = ${userId} OR "requested_by" = ${userId})) AS "questions_pending"`,
  )
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(row ?? {})) out[key] = Number(value)
  if (oauthKv) {
    // 一覧は消した直後にも古い鍵を返しうるので、出た鍵は読んで確かめる（同じ場所での読みは、消した結果がすぐ見える）。
    // 読む数は 20 まで（それより多く出たら、出た数をそのまま残りとして数える）。
    let kv = 0
    for (const prefix of [`grant:${userId}:`, `token:${userId}:`]) {
      const keys = (await oauthKv.list({ prefix, limit: 1000 })).keys
      if (keys.length > 20) {
        kv += keys.length
        continue
      }
      for (const key of keys) if ((await oauthKv.get(key.name)) !== null) kv++
    }
    out.oauth_kv = kv
  }
  return out
}

/** 数えた結果の合計（0 なら、何も残っていない）。 */
export const totalRemains = (remains: Record<string, number>): number =>
  Object.values(remains).reduce((n, v) => n + v, 0)
