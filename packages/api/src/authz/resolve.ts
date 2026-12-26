// 権限の判定の材料集め。**何人ぶん・何個ぶんでも、D1 への問い合わせは1回**（`db.batch` 1つ）。
// 判定そのものは ./access.ts（純粋な関数）。入口は ./index.ts。
//
// 元にしたもの: Glance の packages/api/src/lib/site-access.ts（MIT。NOTICE の 1.1）の
// 「材料を1つの batch で集め、呼ぶ側の文も同じ batch に相乗りさせる」作り。
//
// 決まり:
//   - **文の数は、人数にも個数にも比例しない。** ID の並びは、JSON の文字1つとして渡し、`json_each` で開く
//     （D1 は、1つの文に渡せる値が100個まで。並びを1つずつ渡すと、人数が増えたときに文を分けることになる。
//     https://developers.cloudflare.com/d1/sql-api/query-json/ の `IN (SELECT value FROM json_each(?))`）。
//     1つの値は 2 MB まで（D1 の上限）なので、ID は数万個まで。
//   - どの文も、**行が無くても失敗しない SELECT**。1つでも失敗すると batch 全体が失敗し、
//     「無い（404）」と「確かめられない（503）」を分けられなくなる。
//   - batch の中の文は、結果の列の名前が重ならないこと（D1 は batch の行を名前で返す。src/lib/d1.ts の決まり）。
//   - 時刻で切らない（期限は、判定の側が `now` と比べる。材料は、取り消していない共有を全部持ってくる）。
//   - 読むのは主のデータベースだけ（src/db/client.ts）。権限・共有・失効が、同じ1回の読みにそろう（SPEC 5.1）。

import { type SQL, and, eq, isNull, or, sql } from 'drizzle-orm'
import type { BatchItem, BatchResponse } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import { API_KEY_SCOPES, ARTIFACT_ACTION_RULES, type ArtifactAction, OAUTH_SCOPES, type Scope } from '@app/shared'
import {
  apiKeys,
  artifacts,
  folders,
  oauthGrants,
  orgMembers,
  orgs,
  projectMembers,
  projects,
  shares,
  users,
} from '../db/schema'
import { batchAll } from '../lib/d1'
import {
  type AccessFacts,
  type CredentialFact,
  type LinkFacts,
  type Principal,
  type ShareFact,
  buildFacts,
} from './access'
import { flagOn, orgFlagColumns, orgFlagOnSql } from './org-settings'

/** `列 IN (並び)`。並びは、JSON の文字1つとして渡す（値の数は、並びの長さによらず1つ）。 */
export function inJsonList(column: AnySQLiteColumn | SQL, ids: readonly string[]): SQL {
  return sql`${column} IN (SELECT value FROM json_each(${JSON.stringify([...new Set(ids)])}))`
}

export interface FactsQuery {
  /** 判定する相手（「誰か」をそのまま渡せる）。 */
  readonly principals: readonly Principal[]
  /** 判定する文書・ボード。 */
  readonly artifactIds?: readonly string[]
  /** 判定する組織（文書・ボードの組織と、フォルダの組織は、言わなくても入る）。 */
  readonly orgIds?: readonly string[]
  /** 判定するフォルダ（`decideFolder`）。文書・ボードの置き場のフォルダは、言わなくても入る。 */
  readonly folderIds?: readonly string[]
}

