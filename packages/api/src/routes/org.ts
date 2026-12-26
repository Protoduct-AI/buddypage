// 組織の設定: 管理者の設定（TC-3）、メンバー（T1-10。SPEC 6.3、9.1、6.1）、監査の記録（TC-3）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/org[?orgId=]                 組織と設定と、自分の役割（メンバー以上。ゲストは断る）
//   PATCH  /api/org                          管理者の設定（管理者。本文 { orgId?, settings: {…} }。前からの
//                                            { externalSharingEnabled } も受ける）。前後の値を監査の記録に
//   GET    /api/org/audit[?orgId=&before=&limit=]  監査の記録（管理者。人だけ。新しい順）
//   GET    /api/org/audit.csv[?orgId=]       監査の記録の CSV（管理者。人だけ。上限 10,000 行）
//   GET    /api/org/limits[?orgId=]          上限と使用量と残り（TC-4。メンバー以上。エージェントも）
//   GET    /api/org/members[?orgId=]         メンバーとゲストの一覧（メンバー以上。メールと持ち物の数は管理者だけ）
//   POST   /api/org/members                  役割を替える・外した人を戻す（管理者。本文 { orgId?, userId, role, transferTo? }）
//   DELETE /api/org/members/:userId          組織から外す（管理者。本文 { orgId?, transferTo? }）
//
// 決まり:
// - ログインは app.ts の門が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - 権限は authz の判定（`authorizeOrg`、`authorizeOwnershipTransfer`）。断りは `denyResponse`（存在を漏らさない）。
//   書き換えは人（セッション）だけ（`org.members.manage`・`org.settings.manage`・`org.artifacts.reassign` は
//   SESSION_ONLY）。**ゲストは、組織に対する操作を1つもできない**（メンバーの一覧も見えない。SPEC 9.1）。
// - **読んでから書く、をしない。** 断る条件（した人が今も管理者か、最後の owner ではないか）は、書く文の中に持つ。
//   監査の記録は、変更と同じ batch（1つの取引）に、同じ条件で入れる（「変更は入ったが、記録が無い」「断ったのに
//   記録が残る」を作らない）。
// - **人を外す・ゲストに替える**のは `db/members.ts` の `changeMembership`（T1-3）。その人が持ち主の文書があれば、
//   移す先を選ばせ、同じ取引で持ち主を移す。選ばなければ、何も変えずに断る（409 `transfer_required`）。監査の
//   記録は、ここで、`ownedWhere`・`membershipWhere` で絞った本番用の文として組み立てる。
// - **メールは、管理者にだけ返す**（SPEC 6.1 の例外 (1)。メンバーの一覧を見るのは、指名の共有の相手を選ぶため。
//   名前の無い人は、画面が一般的な表示名「利用者」にする）。
// - **外した人は、管理者にだけ、一覧の別の区切り（`removed`）で返す。** 戻すのは `POST /api/org/members`（外された
//   人に送ると、所属を戻して役割を付ける。監査は `org.member.restore`）。外すときに移した文書の持ち主は戻らない
//   （画面に書く）。メンバーには見せない。ゲストは一覧そのものが見えない（直しの一覧の 44）。
// - **owner にかかわる変更は owner だけ**（だれかを owner に上げる、生きている owner を下げる・外す、外した人を
//   owner として戻す。無効になった owner の片づけは、管理者でもできる）。admin がすると、理由つきの 403 `owner_required` で何も変えない（条件は書く文の中。外す・ゲストに替える
//   道は db/members.ts の `changeMembership`）。最後の owner の守りは、そのまま（直しの一覧の 47）。
// - 利用者を無効にする処理は、段1では置かない（無効は、組織をまたぐ利用者の印なので、組織の画面では扱わない）。
// - 書き込み止め（WRITE_FREEZE）の間は、app.ts の守りが書き換えを 503 で断る（取り消しの例外は、ここには無い）。

import { orgHoldOf, sharingHeldResponse } from '../lib/moderation'
import {
  type OrgLimitErrorBody,
  API_STATUS,
  INVITE_POLICIES,
  MAX_INVITE_DOMAINS,
  ORG_ROLES,
  ORG_SETTING_KEYS,
  type OrgRole,
  type OrgSettings,
  apiError,
  isInvitePolicy,
  normalizeDomain,
  normalizeReportContact,
} from '@app/shared'
import { type SQL, and, asc, desc, eq, isNull, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  type AccessDecision,
  type OrgSettingsRow,
  authorizeOrg,
  authorizeOwnershipTransfer,
  denyResponse,
  orgSettingsColumns,
  readOrgSettings,
  settingsToColumns,
  unchangedSinceSql,
} from '../authz'
import { guardCsvText } from '@app/sheet'
import { displayName } from '../db/comments'
import { type ActorColumns, actorOf } from '../db/actor'
import { orgModeFor } from '../db/ensure-user'
import { defaultOrgFor } from '../db/my-orgs'
import {
  type MembershipAudit,
  type MembershipChange,
  accessRevocationStatements,
  changeMembership,
  liveNamedShareCountSql,
} from '../db/members'
import { artifacts, auditLog, orgMembers, orgs, shares, users } from '../db/schema'
import { batchAll } from '../lib/d1'
import {
  LIMITS_UNAVAILABLE_BODY,
  LimitsUnavailable,
  type OrgLimits,
  checkLimits,
  limitProblem,
  memberSeatSql,
  orgAllowance,
} from '../lib/limits'
import { writeLimit } from '../lib/write-limit'
import { publicOrigin } from '../oauth/issuer'
import { forgetGrantsInKv } from '../oauth/provider'
import { notifyRoom } from '../room/notify'
import type { AppEnv, Person } from '../types'

type Ctx = Context<AppEnv>

/** 監査の記録の言葉。 */
export const ORG_AUDIT = {
  settings: 'org.settings.update',
  role: 'org.member.role',
  remove: 'org.member.remove',
  guest: 'org.member.to_guest',
  transfer: 'artifact.owner.transfer',
  /** 外した人を戻した（直しの一覧の 44）。 */
  restore: 'org.member.restore',
  /** 本人が自分で抜けた（TK-1d。routes/orgs.ts）。 */
  leave: 'org.member.leave',
} as const

/** 一覧に出す人の上限（段1の組織は小さい。超えたら `truncated`）。 */
export const MAX_LISTED_MEMBERS = 500

/** 外部共有をオフにしたとき、知らせる部屋の上限（残りは、部屋の30秒ごとの聞き直しで止まる。SPEC 6.2）。 */
export const MAX_SHARING_NOTICES = 100

