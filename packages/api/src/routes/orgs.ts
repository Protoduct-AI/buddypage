// チームの組織を作る・一覧・名前を変える・消す（TK-1a。SPEC v08 の 7.1・7.6、2f 章「TK-1 の決め」）。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET    /api/orgs              自分がメンバー以上で入っている組織の一覧と、自分の役割（ゲストの組織は出さない）
//   POST   /api/orgs              チームの組織を作る（人だけ。本文 { name }）。作った人が owner
//   PATCH  /api/orgs/:orgId       チームの組織の名前を変える（管理者・人だけ。本文 { name }）
//   DELETE /api/orgs/:orgId       中身の無いチームの組織を消す（owner・人だけ）
//   POST   /api/orgs/:orgId/owner 持ち主（owner）を渡す（owner・人だけ。本文 { userId, keepAs? }。TK-1d）
//   GET    /api/orgs/:orgId/leave 抜ける前の下見（メンバー以上・人だけ。自分の持ち物の数、最後の owner か。TK-1d）
//   POST   /api/orgs/:orgId/leave 自分で抜ける（メンバー以上・人だけ。本文 { transferTo? }。TK-1d）
//
// 決まり:
// - **クラウド版（人ごとの組織の配置。`orgModeFor` が `personal`）だけで開く。** セルフホスト（Access。組織は1つ）では、
//   4つとも 404（道が無いのと同じ答え）。OSS 版の動きは変えない。
// - **作れるのは、差し込み口 `TeamOrgSlot` が許した人だけ**（`slots.ts`。無い配置は、だれも作れない＝閉じる側。投げたら 503）。
//   答えは `=== true` のときだけ通す（本体が形を確かめ直す）。
// - **1人が owner のチームの組織は `MAX_OWNED_TEAM_ORGS` まで**（仮の値 10）。数えるのは、作る文の中（読んでから書く、をしない）。
// - 名前を変える・消すは、チームの組織だけ（人ごとの組織は 409 `not_team_org`）。権限は authz の `authorizeOrg`
//   （`org.settings.manage`。人だけ）。断る条件（今も管理者か・owner か、消していないか、中身が無いか）は書く文の中に持ち、
//   監査の記録を同じ取引に入れる。
// - **消すのは、中身の無い組織だけ**: 文書など（ごみ箱のものを含む）が1つも無く、自分のほかに外していないメンバー（ゲストを
//   含む）が居ないとき。同じ取引で、メンバーの行を外し（`removed_at`）、生きている招待を取り消し、送っていない招待のメールを
//   止める。だから、権限の判定（所属を見る）と既定の組織の選び方は、消した組織を選ばない（判定の中身は変えない）。
//   行は消さない（監査の記録が組織を指すため）。フォルダは残る（だれも開けない）。
// - 組織のプランは、運営が `PLAN_ASSIGNMENTS` で割り当てる（TK-2。ここでは何もしない。割り当てが無ければ既定のプラン）。
// - **渡す・抜ける（TK-1d）**: チームの組織だけ（人ごとの組織は 409 `not_team_org`、消した組織は 404）。
//   - 渡す: owner が、生きているメンバー・管理者を owner にし、自分は管理者（既定）かメンバーになる。1つの取引で、
//     監査の行（`org.owner.transfer`）が入ったときだけ、2つの役割を変える（「相手は owner になったが、自分が残った」を
//     作らない）。owner がいなくなることは無い（課金 TK-3 は owner だけが扱うので、契約のある組織でも扱える人が残る）。
//   - 抜ける: `db/members.ts` の `changeMembership`（外すのと同じ道。本人が抜ける形 `selfLeave`）。最後の owner は
//     抜けられない（409 `last_owner`。先に渡す）。持ち物があれば移す先（同じ組織の生きているメンバー以上）が要る
//     （409 `transfer_required`）。抜けると、その人あての、その組織の文書への指名の共有を取り消す（v03。外すのと同じ）。
//     API キーと許可は取り消さない（人に結びつき、ほかの組織でも使う。v03）。抜けた組織では、判定が所属を見て止める。
//   - エージェント（API キー・OAuth）からはできない（作る・名前・消すと同じ。人だけ）。道具（MCP）は足さない。