/** 材料を集める文。この順で `assembleFacts` に渡す。 */
function factsStatements(db: DrizzleD1Database, query: FactsQuery) {
  const userIds = query.principals.map((p) => p.userId)
  const artifactIds = query.artifactIds ?? []
  const orgIds = query.orgIds ?? []
  const folderIds = query.folderIds ?? []
  const apiKeyIds = query.principals.flatMap((p) => (p.via === 'api_key' ? [p.credentialId] : []))
  const grantIds = query.principals.flatMap((p) => (p.via === 'oauth' ? [p.credentialId] : []))
  // 文ごとに、条件を作り直す（drizzle の文は、自分の SQL のかけらを持つ）。
  const artifactOrgs = () =>
    db.select({ orgId: artifacts.orgId }).from(artifacts).where(inJsonList(artifacts.id, artifactIds))
  // 材料に要るフォルダ: 判定するフォルダと、文書・ボードの置き場（表の名前つきの文字で書く。下の artifactRoleSql の説明）。
  const wantedFolders = () => sql`(${inJsonList(sql`"folders"."id"`, folderIds)} OR "folders"."id" IN (
    SELECT "artifacts"."folder_id" FROM "artifacts" WHERE ${inJsonList(sql`"artifacts"."id"`, artifactIds)}
  ))`
  const folderOrgs = () => sql`(SELECT "folders"."org_id" FROM "folders" WHERE ${wantedFolders()})`
  // そのフォルダが入っているプロジェクト（いちばん上のフォルダ）。`project_id` が空の、いちばん上のフォルダは自分。
  const wantedProjects = () =>
    sql`(SELECT COALESCE("folders"."project_id", CASE WHEN "folders"."parent_id" IS NULL THEN "folders"."id" END)
      FROM "folders" WHERE ${wantedFolders()})`

  const userRows = db
    .select({ id: users.id, isActive: users.isActive })
    .from(users)
    .where(inJsonList(users.id, userIds))
  const artifactRows = db
    .select({
      id: artifacts.id,
      orgId: artifacts.orgId,
      ownerId: artifacts.ownerId,
      kind: artifacts.kind,
      deletedAt: artifacts.deletedAt,
      metaRev: artifacts.metaRev,
      currentVersion: artifacts.currentVersion,
      folderId: artifacts.folderId,
    })
    .from(artifacts)
    .where(inJsonList(artifacts.id, artifactIds))
  const orgRows = db
    .select({
      id: orgs.id,
      externalSharingEnabled: orgs.externalSharingEnabled,
      // 管理者の設定（TC-3）。読むのは ./org-settings.ts の列だけ。
      agentsEnabled: orgFlagColumns.agentsEnabled,
    })
    .from(orgs)
    .where(or(inJsonList(orgs.id, orgIds), sql`${orgs.id} IN ${artifactOrgs()}`, sql`${orgs.id} IN ${folderOrgs()}`))
  const membershipRows = db
    .select({
      orgId: orgMembers.orgId,
      userId: orgMembers.userId,
      role: orgMembers.role,
      removedAt: orgMembers.removedAt,
    })
    .from(orgMembers)
    .where(
      and(
        inJsonList(orgMembers.userId, userIds),
        or(
          inJsonList(orgMembers.orgId, orgIds),
          sql`${orgMembers.orgId} IN ${artifactOrgs()}`,
          sql`${orgMembers.orgId} IN ${folderOrgs()}`,
        ),
      ),
    )
  // 取り消していない共有。利用者あては、判定する相手の分だけ。組織あてと公開リンクは全部
  // （公開リンクの印のハッシュは持ってこない）。
  const shareRows = db
    .select({
      artifactId: shares.artifactId,
      subjectType: shares.subjectType,
      subjectId: shares.subjectId,
      role: shares.role,
      pinnedVersion: shares.pinnedVersion,
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
    })
    .from(shares)
    .where(
      and(
        inJsonList(shares.artifactId, artifactIds),
        isNull(shares.revokedAt),
        or(
          and(eq(shares.subjectType, 'user'), inJsonList(shares.subjectId, userIds)),
          sql`${shares.subjectType} IN ('org', 'link')`,
        ),
      ),
    )
  // 鍵と許可は、保存してあるままの文字で持ってくる（`scopes` を JSON として読めるかは、こちらで確かめる。
  // 読めない行で batch が失敗しないように、列を文字のまま取る）。
  const apiKeyRows = db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      scopesText: sql<string>`${apiKeys.scopes}`.as('scopes_text'),
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(inJsonList(apiKeys.id, apiKeyIds))
  const grantRows = db
    .select({
      id: oauthGrants.id,
      userId: oauthGrants.userId,
      orgId: oauthGrants.orgId,
      clientId: oauthGrants.clientId,
      scopesText: sql<string>`${oauthGrants.scopes}`.as('scopes_text'),
      expiresAt: oauthGrants.expiresAt,
      revokedAt: oauthGrants.revokedAt,
    })
    .from(oauthGrants)
    .where(inJsonList(oauthGrants.id, grantIds))

  // フォルダ・プロジェクト・プロジェクトのメンバー（SPEC_projects）。2つの表の `id` などは、名前を付け直す
  // （batch の結果は、列の名前で返る。ほかの文と同じ名前でも、文ごとなので重ならないが、読みやすさのため）。
  const folderRows = db
    .select({
      id: sql<string>`"folders"."id"`.as('folder_row_id'),
      orgId: sql<string>`"folders"."org_id"`.as('folder_org_id'),
      parentId: sql<string | null>`"folders"."parent_id"`.as('folder_parent_id'),
      projectId: sql<string | null>`"folders"."project_id"`.as('folder_project_id'),
    })
    .from(folders)
    .where(sql`${wantedFolders()} OR "folders"."id" IN ${wantedProjects()}`)
  // 管理の人が居るか: 外されていない `manager` で、今もその組織に居て、有効な利用者（`project.manager.appoint`）。
  const projectRows = db
    .select({
      folderId: projects.folderId,
      sharedAt: projects.sharedAt,
      pausedAt: projects.pausedAt,
      orgRole: sql<string | null>`"projects"."org_role"`.as('project_org_role'),
      hasManager: sql<number>`EXISTS (
        SELECT 1 FROM "project_members" pm
        JOIN "folders" pf ON pf."id" = pm."project_id"
        JOIN "org_members" om ON om."org_id" = pf."org_id" AND om."user_id" = pm."user_id" AND om."removed_at" IS NULL
        JOIN "users" pu ON pu."id" = pm."user_id" AND pu."is_active" = 1
        WHERE pm."project_id" = "projects"."folder_id" AND pm."role" = 'manager' AND pm."removed_at" IS NULL
      )`.as('project_has_manager'),
    })
    .from(projects)
    .where(sql`"projects"."folder_id" IN ${wantedProjects()}`)
  const projectMemberRows = db
    .select({
      projectId: projectMembers.projectId,
      userId: sql<string>`"project_members"."user_id"`.as('project_member_user_id'),
      role: sql<string>`"project_members"."role"`.as('project_member_role'),
      removedAt: sql<number | null>`"project_members"."removed_at"`.as('project_member_removed_at'),
    })
    .from(projectMembers)
    .where(
      and(
        inJsonList(sql`"project_members"."user_id"`, userIds),
        sql`"project_members"."project_id" IN ${wantedProjects()}`,
      ),
    )

  return [
    userRows,
    artifactRows,
    orgRows,
    membershipRows,
    shareRows,
    apiKeyRows,
    grantRows,
    folderRows,
    projectRows,
    projectMemberRows,
  ] as const
}

