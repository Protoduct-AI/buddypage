// 組織ごとの上限と使用量の口（TC-4。SPEC v08 5章 TC-4、2a 章 X6、7.2）。形は @app/shared の org-limits.ts。
//
// 「この組織は、あと何を作れるか」を答えるのは、ここの `orgLimits`（上限）・`orgUsage`（使用量）・
// `orgAllowance`（その2つと残り）だけ。経路・道具は、ここを通す。
//
// 決まり:
// - 上限の出どころは1つ: 差し込み口（クラウド版のプラン。src/slots.ts の `limits`）があればそれ、無ければ配置の設定
//   （`LIMIT_*`。OSS 版。置かなければ上限なし）。読めない値は閉じる側（0・不可）に倒し、`problems` に名前を出す。
// - 止めるのは、作る（文書・ボード・シート・スライド・ページ。複製・取り込み・ごみ箱から戻すを含む）・上げる（添付）・
//   公開する（公開リンク）・招く（メンバー）だけ。読む・書き出す・消すは、ここを呼ばない。
// - **数えて足すのは、1つの文の中で**（X6）。下の `*RoomSql` を、行を足す文の条件に入れる。D1 は書き込みを1つずつ
//   流すので、上限ちょうどで同時に2つ作っても、後の文は数え直した後の数を見る（越えない）。
// - 使用量は、表をその場で数える（数の写しの表を持たない）。だから、ずれが生まれず、数え直しの定期実行は要らない
//   （SPEC の「数え直しが、ずれを直す」は、この作りで満たす。申し送りに書いた）。
// - 断る答えは 403 `limit_reached`。`limit` に、どの上限か、`max` と `used` に数を入れる（画面と道具が同じ本文）。

import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  NO_ORG_LIMITS,
  type OrgAllowance,
  type OrgKindRule,
  type OrgLimitErrorBody,
  type OrgLimitHit,
  type OrgLimits,
  type OrgLimitName,
  orgKindRules,
  remainingOf,
} from '@app/shared'
import { type SQL, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { orgs } from '../../db/schema'
import { batchAll } from '../d1'
import { type LimitsSlot, limitsSlot } from '../../slots'

// ---------------------------------------------------------------------------------------------
// 1. 上限（どこから決めるか）
// ---------------------------------------------------------------------------------------------

/** 配置の設定の名前（OSS 版。docs/self-host.md の 7d）。 */
export const LIMIT_SETTINGS = {
  artifacts: 'LIMIT_ARTIFACTS',
  attachmentMb: 'LIMIT_ATTACHMENT_MB',
  publicLinks: 'LIMIT_PUBLIC_LINKS',
  members: 'LIMIT_MEMBERS',
  kindsOff: 'LIMIT_KINDS_OFF',
  publicLinkKindsOff: 'LIMIT_PUBLIC_LINK_KINDS_OFF',
} as const

const MIB = 1024 * 1024
/** 数の設定の上限（JavaScript の安全な整数に収める）。 */
const MAX_COUNT = 1_000_000_000
const MAX_MB = 1_000_000_000

/** 上限の答えが出せない（差し込み口が答えなかった）。経路は 503 で断る（作らない側に倒す）。 */
export class LimitsUnavailable extends Error {
  constructor() {
    super('limits_unavailable')
    this.name = 'LimitsUnavailable'
  }
}

type NumberRead = { ok: true; value: number | null } | { ok: false }

/** 数の設定を読む。無い・空は上限なし。0 以上の整数（10進の字だけ）でなければ、読めない。 */
function readCount(raw: unknown, max: number): NumberRead {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  // wrangler の vars に数のまま書いた値（"LIMIT_ARTIFACTS": 100）も読む（レビュー1の必ず直す1）。
  if (typeof raw === 'number')
    return Number.isSafeInteger(raw) && raw >= 0 && raw <= max ? { ok: true, value: raw } : { ok: false }
  if (typeof raw !== 'string') return { ok: false }
  const text = raw.trim()
  if (text === '') return { ok: true, value: null }
  if (!/^[0-9]{1,10}$/.test(text)) return { ok: false }
  const n = Number(text)
  return n <= max ? { ok: true, value: n } : { ok: false }
}

/** 種類の並びの設定を読む（`doc,board`）。無い・空は「止めない」。知らない名前があれば、読めない。 */
function readKinds(raw: unknown): { ok: true; value: ArtifactKind[] } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  if (typeof raw !== 'string') return { ok: false }
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '')
  const kinds: ArtifactKind[] = []
  for (const p of parts) {
    if (!(ARTIFACT_KINDS as readonly string[]).includes(p)) return { ok: false }
    kinds.push(p as ArtifactKind)
  }
  return { ok: true, value: kinds }
}