/** 本文の大きさの上限（バイト）。 */
export const MAX_ORG_BODY_BYTES = 4 * 1024

/** 役割を替える先として受け取る言葉（`guest` は持ち物の移しを伴う別の道）。 */
const ASSIGNABLE_ROLES = ORG_ROLES

/** 経路が外に頼るもの（テストが差し替える）。 */
export interface OrgRouteDeps {
  notifyRoom: typeof notifyRoom
  now: () => number
  /** D1 で止めた許可を KV からも消す（oauth/provider.ts の `forgetGrantsInKv`。テストが差し替える）。 */
  forgetGrants?: (env: AppEnv['Bindings'], grantIds: readonly string[], userId: string) => Promise<void>
}

/** 本番の、KV から許可を消す道（取り消しの経路 oauth/grants.ts と同じ。公開の URL が無ければ何もしない）。 */
const forgetGrantsForReal: NonNullable<OrgRouteDeps['forgetGrants']> = async (env, grantIds, userId) => {
  const origin = publicOrigin(env)
  if (origin) await forgetGrantsInKv(env, origin, grantIds, userId)
}

export const ORG_ROUTE_DEPS: OrgRouteDeps = { notifyRoom, now: () => Date.now(), forgetGrants: forgetGrantsForReal }

/** 組織の様子（画面用）。 */
export interface OrgView {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
  /** 前からの欄（`settings.externalSharing` と同じ値）。 */
  externalSharingEnabled: boolean
}

/** 監査の記録で、一度に返す数の上限と、CSV に入れる数の上限。 */
export const MAX_AUDIT_PAGE = 200
export const MAX_AUDIT_CSV_ROWS = 10_000

/** 監査の記録の1行（画面と CSV）。題・本文・メールは、もともと記録に入っていない（lib/audit.ts）。 */
export interface AuditView {
  id: string
  at: string
  action: string
  actor: {
    via: 'session' | 'api_key' | 'oauth' | 'system'
    userId: string | null
    name: string | null
    credentialId: string | null
    requestedBy: string | null
  }
  targetType: string
  targetId: string
  artifactId: string | null
  detail: unknown
}

/** 外した人の1行（管理者にだけ返す）。`role` は外したときの役割。 */
export interface RemovedMemberView {
  userId: string
  name: string | null
  avatarUrl: string | null
  email: string | null
  role: OrgRole
  active: boolean
  removedAt: string
}

/** メンバーの一覧の1行。`email` と `ownedCount` は、管理者が見るときだけ入る。 */
export interface MemberView {
  userId: string
  name: string | null
  avatarUrl: string | null
  role: OrgRole
  active: boolean
  isMe: boolean
  email?: string | null
  ownedCount?: number
  /**
   * この人あての、この組織の文書・ボードへの、取り消していない指名の共有の数（管理者だけ）。外すと、これが全部
   * 取り消される（直しの一覧の 60）。外す前の確かめの窓の「N 件」。
   */
  namedShareCount?: number
}

// ---------------------------------------------------------------------------------------------
// 小さな部品
// ---------------------------------------------------------------------------------------------

