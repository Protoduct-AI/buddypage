// 表の定義（Drizzle）。SPEC 5.2 の表の全部（24個）と、段2a で足した表（`questions`。T2a-10）。**このファイルと drizzle/ は T1-3 だけが触る。**
//
// 元にしたもの: Glance の packages/api/src/db/schema.ts（MIT。NOTICE の 1.1）の users・apiKeys・comments の
// 書き方と、試作D の auth/src/lib/ledger.ts の台帳の表。表の形は、役割・組織・版・台帳に合わせて
// 作り直した。持ってこなかった表: documents、change_log、events（利用状況）、site_summaries。
//
// このファイルの決まり:
// - 列の名前は snake_case（SPEC の書き方）。TypeScript の名前は camelCase。
// - ID は、アプリが作る文字（`crypto.randomUUID()`）。
// - **時刻は全部、整数のミリ秒（`Date.now()`）。** 期限の比べ方を1つにするため（文字の時刻は使わない）。
//   OAuth のライブラリは秒で持つので、台帳に入れるときに 1000 を掛ける。
// - 秘密（API キー、OAuth の券、公開リンクの印、同意の画面のブラウザーの印）は、**SHA-256 の16進（64字）
//   だけ**を持つ。元の値を入れる列は無い。
// - 言葉の決まった列（種類・役割・状態）は CHECK で縛る。SQLite は CHECK を後から変えられない（表の作り直しに
//   なる）ので、SPEC が先の段で足すと書いている言葉（page、group など）は、先に入れてある。使ってよい言葉は
//   @app/shared の定義（ARTIFACT_KINDS など）で、CHECK はその外側の網。
// - 「だれがしたか」は、4つの列で持つ（下の actorColumns）。「誰か」（src/types.ts の Person）の形そのまま。
// - 利用者（users）は消さない（`is_active` を 0 にする）。だから users への外部キーは、消すのを止める形
//   （既定の NO ACTION）。文書・ボード（artifacts）を完全に消すと、付いているものは一緒に消える（CASCADE）。
// - 書き換えない表（versions、audit_log）は、移行 0001 のトリガーで UPDATE を止めてある。

import { sql } from 'drizzle-orm'
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { LOGIN_PROVIDERS, isLoginProvider } from '../login-providers'

const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID())
const createdAt = () =>
  integer('created_at')
    .notNull()
    .$defaultFn(() => Date.now())
const updatedAt = () =>
  integer('updated_at')
    .notNull()
    .$defaultFn(() => Date.now())

/** SHA-256 の16進（小文字64字）かどうかの条件。 */
const isSha256Hex = (column: AnySQLiteColumn) => sql`length(${column}) = 64 AND ${column} NOT GLOB '*[^0-9a-f]*'`

// ---------------------------------------------------------------------------------------------
// 利用者と組織
// ---------------------------------------------------------------------------------------------

export { LOGIN_PROVIDERS, isLoginProvider }

