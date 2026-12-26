// 役割と「できる・できない」の表（SPEC 9.1、5.2 の `shares`）。
//
// **この表が、ただ1つの正。** サーバーの権限の判定（packages/api/src/authz/access.ts）も、画面
// （ボタンを出す・出さない）も、ここを読む。役割 × 操作 のマスは `ARTIFACT_ACTION_RULES`、
// `ORG_ACTION_RULES`、`PROJECT_ACTION_RULES`（SPEC_projects）の3つだけに書いてあり、ほかの場所に書き写さない。
// テスト（packages/api/src/authz/matrix.test.ts）が、SPEC 9.1 の表と1マスずつ突き合わせる。
//
// 画面での使い方:
//   canRole(role, 'meta.rename')        役割で、その操作ができるか
//   canOrgRole(orgRole, 'org.settings.manage')
//   canProjectRole(projectRole, 'project.pins.manage')   共有のプロジェクトの役割で（`PROJECT_ACTION_RULES`）
// 画面の答えは目安。本当の判定は、いつもサーバー（期限・ごみ箱・範囲・承認を見る）。

import type { Scope } from './scopes'

// ---------------------------------------------------------------------------------------------
// 役割と種類の言葉
// ---------------------------------------------------------------------------------------------

/** 共有で渡せる役割。弱い順。 */
export const SHARE_ROLES = ['viewer', 'commenter', 'editor'] as const
export type ShareRole = (typeof SHARE_ROLES)[number]

/** 文書・ボードに対する役割。弱い順。`owner` は共有では渡せない（持ち主だけ）。 */
export const ARTIFACT_ROLES = [...SHARE_ROLES, 'owner'] as const
export type ArtifactRole = (typeof ARTIFACT_ROLES)[number]

/**
 * 組織の中の役割（`org_members`）。弱い順。
 * `guest` は、組織の外の人（SPEC 9.1）。指名で共有されたものだけを使う。組織の全員あての共有は受けない。
 * その組織に作れない。フォルダとメンバーの一覧は見えない。外部共有がオフの間は、何もできない。
 */
export const ORG_ROLES = ['guest', 'member', 'admin', 'owner'] as const
export type OrgRole = (typeof ORG_ROLES)[number]

/** メンバー以上（ゲストでない）か。持ち主になれる・組織の全員あての共有を受けるのは、メンバー以上だけ。 */
export function isOrgMember(role: OrgRole | null): boolean {
  return role !== null && role !== 'guest'
}

/**
 * アーティファクトの種類。`sheet`（段S）と `slides`（段L）は TC-1 で足した: 保存と一覧はできるが、**部屋は書き込みを全部断る**
 * （`room/validate.ts` の `rulesFor`）。中身の検査は TS-2・TL-2 が足す。`page`（段P）は TP-2 で足した（D1 の `kind_v2` には
 * TC-1 から入っていた）。作れる種類（`CREATABLE_KINDS`）には、道具と画面ができるまで入れない。
 */
export const ARTIFACT_KINDS = ['doc', 'board', 'sheet', 'slides', 'page'] as const
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

/** 作れる種類（API の作る口と、作るメニュー）。新しい種類は、部屋の検査と画面ができてから足す。 */
export const CREATABLE_KINDS = ['doc', 'board'] as const satisfies readonly ArtifactKind[]
export type CreatableKind = (typeof CREATABLE_KINDS)[number]

/** 共有の相手の種類（`shares.subject_type`）。`group` は段2b。 */
export const SHARE_SUBJECT_TYPES = ['user', 'org', 'link'] as const
export type ShareSubjectType = (typeof SHARE_SUBJECT_TYPES)[number]

const includes = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value)

/** 受け取った値が、共有で渡せる役割かどうか（`owner` は渡せない）。 */
export const isShareRole = (value: unknown): value is ShareRole => includes(SHARE_ROLES, value)
export const isArtifactRole = (value: unknown): value is ArtifactRole => includes(ARTIFACT_ROLES, value)
export const isOrgRole = (value: unknown): value is OrgRole => includes(ORG_ROLES, value)
export const isArtifactKind = (value: unknown): value is ArtifactKind => includes(ARTIFACT_KINDS, value)
export const isCreatableKind = (value: unknown): value is CreatableKind => includes(CREATABLE_KINDS, value)
export const isShareSubjectType = (value: unknown): value is ShareSubjectType => includes(SHARE_SUBJECT_TYPES, value)

