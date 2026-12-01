// 一覧・検索・ごみ箱の問い合わせと、答えの形（T1-5a）。routes/artifacts.ts と、MCP の読む道具（T1-8a2）が使う。
//
// 元にしたもの: Glance の packages/api/src/lib/site-feed.ts（一覧の列を1か所に決めて、行ごとの印（ピン留め
// など）を、同じ1つの SELECT の中の小さな問い合わせで出す作り。MIT。NOTICE の 1.1）。
//
// 決まり:
// - **権限のあるものだけを、1つの文で引く**（`authz` の `visibleArtifacts`。1件ずつ判定しない）。自分の条件は
//   `and(…)` で足す。`visibleArtifacts` の条件を外さない。
// - 行ごとの印（ピン留め、共有の状態、持ち主の名前）は、同じ文の中で出す。D1 への問い合わせは、いつも1回。
// - 列の中の小さな問い合わせは、表の名前つきの文字で書く（`"artifacts"."id"`）。Drizzle は、SELECT の中で
//   列の名前から表の名前を外すため（T1-3 の結果の文書の 8章）。
// - 検索は、題に、その言葉が含まれるか（`instr`）。LIKE を使わないので、`%` と `_` は、ただの文字。
//   英字の大文字・小文字は区別しない（`lower`。ASCII だけ）。日本語は、そのままの文字で比べる。
// - 並びは、決まった3つ（新しく変わった順・新しく作った順・題の順）。同じ値のものは ID で順を決める
//   （ページ送りで、抜けや重なりが出ないように）。
// - ゲスト（組織の外の人）には、フォルダを見せない（SPEC 9.1）。ゲストの行は `folderId` が空になり、
//   フォルダでの絞り込みにも当たらない。
// - 共有の状態（`sharing`）と、複製元（`copiedFrom`）は、持ち主にだけ返す（共有の一覧を見られるのは、
//   持ち主だけ。複製元の ID は、ほかの人には、あることを知らせない）。
// - 最後に直した人（`lastEditedBy`。T2a-11）は、見られる人の全員に返す（本文を開けば、カーソルと版の一覧で同じことが
//   分かる）。人は表示名だけ（メールは出さない）。エージェントは、頼んだ人の表示名と、エージェントの名前（OAuth の
//   クライアントの名前はだれにでも。API キーの名前は組織の今のメンバーにだけ。ゲストには null）。鍵・許可の ID は出さない。

