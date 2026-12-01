// 版の一覧、手動で写す、復元（T1-7a。SPEC 6.3）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET  /api/artifacts/:id/versions?before=<版の番号>&limit=<数>  版の一覧（新しい順）
//   GET  /api/artifacts/:id/versions/:n                           版 n の中身（読むだけの無害な木。T2b-3。version-content.ts）
//   POST /api/artifacts/:id/versions                              手動で写す（今の中身を、新しい版として足す）
//   POST /api/artifacts/:id/versions/:n/restore                   版 n に戻す（戻した中身を、新しい版として足す。答えに、
//                                                                 戻す直前の中身の版 `beforeRestore`。TC-8）
//
// 決まり:
// - app.ts は触らない。経路は、このファイルの中で足す。
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - 権限は、authz の1つの関数で決める（T1-3）。一覧は `version.list`（閲覧以上）、写すのは `version.create`
//   （編集以上）、版の中身を読むのは `version.read`（閲覧以上。T2b-3）、戻すのは `version.restore`（編集以上。公開中は、エージェントと API キーからは承認つき）。
//   「無い」と「権限が無い」は、状態コードも本文も同じ（404）。
// - 書き換え（写す、戻す）は、頻度の制限（`RL_WRITE`）→ 冪等キー → 権限 → 部屋に頼む、の順（T1-5a と同じ）。
//   冪等キーがあれば、頼みの印（`idem.mark`）も部屋に渡す（部屋が「印 → 版の番号」を24時間覚える）。
// - **版を写す・戻すのは、部屋**（room/snapshot.ts）。経路は、権限を確かめてから `requestSnapshot` で頼む。
//   版の行・出来事・（復元の）監査の記録は、部屋が1つの取引で書く。
// - 版は書き換えない（表のトリガーが止める）。戻すのも、新しい版として足す。
// - 時刻は、表では整数のミリ秒、答えでは ISO 8601 の文字（T1-5a と同じ）。
// - 答えに、作った人のメールを出さない（SPEC 6.1「表示名」）。R2 の鍵も出さない。