import { API_STATUS, type OrgRole, apiError } from '@app/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { syncVerifiedEmailOf } from '../auth/verified-email'
import { type AccessDecision, authorizeOrg, denyResponse } from '../authz'
import { defaultSettingsSelect } from '../authz/org-settings'
import { normalizeEmail } from '../db/bootstrap-owner'
import { type ActorColumns, actorOf } from '../db/actor'
import { orgModeFor } from '../db/ensure-user'
import { auditLog, invitations, mailOutbox, orgMembers, orgs, projectInvitations, users } from '../db/schema'
import { batchAll } from '../lib/d1'
import { isLoginProvider } from '../login-providers'
import { writeLimit } from '../lib/write-limit'
import { type BillingSlot, type TeamOrgSlot, billingSlot, teamOrgSlot } from '../slots'
import { MAX_LISTED_ORGS, listMyOrgs } from '../db/my-orgs'
import { type MembershipChange, changeMembership, liveNamedShareCountSql } from '../db/members'
import { notifyRoom } from '../room/notify'
import { ORG_AUDIT, MAX_SHARING_NOTICES, membershipAuditStatements } from './org'
import type { AppEnv, Person } from '../types'

type Ctx = Context<AppEnv>

/** 1人が owner のチームの組織の上限（仮。2f 章「TK-1 の決め」7）。消した組織は数えない。 */
export const MAX_OWNED_TEAM_ORGS = 10

/** 組織の名前の長さ（文字。前後の空白を除いて数える）。 */
export const MAX_ORG_NAME_CHARS = 80

/** 一覧に出す組織の上限（越えたら `truncated`）。上限 10 の owner と、招かれた組織を足しても、ふつうは届かない。 */
export { MAX_LISTED_ORGS } from '../db/my-orgs'

/** 本文の大きさの上限（バイト）。 */
export const MAX_ORGS_BODY_BYTES = 2 * 1024

/** 監査の記録の言葉。 */
export const ORGS_AUDIT = {
  create: 'org.create',
  rename: 'org.rename',
  delete: 'org.delete',
  /** 持ち主（owner）を渡した（TK-1d）。 */
  transfer: 'org.owner.transfer',
  /** 本人が抜けた（TK-1d。`routes/org.ts` の `ORG_AUDIT.leave` と同じ言葉）。 */
  leave: ORG_AUDIT.leave,
} as const

/** 渡した後の自分の役割（既定は管理者）。 */
export const KEEP_AS_ROLES = ['admin', 'member'] as const

/** 一覧の1行。 */
export interface OrgSummary {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
  role: Exclude<OrgRole, 'guest'>
  createdAt: number
}

/** 経路が外に頼るもの（テストが差し替える）。 */
export interface OrgsRouteDeps {
  now: () => number
  /** 差し込んだ「作れる人」（無ければ null。だれも作れない）。 */
  teams: () => TeamOrgSlot | null
  /** 確かめ済みのメールを、ログインの提供元に聞き直す（auth/verified-email.ts。テストが差し替える）。 */
  syncEmail: typeof syncVerifiedEmailOf
  /** 差し込んだ課金（TK-3。無ければ null。消す前に、契約が消すのを止めるかを聞く）。無ければ `billingSlot`。 */
  billing?: () => BillingSlot | null
  /** 部屋に知らせる（抜けた後。テストが差し替える。無ければ本物）。 */
  notifyRoom?: typeof notifyRoom
}

export const ORGS_ROUTE_DEPS: OrgsRouteDeps = {
  now: () => Date.now(),
  teams: teamOrgSlot,
  syncEmail: syncVerifiedEmailOf,
  billing: billingSlot,
}

// ---------------------------------------------------------------------------------------------
// 小さな部品
// ---------------------------------------------------------------------------------------------

const noStore = { 'Cache-Control': 'no-store' } as const

