// 承認（T1-8b。SPEC 6.3、7.1 の `set_sharing`、7.4、9.2「承認のすり替え」、5.2 の `approvals`）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET  /api/approvals/:id           承認の中身（対象のオーナーだけ。読むだけ。何も書かない）
//   POST /api/approvals/:id/approve   承認して、その場で1回だけ実行する（本文 `{ changeHash }`）
//   POST /api/approvals/:id/reject    断る
//
// 決まり:
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。CSRF の守り（Origin）と
//   書き込み止めも、app.ts が `/api/*` に付けている。
// - **決められるのは、対象のオーナーで、人（セッション）だけ**（authz の `approval.decide`。API キー・OAuth からは
//   決められない）。役割の無い人には、無いのと同じ 404。
// - **承認は、対象・変更の中身・元にした番号（`meta_rev`）に結びつき、1回きり。** 中身のハッシュは、対象と番号も
//   含めて取る（`approvalHash`）。承認の画面は、見せたハッシュを送り返し、違えば何もしない。
// - 実行の前に確かめ直すこと: (1) 期限の内、(2) 保存した中身とハッシュが合う、(3) 文書の `meta_rev` が元にした
//   番号のまま、(4) 頼んだエージェントの鍵・許可が生きていて、今もこの変更を頼める（オーナーで、`sharing:write`
//   がある）、(5) 決める人が今もオーナー。(1)(3)(5) は、使った印を付ける文の `WHERE` にも入れる（読んでから書く、
//   の間に変わっても、通さない）。
// - 実行は、共有の経路（shares.ts）の同じ書き込み（条件つきの batch）を、決めた人（オーナー、セッション）として
//   呼ぶ（`callShareRoute`。shares.ts に外から呼べる関数が無いための、それまでの間の作り。報告の「頼みたい変更」）。
//   共有の監査と出来事の「だれが」は、頼んだエージェント。監査の detail に承認の ID と承認した人が入る（fix 37・39）。
//   共有の経路が `meta_rev` を照合し、1つ進めるので、同じ承認の中身が2回入ることは、書き込みの側でも起きない。
// - 実行が断られたら（4xx）、承認は「無効」にする（もう使えない）。確かめられない・回数の上限（5xx・429）なら、
//   「待ち」に戻す（実行していないので、やり直せる）。
// - 期限切れ・無効は、読む（GET）ときは計算して見せるだけ。書くのは、承認・断るの要求が来たとき。
// - 答えに、相手のメールを出さない（SPEC 6.1）。例外: 承認の画面（オーナーだけが読む）では、相手を表示名だけで
//   なく、メール（エージェントがメールで指した文字、無ければ相手の利用者のメール）と短い ID も出す（似せた表示名
//   への対策。持ち主が見る共有の一覧の例外と同じ扱い。直しの一覧の 40）。
// - 印を付けた後に落ちて実行されなかった承認（「承認済み」で、文書の `meta_rev` が元のまま。実行に成功すれば
//   共有の経路が1つ進める）は、`notCarriedOut` で知らせる。画面は「実行されませんでした。もう1度頼んでください」、
//   エージェントには set_sharing の list の答えで同じことを伝える（直しの一覧の 38）。実行の最中と見分けるため、
//   印を付けてから `APPROVAL_EXECUTION_GRACE_MS` が過ぎたものだけ。
// - 監査の記録: 頼む・承認・断る・期限切れ・無効を、変更と同じ batch に入れる（題・メール・中身は入れない）。
//
// T2a-13（SPEC v05 3章 T2a-13、v04 7.4）: 変更の種類を2つ足した。
// - `doc.edit`（エージェントの文書の書き込み。doc_edit、HTTP の文書の経路、doc_create の中身の書き込み）と
//   `version.restore`（版の復元。restore_version、HTTP の復元の経路）。どちらも、公開共有中の文書に、エージェント・
//   API キーが書くときだけ（authz の `public_content_change`）。人（セッション）は承認なしで書ける。
// - **結びつけるもの**: 対象・中身（操作の全部、見せた前と後）・`meta_rev`（共有と題）・触るブロックの番号。文書の
//   書き込みは、触るブロック（差し替え・消す・文字の置き換え・動かす）ごとの番号（`base_block_revs`）。承認の後で、
//   どれかが変わっていたら、実行しない（無効）。**復元は、戻す先の版と `meta_rev` だけ**（仕様設計の決め。文書の改訂
//   番号には結びつけない: 復元の結果は「中身が版 N になる」で、承認の後の人の変更によらない。その変更は、部屋が戻す前に
//   版として写すので失わない。画面の「前」は頼まれた時点の中身で、実行の時には違っていることがある、と画面に書く）。
// - **前と後**: 頼むときに、部屋が写しの上で当てて作った、触るブロックの前と後の Markdown（doc/ops/preview.ts）を
//   承認に保存し、ハッシュに入れる。画面は、それを文字として出す。
// - 実行: 部屋の書く口（文書）・版の写しの頼み（復元）を、頼んだエージェントとして呼ぶ。部屋は、書く直前に `meta_rev`
//   と触るブロックの番号を照らす。実行に、冪等の印（エージェントのキーの印か、承認から作った印）を付けるので、答えが
//   届かずに「待ち」に戻した承認を、もう1度承認しても、2回は入らない。
// - 「使用済みなのに変更が無い」の見分け: 共有は `meta_rev` で見るが、本文の変更は `meta_rev` を進めない。だから、
//   実行に成功したら `consumed_at` を、成功した時刻（`decided_at` より後）に書き直す。`consumed_at = decided_at` の
//   まま猶予が過ぎたものを「実行を確かめられなかった」とする。
//
// T3a-4（SPEC v06 3章 T3a-4、2.5、3a 章 R3）: 変更の種類 `board.edit`（公開共有中のボードへの、エージェント・API キーの
// 書き込み。board_edit、board_create の中身、HTTP のボードの経路）を足した。
// - **結びつけるもの**: 対象・中身（部屋への依頼の全部、見せた要素の一覧）・`meta_rev`・要素ごとの番号（R3: 名指しした
//   要素と仲間、add_note の足す先のセクション。部屋の下見の `element_revs`）。承認の後、実行の前に、どれかが変わって
//   いたら（動いた・消えた・文が変わった）、部屋が `approval_stale` で断り、承認は無効（`content_changed`）になる。
// - **見せるもの**: 足す・直す・動かす・消す要素の、種類と文字（絵では見せない。2.5）。置き場と、押される要素の位置は、
//   承認の範囲の外（実行の時の今のボードで決め直す。T3a-3 の申し送り）。
// - **ボードの版の復元は、エージェントからは承認でも通さない**（R2。restore-version.ts が断る）。
//
// T6（SPEC_projects v12 の 7章、9.1）: 変更の種類 `artifact.move`（エージェント・API キーが、項目を、共有のプロジェクトの
// 外から中へ入れる。`move_artifact` と、作る道具が `folderId` で共有のプロジェクトを言ったとき）を足した。
// - **結びつけるもの**: 対象・行き先のフォルダ・そのプロジェクト・`meta_rev`（移すと進む）。
// - **確かめ直すこと**: 頼んだエージェントが、今も持ち主として移せて（`meta.move`）、行き先が今も同じプロジェクトの中で、
//   入れるのに承認が要る（または要らなくなった）こと。行き先が見えなくなった・止まった・別のプロジェクトになったら、無効。
// - **実行**: 項目の経路（artifacts.ts の `PATCH /artifacts/:id`）の同じ書き込みを、決めた人（持ち主、セッション）として呼ぶ。
//   行き先のプロジェクトの役割（編集より上）と、止まっていないことは、その経路がもう一度見る。監査の「だれが」は、決めた人。

import { API_STATUS, type ApiErrorBody, type ShareRole, apiError, isShareRole } from '@app/shared'
import { type SQL, and, count, eq, gt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import {
  type AccessDecision,
  authorize,
  collectFacts,
  decideArtifact,
  decideFolder,
  denyResponse,
  visibleArtifacts,
} from '../authz'
import { type ActorColumns, actorOf } from '../db/actor'
import { onError } from '../db/client'
import { displayName } from '../db/comments'
import { isSha256Hex, sha256Hex } from '../db/hash'
import { namedShareTarget, projectHasGuestsSql, projectMemberCountSql } from '../db/members'
import {
  approvals as approvalsTable,
  artifacts,
  auditLog,
  folders as foldersTable,
  shares as sharesTable,
  users,
} from '../db/schema'
import { entryDecision, folderShape, needsEntryApproval } from '../lib/projects'
import { InputError, isId, notFound, onlyFields, readJsonObject } from '../lib/artifact-input'
import { batchAll } from '../lib/d1'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv, Bindings, Person } from '../types'
import { approvalNoticeStatements } from '../db/notifications'
import { artifacts as artifactRouteApp, guarded, refuse } from './artifacts'
import { type ShareOnBehalf, createShareRoutes } from './shares'
import type { PreviewBlock } from '../doc/ops/preview'
import { type RoomEditAnswer, editRoom } from '../doc/room-edit'
import { notifyMentions, opsMentionPeople } from '../db/mentions'
import { readRoom } from '../doc/read/room'
import { mentionedPeople } from '@app/editor'
import { type SnapshotResult, requestSnapshot } from '../room/snapshot'
import type { RoomBoardEditAnswer } from '../board/ops/room-edit'
import {
  type IdemBinding,
  isRoomEditAction,
  parseIdem,
  parseRoomEditChange,
  type RoomEditAction,
  type RoomEditChange,
  type RoomEditDeps,
  type RoomEditView,
  roomEditSpec,
} from './approval-kinds'

type Ctx = Context<AppEnv>

/** 承認を待つ長さ（SPEC 7.4。24時間。数字は推測）。 */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000
/** 1つの文書・ボードで、同時に待てる承認の数（オーナーへの頼みの洪水を止める。案）。 */
export const APPROVAL_PENDING_MAX = 20
/**
 * 印を付けてから、これだけ過ぎても `meta_rev` が元のままなら「実行されなかった」とみなす（実行の最中と見分ける。
 * 1つの要求は、これよりずっと早く終わる。冪等キーの処理中の期限と同じ60秒。案）。
 */