/**
 * 配置の設定（OSS 版）から上限を決める。何も置かなければ、上限なし（`source: 'none'`）。
 * 読めない値は、閉じる側（数は 0、種類は全部不可）に倒し、設定の名前を `problems` に入れる。
 */
export function limitsFromConfig(env: Readonly<Record<string, unknown>>): OrgLimits {
  const problems: string[] = []
  const count = (name: string, max: number): number | null => {
    const read = readCount(env[name], max)
    if (read.ok) return read.value
    problems.push(name)
    return 0
  }
  const artifacts = count(LIMIT_SETTINGS.artifacts, MAX_COUNT)
  const mb = count(LIMIT_SETTINGS.attachmentMb, MAX_MB)
  const publicLinks = count(LIMIT_SETTINGS.publicLinks, MAX_COUNT)
  const members = count(LIMIT_SETTINGS.members, MAX_COUNT)
  const off = (name: string): ArtifactKind[] => {
    const read = readKinds(env[name])
    if (read.ok) return read.value
    problems.push(name)
    return [...ARTIFACT_KINDS]
  }
  const createOff = off(LIMIT_SETTINGS.kindsOff)
  const linkOff = off(LIMIT_SETTINGS.publicLinkKindsOff)
  const kinds = orgKindRules({ create: true, publicLink: true })
  for (const k of createOff) kinds[k].create = false
  for (const k of linkOff) kinds[k].publicLink = false
  const anySet = Object.values(LIMIT_SETTINGS).some((name) => {
    const v = env[name]
    return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')
  })
  return {
    source: anySet ? 'config' : 'none',
    plan: null,
    artifacts,
    attachmentBytes: mb === null ? null : mb * MIB,
    publicLinks,
    members,
    kinds,
    problems,
  }
}

/** 差し込み口の答えを、形の確かな上限に直す（読めない値は閉じる側）。 */
export function sanitizeLimits(raw: unknown): OrgLimits {
  if (typeof raw !== 'object' || raw === null) throw new LimitsUnavailable()
  const r = raw as Record<string, unknown>
  const problems: string[] = Array.isArray(r.problems)
    ? r.problems.filter((p): p is string => typeof p === 'string').slice(0, 20)
    : []
  const num = (name: OrgLimitName): number | null => {
    const v = r[name]
    if (v === null || v === undefined) return null
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v
    problems.push(name)
    return 0
  }
  const kindsRaw = (typeof r.kinds === 'object' && r.kinds !== null ? r.kinds : {}) as Record<string, unknown>
  const kinds = orgKindRules({ create: true, publicLink: true })
  for (const k of ARTIFACT_KINDS) {
    const rule = kindsRaw[k]
    if (rule === undefined) continue
    const rr = (typeof rule === 'object' && rule !== null ? rule : {}) as Partial<Record<keyof OrgKindRule, unknown>>
    kinds[k] = { create: rr.create === true, publicLink: rr.publicLink === true }
    if (typeof rr.create !== 'boolean' || typeof rr.publicLink !== 'boolean') problems.push(`kinds.${k}`)
  }
  const source = r.source === 'plan' || r.source === 'config' || r.source === 'none' ? r.source : 'plan'
  return {
    source,
    plan: typeof r.plan === 'string' ? r.plan.slice(0, 80) : null,
    artifacts: num('artifacts'),
    attachmentBytes: num('attachmentBytes'),
    publicLinks: num('publicLinks'),
    members: num('members'),
    kinds,
    problems,
  }
}