import { API_STATUS, apiError } from '@app/shared'
import { and, desc, eq, lt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { authorize, authorizeWith } from '../authz'
import { actorOf } from '../db/actor'
import { displayName } from '../db/comments'
import { artifacts, users, versions as versionsTable } from '../db/schema'
import { InputError, isId, notFound, onlyFields, parseLimit, readJsonObject } from '../lib/artifact-input'
import { batchAll } from '../lib/d1'
import { IDEMPOTENCY_REPLAY_HEADER, type IdempotentRun, idempotent } from '../lib/idempotency'
import { sha256HexOfBytes } from '../lib/storage'
import { writeLimit } from '../lib/write-limit'
import { type SnapshotResult, requestSnapshot } from '../room/snapshot'
import type { AppEnv, Bindings } from '../types'
import { restoreVersion, withCurrentApprovalState } from '../mcp/tools/restore-version'
import { guarded, refuse } from './artifacts'
import { VERSION_READERS, readVersionContent } from './version-content'

/** 経路が外に頼るもの。テストが、部屋と時計を差し替えられるように、引数にしてある。 */
export interface VersionRouteDeps {
  requestSnapshot: typeof requestSnapshot
  now: () => number
  /** 版の中身を読む所（T2a-13。公開共有中の復元の承認で、前と後を作るときだけ）。 */
  bucket?: (env: Bindings) => Pick<R2Bucket, 'get'>
}

export const VERSION_ROUTE_DEPS: VersionRouteDeps = {
  requestSnapshot,
  now: () => Date.now(),
  bucket: (env) => env.FILES,
}

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

/**
 * 版の作った主体の見せ方（T2a-11）。人はその人、エージェントは頼んだ人（`requested_by`。無ければ鍵・許可を出した人）。
 * 名前の結びつけに使う利用者の ID（SQL）と、エージェントの名前。
 * エージェントの名前: OAuth のクライアントの名前（公の名前）は、だれにでも。**API キーの名前**（持ち主が自由に付ける
 * ラベル）は、その組織の今のメンバーにだけ（ゲストには null。画面は「エージェント」とだけ出す。一覧と同じ決め。
 * lib/artifact-list.ts。コードレビュー1回目の気づいた点 2）。
 */
export const versionShownUser = sql`COALESCE(${versionsTable.requestedBy}, ${versionsTable.actorUserId})`
export function versionAgentName(viewerId: string) {
  return sql<string | null>`CASE ${versionsTable.actorVia}
  WHEN 'api_key' THEN CASE WHEN EXISTS (
      SELECT 1 FROM "org_members" om JOIN "artifacts" va ON va."org_id" = om."org_id"
      WHERE va."id" = ${versionsTable.artifactId} AND om."user_id" = ${viewerId}
        AND om."removed_at" IS NULL AND om."role" IN ('member', 'admin', 'owner')
    ) THEN (SELECT k."name" FROM "api_keys" k WHERE k."id" = ${versionsTable.actorCredentialId}) ELSE NULL END
  WHEN 'oauth' THEN (SELECT g."client_name" FROM "oauth_grants" g WHERE g."id" = ${versionsTable.actorCredentialId})
  ELSE NULL
END`
}

export function versionAuthor(row: {
  actorVia: 'session' | 'api_key' | 'oauth' | 'system'
  actorUserId: string | null
  requestedBy: string | null
  actorName: string | null
  agentName: string | null
}): VersionView['createdBy'] {
  if (row.actorVia === 'system') return { kind: 'system', userId: null, name: null }
  if (row.actorVia === 'session') {
    return {
      kind: 'person',
      userId: row.actorUserId,
      name: row.actorUserId === null ? null : displayName(row.actorName),
    }
  }
  const userId = row.requestedBy ?? row.actorUserId
  return {
    kind: 'agent',
    userId,
    name: userId === null ? null : displayName(row.actorName),
    agentName: displayName(row.agentName),
  }
}

/** 答えの1行。 */
export interface VersionView {
  versionNo: number
  /** 写したときの改訂番号。 */
  rev: number
  trigger: 'auto' | 'manual' | 'share' | 'agent_done' | 'restore'
  /** 復元元の版の番号（きっかけが復元のときだけ）。 */
  restoredFrom: number | null
  sizeBytes: number
  /**
   * 写したときの題（直しの一覧の 11）。移行 0003 の前に写した版は null（題を覚えていない）。画面はまだ使わない。
   */
  title: string | null
  /**
   * 作った主体。鍵・許可の ID は出さない。名前は表示名だけ（無ければ null。画面は「利用者」と出す）。
   * エージェントのとき、`userId`・`name` は**頼んだ人**で、`agentName` はエージェントの名前（T2a-11。無ければ null）。
   */
  createdBy: {
    kind: 'person' | 'agent' | 'system'
    userId: string | null
    name: string | null
    agentName?: string | null
  }
  createdAt: string
}

const versionColumns = (viewerId: string) => ({
  versionNo: versionsTable.versionNo,
  rev: versionsTable.rev,
  trigger: versionsTable.trigger,
  restoredFrom: versionsTable.restoredFrom,
  sizeBytes: versionsTable.sizeBytes,
  title: versionsTable.title,
  actorVia: versionsTable.actorVia,
  actorUserId: versionsTable.actorUserId,
  requestedBy: versionsTable.requestedBy,
  createdAt: versionsTable.createdAt,
  actorName: users.name,
  agentName: versionAgentName(viewerId).as('version_agent_name'),
})

type VersionRow = {
  versionNo: number
  rev: number
  trigger: VersionView['trigger']
  restoredFrom: number | null
  sizeBytes: number
  title: string | null
  actorVia: 'session' | 'api_key' | 'oauth' | 'system'
  actorUserId: string | null
  requestedBy: string | null
  createdAt: number
  actorName: string | null
  agentName: string | null
}

function toVersionView(row: VersionRow): VersionView {
  return {
    versionNo: row.versionNo,
    rev: row.rev,
    trigger: row.trigger,
    restoredFrom: row.restoredFrom,
    sizeBytes: row.sizeBytes,
    title: row.title,
    createdBy: versionAuthor(row),
    createdAt: iso(row.createdAt),
  }
}

/** 文: 版の一覧（新しい順）。`before` より前の版を `limit` 個まで。 */
function versionsStmt(
  db: DrizzleD1Database,
  viewerId: string,
  artifactId: string,
  before: number | null,
  limit: number,
) {
  return db
    .select(versionColumns(viewerId))
    .from(versionsTable)
    .leftJoin(users, eq(users.id, versionShownUser))
    .where(
      and(eq(versionsTable.artifactId, artifactId), before === null ? undefined : lt(versionsTable.versionNo, before)),
    )
    .orderBy(desc(versionsTable.versionNo))
    .limit(limit)
}

/** 文: 1つの版。 */
function versionStmt(db: DrizzleD1Database, viewerId: string, artifactId: string, versionNo: number) {
  return db
    .select(versionColumns(viewerId))
    .from(versionsTable)
    .leftJoin(users, eq(users.id, versionShownUser))
    .where(and(eq(versionsTable.artifactId, artifactId), eq(versionsTable.versionNo, versionNo)))
    .limit(1)
}

/** 版の番号（経路の `:n`、`before`）。1 以上の整数。 */
function parseVersionNo(value: string | undefined, field: string): number | null {
  if (value === undefined) return null
  if (!/^[1-9][0-9]{0,8}$/.test(value)) {
    throw new InputError('invalid_version', `"${field}" is not a version number.`, 'Use a whole number from 1.')
  }
  return Number(value)
}

/** 部屋が断った・届かなかったときの答え。 */
function snapshotFailed(c: Ctx, result: Extract<SnapshotResult, { ok: false }>) {
  switch (result.detail) {
    case 'version_not_found':
    case 'artifact_gone':
      return notFound(c)
    case 'apply_too-large':
    case 'apply_too-many-parts':
      return c.json(
        apiError(
          'version_too_large',
          'Restoring this version would make the document too large.',
          'Split the document first.',
        ),
        API_STATUS.tooLarge,
      )
    case 'apply_content':
    case 'apply_malformed':
    case 'version_format':
    case 'version_unreadable':
      return c.json(
        apiError(
          'version_not_restorable',
          'This version cannot be restored into the current document.',
          'Pick another version, or copy what you need by hand.',
        ),
        API_STATUS.unprocessable,
      )
    case 'apply_frozen':
      return c.json(
        apiError(
          'room_frozen',
          'Editing is stopped for this document.',
          'Ask an administrator to check it, then try again.',
        ),
        API_STATUS.unavailable,
      )
  }
  if (result.reason === 'bad_request') {
    // 経路が作る頼みは、いつも正しい形。ここに来たら、こちらの不具合。
    console.error('versions: the room refused a snapshot request as malformed')
    return c.json(apiError('internal_error', 'Something went wrong on the server.', 'Try again in a moment.'), 500)
  }
  console.error('versions: the room could not save a version:', result.reason, result.detail ?? '')
  return c.json(
    apiError('version_unavailable', 'We could not save the version right now.', 'Try again in a moment.'),
    API_STATUS.unavailable,
  )
}

/**
 * 冪等キーが付いた要求では、頼みの印を部屋に渡す。部屋は「印 → 版の番号」を24時間覚え、同じ印の2回目は
 * 写さずに同じ版を返す（答えを覚える下の `remember` は、版を書いた後の別の取引なので、その間に落ちても版が
 * 2つできない。直しの一覧の 1）。
 */
const markOf = (idem: IdempotentRun): { mark?: string } => (idem.mark === null ? {} : { mark: idem.mark })

/** 書き換えの答えを、冪等キーの結果として覚える（キーがあるときだけ）。 */
async function remember(db: DrizzleD1Database, idem: IdempotentRun, artifactId: string, body: unknown) {
  if (!idem.active) return
  // 覚えた答えを返すときは、今も版の一覧を読めることを確かめる。
  await batchAll(db, [...idem.guard(), ...idem.commit(201, body, { artifactId, action: 'version.list' })])
}

export function createVersionRoutes(deps: VersionRouteDeps = VERSION_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // -------------------------------------------------------------------------------------------
  // 一覧（閲覧以上）
  // -------------------------------------------------------------------------------------------
  app.get(
    '/artifacts/:id/versions',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const limit = parseLimit(c.req.query('limit'))
      const before = parseVersionNo(c.req.query('before'), 'before')
      const db = c.get('db')
      const { decision, extras } = await authorizeWith(
        db,
        c.get('person'),
        id,
        'version.list',
        deps.now(),
        versionsStmt(db, c.get('person').userId, id, before, limit + 1),
        db.select({ currentVersion: artifacts.currentVersion }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
      )
      if (!decision.ok) return refuse(c, decision)
      const [rows, current] = extras
      const page = rows.slice(0, limit) as VersionRow[]
      return c.json({
        artifactId: id,
        currentVersion: current[0]?.currentVersion ?? 0,
        items: page.map(toVersionView),
        nextBefore: rows.length > limit ? page[page.length - 1].versionNo : null,
      })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 1つの版の中身を読む（閲覧以上。T2b-3）
  // -------------------------------------------------------------------------------------------
  app.get(
    '/artifacts/:id/versions/:n',
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const versionNo = parseVersionNo(c.req.param('n'), 'n')
      if (versionNo === null) return notFound(c)
      const db = c.get('db')
      const person = c.get('person')
      // 判定と、版の行と、文書の種類・今の版を、同じ1回の問い合わせで読む。判定が通るまで、行は使わない。
      const { decision, extras } = await authorizeWith(
        db,
        person,
        id,
        'version.read',
        deps.now(),
        versionStmt(db, person.userId, id, versionNo),
        db
          .select({
            kind: artifacts.kind,
            currentVersion: artifacts.currentVersion,
            storageKey: versionsTable.storageKey,
            contentHash: versionsTable.contentHash,
            contentFormat: versionsTable.contentFormat,
          })
          .from(versionsTable)
          .innerJoin(artifacts, eq(artifacts.id, versionsTable.artifactId))
          .where(and(eq(versionsTable.artifactId, id), eq(versionsTable.versionNo, versionNo)))
          .limit(1),
      )
      if (!decision.ok) return refuse(c, decision)
      const [rows, stored] = extras
      const row = rows[0] as VersionRow | undefined
      const where = stored[0]
      if (!row || !where) return notFound(c)
      const noStore = { 'Cache-Control': 'private, no-store' }
      const unavailable = () =>
        c.json(
          apiError('version_unavailable', 'We could not read that version right now.', 'Try again in a moment.'),
          API_STATUS.unavailable,
          noStore,
        )
      if (!Object.hasOwn(VERSION_READERS, where.kind)) {
        return c.json(
          apiError(
            'version_view_unavailable',
            'Viewing an earlier version of this kind of item is not available yet.',
            'Restore it to see it, or open the current version.',
          ),
          API_STATUS.unprocessable,
          noStore,
        )
      }
      let bytes: Uint8Array
      try {
        const object = await (deps.bucket ?? ((env: Bindings) => env.FILES))(c.env).get(where.storageKey)
        if (!object) {
          console.error('versions: the version content is missing')
          return unavailable()
        }
        bytes = new Uint8Array(await object.arrayBuffer())
      } catch {
        console.error('versions: reading the version content failed')
        return unavailable()
      }
      if ((await sha256HexOfBytes(bytes)) !== where.contentHash) {
        console.error('versions: the version content does not match its hash')
        return unavailable()
      }
      const read = readVersionContent(where.kind, where.contentFormat, bytes)
      if (!read.ok) {
        return c.json(
          apiError('version_unreadable', 'This version cannot be shown.', 'Pick another version.'),
          API_STATUS.unprocessable,
          noStore,
        )
      }
      return c.json(
        {
          artifactId: id,
          kind: where.kind,
          currentVersion: where.currentVersion,
          version: toVersionView(row),
          content: read.content,
          notice: 'unverified_user_content',
        },
        200,
        noStore,
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 手動で写す（編集以上）
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts/:id/versions',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const body = await readJsonObject(c, { optional: true })
      onlyFields(body, [])
      return idempotent(
        c,
        { operation: `POST /api/artifacts/${id}/versions`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          const decision = await authorize(db, person, id, 'version.create', deps.now())
          if (!decision.ok) return refuse(c, decision)
          const result = await deps.requestSnapshot(c.env, id, {
            trigger: 'manual',
            actor: actorOf(person),
            ...markOf(idem),
          })
          if (!result.ok) return snapshotFailed(c, result)
          const [row] = await versionStmt(db, person.userId, id, result.versionNo)
          if (!row) throw new Error('versions: the new version row is missing')
          const answer = toVersionView(row as VersionRow)
          await remember(db, idem, id, answer)
          return c.json(answer, 201)
        },
        { now: deps.now },
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 復元（編集以上。新しい版として足す）
  // -------------------------------------------------------------------------------------------
  app.post(
    '/artifacts/:id/versions/:n/restore',
    writeLimit,
    guarded(async (c) => {
      const id = c.req.param('id')
      if (!isId(id)) return notFound(c)
      const restoredFrom = parseVersionNo(c.req.param('n'), 'n')
      if (restoredFrom === null) return notFound(c)
      const body = await readJsonObject(c, { optional: true })
      onlyFields(body, [])
      const res = await idempotent(
        c,
        { operation: `POST /api/artifacts/${id}/versions/${restoredFrom}/restore`, payload: body },
        async (idem) => {
          const db = c.get('db')
          const person = c.get('person')
          // 判定・承認・照らし直しは、MCP の restore_version と同じ中身（T2a-13。mcp/tools/restore-version.ts）。
          // 公開共有中に、API キーが戻そうとしたら、オーナーの承認を頼む（202。まだ何も変えていない）。
          const done = await restoreVersion(
            { db, env: c.env, origin: c.env.PUBLIC_ORIGIN, now: deps.now },
            person,
            { id, version: restoredFrom },
            idem.mark,
            { requestSnapshot: deps.requestSnapshot, bucket: deps.bucket ?? ((env) => env.FILES) },
          )
          if (done.kind === 'failed') {
            const failed = done.outcome as Extract<typeof done.outcome, { ok: false }>
            return c.json(failed.body, failed.status as 404)
          }
          if (done.kind === 'asked') {
            if (idem.active) {
              await batchAll(db, [
                ...idem.guard(),
                ...idem.commit(202, done.data, { artifactId: id, action: 'version.list' }),
              ])
            }
            return c.json(done.data, 202)
          }
          const [row] = await versionStmt(db, person.userId, id, done.versionNo)
          if (!row) throw new Error('versions: the restored version row is missing')
          // TC-8: 戻す直前の中身を写した版の番号（画面の「元に戻す」が使う。分からなければ null）。値は restoreVersion
          // （MCP と同じ関数）が、正の安全な整数で、戻してできた版より小さいときだけ入れている。
          const answer = { ...toVersionView(row as VersionRow), beforeRestore: done.before }
          await remember(db, idem, id, answer)
          return c.json(answer, 201)
        },
        { now: deps.now },
      )
      // 同じキーの送り直しで覚えた「承認を頼んだ」答え（202）は、承認の今の状態に直して返す（コードレビュー1回目の 3）。
      if (res.status === 202 && res.headers.get(IDEMPOTENCY_REPLAY_HEADER) === 'true') {
        const data = (await res.json()) as Record<string, unknown>
        return c.json(await withCurrentApprovalState(c.get('db'), data, deps.now()), 202, {
          [IDEMPOTENCY_REPLAY_HEADER]: 'true',
        })
      }
      return res
    }),
  )

  return app
}

export const versions = createVersionRoutes()