/** `role` が `min` 以上か。 */
export function roleAtLeast(role: ArtifactRole, min: ArtifactRole): boolean {
  return ARTIFACT_ROLES.indexOf(role) >= ARTIFACT_ROLES.indexOf(min)
}

/** 2つの役割の強いほう。 */
export function strongerRole<R extends ArtifactRole>(a: R | null, b: R | null): R | null {
  if (a === null) return b
  if (b === null) return a
  return ARTIFACT_ROLES.indexOf(a) >= ARTIFACT_ROLES.indexOf(b) ? a : b
}

export function orgRoleAtLeast(role: OrgRole, min: OrgRole): boolean {
  return ORG_ROLES.indexOf(role) >= ORG_ROLES.indexOf(min)
}

// ---------------------------------------------------------------------------------------------
// 操作の決まりの形
// ---------------------------------------------------------------------------------------------

/**
 * セッションでない道（API キー・OAuth のエージェント）からの扱い。
 * - `allow`: 範囲（scope）があれば通す
 * - `approval`: 範囲があっても、人の承認が要る（SPEC 7.4。承認の中身は T1-8b）
 * - `approval_if_public`: 公開リンクで共有中のものを変えるときだけ、人の承認が要る（SPEC 7.4）
 * - `deny`: 範囲があっても通さない
 */
export type ViaRule = 'allow' | 'approval' | 'approval_if_public' | 'deny'

interface ViaRules {
  /**
   * API キーと OAuth に要る権限の言葉（SPEC 7.3）。`null` は、当てはまる言葉が無い
   * （`apiKey`・`oauth` が `deny` なら「人（セッション）だけ」。`allow` なら、範囲が無くても通す）。
   * セッションは範囲を持たない（人としての全部）。
   */
  readonly scope: Scope | null
  /**
   * `scope` の代わりに、これがあっても通る言葉（T2b-2。SPEC v06 R1）。どちらか1つがあればよい。`comment.answer` だけが
   * 持つ（`artifacts:write` か `comments:reply`）。
   */
  readonly orScope?: Scope
  /** API キーからの扱い。 */
  readonly apiKey: ViaRule
  /** OAuth（エージェント）からの扱い。 */
  readonly oauth: ViaRule
}

export interface ArtifactActionRule extends ViaRules {
  /** この操作に要る、いちばん弱い役割。`null` は、役割では決まらない（組織の管理者だけ）。 */
  readonly minRole: ArtifactRole | null
  /** 公開リンクだけで来た人ができるか（リンクが指す版に限る。SPEC 9.1）。 */
  readonly link: boolean
  /** 共有されていない組織の管理者ができるか（SPEC 9.1「組織の管理者」）。 */
  readonly orgAdmin: boolean
  /** ごみ箱の中のものに対する操作か。そうでない操作は、ごみ箱の中のものには全部できない。 */
  readonly trashed: boolean
}

export interface OrgActionRule extends ViaRules {
  /** この操作に要る、いちばん弱い組織の役割。 */
  readonly minOrgRole: OrgRole
}

export interface AccountActionRule extends ViaRules {}

const SESSION_ONLY = { scope: null, apiKey: 'deny', oauth: 'deny' } as const
const READ = { scope: 'artifacts:read', apiKey: 'allow', oauth: 'allow' } as const
const WRITE = { scope: 'artifacts:write', apiKey: 'allow', oauth: 'allow' } as const
/** 本文を変える操作。公開共有中は、エージェントと API キーからは承認つき（SPEC 7.4）。 */
const WRITE_CONTENT = { scope: 'artifacts:write', apiKey: 'approval_if_public', oauth: 'approval_if_public' } as const
const NOT_FOR_LINK_OR_ADMIN = { link: false, orgAdmin: false, trashed: false } as const

// ---------------------------------------------------------------------------------------------
// 文書・ボードに対する操作（SPEC 9.1 の表）
// ---------------------------------------------------------------------------------------------

