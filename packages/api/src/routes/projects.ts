// プロジェクトの口（T3b。SPEC_projects v08 の 5.1、5.5、5.6、6章、9.1）。プロジェクトの ID は、いちばん上のフォルダの ID。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/projects/:id                                  プロジェクト、自分の役割、ピン留めの並び
//   PATCH  /api/projects/:id                                  説明・「組織の全員」の役割（`rev` で照らす）
//   PUT    /api/projects/:id/sharing                          共有を入れる・やめる
//   POST   /api/projects/:id/sharing/recheck                  その組織の上限を確かめ直す
//   GET    /api/projects/:id/members                          メンバー（管理の人が居ないときは、組織の管理者に候補だけ）
//   PUT    /api/projects/:id/members/:userId                  足す・役割を変える・管理の人を決める
//   DELETE /api/projects/:id/members/:userId                  外す・抜ける
//   POST   /api/projects/:id/invitations                      メールで招く
//   GET    /api/projects/:id/invitations                      生きている招待
//   DELETE /api/projects/:id/invitations/:invitationId        招待を取り消す
//   POST   /api/projects/:id/invitations/:invitationId/link   リンクを作り直す
//   DELETE /api/projects/:id/items/:artifactId                人の項目を直下へ戻す
//   PUT    /api/projects/:id/pins                             みんな用のピン留めの並び
//
// 決まり:
// - 切り替え `PROJECTS_MODE` が `off` の間は、全部の口が 404（フォルダの口は、切り替えによらず形で判定する。lib/projects.ts）。
// - **判定は、全部 authz の `decideFolder`**（プロジェクトの形で道を選ぶ。整理だけなら `rule.organize`。前もって
//   `viaRulesOf` で断らない。成功の条件 1・24）。共有にしか無い操作を整理だけのプロジェクトにしたときは 403
//   `project_not_shared`。役割の無い人には 404。止まっている間にできない操作は 409 `project_paused`。
// - 「組織の全員」の役割（`orgRole`）は、広げるなら `project.widen`、狭めるなら `project.narrow`（`project.update` ではない。
//   整理だけのプロジェクトで先に仕込めないように）。
// - 書く文は、判定したときと同じ形・同じ `rev`・今も管理の人、を条件に持つ（読んでから書く、をしない）。条件が崩れる文
//   （メンバーを外すなど）より後の文は、先に書いた行の印（`done`）を条件にする。
// - `meta_rev` は、共有の入れ・やめと、項目の出し入れで進める。メンバーの出入りでは進めない（6章）。
// - 見える人が狭まる変更では、中の項目の部屋へ `access-changed` を送る（`notifyProjectRooms`。多いときは送らず、部屋の
//   30 秒の聞き直しに任せる）。
// - 共有が止まった・戻ったの印を書くのは lib/limits の `recheckSharedProjects` だけ（ここからは、共有を入れた・やめた後と、
//   確かめ直すの口で呼ぶ）。
// - 監査の記録に、名前・説明・メールは入れない（lib/audit.ts）。