import { displayName } from '../db/comments'
import { type ArtifactKind, type ArtifactRole, type PageWidth, pageWidthOf } from '@app/shared'
import { type SQL, and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { ownedTrashWhere, visibleArtifacts } from '../authz'
import { artifacts } from '../db/schema'
import type { Person } from '../types'
import { type Cursor, encodeCursor } from './artifact-input'
import { purgeAtOf, restorableTrashSql } from './trash'

export const LIST_FILTERS = ['all', 'mine', 'shared', 'pinned'] as const
/**
 * 見られる人（持ち主にだけ返す。fix 5 で4値）: 自分だけ／指名した人／組織の全員／リンクを知っている人。
 * `shared` は「指名した人」（前は組織あてもここに入れていた。値の名前は、前からの使い手のために変えない）。
 */
export const ARTIFACT_SHARING = ['private', 'shared', 'org', 'link'] as const
export type ArtifactSharing = (typeof ARTIFACT_SHARING)[number]
export type ListFilter = (typeof LIST_FILTERS)[number]
export const LIST_SORTS = ['updated', 'created', 'title', 'pinned'] as const
export type ListSort = (typeof LIST_SORTS)[number]

/**
 * 画面の道（`packages/web/src/router.tsx` の `/d/:id`・`/b/:id`・`/l/:id`）。シートは `/t/:id`（TS-3。`/s/` は公開リンクが
 * 使っているため。画面の道は TS-4 で router.tsx に足す）。ページは `/p/:id`（TP-3。画面の道は TP-4 で足す）。
 */
export function artifactUrl(publicOrigin: string, kind: string, id: string): string {
  const prefix = kind === 'board' ? 'b' : kind === 'slides' ? 'l' : kind === 'sheet' ? 't' : kind === 'page' ? 'p' : 'd'
  return `${publicOrigin.replace(/\/+$/, '')}/${prefix}/${id}`
}

const iso = (ms: number): string => new Date(ms).toISOString()

/** 行ごとの印を出す SQL（どれも、`artifacts` の表を別名なしで引いている文の中で使う）。 */
function rowSql(userId: string, now: number) {
  // その組織の、今のメンバーか（ゲストでない）。フォルダを見せてよいかを決める。
  const isMember = sql<number>`EXISTS (
    SELECT 1 FROM "org_members" om
    WHERE om."org_id" = "artifacts"."org_id" AND om."user_id" = ${userId}
      AND om."removed_at" IS NULL AND om."role" IN ('member', 'admin', 'owner')
  )`
  const liveShare = sql`s."artifact_id" = "artifacts"."id" AND s."revoked_at" IS NULL
    AND (s."expires_at" IS NULL OR (typeof(s."expires_at") IN ('integer', 'real') AND s."expires_at" > ${now}))`
  return {
    isMember,
    /** 見せてよいフォルダ（ゲストには空）。 */
    folderId: sql<string | null>`CASE WHEN ${isMember} THEN "artifacts"."folder_id" ELSE NULL END`,
    /** 自分がピン留めした時刻。していなければ NULL。 */
    pinnedAt: sql<number | null>`(
      SELECT p."created_at" FROM "pins" p WHERE p."artifact_id" = "artifacts"."id" AND p."user_id" = ${userId}
    )`,
    /**
     * 見られる人（持ち主だけ。4値。SPEC v03 の T1-5b の決め、fix 5）: 広いものを先に見る。
     * 公開リンクあり（link）→ 組織の全員（org）→ 指名した人（shared。利用者あての共有）→ 自分だけ（private）。
     */
    sharing: sql<ArtifactSharing | null>`CASE
      WHEN "artifacts"."owner_id" <> ${userId} THEN NULL
      WHEN EXISTS (SELECT 1 FROM "shares" s WHERE ${liveShare} AND s."subject_type" = 'link') THEN 'link'
      WHEN EXISTS (SELECT 1 FROM "shares" s WHERE ${liveShare} AND s."subject_type" = 'org') THEN 'org'
      WHEN EXISTS (SELECT 1 FROM "shares" s WHERE ${liveShare} AND s."subject_type" = 'user') THEN 'shared'
      ELSE 'private'
    END`,
    ownerName: sql<string | null>`(SELECT u."name" FROM "users" u WHERE u."id" = "artifacts"."owner_id")`,
    ownerAvatarUrl: sql<string | null>`(SELECT u."avatar_url" FROM "users" u WHERE u."id" = "artifacts"."owner_id")`,
    // 最後に直した人（T2a-11）。人はその人、エージェントは頼んだ人の名前とアイコン。
    lastEditorShownId: sql<string | null>`CASE "artifacts"."last_editor_via"
      WHEN 'session' THEN "artifacts"."last_editor_user_id"
      WHEN 'api_key' THEN COALESCE("artifacts"."last_editor_requested_by", "artifacts"."last_editor_user_id")
      WHEN 'oauth' THEN COALESCE("artifacts"."last_editor_requested_by", "artifacts"."last_editor_user_id")
    END`,
    lastEditorName: sql<string | null>`(SELECT u."name" FROM "users" u WHERE u."id" = CASE "artifacts"."last_editor_via"
      WHEN 'session' THEN "artifacts"."last_editor_user_id"
      ELSE COALESCE("artifacts"."last_editor_requested_by", "artifacts"."last_editor_user_id")
    END)`,
    lastEditorAvatarUrl: sql<
      string | null
    >`(SELECT u."avatar_url" FROM "users" u WHERE u."id" = CASE "artifacts"."last_editor_via"
      WHEN 'session' THEN "artifacts"."last_editor_user_id"
      ELSE COALESCE("artifacts"."last_editor_requested_by", "artifacts"."last_editor_user_id")
    END)`,
    // エージェントの名前: OAuth のクライアントの名前（公の名前）は、だれにでも。API キーの名前（持ち主が自由に付ける
    // ラベル）は、組織の今のメンバーにだけ（ゲストには null。コードレビュー1回目の気づいた点 2）。
    lastEditorAgentName: sql<string | null>`CASE "artifacts"."last_editor_via"
      WHEN 'api_key' THEN CASE WHEN ${isMember}
        THEN (SELECT k."name" FROM "api_keys" k WHERE k."id" = "artifacts"."last_editor_credential_id") ELSE NULL END
      WHEN 'oauth' THEN (SELECT g."client_name" FROM "oauth_grants" g WHERE g."id" = "artifacts"."last_editor_credential_id")
      ELSE NULL
    END`,
  }
}

/** 一覧・1件の読みで選ぶ列（名前は重ねない。D1 は、batch の結果を列の名前で返す）。 */
function columns(userId: string, now: number) {
  const row = rowSql(userId, now)
  return {
    id: artifacts.id,
    orgId: artifacts.orgId,
    ownerId: artifacts.ownerId,
    kind: artifacts.kind,
    title: artifacts.title,
    pageWidth: artifacts.pageWidth,
    metaRev: artifacts.metaRev,
    currentVersion: artifacts.currentVersion,
    copiedFromArtifactId: artifacts.copiedFromArtifactId,
    copiedFromVersion: artifacts.copiedFromVersion,
    createdAt: artifacts.createdAt,
    updatedAt: artifacts.updatedAt,
    deletedAt: artifacts.deletedAt,
    visibleFolderId: row.folderId.as('visible_folder_id'),
    pinnedAt: row.pinnedAt.as('pinned_at'),
    sharing: row.sharing.as('sharing'),
    ownerName: row.ownerName.as('owner_name'),
    ownerAvatarUrl: row.ownerAvatarUrl.as('owner_avatar_url'),
    lastEditedAt: artifacts.lastEditedAt,
    lastEditorVia: artifacts.lastEditorVia,
    lastEditorShownId: row.lastEditorShownId.as('last_editor_shown_id'),
    lastEditorName: row.lastEditorName.as('last_editor_name'),
    lastEditorAvatarUrl: row.lastEditorAvatarUrl.as('last_editor_avatar_url'),
    lastEditorAgentName: row.lastEditorAgentName.as('last_editor_agent_name'),
  }
}

/**
 * 最後に直した人（T2a-11）。`kind` が `agent` なら、`userId`・`name`・`avatarUrl` は**頼んだ人**のもので、`agentName` は
 * エージェントの名前（無ければ null）。名前は表示名だけ（空白だけなら null。メールは代わりに出さない）。
 */
export interface LastEditorView {
  kind: 'person' | 'agent'
  userId: string
  name: string | null
  avatarUrl: string | null
  agentName?: string | null
}

/** API が返す、文書・ボード1つの形（一覧の行も、1件の読みも同じ）。 */
export interface ArtifactView {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  /** フォルダ。いちばん上なら null。ゲストには、いつも null。 */
  folderId: string | null
  /** 自分の役割。 */
  role: ArtifactRole
  owner: { id: string; name: string | null; avatarUrl: string | null }
  /** 自分がピン留めしているか（自分だけの印）。 */
  pinned: boolean
  pinnedAt: string | null
  /** 題・フォルダ・共有を変えるたびに進む番号。題とフォルダを変えるときに添える。 */
  metaRev: number
  /** 保存済みのいちばん新しい版の番号。まだ無ければ 0。 */
  currentVersion: number
  /** 見られる人（持ち主にだけ。4値）。 */
  sharing?: ArtifactSharing
  /** 複製元（持ち主にだけ。元が完全に消えていれば、`artifactId` は null）。 */
  copiedFrom?: { artifactId: string | null; version: number | null }
  url: string
  createdAt: string
  updatedAt: string
  /** 最後に直した人（T2a-11）。移行 0004 の前に作られて、まだ直されていないものは null（画面は持ち主を出す）。 */
  lastEditedBy: LastEditorView | null
  /** 最後に直した時刻（本文、または作った時）。`lastEditedBy` が null なら null。 */
  lastEditedAt: string | null
  /** 文書のページの幅（T2b-13。文書だけ。見られる人の全員に返す。決めていなければ `normal`）。 */
  pageWidth?: PageWidth
}

/** 行の5つの値から、最後に直した人を作る（形が揃わなければ null）。 */
export function lastEditorView(row: {
  lastEditedAt: number | null
  lastEditorVia: string | null
  lastEditorShownId: string | null
  lastEditorName: string | null
  lastEditorAvatarUrl: string | null
  lastEditorAgentName: string | null
}): LastEditorView | null {
  if (row.lastEditedAt === null || row.lastEditorShownId === null) return null
  if (row.lastEditorVia === 'session') {
    return {
      kind: 'person',
      userId: row.lastEditorShownId,
      name: displayName(row.lastEditorName),
      avatarUrl: row.lastEditorAvatarUrl,
    }
  }
  if (row.lastEditorVia === 'api_key' || row.lastEditorVia === 'oauth') {
    return {
      kind: 'agent',
      userId: row.lastEditorShownId,
      name: displayName(row.lastEditorName),
      avatarUrl: row.lastEditorAvatarUrl,
      agentName: displayName(row.lastEditorAgentName),
    }
  }
  return null
}

/**
 * 作った直後の答えの、最後に直した人の欄（作った人。名前は、答えの中では分からないので null。一覧を読み直せば出る）。
 */
export function creatorFields(person: Person, at: number) {
  return {
    lastEditedAt: at,
    lastEditorVia: person.via as Person['via'] | null,
    lastEditorShownId: person.userId as string | null,
    lastEditorName: null as string | null,
    lastEditorAvatarUrl: null as string | null,
    lastEditorAgentName: null as string | null,
  }
}

export function toArtifactView(row: ArtifactRow, role: ArtifactRole, publicOrigin: string): ArtifactView {
  const view: ArtifactView = {
    id: row.id,
    orgId: row.orgId,
    kind: row.kind,
    title: row.title,
    folderId: row.visibleFolderId,
    role,
    // 表示名の決まり（SPEC 6.1）: 空白だけの名前は名前なし（null）。メールは代わりに出さない。
    owner: { id: row.ownerId, name: displayName(row.ownerName), avatarUrl: row.ownerAvatarUrl },
    pinned: row.pinnedAt !== null,
    pinnedAt: row.pinnedAt === null ? null : iso(row.pinnedAt),
    metaRev: row.metaRev,
    currentVersion: row.currentVersion,
    url: artifactUrl(publicOrigin, row.kind, row.id),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    lastEditedBy: null,
    lastEditedAt: null,
  }
  if (row.kind === 'doc') view.pageWidth = pageWidthOf(row.pageWidth)
  const editor = lastEditorView(row)
  if (editor && row.lastEditedAt !== null) {
    view.lastEditedBy = editor
    view.lastEditedAt = iso(row.lastEditedAt)
  }
  if (role === 'owner') {
    view.sharing = row.sharing ?? 'private'
    if (row.copiedFromArtifactId !== null || row.copiedFromVersion !== null) {
      view.copiedFrom = { artifactId: row.copiedFromArtifactId, version: row.copiedFromVersion }
    }
  }
  return view
}

/** 1件の読みに相乗りさせる文（権限の材料集め `collectFacts` の `extras` に渡す。行が無くても失敗しない）。 */
export function artifactRowStatement(db: DrizzleD1Database, person: Person, artifactId: string, now: number) {
  return db.select(columns(person.userId, now)).from(artifacts).where(eq(artifacts.id, artifactId)).limit(1)
}

/** 表から読んだ1行（行ごとの印つき）。 */
export type ArtifactRow = Awaited<ReturnType<typeof artifactRowStatement>>[number]

export interface ListQuery {
  filter: ListFilter
  sort: ListSort
  /** 検索の言葉（題）。 */
  q: string | null
  kind: ArtifactKind | null
  /** フォルダ。`'none'` は、いちばん上。 */
  folderId: string | 'none' | null
  orgId: string | null
  /**
   * `orgId` に加えて、自分がゲストとしてだけ居る組織のものも出す（TK-1b。SPEC v08 2f 章 F6 の 3: ゲストとして見えるものは
   * 「共有されたもの」に、全部の組織をまとめて出す。今の組織を替えても同じ）。`orgId` が無いときは意味が無い（もとから全部）。
   */
  guestOrgs?: boolean
  /** 答えに、ページに出てくる組織（ID・名前・種類）の `orgs` を付ける（HTTP の一覧は画面が、ほかの組織のものに組織の名前を添える。TK-1b。道具 `list_artifacts` は行ごとの `org` を作る。TK-1c）。 */
  withOrg?: boolean
  updatedAfter?: number | null
  limit: number
  cursor: Cursor | null
}

export interface Page<T> {
  items: T[]
  /** 次のページの印。無ければ null。 */
  nextCursor: string | null
}

/** その組織か、自分がゲストとしてだけ居る組織のものか（TK-1b）。 */
function orgOrGuestOrgsSql(orgId: string, userId: string): SQL {
  return sql`("artifacts"."org_id" = ${orgId} OR "artifacts"."org_id" IN (
    SELECT gm."org_id" FROM "org_members" gm
    WHERE gm."user_id" = ${userId} AND gm."removed_at" IS NULL AND gm."role" = 'guest'
  ))`
}

/** 一覧のページに出てくる組織（`withOrg` のとき。TK-1b。行の形は1件の読みと同じに保つため、行には付けない）。 */
export interface ListedOrg {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
}

function orgsOfPage(rows: readonly { orgId: string; orgName: string | null; orgKind: string | null }[]): ListedOrg[] {
  const seen = new Map<string, ListedOrg>()
  for (const r of rows) {
    if (seen.has(r.orgId)) continue
    const kind = r.orgKind === 'instance' || r.orgKind === 'personal' ? r.orgKind : 'team'
    // 人ごとの組織の名前は出さない（作った時の人の名前のまま残りうる。公開リンクの orgName と同じ扱い。TK-1b のレビュー）。
    seen.set(r.orgId, { id: r.orgId, name: kind === 'personal' ? '' : (r.orgName ?? ''), kind })
  }
  return [...seen.values()]
}

/** 権限のあるものの一覧。**D1 への問い合わせは1回。** */
export async function listArtifacts(
  db: DrizzleD1Database,
  person: Person,
  query: ListQuery,
  now: number,
  publicOrigin: string,
): Promise<Page<ArtifactView> & { orgs?: ListedOrg[] }> {
  const userId = person.userId
  const visible = visibleArtifacts(person, now)
  const row = rowSql(userId, now)
  const where: (SQL | undefined)[] = [visible.where]

  if (query.filter === 'mine') where.push(sql`"artifacts"."owner_id" = ${userId}`)
  if (query.filter === 'shared') where.push(sql`"artifacts"."owner_id" <> ${userId}`)
  if (query.filter === 'pinned' || query.sort === 'pinned') where.push(sql`${row.pinnedAt} IS NOT NULL`)
  if (query.q !== null) where.push(sql`instr(lower("artifacts"."title"), lower(${query.q})) > 0`)
  if (query.kind !== null) where.push(eq(artifacts.kind, query.kind))
  if (query.updatedAfter != null) where.push(sql`"artifacts"."updated_at" > ${query.updatedAfter}`)
  if (query.orgId !== null) {
    where.push(query.guestOrgs ? orgOrGuestOrgsSql(query.orgId, userId) : eq(artifacts.orgId, query.orgId))
  }
  if (query.folderId === 'none') where.push(and(row.isMember, sql`"artifacts"."folder_id" IS NULL`))
  else if (query.folderId !== null) where.push(sql`${row.folderId} = ${query.folderId}`)

  // 並び。同じ値のものは、ID で順を決める。
  const key: SQL =
    query.sort === 'pinned'
      ? row.pinnedAt
      : query.sort === 'title'
        ? sql`"artifacts"."title"`
        : query.sort === 'created'
          ? sql`"artifacts"."created_at"`
          : sql`"artifacts"."updated_at"`
  const ascending = query.sort === 'title'
  if (query.cursor) {
    const { v, id } = query.cursor
    where.push(
      ascending
        ? sql`(${key} > ${v} OR (${key} = ${v} AND "artifacts"."id" > ${id}))`
        : sql`(${key} < ${v} OR (${key} = ${v} AND "artifacts"."id" < ${id}))`,
    )
  }
  const order = ascending
    ? [sql`${key} ASC`, sql`"artifacts"."id" ASC`]
    : [sql`${key} DESC`, sql`"artifacts"."id" DESC`]

  const rows = await db
    .select({
      ...columns(userId, now),
      role: visible.role.as('role'),
      orgName: sql<string | null>`(SELECT o."name" FROM "orgs" o
        WHERE o."id" = "artifacts"."org_id")`.as('org_name'),
      orgKind: sql<string | null>`(SELECT o."kind" FROM "orgs" o
        WHERE o."id" = "artifacts"."org_id")`.as('org_kind'),
    })
    .from(artifacts) // 別名を付けない（条件の中で "artifacts" という名前を使っている）
    .where(and(...where))
    .orderBy(...order)
    .limit(query.limit + 1)

  const page = rows.slice(0, query.limit)
  const last = page[page.length - 1]
  const more = rows.length > query.limit && last !== undefined
  const sortValue = (r: (typeof rows)[number]): number | string =>
    query.sort === 'pinned'
      ? (r.pinnedAt ?? 0)
      : query.sort === 'title'
        ? r.title
        : query.sort === 'created'
          ? r.createdAt
          : r.updatedAt
  return {
    // 条件を通った行は、役割が必ず入っている（`visible.where` が、役割の無い行を落とす）。
    items: page.map((r) => toArtifactView(r, r.role as ArtifactRole, publicOrigin)),
    ...(query.withOrg ? { orgs: orgsOfPage(page) } : {}),
    nextCursor: more ? encodeCursor({ s: query.sort, v: sortValue(last), id: last.id }) : null,
  }
}

/** ごみ箱の中の1つ。 */
export interface TrashView {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  deletedAt: string
  /** この時刻を過ぎると、戻せなくなり、定期の処理が完全に消す。 */
  purgeAt: string
}

/** ごみ箱の一覧（自分が持ち主で、まだ戻せるもの）。新しく入れた順。 */
export async function listTrash(
  db: DrizzleD1Database,
  person: Person,
  query: { limit: number; cursor: Cursor | null; orgId?: string | null },
  now: number,
): Promise<Page<TrashView>> {
  const where: SQL[] = [ownedTrashWhere(person, now), restorableTrashSql(now)]
  if (query.orgId != null) where.push(orgOrGuestOrgsSql(query.orgId, person.userId))
  if (query.cursor) {
    const { v, id } = query.cursor
    where.push(sql`("artifacts"."deleted_at" < ${v} OR ("artifacts"."deleted_at" = ${v} AND "artifacts"."id" < ${id}))`)
  }
  const rows = await db
    .select({
      id: artifacts.id,
      orgId: artifacts.orgId,
      kind: artifacts.kind,
      title: artifacts.title,
      deletedAt: artifacts.deletedAt,
    })
    .from(artifacts)
    .where(and(...where))
    .orderBy(sql`"artifacts"."deleted_at" DESC`, sql`"artifacts"."id" DESC`)
    .limit(query.limit + 1)
  const page = rows.slice(0, query.limit)
  const last = page[page.length - 1]
  const more = rows.length > query.limit && last !== undefined
  return {
    items: page.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      kind: r.kind,
      title: r.title,
      deletedAt: iso(r.deletedAt ?? 0),
      purgeAt: iso(purgeAtOf(r.deletedAt ?? 0)),
    })),
    nextCursor: more ? encodeCursor({ s: 'deleted', v: last.deletedAt ?? 0, id: last.id }) : null,
  }
}