export const ARTIFACT_ACTION_RULES = {
  // --- 閲覧（読む、書き出す） ---
  /** 題・種類と、今の中身を読む。 */
  'artifact.read': { minRole: 'viewer', ...READ, ...NOT_FOR_LINK_OR_ADMIN },
  /** 書き出す。 */
  'artifact.export': { minRole: 'viewer', ...READ, ...NOT_FOR_LINK_OR_ADMIN },
  /** 保存済みの版の写しと、その版の添付を読む。公開リンクは、リンクが指す版だけ。 */
  'version.read': { minRole: 'viewer', ...READ, link: true, orgAdmin: false, trashed: false },
  /** 版の履歴（一覧）を見る。 */
  'version.list': { minRole: 'viewer', ...READ, ...NOT_FOR_LINK_OR_ADMIN },
  /** 部屋につなぐ（WebSocket）。接続券は、セッションの人にだけ出す（SPEC 6.2）。 */
  'room.connect': { minRole: 'viewer', ...SESSION_ONLY, ...NOT_FOR_LINK_OR_ADMIN },
  /** 複製する（写しは、複製した人のものになる）。 */
  'artifact.duplicate': { minRole: 'viewer', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },
  /** スター（自分だけの印。前の名前は `artifact.pin`。決まりは同じ。SPEC_projects v03 T1）。 */
  'artifact.star': { minRole: 'viewer', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },

  // --- コメント（上に加えて、コメントと返信、エージェントに送る） ---
  /** コメントを見る（SPEC 5.2「コメント以上」）。 */
  'comment.read': { minRole: 'commenter', ...READ, ...NOT_FOR_LINK_OR_ADMIN },
  /** コメント・返信を書く、解決にする。 */
  'comment.write': { minRole: 'commenter', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },
  /**
   * 返信する・スレッドを解決にする（T2b-2。SPEC v06 R1）。`comment.write` と同じ決まりで、範囲は `artifacts:write` **か**
   * `comments:reply`。エージェントが答えられるのは、エージェントに送られたスレッドだけ（routes/comments.ts が見る）。
   * 開き直す・新しいスレッド・直す・消す・反応は、今までどおり `comment.write`。
   */
  'comment.answer': { minRole: 'commenter', ...WRITE, orScope: 'comments:reply', ...NOT_FOR_LINK_OR_ADMIN },
  /** コメントを「エージェントに送る」（段2a）。 */
  'comment.send_to_agent': { minRole: 'commenter', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },

  // --- 編集（上に加えて、本文の編集、版を写す、復元） ---
  /** 本文を書く。 */
  'content.edit': { minRole: 'editor', ...WRITE_CONTENT, ...NOT_FOR_LINK_OR_ADMIN },
  /** 版を写す（手動）。 */
  'version.create': { minRole: 'editor', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },
  /** 前の版に戻す（新しい版として足す）。 */
  'version.restore': { minRole: 'editor', ...WRITE_CONTENT, ...NOT_FOR_LINK_OR_ADMIN },
  /** 出来事を読む（SPEC 5.2「編集以上と、その人のエージェント」）。 */
  'events.read': { minRole: 'editor', ...READ, ...NOT_FOR_LINK_OR_ADMIN },

  // --- オーナー（題の変更、フォルダ、共有、削除、承認） ---
  /** 題を変える。 */
  'meta.rename': { minRole: 'owner', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },
  /** フォルダを変える（移動）。 */
  'meta.move': { minRole: 'owner', ...WRITE, ...NOT_FOR_LINK_OR_ADMIN },
  /** 共有の一覧（だれに、どの役割で）を見る。 */
  'share.view': { minRole: 'owner', ...READ, ...NOT_FOR_LINK_OR_ADMIN },
  /** 共有を狭める（取り消す、役割を下げる、期限を縮める）。承認は要らない。 */
  'share.narrow': {
    minRole: 'owner',
    scope: 'sharing:write',
    apiKey: 'allow',
    oauth: 'allow',
    ...NOT_FOR_LINK_OR_ADMIN,
  },
  /** 共有を広げる（足す、役割を上げる、リンクを作る、期限を延ばす）。人でなければ、人の承認つき。 */
  'share.widen': {
    minRole: 'owner',
    scope: 'sharing:write',
    apiKey: 'approval',
    oauth: 'approval',
    ...NOT_FOR_LINK_OR_ADMIN,
  },
  /** ごみ箱へ入れる。エージェント（OAuth）からは消せない。API キーは `artifacts:delete` があるときだけ。 */
  'artifact.trash': {
    minRole: 'owner',
    scope: 'artifacts:delete',
    apiKey: 'allow',
    oauth: 'deny',
    ...NOT_FOR_LINK_OR_ADMIN,
  },
  /** ごみ箱から戻す。 */
  'artifact.restore': {
    minRole: 'owner',
    scope: 'artifacts:delete',
    apiKey: 'allow',
    oauth: 'deny',
    link: false,
    orgAdmin: false,
    trashed: true,
  },
  /** 完全に削除する（戻せない）。人だけ。 */
  'artifact.purge': { minRole: 'owner', ...SESSION_ONLY, link: false, orgAdmin: false, trashed: true },
  /**
   * ほかの人のコメントを消す（T2a-8。SPEC v05 の T2a-8 の行。荒らしや誤投稿の片づけ）。直すことはできない。人だけ
   * （エージェントには、ほかの人の書いたものを消させない）。消したことは、監査と出来事に残す。
   */
  'comment.moderate': { minRole: 'owner', ...SESSION_ONLY, ...NOT_FOR_LINK_OR_ADMIN },
  /** エージェントの頼み（承認）を決める。人だけ。 */
  'approval.decide': { minRole: 'owner', ...SESSION_ONLY, ...NOT_FOR_LINK_OR_ADMIN },

  // --- 組織の管理者（中身は読めない） ---
  /** 部屋の修復（中身は画面に出ない。SPEC 6.2）。役割ではなく、組織の管理者かどうかで決まる。 */
  'admin.room_repair': { minRole: null, ...SESSION_ONLY, link: false, orgAdmin: true, trashed: false },
} as const satisfies Record<string, ArtifactActionRule>

