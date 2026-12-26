// 組織の所属（org_members）を変える、小さな関数。呼び方は、このフォルダの README.md。
//
//   1. 指名の共有の相手（T1-6a）: `namedShareTarget`、`addGuestIfAbsent`、`namedShareAllowedSql`
//      「指名で共有すると、相手は、その組織のゲストとして足される」（SPEC 9.1）。
//   2. 人を外す・ゲストに替える（T1-10）: `countOwnedArtifacts`、`changeMembership`
//      「その人が持ち主の文書があるときは、移す先のメンバーを選ばせ、同じ取引で持ち主を移す。選ばなければ断る」
//      （SPEC 9.1）。
//
// どれも、**読んでから書く、をしない**。断る条件は、書く文の中に持つ（1つの batch＝D1 では1つの取引）。
// 「してよい人か」は、先に権限の判定（../authz）で確かめる。ここは、行の決まりを守る側。

import { type SQL, type SQLWrapper, and, eq, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { inviteDomainOkSql, userEmailDomainSql } from '../authz/org-settings'
import { batchAll } from '../lib/d1'
import { appendEventForEachWhenStatement } from './comments'
import type { ActorColumns } from './actor'
import { type OrgMember, apiKeys, artifacts, auditLog, oauthGrants, orgMembers, orgs, shares, users } from './schema'

// ---------------------------------------------------------------------------------------------
// 1. 指名の共有の相手
// ---------------------------------------------------------------------------------------------

/** 指名の共有を、新しく作れない理由。 */
export type NamedShareBlock =
  /** 相手が、利用者として居ない・無効にされている。 */
  | 'user_unavailable'
  /** 相手は、この組織から外されている（戻すのは、管理者）。 */
  | 'removed'
  /** 相手は組織の外の人（所属が無い、またはゲスト）で、組織の外部共有がオフ。 */
  | 'external_sharing_off'
  /** 相手は組織の外の人で、そのメールのドメインを、組織の設定（招ける相手のドメイン。TC-3）が許していない。 */
  | 'domain_not_allowed'

export interface NamedShareTarget {
  /** その組織での、いまの役割。所属の行が無ければ null。 */
  role: OrgMember['role'] | null
  /** 外されているか。外された人は、指名しても戻らない。 */
  removed: boolean
  /** 組織の外の人か（所属が無い、またはゲスト）。 */
  outsider: boolean
  /** 組織の外部共有がオンか。 */
  externalSharingEnabled: boolean
  /** この相手に、指名の共有を、新しく作ってよいか。 */
  canShare: boolean
  /** 作れない理由（`canShare` が false のとき）。 */
  block: NamedShareBlock | null
}

/**
 * 「この相手に、指名の共有を、新しく作ってよいか」を、SQL の条件で（共有の行を足す文の `WHERE` に入れる。
 * 読んでから書く、をしないため）。決まり（SPEC 9.1）:
 *   - 相手は、有効な利用者。外された人には、作らない。
 *   - メンバー以上には、いつでも作れる。
 *   - **組織の外の人（所属が無い人、ゲスト）には、組織の外部共有がオンのときだけ**。
 *   - 組織の外の人には、組織の設定の「招ける相手のドメイン」（TC-3）に、その人のメールのドメインが入っているときだけ
 *     （制限が無ければ、いつも）。今ある共有は止めない（新しく作るのを止める）。
 */
export function namedShareAllowedSql(orgId: string, userId: string): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM "users" nu WHERE nu."id" = ${userId} AND nu."is_active" = 1)
    AND NOT EXISTS (
      SELECT 1 FROM "org_members" nm
      WHERE nm."org_id" = ${orgId} AND nm."user_id" = ${userId} AND nm."removed_at" IS NOT NULL
    )
    AND (
      EXISTS (
        SELECT 1 FROM "org_members" nm
        WHERE nm."org_id" = ${orgId} AND nm."user_id" = ${userId} AND nm."role" IN ('member', 'admin', 'owner')
      )
      OR (
        EXISTS (SELECT 1 FROM "orgs" no WHERE no."id" = ${orgId} AND no."external_sharing_enabled" = 1)
        AND ${inviteDomainOkSql(orgId, userEmailDomainSql(userId))}
      )
    )
  )`
}

/** 相手の、いまの様子を読む文（1行。組織が無ければ、行が無い）。 */
function namedShareTargetStatement(db: DrizzleD1Database, orgId: string, userId: string) {
  return db
    .select({
      externalSharingEnabled: orgs.externalSharingEnabled,
      // 招ける相手のドメイン（TC-3。読むのは authz/org-settings.ts）。相手のメールのドメインが入っているか。
      domainOk: sql<number>`${inviteDomainOkSql(sql`"orgs"."id"`, userEmailDomainSql(userId))}`.as('domain_ok'),
      userActive: sql<number | null>`(SELECT nu."is_active" FROM "users" nu WHERE nu."id" = ${userId})`.as(
        'user_active',
      ),
      role: sql<OrgMember['role'] | null>`(
        SELECT nm."role" FROM "org_members" nm WHERE nm."org_id" = "orgs"."id" AND nm."user_id" = ${userId}
      )`.as('member_role'),
      removedAt: sql<number | null>`(
        SELECT nm."removed_at" FROM "org_members" nm WHERE nm."org_id" = "orgs"."id" AND nm."user_id" = ${userId}
      )`.as('member_removed_at'),
    })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
}

type TargetRow = Awaited<ReturnType<typeof namedShareTargetStatement>>[number]

function toNamedShareTarget(row: TargetRow | undefined): NamedShareTarget {
  const role = row?.role ?? null
  const removed = (row?.removedAt ?? null) !== null
  const externalSharingEnabled = Boolean(row?.externalSharingEnabled)
  const outsider = role === null || role === 'guest'
  const block: NamedShareBlock | null =
    row === undefined || Number(row.userActive) !== 1
      ? 'user_unavailable'
      : removed
        ? 'removed'
        : outsider && !externalSharingEnabled
          ? 'external_sharing_off'
          : outsider && Number(row.domainOk) !== 1
            ? 'domain_not_allowed'
            : null
  return { role, removed, outsider, externalSharingEnabled, canShare: block === null, block }
}

/**
 * 指名の共有の相手の、いまの様子（読むだけ。問い合わせは1回）。画面が、相手を選ぶ前に聞くときに使う。
 * 共有を作るときは、これで確かめてから書くのではなく、`addGuestIfAbsent` か `namedShareAllowedSql` を使う。
 */
export async function namedShareTarget(
  db: DrizzleD1Database,
  orgId: string,
  userId: string,
): Promise<NamedShareTarget> {
  return toNamedShareTarget((await namedShareTargetStatement(db, orgId, userId))[0])
}

/**
 * 「所属が無ければ、guest で足す」の文。自分の batch（共有の行を足す文と同じ取引）に入れられる。
 * 足すのは、相手が有効な利用者で、**組織の外部共有がオンのとき**だけ（オフの間は、組織の外の人への指名の共有を
 * 新しく作れない）。もう所属の行がある人（外された人を含む）は、何も変えない。
 * 共有の行を足す文には、`namedShareAllowedSql` を条件として入れる（ここが足さなかったときに、共有だけが
 * できないように）。
 * `when` を渡すと、それも成り立つときだけ足す（fix 15。共有の経路は「この取引で共有の行を足せた」を渡し、
 * 共有を書けなかったのにゲストだけが増える、を作らない）。
 */
export function addGuestIfAbsentStatement(
  db: DrizzleD1Database,
  orgId: string,
  userId: string,
  now: number = Date.now(),
  when?: SQL,
) {
  return db
    .insert(orgMembers)
    .select(
      db
        .select({
          orgId: orgs.id,
          userId: users.id,
          role: sql<'guest'>`'guest'`.as('role'),
          createdAt: sql<number>`${now}`.as('created_at'),
          removedAt: sql<null>`NULL`.as('removed_at'),
        })
        .from(orgs)
        .innerJoin(users, eq(users.id, userId))
        .where(and(eq(orgs.id, orgId), eq(orgs.externalSharingEnabled, true), eq(users.isActive, true), when)),
    )
    .onConflictDoNothing()
}

export interface GuestResult extends NamedShareTarget {
  /** この呼び出しで、ゲストとして足したか。 */
  added: boolean
}

/**
 * 指名の共有の相手を、所属が無ければ guest で足し、いまの様子を返す。D1 への問い合わせは1回。
 * **`canShare` が false なら、共有を作らない**（`block` が理由。`external_sharing_off` は、理由を出して断る。
 * `removed` は「この人は外されています」と伝える）。
 *   - メンバーをゲストに下げない。ゲストをメンバーに上げない。外された人を戻さない。
 *   - 同時に呼ばれても、所属の行は1つ。
 */
export async function addGuestIfAbsent(
  db: DrizzleD1Database,
  orgId: string,
  userId: string,
  now: number = Date.now(),
): Promise<GuestResult> {
  const [before, , after] = await batchAll(db, [
    namedShareTargetStatement(db, orgId, userId),
    addGuestIfAbsentStatement(db, orgId, userId, now),
    namedShareTargetStatement(db, orgId, userId),
  ])
  const target = toNamedShareTarget(after[0])
  return { ...target, added: (before[0]?.role ?? null) === null && target.role !== null }
}

// ---------------------------------------------------------------------------------------------
// 2. 人を外す・ゲストに替える（持ち主を移す）
// ---------------------------------------------------------------------------------------------

/** その人が、その組織で持ち主になっている文書・ボードの数（ごみ箱の中も数える）。 */
export async function countOwnedArtifacts(db: DrizzleD1Database, orgId: string, userId: string): Promise<number> {
  const rows = await db
    .select({ owned: sql<number>`count(*)`.as('owned') })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.ownerId, userId)))
  return Number(rows[0]?.owned ?? 0)
}

/** 共有の取り消しの経路が足す出来事の名前（routes/shares.ts の `SHARE_CHANGED_EVENT` と同じ。テストが見張る）。 */
export const SHARE_CHANGED = 'share.changed'

export interface AccessRevocation {
  orgId: string
  /** 取り消す相手。 */
  userId: string
  /** だれが取り消したか（外す・戻す管理者）。監査と出来事に入る。 */
  actor: ActorColumns
  now: number
  /** これが成り立つときだけ、どの文も動く（所属を変える文と同じ条件。所属を変える文より前に流す）。 */
  when: SQL
  /** その人あての、その組織の文書への指名の共有を取り消すか。 */
  shares: boolean
  /** 本人の API キーと OAuth の許可を取り消すか（組織が1つの配置だけ）。 */
  credentials: boolean
  /** 監査の `reason`（`org.member.remove`・`org.member.restore`）。 */
  reason: string
}

/**
 * 人を外す・戻すときの、権限の取り消しの文（直しの一覧の 60。SPEC 9.1「人を外すことは、その組織での権限を
 * 全部止めること」）。外すとき（`changeMembership`）と、戻すとき（routes/org.ts の `restore`）が、同じ形で使う。
 *
 *   `before`（取り消しの前に流す。順も、この並び）:
 *     - 共有ごとに `share.revoke` の監査（理由つき）
 *     - 共有を取り消す文書ごとに出来事 `share.changed`（相手の種類と「狭めた」だけ。共有の取り消しの経路と同じ形）
 *     - その文書の `meta_rev` を 1 進める
 *     - （credentials）キーと許可ごとの監査
 *   `revokeShares`・`revokeKeys`・`revokeGrants`（RETURNING つき。取り消さないときも、0行の文として入れる。
 *     呼ぶ側が batch の結果を位置で読めるように）。
 *
 * どの文も `when` で縛る。所属を変える文と同じ条件を渡し、それより前に流せば、「所属が変わる ⇔ 取り消す」になる。
 */
export function accessRevocationStatements(db: DrizzleD1Database, o: AccessRevocation) {
  const { orgId, userId, actor, now, when, reason } = o
  const by = actor.actorUserId
  const on = (flag: boolean) => (flag ? sql`1 = 1` : sql`1 = 0`)
  const namedShareOfTarget = sql`"shares"."subject_type" = 'user' AND "shares"."subject_id" = ${userId}
    AND "shares"."revoked_at" IS NULL
    AND "shares"."artifact_id" IN (SELECT na."id" FROM "artifacts" na WHERE na."org_id" = ${orgId})`
  /** 共有を取り消す文書（取り消す前に読む）。 */
  const sharedArtifactIds = sql`SELECT s2."artifact_id" FROM "shares" s2 JOIN "artifacts" a2 ON a2."id" = s2."artifact_id"
    WHERE a2."org_id" = ${orgId} AND s2."subject_type" = 'user' AND s2."subject_id" = ${userId}
      AND s2."revoked_at" IS NULL`
  const audited = (columns: { action: string; targetType: string; targetId: SQL; artifactId: SQL; detail: SQL }) => ({
    id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
    orgId: sql<string>`${orgId}`.as('org_id'),
    actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
    actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
    actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
    requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
    action: sql<string>`${columns.action}`.as('action'),
    targetType: sql<string>`${columns.targetType}`.as('target_type'),
    targetId: sql<string>`${columns.targetId}`.as('target_id'),
    artifactId: sql<string | null>`${columns.artifactId}`.as('artifact_id'),
    detail: sql<unknown>`${columns.detail}`.as('detail'),
    createdAt: sql<number>`${now}`.as('created_at'),
  })
  const before: BatchItem<'sqlite'>[] = []
  if (o.shares) {
    before.push(
      // 共有ごとに1行（取り消しの経路と同じ言葉。理由つき）。
      db.insert(auditLog).select(
        db
          .select(
            audited({
              action: REMOVAL_REVOKE_AUDIT.share,
              targetType: 'share',
              targetId: sql`"shares"."id"`,
              artifactId: sql`"shares"."artifact_id"`,
              detail: sql`json_object('subjectType', 'user', 'role', "shares"."role", 'reason', ${reason})`,
            }),
          )
          .from(shares)
          .where(sql`${namedShareOfTarget} AND ${when}`),
      ),
      // 文書ごとに出来事 `share.changed`（相手の ID・メール・リンクの印は入れない）。
      appendEventForEachWhenStatement(
        db,
        {
          artifactIds: sharedArtifactIds,
          type: SHARE_CHANGED,
          payload: { subjectType: 'user', change: 'narrow' },
          actor,
        },
        when,
      ),
      // 共有が変わった文書の `meta_rev` を進める（前に出した承認・照合を無効にする。取り消しの経路と同じ）。
      db
        .update(artifacts)
        .set({ metaRev: sql`"meta_rev" + 1` })
        .where(sql`"artifacts"."id" IN (${sharedArtifactIds}) AND ${when}`),
    )
  }
  const revokeShares = db
    .update(shares)
    .set({ revokedAt: now, revokedBy: by, updatedAt: now })
    .where(sql`${on(o.shares)} AND ${namedShareOfTarget} AND ${when}`)
    .returning({ artifactId: shares.artifactId })
  const credentialWhen = (table: 'api_keys' | 'oauth_grants') =>
    sql`${sql.raw(`"${table}"`)}."user_id" = ${userId} AND ${sql.raw(`"${table}"`)}."revoked_at" IS NULL
      AND ${on(o.credentials)} AND ${when}`
  if (o.credentials) {
    before.push(
      db.insert(auditLog).select(
        db
          .select(
            audited({
              action: REMOVAL_REVOKE_AUDIT.apiKey,
              targetType: 'api_key',
              targetId: sql`"api_keys"."id"`,
              artifactId: sql`NULL`,
              detail: sql`json_object('reason', ${reason})`,
            }),
          )
          .from(apiKeys)
          .where(credentialWhen('api_keys')),
      ),
      db.insert(auditLog).select(
        db
          .select(
            audited({
              action: REMOVAL_REVOKE_AUDIT.grant,
              targetType: 'oauth_grant',
              targetId: sql`"oauth_grants"."id"`,
              artifactId: sql`NULL`,
              detail: sql`json_object('reason', ${reason})`,
            }),
          )
          .from(oauthGrants)
          .where(credentialWhen('oauth_grants')),
      ),
    )
  }
  // 行は消さない。取り消した時刻を入れる（券は、台帳の `/mcp` の確かめが許可を見るので、まとめて止まる）。
  const revokeKeys = db
    .update(apiKeys)
    .set({ revokedAt: now })
    .where(credentialWhen('api_keys'))
    .returning({ id: apiKeys.id })
  const revokeGrants = db
    .update(oauthGrants)
    .set({ revokedAt: now, revokeReason: GRANT_REVOKED_BY_REMOVAL })
    .where(credentialWhen('oauth_grants'))
    .returning({ id: oauthGrants.id })
  return { before, revokeShares, revokeKeys, revokeGrants }
}

export interface MembershipChange {
  orgId: string
  /** 外す・ゲストに替える人。 */
  userId: string
  /** `remove`＝組織から外す、`guest`＝ゲストに替える。 */
  change: 'remove' | 'guest'
  /** 持ち物の移す先（その組織の、外されていない・無効でない・ゲストでないメンバー）。持ち物が無ければ null でよい。 */
  transferTo: string | null
  /** だれがしたか（`actorOf(c.get('person'))`）。その組織の管理者（admin・owner）であること。監査の記録に入る。 */
  actor: ActorColumns
  /**
   * 外すとき（`remove`）に、本人の API キーと OAuth の許可も同じ取引で取り消すか（直しの一覧の 60。SPEC 9.1）。
   * **組織が1つの配置（セルフホスト。`orgMode: 'single'`）だけ true**。人ごとに組織がある配置（クラウド版）では、
   * キーと許可は本人のほかの組織でも使うので取り消さない。`guest` のときは見ない。
   */
  revokeCredentials?: boolean
  /**
   * 本人が自分で抜ける（TK-1d）。true なら、した人（`actor`）は相手本人で、その組織の生きているメンバー以上で
   * あればよい（管理者でなくてよい）。`change` は `remove` だけ。ほかの条件（最後の owner・持ち物の移し先）は同じ。
   */
  selfLeave?: boolean
  /** その組織が、消していないチームの組織のときだけ動く（TK-1d の経路。全部の文を縛る）。 */
  liveTeamOnly?: boolean
  /** 取り消しの監査の `reason`（無ければ `org.member.remove`）。 */
  reason?: string
  now?: number
}

/** 監査の言葉（外すときの取り消し。直しの一覧の 60）。`reason` に入れる言葉は、所属の監査と同じ。 */
export const REMOVAL_REVOKE_AUDIT = {
  share: 'share.revoke',
  apiKey: 'api_key.revoke',
  grant: 'oauth_grant.revoke',
  reason: 'org.member.remove',
} as const

/** 外すときに、許可に入れる取り消しの理由（`oauth_grants.revoke_reason`）。 */
export const GRANT_REVOKED_BY_REMOVAL = 'member_removed'

/**
 * 「この人あての、その組織の文書・ボード（ごみ箱の中を含む）への、生きている（取り消していない）指名の共有」の数。
 * 外すときに取り消すのは、この行全部（期限切れも含む。戻したときに、期限を延ばされて生き返らないように）。
 * `userIdSql` は、外側の文の列でも値でもよい。メンバーの一覧が、外す前の確かめの窓の N に使う。
 */
export function liveNamedShareCountSql(orgId: string, userIdSql: SQL | string): SQL {
  return sql`(SELECT count(*) FROM "shares" ns JOIN "artifacts" na ON na."id" = ns."artifact_id"
    WHERE na."org_id" = ${orgId} AND ns."subject_type" = 'user' AND ns."subject_id" = ${userIdSql}
      AND ns."revoked_at" IS NULL)`
}

/** 何も変えずに断った理由。 */
export type MembershipChangeBlock =
  /** した人が、その組織の、生きている管理者ではない。 */
  | 'not_allowed'
  /** 相手に、その組織の所属の行が無い。 */
  | 'not_member'
  /** 相手が owner なのに、した人が owner ではない（owner にかかわる変更は owner だけ。直しの一覧の 47）。 */
  | 'owner_required'
  /** 相手は、その組織の、ただ1人の生きている owner（owner の居ない組織にしない）。 */
  | 'last_owner'
  /** 相手が持ち主の文書があるのに、移す先が無い（`owned` が、その数）。 */
  | 'has_artifacts'
  /** 移す元と先が、同じ人。 */
  | 'same_person'
  /** 移す先が、持ち主になれる人ではない（知らない人、ほかの組織の人、外された人、無効な人、ゲスト）。 */
  | 'recipient_not_eligible'
  /** 読んだ後に、様子が変わった（D1 では起きない。念のための答え）。 */
  | 'conflict'

export type MembershipChangeResult =
  | {
      ok: true
      /** 移した文書・ボードの数（ごみ箱の中も含む）。画面に出す。 */
      moved: number
      /** 移した文書・ボードの ID（部屋に `access-changed` を知らせるため）。 */
      movedArtifactIds: string[]
      /** 相手の、いまの所属。 */
      membership: { role: OrgMember['role']; removed: boolean }
      /** 外したときに取り消した、その人あての指名の共有の数（ゲストに替えるだけなら 0）。 */
      sharesRevoked: number
      /** 共有を取り消した文書・ボードの ID（重なりなし。部屋に `access-changed` を知らせるため）。 */
      revokedShareArtifactIds: string[]
      /** 取り消した API キーの数（組織が1つの配置で外したときだけ。ほかは 0）。 */
      keysRevoked: number
      /** 取り消した OAuth の許可の ID（KV からも消すため。組織が1つの配置で外したときだけ）。 */
      revokedGrantIds: string[]
    }
  /** **何も変えていない**（所属も、持ち主も、共有も、監査の記録も）。 */
  | { ok: false; block: MembershipChangeBlock; owned: number }

export interface MembershipAudit {
  /** artifacts から移管対象の行を選ぶ。操作が拒否されたときは対象なし。 */
  ownedWhere: SQL
  /** orgs から所属変更または移管が発生する組織の行を選ぶ。拒否・変更なしのときは対象なし。 */
  membershipWhere: SQL
  /** 移管直前の対象件数。membershipWhere と組み合わせる。 */
  ownedCount: SQL
  /** 外すときに取り消す指名の共有の数（取り消す前の数。ゲストに替えるときは 0）。所属の監査の行に入れる。 */
  revokedShareCount: SQL
  now: number
}

/**
 * 人を外す・ゲストに替える。その人が持ち主の文書・ボードは、**同じ取引で、移す先の人のものにする**（SPEC 9.1）。
 * 持ち主の居ない文書を作らない: 持ち物があるのに移す先が無い・正しくないときは、**何も変えずに断る**。
 *
 * 1つの batch（D1 では1つの取引）で流す。断る条件は、どの文も、自分の中に同じ形で持つ（下の `guard`）。
 * だから、途中まで変わることが無い（「持ち主は移ったが、所属は変わらなかった」は起きない）。
 *   - した人が、その組織の、生きている管理者（admin・owner）である。本人が抜けるとき（`selfLeave`。TK-1d）は、
 *     した人＝相手で、生きているメンバー以上であればよい。`liveTeamOnly` なら、消していないチームの組織であること。
 *   - 相手に、その組織の所属の行がある（外された人・ゲストの持ち物を片づけるときにも使える）。
 *   - 相手が生きている owner なら、した人も owner（owner を外す・ゲストに下げるのは owner だけ。直しの一覧の 47）。
 *   - 相手が、ただ1人の生きている owner ではない。
 *   - 移す先を指定した場合は、同じ組織の有効なメンバーで、相手とは別の人。指定できる役割は member 以上。
 *     指定しない場合は、相手の持ち物が無いこと。
 *
 * すること（上の条件が全部そろったときだけ）:
 *   1. 呼び出し側が組み立てた監査文。渡された条件で INSERT … SELECT を組み立て、書き込みはこの batch に任せる。
 *   2. 移す先の人あての、その文書への古い共有を取り消す（持ち主になるので、要らない。残すと、あとで持ち主が
 *      また移ったときに、古い役割が生き返る）。
 *   3. 持ち主を移す（ごみ箱の中のものも）。`meta_rev` を 1 進める（持ち主が変わると、共有と題を変えられる人が
 *      変わる。前の持ち主のときに出した承認・照合を、無効にする）。`updated_at` は変えない（一覧の並びを動かさない）。
 *   4. **外すときだけ**（直しの一覧の 60。SPEC 9.1「人を外すことは、その組織での権限を全部止めること」）:
 *      その人あての、その組織の文書・ボードへの指名の共有を全部取り消す（取り消した人は、外した管理者。共有ごとに
 *      `share.revoke` の監査を残し、文書の `meta_rev` を 1 進める。共有の取り消しの経路と同じ）。
 *      `revokeCredentials` なら（組織が1つの配置）、本人の API キーと OAuth の許可も取り消す（監査つき）。
 *      戻しても、どれも戻らない。ゲストに替えるだけのときは、指名の共有は残す（ゲストに効くのは指名の共有だけ）。
 *   5. 所属を変える（外す＝`removed_at` を入れる。ゲストに替える＝役割を guest にする）。
 *
 * 4 の文は、5 と同じ条件（`revokeWhen`）で、5 より前に流す。だから「所属が変わる ⇔ 取り消す」になり、断られた
 * 操作・もう外されている人では、何も取り消さない（監査の行も残らない）。
 *
 * 呼ぶ前に、`authorizeOwnershipTransfer`（../authz）で「してよい人か」を確かめる。終わったら、移した文書の部屋に
 * `access-changed` を知らせる（`movedArtifactIds`）。
 */
export async function changeMembership(
  db: DrizzleD1Database,
  input: MembershipChange,
  auditStatements: (audit: MembershipAudit) => readonly [BatchItem<'sqlite'>, BatchItem<'sqlite'>],
): Promise<MembershipChangeResult> {
  const { orgId, userId, change, transferTo, actor } = input
  const now = input.now ?? Date.now()
  const by = actor.actorUserId
  if (actor.actorVia !== 'session' || by === null) return { ok: false, block: 'not_allowed', owned: 0 }

  // --- 条件のかけら（表の名前は、別名つきの文字で書く。外側の文の表と混ざらないように） ---
  const liveMember = (who: string | null, roles: SQL) => sql`EXISTS (
      SELECT 1 FROM "org_members" gm JOIN "users" gu ON gu."id" = gm."user_id"
      WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${who} AND gm."removed_at" IS NULL
        AND gm."role" IN (${roles}) AND gu."is_active" = 1
    )`
  const selfLeave = input.selfLeave === true
  if (selfLeave && (by !== userId || change !== 'remove')) return { ok: false, block: 'not_allowed', owned: 0 }
  // した人の条件: ふつうは、その組織の生きている管理者。本人が抜けるときは、本人が生きているメンバー以上（TK-1d）。
  // 組織の条件（`liveTeamOnly`: 消していないチームの組織）も、ここに入れる（偽なら、どの文も動かない）。
  const orgOk = input.liveTeamOnly
    ? sql`EXISTS (SELECT 1 FROM "orgs" wo WHERE wo."id" = ${orgId} AND wo."kind" = 'team' AND wo."deleted_at" IS NULL)`
    : sql`1 = 1`
  const actorIsAdmin = sql`(${
    selfLeave ? liveMember(by, sql`'member', 'admin', 'owner'`) : liveMember(by, sql`'admin', 'owner'`)
  } AND ${orgOk})`
  // 相手が生きている owner なら、した人も owner（無効になった owner の片づけは、管理者でもできる）。
  const ownerOk = sql`(NOT ${liveMember(userId, sql`'owner'`)} OR ${liveMember(by, sql`'owner'`)})`
  const hasMembership = sql`EXISTS (
      SELECT 1 FROM "org_members" gm WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${userId}
    )`
  // 最後の owner の守り（SPEC_open_abuse_v01 の TU-2b）: 相手が owner なら、無効にされていても（運営が無効にした owner を、
  // 管理者が下げて owner の居ない組織にしないように）、ほかに生きている owner が居ないときは断る。退会の完全削除は、
  // この関数を通らない（lib/account-deletion.ts が所属を直に消す）。
  const isLastOwner = sql`(EXISTS (
      SELECT 1 FROM "org_members" gm WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${userId}
        AND gm."removed_at" IS NULL AND gm."role" = 'owner'
    ) AND NOT EXISTS (
      SELECT 1 FROM "org_members" gm JOIN "users" gu ON gu."id" = gm."user_id"
      WHERE gm."org_id" = ${orgId} AND gm."user_id" <> ${userId} AND gm."removed_at" IS NULL
        AND gm."role" = 'owner' AND gu."is_active" = 1
    ))`
  const ownsAny = sql`EXISTS (
      SELECT 1 FROM "artifacts" ga WHERE ga."org_id" = ${orgId} AND ga."owner_id" = ${userId}
    )`
  const ownedCount = sql`(SELECT count(*) FROM "artifacts" ga WHERE ga."org_id" = ${orgId} AND ga."owner_id" = ${userId})`
  const recipientOk =
    transferTo === null || transferTo === userId
      ? sql`(1 = 0)`
      : liveMember(transferTo, sql`'member', 'admin', 'owner'`)
  /** 全部そろったときだけ、どの文も動く。 */
  const transferAllowed = transferTo === null ? sql`NOT ${ownsAny}` : recipientOk
  const guard = sql`(${actorIsAdmin} AND ${hasMembership} AND ${ownerOk} AND NOT ${isLastOwner} AND ${transferAllowed})`
  const ownedWhere = sql`"artifacts"."org_id" = ${orgId} AND "artifacts"."owner_id" = ${userId} AND ${guard}`
  /** 所属が、これから変わるか（もう外されている・もうゲスト、なら変わらない）。 */
  const membershipWillChange = sql`EXISTS (
      SELECT 1 FROM "org_members" gm
      WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${userId} AND gm."removed_at" IS NULL
        ${change === 'guest' ? sql`AND gm."role" <> 'guest'` : sql``}
    )`

  // --- 読む文（書く前と、書いた後） ---
  const state = () =>
    db
      .select({
        actorOk: sql<number>`${actorIsAdmin}`.as('actor_ok'),
        role: sql<OrgMember['role'] | null>`(
          SELECT gm."role" FROM "org_members" gm WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${userId}
        )`.as('member_role'),
        removedAt: sql<number | null>`(
          SELECT gm."removed_at" FROM "org_members" gm WHERE gm."org_id" = ${orgId} AND gm."user_id" = ${userId}
        )`.as('member_removed_at'),
        ownerOk: sql<number>`${ownerOk}`.as('owner_ok'),
        lastOwner: sql<number>`${isLastOwner}`.as('last_owner'),
        owned: sql<number>`${ownedCount}`.as('owned'),
        recipientOk: sql<number>`${recipientOk}`.as('recipient_ok'),
      })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1)
  const ownedIds = db.select({ id: artifacts.id }).from(artifacts).where(ownedWhere)

  // --- 書く文 ---
  // 2. 移す先の人あての、古い共有を取り消す（持ち主を移す前に。まだ「相手の持ち物」で引けるうちに）。
  const revokeRecipientShares = db
    .update(shares)
    .set({ revokedAt: now, revokedBy: by, updatedAt: now })
    .where(
      sql`"shares"."subject_type" = 'user' AND "shares"."subject_id" = ${transferTo} AND "shares"."revoked_at" IS NULL
        AND "shares"."artifact_id" IN (
          SELECT ga."id" FROM "artifacts" ga WHERE ga."org_id" = ${orgId} AND ga."owner_id" = ${userId}
        )
        AND ${guard}`,
    )
  // 3. 持ち主を移す（ごみ箱の中のものも）。
  const moveArtifacts = db
    .update(artifacts)
    .set({ ownerId: sql`${transferTo}`, metaRev: sql`"meta_rev" + 1` })
    .where(ownedWhere)
  // 5. 所属を変える（ここまで来ると、相手の持ち物は無い。持ち物が残っていれば、条件が偽になって、変わらない）。
  /** 所属が、この取引で変わるときだけ真（5 の条件。4 の取り消しも、これで縛る）。 */
  const revokeWhen = sql`(${membershipWillChange} AND NOT ${ownsAny} AND ${guard})`
  const changeRow = db
    .update(orgMembers)
    .set(change === 'remove' ? { removedAt: now } : { role: 'guest' })
    .where(sql`"org_members"."org_id" = ${orgId} AND "org_members"."user_id" = ${userId} AND ${revokeWhen}`)

  // 4. 外すときだけ: 指名の共有（と、組織が1つの配置では、キーと許可）を取り消す。どれも 5 より前、同じ条件。
  const revoking = change === 'remove'
  const revocation = accessRevocationStatements(db, {
    orgId,
    userId,
    actor,
    now,
    when: revokeWhen,
    shares: revoking,
    credentials: revoking && input.revokeCredentials === true,
    reason: input.reason ?? REMOVAL_REVOKE_AUDIT.reason,
  })
  const revokeStatements = revocation.before
  const { revokeShares, revokeKeys, revokeGrants } = revocation

  const [auditTransfers, auditChange] = auditStatements({
    ownedWhere,
    membershipWhere: sql`"orgs"."id" = ${orgId} AND ${guard} AND (${membershipWillChange} OR ${ownsAny})`,
    ownedCount,
    revokedShareCount: revoking ? liveNamedShareCountSql(orgId, userId) : sql`0`,
    now,
  })
  const results = (await batchAll(db, [
    state(),
    ownedIds,
    // 同じ取引で、更新前の行を監査文から参照できる位置に置く。
    auditTransfers,
    auditChange,
    revokeRecipientShares,
    moveArtifacts,
    ...revokeStatements,
    revokeShares,
    revokeKeys,
    revokeGrants,
    changeRow,
    state(),
  ] as BatchItem<'sqlite'>[])) as unknown[]
  type StateRow = Awaited<ReturnType<typeof state>>[number]
  const beforeRows = results[0] as StateRow[]
  const ownedRows = results[1] as { id: string }[]
  const afterRows = results[results.length - 1] as StateRow[]
  const sharesGone = results[results.length - 5] as { artifactId: string }[]
  const keysGone = results[results.length - 4] as { id: string }[]
  const grantsGone = results[results.length - 3] as { id: string }[]
  const before = beforeRows[0]
  const after = afterRows[0]

  if (Number(before?.actorOk) !== 1) return { ok: false, block: 'not_allowed', owned: 0 }
  const owned = Number(before?.owned ?? 0)
  if (before?.role == null) return { ok: false, block: 'not_member', owned }
  if (Number(before.ownerOk) !== 1) return { ok: false, block: 'owner_required', owned }
  if (Number(before.lastOwner) === 1) return { ok: false, block: 'last_owner', owned }
  if (transferTo === null && owned > 0) return { ok: false, block: 'has_artifacts', owned }
  if (transferTo === userId) return { ok: false, block: 'same_person', owned }
  if (transferTo !== null && Number(before.recipientOk) !== 1) {
    return { ok: false, block: 'recipient_not_eligible', owned }
  }

  if (after?.role == null || Number(after.owned) !== 0) return { ok: false, block: 'conflict', owned }
  const removed = after.removedAt !== null
  if (!removed && (change === 'remove' || after.role !== 'guest')) {
    return { ok: false, block: 'conflict', owned }
  }
  return {
    ok: true,
    moved: owned,
    movedArtifactIds: ownedRows.map((row) => row.id),
    membership: { role: after.role, removed },
    sharesRevoked: sharesGone.length,
    revokedShareArtifactIds: [...new Set(sharesGone.map((row) => row.artifactId))],
    keysRevoked: keysGone.length,
    revokedGrantIds: grantsGone.map((row) => row.id),
  }
}

/**
 * 「この人は、その組織の、生きているメンバー（ゲストでない）か」を、SQL の条件で。**文書・ボードを足す文の
 * `WHERE` に入れる**（T1-5a）: `INSERT INTO artifacts (…) SELECT … WHERE <これ>`。
 * 判定（`artifact.create`）を通った後、足すまでの間に、その人が外される・ゲストに替えられることがある。
 * 条件を入れておけば、外された人が持ち主の文書は、できない（入れないと、持ち主の居ない文書が残りうる）。
 */
export function liveMemberSql(orgId: string, userId: string): SQL {
  return sql`EXISTS (
    SELECT 1 FROM "org_members" lm JOIN "users" lu ON lu."id" = lm."user_id"
    WHERE lm."org_id" = ${orgId} AND lm."user_id" = ${userId} AND lm."removed_at" IS NULL
      AND lm."role" IN ('member', 'admin', 'owner') AND lu."is_active" = 1
  )`
}

/**
 * 共有のプロジェクト `projectId` の、外されていない、今も組織に居る（ゲストも）メンバーの数（SPEC_projects 6章の一覧の「人数」）。
 * 見せてよいかは、呼ぶ側が先に `decideFolder` で決める（数えるだけ）。列を渡せば、一覧の行ごとに数える。
 */
export function projectMemberCountSql(projectId: SQLWrapper | string, orgId: SQLWrapper | string): SQL {
  return sql`(SELECT COUNT(*) FROM "project_members" cm
    JOIN "org_members" co ON co."org_id" = ${orgId} AND co."user_id" = cm."user_id" AND co."removed_at" IS NULL
    WHERE cm."project_id" = ${projectId} AND cm."removed_at" IS NULL)`
}

/** 共有のプロジェクト `projectId` のメンバーに、組織の外の人（ゲスト）が居るか（一覧の印 `hasGuests`。数えるだけ）。 */
export function projectHasGuestsSql(projectId: SQLWrapper | string, orgId: SQLWrapper | string): SQL {
  return sql`EXISTS (SELECT 1 FROM "project_members" gm
    JOIN "org_members" go ON go."org_id" = ${orgId} AND go."user_id" = gm."user_id" AND go."removed_at" IS NULL
    WHERE gm."project_id" = ${projectId} AND gm."removed_at" IS NULL AND go."role" = 'guest')`
}