/**
 * その組織の上限。差し込み口（クラウド版）があれば、そちらに聞く。無ければ配置の設定（OSS 版）。
 * 差し込み口が答えない・投げたときは `LimitsUnavailable`（作らない側に倒す。読む道は、ここを呼ばない）。
 */
export async function orgLimits(
  env: object,
  db: DrizzleD1Database,
  orgId: string,
  slot: LimitsSlot | null = limitsSlot(),
): Promise<OrgLimits> {
  const vars = env as Readonly<Record<string, unknown>>
  if (!slot) return limitsFromConfig(vars)
  let raw: unknown
  try {
    raw = await slot.forOrg({ env: vars, db, orgId })
  } catch {
    console.error('limits: the limits slot did not answer')
    throw new LimitsUnavailable()
  }
  return sanitizeLimits(raw)
}

export { NO_ORG_LIMITS }
export type { OrgLimits }

// ---------------------------------------------------------------------------------------------
// 2. 使用量（その場で数える）
// ---------------------------------------------------------------------------------------------

/** 生きている（ごみ箱に無い）アーティファクトの数。 */
export const artifactCountSql = (orgId: string): SQL =>
  sql`(SELECT COUNT(*) FROM "artifacts" la WHERE la."org_id" = ${orgId} AND la."deleted_at" IS NULL)`

/**
 * 添付の合計のバイト数。**同じ中身（ハッシュ）は組織で1回**（R2 の中身はハッシュの鍵で分け合うので、複製・版の行は
 * 増えない）。ごみ箱の中の文書の添付も数える（完全に消すまで、置き場を使うため）。
 */
export const attachmentBytesSql = (orgId: string): SQL =>
  sql`(SELECT COALESCE(SUM(lb."size"), 0) FROM (
    SELECT MAX(lt."size_bytes") AS "size" FROM "attachments" lt
    INNER JOIN "artifacts" lta ON lta."id" = lt."artifact_id"
    WHERE lta."org_id" = ${orgId}
    GROUP BY lt."content_hash"
  ) lb)`

/**
 * 公開リンクの数: 取り消していない公開リンク（期限の切れたもの・ごみ箱の中の文書のものも、取り消すまで数える。
 * 期限を延ばす・戻すで、数えないまま生き返る道を作らないため）。
 */
export const publicLinkCountSql = (orgId: string): SQL =>
  sql`(SELECT COUNT(*) FROM "shares" ll INNER JOIN "artifacts" lla ON lla."id" = ll."artifact_id"
    WHERE lla."org_id" = ${orgId} AND ll."subject_type" = 'link' AND ll."revoked_at" IS NULL)`

/** メンバーの数（owner・admin・member。外した人とゲストは数えない）。 */
export const memberCountSql = (orgId: string): SQL =>
  sql`(SELECT COUNT(*) FROM "org_members" lm WHERE lm."org_id" = ${orgId} AND lm."removed_at" IS NULL
    AND lm."role" IN ('owner', 'admin', 'member'))`

export type OrgUsage = Record<OrgLimitName, number>

/** 使用量（1回の batch で4つを数える）。 */
export async function orgUsage(db: DrizzleD1Database, orgId: string): Promise<OrgUsage> {
  const [rows] = await batchAll(db, [
    db
      .select({
        artifacts: sql<number>`${artifactCountSql(orgId)}`.as('artifacts'),
        attachmentBytes: sql<number>`${attachmentBytesSql(orgId)}`.as('attachment_bytes'),
        publicLinks: sql<number>`${publicLinkCountSql(orgId)}`.as('public_links'),
        members: sql<number>`${memberCountSql(orgId)}`.as('members'),
      })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1),
  ] as const)
  const row = rows[0]
  return {
    artifacts: Number(row?.artifacts ?? 0),
    attachmentBytes: Number(row?.attachmentBytes ?? 0),
    publicLinks: Number(row?.publicLinks ?? 0),
    members: Number(row?.members ?? 0),
  }
}