/** 材料を集める文の数。人数・個数によらず、いつも同じ。 */
export const FACTS_STATEMENT_COUNT = 10

type FactsRows = BatchResponse<ReturnType<typeof factsStatements>>

function parseScopes(text: unknown): unknown {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    // 読めない欄は、読めないまま渡す（判定の側が、通さない）。
    return null
  }
}

function assembleFacts(rows: FactsRows): AccessFacts {
  const [
    userRows,
    artifactRows,
    orgRows,
    membershipRows,
    shareRows,
    apiKeyRows,
    grantRows,
    folderRows,
    projectRows,
    projectMemberRows,
  ] = rows
  const credentials: CredentialFact[] = [
    ...apiKeyRows.map((k) => ({
      id: k.id,
      kind: 'api_key' as const,
      userId: k.userId,
      scopes: parseScopes(k.scopesText),
      expiresAt: k.expiresAt,
      revokedAt: k.revokedAt,
      orgId: null,
      clientId: null,
    })),
    ...grantRows.map((g) => ({
      id: g.id,
      kind: 'oauth' as const,
      userId: g.userId,
      scopes: parseScopes(g.scopesText),
      expiresAt: g.expiresAt,
      revokedAt: g.revokedAt,
      orgId: g.orgId,
      clientId: g.clientId,
    })),
  ]
  return buildFacts({
    users: userRows,
    artifacts: artifactRows,
    orgs: orgRows.map((o) => ({
      id: o.id,
      externalSharingEnabled: o.externalSharingEnabled,
      agentsEnabled: flagOn(o.agentsEnabled),
    })),
    memberships: membershipRows,
    shares: shareRows satisfies readonly ShareFact[],
    credentials,
    folders: folderRows,
    projects: projectRows.map((p) => ({ ...p, hasManager: Number(p.hasManager) === 1 })),
    projectMembers: projectMemberRows,
  })
}

/**
 * 材料を集める。**D1 への問い合わせは1回**（`db.batch` 1つ）。
 * `extras` に自分の文を渡すと、同じ1回に相乗りする（結果は `extras` に、同じ順・同じ型で返る）。
 * 相乗りさせる文は、失敗しない SELECT にする（このファイルの頭の決まり）。
 */