export const APPROVAL_EXECUTION_GRACE_MS = 60 * 1000
/** 中身の形の版（ハッシュに入る）。 */
const CHANGE_FORMAT = 1

// ---------------------------------------------------------------------------------------------
// 変更の中身（`approvals.change`）
// ---------------------------------------------------------------------------------------------

export type VersionChoice = 'latest' | 'current' | number

/** 共有の相手。`email` は、エージェントがメールで指したときだけ（オーナーに見せるため）。 */
export type ShareSubject = { type: 'user'; userId: string; email?: string } | { type: 'org' } | { type: 'link' }

/** 変える項目（送られたものだけ）。 */
export interface ShareTerms {
  role?: ShareRole
  version?: VersionChoice
  /** ISO 8601 か、null（期限なし）。 */
  expiresAt?: string | null
}

/** 承認で結びつける、変更の中身。 */
export type ShareChange =
  | {
      kind: 'share.add'
      subject: ShareSubject
      role: ShareRole
      version: VersionChoice
      expiresAt: string | null
    }
  | {
      kind: 'share.update'
      shareId: string
      subject: ShareSubject
      before: { role: ShareRole; version: 'latest' | number; expiresAt: string | null }
      after: ShareTerms
    }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isVersion = (v: unknown): v is VersionChoice =>
  v === 'latest' || v === 'current' || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1)
const isExpiry = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= 40)

function parseSubject(v: unknown): ShareSubject | null {
  if (!isRecord(v)) return null
  if (v.type === 'org' || v.type === 'link') return { type: v.type }
  if (v.type !== 'user' || !isId(v.userId)) return null
  if (v.email !== undefined && (typeof v.email !== 'string' || v.email.length > 254)) return null
  return v.email === undefined ? { type: 'user', userId: v.userId } : { type: 'user', userId: v.userId, email: v.email }
}

/** 保存した中身を読む（形が違えば null。null の承認は、無効として扱う）。 */
export function parseShareChange(value: unknown): ShareChange | null {
  if (!isRecord(value)) return null
  const subject = parseSubject(value.subject)
  if (!subject) return null
  if (value.kind === 'share.add') {
    if (!isShareRole(value.role) || !isVersion(value.version) || !isExpiry(value.expiresAt)) return null
    return { kind: 'share.add', subject, role: value.role, version: value.version, expiresAt: value.expiresAt }
  }
  if (value.kind !== 'share.update' || !isId(value.shareId)) return null
  const { before, after } = value
  if (!isRecord(before) || !isRecord(after)) return null
  if (!isShareRole(before.role) || !(before.version === 'latest' || isVersion(before.version))) return null
  if (before.version === 'current' || !isExpiry(before.expiresAt)) return null
  const terms: ShareTerms = {}
  if (after.role !== undefined) {
    if (!isShareRole(after.role)) return null
    terms.role = after.role
  }
  if (after.version !== undefined) {
    if (!isVersion(after.version)) return null
    terms.version = after.version
  }
  if (after.expiresAt !== undefined) {
    if (!isExpiry(after.expiresAt)) return null
    terms.expiresAt = after.expiresAt
  }
  if (Object.keys(terms).length === 0) return null
  return {
    kind: 'share.update',
    shareId: value.shareId,
    subject,
    before: { role: before.role, version: before.version as 'latest' | number, expiresAt: before.expiresAt },
    after: terms,
  }
}

// ---------------------------------------------------------------------------------------------
// 本文の変更（T2a-13）
// ---------------------------------------------------------------------------------------------

/** 承認の操作の名前（`approvals.action`）。 */
export type ApprovalAction = 'share.widen' | 'doc.edit' | 'version.restore' | 'artifact.move' | RoomEditAction

/** 項目を、共有のプロジェクトの中のフォルダへ移す（T6）。 */
export interface MoveChange {
  kind: 'artifact.move'
  /** 行き先のフォルダ（プロジェクトそのものか、その中のフォルダ）。 */
  folderId: string
  /** 頼んだ時の、行き先のプロジェクト（いちばん上のフォルダ）の ID。 */
  projectId: string
}

/** 保存した移す中身を読む（形が違えば null）。 */
export function parseMoveChange(value: unknown): MoveChange | null {
  if (!isRecord(value) || value.kind !== 'artifact.move') return null
  if (!isId(value.folderId) || !isId(value.projectId)) return null
  return { kind: 'artifact.move', folderId: value.folderId, projectId: value.projectId }
}

/** エージェントが付けた冪等キーの印（キーそのものは入れない）と、その依頼の中身のハッシュ。 */
export type { IdemBinding }

/** 文書の書き込み（doc_edit の操作の全部と、見せた前と後）。 */
export interface DocEditChange {
  kind: 'doc.edit'
  /** 部屋が決めたタブ（実行のときも、このタブに書く）。 */
  tab: string
  baseVersion: number
  /** 操作（doc_edit の `ops` のまま。部屋が実行のときに、もう1度確かめる）。 */
  ops: Record<string, unknown>[]
  stream: boolean
  idem: IdemBinding | null
  /** 触るブロックごとの、頼んだ時の番号（`base_block_revs` と同じ）。 */
  blockRevs: Record<string, number>
  /** 承認の画面に出す、触るブロックの前と後。 */
  preview: PreviewBlock[]
}

/** 版の復元（戻す版と、見せた前と後）。 */
export interface RestoreChange {
  kind: 'version.restore'
  restoredFrom: number
  /** 頼んだ時（見せた「前」の時点）の文書の改訂番号。記録だけで、結びつけない（実行の時に照らさない）。 */
  baseRev: number
  idem: IdemBinding | null
  preview: PreviewBlock[]
  /** 前と後が長いので、はじめの部分だけを保存した。 */
  truncated: boolean
  omitted: number
}

// ボード（T3a-4）・スライド（TL-3）の書き込みの中身・読み方・画面の形・実行は approval-kinds.ts の表に1つずつ（TL-3）。
export type { BoardChangeRow, BoardEditChange, SheetEditChange, SlidesEditChange } from './approval-kinds'

export type ContentChange = DocEditChange | RestoreChange | RoomEditChange
export type ApprovalChange = ShareChange | ContentChange | MoveChange

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isNullableText = (v: unknown) => v === null || typeof v === 'string'

function parsePreview(v: unknown): PreviewBlock[] | null {
  if (!Array.isArray(v) || v.length > 10_000) return null
  const out: PreviewBlock[] = []
  for (const b of v) {
    if (!isRecord(b) || !isNullableText(b.id) || typeof b.tab !== 'string') return null
    if (!isNullableText(b.before) || !isNullableText(b.after)) return null
    if (b.moved !== undefined && b.moved !== true) return null
    if (b.placedAfter !== undefined && !isNullableText(b.placedAfter)) return null
    if (b.tabTitle !== undefined && b.tabTitle !== true) return null
    const block: PreviewBlock = {
      id: b.id as string | null,
      tab: b.tab,
      before: b.before as string | null,
      after: b.after as string | null,
    }
    if (b.moved === true) block.moved = true
    if (b.placedAfter !== undefined) block.placedAfter = b.placedAfter as string | null
    if (b.tabTitle === true) block.tabTitle = true
    out.push(block)
  }
  return out
}

/** 保存した本文の変更を読む（形が違えば null。null の承認は、無効として扱う）。 */
export function parseContentChange(action: string, value: unknown): ContentChange | null {
  if (!isRecord(value)) return null
  if (isRoomEditAction(action)) return parseRoomEditChange(action, value)
  const idem = parseIdem(value.idem)
  const preview = parsePreview(value.preview)
  if (idem === undefined || preview === null) return null
  if (action === 'doc.edit' && value.kind === 'doc.edit') {
    if (typeof value.tab !== 'string' || !isCount(value.baseVersion) || typeof value.stream !== 'boolean') return null
    if (!Array.isArray(value.ops) || value.ops.length === 0 || value.ops.length > 200) return null
    if (!value.ops.every((op) => isRecord(op) && typeof op.op === 'string')) return null
    if (!isRecord(value.blockRevs)) return null
    const blockRevs: Record<string, number> = {}
    for (const [id, ver] of Object.entries(value.blockRevs)) {
      if (!isCount(ver)) return null
      blockRevs[id] = ver
    }
    return {
      kind: 'doc.edit',
      tab: value.tab,
      baseVersion: value.baseVersion,
      ops: value.ops as Record<string, unknown>[],
      stream: value.stream,
      idem,
      blockRevs,
      preview,
    }
  }
  if (action === 'version.restore' && value.kind === 'version.restore') {
    if (!isCount(value.restoredFrom) || value.restoredFrom < 1 || !isCount(value.baseRev)) return null
    if (typeof value.truncated !== 'boolean' || !isCount(value.omitted)) return null
    return {
      kind: 'version.restore',
      restoredFrom: value.restoredFrom,
      baseRev: value.baseRev,
      idem,
      preview,
      truncated: value.truncated,
      omitted: value.omitted,
    }
  }
  return null
}

/** 操作の名前に合う、保存した中身を読む。 */
export function parseChange(action: string, value: unknown): ApprovalChange | null {
  if (action === 'share.widen') return parseShareChange(value)
  if (action === 'artifact.move') return parseMoveChange(value)
  return parseContentChange(action, value)
}

