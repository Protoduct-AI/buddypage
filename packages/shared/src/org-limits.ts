// 組織ごとの上限と使用量の形（TC-4。SPEC v08 5章 TC-4、7.2）。答える口は packages/api/src/lib/limits/。
//
// - 上限は「この組織は、あと何を作れるか」の答え。数の上限は null が「上限なし」。
// - 止めるのは、**作る・上げる・公開する・招く**だけ。読む・書き出す・消すは、上限を越えていても止めない。
// - OSS 版（セルフホスト）は、いつも上限なし（設定で数を置ける）。クラウド版は、プランから答える（TK-2。差し込み口）。
// - 技術の上限（文書の大きさなど）は limits.ts。こちらは、組織の持ち物の数と量。

import { ARTIFACT_KINDS, type ArtifactKind } from './roles'

/** 数で数える上限の名前（答えと、断る答えの `limit`）。 */
export const ORG_LIMIT_NAMES = [
  'artifacts',
  'attachmentBytes',
  'publicLinks',
  'members',
  'topFolders',
  'sharedProjects',
] as const
export type OrgLimitName = (typeof ORG_LIMIT_NAMES)[number]

/** 種類ごとの可否。`create`: 新しく作る・複製する・ごみ箱から戻す。`publicLink`: 公開リンクを作る。 */
export interface OrgKindRule {
  create: boolean
  publicLink: boolean
}

/** 上限（答えの元。null は上限なし）。 */
export interface OrgLimits {
  /** どこから決めたか。`none`: 上限なし（OSS の既定）。`config`: 配置の設定。`plan`: クラウド版のプラン。 */
  source: 'none' | 'config' | 'plan'
  /** プランの名前（画面に出す。クラウド版だけ）。 */
  plan: string | null
  /** 生きているアーティファクトの数（ごみ箱の中は数えない）。 */
  artifacts: number | null
  /** 添付の合計のバイト数（同じ中身は組織で1回。ごみ箱の中も数える）。 */
  attachmentBytes: number | null
  /** 取り消していない公開リンクの数。 */
  publicLinks: number | null
  /**
   * 登録したての人の組織の、公開リンクの少ない枠（クラウド版。SPEC_open_abuse_v01 の TU-5）。`until`（ミリ秒）までは、新しい公開リンクを
   * 全部で `max` 本までしか作れない。**新しく作るときだけ**の数で、今あるリンクは止めない（止める数は `publicLinks`）。
   * 無ければ、この枠は無い。
   */
  newAccountLinks?: { max: number; until: number }
  /** メンバーの数（owner・admin・member。ゲストは数えない）。 */
  members: number | null
  /**
   * いちばん上のフォルダ（プロジェクト）の数（SPEC_projects 5.4。整理だけも共有も数える）。0 の組織では、中のフォルダも
   * 作れない。切り替え `PROJECTS_MODE` が `off` の間は、確かめない。
   */
  topFolders: number | null
  /** 共有のプロジェクトの数（止まっている物も数える。SPEC_projects 5.4）。確かめるのは共有に切り替える口（T3b）。 */
  sharedProjects: number | null
  /**
   * メンバーの数の上限が、契約で買った人数で決まる（クラウド版のチームのプラン）。上限に当たったら、請求の画面で
   * 人数を増やす案内を出す。無い・false なら、ふつうの案内。
   */
  membersBySeats?: boolean
  /**
   * 1つのファイル（動画・PDF・そのほか）の大きさの上限（バイト。SPEC_files_v02 の 5.5・8.5）。null は上限なし
   * （そのときも技術の上限 95 MiB は当たる）。画像は、これに関わらず画像の上限（10 MiB）。
   */
  fileMaxBytes: number | null
  /** 公開リンクで「そのほか」のファイル（動画・PDF・画像のほか）を配れるか（SPEC_files_v02 の 12章の2。TD-5 が読む）。 */
  publicLinkFiles: boolean
  kinds: Record<ArtifactKind, OrgKindRule>
  /** 読めなかった設定の名前（読めない値は、閉じる側＝0・不可に倒す）。値は入れない。 */
  problems: string[]
}

/** 1つの上限の、今の様子。 */
export interface OrgLimitUsage {
  used: number
  max: number | null
  /** あと作れる数（上限なしは null。越えていれば 0）。 */
  remaining: number | null
}

/** 「この組織は、あと何を作れるか」の答え（`GET /api/org/limits`）。 */
export interface OrgAllowance {
  orgId: string
  source: OrgLimits['source']
  plan: string | null
  items: Record<OrgLimitName, OrgLimitUsage>
  /** 登録したての人の、公開リンクの少ない枠（`OrgLimits.newAccountLinks`）。`items.publicLinks.max` はプランの数のまま。 */
  newAccountLinks?: { max: number; until: number }
  /** 共有が止まっているプロジェクトの数（SPEC_projects 6章。`sharedProjects` の数に含まれる）。 */
  pausedProjects: number
  /** 1つのファイル（画像のほか）の大きさの上限（`OrgLimits.fileMaxBytes`。null は上限なし。使用量の画面が出す。TD-7）。 */
  fileMaxBytes: number | null
  kinds: Record<ArtifactKind, OrgKindRule>
  problems: string[]
}

/** 断る答えの `limit`: 数の上限か、種類の可否。 */
export type OrgLimitHit = OrgLimitName | 'kind' | 'publicLinkKind'

/** 上限で断ったときの答えの本文（403 `limit_reached`）。 */
export interface OrgLimitErrorBody {
  error: 'limit_reached'
  message: string
  fix: string
  limit: OrgLimitHit
  /** 種類の可否のときの種類。 */
  kind?: ArtifactKind
  max?: number
  used?: number
  /** 登録したての人の少ない枠に当たった（`OrgLimits.newAccountLinks`）。この時刻（ミリ秒）から、普通の数まで作れる。 */
  until?: number
  /** メンバーの上限が、買った人数で決まる（`OrgLimits.membersBySeats`）。人数を増やす案内を出すため。 */
  seats?: true
}

const allKinds = (rule: OrgKindRule): Record<ArtifactKind, OrgKindRule> =>
  Object.fromEntries(ARTIFACT_KINDS.map((k) => [k, { ...rule }])) as Record<ArtifactKind, OrgKindRule>

/** 上限なし（OSS 版の既定）。 */
export const NO_ORG_LIMITS: OrgLimits = Object.freeze({
  source: 'none',
  plan: null,
  artifacts: null,
  attachmentBytes: null,
  publicLinks: null,
  members: null,
  topFolders: null,
  sharedProjects: null,
  fileMaxBytes: null,
  publicLinkFiles: true,
  kinds: allKinds({ create: true, publicLink: true }),
  problems: [],
}) as OrgLimits

/** 全部の種類に同じ可否（差し込み口とテストが使う）。 */
export const orgKindRules = allKinds

/** 残り（上限なしは null。越えていれば 0）。 */
export const remainingOf = (used: number, max: number | null): number | null =>
  max === null ? null : Math.max(0, max - used)