const refuse = (c: Ctx, decision: Exclude<AccessDecision, { ok: true }>) => {
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

const notFound = (c: Ctx) => c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const invalid = (c: Ctx, error: string, message: string, fix: string) =>
  c.json(apiError(error, message, fix), API_STATUS.unprocessable)

const changed = (c: Ctx) =>
  c.json(
    apiError('conflict', 'Something changed while this was being saved.', 'Reload the page, then try again.'),
    API_STATUS.conflict,
  )

const ownerRequired = (c: Ctx) =>
  c.json(
    apiError(
      'owner_required',
      'Only an owner can make someone an owner, or change or remove an owner.',
      'Ask an owner of the organization to do this.',
    ),
    API_STATUS.forbidden,
  )

const lastOwner = (c: Ctx) =>
  c.json(
    apiError(
      'last_owner',
      'This person is the only owner of the organization.',
      'Make someone else an owner first, then try again.',
    ),
    API_STATUS.conflict,
  )

const noStore = { 'Cache-Control': 'no-store' } as const

/** 外すときに、本人のキーと許可も取り消す配置か（組織が1つの配置＝セルフホスト。SPEC 9.1。直しの一覧の 60）。 */
const removesCredentials = (person: Person) => person.via === 'session' && orgModeFor(person.loginProvider) === 'single'

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128

async function readBody(c: Ctx): Promise<Record<string, unknown> | null> {
  const text = await c.req.text().catch(() => null)
  if (text === null) return null
  if (text.trim() === '') return {}
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const badBody = (c: Ctx) =>
  invalid(c, 'invalid_body', 'The request body must be a JSON object.', 'Send the fields this address expects.')

/**
 * どの組織か。`orgId` が無ければ、既定の組織（`db/my-orgs.ts` の `defaultOrgFor`。作る経路と同じ1つの関数。TK-1b）。
 * ゲストとしてだけ居る人・決まらない人は null。選べなかったときも、権限の判定は呼ぶ側が行う（ここは「どれを聞くか」を決めるだけ）。
 */
export async function pickOrgId(
  db: DrizzleD1Database,
  person: Person,
  asked: string | undefined,
): Promise<string | null> {
  if (asked !== undefined) return isId(asked) ? asked : null
  return defaultOrgFor(db, person.userId)
}

/** 「この組織の、生きている管理者（admin・owner）か」の SQL（書く文の条件に入れる）。 */
const liveAdminSql = (orgId: string, userId: string | null) => sql`EXISTS (
  SELECT 1 FROM "org_members" am JOIN "users" au ON au."id" = am."user_id"
  WHERE am."org_id" = ${orgId} AND am."user_id" = ${userId} AND am."removed_at" IS NULL
    AND am."role" IN ('admin', 'owner') AND au."is_active" = 1
)`

/** 「この組織の、生きている owner か」の SQL。 */
const liveOwnerSql = (orgId: string, userId: string | null) => sql`EXISTS (
  SELECT 1 FROM "org_members" om2 JOIN "users" ou2 ON ou2."id" = om2."user_id"
  WHERE om2."org_id" = ${orgId} AND om2."user_id" = ${userId} AND om2."removed_at" IS NULL
    AND om2."role" = 'owner' AND ou2."is_active" = 1
)`

/** 監査の「だれがしたか」の4列（INSERT … SELECT の並び）。 */
function actorSelect(actor: ActorColumns) {
  return {
    actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
    actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
    actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
    requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
  }
}

const newAuditId = sql<string>`lower(hex(randomblob(16)))`

/**
 * 人を外す・ゲストに替えるときの、**本番用の**監査の文（`changeMembership` に渡す）。
 * `ownedWhere` に当たる文書・ボード1つにつき1行（`artifact.owner.transfer`）と、`membershipWhere` に当たる組織に
 * 1行（`org.member.remove`／`org.member.to_guest`）。断られた操作では、どちらの条件も偽なので、1行も入らない。
 * 題・メール・名前は入れない（ID と数だけ）。
 */
export function membershipAuditStatements(
  db: DrizzleD1Database,
  input: MembershipChange,
  { ownedWhere, membershipWhere, ownedCount, revokedShareCount, now }: MembershipAudit,
) {
  const { orgId, userId, change, transferTo, actor } = input
  const reason = input.selfLeave ? ORG_AUDIT.leave : change === 'remove' ? ORG_AUDIT.remove : ORG_AUDIT.guest
  const transfers = db.insert(auditLog).select(
    db
      .select({
        id: newAuditId.as('id'),
        orgId: sql<string>`${orgId}`.as('org_id'),
        ...actorSelect(actor),
        action: sql<string>`${ORG_AUDIT.transfer}`.as('action'),
        targetType: sql<string>`'artifact'`.as('target_type'),
        targetId: sql<string>`"artifacts"."id"`.as('target_id'),
        artifactId: sql<string>`"artifacts"."id"`.as('artifact_id'),
        detail:
          sql<unknown>`json_object('from', ${userId}, 'to', ${transferTo}, 'reason', ${reason}, 'trashed', json(CASE WHEN "artifacts"."deleted_at" IS NULL THEN 'false' ELSE 'true' END))`.as(
            'detail',
          ),
        createdAt: sql<number>`${now}`.as('created_at'),
      })
      .from(artifacts)
      .where(ownedWhere),
  )
  const membership = db.insert(auditLog).select(
    db
      .select({
        id: newAuditId.as('id'),
        orgId: sql<string>`"orgs"."id"`.as('org_id'),
        ...actorSelect(actor),
        action: sql<string>`${reason}`.as('action'),
        targetType: sql<string>`'user'`.as('target_type'),
        targetId: sql<string>`${userId}`.as('target_id'),
        artifactId: sql<null>`NULL`.as('artifact_id'),
        // 外すときは、取り消した指名の共有の数も（直しの一覧の 60。共有ごとの行は db/members.ts が足す）。
        detail: (change === 'remove'
          ? sql<unknown>`json_object('moved', ${ownedCount}, 'to', ${transferTo}, 'sharesRevoked', ${revokedShareCount})`
          : sql<unknown>`json_object('moved', ${ownedCount}, 'to', ${transferTo})`
        ).as('detail'),
        createdAt: sql<number>`${now}`.as('created_at'),
      })
      .from(orgs)
      .where(membershipWhere),
  )
  return [transfers, membership] as const
}

// ---------------------------------------------------------------------------------------------
// 管理者の設定（TC-3）
// ---------------------------------------------------------------------------------------------

/** 組織の行と、設定の列（読むのは authz/org-settings.ts の列）。 */
async function readOrgRow(db: DrizzleD1Database, orgId: string) {
  const [row] = await db
    .select({ id: orgs.id, name: orgs.name, kind: orgs.kind, ...orgSettingsColumns })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
  return row ?? null
}

type OrgRow = NonNullable<Awaited<ReturnType<typeof readOrgRow>>>

/** 答えの形: 組織（前からの欄つき）と、設定。 */
function orgAnswer(row: OrgRow) {
  const settings = readOrgSettings(row as OrgSettingsRow)
  const org: OrgView = {
    id: row.id,
    name: row.name,
    kind: row.kind,
    externalSharingEnabled: settings.externalSharing,
  }
  return { org, settings }
}

const settingsOnly = (s: OrgSettings): OrgSettings => ({
  externalSharing: s.externalSharing,
  publicLinks: s.publicLinks,
  pages: s.pages,
  agents: s.agents,
  invitePolicy: s.invitePolicy,
  inviteDomains: [...s.inviteDomains],
  reportContact: s.reportContact,
})

const sameSetting = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type SettingsPatch =
  | { ok: true; patch: Partial<OrgSettings> }
  | { ok: false; error: string; message: string; fix: string }

/**
 * 本文を読む。`{ settings: { … } }` と、前からの `{ externalSharingEnabled }` の両方を受ける。
 * 知らない欄は断る（綴りの違いで、黙って何も変わらない、を作らない）。
 */
function parseSettingsPatch(body: Record<string, unknown>): SettingsPatch {
  const bad = (field: string, fix: string): SettingsPatch => ({
    ok: false,
    error: 'invalid_setting',
    message: `"${field}" is not a valid value.`,
    fix,
  })
  for (const key of Object.keys(body)) {
    if (!['orgId', 'settings', 'externalSharingEnabled'].includes(key)) {
      return {
        ok: false,
        error: 'unknown_field',
        message: `"${key}" is not a setting.`,
        fix: 'Send { settings: { … } }.',
      }
    }
  }
  const patch: Partial<OrgSettings> = {}
  if (body.externalSharingEnabled !== undefined) {
    if (typeof body.externalSharingEnabled !== 'boolean') {
      return bad('externalSharingEnabled', 'Send { externalSharingEnabled: true } or false.')
    }
    patch.externalSharing = body.externalSharingEnabled
  }
  if (body.settings !== undefined) {
    const raw = body.settings
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('settings', 'Send an object.')
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      switch (key) {
        case 'externalSharing':
        case 'publicLinks':
        case 'pages':
        case 'agents':
          if (typeof value !== 'boolean') return bad(key, 'Send true or false.')
          patch[key] = value
          break
        case 'invitePolicy':
          if (!isInvitePolicy(value)) return bad(key, `Send one of ${INVITE_POLICIES.join(', ')}.`)
          patch.invitePolicy = value
          break
        case 'inviteDomains': {
          if (!Array.isArray(value) || value.length > MAX_INVITE_DOMAINS) {
            return bad(key, `Send a list of up to ${MAX_INVITE_DOMAINS} domains, like ["example.com"].`)
          }
          const domains: string[] = []
          for (const item of value) {
            const d = typeof item === 'string' ? normalizeDomain(item) : null
            if (d === null) return bad(key, 'Each domain looks like example.com (no @, no spaces).')
            if (!domains.includes(d)) domains.push(d)
          }
          patch.inviteDomains = domains
          break
        }
        case 'reportContact': {
          if (value !== null && typeof value !== 'string')
            return bad(key, 'Send an https:// address, an email, or null.')
          const contact = value === null ? null : normalizeReportContact(value)
          if (contact === undefined) return bad(key, 'Send an https:// address or an email address.')
          patch.reportContact = contact
          break
        }
        default:
          return {
            ok: false,
            error: 'unknown_field',
            message: `"${key}" is not a setting.`,
            fix: `Use ${ORG_SETTING_KEYS.join(', ')}.`,
          }
      }
    }
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'invalid_setting', message: 'Nothing to change.', fix: 'Send { settings: { … } }.' }
  }
  return { ok: true, patch }
}