export type ArtifactAction = keyof typeof ARTIFACT_ACTION_RULES
export const ARTIFACT_ACTIONS = Object.keys(ARTIFACT_ACTION_RULES) as ArtifactAction[]

/** 役割で、その操作ができるか（期限・ごみ箱・範囲は見ない。それはサーバーの判定）。 */
export function canRole(role: ArtifactRole | null, action: ArtifactAction): boolean {
  const min: ArtifactRole | null = ARTIFACT_ACTION_RULES[action].minRole
  return role !== null && min !== null && roleAtLeast(role, min)
}

/** 公開リンクだけで来た人が、その操作をできるか。 */
export function canLink(action: ArtifactAction): boolean {
  return ARTIFACT_ACTION_RULES[action].link
}

// ---------------------------------------------------------------------------------------------
// 組織に対する操作（SPEC 9.1「組織の管理者」「ゲスト」、5.2 の folders「メンバー」）
// どれも、メンバー以上。ゲストは、組織に対する操作を1つもできない。
// ---------------------------------------------------------------------------------------------

export const ORG_ACTION_RULES = {
  /** 組織の名前と、自分の所属を見る。 */
  'org.read': { minOrgRole: 'member', ...READ },
  /** メンバーの一覧を見る（指名の共有の相手を選ぶため）。 */
  'org.members.read': { minOrgRole: 'member', ...READ },
  /** フォルダを見る。 */
  'folder.read': { minOrgRole: 'member', ...READ },
  /** フォルダを作る・直す・消す。 */
  'folder.manage': { minOrgRole: 'member', ...WRITE },
  /** この組織に、文書・ボードを作る。 */
  'artifact.create': { minOrgRole: 'member', ...WRITE },
  /** メンバーを足す・外す・役割を変える。 */
  'org.members.manage': { minOrgRole: 'admin', ...SESSION_ONLY },
  /** 外部共有のオンオフ。 */
  'org.settings.manage': { minOrgRole: 'admin', ...SESSION_ONLY },
  /** 監査の記録を読む。 */
  'org.audit.read': { minOrgRole: 'admin', ...SESSION_ONLY },
  /**
   * 人を外す・ゲストに替えるときに、その人が持ち主の文書・ボードを、別のメンバーに移す（SPEC 9.1）。
   * 管理者が、共有されていない文書に届く、ただ1つの道（移す先に自分を選べば、自分のものになる）。
   * 人だけ。監査の記録に必ず残す。**中身を読む操作ではない**（管理者が中身を読めない決まりは、そのまま）。
   */
  'org.artifacts.reassign': { minOrgRole: 'admin', ...SESSION_ONLY },
} as const satisfies Record<string, OrgActionRule>