/** 「この組織は、あと何を作れるか」（上限と使用量と残り）。 */
export async function orgAllowance(env: object, db: DrizzleD1Database, orgId: string): Promise<OrgAllowance> {
  const [limits, usage] = await Promise.all([orgLimits(env, db, orgId), orgUsage(db, orgId)])
  const item = (name: OrgLimitName) => ({
    used: usage[name],
    max: limits[name],
    remaining: remainingOf(usage[name], limits[name]),
  })
  return {
    orgId,
    source: limits.source,
    plan: limits.plan,
    items: {
      artifacts: item('artifacts'),
      attachmentBytes: item('attachmentBytes'),
      publicLinks: item('publicLinks'),
      members: item('members'),
    },
    kinds: limits.kinds,
    problems: limits.problems,
  }
}

// ---------------------------------------------------------------------------------------------
// 3. 書く文の条件（数えて足すのは、1つの文の中で）
// ---------------------------------------------------------------------------------------------

const FALSE = sql`0`

/** アーティファクトを1つ足せる（種類を作れる、数が上限より少ない）。上限なしなら undefined（条件を足さない）。 */
export function artifactRoomSql(orgId: string, kind: ArtifactKind, limits: OrgLimits): SQL | undefined {
  if (!limits.kinds[kind].create) return FALSE
  if (limits.artifacts === null) return undefined
  return sql`${artifactCountSql(orgId)} < ${limits.artifacts}`
}

/** 公開リンクを1つ足せる（その種類で作れる、数が上限より少ない）。 */
export function publicLinkRoomSql(orgId: string, kind: ArtifactKind, limits: OrgLimits): SQL | undefined {
  if (!limits.kinds[kind].publicLink) return FALSE
  if (limits.publicLinks === null) return undefined
  return sql`${publicLinkCountSql(orgId)} < ${limits.publicLinks}`
}

/**
 * その人を、メンバー（owner・admin・member）にできる: もうメンバーなら（数は増えない）いつでも。そうでなければ、
 * 数が上限より少ないとき。ゲストに下げる・ゲストのまま足すときは、呼ばない。
 */
export function memberSeatSql(orgId: string, userId: string | SQL | null, limits: OrgLimits): SQL | undefined {
  if (limits.members === null) return undefined
  // 人がまだ決まっていない（招待を送る時）は、空きがあるかだけ。
  if (userId === null) return sql`${memberCountSql(orgId)} < ${limits.members}`
  return sql`(EXISTS (SELECT 1 FROM "org_members" ls WHERE ls."org_id" = ${orgId} AND ls."user_id" = ${userId}
      AND ls."removed_at" IS NULL AND ls."role" IN ('owner', 'admin', 'member'))
    OR ${memberCountSql(orgId)} < ${limits.members})`
}

/** その中身（ハッシュ）が、もう組織の添付にある（足しても合計は増えない）。 */
const hashInOrgSql = (orgId: string, contentHash: string): SQL =>
  sql`EXISTS (SELECT 1 FROM "attachments" lh INNER JOIN "artifacts" lha ON lha."id" = lh."artifact_id"
    WHERE lha."org_id" = ${orgId} AND lh."content_hash" = ${contentHash})`

/** 添付を1つ足せる（同じ中身がもう組織にあるか、足しても合計が上限以下）。 */
export function attachmentRoomSql(
  orgId: string,
  contentHash: string,
  sizeBytes: number,
  limits: OrgLimits,
): SQL | undefined {
  if (limits.attachmentBytes === null) return undefined
  return sql`(${hashInOrgSql(orgId, contentHash)} OR ${attachmentBytesSql(orgId)} + ${sizeBytes} <= ${limits.attachmentBytes})`
}

/**
 * 複製で写す添付が収まる: 元の版の添付のうち、置く先の組織にまだ無い中身の合計を足しても、上限以下。
 * 同じ組織への複製は、中身がもうあるので 0（増えない）。
 */
