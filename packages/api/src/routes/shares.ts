// 共有（T1-6a。SPEC 6.3、9.1、9.2、5.2）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/artifacts/:id/shares   共有の一覧（オーナーだけ）
//   POST   /api/artifacts/:id/shares   共有を足す（相手: 利用者／組織の全員／公開リンク）
//   PATCH  /api/shares/:id             役割・期限・見せる版を変える
//   DELETE /api/shares/:id             取り消す
//   GET    /api/shares/:id/link        公開リンクの URL を、後から読む（T2b-8。持ち主だけ・画面でログインした人だけ）
//
// 決まり:
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - **権限は authz で決める**（T1-3）。一覧は `share.view`、足す・広げるは `share.widen`、狭める・取り消すは
//   `share.narrow`。どれもオーナーだけ。**編集者は共有を変えられない**（403）。役割の無い人には 404。
//   API キーと OAuth（エージェント）は、広げる変更が「人の承認が要る」（403 `approval_required`。承認は T1-8b）。
// - 書き換えは、頻度の制限（`RL_WRITE`）→ 冪等キー → 権限 → 検め → 変更、の順（T1-5a と同じ）。
// - **`meta_rev` を照合する**（SPEC 6.1「題・共有の照合」）。共有を変えるたびに 1 進める。取り消しだけは、
//   `metaRev` を省ける（狭める変更を、すぐ通せるように。添えたときは照合する）。
// - 変更・監査の記録・`meta_rev` を進めるのは、1つの batch（1つの取引）。書く文の `WHERE` に、照合と権限の
//   条件を持つ（読んでから書く、の間に変わっても、書かない）。
// - **固定の版を選べるのは、公開リンクだけ**（SPEC 5.2）。利用者あて・組織あてに版を指したら 422。
// - **組織の外の利用者を指名すると、その組織のゲストとして足す**（SPEC 9.1）。外部共有がオフの間は、組織の外の
//   人への指名と、公開リンクを新しく作れない（理由を出して断る）。外された人は、指名しても戻らない。
// - **メールで相手を探すのは、セルフホスト（Access）だけ。** 確かめ済みのメールを持つ利用者だけが見つかる（`users.email`。
//   見つからないときの断り方は、ID で指したときと同じ。SPEC 9.1）。**クラウド版は、メールで探さない**（TM-4。SPEC v08 6.2）:
//   何も読まずに、いつも 422 `invite_by_email`（メールで人を足すのは招待。routes/invitations.ts）。
// - 期限の切れた共有が残っていても、同じ相手に共有し直せる（古い行を同じ取引で取り消してから足す）。
// - **公開リンクの印は、作った答えに出す。** D1 には、照らすためのハッシュと、Worker の秘密の鍵 `LINK_TOKEN_KEY` で閉じた
//   暗号（T2b-8。lib/link-secret.ts。共有の ID に結びつく）を置く。素の印は置かない（冪等キーの記録にも入れない。同じキーの
//   2回目の答えには `url` が無い）。後から URL を読めるのは、持ち主が画面で `GET /api/shares/:id/link` を呼んだときだけ。
//   記録（console）にも出さない。鍵が無ければ、公開リンクを作らない（503 `link_key_unavailable`）。
// - 公開リンクを作る・「今の中身」を固定するときは、部屋に版を写させる（きっかけ `share`。SPEC 5.3）。
// - 利用者あて・組織あての共有を変えたら、部屋に知らせる（`access-changed`）。知らせの失敗では、変更を取り消さない
//   （部屋は30秒ごとに聞き直す。SPEC 6.2）。公開リンクの人は部屋につながないので、リンクの変更は知らせない。
// - 答えに、相手のメールを出さない（SPEC 6.1「表示名」）。名前は表示名だけ（無ければ null。画面は「利用者」）。
//   **例外: 持ち主が画面で見る共有の一覧**（`GET /api/artifacts/:id/shares` をログインした人が読むとき）は、相手の
//   メールも出す（`subject.email`。fix 12。6.1 の2つ目の例外）。エージェント（API キー・OAuth）には出さない。
// - 時刻は、表では整数のミリ秒、答えでは ISO 8601 の文字（T1-5a と同じ）。

