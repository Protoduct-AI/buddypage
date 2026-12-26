// フォルダの API（T1-5a。SPEC 6.3、5.2 の `folders`）。フォルダは、組織のもの（メンバーが読み書きする）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/folders?orgId=&guestOrgs=1   その組織のフォルダの全部（平らな並び。親は `parentId`）。`guestOrgs=1` なら、
//                                            ゲストとして入っているほかの組織の、自分がメンバーの共有のプロジェクトも足す
//   POST   /api/folders          作る
//   PATCH  /api/folders/:id      名前を変える・親を変える
//   DELETE /api/folders/:id      消す（中の文書・ボードは、いちばん上に戻る。子のフォルダがあれば消せない）
//
// 決まり:
// - 権限は、authz の組織に対する操作（読むのは `folder.read`、変えるのは `folder.manage`。メンバーから）。
// - **ゲストには、フォルダが見えない**（SPEC 9.1）。ID を名指しした経路では、ゲストと、メンバーでない人には、
//   無いフォルダと同じ答え（404）を返す（403 を返すと、その ID のフォルダがあることが漏れる）。
// - 親の輪（自分の子孫を親にする）は、検めで断り、変更の文の中でも、もう1度確かめる（同時に2つの
//   移動が来ても、輪ができないように）。
// - フォルダを消すと、中の文書・ボードはいちばん上に戻る。そのとき、`meta_rev` を進める
//   （「フォルダを変えるたびに進む」。SPEC 5.3）。外部キーの SET NULL に任せず、同じ取引で書く。
// - 監査の記録には、名前を入れない（lib/audit.ts）。
//
// プロジェクト（SPEC_projects v07 の 5.3、6章、10章「切り替えと判定」。T3a）:
// - **判定は、切り替え `PROJECTS_MODE` ではなく、そのフォルダのプロジェクトの形で選ぶ**（lib/projects.ts の `folderShape`）。
//   整理だけ（`projects` の行が無いか、`shared_at` が空）なら、上の今の決まり（`folder.read`・`folder.manage`。API キーと
//   OAuth からも今と同じ答え。成功の条件 1・24）。共有（止まっている間も）なら `decideFolder`（プロジェクトの役割、
//   形を変える操作は人だけ = 403 `session_required`、止まっている間は 409 `project_paused`）。
// - 共有のプロジェクトのいちばん上のフォルダの名前を替えるのは、プロジェクトの名前を替えること（`project.update`。管理）。
// - 境: 共有のプロジェクトそのものを、ほかのフォルダの中へ入れるのは 409 `project_shared`。共有のプロジェクトの中の
//   フォルダを外へ出す、外のフォルダを中へ入れるのは 409 `project_boundary`（項目は1件も動かない）。
// - 消したときの中の項目の行き先: 中のフォルダなら1つ上のフォルダ（共有のプロジェクトはいつも。整理だけは切り替えが `on`
//   のときだけ。`off` の間は今のまま直下）。プロジェクトそのものなら直下。
// - 上限 `topFolders`（SPEC_projects 5.4）: 切り替えが `on` の間だけ、いちばん上に作る・いちばん上へ出すときに確かめる。
//   上限が 0 の組織では、中のフォルダを作ることも断る。
// - `project_id` の手入れ（作る、動かす）は、切り替えによらず、いつも同じ取引で書く（成功の条件 4）。
//
// 一覧の足し（SPEC_projects v08 の 4.2、6章、9.1、成功の条件 26・27。T3c）:
// - `guestOrgs=1`: ゲストとして入っているほかの組織の、自分がメンバーの共有のプロジェクト（止まっている間も）の、いちばん上と
//   中のフォルダを、後ろに足す。その行には `org`（ID と名前）を添える。判定は `decideFolder` の `project.read`（外部共有が
//   切の組織、ほかの組織に結びついた OAuth には出ない）。
// - メンバーでない組織の管理者には、管理の人が居ない共有のプロジェクトの、いちばん上の行だけを足す（`needsManager: true`。
//   役割と説明は空。中のフォルダは出さない）。判定は `decideFolder` の `project.manager.appoint`（人だけ。管理の人が居れば
//   通らない）をそのまま使う。権限の判定のコードは変えない。
//
// 切り替えの値（SPEC_projects v10 の 6章。T4a）:
// - 一覧の答えのいちばん上に `projectsMode: "off" | "on"`（lib/projects.ts の `projectsMode()`）。画面は、これで今の見せ方か
//   プロジェクトの見せ方かを選ぶ。答える相手の全部（人、API キー、OAuth、ゲスト）に返す。断る答え（403、404）には足さない。
//   行の `projectId` と `project` は、切り替えによらず今のまま返す。