/** キーを並べた JSON（同じ中身なら、同じ文字になる）。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/** 承認のハッシュ: 対象・操作・元にした番号・中身を、まとめて取る（どれかが変わると、別のハッシュ）。 */
export function approvalHash(input: {
  artifactId: string
  action: string
  baseMetaRev: number | null
  change: unknown
}): Promise<string> {
  return sha256Hex(
    canonical({
      format: CHANGE_FORMAT,
      artifactId: input.artifactId,
      action: input.action,
      baseMetaRev: input.baseMetaRev,
      change: input.change,
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// 共有の経路を、中から呼ぶ（shares.ts の同じ書き込みを通す）
// ---------------------------------------------------------------------------------------------

export interface ShareCallResult {
  status: number
  body: Record<string, unknown>
}

/**
 * 共有の経路（shares.ts の Hono）を、`person` として、中から1回呼ぶ。経路の中の判定・照合・条件つきの batch・
 * 監査・部屋への知らせが、そのまま動く。**`person` は、呼ぶ側が確かめた人だけを渡す**（ここでは確かめない）。
 * shares.ts に外から呼べる関数ができたら、これを置き換える（報告の「頼みたい変更」）。
 */
export async function callShareRoute(
  shareRoutes: Hono<AppEnv>,
  env: Bindings,
  db: DrizzleD1Database,
  person: Person,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  onBehalf?: ShareOnBehalf,
): Promise<ShareCallResult> {
  const inner = new Hono<AppEnv>()
  inner.onError(onError)
  inner.use('*', async (c, next) => {
    c.set('db', db)
    c.set('person', person)
    // fix 37・39: 共有の監査・出来事に、頼んだエージェントと承認を残す（shares.ts の `share.onBehalf`）。
    if (onBehalf !== undefined) c.set('share.onBehalf', onBehalf)
    await next()
  })
  inner.route('/', shareRoutes)
  const res = await inner.request(
    `http://internal${path}`,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  )
  let parsed: Record<string, unknown> = {}
  try {
    const value = (await res.json()) as unknown
    if (isRecord(value)) parsed = value
  } catch {
    parsed = {}
  }
  return { status: res.status, body: parsed }
}

// ---------------------------------------------------------------------------------------------
// 承認の行を読む
// ---------------------------------------------------------------------------------------------

export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'expired' | 'invalid'
/** 無効の理由（待ちの承認を、読むときに計算したもの）。 */
export type InvalidReason =
  | 'changed'
  | 'meta_rev_changed'
  | 'agent_access_changed'
  | 'share_gone'
  /** T2a-13: 触るブロック（復元は文書）が、頼んだ後に変わった。 */
  | 'content_changed'
  /** T2a-13: 実行しようとしたら、部屋・版が断った（形が合わない、大きすぎる、など）。 */
  | 'refused'

interface ApprovalRow {
  id: string
  artifactId: string
  actorVia: ActorColumns['actorVia']
  actorUserId: string | null
  actorCredentialId: string | null
  requestedBy: string | null
  action: string
  change: unknown
  changeHash: string
  baseMetaRev: number | null
  status: ApprovalState
  expiresAt: number
  decidedAt: number | null
  consumedAt: number | null
  createdAt: number
  title: string
  kind: string
  orgId: string
  metaRev: number
  agentName: string | null
  clientId: string | null
  requesterName: string | null
}

async function loadApproval(db: DrizzleD1Database, id: string): Promise<ApprovalRow | null> {
  const a = approvalsTable
  const [row] = await db
    .select({
      id: a.id,
      artifactId: a.artifactId,
      actorVia: a.actorVia,
      actorUserId: a.actorUserId,
      actorCredentialId: a.actorCredentialId,
      requestedBy: a.requestedBy,
      action: a.action,
      change: a.change,
      changeHash: a.changeHash,
      baseMetaRev: a.baseMetaRev,
      status: a.status,
      expiresAt: a.expiresAt,
      decidedAt: a.decidedAt,
      consumedAt: a.consumedAt,
      createdAt: a.createdAt,
      title: artifacts.title,
      kind: artifacts.kind,
      orgId: artifacts.orgId,
      metaRev: artifacts.metaRev,
      agentName: sql<string | null>`CASE ${a.actorVia}
        WHEN 'oauth' THEN (SELECT g."client_name" FROM "oauth_grants" g WHERE g."id" = ${a.actorCredentialId})
        WHEN 'api_key' THEN (SELECT k."name" FROM "api_keys" k WHERE k."id" = ${a.actorCredentialId})
        ELSE NULL END`.as('agent_name'),
      clientId: sql<
        string | null
      >`(SELECT g."client_id" FROM "oauth_grants" g WHERE ${a.actorVia} = 'oauth' AND g."id" = ${a.actorCredentialId})`.as(
        'client_id',
      ),
      requesterName: sql<string | null>`(SELECT u."name" FROM "users" u WHERE u."id" = ${a.requestedBy})`.as(
        'requester_name',
      ),
    })
    .from(a)
    .innerJoin(artifacts, eq(artifacts.id, a.artifactId))
    .where(eq(a.id, id))
    .limit(1)
  return (row as ApprovalRow | undefined) ?? null
}

/**
 * 頼んだエージェントを、「誰か」に戻す。範囲は、この変更に要るものだけ（共有は `sharing:write`、本文は
 * `artifacts:write`）。保存してある鍵・許可の範囲と重なる所だけが効く（authz）。
 */
function requesterOf(row: ApprovalRow): Extract<Person, { via: 'api_key' | 'oauth' }> | null {
  if (row.actorUserId === null || row.actorCredentialId === null) return null
  const scopes: ('sharing:write' | 'artifacts:write')[] =
    row.action === 'share.widen' ? ['sharing:write'] : ['artifacts:write']
  if (row.actorVia === 'api_key') {
    return { via: 'api_key', userId: row.actorUserId, scopes, credentialId: row.actorCredentialId }
  }
  if (row.actorVia === 'oauth' && row.clientId !== null) {
    return {
      via: 'oauth',
      userId: row.actorUserId,
      scopes,
      credentialId: row.actorCredentialId,
      clientId: row.clientId,
    }
  }
  return null
}

/** 本文の変更の、権限の判定の言葉。 */
const contentActionOf = (action: string) => (action === 'version.restore' ? 'version.restore' : 'content.edit')

/**
 * 頼んだエージェントが、今も「人の承認があれば、この本文の変更をしてよい」か。公開リンクの期限が切れて、承認が
 * 要らなくなった（`allow`）ときも通す（`meta_rev` は変わらないため。承認した人の決めのとおりに実行してよい）。
 */
const stillMayChangeContent = (decision: AccessDecision) =>
  decision.ok || (decision.outcome === 'needs_approval' && decision.approval === 'public_content_change')

/** 頼んだエージェントが、今も「人の承認があれば、この変更をしてよい」か。 */
const stillNeedsApproval = (decision: AccessDecision) =>
  !decision.ok && decision.outcome === 'needs_approval' && decision.approval === 'share_widen'

interface Evaluation {
  state: ApprovalState
  reason: InvalidReason | null
  change: ApprovalChange | null
  /** 承認済みだが、実行されなかった（直しの一覧の 38）。 */
  notCarriedOut?: boolean
}

/**
 * 承認済みで、印を付けてから猶予が過ぎても、実行された印が無い。共有は「文書の `meta_rev` が元のまま」、本文の変更は
 * 「`consumed_at` が、印を付けた時刻（`decided_at`）のまま」（実行に成功すると、成功した時刻に書き直す）。
 */
function notCarriedOut(
  row: Pick<ApprovalRow, 'status' | 'consumedAt' | 'decidedAt' | 'baseMetaRev' | 'metaRev' | 'action'>,
  now: number,
) {
  if (row.status !== 'approved' || row.consumedAt === null) return false
  if (row.consumedAt + APPROVAL_EXECUTION_GRACE_MS > now) return false
  if (row.action === 'share.widen' || row.action === 'artifact.move') {
    return row.baseMetaRev !== null && row.metaRev === row.baseMetaRev
  }
  return row.consumedAt === row.decidedAt
}

/**
 * 頼んだエージェントが、今も「人の承認があれば、この項目を、このフォルダへ移してよい」か（T6）: 持ち主として移せて
 * （`meta.move`）、行き先が同じ組織の、頼んだ時と同じプロジェクトの中にあり、入れる判定が「承認が要る」（または、要らなく
 * なった）。行き先が見えない・止まった・役割が足りないなら、通さない。
 */
async function stillMayMove(
  db: DrizzleD1Database,
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>,
  artifactId: string,
  change: MoveChange,
  now: number,
): Promise<boolean> {
  const { facts, extras } = await collectFacts(
    db,
    { principals: [requester], artifactIds: [artifactId], folderIds: [change.folderId] },
    db
      .select({ folderId: artifacts.folderId, orgId: artifacts.orgId })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .limit(1),
  )
  if (!decideArtifact(facts, requester, artifactId, 'meta.move', now).ok) return false
  const art = extras[0][0]
  const target = facts.folders.get(change.folderId)
  const shape = folderShape(facts, change.folderId)
  if (!art || !target || target.orgId !== art.orgId || shape?.projectId !== change.projectId) return false
  const fromProjectId = art.folderId === null ? null : (folderShape(facts, art.folderId)?.projectId ?? null)
  const entry = entryDecision(facts, requester, change.folderId, fromProjectId, now)
  return entry === null || needsEntryApproval(entry.decision)
}

/** 今の状態（読むだけ）。待ちの承認は、期限・中身・番号・頼んだエージェントの権限を、ここで確かめ直す。 */
async function evaluate(db: DrizzleD1Database, row: ApprovalRow, now: number): Promise<Evaluation> {
  const change = parseChange(row.action, row.change)
  if (row.status !== 'pending')
    return { state: row.status, reason: null, change, notCarriedOut: notCarriedOut(row, now) }
  if (row.expiresAt <= now) return { state: 'expired', reason: null, change }
  const hash = await approvalHash({
    artifactId: row.artifactId,
    action: row.action,
    baseMetaRev: row.baseMetaRev,
    change: row.change,
  })
  if (change === null || hash !== row.changeHash) {
    return { state: 'invalid', reason: 'changed', change }
  }
  if (row.baseMetaRev === null || row.metaRev !== row.baseMetaRev) {
    return { state: 'invalid', reason: 'meta_rev_changed', change }
  }
  const requester = requesterOf(row)
  if (requester === null) return { state: 'invalid', reason: 'agent_access_changed', change }
  if (row.action === 'share.widen') {
    if (!stillNeedsApproval(await authorize(db, requester, row.artifactId, 'share.widen', now))) {
      return { state: 'invalid', reason: 'agent_access_changed', change }
    }
  } else if (change.kind === 'artifact.move') {
    if (!(await stillMayMove(db, requester, row.artifactId, change, now))) {
      return { state: 'invalid', reason: 'agent_access_changed', change }
    }
  } else if (!stillMayChangeContent(await authorize(db, requester, row.artifactId, contentActionOf(row.action), now))) {
    return { state: 'invalid', reason: 'agent_access_changed', change }
  } else if (row.requestedBy !== null && row.requestedBy !== row.actorUserId) {
    // 「エージェントに送る」で頼んだ人（T2a-9。SPEC v04 7.4 の (1)）: その人も、今、本文を直せること。
    const asked = await authorize(
      db,
      { via: 'session', userId: row.requestedBy },
      row.artifactId,
      contentActionOf(row.action),
      now,
    )
    if (!asked.ok) return { state: 'invalid', reason: 'agent_access_changed', change }
  }
  if (change.kind === 'share.update') {
    const [share] = await db
      .select({ artifactId: sharesTable.artifactId, revokedAt: sharesTable.revokedAt })
      .from(sharesTable)
      .where(eq(sharesTable.id, change.shareId))
      .limit(1)
    if (!share || share.artifactId !== row.artifactId || share.revokedAt !== null) {
      return { state: 'invalid', reason: 'share_gone', change }
    }
  }
  return { state: 'pending', reason: null, change }
}

// ---------------------------------------------------------------------------------------------
// 答えの形
// ---------------------------------------------------------------------------------------------

export interface SubjectView {
  type: 'user' | 'org' | 'link'
  /** 表示名（無ければ null。画面は「利用者」）。 */
  name: string | null
  /**
   * メール（オーナーにだけ見せる。6.1 の例外）。エージェントがメールで指したときはその文字、無ければ相手の利用者の
   * メール（段1のクラウド版は空なので null）。
   */
  email: string | null
  /** 相手の利用者の ID の頭8字（利用者のときだけ。似せた表示名と見分けるため）。 */
  shortId: string | null
  /** 組織の外の人か（指名すると、ゲストとして足される）。 */
  outsider: boolean
}

export interface ApprovalView {
  id: string
  state: ApprovalState
  invalidReason: InvalidReason | null
  /** 承認済みだが、実行されなかった（もう1度頼んでもらう）。 */
  notCarriedOut: boolean
  artifact: { id: string; title: string; kind: string }
  requester: {
    via: 'api_key' | 'oauth' | 'session' | 'system'
    /** エージェントの名前（OAuth はクライアントが名乗った名前、API キーは付けた名前）。確かめていない。 */
    agentName: string | null
    /** だれ経由か（頼んだ人の表示名）。 */
    onBehalfOf: string | null
  }
  change:
    | {
        kind: 'add'
        subject: SubjectView
        after: { role: ShareRole; version: VersionChoice; expiresAt: string | null }
      }
    | {
        kind: 'update'
        shareId: string
        subject: SubjectView
        before: { role: ShareRole; version: 'latest' | number; expiresAt: string | null }
        after: ShareTerms
      }
    /** T2a-13: 文書の書き込み。触るブロックの前と後（文字。画面は HTML にしない）。 */
    | { kind: 'doc.edit'; baseVersion: number; blocks: PreviewBlock[] }
    /** T2a-13: 版の復元。戻す版と、違うブロックの前と後（長いときは、はじめの部分だけ）。 */
    | { kind: 'version.restore'; restoredFrom: number; blocks: PreviewBlock[]; truncated: boolean; omitted: number }
    /** T3a-4: ボードの書き込み。TL-3: スライドの書き込み（approval-kinds.ts の `view`）。 */
    | RoomEditView
    /**
     * T6: 共有のプロジェクトへ移す。行き先のフォルダとプロジェクト（頼んだ人に今見えるときだけ。見えなければ null）、
     * そのプロジェクトのメンバーの数、組織の外の人が居るか。
     */
    | {
        kind: 'artifact.move'
        folder: { id: string; name: string } | null
        project: { id: string; name: string; memberCount: number; hasGuests: boolean } | null
      }
    | null
  baseMetaRev: number | null
  currentMetaRev: number
  /** 承認するときに送り返す値。 */
  changeHash: string
  createdAt: string
  expiresAt: string
  decidedAt: string | null
}

const iso = (ms: number) => new Date(ms).toISOString()

/** 利用者の ID の頭8字。 */
export const shortIdOf = (userId: string) => userId.slice(0, 8)

async function subjectView(db: DrizzleD1Database, orgId: string, subject: ShareSubject): Promise<SubjectView> {
  if (subject.type !== 'user') {
    return { type: subject.type, name: null, email: null, shortId: null, outsider: subject.type === 'link' }
  }
  const [user] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, subject.userId))
    .limit(1)
  const target = await namedShareTarget(db, orgId, subject.userId)
  return {
    type: 'user',
    name: displayName(user?.name ?? null),
    email: subject.email ?? (user?.email || null),
    shortId: shortIdOf(subject.userId),
    outsider: target.outsider,
  }
}

/**
 * 移す承認の、行き先の見せ方（T6）。名前と人数は、頼んだ人（＝持ち主）に、今そのプロジェクトが見えるときだけ出す
 * （見えないフォルダは、無いのと同じ。SPEC_projects 6章「守ること」）。
 */
async function moveView(
  db: DrizzleD1Database,
  row: ApprovalRow,
  change: MoveChange,
): Promise<Extract<NonNullable<ApprovalView['change']>, { kind: 'artifact.move' }>> {
  const hidden = { kind: 'artifact.move' as const, folder: null, project: null }
  if (row.actorUserId === null) return hidden
  const viewer = { via: 'session' as const, userId: row.actorUserId }
  const { facts, extras } = await collectFacts(
    db,
    { principals: [viewer], folderIds: [change.folderId] },
    db
      .select({
        folderName: foldersTable.name,
        projectName: sql<string | null>`(SELECT pn."name" FROM "folders" pn WHERE pn."id" = ${change.projectId}
          AND pn."org_id" = ${row.orgId})`,
        memberCount: projectMemberCountSql(change.projectId, row.orgId).mapWith(Number),
        hasGuests: projectHasGuestsSql(change.projectId, row.orgId).mapWith(Boolean),
      })
      .from(foldersTable)
      .where(and(eq(foldersTable.id, change.folderId), eq(foldersTable.orgId, row.orgId)))
      .limit(1),
  )
  const seen = decideFolder(facts, viewer, change.folderId, 'project.read', Date.now())
  const found = extras[0][0]
  if (!seen.ok || !found || seen.projectId !== change.projectId || found.projectName === null) return hidden
  return {
    kind: 'artifact.move',
    folder: { id: change.folderId, name: found.folderName },
    project: {
      id: change.projectId,
      name: found.projectName,
      memberCount: found.memberCount,
      hasGuests: found.hasGuests,
    },
  }
}

async function toView(db: DrizzleD1Database, row: ApprovalRow, ev: Evaluation): Promise<ApprovalView> {
  const change = ev.change
  let changeView: ApprovalView['change'] = null
  if (change?.kind === 'share.add') {
    changeView = {
      kind: 'add',
      subject: await subjectView(db, row.orgId, change.subject),
      after: { role: change.role, version: change.version, expiresAt: change.expiresAt },
    }
  } else if (change?.kind === 'share.update') {
    changeView = {
      kind: 'update',
      shareId: change.shareId,
      subject: await subjectView(db, row.orgId, change.subject),
      before: change.before,
      after: change.after,
    }
  } else if (change?.kind === 'doc.edit') {
    changeView = { kind: 'doc.edit', baseVersion: change.baseVersion, blocks: change.preview }
  } else if (change && isRoomEditAction(change.kind)) {
    changeView = roomEditSpec(change as RoomEditChange).view(change as RoomEditChange)
  } else if (change?.kind === 'artifact.move') {
    changeView = await moveView(db, row, change)
  } else if (change?.kind === 'version.restore') {
    changeView = {
      kind: 'version.restore',
      restoredFrom: change.restoredFrom,
      blocks: change.preview,
      truncated: change.truncated,
      omitted: change.omitted,
    }
  }
  return {
    id: row.id,
    state: ev.state,
    invalidReason: ev.reason,
    notCarriedOut: ev.notCarriedOut === true,
    artifact: { id: row.artifactId, title: row.title, kind: row.kind },
    requester: {
      via: row.actorVia,
      agentName: row.agentName,
      onBehalfOf: displayName(row.requesterName),
    },
    change: changeView,
    baseMetaRev: row.baseMetaRev,
    currentMetaRev: row.metaRev,
    changeHash: row.changeHash,
    createdAt: iso(row.createdAt),
    expiresAt: iso(row.expiresAt),
    decidedAt: row.decidedAt === null ? null : iso(row.decidedAt),
  }
}

// ---------------------------------------------------------------------------------------------
// 監査の記録
// ---------------------------------------------------------------------------------------------

export const APPROVAL_AUDIT = {
  request: 'approval.request',
  approve: 'approval.approve',
  reject: 'approval.reject',
  expire: 'approval.expire',
  invalidate: 'approval.invalidate',
  /** 承認したが、実行を確かめられなかった（5xx・429）ので、待ちに戻した。 */
  reopen: 'approval.reopen',
  /**
   * T2a-13: 承認つきの文書の書き込みを実行した（変更そのものの記録。「だれが」は頼んだエージェント、承認した人は
   * 細目の `approvedBy`。v04 7.4）。復元は、版の写しの `version.restore` の記録に、同じ細目が入る。
   */
  docEdit: 'doc.edit',
  /** T3a-4: 承認つきのボードの書き込みを実行した（「だれが」は頼んだエージェント、承認した人は細目の `approvedBy`）。 */
  boardEdit: 'board.edit',
  /** TL-3: 承認つきのスライドの書き込みを実行した。 */
  slidesEdit: 'slides.edit',
  /** TS-3: 承認つきのシートの書き込みを実行した。 */
  sheetEdit: 'sheet.edit',
  /** TP-3: 承認つきのページの書き込みを実行した。 */
  pageEdit: 'page.edit',
} as const
type ApprovalAuditAction = (typeof APPROVAL_AUDIT)[keyof typeof APPROVAL_AUDIT]

/** 監査の記録を1行足す文（`where` が成り立つときだけ）。題・メール・中身は入れない。 */
function approvalAuditStatement(
  db: DrizzleD1Database,
  entry: {
    orgId: string
    actor: ActorColumns
    action: ApprovalAuditAction
    approvalId: string
    artifactId: string
    detail: Record<string, string | number | boolean | null>
    now: number
  },
  where: SQL,
) {
  const detail = JSON.stringify(entry.detail)
  return db.insert(auditLog).select(
    db
      .select({
        id: sql<string>`${crypto.randomUUID()}`.as('id'),
        orgId: sql<string | null>`${entry.orgId}`.as('org_id'),
        actorVia: sql<ActorColumns['actorVia']>`${entry.actor.actorVia}`.as('actor_via'),
        actorUserId: sql<string | null>`${entry.actor.actorUserId}`.as('actor_user_id'),
        actorCredentialId: sql<string | null>`${entry.actor.actorCredentialId}`.as('actor_credential_id'),
        requestedBy: sql<string | null>`${entry.actor.requestedBy}`.as('requested_by'),
        action: sql<string>`${entry.action}`.as('action'),
        targetType: sql<string>`'approval'`.as('target_type'),
        targetId: sql<string>`${entry.approvalId}`.as('target_id'),
        artifactId: sql<string | null>`${entry.artifactId}`.as('artifact_id'),
        detail: sql<unknown>`${detail}`.as('detail'),
        createdAt: sql<number>`${entry.now}`.as('created_at'),
      })
      .from(artifacts)
      .where(and(eq(artifacts.id, entry.artifactId), where)),
  )
}

// ---------------------------------------------------------------------------------------------
// 頼む（set_sharing が呼ぶ）
// ---------------------------------------------------------------------------------------------

export interface ApprovalRequestInput {
  db: DrizzleD1Database
  /** 頼むエージェント（API キーか OAuth）。 */
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>
  artifactId: string
  /** エージェントが元にした `meta_rev`。 */
  metaRev: number
  change: ShareChange
  origin: string
  now: number
}

export type ApprovalRequestResult =
  | { ok: true; approvalId: string; url: string; expiresAt: string; reused: boolean }
  | { ok: false; status: number; body: ApprovalErrorBody }

/** 断りの本文（番号がぶつかったときは、今の番号つき）。 */
export type ApprovalErrorBody = ApiErrorBody & { current?: { metaRev: number } }

const approvalUrl = (origin: string, id: string) => `${origin}/approvals/${encodeURIComponent(id)}`

/**
 * 承認を頼む（行を作る）。オーナーのエージェントで、`sharing:write` があり、`meta_rev` が合うときだけ作る。
 * 同じエージェントが、同じ中身を、同じ番号で、もう待っていれば、その承認を返す（2つ作らない）。
 */
export async function requestApproval(input: ApprovalRequestInput): Promise<ApprovalRequestResult> {
  const { db, requester, artifactId, metaRev, change, now } = input
  const decision = await authorize(db, requester, artifactId, 'share.widen', now)
  if (!stillNeedsApproval(decision)) {
    if (decision.ok) {
      // 人でなければ、広げる変更は必ず承認つき（roles.ts）。ここに来るのは作りの誤り。通さない。
      return {
        ok: false,
        status: API_STATUS.unavailable,
        body: apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
      }
    }
    const { status, body } = denyResponse(decision)
    return { ok: false, status, body }
  }
  const [art] = await db
    .select({ metaRev: artifacts.metaRev, orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!art)
    return { ok: false, status: API_STATUS.notFound, body: apiError('not_found', 'There is nothing at this address.') }
  if (art.metaRev !== metaRev) return { ok: false, ...metaRevConflictBody(art.metaRev) }
  return createApproval({
    db,
    requester,
    artifactId,
    orgId: art.orgId,
    metaRev,
    action: 'share.widen',
    change,
    baseBlockRevs: null,
    auditDetail: { kind: change.kind, subjectType: change.subject.type, baseMetaRev: metaRev },
    origin: input.origin,
    now,
  })
}

export interface MoveApprovalInput {
  db: DrizzleD1Database
  /** 頼むエージェント（API キーか OAuth）。 */
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>
  artifactId: string
  /** エージェントが元にした `meta_rev`。 */
  metaRev: number
  /** 行き先のフォルダと、そのプロジェクト（呼ぶ側が、入れるのに承認が要ると確かめたもの）。 */
  folderId: string
  projectId: string
  origin: string
  now: number
}

/**
 * 項目を共有のプロジェクトへ移す承認を頼む（T6。`move_artifact` と、作る道具が呼ぶ）。持ち主のエージェントで、今も
 * 承認があれば移せて（`stillMayMove`）、`meta_rev` が合うときだけ作る。同じ頼みが待っていれば、それを返す。
 */
export async function requestMoveApproval(input: MoveApprovalInput): Promise<ApprovalRequestResult> {
  const { db, requester, artifactId, metaRev, now } = input
  const decision = await authorize(db, requester, artifactId, 'meta.move', now)
  if (!decision.ok) {
    if (decision.outcome === 'needs_approval') {
      return {
        ok: false,
        status: API_STATUS.unavailable,
        body: apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
      }
    }
    const { status, body } = denyResponse(decision)
    return { ok: false, status, body }
  }
  const change: MoveChange = { kind: 'artifact.move', folderId: input.folderId, projectId: input.projectId }
  if (!(await stillMayMove(db, requester, artifactId, change, now))) {
    return {
      ok: false,
      status: API_STATUS.unprocessable,
      body: apiError(
        'folder_not_found',
        'That folder does not exist in this organization.',
        'Choose a folder from list_projects.',
      ),
    }
  }
  const [art] = await db
    .select({ metaRev: artifacts.metaRev, orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!art)
    return { ok: false, status: API_STATUS.notFound, body: apiError('not_found', 'There is nothing at this address.') }
  if (art.metaRev !== metaRev) return { ok: false, ...metaRevConflictBody(art.metaRev) }
  return createApproval({
    db,
    requester,
    artifactId,
    orgId: art.orgId,
    metaRev,
    action: 'artifact.move',
    change,
    baseBlockRevs: null,
    auditDetail: { kind: change.kind, baseMetaRev: metaRev },
    origin: input.origin,
    now,
  })
}

interface CreateApprovalInput {
  db: DrizzleD1Database
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>
  /** 「エージェントに送る」で頼んだ人（T2a-9。無ければ鍵・許可を出した人）。 */
  onBehalfOf?: string
  artifactId: string
  orgId: string
  metaRev: number
  action: ApprovalAction
  change: ApprovalChange
  baseBlockRevs: Record<string, number> | null
  auditDetail: Record<string, string | number | boolean | null>
  origin: string
  now: number
}

/**
 * 承認の行を作る（共通）。同じエージェントが、同じ中身を、同じ番号で、もう待っていれば、その承認を返す（2つ作らない）。
 * 書く条件: 文書がごみ箱の外にあり、`meta_rev` が合い、待ちの承認が上限より少ない。
 */
async function createApproval(input: CreateApprovalInput): Promise<ApprovalRequestResult> {
  const { db, requester, artifactId, metaRev, action, change, now } = input
  const changeHash = await approvalHash({ artifactId, action, baseMetaRev: metaRev, change })
  const actor = actorOf(requester, input.onBehalfOf)
  const a = approvalsTable
  const sameAsker = and(
    eq(a.artifactId, artifactId),
    eq(a.actorVia, actor.actorVia),
    eq(a.actorCredentialId, actor.actorCredentialId as string),
    // 頼んだ人が違えば、別の承認（T2a-9。送った人の権限で決め直すため）。
    eq(a.requestedBy, actor.requestedBy as string),
    eq(a.status, 'pending'),
    gt(a.expiresAt, now),
  )
  const [existing] = await db
    .select({ id: a.id, expiresAt: a.expiresAt })
    .from(a)
    .where(and(sameAsker, eq(a.action, action), eq(a.changeHash, changeHash), eq(a.baseMetaRev, metaRev)))
    .limit(1)
  if (existing) {
    return {
      ok: true,
      approvalId: existing.id,
      url: approvalUrl(input.origin, existing.id),
      expiresAt: iso(existing.expiresAt),
      reused: true,
    }
  }

  const id = crypto.randomUUID()
  const expiresAt = now + APPROVAL_TTL_MS
  const cond = sql`EXISTS (
    SELECT 1 FROM "artifacts" ra WHERE ra."id" = ${artifactId} AND ra."meta_rev" = ${metaRev} AND ra."deleted_at" IS NULL
  ) AND (
    SELECT count(*) FROM "approvals" rp
    WHERE rp."artifact_id" = ${artifactId} AND rp."status" = 'pending' AND rp."expires_at" > ${now}
  ) < ${APPROVAL_PENDING_MAX}`
  const created = sql`EXISTS (SELECT 1 FROM "approvals" ca WHERE ca."id" = ${id})`
  const changeJson = JSON.stringify(change)
  const blockRevsJson = input.baseBlockRevs === null ? null : JSON.stringify(input.baseBlockRevs)
  const results = await batchAll(db, [
    db.insert(a).select(
      db
        .select({
          id: sql<string>`${id}`.as('id'),
          artifactId: sql<string>`${artifactId}`.as('artifact_id'),
          actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
          actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
          actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
          requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
          action: sql<string>`${action}`.as('action'),
          change: sql<unknown>`${changeJson}`.as('change'),
          changeHash: sql<string>`${changeHash}`.as('change_hash'),
          baseMetaRev: sql<number>`${metaRev}`.as('base_meta_rev'),
          baseBlockRevs: sql<unknown>`${blockRevsJson}`.as('base_block_revs'),
          status: sql<'pending'>`'pending'`.as('status'),
          expiresAt: sql<number>`${expiresAt}`.as('expires_at'),
          decidedBy: sql<null>`NULL`.as('decided_by'),
          decidedAt: sql<null>`NULL`.as('decided_at'),
          consumedAt: sql<null>`NULL`.as('consumed_at'),
          createdAt: sql<number>`${now}`.as('created_at'),
        })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), cond)),
    ),
    approvalAuditStatement(
      db,
      {
        orgId: input.orgId,
        actor,
        action: APPROVAL_AUDIT.request,
        approvalId: id,
        artifactId,
        detail: input.auditDetail,
        now,
      },
      created,
    ),
    db.select({ n: count() }).from(a).where(eq(a.id, id)),
    // 持ち主への知らせ（T2b-1。中身は入れない。承認の行が入ったときだけ）。
    ...approvalNoticeStatements(db, { approvalId: id, artifactId, now, when: created }),
  ] as never)
  const made = (results[2] as { n: number }[])[0]?.n === 1
  if (!made) {
    const [again] = await db
      .select({ metaRev: artifacts.metaRev, deletedAt: artifacts.deletedAt })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .limit(1)
    if (!again || again.deletedAt !== null) {
      return {
        ok: false,
        status: API_STATUS.notFound,
        body: apiError('not_found', 'There is nothing at this address.'),
      }
    }
    if (again.metaRev !== metaRev) return { ok: false, ...metaRevConflictBody(again.metaRev) }
    return {
      ok: false,
      status: API_STATUS.tooMany,
      body: apiError(
        'too_many_pending_approvals',
        `This item already has ${APPROVAL_PENDING_MAX} requests waiting for the owner.`,
        'Wait until the owner decides on the waiting requests, then ask again.',
      ),
    }
  }
  return { ok: true, approvalId: id, url: approvalUrl(input.origin, id), expiresAt: iso(expiresAt), reused: false }
}

// ---------------------------------------------------------------------------------------------
// 本文の変更の承認を頼む（T2a-13。doc-core.ts の doc_edit・doc_create、restore-version.ts が呼ぶ）
// ---------------------------------------------------------------------------------------------

/** 前と後の文字の上限（文書の書き込み）。超える変更は、承認を作らずに断る（見せられない変更を承認させない）。 */
export const APPROVAL_PREVIEW_MAX_CHARS = 100_000

export interface ContentApprovalInput {
  db: DrizzleD1Database
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>
  /**
   * 「エージェントに送る」で頼んだ人（T2a-9）。入れると、承認の行の「頼んだ人」がこの人になり、承認の画面にこの人が
   * 出る。決める時と実行の時に、この人の今の権限（本文を直せるか）も確かめる（SPEC v04 7.4）。
   */
  onBehalfOf?: string
  artifactId: string
  orgId: string
  /** 判定の時に読んだ `meta_rev`（同じ1回の問い合わせ）。 */
  metaRev: number
  change: ContentChange
  origin: string
  now: number
}

export type ContentApprovalResult =
  | (Extract<ApprovalRequestResult, { ok: true }> & { state: ApprovalState })
  | Extract<ApprovalRequestResult, { ok: false }>

/**
 * 本文の変更の承認を頼む。呼ぶ側は、判定（`public_content_change`）と部屋の下見を済ませてから呼ぶ。
 * **冪等キー**: エージェントのキーの印（`change.idem`）が同じ承認が24時間の内にあれば、新しく作らずに、それを返す
 * （待ち・承認済み・断った、などの今の状態つき）。中身が違えば 422。
 * `meta_rev` が判定の後に変わっていたら 409 `meta_rev_conflict`（呼ぶ側は、判定からやり直す）。
 */
export async function requestContentApproval(input: ContentApprovalInput): Promise<ContentApprovalResult> {
  const { db, requester, artifactId, change, now } = input
  const action: ApprovalAction = change.kind
  if (change.idem) {
    const a = approvalsTable
    const [known] = await db
      .select({ id: a.id, change: a.change, status: a.status, expiresAt: a.expiresAt })
      .from(a)
      .where(
        and(
          eq(a.artifactId, artifactId),
          eq(a.actorVia, requester.via),
          eq(a.actorCredentialId, requester.credentialId),
          eq(a.action, action),
          gt(a.createdAt, now - APPROVAL_TTL_MS),
          sql`json_extract(${a.change}, '$.idem.mark') = ${change.idem.mark}`,
        ),
      )
      .orderBy(sql`${a.createdAt} DESC`)
      .limit(1)
    if (known) {
      const stored = parseContentChange(action, known.change)
      if (stored?.idem?.hash !== change.idem.hash) {
        return {
          ok: false,
          status: API_STATUS.unprocessable,
          body: apiError(
            'idempotency_key_reused',
            'This idempotency key was already used for a different change to this document.',
            'Use a new key for a new change.',
          ),
        }
      }
      const state: ApprovalState =
        known.status === 'pending' && known.expiresAt <= now ? 'expired' : (known.status as ApprovalState)
      return {
        ok: true,
        approvalId: known.id,
        url: approvalUrl(input.origin, known.id),
        expiresAt: iso(known.expiresAt),
        reused: true,
        state,
      }
    }
  }
  const made = await createApproval({
    db,
    requester,
    ...(input.onBehalfOf !== undefined ? { onBehalfOf: input.onBehalfOf } : {}),
    artifactId,
    orgId: input.orgId,
    metaRev: input.metaRev,
    action,
    change,
    baseBlockRevs:
      change.kind === 'doc.edit'
        ? change.blockRevs
        : isRoomEditAction(change.kind)
          ? roomEditSpec(change as RoomEditChange).bound(change as RoomEditChange)
          : null,
    auditDetail: {
      kind: change.kind,
      baseMetaRev: input.metaRev,
      blocks: change.kind === 'page.edit' ? change.preview.hunks.length : change.preview.length,
      ...(change.kind === 'version.restore' ? { restoredFrom: change.restoredFrom } : {}),
    },
    origin: input.origin,
    now,
  })
  return made.ok ? { ...made, state: 'pending' } : made
}

/**
 * このエージェント（鍵・許可）がこの文書で頼み、承認されたのに実行されなかった承認（直しの一覧の 38）。
 * set_sharing の list が、エージェントに「もう1度頼んで」と伝えるのに使う。承認の期限（24時間）の内のものだけ。
 */
export async function notCarriedOutApprovals(
  db: DrizzleD1Database,
  requester: Extract<Person, { via: 'api_key' | 'oauth' }>,
  artifactId: string,
  now: number,
): Promise<{ approvalId: string; approvedAt: string }[]> {
  const a = approvalsTable
  const rows = await db
    .select({
      id: a.id,
      status: a.status,
      consumedAt: a.consumedAt,
      decidedAt: a.decidedAt,
      action: a.action,
      baseMetaRev: a.baseMetaRev,
      metaRev: artifacts.metaRev,
    })
    .from(a)
    .innerJoin(artifacts, eq(artifacts.id, a.artifactId))
    .where(
      and(
        eq(a.artifactId, artifactId),
        eq(a.actorVia, requester.via),
        eq(a.actorCredentialId, requester.credentialId),
        // 共有の承認だけ（set_sharing の list が使う。本文の変更は、文書を読み直して確かめてもらう）。
        eq(a.action, 'share.widen'),
        eq(a.status, 'approved'),
        gt(a.consumedAt, now - APPROVAL_TTL_MS),
      ),
    )
  return rows
    .filter((r) => notCarriedOut(r, now))
    .map((r) => ({ approvalId: r.id, approvedAt: iso(r.consumedAt as number) }))
}

function metaRevConflictBody(current: number) {
  return {
    status: API_STATUS.conflict,
    body: {
      ...apiError(
        'meta_rev_conflict',
        'The sharing of this item was changed since you last read it.',
        'Read it again (get_artifact), then send the change with the new "metaRev".',
      ),
      current: { metaRev: current },
    },
  }
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

export interface ApprovalRouteDeps extends RoomEditDeps {
  now: () => number
  /** 実行に使う共有の経路（テストが、部屋と時計を差し替えたものを渡す）。 */
  shareRoutes: Hono<AppEnv>
  /** T6: 移す承認の実行に使う項目の経路（既定は artifacts.ts の経路。テストが時計を差し替えたものを渡す）。 */
  artifactRoutes?: Hono<AppEnv>
  /** T2a-13: 文書の書き込みの実行（部屋の書く口）。既定は doc/room-edit.ts の `editRoom`。 */
  editRoom?: typeof editRoom
  /** T2a-13: 復元の実行（版の写しの頼み）。既定は room/snapshot.ts の `requestSnapshot`。 */
  requestSnapshot?: typeof requestSnapshot
  // T3a-4・TL-3・TS-3: ボード・スライド・シートの書き込みの実行（`editBoardRoom`・`editSlidesRoom`・`editSheetRoom`）は
  // RoomEditDeps（approval-kinds.ts）。
}

/** 実行の結果（共有・文書・復元をそろえた形）。 */
type Execution =
  | { ok: true; body: Record<string, unknown> }
  | {
      ok: false
      /** 一時の失敗（実行していない。待ちに戻す）。 */
      transient: boolean
      status: number
      /** 断った理由の言葉（部屋・経路の `error`）。 */
      cause: string | null
      reason: InvalidReason | null
      body: Record<string, unknown>
    }

/** 流す書き込みのカーソルに出す名前（API キーの名前は出さない）。 */
const cursorNameOf = (row: ApprovalRow): string | null =>
  row.actorVia === 'oauth' ? row.agentName : row.actorVia === 'api_key' ? row.requesterName : null

/** 承認から作る、実行の冪等の印（エージェントがキーを付けなかったとき。待ちに戻して2回承認しても、2回は入らない）。 */
const executionMark = (approvalId: string) => sha256Hex(`approval-execution:${approvalId}`)

/** 部屋の書く口の答え（文書・ボード）を、実行の結果に直す。 */
function docEditOutcome(answer: RoomEditAnswer | RoomBoardEditAnswer): Execution {
  const body = answer.body ?? {}
  if (answer.status === 200 && body.ok === true) return { ok: true, body }
  const cause = typeof body.error === 'string' ? body.error : null
  const transient = answer.status >= 500 || answer.status === API_STATUS.tooMany || cause === 'busy'
  const reason: InvalidReason | null =
    cause === 'sharing_changed'
      ? 'meta_rev_changed'
      : cause === 'approval_stale' || cause === 'conflict'
        ? 'content_changed'
        : answer.status === 403 || answer.status === 404
          ? 'agent_access_changed'
          : 'refused'
  return { ok: false, transient, status: answer.status, cause, reason, body }
}

/** 版の写しの答えを、実行の結果に直す。 */
function restoreOutcome(result: SnapshotResult): Execution {
  if (result.ok) {
    return { ok: true, body: 'versionNo' in result ? { versionNo: result.versionNo, rev: result.rev } : {} }
  }
  if (result.reason === 'conflict') {
    return {
      ok: false,
      transient: false,
      status: 409,
      cause: result.detail,
      reason: 'meta_rev_changed',
      body: {},
    }
  }
  const transient =
    result.reason === 'unreachable' ||
    (result.reason === 'storage_failed' &&
      result.detail !== 'apply_frozen' &&
      result.detail !== 'version_content_corrupt')
  return {
    ok: false,
    transient,
    status: transient ? 503 : 422,
    cause: result.detail ?? result.reason,
    reason: 'refused',
    body: {},
  }
}

const conflict = (c: Ctx, error: string, message: string, fix: string, approval: ApprovalView) =>
  c.json({ ...apiError(error, message, fix), approval }, API_STATUS.conflict)

/** 共有の経路への頼み（承認した中身を、そのまま送る）。 */
function shareRequestOf(change: ShareChange, artifactId: string, baseMetaRev: number) {
  if (change.kind === 'share.add') {
    const subject =
      change.subject.type === 'user' ? { type: 'user', userId: change.subject.userId } : { type: change.subject.type }
    return {
      method: 'POST' as const,
      path: `/artifacts/${encodeURIComponent(artifactId)}/shares`,
      body: {
        metaRev: baseMetaRev,
        subject,
        role: change.role,
        version: change.version,
        expiresAt: change.expiresAt,
      },
    }
  }
  return {
    method: 'PATCH' as const,
    path: `/shares/${encodeURIComponent(change.shareId)}`,
    body: { metaRev: baseMetaRev, ...change.after },
  }
}

export function createApprovalRoutes(deps: ApprovalRouteDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  /** 読んで、決める人を確かめる。通らなければ答え（404・403）。 */
  async function open(c: Ctx, id: string, now: number): Promise<{ row: ApprovalRow } | { refused: Response }> {
    if (!isId(id)) return { refused: notFound(c) }
    const db = c.get('db')
    const row = await loadApproval(db, id)
    if (!row) return { refused: notFound(c) }
    const decision = await authorize(db, c.get('person'), row.artifactId, 'approval.decide', now)
    if (!decision.ok) return { refused: refuse(c, decision) }
    return { row }
  }

  /** 待ちの承認を、期限切れ・無効として書く（まだ待ちのときだけ）。 */
  async function settle(c: Ctx, row: ApprovalRow, state: 'expired' | 'invalid', reason: InvalidReason | null) {
    const db = c.get('db')
    const now = deps.now()
    const done = and(eq(approvalsTable.id, row.id), eq(approvalsTable.status, 'pending'))
    await batchAll(db, [
      approvalAuditStatement(
        db,
        {
          orgId: row.orgId,
          actor: actorOf(c.get('person')),
          action: state === 'expired' ? APPROVAL_AUDIT.expire : APPROVAL_AUDIT.invalidate,
          approvalId: row.id,
          artifactId: row.artifactId,
          detail: { reason },
          now,
        },
        sql`EXISTS (SELECT 1 FROM "approvals" WHERE ${done})`,
      ),
      db.update(approvalsTable).set({ status: state }).where(done),
    ] as never)
  }

  async function refuseUndecidable(c: Ctx, row: ApprovalRow, ev: Evaluation): Promise<Response> {
    const db = c.get('db')
    if (row.status !== 'pending') {
      return conflict(
        c,
        'approval_decided',
        'This request was already decided.',
        'Nothing to do. Ask the agent to send a new request if needed.',
        await toView(db, row, ev),
      )
    }
    if (ev.state === 'expired') {
      await settle(c, row, 'expired', null)
      return conflict(
        c,
        'approval_expired',
        'This request has expired.',
        'Ask the agent to send the request again.',
        await toView(db, row, ev),
      )
    }
    await settle(c, row, 'invalid', ev.reason)
    return conflict(
      c,
      'approval_invalid',
      'The item, the requested change or the agent changed after the request, so it can no longer be approved.',
      'Ask the agent to read the item again and send a new request.',
      await toView(db, row, ev),
    )
  }

  // -------------------------------------------------------------------------------------------
  // 読む（何も書かない）
  // -------------------------------------------------------------------------------------------
  app.get(
    '/approvals/:id',
    guarded(async (c) => {
      const now = deps.now()
      const opened = await open(c, c.req.param('id') ?? '', now)
      if ('refused' in opened) return opened.refused
      const db = c.get('db')
      const ev = await evaluate(db, opened.row, now)
      return c.json({ approval: await toView(db, opened.row, ev) })
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 承認して、1回だけ実行する
  // -------------------------------------------------------------------------------------------
  app.post(
    '/approvals/:id/approve',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c)
      onlyFields(body, ['changeHash'])
      if (!isSha256Hex(body.changeHash)) {
        throw new InputError(
          'invalid_change_hash',
          '"changeHash" must be the value shown with the request.',
          'Open the request again and approve from there.',
        )
      }
      const given = body.changeHash
      const now = deps.now()
      const opened = await open(c, c.req.param('id') ?? '', now)
      if ('refused' in opened) return opened.refused
      const { row } = opened
      const db = c.get('db')
      const person = c.get('person')
      const ev = await evaluate(db, row, now)
      if (row.status !== 'pending' || ev.state !== 'pending' || ev.change === null || row.baseMetaRev === null) {
        return refuseUndecidable(c, row, ev)
      }
      if (given !== row.changeHash) {
        // 画面が見せた中身と、今の中身が違う。何も書かない。
        return conflict(
          c,
          'approval_mismatch',
          'The request is not the one that was shown.',
          'Open the request again and check it before approving.',
          await toView(db, row, ev),
        )
      }

      // 1. 使った印を付ける（1回きり）。条件: 待ちで、期限の内で、ハッシュが同じで、文書の番号が元のままで、
      //    決める人が今もオーナー（セッション）。
      const base = row.baseMetaRev
      const a = approvalsTable
      const claimWhere = and(
        eq(a.id, row.id),
        eq(a.status, 'pending'),
        gt(a.expiresAt, now),
        eq(a.changeHash, given),
        eq(a.baseMetaRev, base),
        sql`EXISTS (
          SELECT 1 FROM "artifacts"
          WHERE "artifacts"."id" = ${row.artifactId} AND "artifacts"."meta_rev" = ${base}
            AND "artifacts"."deleted_at" IS NULL AND ${visibleArtifacts(person, now, 'approval.decide').where}
        )`,
      ) as SQL
      const mine = and(
        eq(a.id, row.id),
        eq(a.status, 'approved'),
        eq(a.consumedAt, now),
        eq(a.decidedBy, person.userId),
      )
      const claimResults = await batchAll(db, [
        db
          .update(a)
          .set({ status: 'approved', decidedBy: person.userId, decidedAt: now, consumedAt: now })
          .where(claimWhere)
          .returning({ id: a.id }),
        approvalAuditStatement(
          db,
          {
            orgId: row.orgId,
            actor: actorOf(person),
            action: APPROVAL_AUDIT.approve,
            approvalId: row.id,
            artifactId: row.artifactId,
            detail: {
              kind: ev.change.kind,
              ...('subject' in ev.change ? { subjectType: ev.change.subject.type } : {}),
              baseMetaRev: base,
            },
            now,
          },
          // この batch の印の文が、ちょうど1行を変えたときだけ（負けた側は、記録も残さない）。
          sql`changes() = 1`,
        ),
      ] as never)
      if ((claimResults[0] as unknown[]).length === 0) {
        // 読んでから書くまでの間に、ほかの要求が決めた・番号が進んだ・期限が来た。読み直して答える。
        const again = await loadApproval(db, row.id)
        if (!again) return notFound(c)
        return refuseUndecidable(c, again, await evaluate(db, again, deps.now()))
      }

      // 2. 実行する。共有は、共有の経路の同じ書き込み（決めた人として）。本文の変更は、部屋（頼んだエージェントとして）。
      const change = ev.change
      let outcome: Execution
      // 承認の実行の前から文書にあったメンション（T2b-7。知らせない）。
      let mentionKeep: string[] = []
      if (change.kind === 'share.add' || change.kind === 'share.update') {
        const call = shareRequestOf(change, row.artifactId, base)
        const result = await callShareRoute(deps.shareRoutes, c.env, db, person, call.method, call.path, call.body, {
          actor: {
            actorVia: row.actorVia,
            actorUserId: row.actorUserId,
            actorCredentialId: row.actorCredentialId,
            requestedBy: row.requestedBy,
          },
          approvalId: row.id,
          approvedBy: person.userId,
        })
        outcome =
          result.status >= 200 && result.status < 300
            ? { ok: true, body: result.body }
            : {
                ok: false,
                transient: result.status >= 500 || result.status === API_STATUS.tooMany,
                status: result.status,
                cause: typeof result.body.error === 'string' ? result.body.error : null,
                reason: null,
                body: result.body,
              }
      } else if (change.kind === 'artifact.move') {
        // 項目の経路の同じ書き込みを、決めた人（持ち主、セッション）として。行き先のプロジェクトの役割と、止まって
        // いないことは、経路がもう一度見る。`meta_rev` は承認に結びつけた番号（経路が照合し、1つ進める）。
        const result = await callShareRoute(
          deps.artifactRoutes ?? artifactRouteApp,
          c.env,
          db,
          person,
          'PATCH',
          `/artifacts/${encodeURIComponent(row.artifactId)}`,
          { metaRev: base, folderId: change.folderId },
          // 共有と同じく、監査に頼んだエージェントと承認を残す（artifacts.ts の移動の監査が読む）。
          {
            actor: {
              actorVia: row.actorVia,
              actorUserId: row.actorUserId,
              actorCredentialId: row.actorCredentialId,
              requestedBy: row.requestedBy,
            },
            approvalId: row.id,
            approvedBy: person.userId,
          },
        )
        const cause = typeof result.body.error === 'string' ? result.body.error : null
        outcome =
          result.status >= 200 && result.status < 300
            ? { ok: true, body: { artifact: result.body } }
            : {
                ok: false,
                transient: result.status >= 500 || result.status === API_STATUS.tooMany,
                status: result.status,
                cause,
                reason: cause === 'meta_rev_conflict' ? 'meta_rev_changed' : 'refused',
                body: result.body,
              }
      } else {
        const requester = requesterOf(row)
        if (requester === null) {
          outcome = { ok: false, transient: false, status: 403, cause: null, reason: 'agent_access_changed', body: {} }
        } else if (isRoomEditAction(change.kind)) {
          // ボード（T3a-4）・スライド（TL-3）: 依頼をそのまま、承認に結びつけた番号と `meta_rev` を添えて送る（表の `run`）。
          // 部屋は、書く直前に両方を照らし、違えば書かない（approval_stale・sharing_changed → 無効）。
          const roomChange = change as RoomEditChange
          outcome = docEditOutcome(
            await roomEditSpec(roomChange).run(roomChange, {
              env: c.env,
              artifactId: row.artifactId,
              requester,
              idem: roomChange.idem ?? { mark: await executionMark(row.id), hash: row.changeHash },
              baseMetaRev: base,
              agentName: cursorNameOf(row),
              deps,
            }),
          )
        } else if (change.kind === 'doc.edit') {
          // メンション（T2b-7）: 書く前から文書にあった人は、知らせない（直の道の keep と同じ。レビュー1の軽1）。
          if (opsMentionPeople(change.ops as never).length > 0) {
            const before = await readRoom(c.env, row.artifactId, { userId: requester.userId, kind: 'doc' }).catch(
              () => null,
            )
            mentionKeep = before?.ok ? mentionedPeople((before.tabs ?? []).flatMap((t) => t.nodes)) : []
          }
          outcome = docEditOutcome(
            await (deps.editRoom ?? editRoom)(c.env, row.artifactId, requester, {
              base_version: change.baseVersion,
              tab: change.tab,
              ops: change.ops,
              stream: change.stream,
              // カーソルの名前: OAuth はクライアントの名前、API キーは鍵の名前を出さずに頼んだ人の名前（doc-core.ts の
              // agentNameStatement と同じ決まり。SPEC v05 5章）。
              ...(cursorNameOf(row) ? { agent: { name: cursorNameOf(row) } } : {}),
              idem: change.idem ?? { mark: await executionMark(row.id), hash: row.changeHash },
              expect_meta_rev: base,
              expect_blocks: change.blockRevs,
            }),
          )
        } else if (change.kind === 'version.restore') {
          outcome = restoreOutcome(
            await (deps.requestSnapshot ?? requestSnapshot)(c.env, row.artifactId, {
              trigger: 'restore',
              actor: actorOf(requester),
              restoredFrom: change.restoredFrom,
              mark: change.idem?.mark ?? (await executionMark(row.id)),
              expect: { metaRev: base },
              approval: { id: row.id, approvedBy: person.userId },
            }),
          )
        } else {
          outcome = { ok: false, transient: false, status: 422, cause: null, reason: 'refused', body: {} }
        }
      }

      if (outcome.ok && change.kind === 'doc.edit') {
        // 承認されて入った書き込みの中のメンション（T2b-7）: 今その文書を見られる人に知らせる（失敗しても止めない）。
        // 頼んだときに、見られない人の ID は断ってある。承認までの間に見られなくなった人には、知らせない。
        const kept = new Set(mentionKeep)
        const people = opsMentionPeople(change.ops as never).filter((p) => !kept.has(p))
        if (people.length > 0) {
          try {
            await notifyMentions(db, {
              artifactId: row.artifactId,
              actor: {
                actorVia: row.actorVia,
                actorUserId: row.actorUserId,
                actorCredentialId: row.actorCredentialId,
                requestedBy: row.requestedBy,
              },
              people,
              place: 'body',
              now: deps.now(),
            })
          } catch (err) {
            console.warn('mention notice failed', String(err).slice(0, 120))
          }
        }
      }
      if (outcome.ok) {
        if (change.kind === 'doc.edit' || change.kind === 'version.restore' || isRoomEditAction(change.kind)) {
          // 実行された印（`consumed_at` を、印を付けた時刻より後に書き直す）と、文書の書き込みの記録（復元の記録は、
          // 版の写しが書いている）。失敗しても、変更は入っている（画面には「実行を確かめられなかった」と出る）。
          const doneAt = Math.max(deps.now(), now + 1)
          try {
            await batchAll(db, [
              ...(change.kind === 'doc.edit' || isRoomEditAction(change.kind)
                ? [
                    approvalAuditStatement(
                      db,
                      {
                        orgId: row.orgId,
                        actor: {
                          actorVia: row.actorVia,
                          actorUserId: row.actorUserId,
                          actorCredentialId: row.actorCredentialId,
                          requestedBy: row.requestedBy,
                        },
                        action: isRoomEditAction(change.kind)
                          ? (roomEditSpec(change as RoomEditChange).audit as ApprovalAuditAction)
                          : APPROVAL_AUDIT.docEdit,
                        approvalId: row.id,
                        artifactId: row.artifactId,
                        detail: {
                          approvalId: row.id,
                          approvedBy: person.userId,
                          version: typeof outcome.body.version === 'number' ? outcome.body.version : null,
                        },
                        now: doneAt,
                      },
                      sql`EXISTS (SELECT 1 FROM "approvals" WHERE ${mine})`,
                    ),
                  ]
                : []),
              db.update(a).set({ consumedAt: doneAt }).where(mine),
            ] as never)
          } catch {
            console.error('approvals: recording that an approved change was carried out failed')
          }
        }
        const done = (await loadApproval(db, row.id)) ?? row
        const { ok: _ok, ...rest } = outcome.body
        return c.json({
          approval: await toView(db, done, { state: 'approved', reason: null, change }),
          ...(change.kind === 'share.add' || change.kind === 'share.update' ? rest : { result: rest }),
        })
      }

      // 3. 実行できなかった。確かめられない・回数の上限・人が触っている（文書）なら、待ちに戻す（実行していない）。
      //    断られたなら、無効。
      const transient = outcome.transient
      await batchAll(db, [
        approvalAuditStatement(
          db,
          {
            orgId: row.orgId,
            actor: actorOf(person),
            action: transient ? APPROVAL_AUDIT.reopen : APPROVAL_AUDIT.invalidate,
            approvalId: row.id,
            artifactId: row.artifactId,
            detail: { reason: transient ? 'retry' : (outcome.reason ?? 'refused'), status: outcome.status },
            now,
          },
          sql`EXISTS (SELECT 1 FROM "approvals" WHERE ${mine})`,
        ),
        db
          .update(a)
          .set(
            transient
              ? { status: 'pending', decidedBy: null, decidedAt: null, consumedAt: null }
              : { status: 'invalid', decidedBy: null, decidedAt: null, consumedAt: null },
          )
          .where(mine),
      ] as never)
      if (transient) {
        if (outcome.cause === 'busy') {
          // 人が今、そのブロックを触っている。承認は待ちのまま。少し待って、もう1度承認してもらう。
          const again = (await loadApproval(db, row.id)) ?? row
          return c.json(
            {
              ...apiError(
                'block_busy',
                'Someone is typing in a block that this change touches, so it was not made yet.',
                'Wait a few seconds, then approve again.',
              ),
              approval: await toView(db, again, await evaluate(db, again, deps.now())),
            },
            API_STATUS.conflict,
          )
        }
        const status = outcome.status === API_STATUS.tooMany ? API_STATUS.tooMany : API_STATUS.unavailable
        const body =
          typeof outcome.body.error === 'string' && typeof outcome.body.message === 'string'
            ? outcome.body
            : apiError('unavailable', 'The change could not be made right now.', 'Try again in a moment.')
        return c.json(body, status as 429 | 503)
      }
      const after = (await loadApproval(db, row.id)) ?? row
      return c.json(
        {
          ...apiError(
            'approval_invalid',
            'The change could not be made, so this request can no longer be used.',
            'Ask the agent to read the item again and send a new request.',
          ),
          cause: outcome.cause,
          approval: await toView(db, after, { state: 'invalid', reason: outcome.reason, change }),
        },
        API_STATUS.conflict,
      )
    }),
  )

  // -------------------------------------------------------------------------------------------
  // 断る
  // -------------------------------------------------------------------------------------------
  app.post(
    '/approvals/:id/reject',
    writeLimit,
    guarded(async (c) => {
      const body = await readJsonObject(c, { optional: true })
      onlyFields(body, [])
      const now = deps.now()
      const opened = await open(c, c.req.param('id') ?? '', now)
      if ('refused' in opened) return opened.refused
      const { row } = opened
      const db = c.get('db')
      const person = c.get('person')
      const ev = await evaluate(db, row, now)
      if (row.status !== 'pending' || ev.state === 'expired') return refuseUndecidable(c, row, ev)
      // 無効になった頼みも、断れる（断ったことが残る）。
      const a = approvalsTable
      const live = and(eq(a.id, row.id), eq(a.status, 'pending'))
      const results = await batchAll(db, [
        db
          .update(a)
          .set({ status: 'rejected', decidedBy: person.userId, decidedAt: now })
          .where(live)
          .returning({ id: a.id }),
        approvalAuditStatement(
          db,
          {
            orgId: row.orgId,
            actor: actorOf(person),
            action: APPROVAL_AUDIT.reject,
            approvalId: row.id,
            artifactId: row.artifactId,
            detail: { kind: ev.change?.kind ?? null },
            now,
          },
          sql`changes() = 1`,
        ),
      ] as never)
      if ((results[0] as unknown[]).length === 0) {
        const again = await loadApproval(db, row.id)
        if (!again) return notFound(c)
        return refuseUndecidable(c, again, await evaluate(db, again, deps.now()))
      }
      const done = (await loadApproval(db, row.id)) ?? row
      return c.json({ approval: await toView(db, done, { state: 'rejected', reason: null, change: ev.change }) })
    }),
  )

  return app
}

export const approvals = createApprovalRoutes({ now: () => Date.now(), shareRoutes: createShareRoutes() })
