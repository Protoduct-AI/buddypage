// 一覧の API（T1-5a。SPEC 6.3）: 一覧と検索、作る、読む、題とフォルダを直す、ごみ箱へ、戻す、完全に消す、
// 複製、スター。
//
// 元にしたもの: Glance の packages/api/src/routes/sites.ts と routes/stars.ts（MIT。NOTICE の 1.1）の、
// 経路の分け方と「権限の判定を先に、1回の問い合わせで」の作り。表・権限・道の名前は、作り直した。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/artifacts                 一覧と検索（権限のあるものだけ）
//   POST   /api/artifacts                 作る
//   GET    /api/artifacts/:id             1つを読む
//   PATCH  /api/artifacts/:id             題とフォルダを直す（オーナーだけ。`metaRev` を照合）
//   DELETE /api/artifacts/:id             ごみ箱へ
//   POST   /api/artifacts/:id/duplicate   複製（元を記録）
//   POST   /api/artifacts/:id/restore     ごみ箱から戻す
//   PUT    /api/artifacts/:id/star        スターを付ける（自分だけの印。SPEC_projects v03 T1）
//   DELETE /api/artifacts/:id/star        スターを外す
//   PUT    /api/artifacts/:id/pin         前の名前（`/star` と同じ動き。答えは `{ id, pinned }`。次の版まで残す）
//   DELETE /api/artifacts/:id/pin         前の名前
//   PUT    /api/artifacts/:id/opened      開いた印（左のメニューの「最近使ったもの」。人だけ）
//   PUT    /api/artifacts/:id/page-width  文書のページの幅（本文を直せる人。T2b-13）
//   GET    /api/trash                     ごみ箱の一覧
//   DELETE /api/trash/:id                 完全に消す（人だけ）
//
// 決まり:
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - **権限は、どの経路も authz の関数で決める。** 断るときは `denyResponse`。「無い」と「権限が無い」は、
//   状態コードも本文も同じ（404）。
// - 書き換えは、頻度の制限（`RL_WRITE`）→ 冪等キー → 権限 → 検め → 変更、の順。
// - 変更と監査の記録は、同じ batch（1つの取引）。番号の照合つきの変更は、記録を同じ条件で先に入れる（lib/audit.ts）。
// - 部屋への知らせ（room/notify.ts）は、変更が入った後に呼ぶ。知らせの失敗では、変更を取り消さない
//   （部屋は、30秒ごとに権限を聞き直す。SPEC 6.2「知らせが欠けたとき」）。
// - 時刻は、表では整数のミリ秒、答えでは ISO 8601 の文字。

