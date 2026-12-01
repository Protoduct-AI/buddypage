// 招待（TM-2。SPEC v08 6.2、12章の「招待」）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/artifacts/:id/invitations   文書などへの招待の一覧（持ち主だけ。画面でログインした人だけ）
//   POST   /api/artifacts/:id/invitations   メールで招く（本文 { email, role }）
//   GET    /api/org/invitations[?orgId=]    組織への招待の一覧（管理者だけ）
//   POST   /api/org/invitations             組織に招く（本文 { orgId?, email, role }。role は member か admin）
//   DELETE /api/invitations/:id             取り消す
//   POST   /api/invitations/:id/link        リンクを作り直す（前のリンクは使えなくなる）
//   GET    /api/invitations/mine            自分（確かめ済みのメール）あての、まだ受けていない招待
//   POST   /api/invitations/open            リンクの印で、招待を見る（本文 { token }）
//   POST   /api/invitations/accept          受ける（本文 { token } か { id }）
//
// 決まり:
// - **招く・取り消す・作り直すは、画面でログインした人だけ**（エージェントは 403 `session_required`。人の承認つきで招く道は、
//   まだ作らない。仮の決め）。権限は、文書などは共有と同じ `share.widen`（招く・作り直す）・`share.narrow`（取り消す）・
//   `share.view`（一覧）、組織は `org.members.manage`。判定の形は変えない（authz をそのまま使う）。
// - **メールで利用者を探さない。** 招くときに、宛先のメールの人が利用者か・メンバーか・もう共有されているかを、読まない。
//   答えは、いつも同じ形（201 と、招待と、リンク）。だから、答え・一覧・時間のどれでも、いる・いないが分からない。
// - **招待を使えるのは、そのメールの人だけ**: 受ける人の確かめ済みのメール（`users.email`。セルフホストは Access の印、
//   クラウド版はログインの提供元に聞いたもの。開く・受ける前に聞き直す。TM-4）が、招いたメールと同じであること。リンクを持っているだけでは使えない（転送されても広がらない）。
// - 期限は 14 日（仮）。1回だけ（受けたら使用済み）。取り消せる。期限切れ・取り消し済み・使用済みは断る。
// - **受ける時に、招いた人の権限をもう一度見る**: 招いた人が今も招けること（文書なら `share.widen` の役割、組織なら管理者）
//   と、**招いた人の今の役割が、招待の役割以上であること**。条件は、書く文の中に持つ（読んでから書く、をしない）。
// - **招待で、招いた人より強い役割にならない**（上の条件）。組織には owner として招けない（admin まで）。
// - 1日の上限（24 時間の移る窓。仮の値は mail/outbox.ts の `MAIL_LIMITS` と同じ）: 1人 20、1つの組織 200。数えるのと入れるのは
//   1つの文。メールの上限（1つの住所に 3 通など）は、送る側（enqueueMail）が別に数える。越えても招待はでき、リンクをコピーして渡せる。
// - **印は、照らす値（SHA-256）だけを持つ**（表 `invitations`）。素の印は、作った答えと、送る前のメールの行（mail_outbox の
//   `link_path`）にだけある。メールの行は、終えたら印を消す（mail/deliver.ts）。取り消し・受け取りの時、送る前のメールはやめる。
// - リンクは `/invite#<印>`。印は `#` の後ろ（サーバーの記録に残らない）。画面は、本文で印を送る（`POST /api/invitations/open`）。
// - メールが無い配置（`none`）でも動く: 答えの `mail` が `off` になり、画面は「メールは送られません。リンクをコピーして渡して
//   ください」と出す。
// - セルフホスト（Access）では、Access の許可リストに足すのは管理者（当方は Access の設定を変えない）。答えの `accessNote` が true。
// - 監査の記録に、宛先のメールと印は入れない（招待の ID・種類・役割だけ）。