export type OrgAction = keyof typeof ORG_ACTION_RULES
export const ORG_ACTIONS = Object.keys(ORG_ACTION_RULES) as OrgAction[]

/** 組織の役割で、その操作ができるか。 */
export function canOrgRole(role: OrgRole | null, action: OrgAction): boolean {
  return role !== null && orgRoleAtLeast(role, ORG_ACTION_RULES[action].minOrgRole)
}

/** 組織の管理者（admin か owner）かどうか。 */
export function isOrgAdmin(role: OrgRole | null): boolean {
  return role !== null && orgRoleAtLeast(role, 'admin')
}

// ---------------------------------------------------------------------------------------------
// プロジェクト（いちばん上のフォルダ）と、その中のフォルダに対する操作（SPEC_projects v07 の 5.3・5.5・9.1）
//
// プロジェクトは2つの形がある:
//   - 整理だけ（`projects` の行が無いか、`shared_at` が空）: 今のフォルダと同じ。組織のメンバーならだれでも。ゲストは見えない。
//     API キーと OAuth からの道も今と同じ（`organize` の道の決まり。フォルダを変える操作は `folder.manage` と同じ）。
//   - 共有（`shared_at` が入っている）: プロジェクトの役割（メンバーの役割か、「組織の全員」の役割）で決まる。
//     メンバーでない組織の管理者は、中を見られない（管理の人が居ないときに、管理の人を決めることだけができる）。
//     形を変える操作（名前と説明、中のフォルダ、消す）は、人だけ（上に持つ道の決まり）。
// 共有が止まっている（`paused_at` が入っている）間は、狭める操作と見る操作と、管理の人を決める操作だけ（`paused: true` のもの）。
// 判定は packages/api/src/authz/access.ts の `decideFolder`。中の項目に対する役割は `effectiveRole`（項目の判定）が数える。
// ---------------------------------------------------------------------------------------------

/** プロジェクトの役割。弱い順。`manager`（管理）は、中の項目に対しては `editor` として数える（持ち主にはならない）。 */
export const PROJECT_ROLES = ['viewer', 'commenter', 'editor', 'manager'] as const
export type ProjectRole = (typeof PROJECT_ROLES)[number]
export const isProjectRole = (value: unknown): value is ProjectRole => includes(PROJECT_ROLES, value)

export function projectRoleAtLeast(role: ProjectRole, min: ProjectRole): boolean {
  return PROJECT_ROLES.indexOf(role) >= PROJECT_ROLES.indexOf(min)
}

/** 2つのプロジェクトの役割の強いほう。 */
export function strongerProjectRole(a: ProjectRole | null, b: ProjectRole | null): ProjectRole | null {
  if (a === null) return b
  if (b === null) return a
  return projectRoleAtLeast(a, b) ? a : b
}

/** 中の項目に対する役割（`manager` は `editor`）。 */
export function projectRoleToShareRole(role: ProjectRole): ShareRole {
  return role === 'manager' ? 'editor' : role
}

/**
 * プロジェクトに対する操作の決まり。上に持つ道の決まり（`scope`・`apiKey`・`oauth`）は、**共有のプロジェクト**（止まっている
 * 間も）での道（SPEC_projects v07 の 5.3 の道の表）。整理だけのプロジェクトでの道は `organize` に別に持つ。`decideFolder` が、
 * プロジェクトの形で、どちらかを選ぶ。
 */