const notFound = (c: Ctx) => c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const refuse = (c: Ctx, decision: Exclude<AccessDecision, { ok: true }>) => {
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

const sessionRequired = (c: Ctx) =>
  c.json(
    apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
    API_STATUS.forbidden,
  )

const invalid = (c: Ctx, error: string, message: string, fix: string) =>
  c.json(apiError(error, message, fix), API_STATUS.unprocessable)

const badBody = (c: Ctx) =>
  invalid(c, 'invalid_body', 'The request body must be a JSON object.', 'Send the fields this address expects.')

const unavailable = (c: Ctx, error: string) =>
  c.json(
    apiError(error, 'This could not be checked right now.', 'Try again in a little while.'),
    API_STATUS.unavailable,
  )

/**
 * チームの組織が開いている配置か（人ごとの組織の配置＝クラウド版）。**配置の設定 `LOGIN_PROVIDER` で決める**（エージェント
 * （API キー・OAuth）の「誰か」はログインの提供元を持たないので、人の値では決めない）。知らない値・Access は閉じる。
 * 人（セッション）なら、その人の提供元も同じ分け方であること（セルフホストの人を、クラウド版の道に通さない）。
 */
export function teamsOpen(env: { readonly LOGIN_PROVIDER?: unknown }, person: Person): boolean {
  const provider = env.LOGIN_PROVIDER
  if (!isLoginProvider(provider) || orgModeFor(provider) !== 'personal') return false
  return person.via !== 'session' || person.loginProvider === provider
}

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

/** 知らない欄があれば、その名前（綴りの違いで、黙って何も変わらない、を作らない）。 */
const unknownField = (body: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(body).find((key) => !allowed.includes(key)) ?? null

/**
 * 組織の名前を読む。前後の空白を取り、NFC に寄せる。1〜80 文字。制御文字（改行・タブを含む）と、書式の見えない文字
 * （向きを変える文字など）は断る（一覧や監査の CSV で、見た目を偽らせない）。
 */
export function parseOrgName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.normalize('NFC').trim()
  const chars = [...name].length
  if (chars < 1 || chars > MAX_ORG_NAME_CHARS) return null
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null
  return name
}

const invalidName = (c: Ctx) =>
  invalid(
    c,
    'invalid_name',
    `The name must be 1 to ${MAX_ORG_NAME_CHARS} characters, on one line.`,
    'Send a shorter name without line breaks or control characters.',
  )

const newAuditId = sql<string>`lower(hex(randomblob(16)))`

function actorSelect(actor: ActorColumns) {
  return {
    actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
    actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
    actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
    requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
  }
}

/** 組織の監査の1行（`when` が真のときだけ入る。同じ取引の中で、変更が入ったかを見る条件）。 */
function auditStatement(
  db: DrizzleD1Database,
  input: { orgId: string; person: Person; action: string; detail: unknown; now: number; when: ReturnType<typeof sql> },
) {
  return db.insert(auditLog).select(
    db
      .select({
        id: newAuditId.as('id'),
        orgId: sql<string>`"orgs"."id"`.as('org_id'),
        ...actorSelect(actorOf(input.person)),
        action: sql<string>`${input.action}`.as('action'),
        targetType: sql<string>`'org'`.as('target_type'),
        targetId: sql<string>`"orgs"."id"`.as('target_id'),
        artifactId: sql<null>`NULL`.as('artifact_id'),
        detail: sql<unknown>`${JSON.stringify(input.detail)}`.as('detail'),
        createdAt: sql<number>`${input.now}`.as('created_at'),
      })
      .from(orgs)
      .where(and(eq(orgs.id, input.orgId), input.when)),
  )
}

/** 「この人が生きている owner のチームの組織（消していない）の数」の SQL。 */
const ownedTeamCountSql = (userId: string) => sql`(
  SELECT COUNT(*) FROM "org_members" cm JOIN "orgs" co ON co."id" = cm."org_id" AND co."kind" = 'team'
  WHERE cm."user_id" = ${userId} AND cm."removed_at" IS NULL AND cm."role" = 'owner' AND co."deleted_at" IS NULL
)`

/** 「この組織の、生きている（無効でない）管理者か」の SQL。`ownerOnly` なら owner だけ。 */
const liveRoleSql = (orgId: string, userId: string, ownerOnly: boolean) => sql`EXISTS (
  SELECT 1 FROM "org_members" lm JOIN "users" lu ON lu."id" = lm."user_id"
  WHERE lm."org_id" = ${orgId} AND lm."user_id" = ${userId} AND lm."removed_at" IS NULL AND lu."is_active" = 1
    AND lm."role" IN ${ownerOnly ? sql`('owner')` : sql`('admin', 'owner')`}
)`

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

export function createOrgsRoutes(deps: OrgsRouteDeps = ORGS_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const limitBody = bodyLimit({
    maxSize: MAX_ORGS_BODY_BYTES,
    onError: (c) => c.json(apiError('too_large', 'The request is too large.', 'Send only the fields needed.'), 413),
  })

  // GET /api/orgs — 自分の組織（メンバー以上）。エージェント（API キー・OAuth）も読める（中身は本人の所属だけ）。
  app.get('/orgs', async (c) => {
    const person = c.get('person')
    if (!teamsOpen(c.env, person)) return notFound(c)
    const rows = await listMyOrgs(c.get('db'), person.userId, MAX_LISTED_ORGS + 1)
    const items: OrgSummary[] = rows.slice(0, MAX_LISTED_ORGS).map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      role: row.role as OrgSummary['role'],
      createdAt: row.createdAt,
    }))
    return c.json({ items, truncated: rows.length > MAX_LISTED_ORGS, maxOwned: MAX_OWNED_TEAM_ORGS }, 200, noStore)
  })

  // POST /api/orgs — チームの組織を作る（人だけ）。
  app.post('/orgs', limitBody, writeLimit, async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    if (!teamsOpen(c.env, person)) return notFound(c)
    if (person.via !== 'session') return sessionRequired(c)
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const extra = unknownField(body, ['name'])
    if (extra !== null)
      return invalid(c, 'unknown_field', `"${extra.slice(0, 40)}" is not a field here.`, 'Send only "name".')
    const name = parseOrgName(body.name)
    if (name === null) return invalidName(c)
    const now = deps.now()

    // 作れる人か（差し込み口。無ければ、だれも作れない）。メールは、要るときだけ、提供元に聞き直してから読む。
    const slot = deps.teams()
    let allowed = false
    if (slot) {
      let asked: Promise<string | null> | null = null
      const email = () => {
        asked ??= (async () => {
          const synced = await deps.syncEmail(c.env, db, person.userId, { force: true, now })
          if (!synced.ok) throw new Error('verified email unavailable')
          const [row] = await db
            .select({ email: users.email, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, person.userId))
            .limit(1)
          return row?.isActive ? normalizeEmail(row.email) : null
        })()
        return asked
      }
      try {
        allowed =
          (await slot.mayCreate({
            env: c.env as unknown as Record<string, unknown>,
            db,
            userId: person.userId,
            email,
            now,
          })) === true
      } catch (err) {
        console.warn('team org gate failed:', err instanceof Error ? err.name : typeof err)
        return unavailable(c, 'team_org_check_unavailable')
      }
    }
    if (!allowed) {
      return c.json(
        apiError(
          'team_org_not_allowed',
          'Team organizations are not open for this account yet.',
          'Ask the operator of this service to allow you to create team organizations.',
        ),
        API_STATUS.forbidden,
      )
    }

    // 作る。上限と「無効にされていない人か」は、この文の中で見る。
    const orgId = crypto.randomUUID()
    const created = sql`EXISTS (SELECT 1 FROM "orgs" xo WHERE xo."id" = ${orgId} AND xo."created_by" = ${person.userId}
      AND xo."created_at" = ${now})`
    const [inserted] = await batchAll(db, [
      db
        .insert(orgs)
        .select(
          db
            .select({
              id: sql<string>`${orgId}`.as('id'),
              kind: sql<'team'>`'team'`.as('kind'),
              name: sql<string>`${name}`.as('name'),
              personalOwnerId: sql<null>`NULL`.as('personal_owner_id'),
              externalSharingEnabled: sql<boolean>`1`.as('external_sharing_enabled'),
              // 管理者の設定は、表の既定と同じ（人ごとの組織と同じ。db/ensure-user.ts）。
              ...defaultSettingsSelect(),
              createdBy: users.id,
              deletedAt: sql<null>`NULL`.as('deleted_at'),
              createdAt: sql<number>`${now}`.as('created_at'),
              updatedAt: sql<number>`${now}`.as('updated_at'),
            })
            .from(users)
            .where(
              and(
                eq(users.id, person.userId),
                eq(users.isActive, true),
                sql`${ownedTeamCountSql(person.userId)} < ${MAX_OWNED_TEAM_ORGS}`,
              ),
            ),
        )
        .returning({ id: orgs.id }),
      db.insert(orgMembers).select(
        db
          .select({
            orgId: orgs.id,
            userId: sql<string>`${person.userId}`.as('user_id'),
            role: sql<'owner'>`'owner'`.as('role'),
            createdAt: sql<number>`${now}`.as('created_at'),
            removedAt: sql<null>`NULL`.as('removed_at'),
          })
          .from(orgs)
          .where(and(eq(orgs.id, orgId), created)),
      ),
      auditStatement(db, { orgId, person, action: ORGS_AUDIT.create, detail: { name }, now, when: created }),
    ] as const)
    if ((inserted as unknown[]).length === 0) {
      return c.json(
        apiError(
          'team_org_limit',
          `You already own ${MAX_OWNED_TEAM_ORGS} team organizations.`,
          'Delete a team organization you no longer use, then try again.',
        ),
        API_STATUS.conflict,
      )
    }
    const item: OrgSummary = { id: orgId, name, kind: 'team', role: 'owner', createdAt: now }
    return c.json({ org: item }, 201, noStore)
  })

  /** 名前を変える・消すの前に: 道と権限と種類を確かめる。 */
  const prepare = async (c: Ctx) => {
    const person = c.get('person')
    if (!teamsOpen(c.env, person)) return { res: notFound(c) } as const
    const orgId = c.req.param('orgId')
    if (!isId(orgId)) return { res: notFound(c) } as const
    const db = c.get('db')
    // 管理者でなければ、本文を見る前に断る（メンバー・ゲスト・エージェント・組織の外は、判定の答えのまま）。
    const decision = await authorizeOrg(db, person, orgId, 'org.settings.manage', deps.now())
    if (!decision.ok) return { res: refuse(c, decision) } as const
    const [row] = await db
      .select({ kind: orgs.kind, name: orgs.name, deletedAt: orgs.deletedAt })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1)
    if (!row || row.deletedAt !== null) return { res: notFound(c) } as const
    if (row.kind !== 'team') {
      return {
        res: c.json(
          apiError(
            'not_team_org',
            'Only a team organization can be renamed or deleted here.',
            'Your personal organization stays as it is.',
          ),
          API_STATUS.conflict,
        ),
      } as const
    }
    return { person, orgId, db, role: decision.orgRole as OrgRole, name: row.name } as const
  }

  // PATCH /api/orgs/:orgId — 名前を変える（管理者・人だけ）。
  app.patch('/orgs/:orgId', limitBody, writeLimit, async (c) => {
    const ready = await prepare(c)
    if ('res' in ready) return ready.res
    const { person, orgId, db } = ready
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const extra = unknownField(body, ['name'])
    if (extra !== null)
      return invalid(c, 'unknown_field', `"${extra.slice(0, 40)}" is not a field here.`, 'Send only "name".')
    const name = parseOrgName(body.name)
    if (name === null) return invalidName(c)
    if (name === ready.name) return c.json({ org: { id: orgId, name } }, 200, noStore)
    const now = deps.now()
    const renamed = sql`EXISTS (SELECT 1 FROM "orgs" ro WHERE ro."id" = ${orgId} AND ro."name" = ${name} AND ro."updated_at" = ${now})`
    const [updated] = await batchAll(db, [
      db
        .update(orgs)
        .set({ name, updatedAt: now })
        .where(
          and(
            eq(orgs.id, orgId),
            eq(orgs.kind, 'team'),
            isNull(orgs.deletedAt),
            eq(orgs.name, ready.name),
            liveRoleSql(orgId, person.userId, false),
          ),
        )
        .returning({ id: orgs.id }),
      auditStatement(db, {
        orgId,
        person,
        action: ORGS_AUDIT.rename,
        detail: { before: ready.name, after: name },
        now,
        when: renamed,
      }),
    ] as const)
    if ((updated as unknown[]).length === 0) {
      return c.json(
        apiError('conflict', 'Something changed while this was being saved.', 'Reload the page, then try again.'),
        API_STATUS.conflict,
      )
    }
    return c.json({ org: { id: orgId, name } }, 200, noStore)
  })

  // DELETE /api/orgs/:orgId — 中身の無いチームの組織を消す（owner・人だけ）。
  app.delete('/orgs/:orgId', limitBody, writeLimit, async (c) => {
    const ready = await prepare(c)
    if ('res' in ready) return ready.res
    const { person, orgId, db } = ready
    if (ready.role !== 'owner') {
      return c.json(
        apiError(
          'owner_required',
          'Only an owner can delete the organization.',
          'Ask an owner of the organization to do this.',
        ),
        API_STATUS.forbidden,
      )
    }
    const now = deps.now()
    // 課金（TK-3。申し送り 29 (i)）: 契約の生きている組織を消すと、owner の所属が外れ、だれも請求の画面に入れないまま
    // 請求が続く。差し込みが止めると答えたら 409、聞けなければ 503（消さない側）。差し込みが無い配置（OSS 版）は聞かない。
    const billing = (deps.billing ?? billingSlot)()
    if (billing) {
      let blocked: unknown
      try {
        blocked = await billing.blocksOrgDeletion({ env: c.env as never, db, orgId, now })
      } catch (err) {
        console.error('billing check before org delete failed:', err instanceof Error ? err.name : typeof err)
        return c.json(
          apiError(
            'billing_unavailable',
            'We could not check the subscription of this organization.',
            'Try again later.',
          ),
          API_STATUS.unavailable,
        )
      }
      // `false` のときだけ消せる（ほかの値は止める側）。
      if (blocked !== false) {
        return c.json(
          apiError(
            'subscription_active',
            'This organization has a subscription, or a checkout was started in the last 24 hours.',
            'Cancel the subscription under Settings > Usage > Payment and invoices, wait until it ends, then delete the organization.',
          ),
          API_STATUS.conflict,
        )
      }
    }
    const empty = sql`NOT EXISTS (SELECT 1 FROM "artifacts" ea WHERE ea."org_id" = ${orgId})
      AND NOT EXISTS (SELECT 1 FROM "org_members" em WHERE em."org_id" = ${orgId} AND em."removed_at" IS NULL
        AND em."user_id" <> ${person.userId})`
    const deleted = sql`EXISTS (SELECT 1 FROM "orgs" dx WHERE dx."id" = ${orgId} AND dx."deleted_at" = ${now})`
    const openInvites = and(eq(invitations.orgId, orgId), isNull(invitations.revokedAt), isNull(invitations.acceptedAt))
    const [marked] = await batchAll(db, [
      db
        .update(orgs)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(orgs.id, orgId),
            eq(orgs.kind, 'team'),
            isNull(orgs.deletedAt),
            liveRoleSql(orgId, person.userId, true),
            empty,
          ),
        )
        .returning({ id: orgs.id }),
      // 送っていない招待のメールを止める（招待の行を取り消す前に。宛先の印は招待の ID から作る）。
      db
        .update(mailOutbox)
        .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
        .where(
          and(
            eq(mailOutbox.status, 'pending'),
            sql`${mailOutbox.dedupeKey} IN (SELECT 'invite:' || iv."id" FROM "invitations" iv WHERE iv."org_id" = ${orgId}
              AND iv."revoked_at" IS NULL AND iv."accepted_at" IS NULL)`,
            deleted,
          ),
        ),
      // プロジェクトの招待も同じ（印は 'pinvite:' と招待の ID）。
      db
        .update(mailOutbox)
        .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
        .where(
          and(
            eq(mailOutbox.status, 'pending'),
            sql`${mailOutbox.dedupeKey} IN (SELECT 'pinvite:' || pv."id" FROM "project_invitations" pv
              WHERE pv."org_id" = ${orgId} AND pv."revoked_at" IS NULL AND pv."accepted_at" IS NULL)`,
            deleted,
          ),
        ),
      db.update(invitations).set({ revokedAt: now, revokedBy: person.userId }).where(and(openInvites, deleted)),
      db
        .update(projectInvitations)
        .set({ revokedAt: now, revokedBy: person.userId })
        .where(
          and(
            eq(projectInvitations.orgId, orgId),
            isNull(projectInvitations.revokedAt),
            isNull(projectInvitations.acceptedAt),
            deleted,
          ),
        ),
      db
        .update(orgMembers)
        .set({ removedAt: now })
        .where(and(eq(orgMembers.orgId, orgId), isNull(orgMembers.removedAt), deleted)),
      auditStatement(db, {
        orgId,
        person,
        action: ORGS_AUDIT.delete,
        detail: { name: ready.name },
        now,
        when: deleted,
      }),
    ] as const)
    if ((marked as unknown[]).length === 0) {
      return c.json(
        apiError(
          'org_not_empty',
          'This organization still has documents (including the trash) or other people in it.',
          'Delete everything in it, empty the trash, and remove the other people first.',
        ),
        API_STATUS.conflict,
      )
    }
    return c.json({ deleted: true }, 200, noStore)
  })

  // -------------------------------------------------------------------------------------------
  // 渡す・抜ける（TK-1d）
  // -------------------------------------------------------------------------------------------

  /** 渡す・抜けるの前に: 道（クラウド版）、人だけ、組織が消していないチームの組織か、判定（`action`）。 */
  const prepareMember = async (c: Ctx, action: 'org.read' | 'org.settings.manage') => {
    const person = c.get('person')
    if (!teamsOpen(c.env, person)) return { res: notFound(c) } as const
    const orgId = c.req.param('orgId')
    if (!isId(orgId)) return { res: notFound(c) } as const
    if (person.via !== 'session') return { res: sessionRequired(c) } as const
    const db = c.get('db')
    // ゲスト・組織の外・外された人は、判定の答えのまま断る（あるかを漏らさない）。
    const decision = await authorizeOrg(db, person, orgId, action, deps.now())
    if (!decision.ok) return { res: refuse(c, decision) } as const
    const [row] = await db
      .select({ kind: orgs.kind, deletedAt: orgs.deletedAt })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1)
    if (!row || row.deletedAt !== null) return { res: notFound(c) } as const
    if (row.kind !== 'team') {
      return {
        res: c.json(
          apiError(
            'not_team_org',
            'Only a team organization can be handed over or left.',
            'Your personal organization stays yours.',
          ),
          API_STATUS.conflict,
        ),
      } as const
    }
    return { person, orgId, db, role: decision.orgRole as OrgRole } as const
  }

  const lastOwner = (c: Ctx) =>
    c.json(
      apiError(
        'last_owner',
        'You are the only owner of this organization.',
        'Hand the organization over to someone first (make them the owner), then leave.',
      ),
      API_STATUS.conflict,
    )

  const notEligible = (c: Ctx) =>
    invalid(
      c,
      'recipient_not_eligible',
      'This person cannot take this over.',
      'Pick an active member or admin of this organization (not a guest, not yourself).',
    )

  /** 「この組織が、消していないチームの組織」の SQL（書く文の条件）。 */
  const liveTeamSql = (orgId: string) =>
    sql`EXISTS (SELECT 1 FROM "orgs" lt WHERE lt."id" = ${orgId} AND lt."kind" = 'team' AND lt."deleted_at" IS NULL)`

  /** 「この人が、この組織の、生きている（無効でない）メンバーか管理者」の SQL（渡す相手）。 */
  const liveMemberOrAdminSql = (orgId: string, userId: string) => sql`EXISTS (
    SELECT 1 FROM "org_members" tm JOIN "users" tu ON tu."id" = tm."user_id"
    WHERE tm."org_id" = ${orgId} AND tm."user_id" = ${userId} AND tm."removed_at" IS NULL AND tu."is_active" = 1
      AND tm."role" IN ('member', 'admin')
  )`

  // POST /api/orgs/:orgId/owner — 持ち主を渡す（owner・人だけ）。
  app.post('/orgs/:orgId/owner', limitBody, writeLimit, async (c) => {
    const ready = await prepareMember(c, 'org.settings.manage')
    if ('res' in ready) return ready.res
    const { person, orgId, db } = ready
    if (ready.role !== 'owner') {
      return c.json(
        apiError(
          'owner_required',
          'Only an owner can hand the organization over.',
          'Ask an owner of the organization to do this.',
        ),
        API_STATUS.forbidden,
      )
    }
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const extra = unknownField(body, ['userId', 'keepAs'])
    if (extra !== null) {
      return invalid(c, 'unknown_field', `"${extra.slice(0, 40)}" is not a field here.`, 'Send "userId" and "keepAs".')
    }
    const target = body.userId
    if (!isId(target)) return invalid(c, 'invalid_user', 'userId is required.', 'Send the id of a member.')
    if (target === person.userId) return notEligible(c)
    const keepAs = body.keepAs === undefined ? 'admin' : body.keepAs
    if (typeof keepAs !== 'string' || !(KEEP_AS_ROLES as readonly string[]).includes(keepAs)) {
      return invalid(c, 'invalid_role', 'keepAs must be "admin" or "member".', 'Send keepAs: "admin" or "member".')
    }
    const now = deps.now()
    const me = person.userId
    // 書く条件（全部この取引の中で見る）: 消していないチームの組織、自分は今も生きている owner、相手は今も生きている
    // メンバーか管理者。監査の行は、その条件で先に入れ、役割を変える2つの文は「その監査の行が入った」を条件にする
    // （1つ目の文で相手が owner になると、相手の条件が偽になるため。行の ID はここで作る）。
    const auditId = crypto.randomUUID().replace(/-/g, '')
    const guard = sql`(${liveTeamSql(orgId)} AND ${liveRoleSql(orgId, me, true)} AND ${liveMemberOrAdminSql(orgId, target)})`
    const marked = sql`EXISTS (SELECT 1 FROM "audit_log" ta WHERE ta."id" = ${auditId})`
    const roleOf = (who: string) =>
      sql<OrgRole | null>`(SELECT rm."role" FROM "org_members" rm WHERE rm."org_id" = ${orgId} AND rm."user_id" = ${who} AND rm."removed_at" IS NULL)`
    const state = () =>
      db
        .select({
          mine: roleOf(me).as('mine'),
          theirs: roleOf(target).as('theirs'),
          ok: sql<number>`${guard}`.as('ok'),
        })
        .from(orgs)
        .where(eq(orgs.id, orgId))
        .limit(1)
    const [before, , , , after] = await batchAll(db, [
      state(),
      db.insert(auditLog).select(
        db
          .select({
            id: sql<string>`${auditId}`.as('id'),
            orgId: sql<string>`"orgs"."id"`.as('org_id'),
            ...actorSelect(actorOf(person)),
            action: sql<string>`${ORGS_AUDIT.transfer}`.as('action'),
            targetType: sql<string>`'user'`.as('target_type'),
            targetId: sql<string>`${target}`.as('target_id'),
            artifactId: sql<null>`NULL`.as('artifact_id'),
            // 前後の役割（ID と役割だけ。名前・メールは入れない）。
            detail:
              sql<unknown>`json_object('from', ${me}, 'to', ${target}, 'previousRole', ${roleOf(target)}, 'keptAs', ${keepAs})`.as(
                'detail',
              ),
            createdAt: sql<number>`${now}`.as('created_at'),
          })
          .from(orgs)
          .where(and(eq(orgs.id, orgId), guard)),
      ),
      db
        .update(orgMembers)
        .set({ role: 'owner' })
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, target), isNull(orgMembers.removedAt), marked)),
      db
        .update(orgMembers)
        .set({ role: keepAs as 'admin' | 'member' })
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, me), isNull(orgMembers.removedAt), marked)),
      state(),
    ] as const)
    const was = before[0]
    const now2 = after[0]
    if (was?.mine !== 'owner') {
      return c.json(
        apiError('conflict', 'Something changed while this was being saved.', 'Reload the page, then try again.'),
        API_STATUS.conflict,
      )
    }
    if (Number(was.ok) !== 1) return notEligible(c)
    if (now2?.theirs !== 'owner' || now2?.mine !== keepAs) {
      return c.json(
        apiError('conflict', 'Something changed while this was being saved.', 'Reload the page, then try again.'),
        API_STATUS.conflict,
      )
    }
    return c.json({ orgId, owner: target, role: keepAs }, 200, noStore)
  })

  // GET /api/orgs/:orgId/leave — 抜ける前の下見（確かめの窓に出す数）。読むだけ。
  app.get('/orgs/:orgId/leave', async (c) => {
    const ready = await prepareMember(c, 'org.read')
    if ('res' in ready) return ready.res
    const { person, orgId, db } = ready
    const me = person.userId
    const [row] = await db
      .select({
        owned:
          sql<number>`(SELECT count(*) FROM "artifacts" la WHERE la."org_id" = ${orgId} AND la."owner_id" = ${me})`.as(
            'owned',
          ),
        shares: sql<number>`${liveNamedShareCountSql(orgId, me)}`.as('shares'),
        otherOwners: sql<number>`(SELECT count(*) FROM "org_members" lo JOIN "users" lu ON lu."id" = lo."user_id"
          WHERE lo."org_id" = ${orgId} AND lo."user_id" <> ${me} AND lo."removed_at" IS NULL AND lo."role" = 'owner'
            AND lu."is_active" = 1)`.as('other_owners'),
      })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1)
    return c.json(
      {
        orgId,
        role: ready.role,
        owned: Number(row?.owned ?? 0),
        sharesRevoked: Number(row?.shares ?? 0),
        lastOwner: ready.role === 'owner' && Number(row?.otherOwners ?? 0) === 0,
      },
      200,
      noStore,
    )
  })

  // POST /api/orgs/:orgId/leave — 自分で抜ける（メンバー以上・人だけ）。
  app.post('/orgs/:orgId/leave', limitBody, writeLimit, async (c) => {
    const ready = await prepareMember(c, 'org.read')
    if ('res' in ready) return ready.res
    const { person, orgId, db } = ready
    const body = await readBody(c)
    if (body === null) return badBody(c)
    const extra = unknownField(body, ['transferTo'])
    if (extra !== null) {
      return invalid(c, 'unknown_field', `"${extra.slice(0, 40)}" is not a field here.`, 'Send only "transferTo".')
    }
    const transferTo = body.transferTo ?? null
    if (transferTo !== null && !isId(transferTo)) {
      return invalid(c, 'invalid_transfer', 'transferTo must be a user id or null.', 'Pick a member to receive them.')
    }
    const input: MembershipChange = {
      orgId,
      userId: person.userId,
      change: 'remove',
      transferTo,
      actor: actorOf(person),
      // キーと許可は人に結びつく（ほかの組織でも使う。v03）。抜けた組織では、判定が所属を見て止める。
      revokeCredentials: false,
      selfLeave: true,
      liveTeamOnly: true,
      reason: ORGS_AUDIT.leave,
      now: deps.now(),
    }
    const result = await changeMembership(db, input, (audit) => membershipAuditStatements(db, input, audit))
    if (!result.ok) {
      switch (result.block) {
        case 'last_owner':
          return lastOwner(c)
        case 'has_artifacts':
          return c.json(
            {
              ...apiError(
                'transfer_required',
                'You own documents or boards in this organization.',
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
            'Pick an active member of this organization (not a guest, not yourself).',
          )
        case 'not_allowed':
        case 'not_member':
          return notFound(c)
        default:
          return c.json(
            apiError('conflict', 'Something changed while this was being saved.', 'Reload the page, then try again.'),
            API_STATUS.conflict,
          )
      }
    }
    // 持ち主を移した文書と、共有を取り消した文書の部屋に知らせる（上限まで。残りと、組織の全員あての共有・持ち物で
    // 開いていた部屋は、部屋の30秒ごとの聞き直しで止まる。外すのと同じ。SPEC 6.2）。失敗しても、変更は取り消さない。
    const moved = new Set(result.movedArtifactIds)
    const unshared = result.revokedShareArtifactIds.filter((id) => !moved.has(id))
    const rooms = [...result.movedArtifactIds, ...unshared].slice(
      0,
      MAX_SHARING_NOTICES + result.movedArtifactIds.length,
    )
    const tell = deps.notifyRoom ?? notifyRoom
    for (const id of rooms) {
      try {
        await tell(c.env, id, { kind: 'access-changed' }, { db, now: deps.now() })
      } catch (err) {
        console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
      }
    }
    return c.json({ orgId, left: true, moved: result.moved, sharesRevoked: result.sharesRevoked }, 200, noStore)
  })

  return app
}

export const orgsRoutes = createOrgsRoutes()