export async function collectFacts<T extends readonly BatchItem<'sqlite'>[]>(
  db: DrizzleD1Database,
  query: FactsQuery,
  ...extras: [...T]
): Promise<{ facts: AccessFacts; extras: BatchResponse<T> }> {
  const statements = factsStatements(db, query)
  const rows = await batchAll(db, [...statements, ...extras])
  return {
    facts: assembleFacts(rows.slice(0, statements.length) as unknown as FactsRows),
    // 文を1つの並びにつないだので、後ろの分の型は、ここで付け直す（結果は文の順に返る）。
    extras: rows.slice(statements.length) as unknown as BatchResponse<T>,
  }
}

// ---------------------------------------------------------------------------------------------
// 公開リンク
// ---------------------------------------------------------------------------------------------

/**
 * 公開リンクの材料を、印のハッシュから引く。**問い合わせは1回。**
 * 共有・文書・組織・「見せる版が版の表にあるか」を、1つの文で読む（別々に読むと、間で取り消されうる）。
 */
export async function collectLinkFacts<T extends readonly BatchItem<'sqlite'>[]>(
  db: DrizzleD1Database,
  linkTokenHash: string,
  ...extras: [...T]
): Promise<{ facts: LinkFacts | null; extras: BatchResponse<T> }> {
  const link = db
    .select({
      // 2つの表の `id` は、名前を付け直す（batch の結果は、列の名前で返る。同じ名前は1つにつぶれる）。
      shareId: sql<string>`${shares.id}`.as('share_id'),
      subjectType: shares.subjectType,
      role: shares.role,
      pinnedVersion: shares.pinnedVersion,
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
      artifactId: sql<string>`${artifacts.id}`.as('artifact_id'),
      artifactDeletedAt: artifacts.deletedAt,
      currentVersion: artifacts.currentVersion,
      externalSharingEnabled: orgs.externalSharingEnabled,
      // 管理者の設定（TC-3）と、種類（ページの公開リンクを止める）。
      publicLinksEnabled: orgFlagColumns.publicLinksEnabled,
      pagesEnabled: orgFlagColumns.pagesEnabled,
      kind: artifacts.kind,
      // 組織（プランを下げた後に越えた公開リンクを止める。TK-2。routes/public.ts）。
      orgId: artifacts.orgId,
      // 表の名前つきの文字で書く（理由は、下の artifactRoleSql の説明）。
      versionExists: sql<number>`EXISTS (
        SELECT 1 FROM "versions"
        WHERE "versions"."artifact_id" = "artifacts"."id"
          AND "versions"."version_no" = COALESCE("shares"."pinned_version", "artifacts"."current_version")
      )`.as('version_exists'),
    })
    .from(shares)
    .innerJoin(artifacts, eq(artifacts.id, shares.artifactId))
    .innerJoin(orgs, eq(orgs.id, artifacts.orgId))
    .where(and(eq(shares.linkTokenHash, linkTokenHash), eq(shares.subjectType, 'link')))
    .limit(1)
  const [rows, ...rest] = await batchAll(db, [link, ...extras])
  const row = (rows as Awaited<typeof link>)[0]
  return {
    facts: row
      ? {
          ...row,
          publicLinksEnabled: flagOn(row.publicLinksEnabled),
          pagesEnabled: flagOn(row.pagesEnabled),
          versionExists: Number(row.versionExists) === 1,
        }
      : null,
    extras: rest as unknown as BatchResponse<T>,
  }
}

// ---------------------------------------------------------------------------------------------
// 一覧用: 「権限のあるものだけ」を、1つの問い合わせの中で絞る
// ---------------------------------------------------------------------------------------------

/** 一覧の問い合わせに足す条件と、役割の列。 */
export interface VisibleArtifacts {
  /** `WHERE` に足す条件。権限のあるもの（ごみ箱の外）だけが残る。 */
  readonly where: SQL
  /** 効いている役割（'owner'／'editor'／'commenter'／'viewer'）。`select` に足すときは `.as('role')` を付ける。 */
  readonly role: SQL<string | null>
}