export interface ProjectActionRule extends ViaRules {
  /** 共有のプロジェクトで要る、いちばん弱い役割。`null` は、役割では決まらない（組織の管理者だけ）。 */
  readonly minProjectRole: ProjectRole | null
  /**
   * 整理だけのプロジェクトでの道の決まり。`null` は、整理だけのプロジェクトではできない（403 `project_not_shared`）。
   * できる操作は、組織のメンバーならだれでも（今のフォルダと同じ）。フォルダを変える操作は、今の `folder.manage` と同じ道
   * （API キーと OAuth からも `artifacts:write` で通る。SPEC_projects の成功の条件 1・24）。
   */
  readonly organize: ViaRules | null
  /** 共有のプロジェクトのメンバーであるゲストが、役割が足りていればできるか（SPEC 9.1: ゲストは作れない、メンバーの一覧は見えない）。 */
  readonly guest: boolean
  /** 共有が止まっている間もできるか（SPEC 5.5: 見る操作と、狭める操作だけ）。 */
  readonly paused: boolean
}

/** 整理だけのプロジェクトで、フォルダを変える操作の道。今の `folder.manage` と同じ（成功の条件 24）。 */
const FOLDER_MANAGE: ViaRules = {
  scope: ORG_ACTION_RULES['folder.manage'].scope,
  apiKey: ORG_ACTION_RULES['folder.manage'].apiKey,
  oauth: ORG_ACTION_RULES['folder.manage'].oauth,
}

export const PROJECT_ACTION_RULES = {
  /** プロジェクトとフォルダの名前、中のフォルダを見る（中の項目の一覧は、項目ごとの判定）。止まっている間も、名前は見える。 */
  'project.read': { minProjectRole: 'viewer', organize: READ, guest: true, paused: true, ...READ },
  /** メンバーの一覧を見る。ゲストは見えない。整理だけのプロジェクトには、メンバーが無い。 */
  'project.members.read': { minProjectRole: 'viewer', organize: null, guest: false, paused: true, ...READ },
  /**
   * 中で項目を作る、自分の項目を中へ入れる。どちらの形でも、道では断らない（共有のプロジェクトへのエージェントの承認は、
   * 置き場を知る口が決める。SPEC_projects 7章）。
   */
  'project.items.add': { minProjectRole: 'editor', organize: WRITE, guest: false, paused: false, ...WRITE },
  // 中のフォルダを変える4つと、プロジェクトそのものを直す・消す操作: 整理だけなら今の `folder.manage` と同じ道。
  // 共有のプロジェクトでは人だけ（名前や説明は、メンバーとゲストに見えるので、エージェントに書かせない。SPEC_projects 5.3・9.2）。
  /** 中にフォルダを作る。 */
  'project.folder.create': {
    minProjectRole: 'editor',
    organize: FOLDER_MANAGE,
    guest: false,
    paused: false,
    ...SESSION_ONLY,
  },
  /** 中のフォルダの名前を替える（プロジェクトそのものの名前は `project.update`）。 */
  'project.folder.rename': {
    minProjectRole: 'editor',
    organize: FOLDER_MANAGE,
    guest: false,
    paused: false,
    ...SESSION_ONLY,
  },
  /** 中のフォルダを、同じプロジェクトの中で動かす。 */
  'project.folder.move': {
    minProjectRole: 'editor',
    organize: FOLDER_MANAGE,
    guest: false,
    paused: false,
    ...SESSION_ONLY,
  },
  /** 中のフォルダを消す。 */
  'project.folder.delete': {
    minProjectRole: 'editor',
    organize: FOLDER_MANAGE,
    guest: false,
    paused: false,
    ...SESSION_ONLY,
  },
  /** みんな用のピン留めを足す・外す・並べ替える。人だけ。 */
  'project.pins.manage': { minProjectRole: 'editor', organize: null, guest: true, paused: false, ...SESSION_ONLY },
  /** プロジェクトそのものの名前と説明を直す。 */
  'project.update': { minProjectRole: 'manager', organize: FOLDER_MANAGE, guest: false, paused: true, ...SESSION_ONLY },
  /** 「メンバーと使う」に切り替える（押した人が管理の役割になる）。整理だけのプロジェクトでも、人だけ（見える人を増やす）。 */
  'project.share': {
    minProjectRole: 'manager',
    organize: SESSION_ONLY,
    guest: false,
    paused: false,
    ...SESSION_ONLY,
  },
  /** 広げる: メンバーを足す・招く、役割を上げる、「組織の全員」の役割を入れる・上げる。人だけ。 */
  'project.widen': { minProjectRole: 'manager', organize: null, guest: false, paused: false, ...SESSION_ONLY },
  /** 狭める: メンバーを外す、役割を下げる、「組織の全員」を下げる・外す、共有をやめる、確かめ直す。人だけ。 */
  'project.narrow': { minProjectRole: 'manager', organize: null, guest: false, paused: true, ...SESSION_ONLY },
  /** 人の項目をプロジェクトから外す（行き先は組織の直下）。人だけ。 */
  'project.items.remove': {
    minProjectRole: 'manager',
    organize: null,
    guest: false,
    paused: true,
    ...SESSION_ONLY,
  },
  /** プロジェクトそのものを消す。 */
  'project.delete': { minProjectRole: 'manager', organize: FOLDER_MANAGE, guest: false, paused: true, ...SESSION_ONLY },
  /**
   * 管理の人が居なくなった共有のプロジェクトに、管理の人を決める。組織の管理者だけ（そのプロジェクトのメンバーでも、
   * メンバーでなくてもよい。SPEC_projects v07 の 9.1）。人だけ。
   * 止まっている間もできる（できないと、管理の人の居ない止まったプロジェクトは、だれも再開できない。止まっている間は
   * プロジェクトの役割が項目を開かないので、決めても広がらない）。
   */
  'project.manager.appoint': {
    minProjectRole: null,
    organize: null,
    guest: false,
    paused: true,
    ...SESSION_ONLY,
  },
} as const satisfies Record<string, ProjectActionRule>