import { API_STATUS, type ShareRole, apiError, isShareRole } from '@app/shared'
import { type SQL, and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { authorize, authorizeWith, flagOn, orgFlagOnSql, orgSettingsColumns, visibleArtifacts } from '../authz'
import { type ActorColumns, actorOf } from '../db/actor'
import { normalizeEmail } from '../db/bootstrap-owner'
import { appendEventWhenStatement, displayName } from '../db/comments'
import { sha256Hex } from '../db/hash'
import { type NamedShareTarget, addGuestIfAbsentStatement, namedShareAllowedSql, namedShareTarget } from '../db/members'
import { artifacts, orgs, shares as sharesTable, users, versions } from '../db/schema'
import {
  InputError,
  isId,
  notFound,
  onlyFields,
  parseIdField,
  parseMetaRev,
  readJsonObject,
} from '../lib/artifact-input'
import { type AuditAction, type AuditDetail, auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import { idempotent } from '../lib/idempotency'
import { type OrgLimits, checkLimits, planPausedLinks, publicLinkRoomSql } from '../lib/limits'
import { type LimitsSlot, limitsSlot } from '../slots'
import { writeLimit } from '../lib/write-limit'
import { type HoldNotice, linkHoldOf, sharingHeldResponse, sharingHoldOf } from '../lib/moderation'
import { notifyRoom } from '../room/notify'
import { type SnapshotResult, requestSnapshot } from '../room/snapshot'
import type { AppEnv, Person } from '../types'
import { guarded, refuse } from './artifacts'
import { type LinkKeys, openLinkToken, readLinkKeys, sealLinkToken } from '../lib/link-secret'
import { generateLinkToken, publicLinkUrl } from './public'

/** 経路が外に頼るもの。テストが、部屋・時計・印を差し替えられるように、引数にしてある。 */
export interface ShareRouteDeps {
  notifyRoom: typeof notifyRoom
  requestSnapshot: typeof requestSnapshot
  now: () => number
  /** 公開リンクの印を作る（既定は 32 バイトのでたらめな値。public.ts）。 */
  newLinkToken: () => string
  /** 上限の差し込み口（TK-2。一覧で、プランで止まっているリンクを示す。無ければ本物の差し込み口）。 */
  limits?: () => LimitsSlot | null
}

export const SHARE_ROUTE_DEPS: ShareRouteDeps = {
  notifyRoom,
  requestSnapshot,
  now: () => Date.now(),
  newLinkToken: generateLinkToken,
}

/**
 * 承認つきの変更を実行するときに、承認の経路（approvals.ts の `callShareRoute`）だけが付ける値（fix 37・39。
 * SPEC 7.4「承認つきの変更の監査の『だれが』」）。HTTP の要求からは付けられない（Hono の変数は、中の処理だけが付ける）。
 * 付いていれば、監査の記録と出来事の「だれが」は**頼んだエージェント**（経路と認証情報）にし、監査の `detail` に
 * 承認の ID と承認した人を入れる（承認の監査の行 `targetId` と、ID でつながる）。共有の行の `created_by`・
 * `revoked_by` は、今までどおり、決めた人（ログインした人）。
 */
export interface ShareOnBehalf {
  /** 頼んだエージェント（承認の行の4つの列のまま）。 */
  actor: ActorColumns
  approvalId: string
  /** 承認した人。ログインした人（`person`）と同じでなければ、使わない（例外）。 */
  approvedBy: string
}

declare module '../types' {
  interface Variables {
    'share.onBehalf'?: ShareOnBehalf
  }
}

/** 監査・出来事に残す「だれが」と、監査の detail に足す承認の印。 */
function recordedBy(c: Ctx, person: Person): { actor: ActorColumns; approval: AuditDetail } {
  const onBehalf = c.get('share.onBehalf')
  if (onBehalf === undefined) return { actor: actorOf(person), approval: {} }
  if (onBehalf.approvedBy !== person.userId) throw new Error('share.onBehalf does not match the signed-in person')
  return { actor: onBehalf.actor, approval: { approvalId: onBehalf.approvalId, approvedBy: onBehalf.approvedBy } }
}

/** 監査の記録の言葉（lib/audit.ts の一覧にある。fix 14）。 */
export const SHARE_AUDIT = {
  create: 'share.create',
  update: 'share.update',
  revoke: 'share.revoke',
} as const satisfies Record<string, AuditAction>
type ShareAuditAction = (typeof SHARE_AUDIT)[keyof typeof SHARE_AUDIT]

/** メールの長さの上限（RFC 5321 の道の長さ）。 */
const EMAIL_MAX_CHARS = 254

type Ctx = Context<AppEnv>
type SubjectType = 'user' | 'org' | 'link'
const iso = (ms: number): string => new Date(ms).toISOString()
const ROLE_RANK: Record<ShareRole, number> = { viewer: 1, commenter: 2, editor: 3 }

// ---------------------------------------------------------------------------------------------
// 答えの形
// ---------------------------------------------------------------------------------------------

/**
 * 共有の1行。
 * - `state`: `active`（効いている）、`expired`（期限切れ）、`paused`（組織の外部共有がオフで止まっている。
 *   公開リンクと、ゲストへの共有）、`revoked`（取り消した。取り消しの答えにだけ出る）。
 * - `version`: `latest`（保存済みのいちばん新しい版）か、固定の版の番号（公開リンクだけ）。
 */
export interface ShareView {
  id: string
  subject:
    | {
        type: 'user'
        userId: string
        name: string | null
        /**
         * 相手のメール。**持ち主が画面で見る共有の一覧にだけ**入る（fix 12。SPEC 6.1 の表示名の2つ目の例外）。
         * エージェント（API キー・OAuth）への答えと、一覧以外の答えには入れない（キーごと無い）。
         */
        email?: string | null
        guest: boolean
        removed: boolean
      }
    | { type: 'org' }
    | {
        type: 'link'
        /**
         * 持ち主が、後から URL をコピーできるか（T2b-8。印を鍵で閉じて持っているリンク）。移行 0008 の前に作った
         * リンクは false（作った時にしか見られない）。
         */
        copyable: boolean
      }
  role: ShareRole
  version: 'latest' | number
  expiresAt: string | null
  state: 'active' | 'expired' | 'paused' | 'revoked'
  /**
   * 止まっている理由が、サービスの運営（TK-4。クラウド版の運営の画面で止めた）のとき `'ops'`、組織のプラン（TK-2。
   * プランを下げて上限を越えた分を新しいものから止める・その種類の公開リンクがプランで作れない）のとき `'plan'`。両方に
   * 当たるときは `'ops'`（運営の止めを先に見る。プランを上げても開かないため）。公開リンクの一覧（`GET /artifacts/:id/shares`）
   * だけに入る。運営の理由と申し立ての宛先は、一覧の `hold`（凍らせた等）か、`linkHold`。
   */
  pausedBy?: 'ops' | 'plan'
  /** 運営がこのリンクだけを止めたときの理由と申し立ての宛先（TK-4。一覧だけ）。 */
  linkHold?: HoldNotice
  createdAt: string
  updatedAt: string
}

interface ShareRow {
  id: string
  artifactId: string
  subjectType: string
  subjectId: string | null
  role: ShareRole
  pinnedVersion: number | null
  expiresAt: number | null
  revokedAt: number | null
  createdAt: number
  updatedAt: number
  subjectName: string | null
  /** 一覧（`shareRowsStmt`）だけが読む。ほかの所では無い。 */
  subjectEmail?: string | null
  subjectOrgRole: string | null
  subjectRemovedAt: number | null
  /** 公開リンクの印の暗号を持っているか（T2b-8。暗号そのものは読まない）。 */
  linkCopyable?: number | boolean | null
}

const isLiveExpiry = (expiresAt: unknown, now: number) =>
  expiresAt === null || (typeof expiresAt === 'number' && expiresAt > now)

function toShareView(
  row: ShareRow,
  now: number,
  externalSharingEnabled: boolean,
  options: { withEmail?: boolean; linksEnabled?: boolean } = {},
): ShareView {
  // 公開リンクが動くか（外部共有に加えて、管理者の設定の公開リンク・ページ。TC-3）。言わなければ外部共有と同じ。
  const linksEnabled = options.linksEnabled ?? externalSharingEnabled
  const guest = row.subjectType === 'user' && (row.subjectOrgRole === null || row.subjectOrgRole === 'guest')
  const state: ShareView['state'] =
    row.revokedAt !== null
      ? 'revoked'
      : !isLiveExpiry(row.expiresAt, now)
        ? 'expired'
        : (row.subjectType === 'link' && !linksEnabled) || (!externalSharingEnabled && guest)
          ? 'paused'
          : 'active'
  const subject: ShareView['subject'] =
    row.subjectType === 'user' && row.subjectId !== null
      ? {
          type: 'user',
          userId: row.subjectId,
          name: displayName(row.subjectName),
          ...(options.withEmail ? { email: row.subjectEmail ?? null } : {}),
          guest,
          removed: row.subjectRemovedAt !== null,
        }
      : row.subjectType === 'org'
        ? { type: 'org' }
        : { type: 'link', copyable: Boolean(row.linkCopyable) }
  return {
    id: row.id,
    subject,
    role: row.role,
    version: row.pinnedVersion ?? 'latest',
    expiresAt: typeof row.expiresAt === 'number' ? iso(row.expiresAt) : null,
    state,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

// ---------------------------------------------------------------------------------------------
// 文
// ---------------------------------------------------------------------------------------------

/** 共有の行（相手の名前と、その組織での役割つき）を読む文の、選ぶ列。 */
const SHARE_COLUMNS = {
  id: sharesTable.id,
  artifactId: sharesTable.artifactId,
  subjectType: sharesTable.subjectType,
  subjectId: sharesTable.subjectId,
  role: sharesTable.role,
  pinnedVersion: sharesTable.pinnedVersion,
  expiresAt: sharesTable.expiresAt,
  revokedAt: sharesTable.revokedAt,
  createdAt: sharesTable.createdAt,
  updatedAt: sharesTable.updatedAt,
  subjectName: sql<string | null>`(
    SELECT su."name" FROM "users" su WHERE "shares"."subject_type" = 'user' AND su."id" = "shares"."subject_id"
  )`.as('subject_name'),
  subjectEmail: sql<string | null>`(
    SELECT su."email" FROM "users" su WHERE "shares"."subject_type" = 'user' AND su."id" = "shares"."subject_id"
  )`.as('subject_email'),
  subjectOrgRole: sql<string | null>`(
    SELECT sm."role" FROM "org_members" sm JOIN "artifacts" sa ON sa."id" = "shares"."artifact_id"
    WHERE "shares"."subject_type" = 'user' AND sm."org_id" = sa."org_id" AND sm."user_id" = "shares"."subject_id"
  )`.as('subject_org_role'),
  subjectRemovedAt: sql<number | null>`(
    SELECT sm."removed_at" FROM "org_members" sm JOIN "artifacts" sa ON sa."id" = "shares"."artifact_id"
    WHERE "shares"."subject_type" = 'user' AND sm."org_id" = sa."org_id" AND sm."user_id" = "shares"."subject_id"
  )`.as('subject_removed_at'),
  // 暗号そのものは読まない（持っているかだけ）。
  linkCopyable: sql<number>`("shares"."link_token_enc" IS NOT NULL)`.as('link_copyable'),
}

function shareRowsStmt(db: DrizzleD1Database, where: SQL | undefined) {
  return db
    .select(SHARE_COLUMNS)
    .from(sharesTable)
    .where(where)
    .orderBy(asc(sharesTable.createdAt), asc(sharesTable.id))
}

/** 文書・ボードの、共有に要る列（`meta_rev`、組織、持ち主、外部共有のオンオフ、公開リンクとページの設定、種類）。 */
function artifactStmt(db: DrizzleD1Database, artifactId: string) {
  return db
    .select({
      orgId: artifacts.orgId,
      ownerId: artifacts.ownerId,
      metaRev: artifacts.metaRev,
      kind: artifacts.kind,
      externalSharingEnabled: orgs.externalSharingEnabled,
      // 管理者の設定（TC-3）。読むのは authz/org-settings.ts の列だけ。
      publicLinksEnabled: orgSettingsColumns.publicLinksEnabled,
      pagesEnabled: orgSettingsColumns.pagesEnabled,
    })
    .from(artifacts)
    .innerJoin(orgs, eq(orgs.id, artifacts.orgId))
    .where(eq(artifacts.id, artifactId))
    .limit(1)
}

/** 共有の行が「生きている」（取り消されておらず、期限の内）条件。表の別名 `alias` の列で書く。 */
const liveShareSql = (alias: string, now: number) =>
  sql.raw(
    `${alias}."revoked_at" IS NULL AND (${alias}."expires_at" IS NULL OR (typeof(${alias}."expires_at") IN ('integer', 'real') AND ${alias}."expires_at" > ${Number(now)}))`,
  )

/**
 * 書く文の条件: 文書・ボードが、ごみ箱の外にあり、`meta_rev` が `expected` で、この人が、今もこの操作をできる。
 * 読んでから書くまでの間に、番号が進んだ・持ち主が変わった・ごみ箱に入った・組織から外れた、なら書かない。
 */
function artifactOkSql(
  person: Person,
  artifactId: string,
  expected: number,
  now: number,
  action: 'share.widen' | 'share.narrow',
  extra?: SQL,
) {
  return sql`EXISTS (
    SELECT 1 FROM "artifacts"
    WHERE "artifacts"."id" = ${artifactId} AND "artifacts"."meta_rev" = ${expected}
      AND "artifacts"."deleted_at" IS NULL AND ${visibleArtifacts(person, now, action).where}
      ${extra === undefined ? sql`` : sql`AND ${extra}`}
  )`
}

/**
 * 共有の監査の記録を1行足す文（`where` が成り立つときだけ。fix 14: lib/audit.ts の `auditWhenStatement` を使う）。
 * 対象は共有の行（`targetType: 'share'`）。文書・ボードの行から1行だけ選ぶ。
 */
function shareAuditStatement(
  db: DrizzleD1Database,
  entry: {
    orgId: string
    actor: ActorColumns
    action: ShareAuditAction
    shareId: string
    artifactId: string
    detail: AuditDetail
    now: number
  },
  where: SQL,
) {
  return auditWhenStatement(
    db,
    {
      orgId: entry.orgId,
      actor: entry.actor,
      action: entry.action,
      targetType: 'share',
      targetId: entry.shareId,
      artifactId: entry.artifactId,
      detail: entry.detail,
      now: entry.now,
    },
    artifacts,
    and(eq(artifacts.id, entry.artifactId), where),
  )
}

/** 共有を変えたときの出来事の種類（fix 10。SPEC T1-6a の(い)）。 */
export const SHARE_CHANGED_EVENT = 'share.changed'

/**
 * 出来事 `share.changed` を足す文（`when` が成り立つときだけ。監査の記録と同じ条件を渡す）。中身は**相手の種類と、
 * 広げた・狭めた、だけ**。相手の ID・メール・リンクの印は入れない（出来事は、編集以上の全員が読む）。
 */
function shareChangedEventStatement(
  db: DrizzleD1Database,
  input: { artifactId: string; actor: ActorColumns; subjectType: SubjectType; change: 'widen' | 'narrow' },
  when: SQL,
) {
  return appendEventWhenStatement(
    db,
    {
      artifactId: input.artifactId,
      type: SHARE_CHANGED_EVENT,
      payload: { subjectType: input.subjectType, change: input.change },
      actor: input.actor,
    },
    when,
  )
}

/** `meta_rev` を 1 進める文。`when` が成り立つときだけ。 */
function bumpMetaRevStatement(db: DrizzleD1Database, artifactId: string, expected: number, when: SQL) {
  return db
    .update(artifacts)
    .set({ metaRev: sql`${artifacts.metaRev} + 1` })
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.metaRev, expected), when))
    .returning({ metaRev: artifacts.metaRev })
}

// ---------------------------------------------------------------------------------------------
// 入力
// ---------------------------------------------------------------------------------------------

type SubjectInput =
  | { type: 'user'; userId: string }
  | { type: 'user'; email: string }
  | { type: 'org' }
  | { type: 'link' }

function parseSubject(value: unknown): SubjectInput {
  const bad = () =>
    new InputError(
      'invalid_subject',
      '"subject" must say who to share with.',
      'Send {"type":"user","userId":…}, {"type":"user","email":…}, {"type":"org"} or {"type":"link"}.',
    )
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad()
  const v = value as Record<string, unknown>
  if (v.type === 'org' || v.type === 'link') {
    onlyFields(v, ['type'])
    return { type: v.type }
  }
  if (v.type !== 'user') throw bad()
  onlyFields(v, ['type', 'userId', 'email'])
  if ((v.userId === undefined) === (v.email === undefined)) {
    throw new InputError('invalid_subject', 'Give the person by "userId" or by "email", not both.', 'Send one of them.')
  }
  if (v.userId !== undefined) return { type: 'user', userId: parseIdField(v.userId, 'userId') }
  const email = typeof v.email === 'string' ? normalizeEmail(v.email) : null
  if (email === null || email.length > EMAIL_MAX_CHARS || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new InputError('invalid_email', '"email" is not an email address.', 'Send the address as text.')
  }
  return { type: 'user', email }
}

function parseRole(value: unknown, subject: SubjectType, fallback: ShareRole | undefined): ShareRole | undefined {
  if (value === undefined) return fallback
  if (!isShareRole(value)) {
    throw new InputError('invalid_role', '"role" must be "viewer", "commenter" or "editor".', 'Send one of them.')
  }
  if (subject === 'link' && value !== 'viewer') {
    throw new InputError('link_role_viewer_only', 'A public link can only let people read.', 'Send "role": "viewer".')
  }
  return value
}

/** 見せる版: `latest`、`current`（今の中身を版にして固定する）、版の番号（固定）。 */
type VersionChoice = 'latest' | 'current' | number

function parseVersion(value: unknown, subject: SubjectType): VersionChoice | undefined {
  if (value === undefined) return undefined
  const choice: VersionChoice | null =
    value === 'latest' || value === 'current'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
        ? value
        : null
  if (choice === null) {
    throw new InputError(
      'invalid_version',
      '"version" must be "latest", "current" or a version number.',
      'Send "latest", "current" or a whole number from 1.',
    )
  }
  if (subject !== 'link' && choice !== 'latest') {
    throw new InputError(
      'pinned_version_not_allowed',
      'Only a public link can show a fixed version. People and the whole organization always see the latest.',
      'Leave "version" out, or create a public link instead.',
    )
  }
  return choice
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/** 期限。`undefined` は「変えない」（作るときは「無し」）、`null` は「無し」。過去の時刻は断る。 */
function parseExpiresAt(value: unknown, now: number): number | null | undefined {
  if (value === undefined || value === null) return value
  const ms = typeof value === 'string' && ISO_TIME.test(value) ? Date.parse(value) : Number.NaN
  if (!Number.isSafeInteger(ms)) {
    throw new InputError(
      'invalid_expires_at',
      '"expiresAt" must be a date and time with a time zone.',
      'Send it like "2026-12-31T23:59:00Z", or null for no end.',
    )
  }
  if (ms <= now) {
    throw new InputError('invalid_expires_at', '"expiresAt" is in the past.', 'Send a time in the future, or null.')
  }
  return ms
}

/** `?metaRev=` の値（取り消しで、省いてよい）。 */
function parseMetaRevQuery(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!/^(0|[1-9][0-9]{0,14})$/.test(value)) return parseMetaRev(Number.NaN)
  return parseMetaRev(Number(value))
}

// ---------------------------------------------------------------------------------------------
// 断るときの答え
// ---------------------------------------------------------------------------------------------

function metaRevConflict(c: Ctx, current: number) {
  return c.json(
    {
      ...apiError(
        'meta_rev_conflict',
        'The sharing of this item was changed since you last read it.',
        'Read the shares again, then send the change with the new "metaRev".',
      ),
      current: { metaRev: current },
    },
    API_STATUS.conflict,
  )
}

/** 指名の相手が見つからない（無い、無効、メールで探して1人に決まらない）。どれも同じ答え（存在を漏らさない）。 */
const userNotFound = (c: Ctx) =>
  c.json(
    apiError(
      'user_not_found',
      'We could not find that person.',
      'Check the person, or ask them to sign in once first.',
    ),
    API_STATUS.unprocessable,
  )

/**
 * メールで探してよい配置か。セルフホスト（Access）だけ（1つの組織の中で、前からの動き）。
 * クラウド版（差し込んだログイン）は、だれが利用者かを外から調べられるので、探さない（TM-4）。
 */
const emailLookupAllowed = (c: Ctx) => c.env.LOGIN_PROVIDER === 'access'

/** クラウド版で、メールで人を指したとき。いつも同じ答え（相手の様子を何も読まない）。 */
const inviteByEmail = (c: Ctx, artifactId: string) =>
  c.json(
    apiError(
      'invite_by_email',
      'People are added by email with an invitation here. Sharing does not look people up by email.',
      `Invite them while signed in (POST /api/artifacts/${artifactId}/invitations with "email" and "role"), or name the person by "userId".`,
    ),
    API_STATUS.unprocessable,
  )

const userRemoved = (c: Ctx) =>
  c.json(
    apiError(
      'user_removed',
      'This person was removed from the organization.',
      'Ask an administrator to add them back first.',
    ),
    API_STATUS.unprocessable,
  )

const externalSharingOff = (c: Ctx) =>
  c.json(
    apiError(
      'external_sharing_off',
      'Sharing outside the organization is turned off.',
      'Ask an administrator to turn external sharing on.',
    ),
    API_STATUS.forbidden,
  )

const domainNotAllowed = (c: Ctx) =>
  c.json(
    apiError(
      'domain_not_allowed',
      'Your organization only shares with people outside it at some email domains, and this person is not at one of them.',
      'Share with someone at an allowed domain, or ask an administrator.',
    ),
    API_STATUS.forbidden,
  )

const publicLinksOff = (c: Ctx) =>
  c.json(
    apiError(
      'public_links_off',
      'An administrator has turned off public links for this organization.',
      'Share with people by name instead, or ask an administrator to turn public links on.',
    ),
    API_STATUS.forbidden,
  )

const pagesOff = (c: Ctx) =>
  c.json(
    apiError(
      'pages_off',
      'An administrator has turned off pages for this organization, so a page cannot get a public link.',
      'Ask an administrator to turn pages on.',
    ),
    API_STATUS.forbidden,
  )

type LinkArt = { kind: string; externalSharingEnabled: unknown; publicLinksEnabled: unknown; pagesEnabled: unknown }

/** 公開リンクを、今、作れる・動かせるか（TC-3）。止まっている理由か、null。判定の `decideLink` と同じ順。 */
function linkBlock(art: LinkArt): 'external_sharing_off' | 'public_links_off' | 'pages_off' | null {
  if (!flagOn(art.externalSharingEnabled)) return 'external_sharing_off'
  if (!flagOn(art.publicLinksEnabled)) return 'public_links_off'
  if (art.kind === 'page' && !flagOn(art.pagesEnabled)) return 'pages_off'
  return null
}

const refuseLink = (c: Ctx, block: NonNullable<ReturnType<typeof linkBlock>>) =>
  block === 'external_sharing_off'
    ? externalSharingOff(c)
    : block === 'public_links_off'
      ? publicLinksOff(c)
      : pagesOff(c)

/** 書く文の条件: 公開リンクを作れる（外部共有・公開リンクがオン。ページなら、ページもオン）。 */
const linkAllowedSql = (orgId: string, kind: string): SQL =>
  and(
    sql`EXISTS (SELECT 1 FROM "orgs" lo WHERE lo."id" = ${orgId} AND lo."external_sharing_enabled" = 1)`,
    orgFlagOnSql(orgId, 'publicLinks'),
    kind === 'page' ? orgFlagOnSql(orgId, 'pages') : undefined,
  ) as SQL

const alreadyShared = (c: Ctx, shareId: string) =>
  c.json(
    {
      ...apiError('already_shared', 'This is already shared with them.', 'Change the existing share instead.'),
      current: { shareId },
    },
    API_STATUS.conflict,
  )

const versionNotFound = () =>
  new InputError('version_not_found', 'There is no such version.', 'Pick a version from the version list.')

/** 部屋が版を写せなかったとき。 */
/** 公開リンクの鍵（`LINK_TOKEN_KEY`）が無い・使えない（T2b-8）。 */
function linkKeyUnavailable(c: Ctx) {
  return c.json(
    apiError(
      'link_key_unavailable',
      'Public links cannot be made or copied on this server right now.',
      'Ask an administrator to set LINK_TOKEN_KEY (see section 2c of docs/en/self-host.md).',
    ),
    API_STATUS.unavailable,
  )
}

function snapshotFailed(c: Ctx, result: Extract<SnapshotResult, { ok: false }>) {
  if (result.detail === 'artifact_gone' || result.detail === 'version_not_found') return notFound(c)
  // 壊れた記録で編集を止めている部屋は、版を写さない（T1-7a）。欠けた中身を公開しないため、共有も作らない。
  if (result.detail === 'apply_frozen') {
    return c.json(
      apiError(
        'room_frozen',
        'Editing is stopped for this document.',
        'Ask an administrator to check it, then try again.',
      ),
      API_STATUS.unavailable,
    )
  }
  console.error('shares: the room could not save a version to share:', result.reason, result.detail ?? '')
  return c.json(
    apiError('version_unavailable', 'We could not save the version to share right now.', 'Try again in a moment.'),
    API_STATUS.unavailable,
  )
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

export function createShareRoutes(deps: ShareRouteDeps = SHARE_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  /** 部屋に知らせる。失敗しても、変更は取り消さない。 */
  const tellRoom = async (c: Ctx, artifactId: string) => {
    try {
      await deps.notifyRoom(c.env, artifactId, { kind: 'access-changed' })
    } catch (err) {
      console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
    }
  }

  // -------------------------------------------------------------------------------------------
  // 一覧（オーナーだけ）
  // -------------------------------------------------------------------------------------------
  app.get(
    '/artifacts/:id/shares',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const now = deps.now()
      const { decision, extras } = await authorizeWith(
        db,
        c.get('person'),
        id,
        'share.view',
        now,
        artifactStmt(db, id),
        shareRowsStmt(db, and(eq(sharesTable.artifactId, id), isNull(sharesTable.revokedAt))),
      )
      if (!decision.ok) return refuse(c, decision)
      const [artifactRows, rows] = extras
      const art = artifactRows[0]
      if (!art) return notFound(c)
      const external = Boolean(art.externalSharingEnabled)
      const block = linkBlock(art)
      // 相手のメールは、持ち主が画面（ログインした人）で見るときだけ（fix 12。エージェントの答えには入れない。SPEC 7.1）。
      const withEmail = c.get('person').via === 'session'
      // 運営の止め（TK-4。クラウド版だけ。OSS 版では何も読まない）。読めなければ、印を付けない（一覧は読む道）。
      const sharingHold = await sharingHoldOf(c.env, db, id)
      const linkHolds = new Map<string, HoldNotice>()
      for (const row of rows as ShareRow[]) {
        if (row.subjectType !== 'link') continue
        const hold = await linkHoldOf(c.env, db, row.id)
        if (hold !== null && hold !== 'unavailable') linkHolds.set(row.id, hold)
      }
      const heldByOps = sharingHold !== null && sharingHold !== 'unavailable'
      // プランで止まっている公開リンク（TK-2。7.2）。差し込み口が無い（OSS 版）ときは読まない。
      const liveLinks = (rows as ShareRow[]).filter((row) => row.subjectType === 'link').map((row) => row.id)
      const planPaused = await planPausedLinks(
        c.env,
        db,
        { orgId: art.orgId, kind: art.kind, shareIds: liveLinks },
        (deps.limits ?? limitsSlot)(),
      )
      return c.json({
        artifactId: id,
        metaRev: art.metaRev,
        externalSharingEnabled: external,
        // 公開リンクが止まっている理由（TC-3。画面が、リンクの欄に出す）。動いていれば null。
        linkBlock: block,
        // 運営が、このアーティファクトの共有と公開を止めている（凍らせた、組織や持ち主を止めた。TK-4）。無ければ null。
        hold: sharingHold === 'unavailable' ? null : sharingHold,
        items: (rows as ShareRow[]).map((row) => {
          const view = toShareView(row, now, external, { withEmail, linksEnabled: block === null })
          if (view.state !== 'active') return view
          // 順に見る: 運営の止め（TK-4）→ プランの止め（TK-2）。
          const linkHold = linkHolds.get(row.id)
          if (linkHold) return { ...view, state: 'paused' as const, pausedBy: 'ops' as const, linkHold }
          // 運営がアーティファクトごと止めている（`hold`）ときは、プランの札を重ねない（理由は運営の止め。プランを上げても開かない）。
          if (heldByOps) return view
          if (planPaused.has(row.id)) return { ...view, state: 'paused' as const, pausedBy: 'plan' as const }
          return view
        }),
      })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 公開リンクの URL を、後からコピーする（T2b-8。持ち主だけ。画面でログインした人だけ）
  // -------------------------------------------------------------------------------------------
  // - 判定は `share.view`（オーナーだけ。編集の人は 403、役割の無い人は 404）。エージェント（API キー・OAuth）には
  //   出さない（印を渡すことになるため。作った時の答えだけ）。
  // - 取り消したリンク・公開リンクでない共有・無い ID は、同じ 404。移行 0008 の前に作ったリンクは 409（後からは出せない）。
  // - 答えは覚えさせない（`no-store`）。印を記録に出さない。
  app.get(
    '/shares/:shareId/link',
    writeLimit,
    guarded(async (c) => {
      const shareId = c.req.param('shareId')
      if (!isId(shareId)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = deps.now()
      const [row] = await db
        .select({
          artifactId: sharesTable.artifactId,
          subjectType: sharesTable.subjectType,
          revokedAt: sharesTable.revokedAt,
          tokenEnc: sharesTable.linkTokenEnc,
        })
        .from(sharesTable)
        .where(eq(sharesTable.id, shareId))
        .limit(1)
      if (!row) return notFound(c)
      const decision = await authorize(db, person, row.artifactId, 'share.view', now)
      if (!decision.ok) return refuse(c, decision)
      if (person.via !== 'session') {
        return c.json(
          apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
          403,
        )
      }
      if (row.subjectType !== 'link' || row.revokedAt !== null) return notFound(c)
      if (row.tokenEnc === null) {
        return c.json(
          apiError(
            'link_not_copyable',
            'This link was made before links could be copied later.',
            'Make a new link, and stop this one if you no longer need it.',
          ),
          API_STATUS.conflict,
        )
      }
      const checked = await readLinkKeys(c.env)
      if (!checked.ok) {
        console.warn('share link copy refused:', checked.detail)
        return linkKeyUnavailable(c)
      }
      const token = await openLinkToken(checked.keys, shareId, row.tokenEnc)
      if (token === null) {
        // 鍵を替えて、前の鍵を外した後に、閉じ直していない行（docs/self-host.md の手順の外）。
        console.warn('share link copy refused: the stored link cannot be opened with the current keys')
        return linkKeyUnavailable(c)
      }
      return c.json({ url: publicLinkUrl(c.env.PUBLIC_ORIGIN, token) }, 200, { 'Cache-Control': 'no-store' })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 足す（オーナーだけ。広げる変更）
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts/:id/shares',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['metaRev', 'subject', 'role', 'version', 'expiresAt'])
      const expected = parseMetaRev(body.metaRev)
      const subject = parseSubject(body.subject)
      const role = parseRole(body.role, subject.type, 'viewer') as ShareRole
      const version = parseVersion(body.version, subject.type) ?? 'latest'
      const expiresAt = parseExpiresAt(body.expiresAt, deps.now()) ?? null
      // クラウド版では、メールで利用者を探さない（TM-4。SPEC v08 6.2 の最後の決まり、12章「メールで探す」）。
      // 何も読まずに、いつも同じ答え（いる・いない、共有済み、権限のどれでも同じ。時間の差も出ない）。メールで人を足すのは招待。
      if (subject.type === 'user' && 'email' in subject && !emailLookupAllowed(c)) return inviteByEmail(c, id)

      return idempotent(
        c,
        { operation: `POST /api/artifacts/${id}/shares`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()

          // 1. 権限と、文書の様子と、（固定の版を指したなら）その版があるかを、1回で読む。
          const { decision, extras } = await authorizeWith(
            db,
            person,
            id,
            'share.widen',
            now,
            artifactStmt(db, id),
            db
              .select({ versionNo: versions.versionNo })
              .from(versions)
              .where(
                and(eq(versions.artifactId, id), eq(versions.versionNo, typeof version === 'number' ? version : 0)),
              )
              .limit(1),
          )
          if (!decision.ok) return refuse(c, decision)
          const art = extras[0][0]
          if (!art) return notFound(c)
          if (art.metaRev !== expected) return metaRevConflict(c, art.metaRev)
          if (typeof version === 'number' && extras[1].length === 0) throw versionNotFound()
          // 運営の止め（TK-4）: 凍らせたもの・止めた組織や持ち主のものには、共有も公開リンクも足せない。
          const held = await sharingHoldOf(c.env, db, id)
          if (held !== null) return sharingHeldResponse(c, held)

          // 2. 相手を決める。
          let subjectId: string | null = null
          let subjectGuest = false
          let subjectName: string | null = null
          if (subject.type === 'user') {
            const userId = 'userId' in subject ? subject.userId : await findUserByEmail(db, subject.email)
            if (userId === null) return userNotFound(c)
            if (userId === art.ownerId) {
              throw new InputError('cannot_share_with_owner', 'The owner can already use this.', 'Pick someone else.')
            }
            const target = await namedShareTarget(db, art.orgId, userId)
            const refused = refuseTarget(c, target)
            if (refused) return refused
            subjectId = userId
            subjectGuest = target.role === null || target.role === 'guest'
            const [named] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
            subjectName = named?.name ?? null
          } else if (subject.type === 'org') {
            subjectId = art.orgId
          } else {
            const block = linkBlock(art)
            if (block !== null) return refuseLink(c, block)
          }
          // 公開リンクの上限（TC-4。数と、種類ごとの可否）。数えて足すのは、下の行を足す文の中で。
          let linkLimits: OrgLimits | null = null
          if (subject.type === 'link') {
            const allowance = await checkLimits(c.env, db, art.orgId, { publicLink: art.kind })
            if (!allowance.ok) return c.json(allowance.body, allowance.status)
            linkLimits = allowance.limits
          }
          if (subjectId !== null) {
            const [live] = await liveShareStmt(db, id, subject.type, subjectId, now)
            if (live) return alreadyShared(c, live.id)
          }

          // 2a. 公開リンクは、印を閉じる鍵が要る（T2b-8。持ち主が後から URL をコピーするため）。無ければ作らない。
          let linkKeys: LinkKeys | null = null
          if (subject.type === 'link') {
            const checked = await readLinkKeys(c.env)
            if (!checked.ok) {
              console.warn('share link refused:', checked.detail)
              return linkKeyUnavailable(c)
            }
            linkKeys = checked.keys
          }

          // 3. 公開リンクは、今の中身を版にしてから作る（SPEC 5.3「共有のリンクを作るとき」）。
          let pinned: number | null = typeof version === 'number' ? version : null
          if (subject.type === 'link' && typeof version !== 'number') {
            const snap = await deps.requestSnapshot(c.env, id, { trigger: 'share', actor: actorOf(person) })
            if (!snap.ok) return snapshotFailed(c, snap)
            if (version === 'current') pinned = snap.versionNo
          }

          // 4. 書く（1つの取引）。条件は、どの文も同じ（番号・権限・相手・同じ相手の生きた共有が無いこと）。
          const shareId = crypto.randomUUID()
          const token = subject.type === 'link' ? deps.newLinkToken() : null
          const tokenHash = token === null ? null : await sha256Hex(token)
          // 印は、鍵で閉じて持つ（D1 だけでは開けない。共有の ID に結びつける）。
          const tokenEnc = token === null || linkKeys === null ? null : await sealLinkToken(linkKeys, shareId, token)
          const subjectCond =
            subject.type === 'user' && subjectId !== null
              ? namedShareAllowedSql(art.orgId, subjectId)
              : subject.type === 'link'
                ? and(
                    linkAllowedSql(art.orgId, art.kind),
                    linkLimits === null ? undefined : publicLinkRoomSql(art.orgId, art.kind, linkLimits),
                    pinned === null
                      ? undefined
                      : sql`EXISTS (SELECT 1 FROM "versions" lv WHERE lv."artifact_id" = ${id} AND lv."version_no" = ${pinned})`,
                  )
                : undefined
          const noLiveTwin =
            subjectId === null
              ? undefined
              : sql`NOT EXISTS (
                  SELECT 1 FROM "shares" ls
                  WHERE ls."artifact_id" = ${id} AND ls."subject_type" = ${subject.type} AND ls."subject_id" = ${subjectId}
                    AND ${liveShareSql('ls', now)}
                )`
          // 持ち主へは共有しない（読んだ後に持ち主が変わっていたら、`meta_rev` も進んでいるので、照合で止まる）。
          const notOwner = subjectId === null ? undefined : sql`"artifacts"."owner_id" <> ${subjectId}`
          const cond = and(
            artifactOkSql(person, id, expected, now, 'share.widen', notOwner),
            subjectCond,
            noLiveTwin,
          ) as SQL
          const created = sql`EXISTS (SELECT 1 FROM "shares" cs WHERE cs."id" = ${shareId})`
          const { actor, approval } = recordedBy(c, person)
          const view = toShareView(
            {
              id: shareId,
              artifactId: id,
              subjectType: subject.type,
              subjectId,
              role,
              pinnedVersion: pinned,
              expiresAt,
              revokedAt: null,
              createdAt: now,
              updatedAt: now,
              subjectName,
              subjectOrgRole: subject.type === 'user' ? (subjectGuest ? 'guest' : 'member') : null,
              subjectRemovedAt: null,
              linkCopyable: tokenEnc !== null,
            },
            now,
            Boolean(art.externalSharingEnabled),
          )
          const statements = [
            ...idem.guard(),
            // 期限の切れた、取り消していない行は、同じ取引で取り消す（表の一意の決まりは、期限を見ないため）。
            ...(subjectId === null
              ? []
              : [
                  db
                    .update(sharesTable)
                    .set({ revokedAt: now, revokedBy: person.userId, updatedAt: now })
                    .where(
                      and(
                        eq(sharesTable.artifactId, id),
                        eq(sharesTable.subjectType, subject.type),
                        eq(sharesTable.subjectId, subjectId),
                        isNull(sharesTable.revokedAt),
                        sql`NOT (${liveShareSql('"shares"', now)})`,
                        cond,
                      ),
                    ),
                ]),
            db.insert(sharesTable).select(
              db
                .select({
                  id: sql<string>`${shareId}`.as('id'),
                  artifactId: sql<string>`${id}`.as('artifact_id'),
                  subjectType: sql<string>`${subject.type}`.as('subject_type'),
                  subjectId: sql<string | null>`${subjectId}`.as('subject_id'),
                  role: sql<string>`${role}`.as('role'),
                  pinnedVersion: sql<number | null>`${pinned}`.as('pinned_version'),
                  expiresAt: sql<number | null>`${expiresAt}`.as('expires_at'),
                  revokedAt: sql<null>`NULL`.as('revoked_at'),
                  revokedBy: sql<null>`NULL`.as('revoked_by'),
                  linkTokenHash: sql<string | null>`${tokenHash}`.as('link_token_hash'),
                  linkTokenEnc: sql<string | null>`${tokenEnc}`.as('link_token_enc'),
                  createdBy: sql<string>`${person.userId}`.as('created_by'),
                  createdAt: sql<number>`${now}`.as('created_at'),
                  updatedAt: sql<number>`${now}`.as('updated_at'),
                })
                .from(artifacts)
                .where(and(eq(artifacts.id, id), cond)),
            ),
            ...(subject.type === 'user' && subjectId !== null
              ? [addGuestIfAbsentStatement(db, art.orgId, subjectId, now, created)]
              : []),
            shareAuditStatement(
              db,
              {
                orgId: art.orgId,
                actor,
                action: SHARE_AUDIT.create,
                shareId,
                artifactId: id,
                detail: {
                  subjectType: subject.type,
                  subjectId,
                  role,
                  pinnedVersion: pinned,
                  expires: expiresAt !== null,
                  metaRev: expected + 1,
                  ...approval,
                },
                now,
              },
              created,
            ),
            shareChangedEventStatement(
              db,
              { artifactId: id, actor, subjectType: subject.type, change: 'widen' },
              created,
            ),
            bumpMetaRevStatement(db, id, expected, created),
            // 冪等キーの記録には、印（URL）を入れない。2回目の答えは、`url` が null。
            ...idem.commit(
              201,
              { share: view, metaRev: expected + 1, ...(token === null ? {} : { url: null }) },
              { artifactId: id, action: 'share.view' },
              true,
            ),
          ]
          const results = await batchAll(db, statements as never)
          const bumped = results[statements.length - (idem.active ? 2 : 1)] as { metaRev: number }[]
          if (bumped.length === 0) {
            // 読んでから書くまでの間に、何かが変わった。理由を読み直して答える。
            return explainRefusedCreate(c, db, person, id, expected, subject.type, subjectId, pinned)
          }
          if (subject.type !== 'link') await tellRoom(c, id)
          return c.json(
            {
              share: view,
              metaRev: expected + 1,
              ...(token === null ? {} : { url: publicLinkUrl(c.env.PUBLIC_ORIGIN, token) }),
            },
            201,
          )
        },
        { now: deps.now },
      )
    }),
  )

  /** 書けなかった理由を読み直す（作る）。 */
  async function explainRefusedCreate(
    c: Ctx,
    db: DrizzleD1Database,
    person: Person,
    id: string,
    expected: number,
    subjectType: SubjectType,
    subjectId: string | null,
    pinned: number | null,
  ): Promise<Response> {
    const now = deps.now()
    const { decision, extras } = await authorizeWith(db, person, id, 'share.widen', now, artifactStmt(db, id))
    if (!decision.ok) return refuse(c, decision)
    const art = extras[0][0]
    if (!art) return notFound(c)
    if (art.metaRev !== expected) return metaRevConflict(c, art.metaRev)
    if (subjectType === 'user' && subjectId !== null) {
      const refused = refuseTarget(c, await namedShareTarget(db, art.orgId, subjectId))
      if (refused) return refused
    }
    if (subjectType === 'link') {
      const block = linkBlock(art)
      if (block !== null) return refuseLink(c, block)
      // 同時に作った分で、公開リンクの上限に当たった（TC-4）。
      const allowance = await checkLimits(c.env, db, art.orgId, { publicLink: art.kind })
      if (!allowance.ok) return c.json(allowance.body, allowance.status)
    }
    if (subjectId !== null) {
      const [live] = await liveShareStmt(db, id, subjectType, subjectId, now)
      if (live) return alreadyShared(c, live.id)
    }
    if (pinned !== null) {
      const [row] = await db
        .select({ versionNo: versions.versionNo })
        .from(versions)
        .where(and(eq(versions.artifactId, id), eq(versions.versionNo, pinned)))
        .limit(1)
      if (!row) throw versionNotFound()
    }
    return c.json(
      apiError(
        'share_conflict',
        'The sharing of this item changed while saving.',
        'Read the shares again, then retry.',
      ),
      API_STATUS.conflict,
    )
  }

  // -------------------------------------------------------------------------------------------
  // 変える（役割・期限・見せる版）
  // -------------------------------------------------------------------------------------------
  app.patch(
    '/shares/:shareId',
    writeLimit,
    guarded(async (c) => {
      const shareId = c.req.param('shareId')
      if (!isId(shareId)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['metaRev', 'role', 'version', 'expiresAt'])
      const expected = parseMetaRev(body.metaRev)
      if (body.role === undefined && body.version === undefined && body.expiresAt === undefined) {
        throw new InputError(
          'nothing_to_change',
          'There is nothing to change.',
          'Send "role", "version", "expiresAt", or more than one.',
        )
      }

      return idempotent(
        c,
        { operation: `PATCH /api/shares/${shareId}`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const row = await readLiveShare(db, shareId)
          if (!row) return notFound(c)
          const type = row.subjectType as SubjectType

          // 入力は、相手の種類が分かってから検める（権限を確かめる前に、行の中身を答えに出さない）。
          const parsed = parseChange(body, type, now)

          // 広げるか、狭めるか。1つでも広げる所があれば、広げる変更。
          const nextRole = parsed.role ?? row.role
          const nextExpires = parsed.expiresAt === undefined ? row.expiresAt : parsed.expiresAt
          const roleWider = ROLE_RANK[nextRole] > ROLE_RANK[row.role]
          const expiresWider =
            parsed.expiresAt !== undefined &&
            (nextExpires === null ? row.expiresAt !== null : row.expiresAt !== null && nextExpires > row.expiresAt)
          const versionChanged =
            parsed.version !== undefined &&
            (parsed.version === 'current' ||
              (parsed.version === 'latest' ? null : parsed.version) !== row.pinnedVersion)
          const action = roleWider || expiresWider || versionChanged ? 'share.widen' : 'share.narrow'

          const { decision, extras } = await authorizeWith(
            db,
            person,
            row.artifactId,
            action,
            now,
            artifactStmt(db, row.artifactId),
            db
              .select({ versionNo: versions.versionNo })
              .from(versions)
              .where(
                and(
                  eq(versions.artifactId, row.artifactId),
                  eq(versions.versionNo, typeof parsed.version === 'number' ? parsed.version : 0),
                ),
              )
              .limit(1),
          )
          if (!decision.ok) return refuse(c, decision)
          const art = extras[0][0]
          if (!art) return notFound(c)
          if (art.metaRev !== expected) return metaRevConflict(c, art.metaRev)
          if (typeof parsed.version === 'number' && extras[1].length === 0) throw versionNotFound()
          // 運営の止め（TK-4）: 広げる変更（役割・期限・見せる版）は断る。狭める変更（取り消す・下げる）は通す。
          if (action === 'share.widen') {
            const held = await sharingHoldOf(c.env, db, row.artifactId)
            if (held !== null) return sharingHeldResponse(c, held)
          }

          let nextPinned = row.pinnedVersion
          if (parsed.version === 'latest') nextPinned = null
          else if (typeof parsed.version === 'number') nextPinned = parsed.version
          else if (parsed.version === 'current') {
            const block = linkBlock(art)
            if (block !== null) return refuseLink(c, block)
            const snap = await deps.requestSnapshot(c.env, row.artifactId, { trigger: 'share', actor: actorOf(person) })
            if (!snap.ok) return snapshotFailed(c, snap)
            nextPinned = snap.versionNo
          }
          const access = { artifactId: row.artifactId, action: 'share.view' } as const
          const external = Boolean(art.externalSharingEnabled)
          const linkOpts = { linksEnabled: linkBlock(art) === null }
          const changed = nextRole !== row.role || nextExpires !== row.expiresAt || nextPinned !== row.pinnedVersion
          if (!changed) {
            // 送られた値が今と同じなら、何も変えない（番号も進めない）。
            const view = toShareView(row, now, external, linkOpts)
            await batchAll(db, [...idem.guard(), ...idem.commit(200, { share: view, metaRev: expected }, access)])
            return c.json({ share: view, metaRev: expected })
          }
          const view = toShareView(
            { ...row, role: nextRole, expiresAt: nextExpires, pinnedVersion: nextPinned, updatedAt: now },
            now,
            external,
            linkOpts,
          )

          // 書く。条件: 行が今も同じ値で生きていて、番号と権限が合う。
          const same = and(
            eq(sharesTable.id, shareId),
            isNull(sharesTable.revokedAt),
            eq(sharesTable.role, row.role),
            row.expiresAt === null ? isNull(sharesTable.expiresAt) : eq(sharesTable.expiresAt, row.expiresAt),
            row.pinnedVersion === null
              ? isNull(sharesTable.pinnedVersion)
              : eq(sharesTable.pinnedVersion, row.pinnedVersion),
          )
          const pinnedOk =
            nextPinned === null || nextPinned === row.pinnedVersion
              ? undefined
              : sql`EXISTS (SELECT 1 FROM "versions" pv WHERE pv."artifact_id" = ${row.artifactId} AND pv."version_no" = ${nextPinned})`
          const artOk = artifactOkSql(person, row.artifactId, expected, now, action, pinnedOk)
          const shareStillThere = sql`EXISTS (
            SELECT 1 FROM "shares" WHERE ${same}
          )`
          const { actor, approval } = recordedBy(c, person)
          const statements = [
            ...idem.guard(),
            shareAuditStatement(
              db,
              {
                orgId: art.orgId,
                actor,
                action: SHARE_AUDIT.update,
                shareId,
                artifactId: row.artifactId,
                detail: {
                  subjectType: type,
                  change: action === 'share.widen' ? 'widen' : 'narrow',
                  fromRole: row.role,
                  toRole: nextRole,
                  pinnedVersion: nextPinned,
                  expires: nextExpires !== null,
                  metaRev: expected + 1,
                  ...approval,
                },
                now,
              },
              and(artOk, shareStillThere) as SQL,
            ),
            shareChangedEventStatement(
              db,
              {
                artifactId: row.artifactId,
                actor,
                subjectType: type,
                change: action === 'share.widen' ? 'widen' : 'narrow',
              },
              and(artOk, shareStillThere) as SQL,
            ),
            db
              .update(sharesTable)
              .set({ role: nextRole, expiresAt: nextExpires, pinnedVersion: nextPinned, updatedAt: now })
              .where(and(same, artOk)),
            bumpMetaRevStatement(db, row.artifactId, expected, sql`changes() = 1`),
            ...idem.commit(200, { share: view, metaRev: expected + 1 }, access, true),
          ]
          const results = await batchAll(db, statements as never)
          const bumped = results[statements.length - (idem.active ? 2 : 1)] as { metaRev: number }[]
          if (bumped.length === 0) return explainRefusedChange(c, db, person, row.artifactId, shareId, expected, action)
          if (type !== 'link') await tellRoom(c, row.artifactId)
          return c.json({ share: view, metaRev: expected + 1 })
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 取り消す（狭める変更。`?metaRev=` は省ける）
  // -------------------------------------------------------------------------------------------
  app.delete(
    '/shares/:shareId',
    writeLimit,
    guarded(async (c) => {
      const shareId = c.req.param('shareId')
      if (!isId(shareId)) return notFound(c)
      const given = parseMetaRevQuery(c.req.query('metaRev'))

      return idempotent(
        c,
        { operation: `DELETE /api/shares/${shareId}`, payload: { metaRev: given ?? null } },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const row = await readLiveShare(db, shareId)
          if (!row) return notFound(c)
          const { decision, extras } = await authorizeWith(
            db,
            person,
            row.artifactId,
            'share.narrow',
            now,
            artifactStmt(db, row.artifactId),
          )
          if (!decision.ok) return refuse(c, decision)
          const art = extras[0][0]
          if (!art) return notFound(c)
          if (given !== undefined && art.metaRev !== given) return metaRevConflict(c, art.metaRev)
          const expected = art.metaRev
          const view = toShareView(
            { ...row, revokedAt: now, updatedAt: now },
            now,
            Boolean(art.externalSharingEnabled),
            {
              linksEnabled: linkBlock(art) === null,
            },
          )
          const live = and(eq(sharesTable.id, shareId), isNull(sharesTable.revokedAt))
          const artOk = artifactOkSql(person, row.artifactId, expected, now, 'share.narrow')
          const { actor, approval } = recordedBy(c, person)
          const statements = [
            ...idem.guard(),
            shareAuditStatement(
              db,
              {
                orgId: art.orgId,
                actor,
                action: SHARE_AUDIT.revoke,
                shareId,
                artifactId: row.artifactId,
                detail: { subjectType: row.subjectType, role: row.role, metaRev: expected + 1, ...approval },
                now,
              },
              and(artOk, sql`EXISTS (SELECT 1 FROM "shares" WHERE ${live})`) as SQL,
            ),
            shareChangedEventStatement(
              db,
              {
                artifactId: row.artifactId,
                actor,
                subjectType: row.subjectType as SubjectType,
                change: 'narrow',
              },
              and(artOk, sql`EXISTS (SELECT 1 FROM "shares" WHERE ${live})`) as SQL,
            ),
            db
              .update(sharesTable)
              .set({ revokedAt: now, revokedBy: person.userId, updatedAt: now })
              .where(and(live, artOk)),
            bumpMetaRevStatement(db, row.artifactId, expected, sql`changes() = 1`),
            ...idem.commit(
              200,
              { share: view, metaRev: expected + 1 },
              { artifactId: row.artifactId, action: 'share.view' },
              true,
            ),
          ]
          const results = await batchAll(db, statements as never)
          const bumped = results[statements.length - (idem.active ? 2 : 1)] as { metaRev: number }[]
          if (bumped.length === 0) {
            return explainRefusedChange(c, db, person, row.artifactId, shareId, given ?? null, 'share.narrow')
          }
          if (row.subjectType !== 'link') await tellRoom(c, row.artifactId)
          return c.json({ share: view, metaRev: expected + 1 })
        },
        { now: deps.now },
      )
    }),
  )

  /** 書けなかった理由を読み直す（変える・取り消す）。 */
  async function explainRefusedChange(
    c: Ctx,
    db: DrizzleD1Database,
    person: Person,
    artifactId: string,
    shareId: string,
    expected: number | null,
    action: 'share.widen' | 'share.narrow',
  ): Promise<Response> {
    const decision = await authorize(db, person, artifactId, action, deps.now())
    if (!decision.ok) return refuse(c, decision)
    const row = await readLiveShare(db, shareId)
    if (!row) return notFound(c)
    const [art] = await artifactStmt(db, artifactId)
    if (!art) return notFound(c)
    if (expected !== null && art.metaRev !== expected) return metaRevConflict(c, art.metaRev)
    return c.json(
      apiError(
        'share_conflict',
        'The sharing of this item changed while saving.',
        'Read the shares again, then retry.',
      ),
      API_STATUS.conflict,
    )
  }

  return app
}

/**
 * 生きている（取り消していない）共有の行（相手の名前と役割つき）。期限が切れていても返す（延ばす・取り消すため）。
 * 段1で扱う相手の種類（user・org・link）だけ。
 */
async function readLiveShare(db: DrizzleD1Database, shareId: string): Promise<ShareRow | null> {
  const [row] = await shareRowsStmt(
    db,
    and(
      eq(sharesTable.id, shareId),
      isNull(sharesTable.revokedAt),
      sql`"shares"."subject_type" IN ('user', 'org', 'link')`,
    ),
  ).limit(1)
  return (row as ShareRow | undefined) ?? null
}

/** 変える要求の中身（相手の種類が分かってから検める）。 */
function parseChange(body: Record<string, unknown>, type: SubjectType, now: number) {
  return {
    role: parseRole(body.role, type, undefined),
    version: parseVersion(body.version, type),
    expiresAt: parseExpiresAt(body.expiresAt, now),
  }
}

/** 同じ相手への、生きている（取り消しておらず、期限の内の）共有。 */
function liveShareStmt(db: DrizzleD1Database, artifactId: string, type: SubjectType, subjectId: string, now: number) {
  return db
    .select({ id: sharesTable.id })
    .from(sharesTable)
    .where(
      and(
        eq(sharesTable.artifactId, artifactId),
        eq(sharesTable.subjectType, type),
        eq(sharesTable.subjectId, subjectId),
        sql`${liveShareSql('"shares"', now)}`,
      ),
    )
    .limit(1)
}

/**
 * メールで、相手を探す。**確かめ済みのメールを持つ、有効な利用者が、ちょうど1人のときだけ**見つかる
 * （`users.email` は、ログインの提供元が確かめたメールだけ。クラウド版は段1では空。SPEC 9.1）。
 * 0人・2人以上は、見つからない（ID で指して見つからないときと、同じ答え）。
 */
async function findUserByEmail(db: DrizzleD1Database, email: string): Promise<string | null> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), eq(users.isActive, true)))
    .limit(2)
  return rows.length === 1 ? rows[0].id : null
}

/** 指名の相手が、指名できない人なら、その答え。できるなら null。 */
function refuseTarget(c: Ctx, target: NamedShareTarget): Response | null {
  if (target.block === 'user_unavailable') return userNotFound(c)
  if (target.block === 'removed') return userRemoved(c)
  if (target.block === 'external_sharing_off') return externalSharingOff(c)
  if (target.block === 'domain_not_allowed') return domainNotAllowed(c)
  return null
}

export const shares = createShareRoutes()