export function copiedAttachmentsRoomSql(
  orgId: string,
  sourceId: string,
  version: number,
  limits: OrgLimits,
): SQL | undefined {
  if (limits.attachmentBytes === null) return undefined
  const added = sql`(SELECT COALESCE(SUM(lc."size"), 0) FROM (
      SELECT MAX(lca."size_bytes") AS "size" FROM "attachments" lca
      WHERE lca."artifact_id" = ${sourceId} AND lca."version_no" = ${version}
        AND NOT EXISTS (SELECT 1 FROM "attachments" lcb INNER JOIN "artifacts" lcc ON lcc."id" = lcb."artifact_id"
          WHERE lcc."org_id" = ${orgId} AND lcb."content_hash" = lca."content_hash")
      GROUP BY lca."content_hash"
    ) lc)`
  // 増えない（写す中身が全部もう組織にある）複製は、合計が上限を越えていても通す（作る数は別に数える）。
  return sql`(${added} = 0 OR ${attachmentBytesSql(orgId)} + ${added} <= ${limits.attachmentBytes})`
}

// ---------------------------------------------------------------------------------------------
// 4. 断る答え（どの上限か、数つき）
// ---------------------------------------------------------------------------------------------

const KIND_WORD: Record<ArtifactKind, string> = {
  doc: 'documents',
  board: 'boards',
  sheet: 'sheets',
  slides: 'slide decks',
  page: 'pages',
}

function fixFor(limits: OrgLimits): string {
  if (limits.source === 'plan') return 'See Settings > Usage to change the plan, or remove items you no longer need.'
  return 'Ask the administrator of this server to change the LIMIT_ settings, or remove items you no longer need.'
}

const formatBytes = (n: number): string =>
  n >= MIB ? `${Math.floor((n / MIB) * 10) / 10} MiB` : n >= 1024 ? `${Math.floor(n / 1024)} KiB` : `${n} bytes`

/** 上限で断る答えの本文。 */
export function limitReachedBody(
  hit: OrgLimitHit,
  limits: OrgLimits,
  numbers: { used?: number; kind?: ArtifactKind } = {},
): OrgLimitErrorBody {
  const fix = fixFor(limits)
  const kind = numbers.kind
  switch (hit) {
    case 'kind':
      return {
        error: 'limit_reached',
        message: `This organization cannot create new ${KIND_WORD[kind ?? 'doc']}${limits.plan ? ` on the ${limits.plan} plan` : ''}. Nothing was created.`,
        fix,
        limit: hit,
        ...(kind ? { kind } : {}),
      }
    case 'publicLinkKind':
      return {
        error: 'limit_reached',
        message: `This organization cannot make public links for ${KIND_WORD[kind ?? 'doc']}${limits.plan ? ` on the ${limits.plan} plan` : ''}. No link was made.`,
        fix,
        limit: hit,
        ...(kind ? { kind } : {}),
      }
    default: {
      const max = limits[hit] ?? 0
      const used = numbers.used ?? max
      const what =
        hit === 'artifacts'
          ? `items (${used} of ${max})`
          : hit === 'attachmentBytes'
            ? `attachment storage (${formatBytes(used)} of ${formatBytes(max)})`
            : hit === 'publicLinks'
              ? `public links (${used} of ${max})`
              : `members (${used} of ${max})`
      const nothing =
        hit === 'artifacts'
          ? 'Nothing was created.'
          : hit === 'attachmentBytes'
            ? 'The file was not added.'
            : hit === 'publicLinks'
              ? 'No link was made.'
              : 'Nobody was added.'
      return {
        error: 'limit_reached',
        message: `This organization has reached its limit of ${what}. ${nothing} Reading, exporting and deleting still work.`,
        fix,
        limit: hit,
        max,
        used,
      }
    }
  }
}

/** 断る答えの本文（503。差し込み口が答えない）。 */
export const LIMITS_UNAVAILABLE_BODY = {
  error: 'limits_unavailable',
  message: 'We could not check the limits of this organization right now. Nothing was changed.',
  fix: 'Try again in a moment.',
}