import { API_STATUS, type ProjectAction, type ProjectRole, apiError } from '@app/shared'
import { type SQL, and, count, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import {
  type AccessDecision,
  type AccessFacts,
  type FolderDecision,
  collectFacts,
  decideAccount,
  decideFolder,
  decideOrg,
  folderDenyResponse,
} from '../authz'
import { actorOf } from '../db/actor'
import { liveMemberSql, projectHasGuestsSql, projectMemberCountSql } from '../db/members'
import {
  artifacts,
  folders as folderTable,
  orgs,
  projectInvitations,
  projectMembers,
  projectPins,
  projects,
} from '../db/schema'
import {
  InputError,
  isId,
  notFound,
  onlyFields,
  parseFolderName,
  parseChoice,
  parseIdField,
  parseNullableIdField,
  readJsonObject,
} from '../lib/artifact-input'
import { auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import { idempotent } from '../lib/idempotency'
import { checkLimits, limitProblem, orgLimits, topFolderRoomSql } from '../lib/limits'
import { type FolderShape, folderShape, isShared, projectsMode, sameShapeSql } from '../lib/projects'
import { writeLimit } from '../lib/write-limit'
import { type LimitsSlot, limitsSlot } from '../slots'
import type { AppEnv } from '../types'
import { defaultOrgId, guarded, limitRefusal, refuse } from './artifacts'

/** 1つの組織のフォルダの数の上限（案）。 */
export const FOLDERS_MAX_PER_ORG = 1000
/** フォルダの深さの上限（いちばん上が 1。案）。 */
export const FOLDER_MAX_DEPTH = 8

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

interface FolderRow {
  id: string
  orgId: string
  name: string
  parentId: string | null
  createdAt: number
  updatedAt: number
}

/** 答えの1行。`projectId` は、そのフォルダが入っているプロジェクト（いちばん上のフォルダ）の ID（SPEC_projects 6章）。 */
const view = (row: FolderRow, projectId: string | null) => ({
  id: row.id,
  orgId: row.orgId,
  name: row.name,
  parentId: row.parentId,
  projectId,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
})

const FOLDER_COLUMNS = {
  id: folderTable.id,
  orgId: folderTable.orgId,
  name: folderTable.name,
  parentId: folderTable.parentId,
  createdAt: folderTable.createdAt,
  updatedAt: folderTable.updatedAt,
}

/** 一覧の、いちばん上の行に付けるプロジェクトの様子（SPEC_projects 6章。`off` は整理だけ、`on` は共有、`paused` は止まっている）。 */
interface ProjectSummary {
  state: 'off' | 'on' | 'paused'
  /** 共有のプロジェクトでの自分の役割（整理だけなら null）。 */
  role: ProjectRole | null
  description: string | null
  /** 外されていない、今も組織に居るメンバーの数（整理だけなら 0）。 */
  memberCount: number
  /** メンバーにゲスト（組織の外の人）が居るか。 */
  hasGuests: boolean
  /**
   * 管理の人が居ない共有のプロジェクトで、自分が管理の人を決められる（組織の管理者。人の画面からだけ。T3c）。メンバーでない
   * 管理者には、この行だけが見える（役割と説明は空、`hasGuests` は false）。
   */
  needsManager: boolean
}

const STATE_WORD = { organize: 'off', shared: 'on', paused: 'paused' } as const

/** 共有のプロジェクトの判定で断る（止まっている間は 409 `project_paused`。ほかは authz の答え）。 */
function refuseFolder(c: Ctx, decision: Exclude<FolderDecision, { ok: true }>) {
  const { status, body } = folderDenyResponse(decision)
  return c.json(body, status)
}

const projectShared = (c: Ctx) =>
  c.json(
    apiError(
      'project_shared',
      'A project shared with members cannot be moved into another folder.',
      'Stop sharing the project first.',
    ),
    API_STATUS.conflict,
  )

const projectBoundary = (c: Ctx) =>
  c.json(
    apiError(
      'project_boundary',
      'Folders cannot be moved into or out of a project shared with members. Nothing was moved.',
      'Move the items one at a time instead.',
    ),
    API_STATUS.conflict,
  )

/** 判定が「無いのと同じ」（404）か。共有のプロジェクトで役割が無い人には、フォルダがあることを言わない。 */
const hidden = (decision: FolderDecision) => !decision.ok && 'status' in decision && decision.status === 404

const parentNotFound = () =>
  new InputError(
    'folder_not_found',
    'That parent folder does not exist in this organization.',
    'Choose a folder from the list.',
  )
const tooDeep = () =>
  new InputError('folder_too_deep', 'Folders cannot be nested this deep.', `Use at most ${FOLDER_MAX_DEPTH} levels.`)
const cycle = () =>
  new InputError(
    'folder_cycle',
    'A folder cannot be moved into itself or into one of its own folders.',
    'Choose another parent.',
  )

/** `id` から、親をたどった並び（自分を含む）。輪があっても、止まる。 */
function ancestors(byId: Map<string, { parentId: string | null }>, id: string): string[] {
  const path: string[] = []
  const seen = new Set<string>()
  for (let at: string | null = id; at !== null && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
    seen.add(at)
    path.push(at)
  }
  return path
}

/** そのフォルダの下の、いちばん深い所までの段の数（自分を 1 と数える）。 */
function heightOf(children: Map<string, string[]>, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0
  seen.add(id)
  return 1 + Math.max(0, ...(children.get(id) ?? []).map((child) => heightOf(children, child, seen)))
}

const folderConflict = (c: Ctx) =>
  c.json(
    apiError(
      'folder_conflict',
      'The folders changed while this was being saved.',
      'Read the folders again, then retry.',
    ),
    API_STATUS.conflict,
  )

/** Bound both recursive walks. An invalid cycle or a missing root cannot pass. */
function parentFits(orgId: string, parentId: string, folderId: string | null) {
  return sql`(
    WITH RECURSIVE
      up(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM folders WHERE id = ${parentId} AND org_id = ${orgId}
        UNION ALL
        SELECT f.id, f.parent_id, up.depth + 1 FROM folders f JOIN up ON f.id = up.parent_id
        WHERE f.org_id = ${orgId} AND up.depth < ${FOLDER_MAX_DEPTH}
      ),
      down(id, depth) AS (
        SELECT ${folderId}, 1
        UNION ALL
        SELECT f.id, down.depth + 1 FROM folders f JOIN down ON f.parent_id = down.id
        WHERE f.org_id = ${orgId} AND down.depth < ${FOLDER_MAX_DEPTH}
      )
    SELECT EXISTS (SELECT 1 FROM up WHERE parent_id IS NULL)
      AND NOT EXISTS (SELECT 1 FROM up WHERE id = ${folderId})
      AND (SELECT MAX(depth) FROM up) + (SELECT MAX(depth) FROM down) <= ${FOLDER_MAX_DEPTH}
  )`
}

/**
 * フォルダ `folderId` と子孫の `project_id` を、今の親から数え直す1つの文（動かす口の、同じ batch の中で使う）。
 * いちばん上なら自分の ID、そうでなければ親の `project_id`。子孫は UNION で集めるので、壊れた輪でも止まる。
 */
function reprojectStatement(db: DrizzleD1Database, orgId: string, folderId: string) {
  const top = sql`(
    SELECT CASE WHEN m.parent_id IS NULL THEN m.id
      ELSE (SELECT p.project_id FROM folders p WHERE p.id = m.parent_id AND p.org_id = ${orgId}) END
    FROM folders m WHERE m.id = ${folderId} AND m.org_id = ${orgId}
  )`
  return db
    .update(folderTable)
    .set({ projectId: top })
    .where(
      sql`${folderTable.id} IN (
        WITH RECURSIVE sub(id) AS (
          SELECT id FROM folders WHERE id = ${folderId} AND org_id = ${orgId}
          UNION
          SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id WHERE f.org_id = ${orgId}
        )
        SELECT id FROM sub
      )`,
    )
}

/**
 * いちばん上でなくなったフォルダ（整理だけのプロジェクトを、別のフォルダの中へ入れた）の、プロジェクトの行を外す文
 * （SPEC_projects 5.3「入れた方はプロジェクトでなくなり、ただのフォルダになる」）。共有のプロジェクトは、動かす前に断るので、
 * ここに来ない。念のため、行が整理だけ（`shared_at` が空）で、フォルダが今いちばん上でないときだけ消す。
 */
function detachProjectStatements(db: DrizzleD1Database, folderId: string) {
  const notTop = sql`EXISTS (SELECT 1 FROM "folders" dt WHERE dt."id" = ${folderId} AND dt."parent_id" IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM "projects" dp WHERE dp."folder_id" = ${folderId} AND dp."shared_at" IS NOT NULL)`
  return [
    db.delete(projectPins).where(and(eq(projectPins.projectId, folderId), notTop)),
    db.delete(projectInvitations).where(and(eq(projectInvitations.projectId, folderId), notTop)),
    db.delete(projectMembers).where(and(eq(projectMembers.projectId, folderId), notTop)),
    db.delete(projects).where(and(eq(projects.folderId, folderId), notTop)),
  ] as const
}

/** 整理だけのフォルダへの組織の判定で断る。ゲストと、メンバーでない人には、無いフォルダと同じ答え（今と同じ）。 */
function refuseOrganize(c: Ctx, decision: Exclude<AccessDecision, { ok: true }>) {
  const member = decision.orgRole !== null && decision.orgRole !== 'guest'
  return member ? refuse(c, decision) : notFound(c)
}

interface OpenedFolder {
  folder: FolderRow
  shape: FolderShape
  facts: AccessFacts
}

/**
 * ID を名指しした経路の入口: 「誰か」が生きているか → フォルダがあるか → してよいか。材料は1回で読む（`extraFolderIds` の
 * フォルダの形も一緒に）。判定は、そのフォルダのプロジェクトの形で選ぶ:
 * - 整理だけ: その組織に `folder.manage`（今と同じ。ゲストと、メンバーでない人には、無いフォルダと同じ答え）。
 * - 共有（止まっている間も）: `sharedAction(folder)` で `decideFolder`（役割が無い人には 404）。
 */
async function openFolder(
  c: Ctx,
  id: string,
  now: number,
  sharedAction: (folder: FolderRow) => ProjectAction,
  extraFolderIds: readonly string[] = [],
): Promise<OpenedFolder | { response: Response }> {
  const db = c.get('db')
  const person = c.get('person')
  const first = await collectFacts(
    db,
    { principals: [person], folderIds: [id, ...extraFolderIds] },
    db.select(FOLDER_COLUMNS).from(folderTable).where(eq(folderTable.id, id)).limit(1),
  )
  const who = decideAccount(first.facts, person, 'account.read', now)
  if (!who.ok) return { response: refuse(c, who) }
  const folder = first.extras[0][0]
  const shape = folder ? folderShape(first.facts, id) : null
  if (!folder || !shape) return { response: notFound(c) }
  if (isShared(shape)) {
    const decision = decideFolder(first.facts, person, id, sharedAction(folder), now)
    if (!decision.ok) return { response: refuseFolder(c, decision) }
  } else {
    const decision = decideOrg(first.facts, person, folder.orgId, 'folder.manage', now)
    if (!decision.ok) return { response: refuseOrganize(c, decision) }
  }
  return { folder, shape, facts: first.facts }
}

/** 名前を替えるときの、共有のプロジェクトでの操作: いちばん上（プロジェクトそのもの）は `project.update`、中は `project.folder.rename`。 */
const renameAction = (folder: FolderRow): ProjectAction =>
  folder.parentId === null ? 'project.update' : 'project.folder.rename'
/** 動かすときの、共有のプロジェクトでの操作: プロジェクトそのものは `project.update`（その後で 409 `project_shared`）。 */
const moveAction = (folder: FolderRow): ProjectAction =>
  folder.parentId === null ? 'project.update' : 'project.folder.move'
/** 消すときの、共有のプロジェクトでの操作: プロジェクトそのものは `project.delete`、中は `project.folder.delete`。 */
const deleteAction = (folder: FolderRow): ProjectAction =>
  folder.parentId === null ? 'project.delete' : 'project.folder.delete'

/** 差し替えられる部品（テストが上限の差し込み口を渡す）。 */
export interface FolderDeps {
  /** 上限の差し込み口（クラウド版）。既定は、起動のときに差し込んだもの。 */
  limits?: () => LimitsSlot | null
}

export function createFolderRoutes(deps: FolderDeps = {}) {
  const slot = () => (deps.limits ?? limitsSlot)()
  const folderRoutes = new Hono<AppEnv>()

  // ---------------------------------------------------------------------------------------------
  // 一覧
  // ---------------------------------------------------------------------------------------------

  /** 一覧の1行で読む、プロジェクトの列（いちばん上の行だけ。中の行は空）。 */
  const LIST_COLUMNS = {
    ...FOLDER_COLUMNS,
    /** `folderShape` と同じ決まりの、プロジェクトの ID（写しが空のいちばん上は自分）。 */
    projectId: sql<
      string | null
    >`COALESCE(${folderTable.projectId}, CASE WHEN ${folderTable.parentId} IS NULL THEN ${folderTable.id} END)`,
    description: projects.description,
    sharedAt: projects.sharedAt,
    pausedAt: projects.pausedAt,
    /** 外されていない、今も組織に居る（ゲストも）メンバーの数。 */
    memberCount: sql<number>`${projectMemberCountSql(folderTable.id, folderTable.orgId)}`,
    /** メンバーに、組織の外の人（ゲスト）が居るか。 */
    hasGuests: sql<number>`${projectHasGuestsSql(folderTable.id, folderTable.orgId)}`,
  }

  folderRoutes.get(
    '/folders',
    guarded(async (c) => {
      const db = c.get('db')
      const person = c.get('person')
      const now = Date.now()
      const requested = c.req.query('orgId')
      const orgId = requested === undefined ? await defaultOrgId(c, person) : parseIdField(requested, 'orgId')
      const guestOrgs = parseChoice(c.req.query('guestOrgs'), 'guestOrgs', ['0', '1'] as const, '0') === '1'
      const listed = db
        .select(LIST_COLUMNS)
        .from(folderTable)
        .leftJoin(projects, and(eq(projects.folderId, folderTable.id), isNull(folderTable.parentId)))
        .where(eq(folderTable.orgId, orgId))
        .orderBy(folderTable.name, folderTable.id)
        .limit(FOLDERS_MAX_PER_ORG)
      // ゲストとして入っているほかの組織の、自分が外されていないメンバーの共有のプロジェクトの、全部の段（T3c）。
      // ゲストかどうか（所属の表）と、見せるかは、下で判定の材料と `decideFolder` が決める（ここは候補）。頼まれたときだけ、同じ1回に相乗りさせる。
      const guestCandidates = db
        .select({
          ...LIST_COLUMNS,
          // 人ごとの組織の名前は出さない（lib/artifact-list.ts の `orgsOfPage` と同じ扱い）。
          // 一覧の列と名前が重ならないよう、別名で読む（`name`・`kind`）。
          orgName: sql<string | null>`${orgs.name}`.as('guest_org_name'),
          orgKind: sql<string | null>`${orgs.kind}`.as('guest_org_kind'),
        })
        .from(folderTable)
        .leftJoin(projects, and(eq(projects.folderId, folderTable.id), isNull(folderTable.parentId)))
        .leftJoin(orgs, eq(orgs.id, folderTable.orgId))
        .where(
          guestOrgs
            ? sql`"folders"."org_id" <> ${orgId} AND COALESCE("folders"."project_id",
                CASE WHEN "folders"."parent_id" IS NULL THEN "folders"."id" END) IN (
                SELECT gpm."project_id" FROM "project_members" gpm
                JOIN "folders" gt ON gt."id" = gpm."project_id"
                JOIN "projects" gp ON gp."folder_id" = gt."id" AND gp."shared_at" IS NOT NULL
                WHERE gpm."user_id" = ${person.userId} AND gpm."removed_at" IS NULL
              )`
            : sql`1 = 0`,
        )
        .orderBy(folderTable.orgId, folderTable.name, folderTable.id)
        .limit(FOLDERS_MAX_PER_ORG)
      // 判定と一覧を、同じ1回で読む。判定が通るまで、一覧は外に出さない。
      const { facts, extras } = await collectFacts(
        db,
        { principals: [person], orgIds: [orgId] },
        listed,
        guestCandidates,
      )
      const rows = extras[0]
      const guestRows = extras[1]
      const decision = decideOrg(facts, person, orgId, 'folder.read', now)
      // 共有のプロジェクト（止まっている間も）は、組織の判定ではなく、プロジェクトの役割で見せる（SPEC_projects 5.3 の「見る」）。
      // 役割の無い人には、あることも言わない。メンバーであるゲストは、そのプロジェクトの中だけ見える。
      const sharedTops = rows.filter((row) => row.parentId === null && row.sharedAt !== null).map((row) => row.id)
      const guestCandidateTops = guestRows.filter((row) => row.parentId === null && row.sharedAt !== null)
      const visible = new Map<string, Extract<FolderDecision, { ok: true }>>()
      /** 管理の人が居ない共有のプロジェクトで、自分が管理の人を決められるもの（9.1。T3c）。 */
      const appointable = new Set<string>()
      if (sharedTops.length > 0 || guestCandidateTops.length > 0) {
        const second = await collectFacts(db, {
          principals: [person],
          folderIds: [...sharedTops, ...guestCandidateTops.map((row) => row.id)],
        })
        // ゲストの組織: 自分の所属が、外されていないゲストの組織だけ（両方の組織のメンバーなら足さない）。
        const guestOrgIds = new Set(
          [...second.facts.memberships.values()]
            .filter((m) => m.userId === person.userId && m.role === 'guest' && m.removedAt === null)
            .map((m) => m.orgId),
        )
        const guestTops = guestCandidateTops.filter((row) => guestOrgIds.has(row.orgId)).map((row) => row.id)
        for (const top of [...sharedTops, ...guestTops]) {
          const seen = decideFolder(second.facts, person, top, 'project.read', now)
          if (seen.ok) visible.set(top, seen)
        }
        for (const top of sharedTops) {
          if (decideFolder(second.facts, person, top, 'project.manager.appoint', now).ok) appointable.add(top)
        }
      }
      const mainVisible = sharedTops.some((top) => visible.has(top) || appointable.has(top))
      if (!decision.ok && !mainVisible) return refuse(c, decision)
      const shared = new Set(sharedTops)
      const summary = (
        row: (typeof rows)[number],
        role: ProjectRole | null,
        description: string | null,
        hasGuests: boolean,
      ): ProjectSummary => {
        const isOn = row.sharedAt !== null
        return {
          state: STATE_WORD[!isOn ? 'organize' : row.pausedAt === null ? 'shared' : 'paused'],
          role,
          description,
          memberCount: isOn ? Number(row.memberCount) : 0,
          hasGuests: isOn && hasGuests,
          needsManager: appointable.has(row.id),
        }
      }
      const full = (row: (typeof rows)[number]) => {
        const base = view(row, row.projectId)
        if (row.parentId !== null) return base
        const project = summary(
          row,
          visible.get(row.id)?.projectRole ?? null,
          row.description ?? null,
          Boolean(row.hasGuests),
        )
        return { ...base, project }
      }
      const items: unknown[] = []
      for (const row of rows) {
        if (row.projectId !== null && shared.has(row.projectId)) {
          if (visible.has(row.projectId)) items.push(full(row))
          // メンバーでない組織の管理者: いちばん上の行だけ（名前、状態、人数）。役割と説明は空、中のフォルダは出さない。
          else if (row.id === row.projectId && appointable.has(row.id))
            items.push({ ...view(row, row.projectId), project: summary(row, null, null, false) })
        } else if (decision.ok) items.push(full(row))
      }
      // ゲストとして入っているほかの組織のプロジェクト（T3c）。そのプロジェクトが見えて、同じ組織の行だけ。
      const guestTopOrg = new Map(guestRows.filter((row) => visible.has(row.id)).map((row) => [row.id, row.orgId]))
      for (const row of guestRows) {
        if (row.projectId === null || guestTopOrg.get(row.projectId) !== row.orgId) continue
        items.push({
          ...full(row),
          org: { id: row.orgId, name: row.orgKind === 'personal' ? '' : (row.orgName ?? '') },
        })
      }
      // 配置の切り替え（SPEC_projects v10 の 6章）。答える相手の全部に返す。断る答えには足さない。
      return c.json({ orgId, projectsMode: projectsMode(c.env), items })
    }),
  )

  // ---------------------------------------------------------------------------------------------
  // 作る
  // ---------------------------------------------------------------------------------------------

  /**
   * 作ってよいか（親のプロジェクトの形で選ぶ）。共有のプロジェクトの中なら `project.folder.create`（役割の無い人には、親が
   * 無いのと同じ答え）。ほかは、その組織に `folder.manage`（今と同じ）。通れば、親の形（直下なら null）。
   */
  function decideCreate(
    c: Ctx,
    facts: AccessFacts,
    orgId: string,
    parentId: string | null,
    now: number,
  ): { parentShape: FolderShape | null } | { response: Response } {
    const person = c.get('person')
    const orgDecision = decideOrg(facts, person, orgId, 'folder.manage', now)
    const parent = parentId === null ? undefined : facts.folders.get(parentId)
    const parentShape = parentId !== null && parent?.orgId === orgId ? folderShape(facts, parentId) : null
    if (parentId !== null && parentShape !== null && isShared(parentShape)) {
      const decision = decideFolder(facts, person, parentId, 'project.folder.create', now)
      if (!decision.ok) {
        if (!hidden(decision)) return { response: refuseFolder(c, decision) }
        if (!orgDecision.ok) return { response: refuse(c, orgDecision) }
        throw parentNotFound()
      }
      return { parentShape }
    }
    if (!orgDecision.ok) return { response: refuse(c, orgDecision) }
    return { parentShape }
  }

  folderRoutes.post(
    '/folders',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['orgId', 'name', 'parentId'])
      const name = parseFolderName(body.name)
      const requestedOrgId = body.orgId === undefined ? null : parseIdField(body.orgId, 'orgId')
      const parentId = parseNullableIdField(body.parentId, 'parentId') ?? null

      return idempotent(c, { operation: 'POST /api/folders', payload: body }, async (idem) => {
        const db = c.get('db')
        const person = c.get('person')
        const now = Date.now()
        const orgId = requestedOrgId ?? (await defaultOrgId(c, person))
        const parentIds = parentId === null ? [] : [parentId]
        const { facts, extras } = await collectFacts(
          db,
          { principals: [person], orgIds: [orgId], folderIds: parentIds },
          db
            .select({ id: folderTable.id, parentId: folderTable.parentId })
            .from(folderTable)
            .where(eq(folderTable.orgId, orgId))
            .limit(FOLDERS_MAX_PER_ORG + 1),
        )
        const allowed = decideCreate(c, facts, orgId, parentId, now)
        if ('response' in allowed) return allowed.response
        const all = extras[0]
        if (all.length >= FOLDERS_MAX_PER_ORG) {
          throw new InputError(
            'too_many_folders',
            'This organization has too many folders.',
            'Delete folders you no longer need.',
          )
        }
        const byId = new Map(all.map((f) => [f.id, f]))
        if (parentId !== null) {
          if (!byId.has(parentId)) throw parentNotFound()
          if (ancestors(byId, parentId).length + 1 > FOLDER_MAX_DEPTH) throw tooDeep()
        }
        // 上限 `topFolders`（SPEC_projects 5.4）は、切り替えが `on` の間だけ確かめる。上限が 0 なら、中のフォルダも断る。
        const where = parentId === null ? 'top' : 'inner'
        let room: SQL | undefined
        if (projectsMode(c.env) === 'on') {
          const allowance = await checkLimits(c.env, db, orgId, { topFolder: where }, slot())
          if (!allowance.ok) return limitRefusal(c, allowance)
          room = topFolderRoomSql(orgId, where, allowance.limits)
        }
        const id = crypto.randomUUID()
        const row: FolderRow = { id, orgId, name, parentId, createdAt: now, updatedAt: now }
        // `project_id`（いちばん上の先祖の写し。0022）: いちばん上なら自分、そうでなければ親のもの。
        const answer = view(row, parentId === null ? id : (facts.folders.get(parentId)?.projectId ?? null))
        const writesAllowed = and(
          liveMemberSql(orgId, person.userId),
          sql`(SELECT COUNT(*) FROM folders WHERE org_id = ${orgId}) < ${FOLDERS_MAX_PER_ORG}`,
          parentId === null ? undefined : parentFits(orgId, parentId, null),
          // 判定の後で、親のプロジェクトが共有に替わった・止まった・動いたときは、作らない。
          parentId === null || allowed.parentShape === null ? undefined : sameShapeSql(parentId, allowed.parentShape),
          room,
        )
        const projectId = parentId === null ? sql`${id}` : sql`(SELECT project_id FROM folders WHERE id = ${parentId})`
        const guard = idem.guard()
        const result = await batchAll(db, [
          ...guard,
          db
            .insert(folderTable)
            .select(sql`
          SELECT ${id}, ${orgId}, ${name}, ${parentId}, ${person.userId}, ${now}, ${now}, ${projectId} WHERE ${writesAllowed}
        `)
            .returning({ id: folderTable.id }),
          auditWhenStatement(
            db,
            {
              orgId,
              actor: actorOf(person),
              action: 'folder.create',
              targetType: 'folder',
              targetId: id,
              detail: { parentId },
              now,
            },
            folderTable,
            eq(folderTable.id, id),
          ),
          ...idem.commit(201, answer, { orgId, action: 'folder.manage' }, true),
        ])
        if ((result[guard.length] as { id: string }[]).length === 0) {
          // 検めの後で変わった: してよいかを読み直す → 上限 → ほかは、読み直してもらう。
          const again = await collectFacts(db, { principals: [person], orgIds: [orgId], folderIds: parentIds })
          const still = decideCreate(c, again.facts, orgId, parentId, Date.now())
          if ('response' in still) return still.response
          if (room !== undefined) {
            const hit = await limitProblem(db, orgId, await orgLimits(c.env, db, orgId, slot()), { topFolder: where })
            if (hit) return c.json(hit, API_STATUS.forbidden)
          }
          return folderConflict(c)
        }
        // 答えの `projectId` は、書いた行のもの（親の写しが空だったときも、同じ値）。
        return c.json(answer, 201)
      })
    }),
  )

  // ---------------------------------------------------------------------------------------------
  // 名前を変える・親を変える
  // ---------------------------------------------------------------------------------------------
  folderRoutes.patch(
    '/folders/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['name', 'parentId'])
      const name = body.name === undefined ? undefined : parseFolderName(body.name)
      const parentId = parseNullableIdField(body.parentId, 'parentId')
      if (name === undefined && parentId === undefined) {
        throw new InputError('nothing_to_change', 'There is nothing to change.', 'Send "name", "parentId", or both.')
      }
      // 共有のプロジェクトでの操作: 親を変えるなら動かす操作、名前だけなら名前を替える操作（いちばん上は、どちらも `project.update`）。
      const sharedAction = (folder: FolderRow): ProjectAction =>
        parentId !== undefined && parentId !== folder.parentId ? moveAction(folder) : renameAction(folder)
      const extraIds = typeof parentId === 'string' ? [parentId] : []

      return idempotent(c, { operation: `PATCH /api/folders/${id}`, payload: body }, async (idem) => {
        const db = c.get('db')
        const person = c.get('person')
        const now = Date.now()
        const opened = await openFolder(c, id, now, sharedAction, extraIds)
        if ('response' in opened) return opened.response
        const { folder, shape } = opened
        const reparent = parentId !== undefined && parentId !== folder.parentId
        // 名前も替えるなら、共有のプロジェクトでは、その操作も確かめる（中のフォルダの `project.folder.rename`）。
        if (reparent && name !== undefined && name !== folder.name && isShared(shape)) {
          const renaming = decideFolder(opened.facts, person, id, renameAction(folder), now)
          if (!renaming.ok) return refuseFolder(c, renaming)
        }

        // 境（SPEC_projects 5.3）。行き先の形は、同じ1回で読んだ材料から。
        let destShape: FolderShape | null = null
        if (reparent) {
          if (isShared(shape) && folder.parentId === null) return projectShared(c)
          if (parentId !== null) {
            const dest = opened.facts.folders.get(parentId)
            destShape = dest?.orgId === folder.orgId ? folderShape(opened.facts, parentId) : null
            if (destShape === null) throw parentNotFound()
            if (isShared(destShape) && destShape.projectId !== shape.projectId) {
              // 役割の無い共有のプロジェクトは、無いのと同じ答え。見えるなら、境を越えられない。
              const seen = decideFolder(opened.facts, person, parentId, 'project.read', now)
              if (!seen.ok && hidden(seen)) throw parentNotFound()
              return projectBoundary(c)
            }
          }
          if (isShared(shape) && (parentId === null || destShape?.projectId !== shape.projectId))
            return projectBoundary(c)
        }

        if (reparent && parentId !== null) {
          // 親は、同じ組織のフォルダ。無いものと、ほかの組織のものは、同じ答え。
          const all = await db
            .select({ id: folderTable.id, parentId: folderTable.parentId })
            .from(folderTable)
            .where(eq(folderTable.orgId, folder.orgId))
            .limit(FOLDERS_MAX_PER_ORG + 1)
          const byId = new Map(all.map((f) => [f.id, f]))
          if (!byId.has(parentId)) throw parentNotFound()
          const up = ancestors(byId, parentId)
          if (up.includes(id)) throw cycle()
          const children = new Map<string, string[]>()
          for (const f of all) {
            if (f.parentId !== null) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id])
          }
          if (up.length + heightOf(children, id) > FOLDER_MAX_DEPTH) throw tooDeep()
        }

        // いちばん上へ出すと、プロジェクトが1つ増える（上限 `topFolders`。切り替えが `on` の間だけ）。
        const promote = reparent && parentId === null
        let room: SQL | undefined
        if (promote && projectsMode(c.env) === 'on') {
          const allowance = await checkLimits(c.env, db, folder.orgId, { topFolder: 'top' }, slot())
          if (!allowance.ok) return limitRefusal(c, allowance)
          room = topFolderRoomSql(folder.orgId, 'top', allowance.limits)
        }
        // 整理だけのプロジェクトを、ほかのフォルダの中へ入れると、プロジェクトでなくなる（行を外す。仮）。
        const demote = reparent && parentId !== null && folder.parentId === null

        const nextName = name ?? folder.name
        const nextParent = reparent ? parentId : folder.parentId
        // 変更の文の中でも、もう1度確かめる: 親が同じ組織に今もあり、親をたどっても自分に戻らない。
        // （検めの後で、別の要求が先に動かしていても、輪はできない。）
        const safeParent = reparent && typeof parentId === 'string' ? parentFits(folder.orgId, parentId, id) : undefined
        const still = and(
          eq(folderTable.id, id),
          eq(folderTable.orgId, folder.orgId),
          eq(folderTable.name, folder.name),
          liveMemberSql(folder.orgId, person.userId),
          folder.parentId === null ? isNull(folderTable.parentId) : eq(folderTable.parentId, folder.parentId),
          safeParent,
          // 判定の後で、プロジェクトの形（自分と行き先）が替わったときは、書かない。
          sameShapeSql(id, shape),
          reparent && typeof parentId === 'string' && destShape !== null
            ? sameShapeSql(parentId, destShape)
            : undefined,
          room,
        )
        const nextProjectId = !reparent
          ? shape.projectId
          : parentId === null
            ? id
            : (opened.facts.folders.get(parentId)?.projectId ?? destShape?.projectId ?? null)
        const answer = view({ ...folder, name: nextName, parentId: nextParent, updatedAt: now }, nextProjectId)
        const guard = idem.guard()
        const result = await batchAll(db, [
          ...guard,
          auditWhenStatement(
            db,
            {
              orgId: folder.orgId,
              actor: actorOf(person),
              action: 'folder.update',
              targetType: 'folder',
              targetId: id,
              detail: { renamed: nextName !== folder.name, parentId: nextParent },
              now,
            },
            folderTable,
            still,
          ),
          db
            .update(folderTable)
            .set({ name: nextName, parentId: nextParent, updatedAt: now })
            .where(still)
            .returning({ id: folderTable.id }),
          // 親が変わったら、自分と子孫の `project_id`（いちばん上の先祖の写し。0022）を、動いた後の形に合わせる。
          // いちばん上になったら自分の ID、そうでなければ新しい親のもの。外部キーに消したときの動きが無いので、
          // 古い値が残ると、もとのいちばん上のフォルダが消せなくなる。上の文が効かなかったとき（検めの後で
          // 変わった）も、今の親から数え直すだけなので、正しいまま。切り替えが `off` の間も同じ（成功の条件 4）。
          ...(reparent ? [reprojectStatement(db, folder.orgId, id)] : []),
          ...(demote ? detachProjectStatements(db, id) : []),
          ...idem.commit(200, answer, { orgId: folder.orgId, action: 'folder.manage' }, true),
        ])
        const updated = result[guard.length + 1] as { id: string }[]
        if (updated.length === 0) {
          // 検めの後で、消された・親が消された・輪になる形に変わった・プロジェクトの形が替わった・上限に当たった。
          const current = await openFolder(c, id, Date.now(), sharedAction, extraIds)
          if ('response' in current) return current.response
          if (room !== undefined) {
            const limits = await orgLimits(c.env, db, folder.orgId, slot())
            const hit = await limitProblem(db, folder.orgId, limits, { topFolder: 'top' })
            if (hit) return c.json(hit, API_STATUS.forbidden)
          }
          return folderConflict(c)
        }
        return c.json(answer)
      })
    }),
  )

  // ---------------------------------------------------------------------------------------------
  // 消す
  // ---------------------------------------------------------------------------------------------
  folderRoutes.delete(
    '/folders/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      return idempotent(c, { operation: `DELETE /api/folders/${id}`, payload: null }, async (idem) => {
        const db = c.get('db')
        const person = c.get('person')
        const now = Date.now()
        const opened = await openFolder(c, id, now, deleteAction)
        if ('response' in opened) return opened.response
        const { folder, shape } = opened
        const hasChildren = sql`EXISTS (SELECT 1 FROM "folders" child WHERE child."parent_id" = ${id})`
        const empty = and(
          eq(folderTable.id, id),
          liveMemberSql(folder.orgId, person.userId),
          sql`NOT ${hasChildren}`,
          // 判定の後で、プロジェクトの形が替わったときは、消さない。
          sameShapeSql(id, shape),
          folder.parentId === null ? isNull(folderTable.parentId) : eq(folderTable.parentId, folder.parentId),
        )
        // 中の項目の行き先（SPEC_projects 5.3）: 中のフォルダなら1つ上のフォルダ（共有のプロジェクトは、いつも。整理だけは
        // 切り替えが `on` のときだけ）。プロジェクトそのもの・`off` の間の整理だけは、組織の直下（今と同じ）。
        const toParent = folder.parentId !== null && (isShared(shape) || projectsMode(c.env) === 'on')
        const destination = toParent ? folder.parentId : null
        const answer = { id, deleted: true }
        const guard = idem.guard()
        const results = await batchAll(db, [
          ...guard,
          auditWhenStatement(
            db,
            {
              orgId: folder.orgId,
              actor: actorOf(person),
              action: 'folder.delete',
              targetType: 'folder',
              targetId: id,
              now,
            },
            folderTable,
            empty,
          ),
          // 中の文書・ボードを動かす（番号を進める）。子のフォルダがあるときは、動かさない。
          db
            .update(artifacts)
            .set({ folderId: destination, metaRev: sql`${artifacts.metaRev} + 1` })
            .where(and(eq(artifacts.folderId, id), sql`EXISTS (SELECT 1 FROM "folders" WHERE ${empty})`)),
          db.delete(folderTable).where(empty).returning({ id: folderTable.id }),
          ...idem.commit(200, answer, { orgId: folder.orgId, action: 'folder.manage' }, true),
        ])
        const deleted = results[guard.length + 2] as { id: string }[]
        if (deleted.length === 0) {
          const current = await openFolder(c, id, Date.now(), deleteAction)
          if ('response' in current) return current.response
          const [children] = await db.select({ n: count() }).from(folderTable).where(eq(folderTable.parentId, id))
          if ((children?.n ?? 0) > 0) {
            return c.json(
              apiError(
                'folder_not_empty',
                'This folder still contains folders.',
                'Move or delete the folders inside it first.',
              ),
              API_STATUS.conflict,
            )
          }
          // 判定の後で、もう消されていた・動かされた・形が替わった。
          return folderConflict(c)
        }
        return c.json(answer)
      })
    }),
  )

  return folderRoutes
}

// 表の `folders`（db/schema.ts）と名前が重なるので、中では別の名前で持ち、外へは `folders` として出す。
const folderRoutes = createFolderRoutes()
export { folderRoutes as folders }