/**
 * 効いている役割を、SQL で出す（`artifacts` の表を、別名を付けずに引いている問い合わせの中で使う）。
 * **決まりは ./access.ts の `effectiveRole` と同じ**（有効な利用者、今の所属、持ち主か生きている共有か共有のプロジェクトの
 * 役割。ゲストは、外部共有がオンの間の、その人あての共有とプロジェクトのメンバーの役割だけ。ごみ箱の中は NULL）。2つが同じ答えになることを、テスト（list.test.ts）が、でたらめに作った場面で見張る。
 *
 * 列は、表の名前つきの文字で書いてある（`"artifacts"."id"`）。Drizzle の列（`${artifacts.id}`）を使うと、
 * SELECT の中では表の名前が外れて `"id"` になり、内側の問い合わせで別の表の `id` を指してしまう
 * （WHERE では外れないので、絞り込みは合うのに役割だけ空になる。list.test.ts が見張る）。
 * 表や列の名前を変えたら、ここも直す。
 */
export function artifactRoleSql(userId: string, now: number): SQL<string | null> {
  // m は、その文書・ボードの組織での、今の所属（外された人は、行が当たらないので NULL になる）。
  //   メンバー以上 … 持ち主なら owner。そうでなければ、その人あて・組織の全員あての共有と、共有のプロジェクトの役割の
  //                  いちばん強いもの。
  //   ゲスト       … 組織の外部共有がオンの間だけ、その人あての共有と、プロジェクトのメンバーの役割のいちばん強いもの。
  // 強さは数で比べる（3 = 編集、2 = コメント、1 = 閲覧、0 = なし）。2つの数の大きいほうを、役割の言葉に戻す。
  return sql<string | null>`(CASE
    WHEN "artifacts"."deleted_at" IS NOT NULL THEN NULL
    WHEN NOT EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = ${userId} AND "users"."is_active" = 1) THEN NULL
    ELSE (
      SELECT CASE
        WHEN m."role" IN ('member', 'admin', 'owner') AND "artifacts"."owner_id" = ${userId} THEN 'owner'
        WHEN m."role" NOT IN ('member', 'admin', 'owner', 'guest') THEN NULL
        WHEN m."role" = 'guest' AND NOT EXISTS (
          SELECT 1 FROM "orgs" WHERE "orgs"."id" = "artifacts"."org_id" AND "orgs"."external_sharing_enabled" = 1
        ) THEN NULL
        ELSE (
          CASE MAX(
            COALESCE((
              SELECT MAX(CASE "shares"."role" WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)
              FROM "shares"
              WHERE "shares"."artifact_id" = "artifacts"."id"
                AND "shares"."revoked_at" IS NULL
                AND ("shares"."expires_at" IS NULL OR (typeof("shares"."expires_at") IN ('integer', 'real') AND "shares"."expires_at" > ${now}))
                AND "shares"."pinned_version" IS NULL
                AND (
                  ("shares"."subject_type" = 'user' AND "shares"."subject_id" = ${userId})
                  OR ("shares"."subject_type" = 'org' AND "shares"."subject_id" = "artifacts"."org_id" AND m."role" <> 'guest')
                )
            ), 0),
            ${projectRankSql(userId)}
          )
            WHEN 3 THEN 'editor' WHEN 2 THEN 'commenter' WHEN 1 THEN 'viewer' ELSE NULL END
        )
      END
      FROM "org_members" m
      WHERE m."org_id" = "artifacts"."org_id" AND m."user_id" = ${userId} AND m."removed_at" IS NULL
    )
  END)`
}

/**
 * 共有のプロジェクトからの強さ（0〜3）。`artifactRoleSql` の中だけで使う（外の `m` は、今の所属の行）。
 * **決まりは ./access.ts の `projectItemRole` と同じ**: 項目のフォルダ（同じ組織）の `project_id` が指すプロジェクト
 * （いちばん上のフォルダも同じ組織）が、
 * `shared_at` が入っていて `paused_at` が空のときだけ。外されていないメンバーの役割（`manager` は編集と同じ 3）と、
 * 「組織の全員」の役割（ゲストには当てない）の大きいほう。知らない言葉は 0。
 *
 * 速さのため（SPEC_projects 11.2）: 置き場の無い項目と、生きている共有のプロジェクトが1つも無いときは、行ごとの
 * 引き当てをしない（後の条件は、相関の無い問い合わせなので、文ごとに1回だけ数えられる）。答えは変わらない（どちらも 0）。
 */