import {
  API_STATUS,
  type ProjectAction,
  type ProjectRole,
  type ShareRole,
  apiError,
  isProjectRole,
  isShareRole,
} from '@app/shared'
import { type SQL, and, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import {
  type AccessFacts,
  type FolderDecision,
  collectFacts,
  decideAccount,
  decideFolder,
  folderDenyResponse,
  inviteEmailAllowed,
} from '../authz'
import { actorOf } from '../db/actor'
import { displayName } from '../db/comments'
import { sha256Hex } from '../db/hash'
import { liveMemberSql, projectHasGuestsSql, projectMemberCountSql } from '../db/members'
import { itemsReturnedNoticeStatements } from '../db/notifications'
import {
  artifacts,
  auditLog,
  folders as folderTable,
  mailOutbox,
  orgs,
  projectInvitations,
  projectMembers,
  projectPins,
  projects,
  users,
} from '../db/schema'
import { InputError, isId, notFound, onlyFields, readJsonObject } from '../lib/artifact-input'
import { type AuditAction, type AuditDetail, auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import {
  LIMITS_UNAVAILABLE_BODY,
  PROJECT_MEMBERS_MAX,
  PROJECT_PINS_MAX,
  SHARED_PROJECTS_GUARD_MAX,
  checkLimits,
  limitProblem,
  orgLimits,
  recheckSharedProjects,
  sharedProjectCountSql,
  sharedProjectRoomSql,
} from '../lib/limits'
import { orgHoldOf, sharingHeldResponse } from '../lib/moderation'
import { notifyProjectRooms } from '../lib/project-rooms'
import { type FolderShape, folderShape, projectsMode, sameShapeSql } from '../lib/projects'
import { writeLimit } from '../lib/write-limit'
import { emailHash, enqueueMail, normalizeEmail } from '../mail/outbox'
import { notifyRoom } from '../room/notify'
import { type LimitsSlot, limitsSlot } from '../slots'
import type { AppEnv } from '../types'
import { guarded, limitRefusal } from './artifacts'
import {
  INVITE_AUDIT,
  appointCandidateSql,
  listProjectMemberRows,
  liveOrgAdminSql,
  noProjectManagerSql,
  orgPersonSql,
  otherProjectManagerSql,
  projectEditorSql,
  projectManagerSql,
  projectMemberTargetOf,
  INVITE_LIMITS,
  cannotInviteSelf,
  canInviteToProjectSql,
  domainNotAllowed,
  inviteAuditStatement,
  inviteLimit,
  inviteLinkPath,
  inviteMailState,
  inviteRulesOf,
  inviteUrl,
  listProjectInvitationRows,
  localeOf,
  parseArtifactRole,
  parseEmail,
  projectInviteDedupeKey,
  skipPendingMailStatement,
  toView,
  underDailyLimitSql,
} from './invitations'
import { generateLinkToken } from './public'

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

/** 「確かめ直す」の口の間隔（1つの組織に、この間に1回まで。仮）。 */
export const PROJECT_RECHECK_INTERVAL_MS = 60_000
/** 説明の長さの上限（表の CHECK と同じ）。 */
export const PROJECT_DESCRIPTION_MAX = 500

// ---------------------------------------------------------------------------------------------
// 文（条件）
// ---------------------------------------------------------------------------------------------

/** SQL: フォルダの列 `column` が、プロジェクト `projectId` の中（全部の段）。 */
const inProjectSql = (projectId: string, column: SQL) =>
  sql`${column} IN (SELECT ipf."id" FROM "folders" ipf WHERE ipf."id" = ${projectId} OR ipf."project_id" = ${projectId})`

/** SQL: プロジェクトの `rev`（行が無ければ 1）が `rev`。 */
const sameRevSql = (projectId: string, rev: number) =>
  sql`COALESCE((SELECT sr."rev" FROM "projects" sr WHERE sr."folder_id" = ${projectId}), 1) = ${rev}`

/** SQL: 相手の、外されていないメンバーの行の役割が `role`（null なら、外されていない行が無い）。 */
const memberRoleIsSql = (projectId: string, userId: string, role: ProjectRole | null) =>
  sql`(SELECT mr."role" FROM "project_members" mr
    WHERE mr."project_id" = ${projectId} AND mr."user_id" = ${userId} AND mr."removed_at" IS NULL) IS ${role}`

/** 役割の強さ（「組織の全員」の役割の、広げる・狭めるの判定）。 */
const ORG_ROLE_RANK: Record<ShareRole, number> = { viewer: 1, commenter: 2, editor: 3 }
const PROJECT_RANK: Record<ProjectRole, number> = { viewer: 1, commenter: 2, editor: 3, manager: 4 }
const rankOf = (role: ShareRole | null) => (role === null ? 0 : ORG_ROLE_RANK[role])

/** プロジェクトの監査の記録（`when` が成り立つときだけ、1行）。 */
function projectAuditStatement(
  db: DrizzleD1Database,
  c: Ctx,
  entry: {
    orgId: string
    action: AuditAction
    projectId: string
    artifactId?: string | null
    detail?: AuditDetail
    now: number
  },
  when: SQL,
) {
  return auditWhenStatement(
    db,
    {
      orgId: entry.orgId,
      actor: actorOf(c.get('person')),
      action: entry.action,
      targetType: 'project',
      targetId: entry.projectId,
      artifactId: entry.artifactId ?? null,
      detail: entry.detail ?? null,
      now: entry.now,
    },
    orgs,
    and(eq(orgs.id, entry.orgId), when),
  )
}

// ---------------------------------------------------------------------------------------------
// 断るときの答え
// ---------------------------------------------------------------------------------------------

const projectNotShared = (c: Ctx) =>
  c.json(
    apiError(
      'project_not_shared',
      'This project is not shared with members.',
      'Turn on sharing with members for this project first.',
    ),
    API_STATUS.forbidden,
  )

const projectConflict = (c: Ctx) =>
  c.json(
    apiError(
      'project_conflict',
      'The project changed while this was being saved.',
      'Read the project again, then retry.',
    ),
    API_STATUS.conflict,
  )

const lastManager = (c: Ctx) =>
  c.json(
    apiError(
      'last_manager',
      'A shared project needs at least one manager.',
      'Make someone else a manager first, or stop sharing the project.',
    ),
    API_STATUS.conflict,
  )

const membersFull = (c: Ctx) =>
  c.json(
    {
      ...apiError(
        'limit_reached',
        `A project can have at most ${PROJECT_MEMBERS_MAX} members. Nothing was changed.`,
        'Remove members who no longer need access.',
      ),
      limit: 'projectMembers',
    },
    API_STATUS.forbidden,
  )

const guardFull = (c: Ctx) =>
  c.json(
    {
      ...apiError(
        'limit_reached',
        `An organization can have at most ${SHARED_PROJECTS_GUARD_MAX} projects shared with members. Nothing was changed.`,
        'Stop sharing a project you no longer use.',
      ),
      limit: 'sharedProjects',
    },
    API_STATUS.forbidden,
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

const sessionRequired = (c: Ctx) =>
  c.json(
    apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
    API_STATUS.forbidden,
  )

/** 判定で断る。共有にしか無い操作を整理だけのプロジェクトにしたときは 403 `project_not_shared`。 */
function refuseProject(c: Ctx, decision: Exclude<FolderDecision, { ok: true }>): Response {
  if ('detail' in decision && decision.detail === 'project_not_shared') return projectNotShared(c)
  const { status, body } = folderDenyResponse(decision)
  return c.json(body, status)
}

// ---------------------------------------------------------------------------------------------
// 入力
// ---------------------------------------------------------------------------------------------

function parseRev(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new InputError(
      'invalid_rev',
      '"rev" must be the number the project was read with.',
      'Read the project again.',
    )
  }
  return value
}

function parseDescription(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new InputError('invalid_description', '"description" must be text or null.', 'Send text.')
  }
  const text = value.trim()
  if (text.length > PROJECT_DESCRIPTION_MAX) {
    throw new InputError(
      'invalid_description',
      `"description" is longer than ${PROJECT_DESCRIPTION_MAX} characters.`,
      'Shorten it.',
    )
  }
  return text === '' ? null : text
}

function parseOrgRole(value: unknown): ShareRole | null {
  if (value === null) return null
  if (!isShareRole(value)) {
    throw new InputError(
      'invalid_role',
      '"orgRole" must be "viewer", "commenter", "editor" or null.',
      'Send one of them.',
    )
  }
  return value
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

interface ProjectRow {
  id: string
  orgId: string
  name: string
  parentId: string | null
  description: string | null
  sharedAt: number | null
  pausedAt: number | null
  orgRole: ShareRole | null
  rev: number
  memberCount: number
  hasGuests: number
}

function projectSelect(db: DrizzleD1Database, id: string) {
  return db
    .select({
      id: folderTable.id,
      orgId: folderTable.orgId,
      name: folderTable.name,
      parentId: folderTable.parentId,
      description: projects.description,
      sharedAt: projects.sharedAt,
      pausedAt: projects.pausedAt,
      orgRole: projects.orgRole,
      rev: sql<number>`COALESCE(${projects.rev}, 1)`,
      memberCount: sql<number>`${projectMemberCountSql(folderTable.id, folderTable.orgId)}`,
      hasGuests: sql<number>`${projectHasGuestsSql(folderTable.id, folderTable.orgId)}`,
    })
    .from(folderTable)
    .leftJoin(projects, eq(projects.folderId, folderTable.id))
    .where(eq(folderTable.id, id))
    .limit(1)
}

const STATE_WORD = { organize: 'off', shared: 'on', paused: 'paused' } as const

function projectView(row: ProjectRow) {
  const state = row.sharedAt === null ? 'organize' : row.pausedAt === null ? 'shared' : 'paused'
  const isOn = row.sharedAt !== null
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    description: row.description ?? null,
    state: STATE_WORD[state],
    orgRole: isOn ? (row.orgRole ?? null) : null,
    rev: Number(row.rev),
    sharedAt: row.sharedAt === null ? null : iso(row.sharedAt),
    pausedAt: row.pausedAt === null ? null : iso(row.pausedAt),
    memberCount: isOn ? Number(row.memberCount) : 0,
    hasGuests: isOn && Boolean(Number(row.hasGuests)),
  }
}

interface Opened {
  row: ProjectRow
  shape: FolderShape
  facts: AccessFacts
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

/** 差し替えられる部品（テストが渡す）。 */
export interface ProjectRouteDeps {
  /** 上限の差し込み口（クラウド版）。既定は、起動のときに差し込んだもの。 */
  limits?: () => LimitsSlot | null
  now?: () => number
  newToken?: () => string
  notifyRoom?: typeof notifyRoom
}

export function createProjectRoutes(deps: ProjectRouteDeps = {}) {
  const slot = () => (deps.limits ?? limitsSlot)()
  const clock = () => (deps.now ?? Date.now)()
  const newToken = () => (deps.newToken ?? generateLinkToken)()
  const notify = deps.notifyRoom ?? notifyRoom
  const app = new Hono<AppEnv>()

  // 切り替えが `off` の間は、プロジェクトの口は無いのと同じ。
  app.use('/projects/*', async (c, next) => {
    if (projectsMode(c.env) !== 'on') return notFound(c)
    await next()
  })

  const tellRooms = (c: Ctx, projectIds: readonly string[]) =>
    notifyProjectRooms(c.env, c.get('db'), projectIds, notify)

  /**
   * ID を名指しした口の入口: 「誰か」が生きているか → いちばん上のフォルダか。判定は口ごとに `decideFolder` で。
   * 材料（プロジェクトの設定・自分のメンバーの行）と、プロジェクトの行は、同じ1回で読む。
   */
  async function openProject(c: Ctx, id: string, now: number): Promise<Opened | { response: Response }> {
    const db = c.get('db')
    const person = c.get('person')
    const { facts, extras } = await collectFacts(db, { principals: [person], folderIds: [id] }, projectSelect(db, id))
    const who = decideAccount(facts, person, 'account.read', now)
    if (!who.ok) {
      const { status, body } = folderDenyResponse({
        ...who,
        projectId: null,
        projectState: 'organize',
        projectRole: null,
      })
      return { response: c.json(body, status) }
    }
    const row = extras[0][0] as ProjectRow | undefined
    const shape = row && row.parentId === null ? folderShape(facts, id) : null
    if (!row || !shape) return { response: notFound(c) }
    return { row, shape, facts }
  }

  const decide = (c: Ctx, opened: Opened, action: ProjectAction, now: number) =>
    decideFolder(opened.facts, c.get('person'), opened.row.id, action, now)

  async function readView(db: DrizzleD1Database, id: string) {
    const [row] = await projectSelect(db, id)
    return row ? projectView(row as ProjectRow) : null
  }

  // -------------------------------------------------------------------------------------------
  // 見る
  // -------------------------------------------------------------------------------------------
  app.get(
    '/projects/:id',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.read', now)
      if (!decision.ok) return refuseProject(c, decision)
      const shared = opened.shape.state !== 'organize'
      const pins = shared
        ? await db
            .select({ id: artifacts.id, title: artifacts.title, kind: artifacts.kind, position: projectPins.position })
            .from(projectPins)
            .innerJoin(artifacts, eq(artifacts.id, projectPins.artifactId))
            .where(
              and(
                eq(projectPins.projectId, id),
                isNull(artifacts.deletedAt),
                eq(artifacts.orgId, opened.row.orgId),
                inProjectSql(id, sql`${artifacts.folderId}`),
              ),
            )
            .orderBy(projectPins.position, projectPins.artifactId)
            .limit(PROJECT_PINS_MAX)
        : []
      return c.json({
        project: projectView(opened.row),
        role: decision.projectRole,
        pins: pins.map((p) => ({ id: p.id, title: p.title, kind: p.kind })),
      })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 設定（説明・「組織の全員」の役割）
  // -------------------------------------------------------------------------------------------
  app.patch(
    '/projects/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['rev', 'description', 'orgRole'])
      const rev = parseRev(body.rev)
      const description = body.description === undefined ? undefined : parseDescription(body.description)
      const orgRole = body.orgRole === undefined ? undefined : parseOrgRole(body.orgRole)
      if (description === undefined && orgRole === undefined) {
        throw new InputError(
          'nothing_to_change',
          'There is nothing to change.',
          'Send "description", "orgRole", or both.',
        )
      }
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const { row, shape } = opened
      const shared = shape.state !== 'organize'
      // 説明は `project.update`（整理だけなら今のフォルダの決まり `folder.manage`。API キーと OAuth からも）。
      if (description !== undefined) {
        const decision = decide(c, opened, 'project.update', now)
        if (!decision.ok) return refuseProject(c, decision)
      }
      // 「組織の全員」は、広げるなら `project.widen`、狭める（同じを含む）なら `project.narrow`。整理だけなら 403 `project_not_shared`。
      let narrowed = false
      if (orgRole !== undefined) {
        const before = shared ? row.orgRole : null
        const widen = rankOf(orgRole) > rankOf(before)
        const decision = decide(c, opened, widen ? 'project.widen' : 'project.narrow', now)
        if (!decision.ok) return refuseProject(c, decision)
        narrowed = rankOf(orgRole) < rankOf(before)
      }
      if (row.rev !== rev) return projectConflict(c)
      const allowed = shared ? projectManagerSql(id, row.orgId, person.userId) : liveMemberSql(row.orgId, person.userId)
      const cond = and(sameShapeSql(id, shape), sameRevSql(id, rev), allowed) as SQL
      const set: Partial<typeof projects.$inferInsert> = { updatedAt: now }
      if (description !== undefined) set.description = description
      if (orgRole !== undefined) set.orgRole = orgRole
      const results = await batchAll(db, [
        projectAuditStatement(
          db,
          c,
          {
            orgId: row.orgId,
            action: 'project.update',
            projectId: id,
            detail: {
              description: description !== undefined,
              ...(orgRole !== undefined ? { orgRole } : {}),
            },
            now,
          },
          cond,
        ),
        // 整理だけのプロジェクトは、行がまだ無いことがある（作るのは、条件が成り立つときだけ）。
        db
          .insert(projects)
          .select(
            sql`SELECT ${id}, NULL, NULL, NULL, NULL, NULL, 1, ${now}, ${now} WHERE ${cond}
              AND NOT EXISTS (SELECT 1 FROM "projects" np WHERE np."folder_id" = ${id})`,
          )
          .onConflictDoNothing(),
        db
          .update(projects)
          .set({ ...set, rev: sql`${projects.rev} + 1` })
          .where(and(eq(projects.folderId, id), cond))
          .returning({ rev: projects.rev }),
      ] as const)
      if ((results[2] as unknown[]).length === 0) {
        const again = await openProject(c, id, clock())
        if ('response' in again) return again.response
        return projectConflict(c)
      }
      if (narrowed) await tellRooms(c, [id])
      return c.json({ project: await readView(db, id) })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 共有を入れる・やめる
  // -------------------------------------------------------------------------------------------

  /** ほかの人の項目（全部の段）の、持ち主ごとの数。ごみ箱の中は数えない（`expect`・件数・知らせに入れない）。 */
  async function othersItems(db: DrizzleD1Database, projectId: string, orgId: string, me: string) {
    const rows = await db.all<{ ownerId: string; n: number }>(sql`
      SELECT oa."owner_id" AS "ownerId", COUNT(*) AS "n" FROM "artifacts" oa
      WHERE oa."org_id" = ${orgId} AND oa."owner_id" <> ${me} AND oa."deleted_at" IS NULL
        AND ${inProjectSql(projectId, sql`oa."folder_id"`)}
      GROUP BY oa."owner_id"`)
    const owners = new Map(rows.map((r) => [r.ownerId, Number(r.n)]))
    const total = [...owners.values()].reduce((a, b) => a + b, 0)
    return { owners, total }
  }

  /** SQL: ほかの人の項目（ごみ箱の外）の数が `n`（判定の後で増えたら、書かない）。 */
  const othersCountIsSql = (projectId: string, orgId: string, me: string, n: number) =>
    sql`(SELECT COUNT(*) FROM "artifacts" oc WHERE oc."org_id" = ${orgId} AND oc."owner_id" <> ${me}
      AND oc."deleted_at" IS NULL AND ${inProjectSql(projectId, sql`oc."folder_id"`)}) = ${n}`

  async function shareOn(c: Ctx, opened: Opened, rev: number, consent: boolean, expect: number | undefined) {
    const db = c.get('db')
    const person = c.get('person')
    const now = clock()
    const { row, shape } = opened
    const id = row.id
    // 入れる: 組織のメンバー、人の画面からだけ（整理だけの道の `project.share` = SESSION_ONLY）。
    const decision = decide(c, opened, 'project.share', now)
    if (!decision.ok) return refuseProject(c, decision)
    if (row.rev !== rev) return projectConflict(c)
    const others = await othersItems(db, id, row.orgId, person.userId)
    if (others.total > 0 && !consent) {
      return c.json(
        {
          ...apiError(
            'others_items',
            'This project contains items owned by other people. They will be moved to the top level of the organization.',
            'Send "othersItems": "return" and "expect" with the number of items to agree.',
          ),
          count: others.total,
        },
        API_STATUS.conflict,
      )
    }
    if (others.total > 0 && expect !== others.total) {
      return c.json(
        {
          ...apiError(
            'others_items_changed',
            'The number of items owned by other people changed.',
            'Read the project again, then retry.',
          ),
          count: others.total,
        },
        API_STATUS.conflict,
      )
    }
    // 運営の止め: 止めた組織では、見える人を広げない。
    const held = await orgHoldOf(c.env, db, row.orgId)
    if (held !== null) return sharingHeldResponse(c, held)
    const allowance = await checkLimits(c.env, db, row.orgId, { sharedProject: true }, slot())
    if (!allowance.ok) return limitRefusal(c, allowance)
    const guard = sql`${sharedProjectCountSql(row.orgId)} < ${SHARED_PROJECTS_GUARD_MAX}`
    const room = sharedProjectRoomSql(row.orgId, allowance.limits)
    const cond = and(
      sameShapeSql(id, shape),
      sameRevSql(id, rev),
      liveMemberSql(row.orgId, person.userId),
      othersCountIsSql(id, row.orgId, person.userId, others.total),
      guard,
      room,
    ) as SQL
    const nextRev = rev + 1
    // 共有に切り替わった印（この後の文の条件。前の文が切り替えた後は、`cond` が崩れるため）。
    const done = sql`EXISTS (SELECT 1 FROM "projects" dp WHERE dp."folder_id" = ${id} AND dp."shared_at" = ${now}
      AND dp."shared_by" = ${person.userId} AND dp."rev" = ${nextRev})`
    const results = await batchAll(db, [
      projectAuditStatement(
        db,
        c,
        { orgId: row.orgId, action: 'project.share', projectId: id, detail: { returned: others.total }, now },
        cond,
      ),
      ...itemsReturnedNoticeStatements(db, {
        orgId: row.orgId,
        projectId: id,
        actorUserId: person.userId,
        owners: others.owners,
        now,
        when: cond,
      }),
      db
        .insert(projects)
        .select(sql`SELECT ${id}, NULL, ${now}, ${person.userId}, NULL, NULL, ${nextRev}, ${now}, ${now} WHERE ${cond}`)
        .onConflictDoUpdate({
          target: projects.folderId,
          set: {
            sharedAt: sql`excluded."shared_at"`,
            sharedBy: sql`excluded."shared_by"`,
            pausedAt: sql`NULL`,
            orgRole: sql`NULL`,
            rev: sql`excluded."rev"`,
            updatedAt: sql`excluded."updated_at"`,
          },
        }),
      // 押した人が管理の人になる（外されていた行も戻す）。
      db
        .insert(projectMembers)
        .select(sql`SELECT ${id}, ${person.userId}, 'manager', ${person.userId}, ${now}, NULL WHERE ${done}`)
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: {
            role: sql`'manager'`,
            addedBy: sql`excluded."added_by"`,
            createdAt: sql`CASE WHEN ${projectMembers.removedAt} IS NOT NULL THEN excluded."created_at" ELSE ${projectMembers.createdAt} END`,
            removedAt: sql`NULL`,
          },
        }),
      // ほかの人の項目は、ごみ箱の中も、同じ取引で直下へ（5.1。後で持ち主が戻しても直下に出る）。押した人自身の
      // ごみ箱の中の物は動かさない（持ち主が戻すと、共有のプロジェクトの中に戻る）。
      db
        .update(artifacts)
        .set({ folderId: null, metaRev: sql`${artifacts.metaRev} + 1` })
        .where(
          and(
            eq(artifacts.orgId, row.orgId),
            sql`${artifacts.ownerId} <> ${person.userId}`,
            inProjectSql(id, sql`${artifacts.folderId}`),
            done,
          ),
        ),
      // 押した人の項目（ごみ箱の外）は、見える人が変わるので、番号を進める。
      db
        .update(artifacts)
        .set({ metaRev: sql`${artifacts.metaRev} + 1` })
        .where(
          and(
            eq(artifacts.orgId, row.orgId),
            eq(artifacts.ownerId, person.userId),
            isNull(artifacts.deletedAt),
            inProjectSql(id, sql`${artifacts.folderId}`),
            done,
          ),
        ),
      db
        .select({ ok: sql<number>`1` })
        .from(projects)
        .where(and(eq(projects.folderId, id), done)),
    ] as const)
    const ok = (results[results.length - 1] as unknown[]).length > 0
    if (!ok) {
      const again = await openProject(c, id, clock())
      if ('response' in again) return again.response
      try {
        const hit = await limitProblem(db, row.orgId, await orgLimits(c.env, db, row.orgId, slot()), {
          sharedProject: true,
        })
        if (hit) return c.json(hit, API_STATUS.forbidden)
      } catch {
        return c.json(LIMITS_UNAVAILABLE_BODY, API_STATUS.unavailable)
      }
      const count = await db.all<{ n: number }>(sql`SELECT ${sharedProjectCountSql(row.orgId)} AS "n"`)
      if (Number(count[0]?.n ?? 0) >= SHARED_PROJECTS_GUARD_MAX) return guardFull(c)
      return projectConflict(c)
    }
    // 終わりに、その組織の上限を確かめ直す（5.5。印を書くのは recheck だけ）。
    await recheckAfter(c, row.orgId)
    return c.json({ project: await readView(db, id), returned: others.total })
  }

  /** 上限を確かめ直し、止まったプロジェクトの部屋へ知らせる。失敗は飲む（次の毎時の処理が拾う）。 */
  async function recheckAfter(c: Ctx, orgId: string) {
    try {
      const result = await recheckSharedProjects(c.env, c.get('db'), orgId, clock(), slot())
      if (result.status === 'done' && result.paused.length > 0) await tellRooms(c, result.paused)
      return result
    } catch (err) {
      console.error('project recheck failed:', err instanceof Error ? err.name : typeof err)
      return null
    }
  }

  async function shareOff(c: Ctx, opened: Opened, rev: number) {
    const db = c.get('db')
    const person = c.get('person')
    const now = clock()
    const { row, shape } = opened
    const id = row.id
    // やめる: 管理（止まっている間も）。管理の人が居なくて、決める相手も居ないときは、組織の管理者も（9.1）。
    const decision = decide(c, opened, 'project.narrow', now)
    let allowed: SQL
    if (decision.ok) {
      allowed = projectManagerSql(id, row.orgId, person.userId)
    } else {
      const appoint = decide(c, opened, 'project.manager.appoint', now)
      if (!appoint.ok) return refuseProject(c, decision)
      const [cand] = await db.all<{ ok: number }>(sql`SELECT ${appointCandidateSql(id, row.orgId)} AS "ok"`)
      if (Number(cand?.ok ?? 0) === 1) {
        return c.json(
          apiError(
            'manager_needed',
            'This project has no manager.',
            'Choose a manager from the members of the project first.',
          ),
          API_STATUS.conflict,
        )
      }
      allowed = and(
        liveOrgAdminSql(row.orgId, person.userId),
        noProjectManagerSql(id, row.orgId),
        sql`NOT ${appointCandidateSql(id, row.orgId)}`,
      ) as SQL
    }
    if (row.rev !== rev) return projectConflict(c)
    const cond = and(sameShapeSql(id, shape), sameRevSql(id, rev), allowed) as SQL
    const nextRev = rev + 1
    const done = sql`EXISTS (SELECT 1 FROM "projects" dp WHERE dp."folder_id" = ${id} AND dp."shared_at" IS NULL
      AND dp."rev" = ${nextRev} AND dp."updated_at" = ${now})`
    const liveInvites = sql`SELECT 'pinvite:' || li."id" FROM "project_invitations" li
      WHERE li."project_id" = ${id} AND li."revoked_at" IS NULL AND li."accepted_at" IS NULL`
    const results = await batchAll(db, [
      projectAuditStatement(db, c, { orgId: row.orgId, action: 'project.unshare', projectId: id, now }, cond),
      db
        .update(projects)
        .set({ sharedAt: null, sharedBy: null, pausedAt: null, orgRole: null, rev: nextRev, updatedAt: now })
        .where(and(eq(projects.folderId, id), cond))
        .returning({ id: projects.folderId }),
      // 招待は取り消し、送っていないメールも止める（5.6）。
      db
        .update(mailOutbox)
        .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
        .where(and(eq(mailOutbox.status, 'pending'), sql`${mailOutbox.dedupeKey} IN (${liveInvites})`, done)),
      db
        .update(projectInvitations)
        .set({ revokedAt: now, revokedBy: person.userId })
        .where(
          and(
            eq(projectInvitations.projectId, id),
            isNull(projectInvitations.revokedAt),
            isNull(projectInvitations.acceptedAt),
            done,
          ),
        ),
      // メンバーとピン留めは外れる（5.5）。行は残す（外した印）。
      db
        .update(projectMembers)
        .set({ removedAt: now })
        .where(and(eq(projectMembers.projectId, id), isNull(projectMembers.removedAt), done)),
      db.delete(projectPins).where(and(eq(projectPins.projectId, id), done)),
      db
        .update(artifacts)
        .set({ metaRev: sql`${artifacts.metaRev} + 1` })
        .where(and(eq(artifacts.orgId, row.orgId), inProjectSql(id, sql`${artifacts.folderId}`), done)),
    ] as const)
    if ((results[1] as unknown[]).length === 0) {
      const again = await openProject(c, id, clock())
      if ('response' in again) return again.response
      return projectConflict(c)
    }
    await tellRooms(c, [id])
    // 1つ空いたので、止まっていたものが戻ることがある。
    await recheckAfter(c, row.orgId)
    return c.json({ project: await readView(db, id), returned: 0 })
  }

  app.put(
    '/projects/:id/sharing',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['rev', 'shared', 'othersItems', 'expect'])
      const rev = parseRev(body.rev)
      if (typeof body.shared !== 'boolean') {
        throw new InputError('invalid_shared', '"shared" must be true or false.', 'Send true or false.')
      }
      if (body.othersItems !== undefined && body.othersItems !== 'return') {
        throw new InputError('invalid_others_items', '"othersItems" must be "return".', 'Send "return" to agree.')
      }
      if (
        body.expect !== undefined &&
        (typeof body.expect !== 'number' || !Number.isSafeInteger(body.expect) || body.expect < 0)
      ) {
        throw new InputError('invalid_expect', '"expect" must be the number of items shown.', 'Send a whole number.')
      }
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const isShared = opened.shape.state !== 'organize'
      if (body.shared === isShared) {
        // 今と同じ形: 見える人なら、今の様子を返す（何も変えない）。
        const decision = decide(c, opened, 'project.read', now)
        if (!decision.ok) return refuseProject(c, decision)
        if (c.get('person').via !== 'session') return sessionRequired(c)
        return c.json({ project: projectView(opened.row), returned: 0 })
      }
      return body.shared
        ? shareOn(c, opened, rev, body.othersItems === 'return', body.expect as number | undefined)
        : shareOff(c, opened, rev)
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 上限を確かめ直す
  // -------------------------------------------------------------------------------------------
  app.post(
    '/projects/:id/sharing/recheck',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.narrow', now)
      if (!decision.ok) return refuseProject(c, decision)
      const orgId = opened.row.orgId
      // 1つの組織に1分に1回（監査の記録 `project.recheck` で数える）。記録は、確かめ直しが済んだ後に書く（上限が読めず
      // 503 のときは書かない。数えないので、すぐ押し直せる）。同じ時に2つ来たときは、両方が確かめ直すことがある（印を書く
      // 文はどれも条件付きなので、重なっても壊れない）が、記録は1分に1つだけ（`quiet`）。
      const quiet = sql`NOT EXISTS (SELECT 1 FROM "audit_log" ra WHERE ra."org_id" = ${orgId}
        AND ra."action" = 'project.recheck' AND ra."created_at" > ${now - PROJECT_RECHECK_INTERVAL_MS})`
      const recent = await db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.orgId, orgId),
            eq(auditLog.action, 'project.recheck'),
            sql`${auditLog.createdAt} > ${now - PROJECT_RECHECK_INTERVAL_MS}`,
          ),
        )
        .limit(1)
      if (recent.length > 0) {
        return c.json(
          apiError(
            'recheck_limited',
            'The limits of this organization were checked a moment ago.',
            'Try again in a minute.',
          ),
          429,
        )
      }
      const result = await recheckSharedProjects(c.env, db, orgId, now, slot())
      if (result.status === 'skipped' && result.reason === 'unavailable') {
        return c.json(LIMITS_UNAVAILABLE_BODY, API_STATUS.unavailable)
      }
      await projectAuditStatement(db, c, { orgId, action: 'project.recheck', projectId: id, now }, quiet)
      if (result.status === 'done' && result.paused.length > 0) await tellRooms(c, result.paused)
      const view = await readView(db, id)
      return c.json({ state: view?.state === 'paused' ? 'paused' : view?.state === 'on' ? 'on' : 'off', project: view })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // メンバー
  // -------------------------------------------------------------------------------------------

  app.get(
    '/projects/:id/members',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.members.read', now)
      if (decision.ok) {
        const rows = await listProjectMemberRows(db, id, opened.row.orgId, false)
        // メールは、管理の人にだけ見せる（仮）。
        const withEmail = decision.projectRole === 'manager' && person.via === 'session'
        return c.json({
          candidatesOnly: false,
          items: rows.map((r) => ({
            userId: r.userId,
            name: displayName(r.name),
            ...(withEmail ? { email: r.email } : {}),
            role: r.role,
            guest: r.orgRole === 'guest',
            active: Number(r.active) === 1,
          })),
        })
      }
      // 管理の人が居ないときは、組織の管理者に、決める相手の候補だけを返す（人の画面からだけ。9.1）。
      const appoint = decide(c, opened, 'project.manager.appoint', now)
      if (appoint.ok) {
        const rows = await listProjectMemberRows(db, id, opened.row.orgId, true)
        return c.json({
          candidatesOnly: true,
          items: rows
            .filter((r) => r.userId !== person.userId || decision.projectRole !== null)
            .map((r) => ({ userId: r.userId, name: displayName(r.name), role: r.role })),
        })
      }
      // ゲストには、メンバーの一覧は無いのと同じ（6章: ゲストとメンバーでない人は 404）。
      if ('detail' in decision && decision.detail === 'guest_not_allowed') return notFound(c)
      return refuseProject(c, decision)
    }),
  )

  app.put(
    '/projects/:id/members/:userId',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      const userId = c.req.param('userId')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['role'])
      if (!isProjectRole(body.role)) {
        throw new InputError(
          'invalid_role',
          '"role" must be "viewer", "commenter", "editor" or "manager".',
          'Send one of them.',
        )
      }
      const role = body.role
      if (!isId(userId)) throw new InputError('invalid_user', 'That is not a person.', 'Choose a person from the list.')
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const { row, shape } = opened
      const orgId = row.orgId

      const target = await projectMemberTargetOf(db, id, orgId, userId)
      const current = target?.memberRole ?? null

      // 管理の人として（`project.narrow` が通る）か、管理の人が居ないときの組織の管理者として（`project.manager.appoint`）。
      const asManager = decide(c, opened, 'project.narrow', now)
      let allowed: SQL
      let appointing = false
      if (asManager.ok) {
        allowed = projectManagerSql(id, orgId, person.userId)
        const raising = current === null || PROJECT_RANK[role] > PROJECT_RANK[current]
        if (raising) {
          // 足す・上げるは、広げる側（止まっている間は 409 `project_paused`）。
          const widen = decide(c, opened, 'project.widen', now)
          if (!widen.ok) return refuseProject(c, widen)
        }
      } else {
        const appoint = decide(c, opened, 'project.manager.appoint', now)
        if (!appoint.ok) return refuseProject(c, asManager)
        // 決められるのは manager だけ。相手は、プロジェクトのメンバーである組織のメンバー（ゲストでない。9.1）。
        // メンバーでない管理者は、自分を選べない（自分はメンバーでないので、相手の決まりで落ちる）。
        if (role !== 'manager') {
          return c.json(
            apiError(
              'role_insufficient',
              'Organization administrators can only choose a manager here.',
              'Send "role": "manager".',
            ),
            API_STATUS.forbidden,
          )
        }
        if (
          current === null ||
          target?.orgRole === 'guest' ||
          target?.orgRole == null ||
          Number(target?.active) !== 1
        ) {
          throw new InputError(
            'manager_not_eligible',
            'The manager must be a member of this project who is also a member of the organization.',
            'Choose someone from the list.',
          )
        }
        allowed = and(
          liveOrgAdminSql(orgId, person.userId),
          noProjectManagerSql(id, orgId),
          appointCandidateSql(id, orgId, userId),
        ) as SQL
        appointing = true
      }

      if (current === role) {
        return c.json({ member: { userId, role } })
      }
      // 相手は、同じ組織のメンバーかゲスト（外されていない、有効な利用者）。
      if (target?.orgRole == null || Number(target?.active) !== 1) {
        throw new InputError(
          'member_not_eligible',
          'That person is not a member or guest of this organization.',
          'Invite them by email instead.',
        )
      }
      const guest = target.orgRole === 'guest'
      if (guest && role === 'manager') {
        throw new InputError(
          'guest_cannot_manage',
          'People outside the organization cannot be managers of a project.',
          'Choose a member of the organization.',
        )
      }
      const adding = current === null
      const raising = adding || PROJECT_RANK[role] > PROJECT_RANK[current]
      if (raising && !appointing) {
        const held = await orgHoldOf(c.env, db, orgId)
        if (held !== null) return sharingHeldResponse(c, held)
      }
      if (guest) {
        const [org] = await db.select({ on: orgs.externalSharingEnabled }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
        if (!org?.on && raising) return externalSharingOff(c)
      }
      // 管理の人を下げると、管理の人が居なくなるなら断る。
      const demotingManager = current === 'manager' && role !== 'manager'
      const room = sql`${projectMemberCountSql(id, orgId)} < ${PROJECT_MEMBERS_MAX}`
      const cond = and(
        sameShapeSql(id, shape),
        allowed,
        memberRoleIsSql(id, userId, current),
        orgPersonSql(orgId, userId, guest),
        guest && raising
          ? sql`EXISTS (SELECT 1 FROM "orgs" eo WHERE eo."id" = ${orgId} AND eo."external_sharing_enabled" = 1)`
          : undefined,
        adding ? room : undefined,
        demotingManager ? otherProjectManagerSql(id, orgId, userId) : undefined,
      ) as SQL
      const results = await batchAll(db, [
        projectAuditStatement(
          db,
          c,
          {
            orgId,
            action: adding ? 'project.member.add' : 'project.member.update',
            projectId: id,
            detail: { userId, role, before: current, appointed: appointing },
            now,
          },
          cond,
        ),
        db
          .insert(projectMembers)
          .select(sql`SELECT ${id}, ${userId}, ${role}, ${person.userId}, ${now}, NULL WHERE ${cond}`)
          .onConflictDoUpdate({
            target: [projectMembers.projectId, projectMembers.userId],
            set: {
              role: sql`excluded."role"`,
              addedBy: sql`CASE WHEN ${projectMembers.removedAt} IS NOT NULL THEN excluded."added_by" ELSE ${projectMembers.addedBy} END`,
              createdAt: sql`CASE WHEN ${projectMembers.removedAt} IS NOT NULL THEN excluded."created_at" ELSE ${projectMembers.createdAt} END`,
              removedAt: sql`NULL`,
            },
          })
          .returning({ userId: projectMembers.userId }),
      ] as const)
      if ((results[1] as unknown[]).length === 0) {
        if (demotingManager) {
          const [other] = await db.all<{ ok: number }>(sql`SELECT ${otherProjectManagerSql(id, orgId, userId)} AS "ok"`)
          if (Number(other?.ok ?? 0) !== 1) return lastManager(c)
        }
        if (adding) {
          const [count] = await db.all<{ ok: number }>(sql`SELECT ${room} AS "ok"`)
          if (Number(count?.ok ?? 0) !== 1) return membersFull(c)
        }
        const again = await openProject(c, id, clock())
        if ('response' in again) return again.response
        return projectConflict(c)
      }
      if (!raising) await tellRooms(c, [id])
      return c.json({ member: { userId, role } })
    }),
  )

  app.delete(
    '/projects/:id/members/:userId',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      const userId = c.req.param('userId')
      if (!isId(id) || !isId(userId)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const { row, shape } = opened
      const orgId = row.orgId
      const self = userId === person.userId
      // 抜ける: 自分（役割があれば。ゲストも）。外す: 管理（`project.narrow`。止まっている間も）。どちらも人だけ。
      const decision = decide(c, opened, self ? 'project.read' : 'project.narrow', now)
      if (!decision.ok) return refuseProject(c, decision)
      if (person.via !== 'session') return sessionRequired(c)
      if (shape.state === 'organize') return projectNotShared(c)
      const [target] = await db.all<{ role: ProjectRole | null }>(
        sql`SELECT ${sql`(SELECT dm."role" FROM "project_members" dm
        WHERE dm."project_id" = ${id} AND dm."user_id" = ${userId} AND dm."removed_at" IS NULL)`} AS "role"`,
      )
      const current = target?.role ?? null
      if (current === null) return notFound(c)
      const cond = and(
        sameShapeSql(id, shape),
        self ? undefined : projectManagerSql(id, orgId, person.userId),
        memberRoleIsSql(id, userId, current),
        current === 'manager' ? otherProjectManagerSql(id, orgId, userId) : undefined,
      ) as SQL
      const results = await batchAll(db, [
        projectAuditStatement(
          db,
          c,
          { orgId, action: 'project.member.remove', projectId: id, detail: { userId, role: current, self }, now },
          cond,
        ),
        db
          .update(projectMembers)
          .set({ removedAt: now })
          .where(
            and(
              eq(projectMembers.projectId, id),
              eq(projectMembers.userId, userId),
              isNull(projectMembers.removedAt),
              cond,
            ),
          )
          .returning({ userId: projectMembers.userId }),
      ] as const)
      if ((results[1] as unknown[]).length === 0) {
        if (current === 'manager') {
          const [other] = await db.all<{ ok: number }>(sql`SELECT ${otherProjectManagerSql(id, orgId, userId)} AS "ok"`)
          if (Number(other?.ok ?? 0) !== 1) return lastManager(c)
        }
        return projectConflict(c)
      }
      await tellRooms(c, [id])
      return c.json({ userId, removed: true })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 招待（SPEC_projects 5.6）
  // -------------------------------------------------------------------------------------------
  app.post(
    '/projects/:id/invitations',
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
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.widen', now)
      if (!decision.ok) return refuseProject(c, decision)
      const orgId = opened.row.orgId
      const held = await orgHoldOf(c.env, db, orgId)
      if (held !== null) return sharingHeldResponse(c, held)
      const [org] = await db.select({ on: orgs.externalSharingEnabled }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
      if (!org) return notFound(c)
      if (!org.on) return externalSharingOff(c)
      const rules = await inviteRulesOf(db, orgId)
      if (!inviteEmailAllowed(rules.domains, email)) throw domainNotAllowed()
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, person.userId)).limit(1)
      if (me?.email && normalizeEmail(me.email) === email) throw cannotInviteSelf()

      const invitationId = crypto.randomUUID()
      const token = newToken()
      const tokenHash = await sha256Hex(token)
      const hash = await emailHash(email)
      const guard = and(
        canInviteToProjectSql(person.userId, id, orgId, email),
        underDailyLimitSql(person.userId, orgId, now),
        sql`EXISTS (SELECT 1 FROM "orgs" xo WHERE xo."id" = ${orgId} AND xo."external_sharing_enabled" = 1)`,
      ) as SQL
      const created = sql`EXISTS (SELECT 1 FROM "project_invitations" ci WHERE ci."id" = ${invitationId})`
      // 同じプロジェクト・同じ宛先の、前の（受けていない）招待は、同じ取引で取り消す（前のリンクは使えなくなる）。
      const replaced = and(
        eq(projectInvitations.projectId, id),
        eq(projectInvitations.emailHash, hash),
        isNull(projectInvitations.revokedAt),
        isNull(projectInvitations.acceptedAt),
      )
      await batchAll(db, [
        db
          .update(mailOutbox)
          .set({ status: 'skipped', finishedAt: now, lastError: 'invite_closed', linkPath: '/invite' })
          .where(
            and(
              eq(mailOutbox.status, 'pending'),
              sql`${mailOutbox.dedupeKey} IN (SELECT 'pinvite:' || "id" FROM "project_invitations" WHERE ${replaced})`,
              guard,
            ),
          ),
        db.update(projectInvitations).set({ revokedAt: now, revokedBy: person.userId }).where(and(replaced, guard)),
        db.insert(projectInvitations).select(
          db
            .select({
              id: sql<string>`${invitationId}`.as('id'),
              orgId: sql<string>`${orgId}`.as('org_id'),
              projectId: sql<string>`${id}`.as('project_id'),
              role: sql<string>`${role}`.as('role'),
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
            .where(and(eq(orgs.id, orgId), guard)),
        ),
        inviteAuditStatement(
          db,
          {
            orgId,
            person,
            action: INVITE_AUDIT.create,
            invitationId,
            artifactId: null,
            detail: { kind: 'project', role, projectId: id },
            now,
          },
          created,
        ),
      ] as const)
      const [inv] = await listProjectInvitationRows(db, eq(projectInvitations.id, invitationId))
      if (!inv) {
        const limited = await db.all<{ ok: number }>(
          sql`SELECT (${underDailyLimitSql(person.userId, orgId, now)}) AS "ok"`,
        )
        if (!limited[0]?.ok) return inviteLimit(c)
        const again = await openProject(c, id, clock())
        if ('response' in again) return again.response
        const still = decide(c, again, 'project.widen', clock())
        if (!still.ok) return refuseProject(c, still)
        return c.json(
          apiError('invite_conflict', 'Who can invite here changed while saving.', 'Reload, then try again.'),
          API_STATUS.conflict,
        )
      }
      // メール（入れるだけ。送るのは定期実行。送る前に mail/deliver.ts が招待とプロジェクトを見直す）。
      const result = await enqueueMail(db, c.env, {
        orgId,
        template: 'invite.project',
        locale: await localeOf(db, person.userId),
        to: { email },
        actorUserId: person.userId,
        artifactId: null,
        check: { userId: person.userId, orgAction: 'org.members.read' },
        linkPath: inviteLinkPath(token),
        dedupeKey: projectInviteDedupeKey(invitationId),
        now,
      })
      return c.json(
        {
          invitation: toView(inv, now, true),
          url: inviteUrl(c.env.PUBLIC_ORIGIN, token),
          mail: inviteMailState(result),
          accessNote: c.env.LOGIN_PROVIDER === 'access',
        },
        201,
        { 'Cache-Control': 'no-store' },
      )
    }),
  )

  app.get(
    '/projects/:id/invitations',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const db = c.get('db')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.members.read', now)
      if (!decision.ok) return refuseProject(c, decision)
      if (decision.projectRole !== 'manager') {
        return c.json(
          apiError('role_insufficient', 'Only managers of the project can see its invitations.', 'Ask a manager.'),
          API_STATUS.forbidden,
        )
      }
      const rows = await listProjectInvitationRows(
        db,
        and(
          eq(projectInvitations.projectId, id),
          isNull(projectInvitations.revokedAt),
          isNull(projectInvitations.acceptedAt),
        ),
      )
      return c.json(
        { items: rows.map((r) => toView(r, now, true)), accessNote: c.env.LOGIN_PROVIDER === 'access' },
        200,
        { 'Cache-Control': 'no-store' },
      )
    }),
  )

  /** 招待の口の入口: プロジェクトを開き、判定し、そのプロジェクトの招待の行を読む。 */
  async function openInvitation(c: Ctx, action: ProjectAction) {
    const id = c.req.param('id')
    const invitationId = c.req.param('invitationId')
    if (!isId(id) || !isId(invitationId)) return { response: notFound(c) }
    const now = clock()
    const opened = await openProject(c, id ?? '', now)
    if ('response' in opened) return opened
    const decision = decide(c, opened, action, now)
    if (!decision.ok) return { response: refuseProject(c, decision) }
    const [inv] = await c
      .get('db')
      .select()
      .from(projectInvitations)
      .where(and(eq(projectInvitations.id, invitationId ?? ''), eq(projectInvitations.projectId, id ?? '')))
      .limit(1)
    if (!inv || inv.revokedAt !== null || inv.acceptedAt !== null) return { response: notFound(c) }
    return { opened, inv, now }
  }

  app.delete(
    '/projects/:id/invitations/:invitationId',
    writeLimit,
    guarded(async (c) => {
      const got = await openInvitation(c, 'project.narrow')
      if ('response' in got) return got.response
      const { opened, inv, now } = got
      const db = c.get('db')
      const person = c.get('person')
      const live = and(
        eq(projectInvitations.id, inv.id),
        isNull(projectInvitations.revokedAt),
        isNull(projectInvitations.acceptedAt),
      )
      const cond = and(
        sql`EXISTS (SELECT 1 FROM "project_invitations" WHERE ${live})`,
        projectManagerSql(opened.row.id, opened.row.orgId, person.userId),
      ) as SQL
      const done = sql`EXISTS (SELECT 1 FROM "project_invitations" di WHERE di."id" = ${inv.id} AND di."revoked_at" = ${now}
        AND di."revoked_by" = ${person.userId})`
      const results = await batchAll(db, [
        inviteAuditStatement(
          db,
          {
            orgId: inv.orgId,
            person,
            action: INVITE_AUDIT.revoke,
            invitationId: inv.id,
            artifactId: null,
            detail: { kind: 'project', role: inv.role, projectId: inv.projectId },
            now,
          },
          cond,
        ),
        db
          .update(projectInvitations)
          .set({ revokedAt: now, revokedBy: person.userId })
          .where(and(live, cond))
          .returning({ id: projectInvitations.id }),
        skipPendingMailStatement(db, projectInviteDedupeKey(inv.id), now, done),
      ] as const)
      if ((results[1] as unknown[]).length === 0) return notFound(c)
      return c.json({
        invitation: toView(
          { ...inv, revokedAt: now, revokedBy: person.userId, kind: 'project', artifactId: null },
          now,
          true,
        ),
      })
    }),
  )

  app.post(
    '/projects/:id/invitations/:invitationId/link',
    writeLimit,
    guarded(async (c) => {
      const got = await openInvitation(c, 'project.widen')
      if ('response' in got) return got.response
      const { opened, inv, now } = got
      if (inv.expiresAt <= now) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const token = newToken()
      const tokenHash = await sha256Hex(token)
      const live = and(
        eq(projectInvitations.id, inv.id),
        isNull(projectInvitations.revokedAt),
        isNull(projectInvitations.acceptedAt),
        sql`${projectInvitations.expiresAt} > ${now}`,
      )
      const cond = and(
        sql`EXISTS (SELECT 1 FROM "project_invitations" WHERE ${live})`,
        canInviteToProjectSql(person.userId, opened.row.id, opened.row.orgId, inv.email),
      ) as SQL
      const results = await batchAll(db, [
        inviteAuditStatement(
          db,
          {
            orgId: inv.orgId,
            person,
            action: INVITE_AUDIT.relink,
            invitationId: inv.id,
            artifactId: null,
            detail: { kind: 'project', projectId: inv.projectId },
            now,
          },
          cond,
        ),
        // 送る前のメールは、前の印を持っている。やめる（新しいリンクは、作った人が渡す）。
        skipPendingMailStatement(db, projectInviteDedupeKey(inv.id), now, cond),
        db
          .update(projectInvitations)
          .set({ tokenHash })
          .where(and(live, cond))
          .returning({ id: projectInvitations.id }),
      ] as const)
      if ((results[2] as unknown[]).length === 0) return notFound(c)
      return c.json({ url: inviteUrl(c.env.PUBLIC_ORIGIN, token) }, 200, { 'Cache-Control': 'no-store' })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 人の項目を直下へ戻す
  // -------------------------------------------------------------------------------------------
  app.delete(
    '/projects/:id/items/:artifactId',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      const artifactId = c.req.param('artifactId')
      if (!isId(id) || !isId(artifactId)) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.items.remove', now)
      if (!decision.ok) return refuseProject(c, decision)
      const { row, shape } = opened
      const inside = and(
        eq(artifacts.id, artifactId),
        eq(artifacts.orgId, row.orgId),
        inProjectSql(id, sql`${artifacts.folderId}`),
      )
      const cond = and(sameShapeSql(id, shape), projectManagerSql(id, row.orgId, person.userId)) as SQL
      const results = await batchAll(db, [
        projectAuditStatement(
          db,
          c,
          { orgId: row.orgId, action: 'project.items.remove', projectId: id, artifactId, now },
          and(cond, sql`EXISTS (SELECT 1 FROM "artifacts" WHERE ${inside})`) as SQL,
        ),
        db
          .delete(projectPins)
          .where(
            and(
              eq(projectPins.projectId, id),
              eq(projectPins.artifactId, artifactId),
              cond,
              sql`EXISTS (SELECT 1 FROM "artifacts" WHERE ${inside})`,
            ),
          ),
        db
          .update(artifacts)
          .set({ folderId: null, metaRev: sql`${artifacts.metaRev} + 1` })
          .where(and(inside, cond))
          .returning({ id: artifacts.id }),
      ] as const)
      if ((results[2] as unknown[]).length === 0) return notFound(c)
      try {
        await notify(c.env, artifactId, { kind: 'access-changed' })
      } catch (err) {
        console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
      }
      return c.json({ id: artifactId, removed: true })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // みんな用のピン留め
  // -------------------------------------------------------------------------------------------
  app.put(
    '/projects/:id/pins',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['rev', 'artifactIds'])
      const rev = parseRev(body.rev)
      const list = body.artifactIds
      if (!Array.isArray(list) || !list.every(isId)) {
        return c.json(
          apiError('invalid_pins', '"artifactIds" must be a list of item ids.', 'Send the ids in the order to show.'),
          400,
        )
      }
      const ids = list as string[]
      if (ids.length > PROJECT_PINS_MAX) {
        return c.json(
          apiError(
            'too_many_pins',
            `A project can have at most ${PROJECT_PINS_MAX} pinned items.`,
            'Unpin an item first.',
          ),
          400,
        )
      }
      if (new Set(ids).size !== ids.length) {
        return c.json(apiError('invalid_pins', 'An item is listed twice.', 'List each item once.'), 400)
      }
      const db = c.get('db')
      const person = c.get('person')
      const now = clock()
      const opened = await openProject(c, id, now)
      if ('response' in opened) return opened.response
      const decision = decide(c, opened, 'project.pins.manage', now)
      if (!decision.ok) return refuseProject(c, decision)
      const { row, shape } = opened
      if (row.rev !== rev) return projectConflict(c)
      const idsJson = JSON.stringify(ids)
      const allInside = sql`(SELECT COUNT(*) FROM "artifacts" pa WHERE pa."id" IN (SELECT "value" FROM json_each(${idsJson}))
        AND pa."org_id" = ${row.orgId} AND pa."deleted_at" IS NULL AND ${inProjectSql(id, sql`pa."folder_id"`)}) = ${ids.length}`
      const [inside] = await db.all<{ ok: number }>(sql`SELECT ${allInside} AS "ok"`)
      if (Number(inside?.ok ?? 0) !== 1) {
        return c.json(
          apiError('invalid_pins', 'An item is not in this project.', 'Pin items that are in this project.'),
          400,
        )
      }
      // 書く文の中でも、もう一度: 同じ形、同じ `rev`、今も編集より上の役割（authz と同じ決まりは、判定で見た）。
      const roleNow = projectEditorSql(id, row.orgId, person.userId)
      const cond = and(sameShapeSql(id, shape), sameRevSql(id, rev), roleNow, allInside) as SQL
      const nextRev = rev + 1
      const done = sql`EXISTS (SELECT 1 FROM "projects" dp WHERE dp."folder_id" = ${id} AND dp."rev" = ${nextRev}
        AND dp."updated_at" = ${now})`
      const statements = [
        projectAuditStatement(
          db,
          c,
          { orgId: row.orgId, action: 'project.pins.update', projectId: id, detail: { count: ids.length }, now },
          cond,
        ),
        db
          .update(projects)
          .set({ rev: nextRev, updatedAt: now })
          .where(and(eq(projects.folderId, id), cond))
          .returning({ rev: projects.rev }),
        db.delete(projectPins).where(and(eq(projectPins.projectId, id), done)),
        ...ids.map((artifactId, position) =>
          db
            .insert(projectPins)
            .select(sql`SELECT ${id}, ${artifactId}, ${position}, ${person.userId}, ${now} WHERE ${done}`),
        ),
      ]
      const results = await batchAll(db, statements as never)
      if (((results as unknown[][])[1] ?? []).length === 0) {
        const again = await openProject(c, id, clock())
        if ('response' in again) return again.response
        return projectConflict(c)
      }
      return c.json({ rev: nextRev, artifactIds: ids })
    }),
  )

  return app
}

export const projectRoutes = createProjectRoutes()