/** 何を足そうとしたか（理由を読むため）。 */
export type LimitWant =
  | { artifact: ArtifactKind; copy?: { sourceId: string; version: number } }
  | { publicLink: ArtifactKind }
  | { member: string | null }
  | { attachment: { contentHash: string; sizeBytes: number } }

/**
 * 今、その1つを足すと上限に当たるか（当たれば断る答えの本文、当たらなければ null）。書く前の早い断り（重い仕事の前）と、
 * 書く文が条件で足さなかった後の理由づけの両方に使う。書く文の条件（上の `*RoomSql`）と同じ決まり。
 */
export async function limitProblem(
  db: DrizzleD1Database,
  orgId: string,
  limits: OrgLimits,
  want: LimitWant,
): Promise<OrgLimitErrorBody | null> {
  if ('artifact' in want) {
    if (!limits.kinds[want.artifact].create) return limitReachedBody('kind', limits, { kind: want.artifact })
    const conds: SQL[] = []
    const room = artifactRoomSql(orgId, want.artifact, limits)
    if (room) conds.push(room)
    if (want.copy) {
      const bytes = copiedAttachmentsRoomSql(orgId, want.copy.sourceId, want.copy.version, limits)
      if (bytes) conds.push(bytes)
    }
    if (conds.length === 0) return null
    const usage = await orgUsage(db, orgId)
    if (limits.artifacts !== null && usage.artifacts >= limits.artifacts) {
      return limitReachedBody('artifacts', limits, { used: usage.artifacts })
    }
    if (want.copy && limits.attachmentBytes !== null) {
      const fits = await holds(
        db,
        orgId,
        copiedAttachmentsRoomSql(orgId, want.copy.sourceId, want.copy.version, limits),
      )
      if (!fits) return limitReachedBody('attachmentBytes', limits, { used: usage.attachmentBytes })
    }
    return null
  }
  if ('publicLink' in want) {
    if (!limits.kinds[want.publicLink].publicLink) {
      return limitReachedBody('publicLinkKind', limits, { kind: want.publicLink })
    }
    if (limits.publicLinks === null) return null
    const usage = await orgUsage(db, orgId)
    return usage.publicLinks >= limits.publicLinks
      ? limitReachedBody('publicLinks', limits, { used: usage.publicLinks })
      : null
  }
  if ('member' in want) {
    if (limits.members === null) return null
    if (await holds(db, orgId, memberSeatSql(orgId, want.member, limits))) return null
    const usage = await orgUsage(db, orgId)
    return limitReachedBody('members', limits, { used: usage.members })
  }
  if (limits.attachmentBytes === null) return null
  if (
    await holds(db, orgId, attachmentRoomSql(orgId, want.attachment.contentHash, want.attachment.sizeBytes, limits))
  ) {
    return null
  }
  const usage = await orgUsage(db, orgId)
  return limitReachedBody('attachmentBytes', limits, { used: usage.attachmentBytes })
}

/** SQL の条件が、今成り立つか（無い条件は成り立つ）。 */
async function holds(db: DrizzleD1Database, orgId: string, cond: SQL | undefined): Promise<boolean> {
  if (!cond) return true
  const rows = await db
    .select({ ok: sql<number>`CASE WHEN ${cond} THEN 1 ELSE 0 END`.as('ok') })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
  return Number(rows[0]?.ok) === 1
}

// ---------------------------------------------------------------------------------------------
// 4b. プランを下げた後の公開リンク（TK-2。SPEC v08 の 7.2）
// ---------------------------------------------------------------------------------------------