function projectRankSql(userId: string): SQL {
  return sql`CASE WHEN "artifacts"."folder_id" IS NULL
    OR NOT EXISTS (SELECT 1 FROM "projects" WHERE "projects"."shared_at" IS NOT NULL AND "projects"."paused_at" IS NULL)
    THEN 0 ELSE COALESCE((
    SELECT MAX(
      COALESCE((
        SELECT CASE pm."role" WHEN 'manager' THEN 3 WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END
        FROM "project_members" pm
        WHERE pm."project_id" = p."folder_id" AND pm."user_id" = ${userId} AND pm."removed_at" IS NULL
      ), 0),
      CASE WHEN m."role" = 'guest' THEN 0
        ELSE (CASE p."org_role" WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END) END
    )
    FROM "folders" pf
    JOIN "folders" top ON top."id" = pf."project_id" AND top."org_id" = "artifacts"."org_id"
    JOIN "projects" p ON p."folder_id" = pf."project_id"
    WHERE pf."id" = "artifacts"."folder_id" AND pf."org_id" = "artifacts"."org_id"
      AND p."shared_at" IS NOT NULL AND p."paused_at" IS NULL
  ), 0) END`
}

/**
 * 鍵・許可が生きていて、要る範囲を持つこと（SQL）。セッションは、いつも真。
 *
 * **判定（./access.ts の `checkPrincipal`）が行ごと断る条件を、全部ここにも持つ。** 判定は、保存してある行の
 * 欄が1つでも読めなければ、その鍵・許可を通さない。一覧だけが通す、という差を作らない
 * （コードレビュー1回目の R1: 「要る言葉がある」だけを見ていて、知らない言葉が混ざった行を通していた）。
 *   - 取り消していない。期限が数で、まだ来ていない。
 *   - 持ち主が同じ。OAuth は、クライアントも同じ。組織に結びついた許可は、その組織の文書だけ。
 *   - `scopes` が JSON の並びで、**要素が全部、その道で持てる言葉**（API キーは `API_KEY_SCOPES`、OAuth は
 *     `OAUTH_SCOPES`）。知らない言葉、別の道の言葉、文字でない要素が1つでもあれば、通さない。
 *   - その並びに、要る言葉がある（「誰か」が持ってきた範囲にも、ある）。
 * list.test.ts が、壊れた行を混ぜた場面で、判定と同じ答えになることを見張る。
 */
function credentialLiveSql(
  principal: Principal,
  rule: { readonly scope: Scope | null; readonly orScope?: Scope },
  now: number,
): SQL {
  if (principal.via === 'session') return sql`1 = 1`
  return sql`(${credentialRowLiveSql(principal, rule, now)} AND ${agentsAllowedSql()})`
}

/**
 * その文書・ボードの組織で、エージェント（API キー・OAuth）を使えること（TC-3。管理者の設定）。
 * 判定（./access.ts の `agentsOff`）と同じ決まり。**判定と一覧の両方に入れないと、一覧から漏れる**（TK-0 の調べの
 * 「危ない所3」）。list.test.ts が、旗を混ぜた場面で、2つが同じ答えになることを見張る。
 */
const agentsAllowedSql = (): SQL => orgFlagOnSql(sql`"artifacts"."org_id"`, 'agents')