export type ProjectAction = keyof typeof PROJECT_ACTION_RULES
export const PROJECT_ACTIONS = Object.keys(PROJECT_ACTION_RULES) as ProjectAction[]

/** 共有のプロジェクトの役割で、その操作ができるか（止まっている・ゲスト・道は見ない。それはサーバーの判定）。 */
export function canProjectRole(role: ProjectRole | null, action: ProjectAction): boolean {
  const min: ProjectRole | null = PROJECT_ACTION_RULES[action].minProjectRole
  return role !== null && min !== null && projectRoleAtLeast(role, min)
}

// ---------------------------------------------------------------------------------------------
// 自分のアカウントに対する操作（SPEC 9.1「API キー: キーを作る、キーを消す、はできない」）
// ---------------------------------------------------------------------------------------------

export const ACCOUNT_ACTION_RULES = {
  /** API キーを作る・取り消す・一覧を見る。人だけ。 */
  'api_key.manage': SESSION_ONLY,
  /** つないだエージェント（OAuth の許可）の一覧を見る・取り消す。人だけ。 */
  'oauth_grant.manage': SESSION_ONLY,
  /** 自分と所属を読む（`GET /api/me`、`whoami`）。どの道でも、範囲が無くても読める。 */
  'account.read': { scope: null, apiKey: 'allow', oauth: 'allow' },
} as const satisfies Record<string, AccountActionRule>

export type AccountAction = keyof typeof ACCOUNT_ACTION_RULES
export const ACCOUNT_ACTIONS = Object.keys(ACCOUNT_ACTION_RULES) as AccountAction[]

export type AnyAction = ArtifactAction | OrgAction | ProjectAction | AccountAction

/** その範囲の組で、決まりの範囲の言葉を満たすか（`scope` か `orScope` のどちらか）。言葉の無い決まりは、いつも満たす。 */
export function scopeSatisfied(rule: Pick<ViaRules, 'scope' | 'orScope'>, has: (scope: Scope) => boolean): boolean {
  if (rule.scope === null) return true
  return has(rule.scope) || (rule.orScope !== undefined && has(rule.orScope))
}

/**
 * どの操作にも共通の、道（via）の決まりを引く。プロジェクトの操作は、共有のプロジェクトでの道（厳しいほう）を返す。
 * 整理だけのプロジェクトでの道は `PROJECT_ACTION_RULES[action].organize`。
 */
export function viaRulesOf(action: AnyAction): ViaRules {
  if (action in ARTIFACT_ACTION_RULES) return ARTIFACT_ACTION_RULES[action as ArtifactAction]
  if (action in ORG_ACTION_RULES) return ORG_ACTION_RULES[action as OrgAction]
  if (action in PROJECT_ACTION_RULES) return PROJECT_ACTION_RULES[action as ProjectAction]
  return ACCOUNT_ACTION_RULES[action as AccountAction]
}