import { sharingHeldResponse, sharingHoldOf } from '../lib/moderation'
import { API_STATUS, apiError, isPageWidth } from '@app/shared'
import { type SQL, and, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import {
  type AccessDecision,
  type AccessFacts,
  authorize,
  authorizeWith,
  authorizeOrg,
  collectFacts,
  decideArtifact,
  decideOrg,
  denyResponse,
  type FolderDecision,
  flagOn,
  folderDenyResponse,
  orgFlagOnSql,
  orgSettingsColumns,
  ownedTrashWhere,
  visibleArtifacts,
} from '../authz'
import { type ActorColumns, actorOf } from '../db/actor'
import {
  type FolderShape,
  entryDecision,
  entryGuardSql,
  folderShape,
  isHiddenDecision,
  needsEntryApproval,
  sameShapeSql,
} from '../lib/projects'
import { placementProjectOf } from '../lib/agent-folder'
import { type SnapshotResult, requestSnapshot } from '../room/snapshot'
import { liveMemberSql } from '../db/members'
import { defaultOrgFor } from '../db/my-orgs'
import {
  type Artifact as StoredArtifact,
  artifacts,
  attachments,
  folders,
  legacyKind,
  orgMembers,
  orgs,
  versions,
} from '../db/schema'
import {
  InputError,
  decodeCursor,
  invalid,
  isId,
  notFound,
  onlyFields,
  parseChoice,
  parseIdField,
  parseCreatableKind,
  parseKind,
  parseLimit,
  parseMetaRev,
  parseNullableIdField,
  parseSearch,
  parseTitle,
  parseUpdatedAfter,
  readJsonObject,
} from '../lib/artifact-input'
import {
  LIST_FILTERS,
  isStarredFilter,
  type ListSort,
  artifactRowStatement,
  creatorFields,
  listArtifacts,
  listTrash,
  toArtifactView,
} from '../lib/artifact-list'
import { type AuditDetail, auditWhenStatement } from '../lib/audit'
import { recordOpenStatements } from '../lib/recent-opens'
import { batchAll } from '../lib/d1'
import { starStatements } from '../lib/stars'
import { idempotent } from '../lib/idempotency'
import { lastEditorColumns } from '../lib/last-editor'
import {
  PURGE_NOTICE,
  PURGE_ON_REQUEST_CALLS,
  expediteStatement,
  purgeArtifact,
  purgeAtOf,
  requestPurgeWhere,
  restorableTrashSql,
} from '../lib/trash'
import {
  artifactRoomSql,
  checkLimits,
  copiedAttachmentsRoomSql,
  type LimitCheck,
  limitProblem,
  type OrgLimits,
} from '../lib/limits'
import { writeLimit } from '../lib/write-limit'
import { notifyRoom } from '../room/notify'
import type { AppEnv, Person } from '../types'

/** 経路が外に頼るもの。テストが、部屋への知らせと時計を差し替えられるように、引数にしてある。 */
export interface ArtifactRouteDeps {
  notifyRoom: typeof notifyRoom
  /** 複製の前に、元の部屋に今の中身を版として写させる（直し L。SPEC v04 10.2a の1）。 */
  requestSnapshot: typeof requestSnapshot
  now: () => number
}

/** 本体が使うもの（部屋への知らせは、room/notify.ts の呼び出し口そのもの）。 */
export const ARTIFACT_ROUTE_DEPS: ArtifactRouteDeps = { notifyRoom, requestSnapshot, now: () => Date.now() }

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

/** 断る。401・403・404 の使い分けと本文は、authz が決める。 */
export function refuse(c: Ctx, decision: AccessDecision) {
  if (decision.ok) throw new Error('refuse: the decision allows this')
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

/** 上限で断る（TC-4。403 `limit_reached` か、上限が読めないときの 503）。 */
export function limitRefusal(c: Ctx, check: Extract<LimitCheck, { ok: false }>) {
  return c.json(check.body, check.status)
}

/** 入力が合わないとき（`InputError`）を、422 の答えに直す。 */
export const guarded =
  (handler: (c: Ctx) => Promise<Response>) =>
  async (c: Ctx): Promise<Response> => {
    try {
      return await handler(c)
    } catch (err) {
      if (err instanceof InputError) return invalid(c, err)
      throw err
    }
  }

/**
 * 組織を言わない要求の、既定の組織を決める（`db/my-orgs.ts` の `defaultOrgFor`: セルフホスト → 自分の組織 → 所属が1つならそこ）。
 * 決められなければ、断る（422）。**ここは権限の判定ではない**（決めた組織に対して、authz が判定する）。
 */
export async function defaultOrgId(c: Ctx, person: Person): Promise<string> {
  return defaultOrgIdIn(c.get('db'), person)
}

/** `defaultOrgId` の中身（経路の外からも使う: doc_create。T2a-4）。決め方は `db/my-orgs.ts` の `defaultOrgFor`（TK-1b で1つにした）。 */
export async function defaultOrgIdIn(db: DrizzleD1Database, person: Pick<Person, 'userId'>): Promise<string> {
  const chosen = await defaultOrgFor(db, person.userId)
  if (chosen === null) {
    throw new InputError('org_required', 'Say which organization this belongs to.', 'Send "orgId".')
  }
  return chosen
}

/** Match the authorized organization and folder again at the point of creation. */
export function insertArtifactStatement(
  db: DrizzleD1Database,
  entry: Pick<
    StoredArtifact,
    'id' | 'orgId' | 'ownerId' | 'kind' | 'title' | 'folderId' | 'createdAt' | 'updatedAt'
  > & {
    /** 作った主体（T2a-11。一覧の「最後に直した人」の始まり。作った時刻で入る）。 */
    createdBy: ActorColumns
    /** ページの幅（T2b-13。複製は元の幅を写す。無ければ空＝ふつう）。 */
    pageWidth?: StoredArtifact['pageWidth']
    /** 組織の上限（TC-4。`lib/limits` の `checkLimits` で読んだもの）。数えて足すのは、この文の中で。 */
    limits: OrgLimits
    /**
     * 判定したときの、置くフォルダのプロジェクトの形（`entryDecision` の `shape`。SPEC_projects 5.3）。無ければ、置くフォルダが
     * 整理だけのときだけ作る（共有のプロジェクトへの入りを判定していない道から、入らない）。
     */
    folderShape?: FolderShape | null
  },
  copy?: { fromId: string; version: number | null; allowed: SQL },
) {
  const { id, orgId, ownerId, kind, title, folderId, createdAt, updatedAt } = entry
  const editor = lastEditorColumns(entry.createdBy, createdAt)
  const folderIsValid =
    folderId === null
      ? undefined
      : sql`EXISTS (
    SELECT 1 FROM "folders" f WHERE f."id" = ${folderId} AND f."org_id" = ${orgId}
  )`
  // 列は名前つきで、表の定義と同じ順に並べる（fix 6）。Drizzle は、名前と順が表と合わないと組み立てで断る
  // （前の書き方は、生の SQL の位置だけで列を合わせていて、列を足すと黙ってずれた）。1行だけ選ぶため、組織の行から読む。
  return db
    .insert(artifacts)
    .select(
      db
        .select({
          id: sql<string>`${id}`.as('id'),
          orgId: sql<string>`${orgId}`.as('org_id'),
          ownerId: sql<string>`${ownerId}`.as('owner_id'),
          // 古い列（TC-1）。読まない。sheet・slides は 'page'。正は `kind`（列 kind_v2。この並びのいちばん後ろ）。
          kindLegacy: sql<StoredArtifact['kindLegacy']>`${legacyKind(kind)}`.as('kind'),
          title: sql<string>`${title}`.as('title'),
          folderId: sql<string | null>`${folderId}`.as('folder_id'),
          metaRev: sql<number>`0`.as('meta_rev'),
          currentVersion: sql<number>`${copy?.version == null ? 0 : 1}`.as('current_version'),
          copiedFromArtifactId: sql<string | null>`${copy?.fromId ?? null}`.as('copied_from_artifact_id'),
          copiedFromVersion: sql<number | null>`${copy?.version ?? null}`.as('copied_from_version'),
          createdAt: sql<number>`${createdAt}`.as('created_at'),
          updatedAt: sql<number>`${updatedAt}`.as('updated_at'),
          deletedAt: sql<null>`NULL`.as('deleted_at'),
          deletedBy: sql<null>`NULL`.as('deleted_by'),
          purgeProgress: sql<null>`NULL`.as('purge_progress'),
          lastEditedAt: sql<number | null>`${editor?.lastEditedAt ?? null}`.as('last_edited_at'),
          lastEditorVia: sql<StoredArtifact['lastEditorVia']>`${editor?.lastEditorVia ?? null}`.as('last_editor_via'),
          lastEditorUserId: sql<string | null>`${editor?.lastEditorUserId ?? null}`.as('last_editor_user_id'),
          lastEditorCredentialId: sql<string | null>`${editor?.lastEditorCredentialId ?? null}`.as(
            'last_editor_credential_id',
          ),
          lastEditorRequestedBy: sql<string | null>`${editor?.lastEditorRequestedBy ?? null}`.as(
            'last_editor_requested_by',
          ),
          kind: sql<StoredArtifact['kind']>`${kind}`.as('kind_v2'),
          pageWidth: sql<StoredArtifact['pageWidth']>`${entry.pageWidth ?? null}`.as('page_width'),
        })
        .from(orgs)
        .where(
          and(
            eq(orgs.id, orgId),
            liveMemberSql(orgId, ownerId),
            folderIsValid,
            entryGuardSql(folderId, entry.folderShape),
            copy?.allowed,
            // ページの種類を、組織の管理者が切っていたら、作らない・写さない（TC-3。作る道は全部ここを通る）。
            kind === 'page' ? orgFlagOnSql(orgId, 'pages') : undefined,
            // 上限（TC-4）: 種類を作れる、数が上限より少ない。複製は、写す添付が置く先の組織に収まる。
            artifactRoomSql(orgId, kind, entry.limits),
            copy?.version == null
              ? undefined
              : copiedAttachmentsRoomSql(orgId, copy.fromId, copy.version, entry.limits),
          ),
        ),
    )
    .returning({ id: artifacts.id })
}

/**
 * ページを、この組織で新しく作れるか（TC-3。管理者の設定）。作る道（画面・道具・複製）が、書く前の理由づけに使う。
 * 書く文の条件（`insertArtifactStatement`）にも、同じ決まりがある。
 */
export async function pagesAllowedIn(db: DrizzleD1Database, orgId: string): Promise<boolean> {
  const [row] = await db.select({ on: orgSettingsColumns.pagesEnabled }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
  return flagOn(row?.on)
}

/** ページを切ってある組織で、ページを作ろうとした（TC-3）。 */
export const pagesOffError = () =>
  new InputError(
    'pages_off',
    'An administrator has turned off pages for this organization.',
    'Make a document instead, or ask an administrator to turn pages on.',
    403,
  )

/** 元の「今の版」の番号（直し L。部屋が「変わっていない」と答えた後に読み直す）。 */
function currentVersionStmt(db: DrizzleD1Database, artifactId: string) {
  return db
    .select({ versionNo: versions.versionNo })
    .from(versions)
    .innerJoin(artifacts, and(eq(artifacts.id, versions.artifactId), eq(artifacts.currentVersion, versions.versionNo)))
    .where(eq(versions.artifactId, artifactId))
    .limit(1)
}

/** 複製の前の写しに失敗したときの答え（直し L）。中身の無い写しは作らない。 */
function duplicateSnapshotFailed(c: Context<AppEnv>, result: Extract<SnapshotResult, { ok: false }>) {
  if (result.detail === 'artifact_gone') return notFound(c)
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
  return c.json(
    apiError(
      'copy_unavailable',
      'The current content could not be saved before copying, so nothing was copied.',
      'Try again in a moment.',
    ),
    API_STATUS.unavailable,
  )
}

export function createArtifactRoutes(deps: ArtifactRouteDeps = ARTIFACT_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  /** 部屋に知らせる。失敗しても、変更は取り消さない。 */
  const tellRoom = async (c: Ctx, artifactId: string, notice: Parameters<typeof notifyRoom>[2]) => {
    try {
      await deps.notifyRoom(c.env, artifactId, notice)
    } catch (err) {
      console.error('room notice failed:', err instanceof Error ? err.name : typeof err)
    }
  }

  // 書き換えの経路には、1つずつ、頻度の制限（`writeLimit`）を付けてある。

  // -------------------------------------------------------------------------------------------
  // 一覧と検索
  // -------------------------------------------------------------------------------------------
  app.get(
    '/artifacts',
    guarded(async (c) => {
      const filter = parseChoice(c.req.query('filter'), 'filter', LIST_FILTERS, 'all')
      const chosenSort = parseChoice(c.req.query('sort'), 'sort', ['updated', 'created', 'title'] as const, 'updated')
      // スターの一覧は、並びを言わなければ、新しくスターを付けた順。前の名前 `pinned` は、続きの印のために並びの名前も前のまま。
      // 最近使ったものは、並びを言わなければ、新しく開いた順。
      const unsorted = c.req.query('sort') === undefined
      const sort: ListSort =
        isStarredFilter(filter) && unsorted
          ? filter === 'pinned'
            ? 'pinned'
            : 'starred'
          : filter === 'recent' && unsorted
            ? 'opened'
            : chosenSort
      const kind = c.req.query('kind') === undefined ? null : parseKind(c.req.query('kind'))
      const folder = c.req.query('folderId')
      const org = c.req.query('orgId')
      const guestOrgs = parseChoice(c.req.query('guestOrgs'), 'guestOrgs', ['0', '1'] as const, '0') === '1'
      const project = c.req.query('projectId')
      const page = await listArtifacts(
        c.get('db'),
        c.get('person'),
        {
          filter,
          sort,
          q: parseSearch(c.req.query('q')),
          kind,
          folderId: folder === undefined ? null : folder === 'none' ? 'none' : parseIdField(folder, 'folderId'),
          // プロジェクトの全部の段（T3c）。自分に見えるプロジェクトの、開ける項目だけ。
          projectId: project === undefined ? null : parseIdField(project, 'projectId'),
          orgId: org === undefined ? null : parseIdField(org, 'orgId'),
          guestOrgs,
          withOrg: true,
          withPreview: true,
          withProject: true,
          updatedAfter: parseUpdatedAfter(c.req.query('updatedAfter')),
          limit: parseLimit(c.req.query('limit')),
          cursor: decodeCursor(c.req.query('cursor'), sort),
        },
        deps.now(),
        c.env.PUBLIC_ORIGIN,
      )
      return c.json(page)
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 作る
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['kind', 'title', 'orgId', 'folderId'])
      const kind = parseCreatableKind(body.kind)
      const title = body.title === undefined ? '' : parseTitle(body.title)
      const requestedOrgId = body.orgId === undefined ? null : parseIdField(body.orgId, 'orgId')
      const folderId = parseNullableIdField(body.folderId, 'folderId') ?? null

      return idempotent(
        c,
        { operation: 'POST /api/artifacts', payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const orgId = requestedOrgId ?? (await defaultOrgId(c, person))
          // 権限の判定と、フォルダの確かめを、同じ1回で読む。
          const { facts, extras } = await collectFacts(
            db,
            { principals: [person], orgIds: [orgId], folderIds: folderId === null ? [] : [folderId] },
            db
              .select({ id: folders.id, orgId: folders.orgId })
              .from(folders)
              .where(eq(folders.id, folderId ?? ''))
              .limit(1),
          )
          const decision = decideOrg(facts, person, orgId, 'artifact.create', now)
          if (!decision.ok) return refuse(c, decision)
          if (folderId !== null && extras[0][0]?.orgId !== orgId) throw folderNotFound()
          // 共有のプロジェクトの中に作るなら、そのプロジェクトの決まり（SPEC_projects 5.3、7章）。
          const { entry, placementProjectId } = await placedEntryDecision(
            db,
            c.env,
            facts,
            person,
            orgId,
            folderId,
            null,
            now,
          )
          if (entry && !entry.decision.ok) return refuseEntry(c, entry.decision)
          const allowance = await checkLimits(c.env, db, orgId, { artifact: kind })
          if (!allowance.ok) return limitRefusal(c, allowance)

          const id = crypto.randomUUID()
          const answer = toArtifactView(
            {
              id,
              orgId,
              ownerId: person.userId,
              kind,
              title,
              pageWidth: null,
              metaRev: 0,
              currentVersion: 0,
              copiedFromArtifactId: null,
              copiedFromVersion: null,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
              visibleFolderId: folderId,
              starredAt: null,
              sharing: 'private',
              ownerName: null,
              ownerAvatarUrl: null,
              ...creatorFields(person, now),
            },
            'owner',
            c.env.PUBLIC_ORIGIN,
          )
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            insertArtifactStatement(db, {
              id,
              orgId,
              ownerId: person.userId,
              kind,
              title,
              folderId,
              createdAt: now,
              updatedAt: now,
              createdBy: actorOf(person),
              limits: allowance.limits,
              folderShape: entry?.shape ?? null,
            }),
            auditWhenStatement(
              db,
              {
                orgId,
                actor: actorOf(person),
                action: 'artifact.create',
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                detail: { kind },
                now,
              },
              artifacts,
              eq(artifacts.id, id),
            ),
            ...idem.commit(201, answer, { artifactId: id, action: 'meta.rename' }, true),
          ])
          if ((results[guard.length] as { id: string }[]).length === 0) {
            const stillAllowed = await authorizeOrg(db, person, orgId, 'artifact.create', deps.now())
            if (!stillAllowed.ok) return refuse(c, stillAllowed)
            // 同時に作った分で、上限に当たった（TC-4。数えて足すのは書く文の中なので、越えない）。
            const hit = await limitProblem(db, orgId, allowance.limits, { artifact: kind })
            if (hit) return c.json(hit, API_STATUS.forbidden)
            // 判定の後で、置くフォルダのプロジェクトが共有に替わった・止まった。
            const again = await entryRecheck(db, person, folderId, null, placementProjectId)
            if (again) return refuseEntry(c, again)
            throw folderNotFound()
          }
          return c.json(answer, 201)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // ごみ箱の一覧（`/artifacts/:id` より前に置く必要は無いが、読みやすいのでここに）
  // -------------------------------------------------------------------------------------------
  app.get(
    '/trash',
    guarded(async (c) => {
      const org = c.req.query('orgId')
      const page = await listTrash(
        c.get('db'),
        c.get('person'),
        {
          limit: parseLimit(c.req.query('limit')),
          cursor: decodeCursor(c.req.query('cursor'), 'deleted'),
          // 今の組織（TK-1b）。ゲストとしてだけ居る組織の自分のもの（役割を下げられる前に作ったもの）も一緒に出す。
          orgId: org === undefined ? null : parseIdField(org, 'orgId'),
        },
        deps.now(),
      )
      return c.json(page)
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 完全に消す（持ち主が、ごみ箱の中のものを。人だけ）
  // -------------------------------------------------------------------------------------------
  app.delete(
    '/trash/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      return idempotent(
        c,
        { operation: `DELETE /api/trash/${id}`, payload: null },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const { facts } = await collectFacts(db, { principals: [person], artifactIds: [id] })
          const decision = decideArtifact(facts, person, id, 'artifact.purge', now)
          if (!decision.ok) return refuse(c, decision)
          const orgId = facts.artifacts.get(id)?.orgId
          if (orgId === undefined) return notFound(c)

          // 1. もう戻せない印を付ける（戻す操作とは、どちらかだけが通る）。頼んだ人を、監査の記録に残す。
          const answer = { id, accepted: true }
          const mine = and(requestPurgeWhere(id, person.userId), ownedTrashWhere(person, now))
          const guard = idem.guard()
          const markResults = await batchAll(db, [
            ...guard,
            auditWhenStatement(
              db,
              {
                orgId,
                actor: actorOf(person),
                action: 'artifact.purge',
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                detail: { stage: 'requested', reason: 'owner' },
                now,
              },
              artifacts,
              mine,
            ),
            expediteStatement(db, mine),
            ...idem.commit(202, answer, { orgId, action: 'org.read' }, true),
          ])
          const marked = markResults[guard.length + 1] as { id: string }[]
          if (marked.length === 0) return notFound(c) // 判定の後で、戻された
          // 2. 部屋・R2・D1 の順で消す。途中で失敗したら、次の定期実行が続きをする。
          try {
            await purgeArtifact(
              {
                db,
                bucket: c.env.FILES,
                notifyPurged: (artifactId) => deps.notifyRoom(c.env, artifactId, PURGE_NOTICE),
                now,
              },
              { id, orgId },
              actorOf(person),
              'owner',
              // 要求の中で使ってよい数まで。消し切れなければ、続きの位置を記録し、定期実行が続ける（fix 58）。
              { maxCalls: PURGE_ON_REQUEST_CALLS },
            )
          } catch (err) {
            console.error('purge on request did not finish:', err instanceof Error ? err.name : typeof err)
          }
          return c.json(answer, 202)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 1つを読む
  // -------------------------------------------------------------------------------------------
  app.get('/artifacts/:id', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    // 判定と中身の読みを、同じ1回の問い合わせにする。判定が通るまで、中身は外に出さない。
    const { facts, extras } = await collectFacts(
      db,
      { principals: [person], artifactIds: [id] },
      artifactRowStatement(db, person, id, now),
    )
    const decision = decideArtifact(facts, person, id, 'artifact.read', now)
    if (!decision.ok) return refuse(c, decision)
    const row = extras[0][0]
    if (!row || decision.role === null) return notFound(c)
    return c.json(toArtifactView(row, decision.role, c.env.PUBLIC_ORIGIN))
  })

  // -------------------------------------------------------------------------------------------
  // 題とフォルダを直す（オーナーだけ。`metaRev` を照合）
  // -------------------------------------------------------------------------------------------
  app.patch(
    '/artifacts/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['metaRev', 'title', 'folderId'])
      const expected = parseMetaRev(body.metaRev)
      const title = body.title === undefined ? undefined : parseTitle(body.title)
      const folderId = parseNullableIdField(body.folderId, 'folderId')
      if (title === undefined && folderId === undefined) {
        throw new InputError('nothing_to_change', 'There is nothing to change.', 'Send "title", "folderId", or both.')
      }

      return idempotent(
        c,
        { operation: `PATCH /api/artifacts/${id}`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const { facts, extras } = await collectFacts(
            db,
            { principals: [person], artifactIds: [id], folderIds: typeof folderId === 'string' ? [folderId] : [] },
            artifactRowStatement(db, person, id, now),
            db
              .select({ folderId: folders.id, folderOrgId: folders.orgId })
              .from(folders)
              .where(eq(folders.id, folderId ?? ''))
              .limit(1),
          )
          // 題は `meta.rename`、フォルダは `meta.move`。両方を変えるなら、両方が通ること。
          for (const action of [
            ...(title === undefined ? [] : (['meta.rename'] as const)),
            ...(folderId === undefined ? [] : (['meta.move'] as const)),
          ]) {
            const decision = decideArtifact(facts, person, id, action, now)
            if (!decision.ok) return refuse(c, decision)
          }
          const row = extras[0][0]
          if (!row) return notFound(c)
          // 移す先のフォルダは、同じ組織のもの。無いものと、ほかの組織のものは、同じ答え。
          if (typeof folderId === 'string' && extras[1][0]?.folderOrgId !== row.orgId) throw folderNotFound()
          if (row.metaRev !== expected) return metaRevConflict(c, row.metaRev)

          // 持ち主は、その組織のメンバーなので、`visibleFolderId` は、今のフォルダそのもの。
          const renamed = title !== undefined && title !== row.title
          const moved = folderId !== undefined && folderId !== row.visibleFolderId
          // 共有のプロジェクトへ移すなら、行き先のプロジェクトの決まり（SPEC_projects 5.3 の「項目の出し入れ」）。出る側の
          // プロジェクトの決まりは通さない（止まっている間も出せる）。同じプロジェクトの中で動かすのは、今と同じ。
          const fromProjectId =
            row.visibleFolderId === null ? null : (folderShape(facts, row.visibleFolderId)?.projectId ?? null)
          const destination = moved && typeof folderId === 'string' ? folderShape(facts, folderId) : null
          // エージェントの置き場のプロジェクトへは、承認なしで入れられる（T6）。ほかの共有のプロジェクトへは、403
          // `approval_required`（MCP の `move_artifact` が、それを受けて人の承認を頼む）。
          let placementProjectId: string | null = null
          if (moved) {
            const placed = await placedEntryDecision(
              db,
              c.env,
              facts,
              person,
              row.orgId,
              folderId ?? null,
              fromProjectId,
              now,
            )
            placementProjectId = placed.placementProjectId
            if (placed.entry && !placed.entry.decision.ok) return refuseEntry(c, placed.entry.decision)
          }
          // 送られた値が今と同じなら、何も変えない（番号も進めない）。
          const access = { artifactId: id, action: 'meta.rename' } as const
          if (!renamed && !moved) {
            const answer = toArtifactView(row, 'owner', c.env.PUBLIC_ORIGIN)
            await batchAll(db, [...idem.guard(), ...idem.commit(200, answer, access)])
            return c.json(answer)
          }
          const set = {
            ...(renamed ? { title } : {}),
            ...(moved ? { folderId } : {}),
            metaRev: sql`${artifacts.metaRev} + 1`,
            updatedAt: now,
          }
          // 条件は、記録の文と変更の文で同じ（番号が合い、ごみ箱の外で、移す先のフォルダが今もある）。
          const folderStillThere =
            moved && typeof folderId === 'string'
              ? sql`EXISTS (SELECT 1 FROM "folders" f WHERE f."id" = ${folderId} AND f."org_id" = "artifacts"."org_id")`
              : sql`1 = 1`
          const unchanged = and(
            eq(artifacts.id, id),
            eq(artifacts.metaRev, expected),
            visibleArtifacts(person, now, 'meta.rename').where,
            folderStillThere,
            // 判定の後で、行き先のプロジェクトが共有に替わった・止まった・動いたときは、移さない。
            moved && typeof folderId === 'string' && destination !== null
              ? sameShapeSql(folderId, destination)
              : undefined,
          )
          // 承認つきの移動（approvals.ts の `artifact.move` の実行）は、共有と同じく、監査の「だれが」を頼んだ
          // エージェントにし、detail に承認の ID と承認した人を入れる（shares.ts の `share.onBehalf`。HTTP からは付かない）。
          const onBehalf = c.get('share.onBehalf')
          if (onBehalf !== undefined && onBehalf.approvedBy !== person.userId) {
            throw new Error('share.onBehalf does not match the signed-in person')
          }
          const actor = onBehalf?.actor ?? actorOf(person)
          const approvalMark: AuditDetail =
            onBehalf === undefined ? {} : { approvalId: onBehalf.approvalId, approvedBy: onBehalf.approvedBy }
          const audit = (action: 'artifact.rename' | 'artifact.move') =>
            auditWhenStatement(
              db,
              {
                orgId: row.orgId,
                actor,
                action,
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                detail:
                  action === 'artifact.move'
                    ? { metaRev: expected + 1, toFolderId: folderId ?? null, ...approvalMark }
                    : { metaRev: expected + 1, ...approvalMark },
                now,
              },
              artifacts,
              unchanged,
            )
          const metaRev = expected + 1
          const nextTitle = renamed ? title : row.title
          const view = toArtifactView(
            {
              ...row,
              title: nextTitle,
              visibleFolderId: moved ? folderId : row.visibleFolderId,
              metaRev,
              updatedAt: now,
            },
            'owner',
            c.env.PUBLIC_ORIGIN,
          )
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            ...(renamed ? [audit('artifact.rename')] : []),
            ...(moved ? [audit('artifact.move')] : []),
            db.update(artifacts).set(set).where(unchanged).returning({ metaRev: artifacts.metaRev }),
            ...idem.commit(200, view, access, true),
          ])
          const updated = results[guard.length + Number(renamed) + Number(moved)] as { metaRev: number }[]
          if (updated.length === 0) {
            // 読んでから書くまでの間に、番号が進んだ・ごみ箱に入った・フォルダが消えた。今の番号を読み直して返す。
            const stillAllowed = await authorize(db, person, id, 'meta.rename', deps.now())
            if (!stillAllowed.ok) return refuse(c, stillAllowed)
            const [current] = await db
              .select({ metaRev: artifacts.metaRev, deletedAt: artifacts.deletedAt, ownerId: artifacts.ownerId })
              .from(artifacts)
              .where(eq(artifacts.id, id))
              .limit(1)
            if (!current || current.deletedAt !== null || current.ownerId !== person.userId) return notFound(c)
            if (current.metaRev !== expected) return metaRevConflict(c, current.metaRev)
            const again = moved
              ? await entryRecheck(db, person, folderId ?? null, fromProjectId, placementProjectId)
              : null
            if (again) return refuseEntry(c, again)
            throw folderNotFound()
          }
          if (renamed) await tellRoom(c, id, { kind: 'title-changed', title: nextTitle, metaRev })
          return c.json(view)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // ごみ箱へ
  // -------------------------------------------------------------------------------------------
  app.delete(
    '/artifacts/:id',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      return idempotent(
        c,
        { operation: `DELETE /api/artifacts/${id}`, payload: null },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const { facts } = await collectFacts(db, { principals: [person], artifactIds: [id] })
          const decision = decideArtifact(facts, person, id, 'artifact.trash', now)
          if (!decision.ok) return refuse(c, decision)
          const orgId = facts.artifacts.get(id)?.orgId
          if (orgId === undefined) return notFound(c)

          const live = and(eq(artifacts.id, id), visibleArtifacts(person, now, 'artifact.trash').where)
          const answer = { id, deletedAt: iso(now), purgeAt: iso(purgeAtOf(now)) }
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            auditWhenStatement(
              db,
              {
                orgId,
                actor: actorOf(person),
                action: 'artifact.trash',
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                now,
              },
              artifacts,
              live,
            ),
            db
              .update(artifacts)
              .set({ deletedAt: now, deletedBy: person.userId })
              .where(live)
              .returning({ id: artifacts.id }),
            ...idem.commit(200, answer, { artifactId: id, action: 'trash-or-restore' }, true),
          ])
          const trashed = results[guard.length + 1] as { id: string }[]
          if (trashed.length === 0) return notFound(c) // 判定の後で、もう入っていた
          await tellRoom(c, id, { kind: 'trashed' })
          return c.json(answer)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // ごみ箱から戻す
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts/:id/restore',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c, { optional: true })
      onlyFields(body, [])
      return idempotent(
        c,
        { operation: `POST /api/artifacts/${id}/restore`, payload: null },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          const { facts, extras } = await collectFacts(
            db,
            { principals: [person], artifactIds: [id] },
            artifactRowStatement(db, person, id, now),
          )
          const decision = decideArtifact(facts, person, id, 'artifact.restore', now)
          if (!decision.ok) return refuse(c, decision)
          const row = extras[0][0]
          if (!row) return notFound(c)

          // 戻すのは、作るのと同じに数える（TC-4。ごみ箱の中は数えないため）。上限に当たれば戻さない（ごみ箱の中のまま。
          // 完全に消すのは、いつでもできる）。
          const allowance = await checkLimits(c.env, db, row.orgId, { artifact: row.kind })
          if (!allowance.ok) return limitRefusal(c, allowance)

          // 戻せるのは、30日たつまで。過ぎたものは、もう消し始めているかもしれないので、無いのと同じ答え。
          const restorable = and(
            eq(artifacts.id, id),
            ownedTrashWhere(person, now),
            restorableTrashSql(now),
            artifactRoomSql(row.orgId, row.kind, allowance.limits),
          )
          const answer = toArtifactView({ ...row, deletedAt: null }, 'owner', c.env.PUBLIC_ORIGIN)
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            auditWhenStatement(
              db,
              {
                orgId: row.orgId,
                actor: actorOf(person),
                action: 'artifact.restore',
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                now,
              },
              artifacts,
              restorable,
            ),
            db
              .update(artifacts)
              .set({ deletedAt: null, deletedBy: null })
              .where(restorable)
              .returning({ id: artifacts.id }),
            ...idem.commit(200, answer, { artifactId: id, action: 'trash-or-restore' }, true),
          ])
          const restored = results[guard.length + 1] as { id: string }[]
          if (restored.length === 0) {
            const hit = await limitProblem(db, row.orgId, allowance.limits, { artifact: row.kind })
            if (hit) return c.json(hit, API_STATUS.forbidden)
            return notFound(c)
          }
          await tellRoom(c, id, { kind: 'restored' })
          return c.json(answer)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 複製（元を記録）
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts/:id/duplicate',
    writeLimit,
    guarded(async (c) => {
      const sourceId = c.req.param('id')
      if (!isId(sourceId)) return notFound(c)
      const body = await readJsonObject(c, { optional: true })
      onlyFields(body, ['title', 'orgId', 'folderId'])
      const givenTitle = body.title === undefined ? undefined : parseTitle(body.title)
      const requestedOrgId = body.orgId === undefined ? null : parseIdField(body.orgId, 'orgId')
      const folderId = parseNullableIdField(body.folderId, 'folderId') ?? null

      return idempotent(
        c,
        { operation: `POST /api/artifacts/${sourceId}/duplicate`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          // 元を読めること（`artifact.duplicate`）と、写しを置く組織に作れること（`artifact.create`）。
          const first = await collectFacts(
            db,
            {
              principals: [person],
              artifactIds: [sourceId],
              orgIds: requestedOrgId === null ? [] : [requestedOrgId],
              folderIds: folderId === null ? [] : [folderId],
            },
            db
              .select({
                kind: artifacts.kind,
                title: artifacts.title,
                pageWidth: artifacts.pageWidth,
                sourceOrgId: artifacts.orgId,
              })
              .from(artifacts)
              .where(eq(artifacts.id, sourceId))
              .limit(1),
            db
              .select({ folderId: folders.id, folderOrgId: folders.orgId })
              .from(folders)
              .where(eq(folders.id, folderId ?? ''))
              .limit(1),
            // 元の「今の版」の行（あれば）。部屋が「変わっていない」と答えたときは、この版を写す。
            db
              .select({ versionNo: versions.versionNo })
              .from(versions)
              .innerJoin(
                artifacts,
                and(eq(artifacts.id, versions.artifactId), eq(artifacts.currentVersion, versions.versionNo)),
              )
              .where(eq(versions.artifactId, sourceId))
              .limit(1),
          )
          const canCopy = decideArtifact(first.facts, person, sourceId, 'artifact.duplicate', now)
          if (!canCopy.ok) return refuse(c, canCopy)
          const source = first.extras[0][0]
          if (!source) return notFound(c)
          // 運営の止め（TK-4。レビューの 2）: 凍らせたもの・止めた組織や持ち主のものは、複製で止めを外させない。
          const held = await sharingHoldOf(c.env, db, sourceId)
          if (held !== null) return sharingHeldResponse(c, held)

          // 置く先: 言われた組織。言われなければ、元と同じ組織（そこに作れる人なら）。作れない人（ゲスト）は、
          // 自分の組織。どれも無ければ、断る（黙って、どこにも置かないことはしない）。
          let orgId: string
          if (requestedOrgId !== null) {
            const canCreate = decideOrg(first.facts, person, requestedOrgId, 'artifact.create', now)
            if (!canCreate.ok) return refuse(c, canCreate)
            orgId = requestedOrgId
          } else if (decideOrg(first.facts, person, source.sourceOrgId, 'artifact.create', now).ok) {
            orgId = source.sourceOrgId
          } else {
            let fallback: string
            try {
              fallback = await defaultOrgId(c, person)
            } catch (error) {
              if (!(error instanceof InputError)) throw error
              throw new InputError(
                'destination_required',
                'You cannot create items in the organization of the original.',
                'Send "orgId" with an organization you belong to.',
              )
            }
            const canCreate = await authorizeOrg(db, person, fallback, 'artifact.create', now)
            if (!canCreate.ok) return refuse(c, canCreate)
            orgId = fallback
          }
          if (folderId !== null && first.extras[1][0]?.folderOrgId !== orgId) throw folderNotFound()
          // 写しを共有のプロジェクトの中に置くなら、そのプロジェクトの決まり（作るのと同じ。SPEC_projects 5.3、7章）。
          const { entry, placementProjectId } = await placedEntryDecision(
            db,
            c.env,
            first.facts,
            person,
            orgId,
            folderId,
            null,
            now,
          )
          if (entry && !entry.decision.ok) return refuseEntry(c, entry.decision)
          if (source.kind === 'page' && !(await pagesAllowedIn(db, orgId))) throw pagesOffError()
          // 上限（TC-4）。写す添付の量は、写す版が決まった後に、書く文の条件で見る。
          const allowance = await checkLimits(c.env, db, orgId, { artifact: source.kind })
          if (!allowance.ok) return limitRefusal(c, allowance)

          const id = crypto.randomUUID()
          const title = givenTitle ?? source.title
          // 直し L（SPEC v04 10.2a の1）: 前は「元の今の版」だけを写していたので、最初の自動の写し（約5分）の前に
          // 複製すると、中身の無い写しができた（T1-2b で見つけた）。今は先に部屋に聞く:
          // - まだ版になっていない変更がある・版が無い → 部屋が自動の写しを前倒しで作る（きっかけ auto、作った人は
          //   付けない。閲覧の人の複製で、元の版の履歴に名前を残さない）。その版を写す。
          // - 変わっていない → 写さずに、元の今の版を写す（添付も写る。閲覧の人が何度複製しても、元の版は増えない）。
          // - 写せない → 複製しない（空の写しを作らない）。権限と置く先を確かめた後に頼む。
          const snap = await deps.requestSnapshot(c.env, sourceId, {
            trigger: 'manual',
            actor: actorOf(person),
            onlyIfChanged: true,
          })
          if (!snap.ok) return duplicateSnapshotFailed(c, snap)
          // 「変わっていない」のときは、今の版を読み直す（先に読んだ後、部屋に頼むまでに自動の写しが版を足して
          // いたら、ひとつ前の版を写してしまうため）。
          const sourceVersion =
            'versionNo' in snap
              ? snap.versionNo
              : ((await currentVersionStmt(db, sourceId))[0]?.versionNo ?? first.extras[2][0]?.versionNo)
          if (sourceVersion === undefined) {
            return duplicateSnapshotFailed(c, { ok: false, reason: 'storage_failed', detail: 'no_current_version' })
          }
          const actor = actorOf(person)
          const answer = toArtifactView(
            {
              id,
              orgId,
              ownerId: person.userId,
              kind: source.kind,
              title,
              pageWidth: source.pageWidth,
              metaRev: 0,
              currentVersion: 1,
              copiedFromArtifactId: sourceId,
              copiedFromVersion: sourceVersion,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
              visibleFolderId: folderId,
              starredAt: null,
              sharing: 'private',
              ownerName: null,
              ownerAvatarUrl: null,
              ...creatorFields(person, now),
            },
            'owner',
            c.env.PUBLIC_ORIGIN,
          )
          // 写しは、新しい文書・ボード（持ち主は、複製した人。共有は写さない＝最初は本人だけ）。
          // 元の「今の版」の行を、写しの版1として写す。**R2 の中身は写さない**（鍵が中身のハッシュなので、
          // 同じ中身を2つの行が指す。元を完全に消しても、写しが指している中身は消さない。lib/storage.ts）。
          // 版の行は、元の今の版が、読んだ後で変わっていても合うように、その番号を名指しして写す。
          const copyAllowed = sql`EXISTS (
            SELECT 1 FROM "artifacts"
            WHERE "artifacts"."id" = ${sourceId} AND ${visibleArtifacts(person, now, 'artifact.duplicate').where}
          )`
          const duplicateExists = sql`EXISTS (SELECT 1 FROM "artifacts" WHERE "id" = ${id})`
          const copyVersion = db.insert(versions).select(
            db
              .select({
                artifactId: sql<string>`${id}`.as('artifact_id'),
                versionNo: sql<number>`1`.as('version_no'),
                // 写しの部屋は、この版から始まる（部屋の改訂番号は 0 から）。
                rev: sql<number>`0`.as('rev'),
                contentFormat: versions.contentFormat,
                storageKey: versions.storageKey,
                contentHash: versions.contentHash,
                sizeBytes: versions.sizeBytes,
                // 写しの版1を写したときの題は、写しの題（直しの一覧の 11）。
                title: sql<string>`${title}`.as('title'),
                actorVia: sql<typeof actor.actorVia>`${actor.actorVia}`.as('actor_via'),
                actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
                actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
                requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
                trigger: sql<'manual'>`'manual'`.as('trigger'),
                restoredFrom: sql<null>`NULL`.as('restored_from'),
                createdAt: sql<number>`${now}`.as('created_at'),
              })
              .from(versions)
              .where(and(eq(versions.artifactId, sourceId), eq(versions.versionNo, sourceVersion), duplicateExists)),
          )
          const copyAttachments = db.insert(attachments).select(
            db
              .select({
                id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
                artifactId: sql<string>`${id}`.as('artifact_id'),
                versionNo: sql<number>`1`.as('version_no'),
                contentHash: attachments.contentHash,
                mediaType: attachments.mediaType,
                sizeBytes: attachments.sizeBytes,
                fileName: attachments.fileName,
                createdBy: sql<string>`${person.userId}`.as('created_by'),
                createdAt: sql<number>`${now}`.as('created_at'),
              })
              .from(attachments)
              .where(
                and(eq(attachments.artifactId, sourceId), eq(attachments.versionNo, sourceVersion), duplicateExists),
              ),
          )
          // T2a-7: 写しの下書きの行（画面とエージェントが今の文書の画像を引く行。lib/attachments.ts）も、同じ版の行から
          // 作る。画像の ID は中身のハッシュの頭なので、写しの文書の画像は、元と同じ ID のまま写しの行に当たる。
          const copyDrafts = db.insert(attachments).select(
            db
              .select({
                id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
                artifactId: sql<string>`${id}`.as('artifact_id'),
                versionNo: sql<null>`NULL`.as('version_no'),
                contentHash: attachments.contentHash,
                mediaType: attachments.mediaType,
                sizeBytes: attachments.sizeBytes,
                fileName: attachments.fileName,
                createdBy: sql<string>`${person.userId}`.as('created_by'),
                createdAt: sql<number>`${now}`.as('created_at'),
              })
              .from(attachments)
              .where(
                and(eq(attachments.artifactId, sourceId), eq(attachments.versionNo, sourceVersion), duplicateExists),
              ),
          )
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            insertArtifactStatement(
              db,
              {
                id,
                orgId,
                ownerId: person.userId,
                kind: source.kind,
                title,
                folderId,
                createdAt: now,
                updatedAt: now,
                createdBy: actorOf(person),
                pageWidth: source.pageWidth,
                limits: allowance.limits,
                folderShape: entry?.shape ?? null,
              },
              { fromId: sourceId, version: sourceVersion, allowed: copyAllowed },
            ),
            copyVersion,
            copyAttachments,
            copyDrafts,
            auditWhenStatement(
              db,
              {
                orgId,
                actor,
                action: 'artifact.duplicate',
                targetType: 'artifact',
                targetId: id,
                artifactId: id,
                detail: { fromArtifactId: sourceId, fromVersion: sourceVersion },
                now,
              },
              artifacts,
              eq(artifacts.id, id),
            ),
            // 組織をまたぐ複製（TK-1c。SPEC v08 2f 章 F6「TK-1 の決め」の 5）: 元の組織にも「複製された」を残す。
            // 元の組織の行には、先の組織の名前・ID も、写しの ID も書かない（元の組織の管理者に、ほかの組織の物を見せない）。
            // 写しができたとき（同じ batch の写しの行がある）だけ書く。同じ組織の中の複製は、上の1行で足りる。
            ...(orgId !== source.sourceOrgId
              ? [
                  auditWhenStatement(
                    db,
                    {
                      orgId: source.sourceOrgId,
                      actor,
                      action: 'artifact.copied_out',
                      targetType: 'artifact',
                      targetId: sourceId,
                      artifactId: sourceId,
                      detail: { version: sourceVersion },
                      now,
                    },
                    artifacts,
                    eq(artifacts.id, id),
                  ),
                ]
              : []),
            ...idem.commit(201, answer, { artifactId: id, action: 'meta.rename' }, true),
          ])
          if ((results[guard.length] as { id: string }[]).length === 0) {
            const at = deps.now()
            const canStillCopy = await authorize(db, person, sourceId, 'artifact.duplicate', at)
            if (!canStillCopy.ok) return refuse(c, canStillCopy)
            const canStillCreate = await authorizeOrg(db, person, orgId, 'artifact.create', at)
            if (!canStillCreate.ok) return refuse(c, canStillCreate)
            if (source.kind === 'page' && !(await pagesAllowedIn(db, orgId))) throw pagesOffError()
            const hit = await limitProblem(db, orgId, allowance.limits, {
              artifact: source.kind,
              copy: { sourceId, version: sourceVersion },
            })
            if (hit) return c.json(hit, API_STATUS.forbidden)
            const again = await entryRecheck(db, person, folderId, null, placementProjectId)
            if (again) return refuseEntry(c, again)
            throw folderNotFound()
          }
          return c.json(answer, 201)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // スター（自分だけの印。権限の意味は無い。SPEC_projects v03 T1）。表は前の名前のまま `pins`。
  // 前の道 `/pin` も、次の版まで同じ動きで残す（答えの言葉だけ前の `pinned`）。
  // -------------------------------------------------------------------------------------------
  const star = (starred: boolean, path: 'star' | 'pin') =>
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      return idempotent(
        c,
        { operation: `${starred ? 'PUT' : 'DELETE'} /api/artifacts/${id}/${path}`, payload: null },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          // 開けるものは、スターを付けられる。決まりは、ほかの経路と同じ判定だけ。
          const decision = await authorize(db, person, id, 'artifact.star', now)
          if (!decision.ok) return refuse(c, decision)
          const { change, visible, allowed } = starStatements(db, person, id, starred, now)
          const answer = path === 'star' ? { id, starred } : { id, pinned: starred }
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            change,
            db.select({ id: artifacts.id }).from(artifacts).where(visible).limit(1),
            ...idem.commit(200, answer, { artifactId: id, action: 'artifact.star' }, allowed),
          ])
          if ((results[guard.length + 1] as { id: string }[]).length === 0) return notFound(c)
          return c.json(answer)
        },
        { now: deps.now },
      )
    })
  app.put('/artifacts/:id/star', writeLimit, star(true, 'star'))
  app.delete('/artifacts/:id/star', writeLimit, star(false, 'star'))
  app.put('/artifacts/:id/pin', writeLimit, star(true, 'pin'))
  app.delete('/artifacts/:id/pin', writeLimit, star(false, 'pin'))

  // -------------------------------------------------------------------------------------------
  // 開いた印（左のメニューの「最近使ったもの」。自分だけの印。`lib/recent-opens.ts`）
  // - 人（セッション）だけが書く。エージェント（API キー・OAuth）の読みは「開いた」と数えない（判定だけして 204）。
  // - 何度送っても同じ（開き直しは時刻を進めるだけ）なので、冪等キーは使わない。監査の記録にも残さない（スターと同じ）。
  // - 読めないもの・ごみ箱の中のものは 404（ほかの経路と同じ答え）。
  // -------------------------------------------------------------------------------------------
  app.put('/artifacts/:id/opened', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const decision = await authorize(db, person, id, 'artifact.read', now)
    if (!decision.ok) return refuse(c, decision)
    if (person.via !== 'session') return c.body(null, 204)
    // 書く文の中でも、今も開けるかを確かめる（判定の後にごみ箱へ入った・共有が外れたものは、書かない）。
    const visible = and(eq(artifacts.id, id), visibleArtifacts(person, now).where)
    const allowed = sql`EXISTS (SELECT 1 FROM "artifacts" WHERE ${visible})`
    await batchAll(db, [...recordOpenStatements(db, person.userId, id, now, allowed)])
    return c.body(null, 204)
  })

  // -------------------------------------------------------------------------------------------
  // 文書のページの幅（T2b-13。D22）。文書に付く（見る人ごとではない）。本文を直せる人（`content.edit`）が変える。
  // 見た目の設定なので、`metaRev` は照合も進めもしない（あとの書き込みが勝つ）。題を変えた時刻（`updatedAt`）も
  // 変えない（一覧の並びを動かさない）。監査の記録にも残さない（中身・権限・共有に関わらないため。ピン留めと同じ）。
  // ほかの人の開いている画面へは知らせない（次に開いたとき・読み直したときに出る。仮の決め。申し送りの文書）。
  // -------------------------------------------------------------------------------------------
  app.put(
    '/artifacts/:id/page-width',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c)
      onlyFields(body, ['pageWidth'])
      if (!isPageWidth(body.pageWidth)) {
        throw new InputError(
          'invalid_page_width',
          'The page width must be "normal", "wide", or "full".',
          'Send "pageWidth" with one of "normal", "wide", or "full".',
        )
      }
      const pageWidth = body.pageWidth
      return idempotent(
        c,
        { operation: `PUT /api/artifacts/${id}/page-width`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const now = deps.now()
          // 判定と種類の読みを1回で（画像の経路と同じ形。API キー・OAuth は、公開共有中は承認が要る＝403）。
          const { decision, extras } = await authorizeWith(
            db,
            person,
            id,
            'content.edit',
            now,
            db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
          )
          if (!decision.ok) return refuse(c, decision)
          if (extras[0][0]?.kind !== 'doc') {
            throw new InputError(
              'not_a_document',
              'Only documents have a page width.',
              'Send this to a document (kind "doc").',
            )
          }
          // ごみ箱の外の文書だけを変える（判定の後にごみ箱へ入ったら、何も変えない）。
          const target = and(eq(artifacts.id, id), eq(artifacts.kind, 'doc'), isNull(artifacts.deletedAt))
          const answer = { id, pageWidth }
          const guard = idem.guard()
          const results = await batchAll(db, [
            ...guard,
            db.update(artifacts).set({ pageWidth }).where(target).returning({ id: artifacts.id }),
            ...idem.commit(
              200,
              answer,
              { artifactId: id, action: 'content.edit' },
              sql`EXISTS (SELECT 1 FROM "artifacts" WHERE ${target})`,
            ),
          ])
          if ((results[guard.length] as { id: string }[]).length === 0) return notFound(c)
          return c.json(answer)
        },
        { now: deps.now },
      )
    }),
  )

  return app
}

/** 題・フォルダの照合の番号が合わない（409）。今の番号を添える。 */
function metaRevConflict(c: Ctx, current: number) {
  return c.json(
    {
      ...apiError(
        'meta_rev_conflict',
        'This item was changed since you last read it.',
        'Read it again, then send the change with the new "metaRev".',
      ),
      current: { metaRev: current },
    },
    API_STATUS.conflict,
  )
}

/**
 * 項目を共有のプロジェクトへ入れる判定（`entryDecision`）で断る（SPEC_projects 5.3、7章）。役割の無いプロジェクトは、
 * 無いフォルダと同じ答え。止まっていれば 409 `project_paused`。API キーと OAuth からは 403 `approval_required`（仮。T6）。
 */
/** 書く文が効かなかった後で、入る判定を読み直す（判定の後で、行き先のプロジェクトが共有に替わった・止まった）。 */
export async function entryRecheck(
  db: DrizzleD1Database,
  person: Person,
  folderId: string | null,
  fromProjectId: string | null,
  placementProjectId: string | null = null,
): Promise<Exclude<FolderDecision, { ok: true }> | null> {
  if (folderId === null) return null
  const { facts } = await collectFacts(db, { principals: [person], folderIds: [folderId] })
  const entry = entryDecision(facts, person, folderId, fromProjectId, Date.now(), placementProjectId)
  return entry && !entry.decision.ok ? entry.decision : null
}

/**
 * 入れる判定（`entryDecision`）に、エージェントの置き場の例外を当てる（SPEC_projects 7章、9.1。T6）: API キー・OAuth が
 * 承認を待つことになる行き先が、人が決めた置き場のプロジェクトなら、承認なしで通す。置き場は、要るときだけ読む。
 */
export async function placedEntryDecision(
  db: DrizzleD1Database,
  env: { readonly PROJECTS_MODE?: unknown },
  facts: AccessFacts,
  person: Person,
  orgId: string,
  folderId: string | null,
  fromProjectId: string | null,
  now: number,
): Promise<{ entry: ReturnType<typeof entryDecision>; placementProjectId: string | null }> {
  const entry = entryDecision(facts, person, folderId, fromProjectId, now)
  if (!entry || !needsEntryApproval(entry.decision)) return { entry, placementProjectId: null }
  const placementProjectId = await placementProjectOf(db, env, person, orgId, now)
  if (placementProjectId === null || placementProjectId !== entry.shape.projectId) {
    return { entry, placementProjectId: null }
  }
  return { entry: entryDecision(facts, person, folderId, fromProjectId, now, placementProjectId), placementProjectId }
}

export function refuseEntry(c: Ctx, decision: Exclude<FolderDecision, { ok: true }>): Response {
  if (isHiddenDecision(decision)) throw folderNotFound()
  const { status, body } = folderDenyResponse(decision)
  return c.json(body, status)
}

/** 指したフォルダが無い（無いものと、ほかの組織のものは、同じ答え）。 */
const folderNotFound = () =>
  new InputError(
    'folder_not_found',
    'That folder does not exist in this organization.',
    'Choose a folder from the list.',
  )

// 表の `artifacts`（db/schema.ts）と名前が重なるので、中では別の名前で持ち、外へは `artifacts` として出す。
const artifactRoutes = createArtifactRoutes()
export { artifactRoutes as artifacts }