/** 利用者。ログインの出どころと、その中の ID で1人に決まる。メールでは決めない。 */
export const users = sqliteTable(
  'users',
  {
    id: id(),
    /** ログインの出どころ。 */
    loginProvider: text('login_provider', { enum: LOGIN_PROVIDERS }).notNull(),
    /** 出どころの中の ID（Access の `sub`、クラウド版のログインの利用者の ID）。 */
    externalId: text('external_id').notNull(),
    /** 小文字にしたメール。クラウド版のログインのトークンにはメールが無いので、空のことがある（SPEC 9.3）。 */
    email: text('email'),
    /**
     * `email` を、ログインの提供元に最後に聞いた時刻（ミリ秒。TM-4）。クラウド版（差し込んだログイン）だけが書く（印にメールが無いので、
     * 提供元に聞いて、間を空けて読み直す。auth/verified-email.ts）。セルフホスト（Access）は毎回の印にメールがあるので、空のまま。
     * CHECK は付けない（0004 と同じ理由）。
     */
    emailCheckedAt: integer('email_checked_at'),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    /** 有効か。0 にした人は、何もできない（権限の判定が見る）。入り直しても 1 に戻らない。 */
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    deactivatedAt: integer('deactivated_at'),
    /**
     * 利用者ごとに覚える、画面の設定（一覧のタイル／リストなど。SPEC 4.2 の7）。JSON のオブジェクト。空なら既定。
     * 権限の意味は持たせない。
     */
    preferences: text('preferences', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * 退会して、完全に消し終えた時刻（TK-5。移行 0016）。入っていれば、名前・メール・アイコン・外の ID などは消してあり、
     * 行は ID だけを残す（監査の記録と、ほかの人の組織に残すコメントが、この ID を指すため。SPEC v08 の 2a 章 X3）。
     * 画面は、この人を「退会した人」と出す。CHECK は付けない（0004 と同じ理由）。
     */
    deletedAt: integer('deleted_at'),
  },
  (t) => [
    // 同じ出どころ・同じ ID の人は1人。同時に2回入っても、2人目は作れない（ensureUser が頼る）。
    uniqueIndex('users_identity_unq').on(t.loginProvider, t.externalId),
    // メールは一意にしない（出どころが違う同じメールを、同じ人にしないため）。探すための索引だけ。
    index('users_email').on(t.email),
    check('users_login_provider_chk', sql`${t.loginProvider} IN ('access', 'clerk')`),
    check('users_external_id_chk', sql`length(${t.externalId}) > 0`),
    check('users_is_active_chk', sql`${t.isActive} IN (0, 1)`),
    check(
      'users_preferences_chk',
      sql`${t.preferences} IS NULL OR (json_valid(${t.preferences}) AND json_type(${t.preferences}) = 'object')`,
    ),
  ],
)

/**
 * 組織。
 * - `instance`: セルフホストの、ただ1つの組織（1つしか作れない）。
 * - `personal`: クラウド版の、人ごとの組織（1人に1つ）。
 * - `team`: クラウド版のチームの組織（TK-1a。`POST /api/orgs` で作る。作った人が owner）。
 */
export const orgs = sqliteTable(
  'orgs',
  {
    id: id(),
    kind: text('kind', { enum: ['instance', 'personal', 'team'] }).notNull(),
    name: text('name').notNull(),
    /** `personal` のときの持ち主。 */
    personalOwnerId: text('personal_owner_id').references(() => users.id),
    /** 外部共有（公開リンク）を許すか。0 にすると、今ある公開リンクが止まる。1 に戻すと再開する（SPEC 9.1）。 */
    externalSharingEnabled: integer('external_sharing_enabled', { mode: 'boolean' }).notNull().default(true),
    // 管理者の設定（TC-3。移行 0013）。形と意味は @app/shared の org-settings.ts。**読むのは authz/org-settings.ts だけ**。
    // CHECK は付けない（SQLite は表の CHECK を後から足せず、作り直しになるため。0004 と同じ）。形は読む所が守る:
    // 1 でない値は「切」、'members' でない値は「管理者だけ」、読めないドメインの並びは「だれも招けない」（閉じる側）。
    /** 公開リンク。0 にすると、今ある公開リンクが止まり、新しく作れない。 */
    publicLinksEnabled: integer('public_links_enabled', { mode: 'boolean' }).notNull().default(true),
    /** ページの種類。0 にすると、新しく作れず、ページの公開リンクが止まる。 */
    pagesEnabled: integer('pages_enabled', { mode: 'boolean' }).notNull().default(true),
    /** エージェント（API キー・MCP）。0 にすると、この組織の文書などに届かない。 */
    agentsEnabled: integer('agents_enabled', { mode: 'boolean' }).notNull().default(true),
    /** だれが組織に人を招けるか（'admins'・'members'）。 */
    invitePolicy: text('invite_policy').notNull().default('admins'),
    /** 招ける相手のメールのドメイン（JSON の文字の並び）。空（NULL）なら制限なし。 */
    inviteDomains: text('invite_domains'),
    /** 公開の画面に出す通報の宛先（https の URL かメール）。空なら出さない。 */
    reportContact: text('report_contact'),
    // チームの組織（TK-1a。移行 0015）。人ごと・セルフホストの組織と、移行の前の組織は、どちらも空。
    /** 作った人（`team` だけ。作った時の記録で、権限ではない。権限は `org_members` の役割）。 */
    createdBy: text('created_by').references(() => users.id),
    /**
     * 消した時刻（`team` だけ。中身の無い組織を消したとき）。消すときは、同じ取引でメンバーの行を全部外し、生きている招待を
     * 取り消すので、権限の判定（所属を見る）と既定の組織の選び方は、この列を見なくても、消した組織を選ばない。
     */
    deletedAt: integer('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // セルフホストの組織は1つだけ。同時に2人が最初に入っても、2つ目は作れない。
    uniqueIndex('orgs_instance_unq').on(t.kind).where(sql`${t.kind} = 'instance'`),
    // 人ごとの組織は、1人に1つ。
    uniqueIndex('orgs_personal_owner_unq').on(t.personalOwnerId).where(sql`${t.personalOwnerId} IS NOT NULL`),
    check('orgs_kind_chk', sql`${t.kind} IN ('instance', 'personal', 'team')`),
    check('orgs_personal_owner_chk', sql`(${t.kind} = 'personal') = (${t.personalOwnerId} IS NOT NULL)`),
    check('orgs_external_sharing_chk', sql`${t.externalSharingEnabled} IN (0, 1)`),
  ],
)

/**
 * 組織のメンバー。外した人の行は消さず、`removed_at` を入れる（入り直しても、勝手に戻らないため）。
 * `guest` は先の段のための言葉（段1の権限の判定は、メンバーとして数えない）。
 */
export const orgMembers = sqliteTable(
  'org_members',
  {
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['member', 'admin', 'owner', 'guest'] }).notNull(),
    createdAt: createdAt(),
    /** 外した（脱退した）時刻。入っていれば、メンバーではない。 */
    removedAt: integer('removed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    index('org_members_user').on(t.userId),
    check('org_members_role_chk', sql`${t.role} IN ('member', 'admin', 'owner', 'guest')`),
  ],
)

// ---------------------------------------------------------------------------------------------
// 文書・ボードと、その周り
// ---------------------------------------------------------------------------------------------

/** フォルダ。組織のもの（メンバーが読み書きする）。 */
export const folders = sqliteTable(
  'folders',
  {
    id: id(),
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    name: text('name').notNull(),
    /** 親のフォルダ。子がいるフォルダは消せない（先に子を動かす）。 */
    parentId: text('parent_id').references((): AnySQLiteColumn => folders.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * プロジェクト（いちばん上のフォルダ）の ID の写し（SPEC_projects 5章）。いちばん上のフォルダは自分の ID。
     * 移行 0022 で、今の全部の行に入れた。**写しなので、ずれると権限がずれる**: 書くのはフォルダを作る・動かす口だけで、
     * 同じまとまり（batch）の中で直す。空の行（入れ忘れ）は、プロジェクトの役割が効かない（狭い側）。CHECK は付けない
     * （列を足す移行。0004 と同じ理由）。
     */
    projectId: text('project_id').references((): AnySQLiteColumn => folders.id),
  },
  (t) => [
    index('folders_org_parent').on(t.orgId, t.parentId),
    index('folders_project').on(t.projectId),
    check('folders_not_own_parent_chk', sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
  ],
)

/**
 * 列 `kind_v2` に入れてよい言葉（移行 0007 の CHECK と同じ）。使ってよい種類は @app/shared の `ARTIFACT_KINDS`
 * （`page` は段P で足す）で、ここはその外側の網。
 */
export const ARTIFACT_KINDS_STORED = ['doc', 'board', 'page', 'sheet', 'slides'] as const
export type StoredArtifactKind = (typeof ARTIFACT_KINDS_STORED)[number]

/**
 * 古い列 `kind` に入れる値（TC-1）。doc・board・page は同じ値、sheet・slides は 'page'。**行を足す所だけが呼ぶ。**
 * 古い列を読む所は無い（古いコードに戻したときだけ読まれる。page は古いコードが書き込みを断る種類）。
 */
export function legacyKind(kind: StoredArtifactKind): 'doc' | 'board' | 'page' {
  return kind === 'sheet' || kind === 'slides' ? 'page' : kind
}

/**
 * 文書・ボード。**題は、この表が正**（Yjs の中に題を置かない。SPEC 5.3）。
 * 題・フォルダ・共有を変えるたびに `meta_rev` を 1 進める（照合と、承認の結びつけに使う）。
 */
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: id(),
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id),
    /**
     * 古い種類の列（移行 0000）。**読まない。** CHECK が `('doc', 'board', 'page')` のまま変えられない（SQLite は CHECK を
     * 後から変えられず、表の作り直しは D1 では子の行を CASCADE で消すため。SPEC v07 3b 章 V1）。正は下の `kind`
     * （列 `kind_v2`。移行 0007、TC-1）。行を足す所だけが、`legacyKind(kind)` を入れる（sheet・slides は 'page'。古い
     * コードに戻したとき、知らない種類として書き込みを断らせ、文書として扱わせないため）。
     */
    kindLegacy: text('kind', { enum: ['doc', 'board', 'page'] }).notNull(),
    title: text('title').notNull().default(''),
    /** フォルダ。フォルダを消すと、空（いちばん上）に戻る。 */
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    metaRev: integer('meta_rev').notNull().default(0),
    /** 今の版（保存済みのいちばん新しい版）の番号。まだ無ければ 0。 */
    currentVersion: integer('current_version').notNull().default(0),
    /** 複製元。元を完全に消すと、空になる（写しは残る）。 */
    copiedFromArtifactId: text('copied_from_artifact_id').references((): AnySQLiteColumn => artifacts.id, {
      onDelete: 'set null',
    }),
    copiedFromVersion: integer('copied_from_version'),
    createdAt: createdAt(),
    /** 最後に変わった時刻（題・フォルダ・本文）。一覧の並び順に使う。 */
    updatedAt: updatedAt(),
    /** ごみ箱に入れた時刻。入っていれば、ごみ箱の中。30日後に、定期の処理が完全に消す。 */
    deletedAt: integer('deleted_at'),
    deletedBy: text('deleted_by').references(() => users.id),
    /**
     * 完全に消すときの、続きの位置（fix 58。JSON。lib/storage.ts の `ObjectsCursor`: 版の番号・添付の ID・真偽だけ）。
     * 消し始めるとき（削除中の印を付けるとき）に入り、1回の予算で消し切れなければ、止めた位置に書き換わる。
     * 次の回は、ここから続ける。行が消えれば一緒に消える。ふだんは空。
     */
    purgeProgress: text('purge_progress', { mode: 'json' }).$type<unknown>(),
    /**
     * 最後に直した人（T2a-11。移行 0004。一覧の「最後に直した人」と、人かエージェントかの印）。作ったとき（作った人）と、
     * 本文が変わったとき（部屋が記録して送る。room/last-edit.ts）に入る。移行の前に作ったものは、直されるまで空。
     * 「誰か」の形は actorColumns と同じ（`system` は入れない。サーバーの手当ては「直した」に数えない）。
     * **CHECK は付けない**: SQLite は表の CHECK を後から足せず、足すと表の作り直し（消して入れ直す）になるため。
     * 5つの列は、いつも `lib/last-editor.ts` の `lastEditorSet` で、まとめて書く（形はそこで守る）。
     */
    lastEditedAt: integer('last_edited_at'),
    lastEditorVia: text('last_editor_via', { enum: ['session', 'api_key', 'oauth'] }),
    lastEditorUserId: text('last_editor_user_id').references(() => users.id),
    lastEditorCredentialId: text('last_editor_credential_id'),
    lastEditorRequestedBy: text('last_editor_requested_by').references(() => users.id),
    /**
     * 種類（TC-1。移行 0007 で足した列 `kind_v2`）。**これが正。** `page` は段P、`sheet` は段S、`slides` は段L。
     * 足した列なので、表のいちばん後ろにある（ここに置いてあるのは、その並びに合わせるため）。
     */
    kind: text('kind_v2', { enum: ARTIFACT_KINDS_STORED }).notNull().default('doc'),
    /**
     * 文書のページの幅（T2b-13。移行 0012。D22）。`normal`・`wide`・`full`。空は `normal`（移行の前に作った文書を含む）。
     * 文書だけが使う（ボードなどでは空のまま）。CHECK は付けない（0004 と同じ理由。形は `@app/shared` の `isPageWidth`
     * と、書く経路が守る）。題と違い `meta_rev` は進めない（見た目の設定で、共有の照合に関わらないため）。
     */
    pageWidth: text('page_width', { enum: ['normal', 'wide', 'full'] }),
  },
  (t) => [
    index('artifacts_org_updated').on(t.orgId, t.deletedAt, t.updatedAt),
    index('artifacts_owner_updated').on(t.ownerId, t.deletedAt, t.updatedAt),
    index('artifacts_folder').on(t.folderId),
    // ごみ箱の30日後の削除（定期実行）が、古い順に引く。
    index('artifacts_deleted').on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`),
    index('artifacts_copied_from').on(t.copiedFromArtifactId),
    check('artifacts_kind_chk', sql`${t.kindLegacy} IN ('doc', 'board', 'page')`),
    check('artifacts_kind_v2_chk', sql`${t.kind} IN ('doc', 'board', 'page', 'sheet', 'slides')`),
    check('artifacts_meta_rev_chk', sql`${t.metaRev} >= 0`),
    check('artifacts_current_version_chk', sql`${t.currentVersion} >= 0`),
  ],
)

/** だれがしたか（「誰か」＝ Person の形そのまま）。versions・comments・events・approvals・audit_log が使う。 */
const actorColumns = () => ({
  /** どの道で来たか。`session` は人、`api_key`・`oauth` はエージェント、`system` はサーバー自身。 */
  actorVia: text('actor_via', { enum: ['session', 'api_key', 'oauth', 'system'] }).notNull(),
  /** `Person.userId`（人。エージェントのときは、鍵・許可を出した人）。`system` のときだけ空。 */
  actorUserId: text('actor_user_id').references(() => users.id),
  /** `Person.credentialId`（API キーの ID か、OAuth の許可の ID）。エージェントのときだけ入る。 */
  actorCredentialId: text('actor_credential_id'),
  /**
   * 頼んだ人（エージェントのとき）。段1は、鍵・許可を出した人と同じ。段2a の「エージェントに送る」では、
   * コメントを書いた人。人が自分でしたときは空。
   */
  requestedBy: text('requested_by').references(() => users.id),
})
type ActorColumnRefs = {
  actorVia: AnySQLiteColumn
  actorUserId: AnySQLiteColumn
  actorCredentialId: AnySQLiteColumn
  requestedBy: AnySQLiteColumn
}
const actorChecks = (table: string, t: ActorColumnRefs) => [
  check(`${table}_actor_via_chk`, sql`${t.actorVia} IN ('session', 'api_key', 'oauth', 'system')`),
  check(`${table}_actor_user_chk`, sql`(${t.actorVia} = 'system') = (${t.actorUserId} IS NULL)`),
  check(
    `${table}_actor_credential_chk`,
    sql`(${t.actorVia} IN ('api_key', 'oauth')) = (${t.actorCredentialId} IS NOT NULL)`,
  ),
  check(`${table}_requested_by_chk`, sql`${t.requestedBy} IS NULL OR ${t.actorVia} IN ('api_key', 'oauth')`),
]

/**
 * 版（ある時点の中身の写し）。**書き換えない**（移行 0001 のトリガーが UPDATE を止める）。復元も新しい版として足す。
 * 中身は R2 にあり、鍵は中身のハッシュ（同じ中身は1つにまとまる）。
 */
export const versions = sqliteTable(
  'versions',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 版の番号。文書・ボードごとに 1 から。 */
    versionNo: integer('version_no').notNull(),
    /** 写したときの改訂番号（部屋が数える `rev`。SPEC 5.3）。 */
    rev: integer('rev').notNull(),
    /** 写しの形と、その決まりの版（段1は Yjs の状態）。言葉は T1-7a が決める。 */
    contentFormat: text('content_format').notNull(),
    /** R2 のキー。 */
    storageKey: text('storage_key').notNull(),
    /** 中身の SHA-256（16進）。 */
    contentHash: text('content_hash').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /**
     * 写したときの題（直しの一覧の 11。SPEC 5.2、9.1「公開リンクの決まり」）。固定の版の公開リンクは、この題を返す
     * （後で変えた題を見せない）。移行 0003 の前に写した版では空（題を覚えていない。公開リンクは今の題で返す）。
     * 空の題（''）と「覚えていない」（NULL）を分けるため、NOT NULL にしない。
     */
    title: text('title'),
    ...actorColumns(),
    /** きっかけ。自動／手動／共有／エージェントの作業の終わり／復元。 */
    trigger: text('trigger', { enum: ['auto', 'manual', 'share', 'agent_done', 'restore'] }).notNull(),
    /** 復元元の版の番号（きっかけが復元のときだけ）。 */
    restoredFrom: integer('restored_from'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.artifactId, t.versionNo] }),
    foreignKey({
      name: 'versions_restored_from_fk',
      columns: [t.artifactId, t.restoredFrom],
      foreignColumns: [t.artifactId, t.versionNo],
    }),
    index('versions_content_hash').on(t.contentHash),
    check('versions_version_no_chk', sql`${t.versionNo} >= 1`),
    check('versions_rev_chk', sql`${t.rev} >= 0`),
    check('versions_size_chk', sql`${t.sizeBytes} >= 0`),
    check('versions_content_hash_chk', isSha256Hex(t.contentHash)),
    check('versions_trigger_chk', sql`${t.trigger} IN ('auto', 'manual', 'share', 'agent_done', 'restore')`),
    check(
      'versions_restored_from_chk',
      sql`(${t.trigger} = 'restore') = (${t.restoredFrom} IS NOT NULL) AND (${t.restoredFrom} IS NULL OR ${t.restoredFrom} < ${t.versionNo})`,
    ),
    ...actorChecks('versions', t),
  ],
)

/**
 * 添付（画像など）。中身は R2 にあり、鍵は中身のハッシュ。
 * `version_no` が空の行は、まだどの版にも入っていない下書き。版を写すとき、その版の分を行として足す
 * （公開リンクが「その版の添付だけ」を返せるように、版ごとに行を持つ）。
 */
export const attachments = sqliteTable(
  'attachments',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no'),
    contentHash: text('content_hash').notNull(),
    /** 種類（MIME）。中身で確かめたもの。 */
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    fileName: text('file_name'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'attachments_version_fk',
      columns: [t.artifactId, t.versionNo],
      foreignColumns: [versions.artifactId, versions.versionNo],
    }).onDelete('cascade'),
    // 1つの版に、同じ中身は1行。公開リンクの添付の取得は (artifact, version, hash) で引く。
    uniqueIndex('attachments_version_hash_unq')
      .on(t.artifactId, t.versionNo, t.contentHash)
      .where(sql`${t.versionNo} IS NOT NULL`),
    uniqueIndex('attachments_draft_hash_unq').on(t.artifactId, t.contentHash).where(sql`${t.versionNo} IS NULL`),
    check('attachments_content_hash_chk', isSha256Hex(t.contentHash)),
    check('attachments_size_chk', sql`${t.sizeBytes} >= 0`),
  ],
)

/** ピン留め。本人だけの印（権限の意味は無い）。 */
export const pins = sqliteTable(
  'pins',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.artifactId] }), index('pins_artifact').on(t.artifactId)],
)

/**
 * 最後に開いた時刻（左のメニューの「最近使ったもの」）。本人だけの印（ピン留めと同じ。権限の意味は無い）。
 * - 書くのは、人がブラウザーで開いたときだけ（`PUT /api/artifacts/:id/opened`）。エージェントの読みは数えない。
 * - 1人あたりの行は `RECENT_OPENS_KEEP` まで（書くのと同じ batch で、古いものから消す。`lib/recent-opens.ts`）。
 * - 見せるときは、一覧と同じ権限の条件で絞る（ごみ箱の中・もう開けないものは出ない）。
 */
export const recentOpens = sqliteTable(
  'recent_opens',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    openedAt: integer('opened_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.artifactId] }),
    index('recent_opens_user_opened').on(t.userId, t.openedAt),
    index('recent_opens_artifact').on(t.artifactId),
  ],
)

/**
 * 共有。相手は、利用者（user）・組織の全員（org）・公開リンク（link）。
 * - 取り消しは `revoked_at` を入れる（行は消さない）。
 * - 公開リンクの印は、照らすためのハッシュと、鍵で閉じた暗号（T2b-8）を持つ。素の印は持たない。公開リンクの役割は閲覧だけ。
 * - `pinned_version` が空なら「最新」、入っていれば「固定の版」。
 * - `group`（段2b）と `email`（まだ利用者でない人。使うかは未定）は、先のための言葉。段1の権限の判定は数えない。
 */
export const shares = sqliteTable(
  'shares',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    subjectType: text('subject_type', { enum: ['user', 'org', 'link', 'group', 'email'] }).notNull(),
    /** 相手の ID（user なら `users.id`、org なら `orgs.id`）。link のときは空。 */
    subjectId: text('subject_id'),
    role: text('role', { enum: ['viewer', 'commenter', 'editor'] }).notNull(),
    /** 見せる版。空＝最新。 */
    pinnedVersion: integer('pinned_version'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id),
    /** 公開リンクの印の SHA-256（16進）。link のときだけ入る。 */
    linkTokenHash: text('link_token_hash'),
    /**
     * 公開リンクの印を、Worker の秘密の鍵で閉じたもの（T2b-8。lib/link-secret.ts の `sealLinkToken`）。持ち主が、後から
     * URL をコピーするため。**D1 だけでは開けない。** 移行 0008 の前に作ったリンクは空（後からはコピーできない）。
     */
    linkTokenEnc: text('link_token_enc'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'shares_pinned_version_fk',
      columns: [t.artifactId, t.pinnedVersion],
      foreignColumns: [versions.artifactId, versions.versionNo],
    }),
    uniqueIndex('shares_link_token_unq').on(t.linkTokenHash).where(sql`${t.linkTokenHash} IS NOT NULL`),
    // 生きている共有は、同じ相手に1つ（役割が2つあって迷うことが無い）。公開リンクは、いくつでも作れる。
    uniqueIndex('shares_live_subject_unq')
      .on(t.artifactId, t.subjectType, t.subjectId)
      .where(sql`${t.revokedAt} IS NULL AND ${t.subjectId} IS NOT NULL`),
    index('shares_artifact').on(t.artifactId),
    // 「共有されたもの」の一覧が、相手から引く。
    index('shares_subject').on(t.subjectType, t.subjectId),
    check('shares_subject_type_chk', sql`${t.subjectType} IN ('user', 'org', 'link', 'group', 'email')`),
    check('shares_role_chk', sql`${t.role} IN ('viewer', 'commenter', 'editor')`),
    check('shares_subject_id_chk', sql`(${t.subjectType} = 'link') = (${t.subjectId} IS NULL)`),
    check('shares_link_token_chk', sql`(${t.subjectType} = 'link') = (${t.linkTokenHash} IS NOT NULL)`),
    check('shares_link_token_hash_chk', sql`${t.linkTokenHash} IS NULL OR (${isSha256Hex(t.linkTokenHash)})`),
    check('shares_link_role_chk', sql`${t.subjectType} <> 'link' OR ${t.role} = 'viewer'`),
    check('shares_pinned_version_chk', sql`${t.pinnedVersion} IS NULL OR ${t.pinnedVersion} >= 1`),
  ],
)

// ---------------------------------------------------------------------------------------------
// コメント、通知、出来事
// ---------------------------------------------------------------------------------------------

/**
 * コメントのスレッド。**位置（`anchor`）は、サーバーが中身を解釈しない JSON**（本文の中には書かない。
 * コメントの役割の人は、本文に1バイトも書けないため。SPEC 9.1）。
 */
export const commentThreads = sqliteTable(
  'comment_threads',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 位置。空＝全体へのコメント。 */
    anchor: text('anchor', { mode: 'json' }).$type<unknown>(),
    /** タブの ID（文書）。 */
    tabId: text('tab_id'),
    /** 付けたときのブロック（要素）の ID。 */
    blockId: text('block_id'),
    /** 付けたときの文の写し。 */
    quote: text('quote'),
    status: text('status', { enum: ['open', 'resolved'] })
      .notNull()
      .default('open'),
    resolvedBy: text('resolved_by').references(() => users.id),
    resolvedAt: integer('resolved_at'),
    /** 「エージェントに送る」をした時刻。入っていれば、エージェントが返信・解決できるスレッド（SPEC 7.2）。 */
    sentToAgentAt: integer('sent_to_agent_at'),
    sentToAgentBy: text('sent_to_agent_by').references(() => users.id),
    ...actorColumns(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('comment_threads_artifact_status').on(t.artifactId, t.status, t.updatedAt),
    check('comment_threads_status_chk', sql`${t.status} IN ('open', 'resolved')`),
    check('comment_threads_anchor_chk', sql`${t.anchor} IS NULL OR json_valid(${t.anchor})`),
    check('comment_threads_resolved_chk', sql`(${t.status} = 'resolved') = (${t.resolvedAt} IS NOT NULL)`),
    check('comment_threads_actor_not_system_chk', sql`${t.actorVia} <> 'system'`),
    ...actorChecks('comment_threads', t),
  ],
)

/** コメント。消すときは `deleted_at` を入れる（行とスレッドの形は残す）。 */
export const comments = sqliteTable(
  'comments',
  {
    id: id(),
    threadId: text('thread_id')
      .notNull()
      .references(() => commentThreads.id, { onDelete: 'cascade' }),
    ...actorColumns(),
    body: text('body').notNull(),
    createdAt: createdAt(),
    editedAt: integer('edited_at'),
    deletedAt: integer('deleted_at'),
  },
  (t) => [
    index('comments_thread_created').on(t.threadId, t.createdAt),
    index('comments_actor_created').on(t.actorUserId, t.createdAt),
    // 通知メールのまとめ（TM-3）が、区切りの時間に付いたコメントを読む。
    index('comments_created').on(t.createdAt),
    check('comments_actor_not_system_chk', sql`${t.actorVia} <> 'system'`),
    ...actorChecks('comments', t),
  ],
)

/** コメントへの絵文字の反応。同じ人・同じ絵文字は1つ。 */
export const commentReactions = sqliteTable(
  'comment_reactions',
  {
    commentId: text('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    emoji: text('emoji').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId, t.emoji] })],
)

/**
 * 通知（C9）。種類の言葉は段ごとに増えるので、CHECK で縛らない。
 * - `room.damaged`（段1。部屋の壊れ・変換できない文書を、組織の管理者へ。room/repair.ts・doc/convert/report.ts）。
 * - アプリの中の知らせ（T2b-1。db/notifications.ts）: `approval.requested`（持ち主へ）、`question.asked`（編集できる人へ）、
 *   `agent.replied`（エージェントに送った人へ）。**中身は入れない**（`snippet` は使わない。題も入れない）。
 *   読むときに、今の権限で絞る（権限の無くなった人には、行があっても出さない）。移行 0006 で `approval_id`・`question_id`。
 */
export const notifications = sqliteTable(
  'notifications',
  {
    id: id(),
    recipientId: text('recipient_id')
      .notNull()
      .references(() => users.id),
    type: text('type').notNull(),
    actorUserId: text('actor_user_id').references(() => users.id),
    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').references(() => commentThreads.id, { onDelete: 'set null' }),
    commentId: text('comment_id').references(() => comments.id, { onDelete: 'set null' }),
    snippet: text('snippet'),
    readAt: integer('read_at'),
    createdAt: createdAt(),
    /** 承認を頼まれた知らせの承認（T2b-1）。承認の行が消えたら、知らせも消える。 */
    approvalId: text('approval_id').references(() => approvals.id, { onDelete: 'cascade' }),
    /** 質問のカードが出た知らせの質問（T2b-1）。質問の行が片づけで消えたら、知らせも消える。 */
    questionId: text('question_id').references(() => questions.id, { onDelete: 'cascade' }),
  },
  (t) => [
    index('notifications_recipient_read_created').on(t.recipientId, t.readAt, t.createdAt),
    index('notifications_recipient_created').on(t.recipientId, t.createdAt),
    index('notifications_artifact').on(t.artifactId),
    index('notifications_thread').on(t.threadId),
    index('notifications_comment').on(t.commentId),
    index('notifications_created').on(t.createdAt),
    // 同じ人に、同じ承認・同じ質問の知らせを2つ作らない（空の行どうしは重ならない）。
    uniqueIndex('notifications_recipient_approval_unq').on(t.recipientId, t.approvalId),
    uniqueIndex('notifications_recipient_question_unq').on(t.recipientId, t.questionId),
    // エージェントの返信は、同じスレッドの読んでいない知らせを1つにまとめる（新しい返信は時刻を進める）。
    uniqueIndex('notifications_unread_reply_unq')
      .on(t.recipientId, t.threadId)
      .where(sql`"type" = 'agent.replied' AND "read_at" IS NULL`),
  ],
)

/**
 * 出来事（コメント、共有の変更、版など）。文書・ボードごとの連番で、抜けずに読める。
 * 連番は、足す文の中で決める（`INSERT … SELECT COALESCE(MAX(seq), 0) + 1 …`。読んでから書く、をしない）。
 * 種類の言葉は段ごとに増える（段2a の text.rescued など）ので、CHECK で縛らない。
 */
export const events = sqliteTable(
  'events',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: text('payload', { mode: 'json' }).$type<unknown>().notNull(),
    ...actorColumns(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.artifactId, t.seq] }),
    // 文書・ボードをまたいで「ある時刻から後」を読むとき（MCP の get_events で id を言わない読み方）。
    index('events_created').on(t.createdAt),
    check('events_seq_chk', sql`${t.seq} >= 1`),
    check('events_type_chk', sql`length(${t.type}) BETWEEN 1 AND 64`),
    check('events_payload_chk', sql`json_valid(${t.payload})`),
    ...actorChecks('events', t),
  ],
)

// ---------------------------------------------------------------------------------------------
// API キーと、OAuth の台帳（SPEC 7.3）
// ---------------------------------------------------------------------------------------------

/**
 * API キー。秘密そのものは持たない（`hash` だけ）。**期限は必須。**
 * `scopes` は、権限の言葉（@app/shared の ApiKeyScope）の JSON の並び。
 */
export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    /** 一覧で見分けるための、秘密でない頭の部分（接頭辞と数文字）。 */
    prefix: text('prefix').notNull(),
    /** キーの SHA-256（16進）。 */
    hash: text('hash').notNull(),
    scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
  },
  (t) => [
    uniqueIndex('api_keys_hash_unq').on(t.hash),
    index('api_keys_user_created').on(t.userId, t.createdAt),
    check('api_keys_hash_chk', isSha256Hex(t.hash)),
    check('api_keys_scopes_chk', sql`json_valid(${t.scopes}) AND json_type(${t.scopes}) = 'array'`),
    check('api_keys_expires_chk', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
)

/**
 * OAuth: 同意の画面の記録。ブラウザー・見せた相手・画面に出した権限に固定する（1回きり。照合と消費は1文）。
 * 結びつきは「ログインの方式＋利用者の ID＋組織」（SPEC 7.3）。
 */
export const oauthConsents = sqliteTable(
  'oauth_consents',
  {
    /** 同意の画面の印の SHA-256（16進）。 */
    handleHash: text('handle_hash').primaryKey(),
    /** ブラウザーを確かめる Cookie の名前。 */
    browserCookie: text('browser_cookie').notNull(),
    /** その Cookie の値の SHA-256（16進）。 */
    browserValueHash: text('browser_value_hash').notNull(),
    /** 見せた相手。 */
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    loginProvider: text('login_provider', { enum: LOGIN_PROVIDERS }).notNull(),
    orgId: text('org_id').references(() => orgs.id),
    clientId: text('client_id').notNull(),
    /** 画面に出した権限の言葉（JSON の並び）。 */
    shownScopes: text('shown_scopes', { mode: 'json' }).$type<string[]>().notNull(),
    authorizeUrl: text('authorize_url').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('oauth_consents_expires').on(t.expiresAt),
    check('oauth_consents_handle_chk', isSha256Hex(t.handleHash)),
    check('oauth_consents_browser_value_chk', isSha256Hex(t.browserValueHash)),
    check('oauth_consents_login_provider_chk', sql`${t.loginProvider} IN ('access', 'clerk')`),
    check('oauth_consents_scopes_chk', sql`json_valid(${t.shownScopes}) AND json_type(${t.shownScopes}) = 'array'`),
  ],
)

/** OAuth: 許可（同意1回につき1行）。取り消すと、そのコードと券が全部止まる。`Person.credentialId` は、この ID。 */
export const oauthGrants = sqliteTable(
  'oauth_grants',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** 同意したときの組織。入っていれば、その組織の文書・ボードにだけ効く（権限の判定が見る）。 */
    orgId: text('org_id').references(() => orgs.id),
    clientId: text('client_id').notNull(),
    /** 設定の画面に出す、クライアントの名前（クライアントが言ってきた文字。出すときに無害にする）。 */
    clientName: text('client_name'),
    /** 同意した権限の言葉（@app/shared の OAuthScope）の JSON の並び。 */
    scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
    /** トークンの宛先（`<本体の URL>/mcp`）。 */
    resource: text('resource').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    createdAt: createdAt(),
    expiresAt: integer('expires_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    revokeReason: text('revoke_reason'),
  },
  (t) => [
    index('oauth_grants_user_client').on(t.userId, t.clientId),
    index('oauth_grants_expires').on(t.expiresAt),
    check('oauth_grants_scopes_chk', sql`json_valid(${t.scopes}) AND json_type(${t.scopes}) = 'array'`),
    check('oauth_grants_revoked_chk', sql`${t.revokeReason} IS NULL OR ${t.revokedAt} IS NOT NULL`),
  ],
)

/** OAuth: コード。許可1つにつき1つ。交換は1文の UPDATE で、同時に何個来ても1回きり。 */
export const oauthAuthCodes = sqliteTable(
  'oauth_auth_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('oauth_auth_codes_grant_unq').on(t.grantId),
    index('oauth_auth_codes_expires').on(t.expiresAt),
    check('oauth_auth_codes_hash_chk', isSha256Hex(t.codeHash)),
  ],
)

/** OAuth: アクセス券。`/mcp` の要求のたびに引く。 */
export const oauthAccessTokens = sqliteTable(
  'oauth_access_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('oauth_access_tokens_grant').on(t.grantId),
    index('oauth_access_tokens_expires').on(t.expiresAt),
    check('oauth_access_tokens_hash_chk', isSha256Hex(t.tokenHash)),
  ],
)

/**
 * OAuth: 更新券。1回使うたびに世代（`generation`）を進める。使用済みの券は消さずに残す（何世代前の再利用でも
 * 見つけるため。SPEC 7.3）。
 * - 状態: current（今の券）→ pending（使い始めた。`reservation_id` が、使い始めた要求の番号）→ rotating → used。
 * - 許可1つにつき、current は1つ。世代は重ならない。
 */
export const oauthRefreshTokens = sqliteTable(
  'oauth_refresh_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    state: text('state', { enum: ['current', 'pending', 'rotating', 'used'] }).notNull(),
    /** 予約の番号。確定と解除のときに、この番号と許可の有効性を、同じ取引で照合する。 */
    reservationId: text('reservation_id'),
    claimedAt: integer('claimed_at'),
    usedAt: integer('used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('oauth_refresh_tokens_generation_unq').on(t.grantId, t.generation),
    uniqueIndex('oauth_refresh_tokens_current_unq').on(t.grantId).where(sql`${t.state} = 'current'`),
    check('oauth_refresh_tokens_hash_chk', isSha256Hex(t.tokenHash)),
    check('oauth_refresh_tokens_generation_chk', sql`${t.generation} >= 1`),
    check('oauth_refresh_tokens_state_chk', sql`${t.state} IN ('current', 'pending', 'rotating', 'used')`),
  ],
)

// ---------------------------------------------------------------------------------------------
// 承認、部屋への知らせのやり直し、冪等キー、監査の記録
// ---------------------------------------------------------------------------------------------

/**
 * 承認（SPEC 7.4）。対象・変更の中身・元にした番号に結びつく、1回きりの承認。OAuth の同意では代用しない。
 * - 共有と題の変更は `base_meta_rev`、本文の変更は `base_block_revs`（ブロック・要素ごとの最後の改訂番号）に結びつける。
 * - 実行は1回きり: `consumed_at` を、空のときだけ入れる1文の UPDATE で決める。
 * - 操作の言葉（`action`）は段ごとに増えるので、CHECK で縛らない。
 */
export const approvals = sqliteTable(
  'approvals',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 頼んだ主体と、頼んだ人。 */
    ...actorColumns(),
    action: text('action').notNull(),
    /** 変更の中身（変える前と後）。 */
    change: text('change', { mode: 'json' }).$type<unknown>().notNull(),
    /** 変更の中身の SHA-256（16進）。 */
    changeHash: text('change_hash').notNull(),
    baseMetaRev: integer('base_meta_rev'),
    baseBlockRevs: text('base_block_revs', { mode: 'json' }).$type<unknown>(),
    status: text('status', { enum: ['pending', 'approved', 'rejected', 'expired', 'invalid'] })
      .notNull()
      .default('pending'),
    expiresAt: integer('expires_at').notNull(),
    decidedBy: text('decided_by').references(() => users.id),
    decidedAt: integer('decided_at'),
    /** 実行した時刻。入っていれば、もう使えない。 */
    consumedAt: integer('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('approvals_artifact_status').on(t.artifactId, t.status),
    index('approvals_status_expires').on(t.status, t.expiresAt),
    check('approvals_status_chk', sql`${t.status} IN ('pending', 'approved', 'rejected', 'expired', 'invalid')`),
    check('approvals_change_chk', sql`json_valid(${t.change})`),
    check('approvals_change_hash_chk', isSha256Hex(t.changeHash)),
    check('approvals_base_block_revs_chk', sql`${t.baseBlockRevs} IS NULL OR json_valid(${t.baseBlockRevs})`),
    check(
      'approvals_decided_chk',
      sql`(${t.status} IN ('approved', 'rejected')) = (${t.decidedBy} IS NOT NULL) AND (${t.decidedBy} IS NULL) = (${t.decidedAt} IS NULL)`,
    ),
    check('approvals_consumed_chk', sql`${t.consumedAt} IS NULL OR ${t.status} = 'approved'`),
    ...actorChecks('approvals', t),
  ],
)

/**
 * エージェントの質問のカード（`ask_user`。T2a-10。SPEC v05 の T2a-10 の行と6章）。移行 0005。
 * エージェントが、書く前に、選択肢つきの問いを文書に出す。見えて答えられるのは、その文書を編集できる人だけ。
 * 問いと選択肢は、出す前に無害にした文字（db/questions.ts）。答えた人と時刻を残す。期限を過ぎたら「答えなし」。
 * 状態: pending（待っている）／answered（選んだか、書いた）／declined（人が答えずに閉じた）／expired（答えなし）。
 */
export const questions = sqliteTable(
  'questions',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 出したエージェント（API キーか OAuth）と、頼んだ人。人は出せない。 */
    ...actorColumns(),
    /** 問い（無害にした文字）。 */
    prompt: text('prompt').notNull(),
    /** 選択肢（`[{ label, description }]`。無害にした文字）。 */
    options: text('options', { mode: 'json' }).$type<unknown>().notNull(),
    /** 選択肢のほかに、人が短い文で答えてよいか（0／1）。 */
    allowOther: integer('allow_other', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['pending', 'answered', 'declined', 'expired'] })
      .notNull()
      .default('pending'),
    /** 選んだ選択肢の番号（0 から）。書いて答えたときは空。 */
    answerIndex: integer('answer_index'),
    /** 書いて答えた文（人が書いた文字）。 */
    answerText: text('answer_text'),
    /** 答えた人（answered・declined のとき）。 */
    answeredBy: text('answered_by').references(() => users.id),
    answeredAt: integer('answered_at'),
    expiresAt: integer('expires_at').notNull(),
    /** 冪等キーの印（鍵ごと。SHA-256）と、そのときの中身の SHA-256。キーを付けなければ空。 */
    idemHash: text('idem_hash'),
    requestHash: text('request_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('questions_artifact_status').on(t.artifactId, t.status),
    index('questions_credential_status').on(t.actorCredentialId, t.status),
    index('questions_actor_created').on(t.actorUserId, t.createdAt),
    index('questions_status_expires').on(t.status, t.expiresAt),
    uniqueIndex('questions_idem_unq').on(t.idemHash),
    check('questions_status_chk', sql`${t.status} IN ('pending', 'answered', 'declined', 'expired')`),
    check('questions_agent_chk', sql`${t.actorVia} IN ('api_key', 'oauth')`),
    check('questions_prompt_chk', sql`length(${t.prompt}) BETWEEN 1 AND 1000`),
    check(
      'questions_options_chk',
      sql`json_valid(${t.options}) AND json_type(${t.options}) = 'array' AND json_array_length(${t.options}) BETWEEN 2 AND 6`,
    ),
    check('questions_answer_text_chk', sql`${t.answerText} IS NULL OR length(${t.answerText}) BETWEEN 1 AND 1000`),
    check(
      'questions_answer_chk',
      sql`CASE ${t.status}
        WHEN 'answered' THEN (${t.answerIndex} IS NULL) <> (${t.answerText} IS NULL)
        ELSE ${t.answerIndex} IS NULL AND ${t.answerText} IS NULL END`,
    ),
    check(
      'questions_answered_by_chk',
      sql`(${t.status} IN ('answered', 'declined')) = (${t.answeredBy} IS NOT NULL) AND (${t.answeredBy} IS NULL) = (${t.answeredAt} IS NULL)`,
    ),
    check(
      'questions_idem_chk',
      sql`(${t.idemHash} IS NULL) = (${t.requestHash} IS NULL) AND (${t.idemHash} IS NULL OR (${isSha256Hex(t.idemHash)} AND ${isSha256Hex(t.requestHash)}))`,
    ),
    ...actorChecks('questions', t),
  ],
)

/** 部屋への知らせのうち、届かなかったもの（SPEC 6.2）。定期実行がやり直す。知らせの種類は room/notify.ts。 */
export const roomOutbox = sqliteTable(
  'room_outbox',
  {
    id: id(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 知らせの種類（`RoomNotice['kind']`）。 */
    kind: text('kind').notNull(),
    /** 知らせの残り（題など）。 */
    payload: text('payload', { mode: 'json' }).$type<unknown>(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    /** 最後に失敗した理由の短い印（本文・メール・券は入れない）。 */
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [
    index('room_outbox_next_attempt').on(t.nextAttemptAt),
    index('room_outbox_artifact').on(t.artifactId),
    check('room_outbox_kind_chk', sql`length(${t.kind}) BETWEEN 1 AND 64`),
    check('room_outbox_attempts_chk', sql`${t.attempts} >= 0`),
    check('room_outbox_payload_chk', sql`${t.payload} IS NULL OR json_valid(${t.payload})`),
  ],
)

/**
 * 冪等キー。呼ぶ側が決めたキーの2回目は、1回目の結果を返す（SPEC 6.1）。
 * 「だれの」（user_id）・「何の」（operation）・キーで1行。先に行を取ってから処理する
 * （`response_status` が空の行は、まだ処理中）。
 */
export const idempotencyKeys = sqliteTable(
  'idempotency_keys',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** 何の操作か（例: `POST /api/artifacts`）。 */
    operation: text('operation').notNull(),
    key: text('key').notNull(),
    /** 要求の中身の SHA-256（16進）。同じキーで中身が違う要求を見分ける。 */
    requestHash: text('request_hash'),
    responseStatus: integer('response_status'),
    responseBody: text('response_body', { mode: 'json' }).$type<unknown>(),
    createdAt: createdAt(),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.operation, t.key] }),
    index('idempotency_keys_expires').on(t.expiresAt),
    check('idempotency_keys_key_chk', sql`length(${t.key}) BETWEEN 1 AND 255`),
    check('idempotency_keys_request_hash_chk', sql`${t.requestHash} IS NULL OR (${isSha256Hex(t.requestHash)})`),
    check('idempotency_keys_response_chk', sql`${t.responseBody} IS NULL OR json_valid(${t.responseBody})`),
  ],
)

/**
 * 監査の記録（共有の変更、削除、復元、鍵の発行、許可の取り消し、部屋の修復）。**書き換えない**（移行 0001 の
 * トリガーが UPDATE を止める）。対象が完全に消えても記録は残すので、対象への外部キーは持たない。
 * 本文・メール・券は入れない。
 */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id(),
    /** どの組織の記録か（組織の管理者が読む）。組織に結びつかない記録は空。 */
    orgId: text('org_id').references(() => orgs.id),
    ...actorColumns(),
    /** 何をしたか（例: `share.create`、`artifact.trash`）。言葉は増えるので、CHECK で縛らない。 */
    action: text('action').notNull(),
    /** 対象の種類と ID（外部キーは持たない）。 */
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    /** 対象が文書・ボードか、その中のものなら、その ID。 */
    artifactId: text('artifact_id'),
    detail: text('detail', { mode: 'json' }).$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_org_created').on(t.orgId, t.createdAt),
    index('audit_log_artifact_created').on(t.artifactId, t.createdAt),
    index('audit_log_actor_created').on(t.actorUserId, t.createdAt),
    check('audit_log_action_chk', sql`length(${t.action}) BETWEEN 1 AND 64`),
    check('audit_log_detail_chk', sql`${t.detail} IS NULL OR json_valid(${t.detail})`),
    ...actorChecks('audit_log', t),
  ],
)

// ---------------------------------------------------------------------------------------------
// メール（TM-1。SPEC v08 6.1）。送る所は src/mail/。移行は 0009_mail。
// ---------------------------------------------------------------------------------------------

/**
 * 送るメール1通（宛先1つ）。定期実行（cron/mail-send.ts）が送る。
 * **中身は持たない**: 題・本文は、送る時に、ひな形と、その時の権限で読める値から作る（6.1「メールに中身を入れない」）。
 * 宛先のメールは、招待のときだけ持ち、送り終えて 30 日で消す（`recipient_email` を空に）。
 */
export const mailOutbox = sqliteTable(
  'mail_outbox',
  {
    id: id(),
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    /** 招待（invite）か通知（notify）か。1日の数が足りないときは、招待を先に送る（`priority`）。 */
    purpose: text('purpose', { enum: ['invite', 'notify'] }).notNull(),
    /** ひな形の名前（src/mail/templates.ts の `MAIL_TEMPLATES`）。 */
    template: text('template').notNull(),
    /** 止めるときの種類（通知の種類ごとに切れる。招待は 'invite'）。 */
    category: text('category').notNull(),
    /**
     * メールの言語の古い列（ja・en だけ。CHECK つき）。前の版のコードが読むので残す。ほかの言語の行は 'en' を入れる
     * （コードだけを前の版に戻しても、英語で送れる）。正は `locale_v2`。
     */
    locale: text('locale', { enum: ['ja', 'en'] }).notNull(),
    /**
     * メールの言語（SPEC_i18n_v01 4.5・5章。`@app/shared` の LOCALES の 10 の言語）。CHECK は付けない（言語を足すたびに
     * 移行を作らないため。値は src/mail/locale.ts が読むときに確かめ、知らない値は英語）。空は移行の前の行と、前の版の
     * コードが入れた行（`locale` を読む）。drizzle/0017_mail_locale.sql。
     */
    localeV2: text('locale_v2'),
    /** 宛先が利用者なら、その人（送る時に、今のメールを読む）。 */
    recipientUserId: text('recipient_user_id').references(() => users.id),
    /** 宛先のメール（招待だけ。利用者あては空）。送り終えて 30 日で消す。 */
    recipientEmail: text('recipient_email'),
    /** 宛先のメールの SHA-256（小文字にしたもの）。「届かない」「受け取らない」を照らす。 */
    recipientEmailHash: text('recipient_email_hash').notNull(),
    /** だれがしたか（招いた人、メンションした人）。題・本文に名前を出す。 */
    actorUserId: text('actor_user_id').references(() => users.id),
    /** 何について（文書など）。消したら、送る前のメールも消える。 */
    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 送る前に、もう一度見る権限: だれが（`check_user_id`）、何を（`check_action`）。 */
    checkUserId: text('check_user_id')
      .notNull()
      .references(() => users.id),
    checkAction: text('check_action').notNull(),
    /** 開くリンクの道（`/` で始まる、当方の中の道だけ）。 */
    linkPath: text('link_path').notNull(),
    /** 同じものを二重に入れない印（呼ぶ側が決める）。 */
    dedupeKey: text('dedupe_key').notNull(),
    /** 0 = 招待（先）、1 = 通知。 */
    priority: integer('priority').notNull(),
    status: text('status', { enum: ['pending', 'sending', 'sent', 'failed', 'skipped'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    /** 送っている最中の印（定期実行が重なっても、同じ行を2つが取らない）。 */
    claimId: text('claim_id'),
    claimedUntil: integer('claimed_until'),
    /** 最後に断られた・やめた理由の短い印（`E_…` か、当方の印）。本文・メールは入れない。 */
    lastError: text('last_error'),
    /** 送り先が返した ID。 */
    messageId: text('message_id'),
    /** 止めるリンクの印の SHA-256。送る直前に作る（元の印はメールの中だけ。表には置かない）。 */
    unsubscribeHash: text('unsubscribe_hash'),
    createdAt: createdAt(),
    sentAt: integer('sent_at'),
    /** 終わった時刻（sent・failed・skipped）。片づけの起点。 */
    finishedAt: integer('finished_at'),
  },
  (t) => [
    uniqueIndex('mail_outbox_dedupe_unq').on(t.dedupeKey),
    uniqueIndex('mail_outbox_unsubscribe_unq').on(t.unsubscribeHash),
    index('mail_outbox_due').on(t.status, t.priority, t.nextAttemptAt),
    index('mail_outbox_actor_created').on(t.actorUserId, t.purpose, t.createdAt),
    index('mail_outbox_org_created').on(t.orgId, t.purpose, t.createdAt),
    index('mail_outbox_finished').on(t.finishedAt),
    index('mail_outbox_artifact').on(t.artifactId),
    // 全体の招待メールの数（SPEC_open_abuse_v01 の TU-3。MAIL_CAPS.invitesPerDay）を、表を全部読まずに数える。
    index('mail_outbox_purpose_created').on(t.purpose, t.createdAt),
    check('mail_outbox_purpose_chk', sql`${t.purpose} IN ('invite', 'notify')`),
    check('mail_outbox_locale_chk', sql`${t.locale} IN ('ja', 'en')`),
    check('mail_outbox_status_chk', sql`${t.status} IN ('pending', 'sending', 'sent', 'failed', 'skipped')`),
    check('mail_outbox_priority_chk', sql`${t.priority} IN (0, 1)`),
    check('mail_outbox_attempts_chk', sql`${t.attempts} >= 0`),
    check('mail_outbox_template_chk', sql`length(${t.template}) BETWEEN 1 AND 64`),
    check('mail_outbox_category_chk', sql`length(${t.category}) BETWEEN 1 AND 64`),
    check('mail_outbox_check_action_chk', sql`length(${t.checkAction}) BETWEEN 1 AND 64`),
    check('mail_outbox_dedupe_chk', sql`length(${t.dedupeKey}) BETWEEN 1 AND 255`),
    check('mail_outbox_link_chk', sql`substr(${t.linkPath}, 1, 1) = '/' AND substr(${t.linkPath}, 2, 1) <> '/'`),
    check(
      'mail_outbox_hash_chk',
      sql`${isSha256Hex(t.recipientEmailHash)} AND (${t.unsubscribeHash} IS NULL OR (${isSha256Hex(t.unsubscribeHash)}))`,
    ),
    // 宛先は、利用者か、メール（招待）のどちらか（送り終えて消したあとは、どちらも空になりうる）。
    check(
      'mail_outbox_recipient_chk',
      sql`${t.recipientUserId} IS NOT NULL OR ${t.recipientEmail} IS NOT NULL OR ${t.status} IN ('sent', 'failed', 'skipped')`,
    ),
    check('mail_outbox_claim_chk', sql`(${t.status} = 'sending') = (${t.claimId} IS NOT NULL)`),
  ],
)

/**
 * 送らない宛先。`recipient_key` は `u:<利用者の ID>`（利用者の設定）か `e:<メールの SHA-256>`（メールあて）。
 * `scope` は `all`（全部）、`category:<種類>`（通知の種類）、`from:<利用者の ID>`（この人からの招待）。
 * `reason` は `unsubscribed`（止めるリンク・設定）か `undeliverable`（送り先に断られた。期限つき）。
 */
export const mailBlocks = sqliteTable(
  'mail_blocks',
  {
    id: id(),
    recipientKey: text('recipient_key').notNull(),
    scope: text('scope').notNull(),
    reason: text('reason', { enum: ['unsubscribed', 'undeliverable'] }).notNull(),
    createdAt: createdAt(),
    /** 空 = 期限なし。 */
    expiresAt: integer('expires_at'),
  },
  (t) => [
    uniqueIndex('mail_blocks_key_scope_unq').on(t.recipientKey, t.scope),
    index('mail_blocks_expires').on(t.expiresAt),
    check('mail_blocks_reason_chk', sql`${t.reason} IN ('unsubscribed', 'undeliverable')`),
    check('mail_blocks_key_chk', sql`length(${t.recipientKey}) BETWEEN 3 AND 80`),
    check('mail_blocks_scope_chk', sql`length(${t.scope}) BETWEEN 3 AND 80`),
  ],
)

// ---------------------------------------------------------------------------------------------
// 招待（TM-2。SPEC v08 6.2）。経路は src/routes/invitations.ts。移行は 0011_invitations。
// ---------------------------------------------------------------------------------------------

/**
 * 招待1つ。メールアドレスで、文書など（`kind = 'artifact'`。役割は共有の役割）か、組織（`kind = 'org'`。役割は member・admin）に。
 * - **印は、照らす値（SHA-256 の16進）だけを持つ**（`token_hash`）。元の印はリンクの中だけ。
 * - 受けられるのは、ログインした人の**確かめ済みのメール**（`users.email`）の SHA-256 が `email_hash` と同じ人だけ。
 * - 生きている（取り消しておらず、受けておらず、期限の内）招待は、同じ相手・同じ宛先に1つ（`target_key` と `email_hash`）。
 *   期限の切れた行は、新しく招くときに同じ取引で取り消す（一意の決まりは期限を見ないため。共有と同じ）。
 * - 宛先のメール（`email`）は、招いた人が一覧で見るためだけに持つ（送るのは mail_outbox）。
 */
export const invitations = sqliteTable(
  'invitations',
  {
    id: id(),
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    kind: text('kind', { enum: ['artifact', 'org'] }).notNull(),
    /** 文書などへの招待のとき、その ID。消したら招待も消える。 */
    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 一意の決まりのための相手の印（`a:<文書の ID>` か `o:<組織の ID>`）。 */
    targetKey: text('target_key').notNull(),
    /** 文書など: viewer・commenter・editor。組織: member・admin。 */
    role: text('role').notNull(),
    /** 宛先のメール（小文字にしたもの）。 */
    email: text('email').notNull(),
    /** 宛先のメールの SHA-256（mail/outbox.ts の `emailHash` と同じ作り方）。 */
    emailHash: text('email_hash').notNull(),
    /** 印の SHA-256。 */
    tokenHash: text('token_hash').notNull(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id),
    acceptedAt: integer('accepted_at'),
    acceptedBy: text('accepted_by').references(() => users.id),
  },
  (t) => [
    uniqueIndex('invitations_token_unq').on(t.tokenHash),
    uniqueIndex('invitations_live_unq')
      .on(t.targetKey, t.emailHash)
      .where(sql`${t.revokedAt} IS NULL AND ${t.acceptedAt} IS NULL`),
    index('invitations_target').on(t.targetKey, t.createdAt),
    index('invitations_org_created').on(t.orgId, t.createdAt),
    index('invitations_inviter_created').on(t.invitedBy, t.createdAt),
    index('invitations_email').on(t.emailHash),
    index('invitations_artifact').on(t.artifactId),
    check('invitations_kind_chk', sql`${t.kind} IN ('artifact', 'org')`),
    check(
      'invitations_role_chk',
      sql`(${t.kind} = 'artifact' AND ${t.role} IN ('viewer', 'commenter', 'editor')) OR (${t.kind} = 'org' AND ${t.role} IN ('member', 'admin'))`,
    ),
    check('invitations_artifact_chk', sql`(${t.kind} = 'artifact') = (${t.artifactId} IS NOT NULL)`),
    check('invitations_target_chk', sql`length(${t.targetKey}) BETWEEN 3 AND 80`),
    check('invitations_email_chk', sql`length(${t.email}) BETWEEN 3 AND 254`),
    check('invitations_hash_chk', sql`${isSha256Hex(t.tokenHash)} AND ${isSha256Hex(t.emailHash)}`),
    check('invitations_expires_chk', sql`${t.expiresAt} > ${t.createdAt}`),
    check('invitations_accepted_chk', sql`(${t.acceptedAt} IS NULL) = (${t.acceptedBy} IS NULL)`),
    check('invitations_revoked_chk', sql`(${t.revokedAt} IS NULL) = (${t.revokedBy} IS NULL)`),
  ],
)

// ---------------------------------------------------------------------------------------------
// プロジェクト（SPEC_projects v06 の5章。T2）。プロジェクト = いちばん上のフォルダ（`folders.parent_id` が空）。
// 項目がどのプロジェクトに居るかは、「項目のフォルダ」→「そのフォルダの `project_id`」でたどる（`artifacts` に列は足さない）。
// 4つの表の `project_id`・`folder_id` は、いちばん上のフォルダの ID。フォルダを消すと一緒に消える（CASCADE）。
// 権限の決まりは src/authz/README.md。移行は 0022_projects。
// ---------------------------------------------------------------------------------------------

/** プロジェクトに付く役割。弱い順（@app/shared の `PROJECT_ROLES` と同じ。ここは CHECK の網）。 */
const PROJECT_ROLES_STORED = ['viewer', 'commenter', 'editor', 'manager'] as const

/**
 * プロジェクトの設定。**共有や説明を持つプロジェクトにだけ行がある**（行が無い = 整理だけ）。
 * - `shared_at`: 空 = 整理だけ。時刻 = 共有（メンバーと使う）。
 * - `paused_at`: 空 = 止まっていない。時刻 = 共有が止まっている（SPEC 5.5。上限を確かめ直す処理だけが書く）。
 *   **権限の判定が見るのは `shared_at` と `paused_at` の2つだけ**（プランは見ない）。
 * - `org_role`: 空 = メンバーだけ。`viewer`・`commenter`・`editor` = 組織の全員（ゲストを除く）にその役割。
 */
export const projects = sqliteTable(
  'projects',
  {
    folderId: text('folder_id')
      .primaryKey()
      .references(() => folders.id, { onDelete: 'cascade' }),
    /** 説明（500字まで）。 */
    description: text('description'),
    sharedAt: integer('shared_at'),
    sharedBy: text('shared_by').references(() => users.id),
    pausedAt: integer('paused_at'),
    orgRole: text('org_role', { enum: ['viewer', 'commenter', 'editor'] }),
    /** 照合の番号（書くたびに1つ進める）。 */
    rev: integer('rev').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('projects_org_role_chk', sql`${t.orgRole} IS NULL OR ${t.orgRole} IN ('viewer', 'commenter', 'editor')`),
    check('projects_description_chk', sql`${t.description} IS NULL OR length(${t.description}) <= 500`),
  ],
)

/** プロジェクトのメンバー（組織のメンバーか、ゲスト）。外すときは `removed_at` を入れる（行は残す）。 */
export const projectMembers = sqliteTable(
  'project_members',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: PROJECT_ROLES_STORED }).notNull(),
    addedBy: text('added_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    removedAt: integer('removed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index('project_members_user').on(t.userId, t.projectId),
    check('project_members_role_chk', sql`${t.role} IN ('viewer', 'commenter', 'editor', 'manager')`),
  ],
)

/** みんな用のピン留め（プロジェクトの上の段。6件までは口が守る）。項目を完全に消すと一緒に消える。 */
export const projectPins = sqliteTable(
  'project_pins',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    pinnedBy: text('pinned_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.artifactId] })],
)

/**
 * プロジェクトへの招待（SPEC 5.6）。今の `invitations` と同じ列の形（`kind`、`artifact_id`、`target_key` は持たない）。
 * - **印は、照らす値（SHA-256 の16進）だけを持つ**（`token_hash`）。元の印はリンクの中だけ。
 * - 生きている（取り消しておらず、受けていない）招待は、同じプロジェクト・同じ宛先に1つ。
 * - プロジェクト（いちばん上のフォルダ）を消すと、一緒に消える。
 */
export const projectInvitations = sqliteTable(
  'project_invitations',
  {
    id: id(),
    orgId: text('org_id')
      .notNull()
      .references(() => orgs.id),
    projectId: text('project_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    /** viewer・commenter・editor（管理の役割では招かない）。 */
    role: text('role', { enum: ['viewer', 'commenter', 'editor'] }).notNull(),
    /** 宛先のメール（小文字にしたもの）。 */
    email: text('email').notNull(),
    /** 宛先のメールの SHA-256（mail/outbox.ts の `emailHash` と同じ作り方）。 */
    emailHash: text('email_hash').notNull(),
    /** 印の SHA-256。 */
    tokenHash: text('token_hash').notNull(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id),
    acceptedAt: integer('accepted_at'),
    acceptedBy: text('accepted_by').references(() => users.id),
  },
  (t) => [
    uniqueIndex('project_invitations_token_unq').on(t.tokenHash),
    uniqueIndex('project_invitations_live_unq')
      .on(t.projectId, t.emailHash)
      .where(sql`${t.revokedAt} IS NULL AND ${t.acceptedAt} IS NULL`),
    index('project_invitations_email').on(t.emailHash),
    index('project_invitations_org_created').on(t.orgId, t.createdAt),
    index('project_invitations_inviter_created').on(t.invitedBy, t.createdAt),
    check('project_invitations_role_chk', sql`${t.role} IN ('viewer', 'commenter', 'editor')`),
    check('project_invitations_email_chk', sql`length(${t.email}) BETWEEN 3 AND 254`),
    check('project_invitations_hash_chk', sql`${isSha256Hex(t.tokenHash)} AND ${isSha256Hex(t.emailHash)}`),
    check('project_invitations_expires_chk', sql`${t.expiresAt} > ${t.createdAt}`),
    check('project_invitations_accepted_chk', sql`(${t.acceptedAt} IS NULL) = (${t.acceptedBy} IS NULL)`),
    check('project_invitations_revoked_chk', sql`(${t.revokedAt} IS NULL) = (${t.revokedBy} IS NULL)`),
  ],
)

/**
 * 送る仕組みの全体の状態（行は `key = 'sending'` の1つだけ）。
 * - `paused_reason`: アカウントが止められた・送り元の設定が壊れた → 全部止める（管理者が戻すまで）。
 * - `hold_until`: 1日の上限に当たった → この時刻まで送らない（翌日）。
 */
export const mailState = sqliteTable(
  'mail_state',
  {
    key: text('key').primaryKey(),
    pausedReason: text('paused_reason', { enum: ['account_suspended', 'sender_not_ready'] }),
    /** 止めた時の断りの印（`E_…`）。 */
    pausedError: text('paused_error'),
    pausedAt: integer('paused_at'),
    holdUntil: integer('hold_until'),
    /** 何の待ちか（`E_DAILY_LIMIT_EXCEEDED` など）。 */
    holdError: text('hold_error'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('mail_state_key_chk', sql`${t.key} = 'sending'`),
    check(
      'mail_state_paused_chk',
      sql`${t.pausedReason} IS NULL OR ${t.pausedReason} IN ('account_suspended', 'sender_not_ready')`,
    ),
    check('mail_state_paused_at_chk', sql`(${t.pausedReason} IS NULL) = (${t.pausedAt} IS NULL)`),
  ],
)

// ---------------------------------------------------------------------------------------------
// 退会（TK-5。SPEC v08 の 7.5、2a 章 X3）。経路は src/routes/account.ts、消すのは src/lib/account-deletion.ts と
// src/cron/account-purge.ts。移行は 0016_account_deletion。
// ---------------------------------------------------------------------------------------------

/**
 * 退会の申し込み1つ（1人に1行）。
 * - `pending`: 猶予の間（利用者は `is_active = 0`。取り消せる。取り消すと行を消し、`is_active` を戻す）。
 * - `purging`: 猶予が切れて、定期実行が消している（もう取り消せない）。`claim_id`・`claimed_until` は、定期実行が
 *   重なっても1つだけが進めるための印（期限が切れたら、次の回が続きから進める）。
 * - `done`: 消し終えた（行は ID と時刻だけ。人を指す値は持たない）。
 * `delete_org_ids` は、申し込みのときに「組織ごと消す」と選んだチームの組織の ID（JSON の文字の並び）。
 */
export const accountDeletions = sqliteTable(
  'account_deletions',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id),
    state: text('state', { enum: ['pending', 'purging', 'done'] }).notNull(),
    requestedAt: integer('requested_at').notNull(),
    /** この時刻から後に消す（申し込み＋猶予）。 */
    purgeAfter: integer('purge_after').notNull(),
    deleteOrgIds: text('delete_org_ids', { mode: 'json' }).$type<string[]>().notNull(),
    claimId: text('claim_id'),
    claimedUntil: integer('claimed_until'),
    /** ログインの提供元の側の利用者を消した時刻（差し込んだログインの `deleteUser`）。 */
    externalDeletedAt: integer('external_deleted_at'),
    finishedAt: integer('finished_at'),
  },
  (t) => [
    index('account_deletions_due').on(t.state, t.purgeAfter),
    check('account_deletions_state_chk', sql`${t.state} IN ('pending', 'purging', 'done')`),
    check('account_deletions_purge_after_chk', sql`${t.purgeAfter} > ${t.requestedAt}`),
    check('account_deletions_orgs_chk', sql`json_valid(${t.deleteOrgIds}) AND json_type(${t.deleteOrgIds}) = 'array'`),
    check('account_deletions_claim_chk', sql`(${t.state} = 'purging') OR (${t.claimId} IS NULL)`),
    check('account_deletions_done_chk', sql`(${t.state} = 'done') = (${t.finishedAt} IS NOT NULL)`),
  ],
)

/**
 * 一覧のカードの下見の要約（SPEC_thumbs_v01 5.1。TH-2）。文書ごとに1行、今の中身の分だけ。部屋（中身が変わって約 30 秒後）と
 * cron（後から埋める）が書く。書くときの勝ち負け（部屋は必ず勝ち番号は下がらない、cron は新しい方が勝つ）は `lib/preview/store.ts`。完全削除・退会で一緒に消える（CASCADE）。
 * `json` は 4096 バイトまでの要約（形は `@app/shared/preview`）。作れなかったときは NULL（一覧は飾りに落ちる）。
 * CHECK は付けない（形と大きさは、書く前と描く前の両方で `checkPreview` が守る。決まりを変えるたびに表を作り直さないため）。
 */
export const artifactPreviews = sqliteTable('artifact_previews', {
  artifactId: text('artifact_id')
    .primaryKey()
    .references(() => artifacts.id, { onDelete: 'cascade' }),
  /** 元にした中身の改訂番号（部屋の rev。版から作ったときは、その版の rev）。 */
  rev: integer('rev').notNull(),
  /** 要約の形の版（`PREVIEW_VERSION`）。 */
  v: integer('v').notNull(),
  json: text('json'),
  updatedAt: integer('updated_at').notNull(),
})

/**
 * エージェントの上げる券（TD-6。SPEC_files_v02 の 5.1・6.4）。移行 0019。
 * `upload_file` が、申告（中身の SHA-256・大きさ・名前）と、出したエージェント（鍵・許可）と、文書に結び付けて出す。
 * 券そのものは持たない（`token_hash` は SHA-256 だけ）。使うのは1回（`used_at`）、30 分まで（`expires_at`）。
 * 使う時に、出したエージェントの権限を確かめ直す（mcp/upload.ts）。期限の切れた行は、毎時の定期実行が消す。
 */
export const uploadTickets = sqliteTable(
  'upload_tickets',
  {
    id: id(),
    tokenHash: text('token_hash').notNull(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 出したエージェント（API キーか OAuth）と、頼んだ人。人は出せない。 */
    ...actorColumns(),
    /** OAuth のクライアントの ID（`Person.clientId`。OAuth のときだけ）。使う時に「誰か」を作り直すのに要る。 */
    clientId: text('client_id'),
    /** 申告の中身の SHA-256（16進64字）。これと違う中身は受けない。 */
    contentHash: text('content_hash').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /** 申告の名前（掃除した後）。 */
    fileName: text('file_name').notNull(),
    expiresAt: integer('expires_at').notNull(),
    /** 使った時刻（使ったら印。2回目は断る）。 */
    usedAt: integer('used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('upload_tickets_token_unq').on(t.tokenHash),
    index('upload_tickets_expires').on(t.expiresAt),
    index('upload_tickets_artifact').on(t.artifactId),
    check('upload_tickets_token_hash_chk', isSha256Hex(t.tokenHash)),
    check('upload_tickets_content_hash_chk', isSha256Hex(t.contentHash)),
    check('upload_tickets_size_chk', sql`${t.sizeBytes} > 0`),
    check('upload_tickets_name_chk', sql`length(${t.fileName}) BETWEEN 1 AND 200`),
    check('upload_tickets_agent_chk', sql`${t.actorVia} IN ('api_key', 'oauth')`),
    check('upload_tickets_client_chk', sql`(${t.actorVia} = 'oauth') = (${t.clientId} IS NOT NULL)`),
    ...actorChecks('upload_tickets', t),
  ],
)

// ---------------------------------------------------------------------------------------------
// 型
// ---------------------------------------------------------------------------------------------

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type Org = typeof orgs.$inferSelect
export type NewOrg = typeof orgs.$inferInsert
export type OrgMember = typeof orgMembers.$inferSelect
export type NewOrgMember = typeof orgMembers.$inferInsert
export type Folder = typeof folders.$inferSelect
export type NewFolder = typeof folders.$inferInsert
export type Artifact = typeof artifacts.$inferSelect
export type ArtifactPreviewRow = typeof artifactPreviews.$inferSelect
export type NewArtifact = typeof artifacts.$inferInsert
export type Version = typeof versions.$inferSelect
export type NewVersion = typeof versions.$inferInsert
export type Attachment = typeof attachments.$inferSelect
export type NewAttachment = typeof attachments.$inferInsert
export type Pin = typeof pins.$inferSelect
export type RecentOpen = typeof recentOpens.$inferSelect
export type Share = typeof shares.$inferSelect
export type NewShare = typeof shares.$inferInsert
export type CommentThread = typeof commentThreads.$inferSelect
export type NewCommentThread = typeof commentThreads.$inferInsert
export type Comment = typeof comments.$inferSelect
export type NewComment = typeof comments.$inferInsert
export type CommentReactionRow = typeof commentReactions.$inferSelect
export type Notification = typeof notifications.$inferSelect
export type NewNotification = typeof notifications.$inferInsert
export type ArtifactEvent = typeof events.$inferSelect
export type NewArtifactEvent = typeof events.$inferInsert
export type ApiKeyRow = typeof apiKeys.$inferSelect
export type NewApiKeyRow = typeof apiKeys.$inferInsert
export type OAuthConsentRow = typeof oauthConsents.$inferSelect
export type NewOAuthConsentRow = typeof oauthConsents.$inferInsert
export type OAuthGrantRow = typeof oauthGrants.$inferSelect
export type NewOAuthGrantRow = typeof oauthGrants.$inferInsert
export type OAuthAuthCodeRow = typeof oauthAuthCodes.$inferSelect
export type OAuthAccessTokenRow = typeof oauthAccessTokens.$inferSelect
export type OAuthRefreshTokenRow = typeof oauthRefreshTokens.$inferSelect
export type NewOAuthRefreshTokenRow = typeof oauthRefreshTokens.$inferInsert
export type Approval = typeof approvals.$inferSelect
export type NewApproval = typeof approvals.$inferInsert
export type Question = typeof questions.$inferSelect
export type NewQuestion = typeof questions.$inferInsert
export type RoomOutboxRow = typeof roomOutbox.$inferSelect
export type NewRoomOutboxRow = typeof roomOutbox.$inferInsert
export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect
export type NewIdempotencyKeyRow = typeof idempotencyKeys.$inferInsert
export type AuditLogRow = typeof auditLog.$inferSelect
export type NewAuditLogRow = typeof auditLog.$inferInsert
export type ProjectRow = typeof projects.$inferSelect
export type NewProjectRow = typeof projects.$inferInsert
export type ProjectMemberRow = typeof projectMembers.$inferSelect
export type NewProjectMemberRow = typeof projectMembers.$inferInsert
export type ProjectPinRow = typeof projectPins.$inferSelect
export type ProjectInvitationRow = typeof projectInvitations.$inferSelect

/** 移行が作る表の名前（SPEC 5.2 の24個と、T2a-10 の `questions`）。テストが、移行の中身と突き合わせる。 */
export const TABLE_NAMES = [
  'users',
  'orgs',
  'org_members',
  'artifacts',
  'attachments',
  'folders',
  'pins',
  'versions',
  'shares',
  'comment_threads',
  'comments',
  'comment_reactions',
  'notifications',
  'events',
  'api_keys',
  'oauth_consents',
  'oauth_grants',
  'oauth_auth_codes',
  'oauth_access_tokens',
  'oauth_refresh_tokens',
  'approvals',
  'questions',
  'room_outbox',
  'idempotency_keys',
  'audit_log',
  'mail_outbox',
  'mail_blocks',
  'mail_state',
  'invitations',
  'account_deletions',
  'artifact_previews',
  'upload_tickets',
  'recent_opens',
  'projects',
  'project_members',
  'project_pins',
  'project_invitations',
] as const
