// 組織ごとの上限と使用量の形（TC-4。SPEC v08 5章 TC-4、7.2）。答える口は packages/api/src/lib/limits/。
//
// - 上限は「この組織は、あと何を作れるか」の答え。数の上限は null が「上限なし」。
// - 止めるのは、**作る・上げる・公開する・招く**だけ。読む・書き出す・消すは、上限を越えていても止めない。
// - OSS 版（セルフホスト）は、いつも上限なし（設定で数を置ける）。クラウド版は、プランから答える（TK-2。差し込み口）。
// - 技術の上限（文書の大きさなど）は limits.ts。こちらは、組織の持ち物の数と量。

import { ARTIFACT_KINDS, type ArtifactKind } from './roles'

/** 数で数える上限の名前（答えと、断る答えの `limit`）。 */
export const ORG_LIMIT_NAMES = ['artifacts', 'attachmentBytes', 'publicLinks', 'members'] as const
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
  /** メンバーの数（owner・admin・member。ゲストは数えない）。 */
  members: number | null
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
  kinds: allKinds({ create: true, publicLink: true }),
  problems: [],
}) as OrgLimits

/** 全部の種類に同じ可否（差し込み口とテストが使う）。 */
export const orgKindRules = allKinds

/** 残り（上限なしは null。越えていれば 0）。 */
export const remainingOf = (used: number, max: number | null): number | null =>
  max === null ? null : Math.max(0, max - used)