import { orgHoldOf, sharingHeldResponse, sharingHoldOf } from '../lib/moderation'
import { API_STATUS, type ShareRole, apiError, emailDomain, isOrgAdmin, isShareRole } from '@app/shared'
import { type SQL, and, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import {
  artifactRoleSql,
  authorize,
  authorizeOrg,
  authorizeWith,
  inviteDomainOkSql,
  inviteEmailAllowed,
  membersMayInviteSql,
  orgSettingsColumns,
  readInviteDomains,
  readInvitePolicy,
  visibleArtifacts,
} from '../authz'
import { syncVerifiedEmailOf } from '../auth/verified-email'
import { actorOf } from '../db/actor'
import { appendEventWhenStatement, displayName } from '../db/comments'
import { sha256Hex } from '../db/hash'
import { addGuestIfAbsentStatement, namedShareAllowedSql, namedShareTarget } from '../db/members'
import { artifacts, invitations, mailOutbox, orgMembers, orgs, shares as sharesTable, users } from '../db/schema'
import { InputError, isId, notFound, onlyFields, readJsonObject } from '../lib/artifact-input'
import { type AuditAction, type AuditDetail, auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import { checkLimits, limitProblem, memberSeatSql } from '../lib/limits'
import { writeLimit } from '../lib/write-limit'
import { isEmailShape } from '../mail/config'
import { DAY_MS, MAIL_LIMITS, emailHash, enqueueMail, normalizeEmail } from '../mail/outbox'
import type { MailLocale } from '../mail/templates'
import { notifyRoom } from '../room/notify'
import type { AppEnv, Person } from '../types'
import { guarded, refuse } from './artifacts'
import { generateLinkToken } from './public'
import { pickOrgId } from './org'

type Ctx = Context<AppEnv>

export const INVITE_LIMITS = {
  /** 招待の期限（仮。6.2）。 */
  ttlMs: 14 * DAY_MS,
  /** 1人が 24 時間に作れる招待（仮。メールと同じ数）。 */
  perActorPerDay: MAIL_LIMITS.invitesPerActorPerDay,
  /** 1つの組織が 24 時間に作れる招待（仮）。 */
  perOrgPerDay: MAIL_LIMITS.invitesPerOrgPerDay,
  /** 一覧に出す数の上限。 */
  listMax: 200,
} as const

export const INVITE_AUDIT = {
  create: 'invite.create',
  revoke: 'invite.revoke',
  accept: 'invite.accept',
  relink: 'invite.relink',
} as const satisfies Record<string, AuditAction>

/** 組織に招ける役割（owner には招けない）。 */
export const ORG_INVITE_ROLES = ['member', 'admin'] as const
export type OrgInviteRole = (typeof ORG_INVITE_ROLES)[number]
const isOrgInviteRole = (v: unknown): v is OrgInviteRole => v === 'member' || v === 'admin'

const EMAIL_MAX_CHARS = 254
const iso = (ms: number) => new Date(ms).toISOString()

/** 役割の強さ（SQL）。文書などの役割（owner 4 … viewer 1）と、組織の役割（owner 3、admin 2、member 1、guest 0）。 */
const artifactRank = (role: SQL | string) =>
  sql`(CASE ${role} WHEN 'owner' THEN 4 WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)`
const orgRank = (role: SQL | string) =>
  sql`(CASE ${role} WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 WHEN 'member' THEN 1 ELSE 0 END)`
const ARTIFACT_RANK: Record<ShareRole, number> = { viewer: 1, commenter: 2, editor: 3 }
const ORG_RANK: Record<OrgInviteRole, number> = { member: 1, admin: 2 }

/** 経路が外に頼るもの（テストが差し替える）。 */
export interface InvitationRouteDeps {
  now: () => number
  newToken: () => string
  notifyRoom: typeof notifyRoom
}

export const INVITATION_ROUTE_DEPS: InvitationRouteDeps = {
  now: () => Date.now(),
  newToken: generateLinkToken,
  notifyRoom,
}

// ---------------------------------------------------------------------------------------------
// 答えの形
// ---------------------------------------------------------------------------------------------

export interface InvitationView {
  id: string
  kind: 'artifact' | 'org'
  /** 宛先のメール（招いた側の一覧と、作った答えにだけ入る）。 */
  email?: string
  role: string
  /** `pending`（受けられる）・`expired`（期限切れ）。取り消し・受けたものは一覧に出さない。 */
  state: 'pending' | 'expired' | 'revoked' | 'accepted'
  invitedBy: { id: string; name: string | null }
  createdAt: string
  expiresAt: string
}

/** メールの様子: `queued`（送る）・`delayed`（遅れている）・`off`（メールの無い配置）・`not_sent`（送れなかった。上限・止められた宛先など）。 */
export type InviteMailState = 'queued' | 'delayed' | 'off' | 'not_sent'

type InvitationRow = typeof invitations.$inferSelect

function stateOf(
  row: Pick<InvitationRow, 'revokedAt' | 'acceptedAt' | 'expiresAt'>,
  now: number,
): InvitationView['state'] {
  if (row.revokedAt !== null) return 'revoked'
  if (row.acceptedAt !== null) return 'accepted'
  return row.expiresAt > now ? 'pending' : 'expired'
}

function toView(row: InvitationRow & { inviterName?: string | null }, now: number, withEmail: boolean): InvitationView {
  return {
    id: row.id,
    kind: row.kind,
    ...(withEmail ? { email: row.email } : {}),
    role: row.role,
    state: stateOf(row, now),
    invitedBy: { id: row.invitedBy, name: displayName(row.inviterName ?? null) },
    createdAt: iso(row.createdAt),
    expiresAt: iso(row.expiresAt),
  }
}

export const inviteUrl = (publicOrigin: string, token: string) => `${publicOrigin.replace(/\/+$/, '')}/invite#${token}`
export const inviteLinkPath = (token: string) => `/invite#${token}`
export const inviteDedupeKey = (id: string) => `invite:${id}`

// ---------------------------------------------------------------------------------------------
// 入力
// ---------------------------------------------------------------------------------------------

function parseEmail(value: unknown): string {
  const email = typeof value === 'string' ? normalizeEmail(value) : null
  if (email === null || email.length > EMAIL_MAX_CHARS || !isEmailShape(email)) {
    throw new InputError('invalid_email', '"email" is not an email address.', 'Send the address as text.')
  }
  return email
}

function parseArtifactRole(value: unknown): ShareRole {
  if (value === undefined) return 'viewer'
  if (!isShareRole(value)) {
    throw new InputError('invalid_role', '"role" must be "viewer", "commenter" or "editor".', 'Send one of them.')
  }
  return value
}

function parseOrgRole(value: unknown): OrgInviteRole {
  if (value === undefined) return 'member'
  if (!isOrgInviteRole(value)) {
    throw new InputError('invalid_role', '"role" must be "member" or "admin".', 'Send one of them.')
  }
  return value
}

function parseToken(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(value)) {
    throw new InputError(
      'invalid_token',
      '"token" is not an invitation link.',
      'Open the link from the invitation again.',
    )
  }
  return value
}

/** 招く人の言葉（メールの言葉）。設定（`preferences.mailLocale`）が en なら英語、ほかは日本語。 */
async function localeOf(db: DrizzleD1Database, userId: string): Promise<MailLocale> {
  const rows = await db.all<{ locale: string | null }>(
    sql`SELECT json_extract("preferences", '$.mailLocale') AS "locale" FROM "users" WHERE "id" = ${userId}`,
  )
  return rows[0]?.locale === 'en' ? 'en' : 'ja'
}

// ---------------------------------------------------------------------------------------------
// 断るときの答え
// ---------------------------------------------------------------------------------------------

const sessionRequired = (c: Ctx) =>
  c.json(
    apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
    API_STATUS.forbidden,
  )

const inviteLimit = (c: Ctx) =>
  c.json(
    apiError(
      'invite_limit',
      'You have sent as many invitations as you can for today.',
      'Try again tomorrow, or share with people already in your organization.',
    ),
    429,
  )

/** 組織への招待は管理者だけ（組織の設定。TC-3）。 */
const adminsOnly = (c: Ctx) =>
  c.json(
    apiError(
      'invite_admins_only',
      'In this organization, only administrators can invite people.',
      'Ask an administrator to invite them, or share a document with them.',
    ),
    API_STATUS.forbidden,
  )

const membersInviteMembersOnly = (c: Ctx) =>
  c.json(
    apiError('role_insufficient', 'You can invite people as members only.', 'Send "role": "member".'),
    API_STATUS.forbidden,
  )

const cannotInviteSelf = () => new InputError('cannot_invite_self', 'This is your own address.', 'Invite someone else.')

/** 受ける側に出す断り。どれも、招いたメールを出さない。 */
const ACCEPT_REFUSALS = {
  not_found: [404, 'There is no such invitation.', 'Ask the person who invited you to send it again.'],
  email_unverified: [
    403,
    'Your account has no confirmed email address, so we cannot check this invitation.',
    'Sign in with the address the invitation was sent to.',
  ],
  other_email: [
    403,
    'This invitation was sent to a different email address.',
    'Sign in with the address the invitation was sent to, or ask for a new invitation.',
  ],
  revoked: [410, 'This invitation was cancelled.', 'Ask the person who invited you to send it again.'],
  expired: [410, 'This invitation has expired.', 'Ask the person who invited you to send it again.'],
  used: [410, 'This invitation has already been used.', 'Ask the person who invited you to send it again.'],
  inviter_lost: [
    410,
    'The person who invited you can no longer invite people here.',
    'Ask the owner or an administrator to invite you.',
  ],
  removed: [403, 'You were removed from this organization.', 'Ask an administrator to add you back.'],
  external_sharing_off: [
    403,
    'Sharing outside the organization is turned off.',
    'Ask an administrator of the organization to turn external sharing on.',
  ],
  owner: [409, 'You already own this.', 'Open it from your list.'],
  domain_not_allowed: [
    403,
    'This organization no longer accepts invitations to this email domain.',
    'Ask an administrator of the organization.',
  ],
  personal_org: [409, 'This invitation can no longer be used.', 'Ask for a new invitation.'],
  // クラウド版で、確かめ済みのメールを、ログインの提供元に聞き直せなかった（TM-4。閉じる側）。
  email_check_unavailable: [503, 'We could not check your email address just now.', 'Try again in a minute.'],
} as const
type AcceptRefusal = keyof typeof ACCEPT_REFUSALS

function refuseAccept(c: Ctx, reason: AcceptRefusal) {
  const [status, message, fix] = ACCEPT_REFUSALS[reason]
  return c.json(apiError(`invite_${reason}`, message, fix), status)
}

// ---------------------------------------------------------------------------------------------
// 文（条件）
// ---------------------------------------------------------------------------------------------

/**
 * 「この人が、この文書などに、この役割で、このメールを招ける」（書く文の条件。表 `artifacts` の1行で）。
 * 組織の設定の「招ける相手のドメイン」（TC-3）も、ここで見る（招く時と受ける時の両方）。
 */
function canInviteToArtifactSql(
  inviterId: string,
  artifactId: string,
  role: ShareRole,
  now: number,
  email: string,
): SQL {
  const inviter = { via: 'session', userId: inviterId } as const
  return sql`EXISTS (
    SELECT 1 FROM "artifacts"
    WHERE "artifacts"."id" = ${artifactId} AND "artifacts"."deleted_at" IS NULL
      AND ${visibleArtifacts(inviter, now, 'share.widen').where}
      AND ${artifactRank(artifactRoleSql(inviterId, now))} >= ${ARTIFACT_RANK[role]}
      AND ${inviteDomainOkSql(sql`"artifacts"."org_id"`, emailDomain(email))}
  )`
}

/**
 * 「この人が、この組織に、この役割で、このメールを招ける」: 生きている管理者で、今の役割が招待の役割以上。
 * 組織の設定（TC-3）で「メンバーも招ける」なら、生きているメンバーも、member として招ける。招ける相手のドメインも見る。
 * 人ごとの組織（持ち主の列がある）には招けない。
 */
function canInviteToOrgSql(inviterId: string, orgId: string, role: OrgInviteRole, email: string): SQL {
  return sql`EXISTS (
    SELECT 1 FROM "org_members" im JOIN "users" iu ON iu."id" = im."user_id"
    JOIN "orgs" io ON io."id" = im."org_id"
    WHERE im."org_id" = ${orgId} AND im."user_id" = ${inviterId} AND im."removed_at" IS NULL AND iu."is_active" = 1
      AND io."personal_owner_id" IS NULL AND io."deleted_at" IS NULL
      AND (im."role" IN ('admin', 'owner') OR (im."role" = 'member' AND ${membersMayInviteSql(orgId)}))
      AND ${orgRank(sql`im."role"`)} >= ${ORG_RANK[role]}
      AND ${inviteDomainOkSql(orgId, emailDomain(email))}
  )`
}

/** 組織の、招く決まりとドメイン（TC-3。読むのは authz/org-settings.ts）。 */
async function inviteRulesOf(db: DrizzleD1Database, orgId: string) {
  const [row] = await db
    .select({ invitePolicy: orgSettingsColumns.invitePolicy, inviteDomains: orgSettingsColumns.inviteDomains })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
  return {
    policy: readInvitePolicy(row?.invitePolicy),
    domains: row ? readInviteDomains(row.inviteDomains) : null,
  }
}

/** 招ける相手のドメインの外（TC-3）。メールそのものは答えに入れない。 */
const domainNotAllowed = () =>
  new InputError(
    'invite_domain_not_allowed',
    'Your organization only allows invitations to some email domains, and this address is not one of them.',
    'Invite an address at an allowed domain, or ask an administrator.',
  )

/** 1日の上限（作る文の条件）。 */
function underDailyLimitSql(inviterId: string, orgId: string, now: number): SQL {
  const since = now - DAY_MS
  return sql`(SELECT count(*) FROM "invitations" WHERE "invited_by" = ${inviterId} AND "created_at" > ${since}) < ${INVITE_LIMITS.perActorPerDay}
    AND (SELECT count(*) FROM "invitations" WHERE "org_id" = ${orgId} AND "created_at" > ${since}) < ${INVITE_LIMITS.perOrgPerDay}`
}

/** 招待の監査の記録（`when` が成り立つときだけ）。 */
function inviteAuditStatement(
  db: DrizzleD1Database,
  entry: {
    orgId: string
    person: Person
    action: AuditAction
    invitationId: string
    artifactId: string | null
    detail: AuditDetail
    now: number
  },
  when: SQL,
) {
  return auditWhenStatement(
    db,
    {
      orgId: entry.orgId,
      actor: actorOf(entry.person),
      action: entry.action,
      targetType: 'invitation',
      targetId: entry.invitationId,
      artifactId: entry.artifactId,
      detail: entry.detail,
      now: entry.now,
    },
    orgs,
    and(eq(orgs.id, entry.orgId), when),
  )
}

/** 招待のメールのうち、まだ送っていないものをやめる（取り消し・受け取り・作り直しの時。印を消す）。 */
function skipPendingMailStatement(db: DrizzleD1Database, invitationId: string, now: number, when: SQL) {
  return db
    .update(mailOutbox)
    .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
    .where(and(eq(mailOutbox.dedupeKey, inviteDedupeKey(invitationId)), eq(mailOutbox.status, 'pending'), when))
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

export function createInvitationRoutes(deps: InvitationRouteDeps = INVITATION_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  const tellRoom = async (c: Ctx, artifactId: string) => {
    try {
      await deps.notifyRoom(c.env, artifactId, { kind: 'access-changed' })
    } catch (err) {
      console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
    }
  }

  /** 一覧の行（招いた人の名前つき）。 */
  const listRows = (db: DrizzleD1Database, where: SQL | undefined) =>
    db
      .select({
        id: invitations.id,
        orgId: invitations.orgId,
        kind: invitations.kind,
        artifactId: invitations.artifactId,
        targetKey: invitations.targetKey,
        role: invitations.role,
        email: invitations.email,
        emailHash: invitations.emailHash,
        tokenHash: invitations.tokenHash,
        invitedBy: invitations.invitedBy,
        createdAt: invitations.createdAt,
        expiresAt: invitations.expiresAt,
        revokedAt: invitations.revokedAt,
        revokedBy: invitations.revokedBy,
        acceptedAt: invitations.acceptedAt,
        acceptedBy: invitations.acceptedBy,
        inviterName: users.name,
      })
      .from(invitations)
      .innerJoin(users, eq(users.id, invitations.invitedBy))
      .where(where)
      .orderBy(desc(invitations.createdAt), desc(invitations.id))
      .limit(INVITE_LIMITS.listMax)

  const openWhere = () => and(isNull(invitations.revokedAt), isNull(invitations.acceptedAt))

  const mailNote = (c: Ctx) => ({ accessNote: c.env.LOGIN_PROVIDER === 'access' })

  // -------------------------------------------------------------------------------------------
  // 招く（共通の流れ）
  // -------------------------------------------------------------------------------------------
  async function createInvitation(
    c: Ctx,
    target: {
      kind: 'artifact' | 'org'
      orgId: string
      artifactId: string | null
      role: string
      canInvite: SQL
      /** メールを送る前に、送る仕組みがもう一度見る操作（招いた人が今もできること）。 */
      mailCheck?: 'org.members.manage' | 'org.members.read'
    },
    email: string,
  ): Promise<Response> {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()

    // メンバーの上限（TC-4）。組織への招待は、送る時に、もう空きが無ければ断る（受ける時にも、数えて足す文の中で見る）。
    if (target.kind === 'org') {
      const allowance = await checkLimits(c.env, db, target.orgId, { member: null })
      if (!allowance.ok) return c.json(allowance.body, allowance.status)
    }

    // 招ける相手のドメイン（TC-3）。書く文の条件（canInvite）にもあるが、理由を言うために先に見る。
    const rules = await inviteRulesOf(db, target.orgId)
    if (!inviteEmailAllowed(rules.domains, email)) throw domainNotAllowed()

    // 自分のメールは招けない（自分の行だけを読む。宛先の人は読まない）。
    const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, person.userId)).limit(1)
    if (me?.email && normalizeEmail(me.email) === email) throw cannotInviteSelf()

    const id = crypto.randomUUID()
    const token = deps.newToken()
    const tokenHash = await sha256Hex(token)
    const hash = await emailHash(email)
    const targetKey = target.kind === 'artifact' ? `a:${target.artifactId}` : `o:${target.orgId}`
    const guard = and(target.canInvite, underDailyLimitSql(person.userId, target.orgId, now)) as SQL
    const created = sql`EXISTS (SELECT 1 FROM "invitations" ci WHERE ci."id" = ${id})`
    // 同じ相手・同じ宛先の、前の（受けていない）招待は、同じ取引で取り消す（送り直し。前のリンクは使えなくなる）。
    const replaced = and(
      eq(invitations.targetKey, targetKey),
      eq(invitations.emailHash, hash),
      isNull(invitations.revokedAt),
      isNull(invitations.acceptedAt),
    )
    const statements = [
      db
        .update(mailOutbox)
        .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
        .where(
          and(
            eq(mailOutbox.status, 'pending'),
            sql`${mailOutbox.dedupeKey} IN (SELECT 'invite:' || "id" FROM "invitations" WHERE ${replaced})`,
            guard,
          ),
        ),
      db.update(invitations).set({ revokedAt: now, revokedBy: person.userId }).where(and(replaced, guard)),
      db.insert(invitations).select(
        db
          .select({
            id: sql<string>`${id}`.as('id'),
            orgId: sql<string>`${target.orgId}`.as('org_id'),
            kind: sql<string>`${target.kind}`.as('kind'),
            artifactId: sql<string | null>`${target.artifactId}`.as('artifact_id'),
            targetKey: sql<string>`${targetKey}`.as('target_key'),
            role: sql<string>`${target.role}`.as('role'),
            email: sql<string>`${email}`.as('email'),
            emailHash: sql<string>`${hash}`.as('email_hash'),
            tokenHash: sql<string>`${tokenHash}`.as('token_hash'),
            invitedBy: sql<string>`${person.userId}`.as('invited_by'),
            createdAt: sql<number>`${now}`.as('created_at'),
            expiresAt: sql<number>`${now + INVITE_LIMITS.ttlMs}`.as('expires_at'),
            revokedAt: sql<null>`NULL`.as('revoked_at'),
            revokedBy: sql<null>`NULL`.as('revoked_by'),
            acceptedAt: sql<null>`NULL`.as('accepted_at'),
            acceptedBy: sql<null>`NULL`.as('accepted_by'),
          })
          .from(orgs)
          .where(and(eq(orgs.id, target.orgId), guard)),
      ),
      inviteAuditStatement(
        db,
        {
          orgId: target.orgId,
          person,
          action: INVITE_AUDIT.create,
          invitationId: id,
          artifactId: target.artifactId,
          detail: { kind: target.kind, role: target.role },
          now,
        },
        created,
      ),
    ] as const
    await batchAll(db, statements as never)
    const [row] = await listRows(db, eq(invitations.id, id))
    if (!row) {
      // 書けなかった: 権限が無くなったか、1日の上限。
      const limited = await db.all<{ ok: number }>(
        sql`SELECT (${underDailyLimitSql(person.userId, target.orgId, now)}) AS "ok"`,
      )
      if (!limited[0]?.ok) return inviteLimit(c)
      return c.json(
        apiError('invite_conflict', 'Who can invite here changed while saving.', 'Reload, then try again.'),
        API_STATUS.conflict,
      )
    }

    // メール（入れるだけ。送るのは定期実行）。上限・止めた宛先で断られても、招待はある（リンクを渡せる）。
    const result = await enqueueMail(db, c.env, {
      orgId: target.orgId,
      template: target.kind === 'artifact' ? 'invite.artifact' : 'invite.org',
      locale: await localeOf(db, person.userId),
      to: { email },
      actorUserId: person.userId,
      artifactId: target.artifactId,
      check:
        target.kind === 'artifact'
          ? { userId: person.userId, artifactAction: 'share.widen' }
          : { userId: person.userId, orgAction: target.mailCheck ?? 'org.members.manage' },
      linkPath: inviteLinkPath(token),
      dedupeKey: inviteDedupeKey(id),
      now,
    })
    const mail: InviteMailState =
      result.status === 'queued'
        ? result.delayed
          ? 'delayed'
          : 'queued'
        : result.status === 'off'
          ? 'off'
          : 'not_sent'
    return c.json(
      { invitation: toView(row, now, true), url: inviteUrl(c.env.PUBLIC_ORIGIN, token), mail, ...mailNote(c) },
      201,
      { 'Cache-Control': 'no-store' },
    )
  }

  // -------------------------------------------------------------------------------------------
  // 文書などへ
  // -------------------------------------------------------------------------------------------
  app.get(
    '/artifacts/:id/invitations',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const decision = await authorize(db, person, id, 'share.view', now)
      if (!decision.ok) return refuse(c, decision)
      if (person.via !== 'session') return sessionRequired(c)
      const rows = await listRows(db, and(eq(invitations.targetKey, `a:${id}`), openWhere()))
      return c.json({ items: rows.map((row) => toView(row, now, true)), ...mailNote(c) }, 200, {
        'Cache-Control': 'no-store',
      })
    }),
  )

  app.post(
    '/artifacts/:id/invitations',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['email', 'role'])
      const email = parseEmail(body.email)
      const role = parseArtifactRole(body.role)
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const { decision, extras } = await authorizeWith(
        db,
        person,
        id,
        'share.widen',
        now,
        db.select({ orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
      )
      if (!decision.ok) {
        // エージェントの「承認が要る」は、ここでは人の画面だけの道として断る。
        if (decision.outcome === 'needs_approval') return sessionRequired(c)
        return refuse(c, decision)
      }
      if (person.via !== 'session') return sessionRequired(c)
      const art = extras[0][0]
      if (!art) return notFound(c)
      // 運営の止め（TK-4）: 凍らせたもの・止めた組織や持ち主のものには、招けない。
      const held = await sharingHoldOf(c.env, db, id)
      if (held !== null) return sharingHeldResponse(c, held)
      return createInvitation(
        c,
        {
          kind: 'artifact',
          orgId: art.orgId,
          artifactId: id,
          role,
          canInvite: canInviteToArtifactSql(person.userId, id, role, now, email),
        },
        email,
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 組織へ
  // -------------------------------------------------------------------------------------------
  app.get(
    '/org/invitations',
    guarded(async (c) => {
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const orgId = await pickOrgId(db, person, c.req.query('orgId'))
      if (orgId === null) return notFound(c)
      const access = await orgInviteAccess(c, orgId)
      if (access instanceof Response) return access
      // 管理者は全部。メンバー（「メンバーも招ける」の組織）は、自分が招いたものだけ（TC-3）。
      const rows = await listRows(
        db,
        and(
          eq(invitations.targetKey, `o:${orgId}`),
          openWhere(),
          access.admin ? undefined : eq(invitations.invitedBy, person.userId),
        ),
      )
      return c.json({ items: rows.map((row) => toView(row, now, true)), ...mailNote(c) }, 200, {
        'Cache-Control': 'no-store',
      })
    }),
  )

  app.post(
    '/org/invitations',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['orgId', 'email', 'role'])
      const email = parseEmail(body.email)
      const role = parseOrgRole(body.role)
      if (body.orgId !== undefined && !isId(body.orgId)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const orgId = await pickOrgId(db, person, body.orgId as string | undefined)
      if (orgId === null) return notFound(c)
      const access = await orgInviteAccess(c, orgId)
      if (access instanceof Response) return access
      // メンバーが招けるのは member まで（招いた人より強い役割にしない。書く文の条件にもある）。
      if (!access.admin && role !== 'member') return membersInviteMembersOnly(c)
      const [org] = await db.select({ kind: orgs.kind }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
      if (!org) return notFound(c)
      // 運営の止め（TK-4）: 止めた組織には招けない（読む人を増やさない）。
      const held = await orgHoldOf(c.env, db, orgId)
      if (held !== null) return sharingHeldResponse(c, held)
      if (org.kind === 'personal') {
        throw new InputError(
          'org_personal',
          'People cannot be invited to a personal space.',
          'Share a document with them instead.',
        )
      }
      return createInvitation(
        c,
        {
          kind: 'org',
          orgId,
          artifactId: null,
          role,
          canInvite: canInviteToOrgSql(person.userId, orgId, role, email),
          mailCheck: access.admin ? 'org.members.manage' : 'org.members.read',
        },
        email,
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 取り消す・作り直す（招いた側）
  // -------------------------------------------------------------------------------------------

  /** 招いた側の権限（取り消すは狭める、作り直すは広げる）。通れば null。 */
  async function checkManage(c: Ctx, row: InvitationRow, change: 'narrow' | 'widen'): Promise<Response | null> {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    if (row.kind === 'artifact' && row.artifactId) {
      const decision = await authorize(
        db,
        person,
        row.artifactId,
        change === 'narrow' ? 'share.narrow' : 'share.widen',
        now,
      )
      if (!decision.ok) {
        if (decision.outcome === 'needs_approval') return sessionRequired(c)
        return refuse(c, decision)
      }
    } else {
      const access = await orgInviteAccess(c, row.orgId)
      if (access instanceof Response) return access
      // メンバーは、自分が招いたものだけ（TC-3）。ほかの人の招待は、無いのと同じ答え。
      if (!access.admin && row.invitedBy !== person.userId) return notFound(c)
    }
    if (person.via !== 'session') return sessionRequired(c)
    return null
  }

  /**
   * 組織への招待を扱えるか（TC-3）: 管理者はいつも。メンバーは、組織の設定が「メンバーも招ける」のときだけ。
   * 判定の形は変えない（メンバーかどうかは `org.members.read`、管理者かどうかは役割で見る）。人（セッション）だけ。
   */
  async function orgInviteAccess(c: Ctx, orgId: string): Promise<{ admin: boolean } | Response> {
    const db = c.get('db')
    const person = c.get('person')
    const decision = await authorizeOrg(db, person, orgId, 'org.members.read', deps.now())
    if (!decision.ok) return refuse(c, decision)
    if (person.via !== 'session') return sessionRequired(c)
    if (decision.orgRole !== null && isOrgAdmin(decision.orgRole)) return { admin: true }
    const rules = await inviteRulesOf(db, orgId)
    if (rules.policy !== 'members') return adminsOnly(c)
    return { admin: false }
  }

  /** 書く文の中で、もう一度見る「招いた側の権限」（取り消すは narrow、作り直すは widen）。 */
  function manageSql(person: Person, row: InvitationRow, change: 'narrow' | 'widen', now: number): SQL {
    if (row.kind === 'artifact' && row.artifactId) {
      return sql`EXISTS (
        SELECT 1 FROM "artifacts" WHERE "artifacts"."id" = ${row.artifactId} AND "artifacts"."deleted_at" IS NULL
          AND ${visibleArtifacts(person, now, change === 'narrow' ? 'share.narrow' : 'share.widen').where}
      )`
    }
    // 管理者か、（「メンバーも招ける」の組織で）自分が招いたものを扱う生きているメンバー（TC-3）。
    const ownInvite = row.invitedBy === person.userId
    return sql`EXISTS (
      SELECT 1 FROM "org_members" mm JOIN "users" mu ON mu."id" = mm."user_id"
      WHERE mm."org_id" = ${row.orgId} AND mm."user_id" = ${person.userId} AND mm."removed_at" IS NULL
        AND mu."is_active" = 1
        AND (mm."role" IN ('admin', 'owner')
          OR (${ownInvite ? 1 : 0} = 1 AND mm."role" = 'member' AND ${membersMayInviteSql(row.orgId)}))
    )`
  }

  app.delete(
    '/invitations/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const [row] = await db.select().from(invitations).where(eq(invitations.id, id)).limit(1)
      if (!row) return notFound(c)
      const refused = await checkManage(c, row, 'narrow')
      if (refused) return refused
      if (row.revokedAt !== null || row.acceptedAt !== null) return notFound(c)
      const live = and(eq(invitations.id, id), isNull(invitations.revokedAt), isNull(invitations.acceptedAt))
      const cond = and(
        sql`EXISTS (SELECT 1 FROM "invitations" WHERE ${live})`,
        manageSql(person, row, 'narrow', now),
      ) as SQL
      const done = sql`EXISTS (SELECT 1 FROM "invitations" di WHERE di."id" = ${id} AND di."revoked_at" = ${now} AND di."revoked_by" = ${person.userId})`
      const statements = [
        inviteAuditStatement(
          db,
          {
            orgId: row.orgId,
            person,
            action: INVITE_AUDIT.revoke,
            invitationId: id,
            artifactId: row.artifactId,
            detail: { kind: row.kind, role: row.role },
            now,
          },
          cond,
        ),
        db
          .update(invitations)
          .set({ revokedAt: now, revokedBy: person.userId })
          .where(and(live, cond))
          .returning({ id: invitations.id }),
        skipPendingMailStatement(db, id, now, done),
      ] as const
      const results = await batchAll(db, statements as never)
      if ((results[1] as unknown[]).length === 0) return notFound(c)
      return c.json({ invitation: toView({ ...row, revokedAt: now, revokedBy: person.userId }, now, true) })
    }),
  )

  app.post(
    '/invitations/:id/link',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const [row] = await db.select().from(invitations).where(eq(invitations.id, id)).limit(1)
      if (!row) return notFound(c)
      const refused = await checkManage(c, row, 'widen')
      if (refused) return refused
      if (stateOf(row, now) !== 'pending') return notFound(c)
      const token = deps.newToken()
      const tokenHash = await sha256Hex(token)
      const live = and(
        eq(invitations.id, id),
        isNull(invitations.revokedAt),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, now),
      )
      const cond = and(
        sql`EXISTS (SELECT 1 FROM "invitations" WHERE ${live})`,
        manageSql(person, row, 'widen', now),
      ) as SQL
      const statements = [
        inviteAuditStatement(
          db,
          {
            orgId: row.orgId,
            person,
            action: INVITE_AUDIT.relink,
            invitationId: id,
            artifactId: row.artifactId,
            detail: { kind: row.kind },
            now,
          },
          cond,
        ),
        // 送る前のメールは、前の印を持っている。やめる（新しいリンクは、作った人が渡す）。
        skipPendingMailStatement(db, id, now, cond),
        db.update(invitations).set({ tokenHash }).where(and(live, cond)).returning({ id: invitations.id }),
      ] as const
      const results = await batchAll(db, statements as never)
      if ((results[2] as unknown[]).length === 0) return notFound(c)
      return c.json({ url: inviteUrl(c.env.PUBLIC_ORIGIN, token) }, 200, { 'Cache-Control': 'no-store' })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 受ける側
  // -------------------------------------------------------------------------------------------

  /** ログインした人の、確かめ済みのメール（無ければ null）。 */
  /** 確かめ済みのメール。`raw` は表にある素の値（受ける文の条件で、そのまま比べる。SQLite の lower() は ASCII だけのため）。 */
  async function verifiedEmailRowOf(
    db: DrizzleD1Database,
    userId: string,
  ): Promise<{ email: string; raw: string } | null> {
    const [me] = await db
      .select({ email: users.email, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    if (!me?.isActive || !me.email || !isEmailShape(normalizeEmail(me.email))) return null
    return { email: normalizeEmail(me.email), raw: me.email }
  }

  async function verifiedEmailOf(db: DrizzleD1Database, userId: string): Promise<string | null> {
    return (await verifiedEmailRowOf(db, userId))?.email ?? null
  }

  app.get('/invitations/mine', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    if (person.via !== 'session') return sessionRequired(c)
    // クラウド版は、ログインの提供元に聞き直してから一覧にする（メールを変えた後に、前のメールあての招待を見せない。TM-4 レビュー1）。
    if (person.loginProvider !== 'access') {
      const synced = await syncVerifiedEmailOf(c.env, db, person.userId, { force: true, now: Date.now() })
      if (!synced.ok) return refuseAccept(c, 'email_check_unavailable')
    }
    const email = await verifiedEmailOf(db, person.userId)
    if (email === null) return c.json({ items: [], emailVerified: false }, 200, { 'Cache-Control': 'no-store' })
    const rows = await listRows(
      db,
      and(eq(invitations.emailHash, await emailHash(email)), openWhere(), gt(invitations.expiresAt, now)),
    )
    return c.json({ items: rows.map((row) => toView(row, now, false)), emailVerified: true }, 200, {
      'Cache-Control': 'no-store',
    })
  })

  /**
   * 受ける前の確かめ（開く・受けるの両方）。順は、無い → メール → 取り消し・使用済み・期限 → 招いた人 → 受ける人の様子。
   * 招いたメールと違う人には、招待の中身（種類・役割・題）を何も出さない。
   */
  async function check(
    c: Ctx,
    locate: { token: string } | { id: string },
  ): Promise<{ ok: true; row: InvitationRow; email: string; rawEmail: string } | { ok: false; res: Response }> {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    if (person.via !== 'session') return { ok: false, res: sessionRequired(c) }
    const where =
      'token' in locate ? eq(invitations.tokenHash, await sha256Hex(locate.token)) : eq(invitations.id, locate.id)
    const [row] = await db.select().from(invitations).where(where).limit(1)
    if (!row) return { ok: false, res: refuseAccept(c, 'not_found') }
    // 確かめ済みのメールを、ログインの提供元に聞き直してから比べる（TM-4。メールを変えた人に、前のメールあての招待が効かない）。
    // セルフホスト（Access）は、この要求の印のメールが、もう行にある（何もしない）。
    if (person.loginProvider !== 'access') {
      const synced = await syncVerifiedEmailOf(c.env, db, person.userId, { force: true, now: Date.now() })
      if (!synced.ok) return { ok: false, res: refuseAccept(c, 'email_check_unavailable') }
    }
    const me = await verifiedEmailRowOf(db, person.userId)
    if (me === null) return { ok: false, res: refuseAccept(c, 'email_unverified') }
    const { email, raw: rawEmail } = me
    if ((await emailHash(email)) !== row.emailHash) {
      // 受けた本人が開き直したときは、使用済みではなく、受けた後の答え（下で）。ほかの人には、違うメールとだけ答える。
      return { ok: false, res: refuseAccept(c, 'other_email') }
    }
    if (row.acceptedAt !== null) {
      if (row.acceptedBy === person.userId) return { ok: true, row, email, rawEmail }
      return { ok: false, res: refuseAccept(c, 'used') }
    }
    if (row.revokedAt !== null) return { ok: false, res: refuseAccept(c, 'revoked') }
    if (row.expiresAt <= now) return { ok: false, res: refuseAccept(c, 'expired') }
    // 招ける相手のドメイン（TC-3）。招いた後に管理者が狭めたら、まだ受けていない招待は効かない。
    if (!inviteEmailAllowed((await inviteRulesOf(db, row.orgId)).domains, row.email)) {
      return { ok: false, res: refuseAccept(c, 'domain_not_allowed') }
    }
    const inviterOk = await db.all<{ ok: number }>(
      sql`SELECT (${
        row.kind === 'artifact' && row.artifactId
          ? canInviteToArtifactSql(row.invitedBy, row.artifactId, row.role as ShareRole, now, row.email)
          : canInviteToOrgSql(row.invitedBy, row.orgId, row.role as OrgInviteRole, row.email)
      }) AS "ok"`,
    )
    if (!inviterOk[0]?.ok) return { ok: false, res: refuseAccept(c, 'inviter_lost') }
    if (row.kind === 'artifact' && row.artifactId) {
      const [art] = await db
        .select({ ownerId: artifacts.ownerId })
        .from(artifacts)
        .where(eq(artifacts.id, row.artifactId))
        .limit(1)
      if (!art) return { ok: false, res: refuseAccept(c, 'not_found') }
      if (art.ownerId === person.userId) return { ok: false, res: refuseAccept(c, 'owner') }
      const target = await namedShareTarget(db, row.orgId, person.userId)
      if (target.block === 'removed') return { ok: false, res: refuseAccept(c, 'removed') }
      if (target.block === 'external_sharing_off') return { ok: false, res: refuseAccept(c, 'external_sharing_off') }
      if (target.block === 'domain_not_allowed') return { ok: false, res: refuseAccept(c, 'domain_not_allowed') }
      if (target.block === 'user_unavailable') return { ok: false, res: refuseAccept(c, 'email_unverified') }
    } else {
      const [m] = await db
        .select({ removedAt: orgMembers.removedAt })
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, row.orgId), eq(orgMembers.userId, person.userId)))
        .limit(1)
      if (m && m.removedAt !== null) return { ok: false, res: refuseAccept(c, 'removed') }
    }
    return { ok: true, row, email, rawEmail }
  }

  /** 招待の先の様子（受けられると分かった人にだけ出す）。 */
  async function targetOf(db: DrizzleD1Database, row: InvitationRow) {
    if (row.kind === 'artifact' && row.artifactId) {
      const [art] = await db
        .select({ id: artifacts.id, kind: artifacts.kind, title: artifacts.title })
        .from(artifacts)
        .where(eq(artifacts.id, row.artifactId))
        .limit(1)
      return art ? { type: 'artifact' as const, artifactId: art.id, artifactKind: art.kind, title: art.title } : null
    }
    const [org] = await db.select({ id: orgs.id, name: orgs.name }).from(orgs).where(eq(orgs.id, row.orgId)).limit(1)
    return org ? { type: 'org' as const, orgId: org.id, name: org.name } : null
  }

  app.post(
    '/invitations/open',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['token'])
      const token = parseToken(body.token)
      const db = c.get('db')
      const now = deps.now()
      const checked = await check(c, { token })
      if (!checked.ok) return checked.res
      const [inviter] = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, checked.row.invitedBy))
        .limit(1)
      return c.json(
        {
          invitation: { ...toView({ ...checked.row, inviterName: inviter?.name ?? null }, now, false) },
          target: await targetOf(db, checked.row),
        },
        200,
        { 'Cache-Control': 'no-store' },
      )
    }),
  )

  /** 受ける文が何も変えなかった。本人がもう受けていた（同時に2回押した）なら、受けた後の答えにする。 */
  async function conflictAfterAccept(c: Ctx, locate: { token: string } | { id: string }) {
    const again = await check(c, locate)
    if (!again.ok) return again.res
    if (again.row.acceptedAt !== null) {
      return c.json({ accepted: true, again: true, target: await targetOf(c.get('db'), again.row) })
    }
    return c.json(
      apiError('invite_conflict', 'The invitation changed while saving.', 'Open the link again.'),
      API_STATUS.conflict,
    )
  }

  app.post(
    '/invitations/accept',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['token', 'id'])
      if ((body.token === undefined) === (body.id === undefined)) {
        throw new InputError('invalid_invitation', 'Send "token" or "id", not both.', 'Send one of them.')
      }
      const locate =
        body.token !== undefined
          ? { token: parseToken(body.token) }
          : isId(body.id)
            ? { id: body.id }
            : (() => {
                throw new InputError('invalid_invitation', '"id" is not an invitation.', 'Send the invitation id.')
              })()
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const checked = await check(c, locate)
      if (!checked.ok) return checked.res
      const { row, email, rawEmail } = checked
      if (row.acceptedAt !== null) {
        // 受けた本人が、もう一度押した。同じ答え（何も変えない）。
        return c.json({ accepted: true, again: true, target: await targetOf(db, row) })
      }
      // 運営の止め（TK-4）: 凍らせたもの・止めた組織や持ち主のものへの招待は、受けても共有を足さない（断る）。
      // 組織への招待は、組織の止めを見る（レビュー TK-4 の 3）。
      const held = row.artifactId
        ? await sharingHoldOf(c.env, db, row.artifactId)
        : row.orgId
          ? await orgHoldOf(c.env, db, row.orgId)
          : null
      if (held !== null) return sharingHeldResponse(c, held)

      // 書く文の条件（読んでから書く、をしない）。受ける人のメールは、読んだ素の値とそのまま比べる（読んだ後の変更も捕まえる）。
      const hash = await emailHash(email)
      const live = sql`EXISTS (
        SELECT 1 FROM "invitations" lv
        WHERE lv."id" = ${row.id} AND lv."revoked_at" IS NULL AND lv."accepted_at" IS NULL AND lv."expires_at" > ${now}
          AND lv."email_hash" = ${hash} AND lv."role" = ${row.role} AND lv."invited_by" = ${row.invitedBy}
      )`
      const meOk = sql`EXISTS (
        SELECT 1 FROM "users" mu WHERE mu."id" = ${person.userId} AND mu."is_active" = 1 AND mu."email" = ${rawEmail}
      )`
      const accepted = sql`EXISTS (
        SELECT 1 FROM "invitations" av WHERE av."id" = ${row.id} AND av."accepted_by" = ${person.userId} AND av."accepted_at" = ${now}
      )`
      const markAccepted = (cond: SQL) =>
        db
          .update(invitations)
          .set({ acceptedAt: now, acceptedBy: person.userId })
          .where(and(eq(invitations.id, row.id), cond))
          .returning({ id: invitations.id })
      const audit = inviteAuditStatement(
        db,
        {
          orgId: row.orgId,
          person,
          action: INVITE_AUDIT.accept,
          invitationId: row.id,
          artifactId: row.artifactId,
          detail: { kind: row.kind, role: row.role, invitedBy: row.invitedBy },
          now,
        },
        accepted,
      )
      const skipMail = skipPendingMailStatement(db, row.id, now, accepted)

      if (row.kind === 'artifact' && row.artifactId) {
        const artifactId = row.artifactId
        const role = row.role as ShareRole
        const cond = and(
          live,
          meOk,
          canInviteToArtifactSql(row.invitedBy, artifactId, role, now, row.email),
          namedShareAllowedSql(row.orgId, person.userId),
          sql`EXISTS (SELECT 1 FROM "artifacts" oa WHERE oa."id" = ${artifactId} AND oa."owner_id" <> ${person.userId})`,
        ) as SQL
        const liveShare = (alias: string) => {
          const a = sql.raw(alias)
          return sql`${a}."artifact_id" = ${artifactId} AND ${a}."subject_type" = 'user' AND ${a}."subject_id" = ${person.userId}
            AND ${a}."revoked_at" IS NULL AND (${a}."expires_at" IS NULL OR ${a}."expires_at" > ${now})`
        }
        const shareId = crypto.randomUUID()
        const statements = [
          markAccepted(cond),
          // 期限の切れた、取り消していない行は、同じ取引で取り消す（一意の決まりは、期限を見ないため）。
          db
            .update(sharesTable)
            .set({ revokedAt: now, revokedBy: row.invitedBy, updatedAt: now })
            .where(
              and(
                eq(sharesTable.artifactId, artifactId),
                eq(sharesTable.subjectType, 'user'),
                eq(sharesTable.subjectId, person.userId),
                isNull(sharesTable.revokedAt),
                sql`NOT (${liveShare('"shares"')})`,
                accepted,
              ),
            ),
          // 生きている共有が無ければ足す（足したのは、招いた人）。
          db.insert(sharesTable).select(
            db
              .select({
                id: sql<string>`${shareId}`.as('id'),
                artifactId: sql<string>`${artifactId}`.as('artifact_id'),
                subjectType: sql<string>`'user'`.as('subject_type'),
                subjectId: sql<string>`${person.userId}`.as('subject_id'),
                role: sql<string>`${role}`.as('role'),
                pinnedVersion: sql<null>`NULL`.as('pinned_version'),
                expiresAt: sql<null>`NULL`.as('expires_at'),
                revokedAt: sql<null>`NULL`.as('revoked_at'),
                revokedBy: sql<null>`NULL`.as('revoked_by'),
                linkTokenHash: sql<null>`NULL`.as('link_token_hash'),
                linkTokenEnc: sql<null>`NULL`.as('link_token_enc'),
                createdBy: sql<string>`${row.invitedBy}`.as('created_by'),
                createdAt: sql<number>`${now}`.as('created_at'),
                updatedAt: sql<number>`${now}`.as('updated_at'),
              })
              .from(artifacts)
              .where(
                and(
                  eq(artifacts.id, artifactId),
                  accepted,
                  sql`NOT EXISTS (SELECT 1 FROM "shares" ls WHERE ${liveShare('ls')})`,
                ),
              ),
          ),
          // もう共有されていて、役割が弱ければ、招待の役割に上げる（強ければ、そのまま）。
          db
            .update(sharesTable)
            .set({ role, updatedAt: now })
            .where(
              and(
                sql`${liveShare('"shares"')}`,
                sql`${artifactRank(sql`"shares"."role"`)} < ${ARTIFACT_RANK[role]}`,
                sql`"shares"."id" <> ${shareId}`,
                accepted,
              ),
            ),
          addGuestIfAbsentStatement(db, row.orgId, person.userId, now, accepted),
          audit,
          appendEventWhenStatement(
            db,
            {
              artifactId,
              type: 'share.changed',
              payload: { subjectType: 'user', change: 'widen' },
              actor: actorOf(person),
            },
            accepted,
          ),
          db
            .update(artifacts)
            .set({ metaRev: sql`${artifacts.metaRev} + 1` })
            .where(and(eq(artifacts.id, artifactId), accepted)),
          skipMail,
        ] as const
        const results = await batchAll(db, statements as never)
        if ((results[0] as unknown[]).length === 0) {
          return conflictAfterAccept(c, locate)
        }
        await tellRoom(c, artifactId)
        return c.json({ accepted: true, again: false, target: await targetOf(db, row) })
      }

      // 組織へ。メンバーの上限（TC-4）: もうメンバーなら数は増えない。そうでなければ、空きがあるときだけ（数えて足すのは
      // この取引の中で。同時に2人が受けても越えない）。
      const role = row.role as OrgInviteRole
      const allowance = await checkLimits(c.env, db, row.orgId, { member: person.userId })
      if (!allowance.ok) return c.json(allowance.body, allowance.status)
      const cond = and(
        live,
        meOk,
        canInviteToOrgSql(row.invitedBy, row.orgId, role, row.email),
        memberSeatSql(row.orgId, person.userId, allowance.limits),
        sql`NOT EXISTS (SELECT 1 FROM "org_members" rm WHERE rm."org_id" = ${row.orgId} AND rm."user_id" = ${person.userId} AND rm."removed_at" IS NOT NULL)`,
      ) as SQL
      const statements = [
        markAccepted(cond),
        // 所属が無ければ足す。ゲスト・弱い役割なら、招待の役割に上げる（owner・強い役割は、そのまま）。
        db
          .insert(orgMembers)
          .select(
            db
              .select({
                orgId: sql<string>`${row.orgId}`.as('org_id'),
                userId: sql<string>`${person.userId}`.as('user_id'),
                role: sql<string>`${role}`.as('role'),
                createdAt: sql<number>`${now}`.as('created_at'),
                removedAt: sql<null>`NULL`.as('removed_at'),
              })
              .from(orgs)
              .where(and(eq(orgs.id, row.orgId), accepted)),
          )
          .onConflictDoUpdate({
            target: [orgMembers.orgId, orgMembers.userId],
            set: { role: sql`excluded."role"` },
            setWhere: sql`${orgMembers.removedAt} IS NULL AND ${orgRank(sql`${orgMembers.role}`)} < ${orgRank(sql`excluded."role"`)}`,
          }),
        audit,
        skipMail,
      ] as const
      const results = await batchAll(db, statements as never)
      if ((results[0] as unknown[]).length === 0) {
        const hit = await limitProblem(db, row.orgId, allowance.limits, { member: person.userId })
        if (hit) return c.json(hit, API_STATUS.forbidden)
        return conflictAfterAccept(c, locate)
      }
      return c.json({ accepted: true, again: false, target: await targetOf(db, row) })
    }),
  )

  return app
}

export const invitationRoutes = createInvitationRoutes()