/**
 * プランを下げて上限を越えた公開リンクのうち、止めるもの（渡した ID のうち）。**新しいものから止める**: 組織の生きている
 * 公開リンク（取り消していないもの。数え方は `publicLinkCountSql` と同じ）を作った順に並べ、上限より後ろのもの。
 * その種類の公開リンクがプランで作れないなら、全部止める。消さない（プランを上げ直すと、同じリンクが戻る）。
 *
 * - **プランの上限（`source: 'plan'`。クラウド版）だけに効く。** 差し込み口が無い（OSS 版）・配置の設定の上限は、今までどおり
 *   今あるリンクを止めない（OSS 版の動きを変えない）。
 * - 上限を読めない（差し込み口が答えない）・上限の設定の一部が読めない（`problems` がある）ときは、止めない（公開リンクは
 *   読む道。読む道を上限の故障で止めない。作る道は、そのときも閉じる側）。
 */
export async function planPausedLinks(
  env: object,
  db: DrizzleD1Database,
  input: { orgId: string; kind: string; shareIds: readonly string[] },
  slot: LimitsSlot | null = limitsSlot(),
): Promise<Set<string>> {
  const none = new Set<string>()
  if (!slot || input.shareIds.length === 0) return none
  let limits: OrgLimits
  try {
    limits = await orgLimits(env, db, input.orgId, slot)
  } catch (err) {
    if (err instanceof LimitsUnavailable) return none
    throw err
  }
  if (limits.source !== 'plan') return none
  // 上限の設定の一部が読めない（problems がある）ときも止めない。作る道は閉じる側に倒すが、公開リンクは外の人の読む道なので、
  // 設定の打ち間違い1つで、有料の組織も含めて今あるリンクがまとめて止まらないようにする（レビュー TK-2 の1）。
  if (limits.problems.length > 0) return none
  const kind = (ARTIFACT_KINDS as readonly string[]).includes(input.kind) ? (input.kind as ArtifactKind) : null
  if (kind === null || !limits.kinds[kind].publicLink) return new Set(input.shareIds)
  if (limits.publicLinks === null) return none
  const rows = await db.all<{ id: string; rank: number }>(sql`SELECT ps."id" AS "id", (
      SELECT COUNT(*) FROM "shares" pe INNER JOIN "artifacts" pa ON pa."id" = pe."artifact_id"
      WHERE pa."org_id" = ${input.orgId} AND pe."subject_type" = 'link' AND pe."revoked_at" IS NULL
        AND (pe."created_at" < ps."created_at" OR (pe."created_at" = ps."created_at" AND pe."id" < ps."id"))
    ) AS "rank"
    FROM "shares" ps INNER JOIN "artifacts" psa ON psa."id" = ps."artifact_id"
    WHERE psa."org_id" = ${input.orgId} AND ps."subject_type" = 'link' AND ps."revoked_at" IS NULL
      AND ps."id" IN (SELECT "value" FROM json_each(${JSON.stringify(input.shareIds)}))`)
  const paused = new Set<string>()
  for (const row of rows) if (Number(row.rank) >= limits.publicLinks) paused.add(row.id)
  return paused
}

// ---------------------------------------------------------------------------------------------
// 5. 経路と道具のための、まとめた入口
// ---------------------------------------------------------------------------------------------

export type LimitCheck =
  | { ok: true; limits: OrgLimits }
  | { ok: false; status: 403 | 503; body: OrgLimitErrorBody | typeof LIMITS_UNAVAILABLE_BODY }

/**
 * 書く前に、上限を読んで、その1つが今当たるかを見る（早い断り）。通れば、書く文の条件に渡す上限を返す。
 * 当たらなくても、書く文の条件で、同時の書き込みに負けることはある（その後は `limitProblem` で理由を読む）。
 */
export async function checkLimits(
  env: object,
  db: DrizzleD1Database,
  orgId: string,
  want: LimitWant,
): Promise<LimitCheck> {
  let limits: OrgLimits
  try {
    limits = await orgLimits(env, db, orgId)
  } catch (err) {
    if (err instanceof LimitsUnavailable) return { ok: false, status: 503, body: LIMITS_UNAVAILABLE_BODY }
    throw err
  }
  const problem = await limitProblem(db, orgId, limits, want)
  return problem ? { ok: false, status: 403, body: problem } : { ok: true, limits }
}