function credentialRowLiveSql(
  principal: Exclude<Principal, { via: 'session' }>,
  rule: { readonly scope: Scope | null; readonly orScope?: Scope },
  now: number,
): SQL {
  // 要る言葉: `scope` か、それに代わる `orScope`（T2b-2）。「誰か」が持ってきた範囲にある言葉だけを、保存した行で探す。
  const carried = principal.scopes as readonly Scope[]
  const wanted: Scope[] =
    rule.scope === null
      ? []
      : [rule.scope, ...(rule.orScope !== undefined ? [rule.orScope] : [])].filter((s) => carried.includes(s))
  if (rule.scope !== null && wanted.length === 0) return sql`1 = 0`
  // その道で持てる言葉（@app/shared の定義から作る。ここに言葉を書かない）。
  const allowed: readonly Scope[] = principal.via === 'api_key' ? API_KEY_SCOPES : OAUTH_SCOPES
  const allowedWords = sql.join(
    allowed.map((word) => sql`${word}`),
    sql`, `,
  )
  const hasScope =
    rule.scope === null
      ? sql`1 = 1`
      : sql`EXISTS (SELECT 1 FROM json_each(c."scopes") AS e WHERE e."value" IN (${sql.join(
          wanted.map((w) => sql`${w}`),
          sql`, `,
        )}))`
  // JSON でない文字に json_each を当てるとエラーになるので、先に json_valid で分ける（CASE は、上から順に見る）。
  const scopesReadable = sql`(CASE WHEN json_valid(c."scopes") THEN (
      json_type(c."scopes") = 'array'
      AND NOT EXISTS (
        SELECT 1 FROM json_each(c."scopes") AS e WHERE e."type" <> 'text' OR e."value" NOT IN (${allowedWords})
      )
      AND ${hasScope}
    ) ELSE 0 END) = 1`
  // 期限は、数（文字が入っていたら、読めない欄として通さない。SQLite は、文字を数より大きいと比べる）。
  const live = sql`c."revoked_at" IS NULL
      AND typeof(c."expires_at") IN ('integer', 'real') AND abs(c."expires_at") < 1e300 AND c."expires_at" > ${now}`
  if (principal.via === 'api_key') {
    return sql`EXISTS (
      SELECT 1 FROM "api_keys" c
      WHERE c."id" = ${principal.credentialId} AND c."user_id" = ${principal.userId}
        AND ${live} AND ${scopesReadable}
    )`
  }
  return sql`EXISTS (
    SELECT 1 FROM "oauth_grants" c
    WHERE c."id" = ${principal.credentialId} AND c."user_id" = ${principal.userId}
      AND ${live} AND ${scopesReadable}
      AND c."client_id" = ${principal.clientId} AND (c."org_id" IS NULL OR c."org_id" = "artifacts"."org_id")
  )`
}

/**
 * 一覧の問い合わせに足す条件。**権限のあるものだけ**が、1つの問い合わせで引ける（1件ずつ判定しない）。
 *
 *   const visible = visibleArtifacts(person, now)
 *   const rows = await db
 *     .select({ id: artifacts.id, title: artifacts.title, role: visible.role.as('role') })
 *     .from(artifacts)
 *     .where(and(visible.where, …自分の絞り込み…))
 *
 * `action` は、役割で決まる読む系の操作（既定は `artifact.read`）。承認つきの操作には使わない。
 * ごみ箱の一覧は、これを使わない（持ち主だけが見る。`ownedTrashWhere`）。
 */
export function visibleArtifacts(
  principal: Principal,
  now: number,
  action: ArtifactAction = 'artifact.read',
): VisibleArtifacts {
  const rule = ARTIFACT_ACTION_RULES[action]
  const role = artifactRoleSql(principal.userId, now)
  const viaRule = principal.via === 'session' ? 'allow' : principal.via === 'api_key' ? rule.apiKey : rule.oauth
  if (rule.minRole === null || rule.trashed || viaRule !== 'allow') return { where: sql`1 = 0`, role }
  const rank = sql`CASE ${role} WHEN 'owner' THEN 4 WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END`
  const needed = { viewer: 1, commenter: 2, editor: 3, owner: 4 }[rule.minRole]
  return { where: sql`(${rank} >= ${needed} AND ${credentialLiveSql(principal, rule, now)})`, role }
}

/**
 * ごみ箱の一覧の条件: 自分が持ち主で、今もその組織のメンバーで、ごみ箱の中のもの。
 * （ごみ箱の中のものは、持ち主が「戻す・完全に消す」だけ。./access.ts の決まりと同じ。）
 */
export function ownedTrashWhere(principal: Principal, now: number): SQL {
  const rule = ARTIFACT_ACTION_RULES['artifact.restore']
  const viaRule = principal.via === 'session' ? 'allow' : principal.via === 'api_key' ? rule.apiKey : rule.oauth
  if (viaRule !== 'allow') return sql`1 = 0`
  return sql`("artifacts"."deleted_at" IS NOT NULL AND "artifacts"."owner_id" = ${principal.userId}
    AND EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = ${principal.userId} AND "users"."is_active" = 1)
    AND EXISTS (
      SELECT 1 FROM "org_members"
      WHERE "org_members"."org_id" = "artifacts"."org_id" AND "org_members"."user_id" = ${principal.userId}
        AND "org_members"."removed_at" IS NULL AND "org_members"."role" IN ('member', 'admin', 'owner')
    )
    AND ${credentialLiveSql(principal, rule, now)})`
}