function parseAuditLimit(value: string | undefined): number | null {
  if (value === undefined) return 50
  if (!/^\d{1,3}$/.test(value)) return null
  const n = Number(value)
  return n >= 1 && n <= MAX_AUDIT_PAGE ? n : null
}

/** `before` の値（`<時刻>:<ID>`）。無ければ null、形が違えば undefined。 */
function parseAuditCursor(value: string | undefined): { at: number; id: string } | null | undefined {
  if (value === undefined || value === '') return null
  const m = /^(\d{1,16}):([A-Za-z0-9_-]{1,128})$/.exec(value)
  if (!m) return undefined
  return { at: Number(m[1]), id: m[2] }
}

/** 監査の記録を、新しい順に読む（した人の名前つき）。 */
function auditRows(db: DrizzleD1Database, orgId: string, cursor: { at: number; id: string } | null, limit: number) {
  return db
    .select({
      id: auditLog.id,
      createdAt: auditLog.createdAt,
      action: auditLog.action,
      actorVia: auditLog.actorVia,
      actorUserId: auditLog.actorUserId,
      actorCredentialId: auditLog.actorCredentialId,
      requestedBy: auditLog.requestedBy,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      artifactId: auditLog.artifactId,
      detail: auditLog.detail,
      actorName: sql<string | null>`(SELECT au."name" FROM "users" au WHERE au."id" = "audit_log"."actor_user_id")`.as(
        'actor_name',
      ),
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        cursor === null
          ? undefined
          : sql`("audit_log"."created_at" < ${cursor.at} OR ("audit_log"."created_at" = ${cursor.at} AND "audit_log"."id" < ${cursor.id}))`,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit)
}

type AuditRow = Awaited<ReturnType<typeof auditRows>>[number]

function toAuditView(row: AuditRow): AuditView {
  return {
    id: row.id,
    at: new Date(Number(row.createdAt)).toISOString(),
    action: row.action,
    actor: {
      via: row.actorVia,
      userId: row.actorUserId,
      name: displayName(row.actorName),
      credentialId: row.actorCredentialId,
      requestedBy: row.requestedBy,
    },
    targetType: row.targetType,
    targetId: row.targetId,
    artifactId: row.artifactId,
    detail: row.detail ?? null,
  }
}

/**
 * CSV の1つの欄。表計算ソフトが式として読まないように、`=`・`+`・`-`・`@`・`|`・`%`・タブ・改行で始まる値（頭の空白の後ろ、
 * 全角の ＝ ＋ － ＠ も）は `'` を前に付ける（OWASP の CSV Injection の勧め）。守りはシートの書き出し（TS-6）と同じ1つの関数
 * （`@app/sheet` の `guardCsvText`）。`"` は2つにし、全部を `"` で囲む。
 */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
  return `"${guardCsvText(text).replace(/"/g, '""')}"`
}

const AUDIT_CSV_HEADER = [
  'time',
  'action',
  'actor_via',
  'actor_user_id',
  'actor_name',
  'actor_credential_id',
  'requested_by',
  'target_type',
  'target_id',
  'artifact_id',
  'detail',
]

/** 監査の記録の CSV（頭に BOM。表計算ソフトが UTF-8 として開くため）。 */
export function auditCsv(items: readonly AuditView[]): string {
  const lines = [AUDIT_CSV_HEADER.map(csvCell).join(',')]
  for (const v of items) {
    lines.push(
      [
        v.at,
        v.action,
        v.actor.via,
        v.actor.userId,
        v.actor.name,
        v.actor.credentialId,
        v.actor.requestedBy,
        v.targetType,
        v.targetId,
        v.artifactId,
        v.detail,
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

export function createOrgRoutes(deps: OrgRouteDeps = ORG_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const limitBody = bodyLimit({
    maxSize: MAX_ORG_BODY_BYTES,
    onError: (c) => c.json(apiError('too_large', 'The request is too large.', 'Send only the fields needed.'), 413),
  })

  /** 部屋に知らせる。失敗しても、変更は取り消さない。 */
  const tellRooms = async (c: Ctx, ids: readonly string[]) => {
    for (const id of ids) {
      try {
        await deps.notifyRoom(c.env, id, { kind: 'access-changed' }, { db: c.get('db'), now: deps.now() })
      } catch (err) {
        console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
      }
    }
  }

  /**
   * 取り消しの後片づけ（外す・戻すの両方）: 取り消した許可を KV からも消し（D1 で止めてあるので、失敗しても券は
   * `/mcp` で通らない）、部屋に知らせる。どちらも失敗しても、変更は取り消さない。
   */
  const afterRevocation = async (c: Ctx, userId: string, grantIds: readonly string[], roomIds: readonly string[]) => {
    if (grantIds.length > 0) {
      try {
        await (deps.forgetGrants ?? forgetGrantsForReal)(c.env, grantIds, userId)
      } catch (err) {
        console.error('grant cleanup failed:', err instanceof Error ? err.name : typeof err)
      }
    }
    await tellRooms(c, roomIds)
  }

  // -------------------------------------------------------------------------------------------
  // GET /api/org
  // -------------------------------------------------------------------------------------------
  app.get('/org', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const orgId = await pickOrgId(db, person, c.req.query('orgId'))
    if (orgId === null) return notFound(c)
    const decision = await authorizeOrg(db, person, orgId, 'org.read', now)
    if (!decision.ok) return refuse(c, decision)
    const row = await readOrgRow(db, orgId)
    if (!row) return notFound(c)
    const role = decision.orgRole as OrgRole
    const isAdmin = role === 'admin' || role === 'owner'
    // 設定は、メンバーにも見せる（できること・できないことを画面が出すため。中身は入っていない）。
    return c.json({ ...orgAnswer(row), role, canManage: isAdmin && person.via === 'session' }, 200, noStore)
  })

  // -------------------------------------------------------------------------------------------
  // GET /api/org/limits — この組織は、あと何を作れるか（TC-4）。上限と使用量と残り。メンバー以上（エージェントも）。
  // 答えは `@app/shared` の `OrgAllowance`。読むだけ（上限を越えていても、いつでも答える）。
  // -------------------------------------------------------------------------------------------
  app.get('/org/limits', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const orgId = await pickOrgId(db, person, c.req.query('orgId'))
    if (orgId === null) return notFound(c)
    const decision = await authorizeOrg(db, person, orgId, 'org.read', deps.now())
    if (!decision.ok) return refuse(c, decision)
    try {
      return c.json(await orgAllowance(c.env, db, orgId), 200, noStore)
    } catch (err) {
      if (err instanceof LimitsUnavailable) return c.json(LIMITS_UNAVAILABLE_BODY, API_STATUS.unavailable)
      throw err
    }
  })

  // -------------------------------------------------------------------------------------------
  // PATCH /api/org — 管理者の設定（TC-3）
  // -------------------------------------------------------------------------------------------
  app.patch('/org', limitBody, writeLimit, async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const orgId = await pickOrgId(db, person, body.orgId === undefined ? undefined : String(body.orgId))
    if (orgId === null) return notFound(c)
    // 管理者でなければ、本文を見る前に断る（メンバー・ゲスト・エージェント）。
    const decision = await authorizeOrg(db, person, orgId, 'org.settings.manage', now)
    if (!decision.ok) return refuse(c, decision)
    const parsed = parseSettingsPatch(body)
    if (!parsed.ok) return invalid(c, parsed.error, parsed.message, parsed.fix)

    const row = await readOrgRow(db, orgId)
    if (!row) return notFound(c)
    const current = readOrgSettings(row)
    const next: OrgSettings = { ...settingsOnly(current), ...parsed.patch }
    const changedKeys = ORG_SETTING_KEYS.filter((k) => !sameSetting(current[k], next[k]))
    // 読めなかったドメインの欄を、送られた値で直すときは、変わったものとして書く。
    if (
      current.inviteDomainsBroken &&
      parsed.patch.inviteDomains !== undefined &&
      !changedKeys.includes('inviteDomains')
    ) {
      changedKeys.push('inviteDomains')
    }
    if (changedKeys.length === 0) return c.json(orgAnswer(row), 200, noStore)

    const actor = actorOf(person)
    const before = Object.fromEntries(changedKeys.map((k) => [k, current[k]]))
    const after = Object.fromEntries(changedKeys.map((k) => [k, next[k]]))
    const columns = settingsToColumns(next)
    // 書く条件: した人が今も管理者で、設定の列が、読んだときのまま（間でほかの管理者が変えていたら、書かずに 409）。
    // 記録も同じ条件で、先に入れる（「変えたが記録が無い」「断ったのに記録が残る」を作らない）。
    const guard = and(eq(orgs.id, orgId), unchangedSinceSql(row), liveAdminSql(orgId, actor.actorUserId))
    const [, updated] = await batchAll(db, [
      db.insert(auditLog).select(
        db
          .select({
            id: newAuditId.as('id'),
            orgId: sql<string>`"orgs"."id"`.as('org_id'),
            ...actorSelect(actor),
            action: sql<string>`${ORG_AUDIT.settings}`.as('action'),
            targetType: sql<string>`'org'`.as('target_type'),
            targetId: sql<string>`"orgs"."id"`.as('target_id'),
            artifactId: sql<null>`NULL`.as('artifact_id'),
            // 前後の値（設定の値だけ。人・文書の中身は入らない。通報の宛先は管理者が書いた宛先）。
            detail: sql<unknown>`json(${JSON.stringify({ before, after })})`.as('detail'),
            createdAt: sql<number>`${now}`.as('created_at'),
          })
          .from(orgs)
          .where(guard),
      ),
      db
        .update(orgs)
        .set({ ...columns, updatedAt: now })
        .where(guard)
        .returning({ id: orgs.id }),
    ] as const)
    if (updated.length === 0) return changed(c)

    // ゲストあての共有が止まる・戻る（外部共有）。つないでいるゲストの部屋に、聞き直させる（上限まで。残りは30秒の聞き直し）。
    // 公開リンク・ページ・エージェント・招く決まりは、毎回の判定が設定を読むので、知らせは要らない（部屋にエージェントはつながない）。
    if (changedKeys.includes('externalSharing')) {
      const touched = await db
        .selectDistinct({ id: shares.artifactId })
        .from(shares)
        .innerJoin(artifacts, eq(artifacts.id, shares.artifactId))
        .innerJoin(
          orgMembers,
          and(
            eq(orgMembers.orgId, artifacts.orgId),
            eq(orgMembers.userId, shares.subjectId),
            eq(orgMembers.role, 'guest'),
          ),
        )
        .where(and(eq(artifacts.orgId, orgId), eq(shares.subjectType, 'user'), isNull(shares.revokedAt)))
        .limit(MAX_SHARING_NOTICES)
      await tellRooms(
        c,
        touched.map((r) => r.id),
      )
    }
    const fresh = await readOrgRow(db, orgId)
    if (!fresh) return notFound(c)
    return c.json(orgAnswer(fresh), 200, noStore)
  })

  // -------------------------------------------------------------------------------------------
  // GET /api/org/audit — 監査の記録（管理者。画面でログインした人だけ。新しい順。TC-3）
  // GET /api/org/audit.csv — 同じものを CSV で（上限まで）
  // -------------------------------------------------------------------------------------------
  app.get('/org/audit', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const orgId = await pickOrgId(db, person, c.req.query('orgId'))
    if (orgId === null) return notFound(c)
    const decision = await authorizeOrg(db, person, orgId, 'org.audit.read', deps.now())
    if (!decision.ok) return refuse(c, decision)
    const limit = parseAuditLimit(c.req.query('limit'))
    const cursor = parseAuditCursor(c.req.query('before'))
    if (limit === null || cursor === undefined) {
      return invalid(c, 'invalid_query', 'limit or before is not valid.', 'Send limit 1–200 and the "next" value.')
    }
    const rows = await auditRows(db, orgId, cursor, limit + 1)
    const items = rows.slice(0, limit).map(toAuditView)
    const last = rows.length > limit ? rows[limit - 1] : null
    return c.json({ items, next: last ? `${last.createdAt}:${last.id}` : null }, 200, noStore)
  })

  app.get('/org/audit.csv', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const orgId = await pickOrgId(db, person, c.req.query('orgId'))
    if (orgId === null) return notFound(c)
    const decision = await authorizeOrg(db, person, orgId, 'org.audit.read', deps.now())
    if (!decision.ok) return refuse(c, decision)
    const rows = await auditRows(db, orgId, null, MAX_AUDIT_CSV_ROWS + 1)
    const csv = auditCsv(rows.slice(0, MAX_AUDIT_CSV_ROWS).map(toAuditView))
    const day = new Date(deps.now()).toISOString().slice(0, 10)
    return c.body(csv, 200, {
      ...noStore,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-${day}.csv"`,
      // 上限で切ったか（画面が「古い記録は入っていません」と出す）。
      'X-Audit-Truncated': rows.length > MAX_AUDIT_CSV_ROWS ? '1' : '0',
    })
  })

  // -------------------------------------------------------------------------------------------
  // GET /api/org/members
  // -------------------------------------------------------------------------------------------
  app.get('/org/members', async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const orgId = await pickOrgId(db, person, c.req.query('orgId'))
    if (orgId === null) return notFound(c)
    // ゲストは、ここで断られる（`org.members.read` はメンバー以上）。
    const decision = await authorizeOrg(db, person, orgId, 'org.members.read', now)
    if (!decision.ok) return refuse(c, decision)
    const role = decision.orgRole as OrgRole
    const isAdmin = (role === 'admin' || role === 'owner') && person.via === 'session'

    const rows = await db
      .select({
        userId: orgMembers.userId,
        role: orgMembers.role,
        name: users.name,
        email: users.email,
        avatarUrl: users.avatarUrl,
        isActive: users.isActive,
        owned:
          sql<number>`(SELECT count(*) FROM "artifacts" oa WHERE oa."org_id" = ${orgId} AND oa."owner_id" = "org_members"."user_id")`.as(
            'owned',
          ),
        named: sql<number>`${liveNamedShareCountSql(orgId, sql`"org_members"."user_id"`)}`.as('named'),
      })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(and(eq(orgMembers.orgId, orgId), isNull(orgMembers.removedAt)))
      .orderBy(
        sql`CASE "org_members"."role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END`,
        asc(orgMembers.createdAt),
        asc(orgMembers.userId),
      )
      .limit(MAX_LISTED_MEMBERS + 1)

    const items: MemberView[] = rows.slice(0, MAX_LISTED_MEMBERS).map((r) => {
      const view: MemberView = {
        userId: r.userId,
        name: r.name,
        avatarUrl: r.avatarUrl,
        role: r.role,
        active: Boolean(r.isActive),
        isMe: r.userId === person.userId,
      }
      // メールと持ち物の数は、管理者にだけ（SPEC 6.1 の例外 (1)）。
      if (isAdmin) {
        view.email = r.email
        view.ownedCount = Number(r.owned)
        view.namedShareCount = Number(r.named)
      }
      return view
    })
    // 外した人（管理者にだけ。新しく外した順）。
    let removed: RemovedMemberView[] | undefined
    if (isAdmin) {
      const gone = await db
        .select({
          userId: orgMembers.userId,
          role: orgMembers.role,
          removedAt: orgMembers.removedAt,
          name: users.name,
          email: users.email,
          avatarUrl: users.avatarUrl,
          isActive: users.isActive,
        })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(and(eq(orgMembers.orgId, orgId), sql`"org_members"."removed_at" IS NOT NULL`))
        .orderBy(sql`"org_members"."removed_at" DESC`, asc(orgMembers.userId))
        .limit(MAX_LISTED_MEMBERS)
      removed = gone.map((r) => ({
        userId: r.userId,
        name: r.name,
        avatarUrl: r.avatarUrl,
        email: r.email,
        role: r.role,
        active: Boolean(r.isActive),
        removedAt: new Date(Number(r.removedAt)).toISOString(),
      }))
    }
    return c.json(
      {
        orgId,
        role,
        canManage: isAdmin,
        items,
        truncated: rows.length > MAX_LISTED_MEMBERS,
        ...(removed ? { removed } : {}),
        // 外すときに、本人の API キーとつないだエージェントも取り消す配置か（組織が1つの配置。直しの一覧の 60）。
        // 画面が、外す前の窓と戻す画面の文を選ぶ。管理者にだけ。
        ...(isAdmin ? { removeRevokesCredentials: removesCredentials(person) } : {}),
      },
      200,
      noStore,
    )
  })

  // -------------------------------------------------------------------------------------------
  // 外す・ゲストに替える（持ち主の移しつき）
  // -------------------------------------------------------------------------------------------
  const moveOut = async (c: Ctx, orgId: string, userId: string, change: 'remove' | 'guest', transferTo: unknown) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    if (transferTo !== undefined && transferTo !== null && !isId(transferTo)) {
      return invalid(
        c,
        'invalid_transfer',
        'transferTo must be a user id or null.',
        'Pick a member to receive the documents.',
      )
    }
    const to = (transferTo as string | null | undefined) ?? null
    const allowed = await authorizeOwnershipTransfer(db, person, orgId, { fromUserId: userId, toUserId: to }, now)
    if (!allowed.ok) {
      if (allowed.kind === 'access') return refuse(c, allowed.decision)
      return invalid(
        c,
        allowed.problem,
        allowed.problem === 'same_person'
          ? 'The documents cannot be moved to the same person.'
          : 'This person cannot receive the documents.',
        'Pick an active member of this organization (not a guest).',
      )
    }
    // 組織が1つの配置（セルフホスト）では、外すと本人のキーと許可も取り消す（SPEC 9.1。直しの一覧の 60）。
    // ここに来る人はセッションだけ（判定が SESSION_ONLY）。
    const revokeCredentials = change === 'remove' && removesCredentials(person)
    const input: MembershipChange = {
      orgId,
      userId,
      change,
      transferTo: to,
      actor: actorOf(person),
      revokeCredentials,
      now,
    }
    const result = await changeMembership(db, input, (audit) => membershipAuditStatements(db, input, audit))
    if (!result.ok) {
      switch (result.block) {
        case 'not_member':
          return notFound(c)
        case 'owner_required':
          return ownerRequired(c)
        case 'last_owner':
          return lastOwner(c)
        case 'has_artifacts':
          return c.json(
            {
              ...apiError(
                'transfer_required',
                'This person owns documents or boards in this organization.',
                'Pick a member to receive them (transferTo), then try again.',
              ),
              owned: result.owned,
            },
            API_STATUS.conflict,
          )
        case 'same_person':
        case 'recipient_not_eligible':
          return invalid(
            c,
            result.block,
            'This person cannot receive the documents.',
            'Pick an active member of this organization (not a guest).',
          )
        default:
          return changed(c)
      }
    }
    // 持ち主を移した文書と、共有を取り消した文書の部屋に知らせる（共有を取り消した方は上限まで。残りは、部屋の
    // 30秒ごとの聞き直しで止まる。SPEC 6.2）。取り消した許可は KV からも消す。
    const moved = new Set(result.movedArtifactIds)
    const unshared = result.revokedShareArtifactIds.filter((id) => !moved.has(id)).slice(0, MAX_SHARING_NOTICES)
    await afterRevocation(c, userId, result.revokedGrantIds, [...result.movedArtifactIds, ...unshared])
    return c.json(
      {
        userId,
        membership: result.membership,
        moved: result.moved,
        sharesRevoked: result.sharesRevoked,
        keysRevoked: result.keysRevoked,
        grantsRevoked: result.revokedGrantIds.length,
      },
      200,
      noStore,
    )
  }

  // -------------------------------------------------------------------------------------------
  // 外した人を戻す（直しの一覧の 44）。所属を戻して、役割を付ける。持ち主は戻らない（外すときに移した）。
  // 書く条件: した人が今も管理者、相手が今も外されている、owner として戻すなら、した人も owner。
  // -------------------------------------------------------------------------------------------
  const restore = async (
    c: Ctx,
    orgId: string,
    userId: string,
    next: OrgRole,
    actor: ActorColumns,
    now: number,
    credentials: boolean,
    /** メンバーの上限の条件（TC-4。ゲストで戻すときは、いつも成り立つ）と、当たったときの理由。 */
    seat: SQL,
    seatLost: () => Promise<OrgLimitErrorBody | null>,
  ) => {
    const db = c.get('db')
    const stillRemoved = sql`EXISTS (
      SELECT 1 FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId}
        AND tm."removed_at" IS NOT NULL
    )`
    const ownerOk: SQL = next === 'owner' ? liveOwnerSql(orgId, actor.actorUserId) : sql`1 = 1`
    const guard = sql`(${liveAdminSql(orgId, actor.actorUserId)} AND ${stillRemoved} AND ${ownerOk} AND ${seat})`
    const state = () =>
      db
        .select({
          adminOk: sql<number>`${liveAdminSql(orgId, actor.actorUserId)}`.as('admin_ok'),
          ownerOk: sql<number>`${ownerOk}`.as('owner_ok'),
          removed: sql<number>`${stillRemoved}`.as('removed'),
          role: sql<OrgRole | null>`(SELECT tm."role" FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId})`.as(
            'target_role',
          ),
        })
        .from(orgs)
        .where(eq(orgs.id, orgId))
        .limit(1)
    // 戻すときにも、外すときと同じ取り消しを1回掛ける（直しの一覧の 60 の追加の決め。SPEC 9.1）。
    // (A) この直しより前に外された人の、生きたままの指名の共有、(B) 外されている間に本人が作ったキーと、
    // つないだエージェント（組織が1つの配置だけ）が、戻したときに生き返らないように。所属を戻す文より前、同じ条件。
    const revocation = accessRevocationStatements(db, {
      orgId,
      userId,
      actor,
      now,
      when: guard,
      shares: true,
      credentials,
      reason: ORG_AUDIT.restore,
    })
    const results = (await batchAll(db, [
      state(),
      ...revocation.before,
      revocation.revokeShares,
      revocation.revokeKeys,
      revocation.revokeGrants,
      db.insert(auditLog).select(
        db
          .select({
            id: newAuditId.as('id'),
            orgId: sql<string>`"orgs"."id"`.as('org_id'),
            ...actorSelect(actor),
            action: sql<string>`${ORG_AUDIT.restore}`.as('action'),
            targetType: sql<string>`'user'`.as('target_type'),
            targetId: sql<string>`${userId}`.as('target_id'),
            artifactId: sql<null>`NULL`.as('artifact_id'),
            detail:
              sql<unknown>`json_object('from', (SELECT tm."role" FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId}), 'to', ${next})`.as(
                'detail',
              ),
            createdAt: sql<number>`${now}`.as('created_at'),
          })
          .from(orgs)
          .where(sql`"orgs"."id" = ${orgId} AND ${guard}`),
      ),
      db
        .update(orgMembers)
        .set({ role: next, removedAt: null })
        .where(sql`"org_members"."org_id" = ${orgId} AND "org_members"."user_id" = ${userId} AND ${guard}`),
      state(),
    ] as BatchItem<'sqlite'>[])) as unknown[]
    type StateRow = Awaited<ReturnType<typeof state>>[number]
    const was = (results[0] as StateRow[])[0]
    const at = revocation.before.length + 1
    const sharesGone = results[at] as { artifactId: string }[]
    const keysGone = results[at + 1] as { id: string }[]
    const grantsGone = results[at + 2] as { id: string }[]
    const now2 = (results[results.length - 1] as StateRow[])[0]
    if (!was || Number(was.adminOk) !== 1) return changed(c)
    if (Number(was.removed) !== 1) return changed(c)
    if (Number(was.ownerOk) !== 1) return ownerRequired(c)
    if (Number(now2?.removed) !== 0 || now2?.role !== next) {
      const hit = await seatLost()
      if (hit) return c.json(hit, API_STATUS.forbidden)
      return changed(c)
    }
    const revokedShareArtifactIds = [...new Set(sharesGone.map((row) => row.artifactId))]
    await afterRevocation(
      c,
      userId,
      grantsGone.map((row) => row.id),
      revokedShareArtifactIds.slice(0, MAX_SHARING_NOTICES),
    )
    return c.json(
      {
        userId,
        membership: { role: next, removed: false },
        moved: 0,
        restored: true,
        sharesRevoked: sharesGone.length,
        keysRevoked: keysGone.length,
        grantsRevoked: grantsGone.length,
      },
      200,
      noStore,
    )
  }

  // -------------------------------------------------------------------------------------------
  // POST /api/org/members — 役割を替える
  // -------------------------------------------------------------------------------------------
  app.post('/org/members', limitBody, writeLimit, async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const orgId = await pickOrgId(db, person, body.orgId === undefined ? undefined : String(body.orgId))
    if (orgId === null) return notFound(c)
    // 管理者でなければ、本文を見る前に断る（ゲスト・メンバー・エージェント）。
    const decision = await authorizeOrg(db, person, orgId, 'org.members.manage', now)
    if (!decision.ok) return refuse(c, decision)
    const { userId, role } = body
    if (!isId(userId)) return invalid(c, 'invalid_user', 'userId is required.', 'Send the id of a member.')
    if (typeof role !== 'string' || !(ASSIGNABLE_ROLES as readonly string[]).includes(role)) {
      return invalid(c, 'invalid_role', 'This role does not exist.', `Use one of ${ASSIGNABLE_ROLES.join(', ')}.`)
    }
    const next = role as OrgRole
    const actor = actorOf(person)
    // 外した人なら、戻す道（持ち物は無い。外すときに移したので）。外されていなければ、ここまでの道。
    const [current] = await db
      .select({ removedAt: orgMembers.removedAt, role: orgMembers.role })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
      .limit(1)
    // 運営の止め（TK-4。レビューの 3）: 止めた組織では、メンバー以上へ上げる・戻すを断る（読む人を増やさない）。下げるのは通す。
    const RANK: Record<string, number> = { guest: 0, member: 1, admin: 2, owner: 3 }
    const raising = !current || current.removedAt !== null || (RANK[next] ?? 0) > (RANK[current.role] ?? 0)
    if (next !== 'guest' && raising) {
      const held = await orgHoldOf(c.env, db, orgId)
      if (held !== null) return sharingHeldResponse(c, held)
    }
    // メンバーの上限（TC-4）: ゲストからメンバー以上に上げる・外した人をメンバー以上で戻すと、数が増える。
    // ゲストに下げる・ゲストで戻すは、いつでも。数えて足すのは、書く文の条件の中で（`seat`）。
    let limits: OrgLimits | null = null
    if (next !== 'guest') {
      const allowance = await checkLimits(c.env, db, orgId, { member: userId })
      if (!allowance.ok) return c.json(allowance.body, allowance.status)
      limits = allowance.limits
    }
    const seat: SQL = (limits && memberSeatSql(orgId, userId, limits)) ?? sql`1 = 1`
    const seatLost = async () => (limits ? limitProblem(db, orgId, limits, { member: userId }) : null)
    if (current?.removedAt != null) {
      return restore(c, orgId, userId, next, actor, now, removesCredentials(person), seat, seatLost)
    }
    if (next === 'guest') return moveOut(c, orgId, userId, 'guest', body.transferTo)

    // 書く条件: した人が今も管理者、相手は外されていない所属、役割が変わる、最後の生きている owner を下げない。
    const target = sql`EXISTS (
      SELECT 1 FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId}
        AND tm."removed_at" IS NULL AND tm."role" <> ${next}
    )`
    const keepsAnOwner: SQL =
      next === 'owner'
        ? sql`1 = 1`
        : // 相手が owner なら、無効にされていても数える（TU-2b。owner の居ない組織を作らない）。
          sql`NOT (
            EXISTS (
              SELECT 1 FROM "org_members" om
              WHERE om."org_id" = ${orgId} AND om."user_id" = ${userId} AND om."removed_at" IS NULL
                AND om."role" = 'owner'
            )
            AND NOT EXISTS (
              SELECT 1 FROM "org_members" om JOIN "users" ou ON ou."id" = om."user_id"
              WHERE om."org_id" = ${orgId} AND om."user_id" <> ${userId} AND om."removed_at" IS NULL
                AND om."role" = 'owner' AND ou."is_active" = 1
            )
          )`
    // owner にかかわる変更（owner に上げる・owner を下げる）は、した人も owner のときだけ（直しの一覧の 47）。
    const ownerOk: SQL =
      next === 'owner'
        ? liveOwnerSql(orgId, actor.actorUserId)
        : sql`(NOT ${liveOwnerSql(orgId, userId)} OR ${liveOwnerSql(orgId, actor.actorUserId)})`
    const guard = sql`(${liveAdminSql(orgId, actor.actorUserId)} AND ${target} AND ${ownerOk} AND ${keepsAnOwner} AND ${seat})`
    const state = () =>
      db
        .select({
          adminOk: sql<number>`${liveAdminSql(orgId, actor.actorUserId)}`.as('admin_ok'),
          ownerOk: sql<number>`${ownerOk}`.as('owner_ok'),
          role: sql<OrgRole | null>`(SELECT tm."role" FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId} AND tm."removed_at" IS NULL)`.as(
            'target_role',
          ),
          keeps: sql<number>`${keepsAnOwner}`.as('keeps'),
        })
        .from(orgs)
        .where(eq(orgs.id, orgId))
        .limit(1)
    const [before, , , after] = await batchAll(db, [
      state(),
      db.insert(auditLog).select(
        db
          .select({
            id: newAuditId.as('id'),
            orgId: sql<string>`"orgs"."id"`.as('org_id'),
            ...actorSelect(actor),
            action: sql<string>`${ORG_AUDIT.role}`.as('action'),
            targetType: sql<string>`'user'`.as('target_type'),
            targetId: sql<string>`${userId}`.as('target_id'),
            artifactId: sql<null>`NULL`.as('artifact_id'),
            detail:
              sql<unknown>`json_object('from', (SELECT tm."role" FROM "org_members" tm WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId}), 'to', ${next})`.as(
                'detail',
              ),
            createdAt: sql<number>`${now}`.as('created_at'),
          })
          .from(orgs)
          .where(sql`"orgs"."id" = ${orgId} AND ${guard}`),
      ),
      db
        .update(orgMembers)
        .set({ role: next })
        .where(sql`"org_members"."org_id" = ${orgId} AND "org_members"."user_id" = ${userId} AND ${guard}`),
      state(),
    ] as const)
    const was = before[0]
    if (!was || Number(was.adminOk) !== 1) return changed(c)
    if (was.role == null) return notFound(c)
    if (was.role === next) return c.json({ userId, membership: { role: next, removed: false }, moved: 0 }, 200, noStore)
    if (Number(was.ownerOk) !== 1) return ownerRequired(c)
    if (Number(was.keeps) !== 1) return lastOwner(c)
    if (after[0]?.role !== next) {
      const hit = await seatLost()
      if (hit) return c.json(hit, API_STATUS.forbidden)
      return changed(c)
    }
    return c.json({ userId, membership: { role: next, removed: false }, moved: 0 }, 200, noStore)
  })

  // -------------------------------------------------------------------------------------------
  // DELETE /api/org/members/:userId — 外す
  // -------------------------------------------------------------------------------------------
  app.delete('/org/members/:userId', limitBody, writeLimit, async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const orgId = await pickOrgId(db, person, body.orgId === undefined ? undefined : String(body.orgId))
    if (orgId === null) return notFound(c)
    const userId = c.req.param('userId')
    if (!isId(userId)) return notFound(c)
    return moveOut(c, orgId, userId, 'remove', body.transferTo)
  })

  return app
}

export const org = createOrgRoutes()
