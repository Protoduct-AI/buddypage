// 文書を読む・直す・作る中身（T2a-4。SPEC v05 3章 T2a-4、v04 6.1・7.1〜7.4）。MCP の道具（doc-read.ts、doc-edit.ts、
// doc-create.ts）と、同じことをする HTTP の経路（routes/docs.ts）が、両方ともここを呼ぶ（決まりを2つに書かない）。
//
// 確かめる順（どれも、部屋に頼む前に、本体で）:
//   1. 権限の判定（authz）。**券の範囲（API キー・OAuth の `artifacts:read`／`artifacts:write`）は、ここで見る。**
//      部屋の読む口と書く口は「その人が人として読める・書けるか」しか見ないので、先に確かめないと、読む範囲だけの
//      券でも書け、範囲の無い券でも読めてしまう（T2a-2 のレビューの指摘 3）。
//   2. 公開共有中か（書くときだけ）。**エージェントと API キーが、公開リンクで共有中の文書に書くときは、オーナーの承認を
//      頼む**（T2a-13。部屋で写しの上に当てて、触るブロックの前と後を作り、承認に保存する。実行は承認の経路）。
//      人（セッション）は、今までどおり書ける。
//      **判定の後に共有が変わっていたら、判定からやり直す**: エージェントの書き込みには、判定の時の `meta_rev` を添え、
//      部屋が書く直前に D1 から聞き直す（違えば 409 `sharing_changed` → ここで判定からやり直す。最大3回）。部屋の
//      照らし直しと保存の間の、ごく短いすき間は残る（分かっている動き）。
//   3. 種類（文書だけ）。
//   4. 部屋（読む口 `readRoom`、書く口 `/internal/edit`）。部屋は、その人の今の役割を自分で聞き直してから答える。
//      **段1の素の文字のままの文書は「まだ新しい形ではない」と断る**（行き先の形が切り替わる前の配置。T2a-5 が切り替える）。
//
// 答えは `ToolOutcome`（成功は data、断りは状態コードと `{ error, message, fix, … }`）。MCP は、成功を人の書いた
// 文字の枠に入れる（tool.ts。見えない字を取り除くのは、そこ。**見せるためだけの加工**）。HTTP は JSON のまま返す
// （人の画面とスクリプトの道なので、字は元のまま）。

import { API_STATUS, type ApiErrorBody, DOC_RULES, DOC_RULES_TARGET, type DocRulesVersion, apiError } from '@app/shared'
import {
  type DocNode,
  blockKind,
  fileBlocksOf,
  markdownLosses,
  markdownReadLosses,
  mentionedPeople,
  marker,
  mergeLosses,
  type ReadLoss,
  nodeId,
  readMarkdown,
  serializeMarkdown,
  unitKind,
} from '@app/editor'
import { and, eq, isNull } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import {
  type AccessDecision,
  type Principal,
  authorizeWith,
  collectFacts,
  decideArtifact,
  decideOrg,
} from '../../authz'
import { threadByIdStmt } from '../../db/comments'
import { HIDDEN_PERSON_LABEL, notifyMentions, opsMentionPeople, unknownMentions, viewersAmong } from '../../db/mentions'
import { actorOf } from '../../db/actor'
import { artifacts, attachments, folders, oauthGrants, users } from '../../db/schema'
import { attachmentIdOf, fileClassOf } from '../../lib/attachments'
import { readRoom } from '../../doc/read/room'
import { editRoom } from '../../doc/room-edit'
import { APPROVAL_PREVIEW_MAX_CHARS, type IdemBinding, requestContentApproval } from '../../routes/approvals'
import type { PreviewBlock } from '../../doc/ops/preview'
import { EDIT_LIMITS } from '../../doc/ops/engine'
import { InputError, parseTitle } from '../../lib/artifact-input'
import { artifactUrl } from '../../lib/artifact-list'
import { auditWhenStatement } from '../../lib/audit'
import { batchAll } from '../../lib/d1'
import {
  IDEMPOTENCY_REPLAY_HEADER,
  canonicalJson,
  idempotentCore,
  isIdempotencyKey,
  requestHashOf,
  requestMarkOf,
} from '../../lib/idempotency'
import { sha256Hex } from '../../db/hash'
import { defaultOrgIdIn, entryRecheck, insertArtifactStatement } from '../../routes/artifacts'
import { entryDecision } from '../../lib/projects'
import { checkLimits, limitProblem } from '../../lib/limits'
import type { Bindings, Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok, deniedEntry } from '../tool'

// ---------------------------------------------------------------------------------------------
// 決まりの数
// ---------------------------------------------------------------------------------------------

/** doc_read の1回で返す Markdown の既定と上限（文字）。ブロックの途中では切らない（1つ目のブロックは、超えても返す）。 */
export const READ_DEFAULT_CHARS = 50_000
export const READ_MAX_CHARS = 200_000
/** doc_read の1回で返すブロックの数の上限（ブロックごとに Markdown の往復を確かめるので、細かいブロックが多い文書で重くしない）。 */
export const READ_MAX_BLOCKS = 500
/** doc_edit・doc_create の上限（SPEC v04 6.1。仮）。部屋のエンジンと同じ数。 */
export const EDIT_MAX_OPS = EDIT_LIMITS.maxOps
export const EDIT_MAX_CHARS = EDIT_LIMITS.maxTotalChars
/**
 * 人が触っていると見る長さ（`block_busy`）。部屋の数字 `busyWindowMs` の既定（room.ts の `DEFAULT_TUNING`）と同じ値を、
 * 手引きに書くためだけに置く（room.ts を本体の MCP から読み込まないため。doc-tools.test.ts が、2つが同じかを見る）。
 */
export const BUSY_WINDOW_MS = 3000
/**
 * 流す書き込みが答えを待たせる最長（ミリ秒）。部屋の `streamStepMs`（40）×`streamMaxBatches`（60）の既定と同じ（説明文に
 * 書くためだけ。doc-tools.test.ts が、部屋の既定と同じかを見る）。
 */
export const STREAM_MAX_MS = 2400

/** 外から差し替えられるもの（テストは、行き先の形を新しい形にして試す）。 */
export interface DocServiceDeps {
  /** 部屋の行き先の形（段1の素の文字 1、エディター 2）。本体の既定は `DOC_RULES_TARGET`（T2a-5 が切り替える）。 */
  docRulesTarget: DocRulesVersion
}

export const DOC_SERVICE_DEPS: DocServiceDeps = { docRulesTarget: DOC_RULES_TARGET }

/** 1つの要求の中で使うもの。 */
export interface DocContext {
  db: DrizzleD1Database
  env: Pick<Bindings, 'ROOM' | 'WRITE_FREEZE'>
  /** 本体の URL（`PUBLIC_ORIGIN`）。 */
  origin: string
  now(): number
  /**
   * エージェントの置き場のプロジェクト（T6。mcp/tools/placement.ts が決める）。そこへ作るときは、共有のプロジェクトでも
   * 人の承認が要らない。無ければ null。
   */
  placementProjectId?: string | null
}

// ---------------------------------------------------------------------------------------------
// 断りの答え（サーバーの文だけ。人の書いた文字は入れない）
// ---------------------------------------------------------------------------------------------

/** 断る。本文には `{ error, message, fix }` のほかに、理由の並び（`problems` など）を足してよい。 */
const refuse = (status: number, body: ApiErrorBody | (ApiErrorBody & Record<string, unknown>)): ToolOutcome =>
  fail(status, body as ApiErrorBody)

export const NOT_A_DOCUMENT = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError('not_a_document', 'This item is a board, not a document.', 'Use the tools for boards instead.'),
  )

export const NOT_EDITOR_FORM = (): ToolOutcome =>
  refuse(
    API_STATUS.conflict,
    apiError(
      'not_editor_form',
      'This document is still in the stage 1 plain text form, so agents cannot read or edit it this way yet.',
      'Wait until the editor is switched on for this deployment. People can still open it in the app.',
    ),
  )

/** 判定の後に共有が変わり続けて、やり直しても判定が定まらなかった。 */
export const SHARING_CHANGING = (): ToolOutcome =>
  refuse(
    API_STATUS.conflict,
    apiError(
      'sharing_changed',
      'The sharing of this document kept changing while the request was being checked. Nothing was written.',
      'Wait a moment and send the request again.',
    ),
  )

/** 判定からやり直す回数（判定の後に共有が変わったとき）。 */
export const JUDGE_ATTEMPTS = 3

/** 承認を頼んだ（まだ何も書いていない）答えの文。 */
export const APPROVAL_REQUIRED_MESSAGE =
  'This document is shared through a public link, so the owner has to approve this change first. Nothing was ' +
  'written yet. Give "approvalUrl" to the person and ask them to open it and decide. After they approve, the ' +
  'change is made as it was shown to them; if a block it touches is changed before that, the approval stops ' +
  'working and you need to read the document again and send a new change. Check the result with doc_read.'

/** 前と後が大きすぎて、承認の画面に出せない。 */
const PREVIEW_TOO_LARGE = (chars: number): ToolOutcome =>
  refuse(
    API_STATUS.tooLarge,
    apiError(
      'approval_too_large',
      `This change is too large for the owner to check on the approval screen (${chars} characters before and ` +
        `after; up to ${APPROVAL_PREVIEW_MAX_CHARS}). Nothing was written and no approval was asked for.`,
      'Split the change into smaller requests.',
    ),
  )

const ROOM_UNAVAILABLE = (): ToolOutcome =>
  refuse(
    API_STATUS.unavailable,
    apiError('room_unavailable', 'The document could not be opened right now.', 'Try again in a moment.'),
  )

/** 公開共有中で、承認が要る判定か。 */
export const needsContentApproval = (decision: AccessDecision): boolean =>
  !decision.ok && decision.outcome === 'needs_approval' && decision.approval === 'public_content_change'

// ---------------------------------------------------------------------------------------------
// 部屋への頼み
// ---------------------------------------------------------------------------------------------

/** 部屋の読む口の失敗を、答えに直す。 */
function roomReadFailure(read: { status: number; error: string }): ToolOutcome {
  if (read.status === 404) return notFound()
  return ROOM_UNAVAILABLE()
}

/** 部屋の書く口の答えを、道具の答えに直す。 */
function fromRoomEdit(answer: { status: number; body: Record<string, unknown> | null }): ToolOutcome {
  const { status, body } = answer
  if (status === 200 && body?.ok === true) {
    const { ok: _ok, ...rest } = body
    return ok(rest)
  }
  if (status === 404) return notFound()
  if (!body || typeof body.error !== 'string' || typeof body.message !== 'string') return ROOM_UNAVAILABLE()
  const { ok: _ok, ...rest } = body
  return refuse(status, rest as ApiErrorBody & Record<string, unknown>)
}

/**
 * 書いた答えに、送った Markdown のうち、文書で使えない書き方（脚注、折りたたみ、HTML など）と、読むときに黙って変えた
 * もの（外の画像をリンクに、など）の種類と数を添える（SPEC v08 2d 章の B7。断らずに知らせる。空なら添えない）。
 * 一覧は get_guide にある。doc_read のブロックの `markdown_losses`（書き戻すと失うものの名前）とは別の、答えの上の階の項目。
 */
export const MARKDOWN_LOSSES_NOTE =
  'Some of the Markdown you sent is not supported by documents and was kept as plain text or left out ' +
  '("markdown_losses": kind and count). get_guide lists what is not supported and what to write instead.'

function withLosses(outcome: ToolOutcome, losses: ReadLoss[]): ToolOutcome {
  if (!outcome.ok || losses.length === 0) return outcome
  return ok({ ...(outcome.data as object), markdown_losses: losses, markdown_losses_note: MARKDOWN_LOSSES_NOTE })
}

/** doc_edit の操作の Markdown（replace_block・insert_after）を、操作をまたいで種類ごとに足し合わせる。 */
function opsLosses(ops: DocOp[]): ReadLoss[] {
  return mergeLosses(
    ops.map((op) =>
      (op.op === 'replace_block' || op.op === 'insert_after' || op.op === 'add_tab') && typeof op.markdown === 'string'
        ? markdownReadLosses(op.markdown)
        : [],
    ),
  )
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

export interface DocReadInput {
  id: string
  tab?: string | undefined
  /** 何番目のブロックから読むか（0 から）。前の答えの `next_start`。 */
  start?: number | undefined
  /** 1回で返す Markdown の目安（文字）。 */
  max_chars?: number | undefined
}

interface UnitEntry {
  id: string | null
  type: string
  text: string
}

interface BlockEntry {
  id: string | null
  type: string
  items?: UnitEntry[]
  /** Markdown で書いて読み戻すと失うもの（このブロックを replace_block で差し替えると消える）。 */
  markdown_losses?: string[]
}

/** 単位（リストの項目、表のセル）自身の文字（中の単位の文字は入れない。段落の間は改行）。 */
function ownText(node: DocNode): string {
  const parts: string[] = []
  const walk = (n: DocNode, top: boolean): void => {
    if (!top && unitKind(n.type)) return
    if (typeof n.text === 'string') parts.push(n.text)
    else if (n.type === 'hardBreak') parts.push('\n')
    const children = n.content ?? []
    children.forEach((c, i) => {
      if (i > 0 && c.type === 'paragraph' && children[i - 1]?.type === 'paragraph') parts.push('\n')
      walk(c, false)
    })
  }
  walk(node, true)
  return parts.join('')
}

/** 1つのブロックの中の単位を、出てくる順に。重なった ID は、後のものを「ID なし」にする（指せない）。 */
function unitsOf(node: DocNode, seen: Set<string>): UnitEntry[] {
  const out: UnitEntry[] = []
  const walk = (n: DocNode): void => {
    for (const child of n.content ?? []) {
      const kind = unitKind(child.type)
      if (kind) {
        let id = nodeId(child)
        if (id !== null && seen.has(id)) id = null
        if (id !== null) seen.add(id)
        out.push({ id, type: kind, text: ownText(child) })
      }
      walk(child)
    }
  }
  walk(node)
  return out
}

/** 行の頭の「<!-- b:」（空白・引用の印・リストの字下げのあと）。 */
const MARKER_LIKE_LINE = /^([ \t>]*)<!--(?=\s*b:)/gm

/**
 * ブロックの Markdown（ID の印つき）。人が本文に書いた「<!-- b:… -->」に見える行は、印として読まれないように、頭に `\`
 * を足して逃がす。ふつうの文字の `<` は、書き手がもう逃がしているので、当たるのはコードブロックの中の行だけ
 * （囲いの中は Markdown では逃がせない）。逃がした行があるブロックは、`replace_block` で書き戻すと `\` が入るので、
 * `markdown_losses` に `marker_like_line` を出す（replace_text を使ってもらう）。
 */
function blockMarkdown(
  id: string | null,
  node: DocNode,
  personLabel?: (id: string) => string,
): { md: string; escaped: boolean } {
  const plain = serializeMarkdown([node], personLabel ? { personLabel } : {})
  const md = plain.replace(MARKER_LIKE_LINE, '$1\\<!--')
  return { md: id ? `${marker(id)}\n${md}` : md, escaped: md !== plain }
}

export async function readDoc(ctx: DocContext, person: Person, input: DocReadInput): Promise<ToolOutcome> {
  const now = ctx.now()
  const { decision, extras } = await authorizeWith(
    ctx.db,
    person,
    input.id,
    'artifact.read',
    now,
    ctx.db
      .select({ kind: artifacts.kind, title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  // 券の範囲（`artifacts:read`）は、この判定の中で見る。部屋には、まだ何も頼んでいない。
  if (!decision.ok) return denied(decision)
  const row = extras[0][0]
  if (!row || decision.role === null) return notFound()
  if (row.kind !== 'doc') return NOT_A_DOCUMENT()

  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'doc' })
  if (!read.ok) return roomReadFailure(read)
  if (read.form !== 'editor' || !read.tabs) return NOT_EDITOR_FORM()

  const tabs = read.tabs
  const tab = input.tab === undefined ? tabs[0] : tabs.find((t) => t.id === input.tab)
  if (!tab) {
    return refuse(
      API_STATUS.notFound,
      apiError('tab_not_found', 'This document has no tab with that id.', 'Leave "tab" out, or use an id from "tabs".'),
    )
  }
  const start = input.start ?? 0
  const budget = Math.min(input.max_chars ?? READ_DEFAULT_CHARS, READ_MAX_CHARS)
  // メンション（T2b-7）の名前: 今その文書を見られる人だけ。ほかは `(hidden)`（名前を出さない）。
  const mentioned = mentionedPeople(tab.nodes as DocNode[])
  const names = mentioned.length ? await viewersAmong(ctx.db, input.id, mentioned, 'body', now) : new Map()
  const personLabel = (pid: string) => (names.has(pid) ? (names.get(pid) ?? 'person') : HIDDEN_PERSON_LABEL)
  const seen = new Set<string>()
  // 前のページのブロックの ID も「見た」に入れる（重なりの見分けを、ページによらず同じにする）。
  for (const node of tab.nodes.slice(0, start)) {
    const id = nodeId(node)
    if (id !== null) seen.add(id)
    unitsOf(node, seen)
  }
  const parts: string[] = []
  const blocks: BlockEntry[] = []
  let used = 0
  let index = start
  for (; index < tab.nodes.length; index++) {
    const node = tab.nodes[index] as DocNode
    let id = nodeId(node)
    if (id !== null && seen.has(id)) id = null
    if (blocks.length >= READ_MAX_BLOCKS) break
    const { md, escaped } = blockMarkdown(id, node, personLabel)
    if (parts.length > 0 && used + md.length > budget) break
    if (id !== null) seen.add(id)
    parts.push(md)
    used += md.length + 2
    const entry: BlockEntry = { id, type: blockKind(node) ?? node.type }
    const items = unitsOf(node, seen)
    if (items.length) entry.items = items
    const losses: string[] = markdownLosses(node)
    if (escaped) losses.push('marker_like_line')
    if (losses.length) entry.markdown_losses = losses
    blocks.push(entry)
  }
  const files = await filesIn(ctx.db, input.id, tab.nodes.slice(start, index) as DocNode[])
  return ok({
    id: input.id,
    title: row.title,
    role: decision.role,
    version: read.rev,
    tab: { id: tab.id, title: tab.title },
    tabs: tabs.map((t) => ({ id: t.id, title: t.title, blocks: t.nodes.length })),
    start,
    next_start: index < tab.nodes.length ? index : null,
    total_blocks: tab.nodes.length,
    markdown: parts.length ? `${parts.join('\n\n')}\n` : '',
    blocks,
    ...(files.length ? { files } : {}),
    ...(read.skipped ? { skipped_blocks: read.skipped } : {}),
    // 部屋が編集を止めている（壊れた記録の修復待ちなど）。doc_edit は断られる。
    ...(read.frozen ? { editing_paused: true } : {}),
  })
}

/** `doc_read` の `files` の1つ（TD-6。SPEC_files_v02 の 7.2）。中身は返さない。 */
export interface DocFileEntry {
  id: string
  /** ブロックの表示名（無ければ、上げた時の名前。画像の行なら null）。 */
  name: string | null
  mediaType?: string
  sizeBytes?: number
  /** この文書に、その ID の添付が無い（人には何も見えない）。 */
  missing?: true
}

/**
 * 読んだ部分のファイルのブロック（文書の順。同じ添付は1つ）に、サーバーの値（種類・大きさ・名前）を足す。
 * 種類と大きさは節に入れない決まり（SPEC_files 5.4）なので、この文書の下書きの添付の行から読む。
 */
async function filesIn(db: DrizzleD1Database, artifactId: string, nodes: DocNode[]): Promise<DocFileEntry[]> {
  const blocks = fileBlocksOf(nodes)
  if (blocks.length === 0) return []
  const rows = await db
    .select({
      contentHash: attachments.contentHash,
      mediaType: attachments.mediaType,
      sizeBytes: attachments.sizeBytes,
      fileName: attachments.fileName,
    })
    .from(attachments)
    .where(and(eq(attachments.artifactId, artifactId), isNull(attachments.versionNo)))
  const byId = new Map(rows.map((r) => [attachmentIdOf(r.contentHash), r]))
  return blocks.map((b) => {
    const r = byId.get(b.attachment)
    if (!r) return { id: b.attachment, name: b.name, missing: true }
    // 画像の名前は出さない決まり（上げた時の名前を、画像には返さない）。
    const stored = fileClassOf(r.mediaType) === 'image' ? null : r.fileName
    return { id: b.attachment, name: b.name ?? stored, mediaType: r.mediaType, sizeBytes: r.sizeBytes }
  })
}

// ---------------------------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------------------------

export type DocOp =
  | { op: 'replace_block'; id: string; markdown: string }
  | { op: 'insert_after'; after: string | null; markdown: string }
  | { op: 'delete_block'; id: string }
  | { op: 'move_block'; id: string; after: string | null }
  | { op: 'replace_text'; id: string; find: string; replace: string; occurrence?: number | undefined }
  | { op: 'add_tab'; title: string; after?: string | null | undefined; markdown?: string | undefined }
  | { op: 'rename_tab'; tab: string; title: string }
  | { op: 'move_tab'; tab: string; after: string | null }
  | { op: 'delete_tab'; tab: string }

export interface DocEditInput {
  id: string
  base_version: number
  tab?: string | undefined
  ops: DocOp[]
  /** 少しずつ流して、人の画面に書かれていくのを見せる（既定: する）。 */
  stream?: boolean | undefined
  /** 冪等キー（任意。同じキーの2回目は、書かずに1回目の結果を返す）。 */
  idempotency_key?: string | undefined
  /**
   * 「エージェントに送る」のスレッド（T2a-9）。添えると、このスレッドを送った人（頼んだ人）の今の権限とも重ねて
   * 確かめる（SPEC v04 7.4）。エージェントだけが添えられる。
   */
  thread_id?: string | undefined
}

// ---------------------------------------------------------------------------------------------
// 送られたスレッドのための書き込み（T2a-9。SPEC v05 3章 T2a-9、v04 7.4）
// ---------------------------------------------------------------------------------------------

const THREAD_FOR_AGENTS = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError('invalid', '"thread_id" is only for agents answering a thread sent to them.', 'Leave "thread_id" out.'),
  )

/**
 * タブを消す・並べ替えるのは、画面でログインした人だけ（T2b-9。道具の決めと揃える。コードレビュー1往復めの3）。
 * API キー・OAuth のエージェントは、足す・名前を変えるだけ。
 */
const TAB_OPS_FOR_PEOPLE = (): ToolOutcome =>
  refuse(
    API_STATUS.forbidden,
    apiError(
      'session_required',
      'Deleting and reordering tabs is left to people in the app. Nothing was written.',
      'Ask the person to do it in the document, or use add_tab and rename_tab only.',
    ),
  )

/** スレッドが無い、この文書のものでない、または、呼んだ人がコメントを見られない（どれも同じ答え）。 */
const THREAD_NOT_FOUND = (): ToolOutcome =>
  refuse(
    API_STATUS.notFound,
    apiError(
      'thread_not_found',
      'This document has no comment thread with that id that you can see.',
      'Use a thread id from list_comments for this document.',
    ),
  )

const THREAD_NOT_SENT = (): ToolOutcome =>
  refuse(
    API_STATUS.forbidden,
    apiError(
      'thread_not_sent_to_agent',
      'This thread is not sent to agents (or the person took it back). Nothing was written.',
      'Ask a person to send the thread to agents.',
    ),
  )

/** 送った人が、今は本文を直せない（閲覧・コメントの役割、外された、など）。 */
export const REQUESTER_CANNOT_EDIT = (): ToolOutcome =>
  refuse(
    API_STATUS.forbidden,
    apiError(
      'requester_cannot_edit',
      'The person who sent this thread cannot edit this document, so an agent cannot change it for them. Nothing was written.',
      'Answer in the thread with reply_comment instead (for example, suggest the change in words), or ask a person who can edit to send the thread.',
    ),
  )

/**
 * 送られたスレッドの確かめ（書くたびに。判定からやり直すときも、もう1度）。通れば、送った人の ID。
 * 1. スレッドがこの文書のもので、呼んだエージェントがコメントを見られる（見られなければ、無いのと同じ答え）。
 * 2. 今も送ってある。
 * 3. 送った人が、今この文書の本文を直せる（人としての判定。公開共有中でも人には承認が要らないので、通る。承認の要否は、
 *    エージェントの判定で決まる）。
 */
export async function requesterForEdit(
  ctx: DocContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  artifactId: string,
  threadId: string,
  now: number,
): Promise<{ ok: true; requesterId: string } | { ok: false; outcome: ToolOutcome }> {
  const [thread] = await threadByIdStmt(ctx.db, threadId)
  const requester: Principal | null =
    thread && thread.sentToAgentAt !== null && thread.sentToAgentBy !== null
      ? { via: 'session', userId: thread.sentToAgentBy }
      : null
  const { facts } = await collectFacts(ctx.db, {
    principals: requester ? [person, requester] : [person],
    artifactIds: [artifactId],
  })
  const canSee = decideArtifact(facts, person, artifactId, 'comment.read', now)
  if (!canSee.ok && canSee.outcome === 'deny' && canSee.status === API_STATUS.unauthorized)
    return { ok: false, outcome: denied(canSee) }
  if (!thread || thread.artifactId !== artifactId || !canSee.ok) return { ok: false, outcome: THREAD_NOT_FOUND() }
  if (requester === null) return { ok: false, outcome: THREAD_NOT_SENT() }
  if (!decideArtifact(facts, requester, artifactId, 'content.edit', now).ok) {
    return { ok: false, outcome: REQUESTER_CANNOT_EDIT() }
  }
  return { ok: true, requesterId: requester.userId }
}

// ---------------------------------------------------------------------------------------------
// 冪等キー（T2a-4 の追加の直し。SPEC v05 の T2a-4 の行、v04 6.1）
// ---------------------------------------------------------------------------------------------

const BAD_KEY = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'invalid_idempotency_key',
      'The idempotency key is not valid.',
      'Use 1 to 255 printable ASCII characters, for example a UUID.',
    ),
  )

/**
 * 部屋に置く冪等の印（`mark`）と、中身のハッシュ（`hash`）。印は、だれの・どの道のどの鍵の・どの操作（文書の ID を含む）
 * の・どのキーか、から作る（中身は入れない。同じキーで中身が違う2回目を、部屋が 422 で断れるように）。キーそのものは
 * 部屋に渡さない。
 */
async function roomMark(person: Person, operation: string, key: string, payload: unknown) {
  const mark = await requestMarkOf(person.userId, await requestHashOf(person, operation, null), key)
  const hash = await sha256Hex(canonicalJson(payload))
  return { mark, hash }
}

/** 依頼の大きさ（部屋に頼む前に断る。部屋のエンジンも同じ数で確かめる）。 */
function sizeProblem(ops: readonly DocOp[]): ToolOutcome | null {
  if (ops.length === 0 || ops.length > EDIT_MAX_OPS) {
    return refuse(
      ops.length === 0 ? API_STATUS.unprocessable : API_STATUS.tooLarge,
      apiError(
        ops.length === 0 ? 'invalid' : 'too_large',
        `"ops" must have 1 to ${EDIT_MAX_OPS} operations. Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  let total = 0
  for (const op of ops as unknown as Record<string, unknown>[]) {
    for (const key of ['markdown', 'find', 'replace', 'title']) {
      const v = op[key]
      if (typeof v === 'string') total += v.length
    }
  }
  if (total > EDIT_MAX_CHARS) {
    return refuse(
      API_STATUS.tooLarge,
      apiError(
        'too_large',
        `One request may carry up to ${EDIT_MAX_CHARS} characters (this one has ${total}). Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  return null
}

/**
 * カーソルに出すエージェントの名前。部屋が整えて短くし、画面は「（エージェント）」の印を付けて出す。
 * - OAuth: クライアントの名前（つなぐ側が名乗った公の名前。その文書を見られる人の全員に出してよい。SPEC v05 5章）。
 * - API キー: **鍵の名前は出さない**（鍵の持ち主が自由に付ける名前で、ゲストに見せない決まり。カーソルは接続ごとに
 *   同じ中身を全員に配るので、受け取る人ごとに出し分けず、だれに対しても出さない）。代わりに頼んだ人の名前。
 */
export function agentNameStatement(db: DrizzleD1Database, person: Person) {
  if (person.via === 'oauth') {
    return db
      .select({ name: oauthGrants.clientName })
      .from(oauthGrants)
      .where(eq(oauthGrants.id, person.credentialId))
      .limit(1)
  }
  return db.select({ name: users.name }).from(users).where(eq(users.id, person.userId)).limit(1)
}

export async function editDoc(ctx: DocContext, person: Person, input: DocEditInput): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  if (input.thread_id !== undefined && person.via === 'session') return THREAD_FOR_AGENTS()
  if (person.via !== 'session' && input.ops.some((op) => op.op === 'delete_tab' || op.op === 'move_tab'))
    return TAB_OPS_FOR_PEOPLE()
  const tooBig = sizeProblem(input.ops)
  if (tooBig) return tooBig
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `doc_edit ${input.id}`, input.idempotency_key, {
          base_version: input.base_version,
          tab: input.tab ?? null,
          ops: input.ops,
          ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
        })
  return withLosses(
    await writeWithJudgment(ctx, person, input, idem, { threadId: input.thread_id }),
    opsLosses(input.ops),
  )
}

const MENTION_NOT_ALLOWED_ON_CREATE = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'mention_not_allowed',
      'A new document is seen only by you, so it cannot mention other people yet. Nothing was created.',
      'Create it without mentions, share it, then add the mentions with doc_edit (ids from find_people).',
    ),
  )

const MENTION_NOT_ALLOWED = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'mention_not_allowed',
      'You can only mention people who can see this document. Nothing was written.',
      'Use ids from find_people (for this document). Mentioning someone does not share the document with them.',
    ),
  )

/**
 * 書く Markdown の中のメンション（T2b-7）の確かめ。**その文書を今見られない人の ID は断る**（共有は広げない）。前から
 * 文書にあったメンション（共有を外された人のチップ）は、書き直しで残してよい（新しく足すのではないため）。
 * 通れば、新しく足す人の ID（書いた後に知らせる）。
 */
async function mentionCheck(
  ctx: DocContext,
  person: Person,
  artifactId: string,
  ops: readonly DocOp[],
  now: number,
): Promise<{ ok: true; added: string[] } | { ok: false; outcome: ToolOutcome }> {
  const people = opsMentionPeople(ops as never)
  if (people.length === 0) return { ok: true, added: [] }
  const read = await readRoom(ctx.env, artifactId, { userId: person.userId, kind: 'doc' })
  if (!read.ok) return { ok: false, outcome: roomReadFailure(read) }
  const keep = mentionedPeople((read.tabs ?? []).flatMap((t) => t.nodes))
  const bad = await unknownMentions(ctx.db, { artifactId, people, place: 'body', now, keep })
  if (bad.length > 0) return { ok: false, outcome: MENTION_NOT_ALLOWED() }
  const kept = new Set(keep)
  return { ok: true, added: people.filter((p) => !kept.has(p)) }
}

/** 書けた後のメンションの知らせ（失敗しても、書いたことは取り消さない）。 */
async function noticeBodyMentions(
  ctx: DocContext,
  person: Person,
  artifactId: string,
  added: string[],
  onBehalfOf: string | undefined,
): Promise<void> {
  if (added.length === 0) return
  try {
    await notifyMentions(ctx.db, {
      artifactId,
      actor: actorOf(person, onBehalfOf),
      people: added,
      place: 'body',
      now: ctx.now(),
    })
  } catch (err) {
    console.warn('mention notice failed', String(err).slice(0, 120))
  }
}

/**
 * 判定 → 書く（または承認を頼む）を、判定の後に共有が変わっていたら判定からやり直す形で行う（T2a-13）。
 * doc_edit と、doc_create の中身の書き込みが使う。`idem` は部屋に置く冪等の印（無ければ null）。
 */
async function writeWithJudgment(
  ctx: DocContext,
  person: Person,
  input: { id: string; base_version: number; tab?: string | undefined; ops: DocOp[]; stream?: boolean | undefined },
  idem: IdemBinding | null,
  options: { streamDefault?: boolean; threadId?: string | undefined } = {},
): Promise<ToolOutcome> {
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    const now = ctx.now()
    // 送られたスレッドの依頼なら、送った人の今の権限とも重ねる（T2a-9。判定からやり直すたびに、もう1度）。
    let onBehalfOf: string | undefined
    if (options.threadId !== undefined && person.via !== 'session') {
      const checked = await requesterForEdit(ctx, person, input.id, options.threadId, now)
      if (!checked.ok) return checked.outcome
      onBehalfOf = checked.requesterId
    }
    const { decision, extras } = await authorizeWith(
      ctx.db,
      person,
      input.id,
      'content.edit',
      now,
      ctx.db
        .select({ kind: artifacts.kind, metaRev: artifacts.metaRev, orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, input.id))
        .limit(1),
      agentNameStatement(ctx.db, person),
    )
    // 券の範囲（`artifacts:write`）と、役割（編集以上）と、公開共有中かは、この判定の中で見る。部屋にはまだ頼んでいない。
    const asks = needsContentApproval(decision)
    if (!decision.ok && !asks) return denied(decision as Exclude<AccessDecision, { ok: true }>)
    const row = extras[0][0]
    if (!row) return notFound()
    if (row.kind !== 'doc') return NOT_A_DOCUMENT()
    // メンション（T2b-7）: 見られない人の ID は、部屋に頼む前に断る（承認を頼む前にも）。
    const mentions = await mentionCheck(ctx, person, input.id, input.ops, now)
    if (!mentions.ok) return mentions.outcome
    const name = person.via === 'session' ? null : (extras[1][0]?.name ?? null)
    const request = {
      base_version: input.base_version,
      ...(input.tab !== undefined ? { tab: input.tab } : {}),
      ops: input.ops,
      stream: input.stream ?? options.streamDefault ?? true,
      ...(name ? { agent: { name } } : {}),
      ...(idem ? { idem } : {}),
    }
    if (asks) {
      if (person.via === 'session') return denied(decision as Exclude<AccessDecision, { ok: true }>)
      const asked = await askForEdit(ctx, person, input.id, row, request, idem, onBehalfOf)
      if (asked === 'retry') continue
      return asked
    }
    // 人（セッション）は承認が要らないので、照らし直さない。エージェントは、判定の時の番号を添える。
    const answer = await editRoom(ctx.env, input.id, person, {
      ...request,
      ...(person.via === 'session' ? {} : { expect_meta_rev: row.metaRev }),
    })
    if (answer.status === 409 && answer.body?.error === 'sharing_changed') continue
    const outcome = fromRoomEdit(answer)
    // 同じキーの送り直しの答えでは、もう知らせてある（同じ文書の読んでいない知らせは、どのみち1つにまとまる）。
    if (outcome.ok && (outcome.data as { replayed?: unknown }).replayed !== true)
      await noticeBodyMentions(ctx, person, input.id, mentions.added, onBehalfOf)
    return outcome
  }
  return SHARING_CHANGING()
}

/**
 * 公開共有中の文書への、エージェントの書き込み: 部屋で写しの上に当てて（書かない）、触るブロックの前と後を作り、
 * 承認を頼む。同じ冪等キーの1回目がもう済んでいれば、その結果を返す（承認は作らない）。
 * 判定の後に `meta_rev` が変わっていたら `'retry'`（呼ぶ側が判定からやり直す）。
 */
async function askForEdit(
  ctx: DocContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { metaRev: number; orgId: string },
  request: { base_version: number; tab?: string; ops: DocOp[]; stream: boolean; idem?: IdemBinding },
  idem: IdemBinding | null,
  onBehalfOf?: string,
): Promise<ToolOutcome | 'retry'> {
  const preview = await editRoom(ctx.env, id, person, { ...request, preview: true })
  const body = preview.body
  if (!(preview.status === 200 && body?.ok === true)) return fromRoomEdit(preview)
  // 同じキーの1回目（承認なしで書けた時か、承認の実行）の結果。何も書かずに、それを返す。
  if (body.preview !== true) return fromRoomEdit(preview)
  const chars = typeof body.chars === 'number' ? body.chars : 0
  if (chars > APPROVAL_PREVIEW_MAX_CHARS) return PREVIEW_TOO_LARGE(chars)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: {
      kind: 'doc.edit',
      tab: String(body.tab),
      baseVersion: request.base_version,
      ops: request.ops as unknown as Record<string, unknown>[],
      stream: request.stream,
      idem,
      blockRevs: (body.block_revs ?? {}) as Record<string, number>,
      preview: (body.blocks ?? []) as PreviewBlock[],
    },
    origin: ctx.origin,
    now: ctx.now(),
  })
  if (!asked.ok) {
    if (asked.status === API_STATUS.conflict && asked.body.error === 'meta_rev_conflict') return 'retry'
    if (asked.status === API_STATUS.notFound) return notFound()
    return fail(asked.status, asked.body)
  }
  return ok({
    status: 'approval_required',
    message: APPROVAL_REQUIRED_MESSAGE,
    approvalId: asked.approvalId,
    approvalUrl: asked.url,
    expiresAt: asked.expiresAt,
    approvalState: asked.state,
    version: body.version,
    results: body.results,
  })
}

// ---------------------------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------------------------

export interface DocCreateInput {
  title?: string | undefined
  /** 中身（Markdown）。無ければ、空の段落1つの文書。 */
  markdown?: string | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  /** 中身を少しずつ流す（既定: しない。新しい文書は、まだだれも開いていないため）。 */
  stream?: boolean | undefined
  /** 冪等キー（任意）。文書の行は D1 の冪等の部品で、中身は同じキーの部屋の印で守る。 */
  idempotency_key?: string | undefined
}

/** 作った文書に中身を入れられなかった（文書は残る。作り直さずに doc_edit で入れてもらう）。 */
function fillFailed(outcome: Extract<ToolOutcome, { ok: false }>, made: { id: string; url: string }): ToolOutcome {
  return fail(outcome.status, {
    ...outcome.body,
    message: `The document was created, but its content was not written: ${outcome.body.message}`,
    fix:
      `Do not create it again. Read it with doc_read (id "${made.id}") and write the content with doc_edit. ` +
      (outcome.body.fix ?? ''),
    created: made,
  } as ApiErrorBody)
}

export async function createDoc(
  ctx: DocContext,
  person: Person,
  input: DocCreateInput,
  deps: DocServiceDeps = DOC_SERVICE_DEPS,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  // 行き先の形が切り替わる前は、作っても段1の素の文字の文書になり、中身を入れられない。作る前に断る。
  if (deps.docRulesTarget !== DOC_RULES.editor) return NOT_EDITOR_FORM()
  const markdown = input.markdown ?? ''
  if (markdown.length > EDIT_MAX_CHARS) {
    return refuse(
      API_STATUS.tooLarge,
      apiError(
        'too_large',
        `"markdown" may have up to ${EDIT_MAX_CHARS} characters. Nothing was created.`,
        'Create it with the first part, then add the rest with doc_edit (insert_after).',
      ),
    )
  }
  // 中身を先に確かめる（危ないリンクなどで、空の文書だけが残らないように）。部屋も、入れるときにもう1度確かめる。
  if (markdown.trim() !== '') {
    const parsed = readMarkdown(markdown)
    if (parsed.problems.length > 0) {
      return refuse(API_STATUS.unprocessable, {
        ...apiError(
          'invalid',
          'Some of the content is outside the document rules (for example a link that is not http, https, mailto or #…). Nothing was created.',
          'Remove the parts named in problems and send it again.',
        ),
        problems: parsed.problems.slice(0, 20).map((p) => ({ reason: p.reason, detail: p.detail })),
      })
    }
  }
  // メンション（T2b-7）: 新しい文書を見られるのは作った人だけ（共有はまだ無い）。ほかの人のメンションは、作る前に断る
  // （文書だけが残らないように）。メンションで共有は広げない。
  if (markdown.includes('person:')) {
    const others = mentionedPeople(readMarkdown(markdown).nodes).filter((pid) => pid !== person.userId)
    if (others.length > 0) return MENTION_NOT_ALLOWED_ON_CREATE()
  }
  let title: string
  let orgId: string
  const folderId = input.folderId ?? null
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
    orgId = input.orgId ?? (await defaultOrgIdIn(ctx.db, person))
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  const now = ctx.now()
  // 権限の判定（組織の「作る」。券の範囲 `artifacts:write` もここで見る）と、フォルダの確かめを、同じ1回で読む。
  const { facts, extras } = await collectFacts(
    ctx.db,
    { principals: [person], orgIds: [orgId], folderIds: folderId === null ? [] : [folderId] },
    ctx.db
      .select({ id: folders.id, orgId: folders.orgId })
      .from(folders)
      .where(eq(folders.id, folderId ?? ''))
      .limit(1),
  )
  const decision = decideOrg(facts, person, orgId, 'artifact.create', now)
  if (!decision.ok) return denied(decision as Exclude<AccessDecision, { ok: true }>)
  const folderMissing = () =>
    refuse(
      API_STATUS.unprocessable,
      apiError(
        'folder_not_found',
        'That folder does not exist in this organization.',
        'Choose a folder from the list.',
      ),
    )
  if (folderId !== null && extras[0][0]?.orgId !== orgId) return folderMissing()
  // 共有のプロジェクトの中に作るなら、そのプロジェクトの決まり（SPEC_projects 5.3、7章。道具からは人の承認が要る）。
  const entry = entryDecision(facts, person, folderId, null, now, ctx.placementProjectId ?? null)
  if (entry && !entry.decision.ok) return deniedEntry(entry.decision, folderMissing)

  // 文書の行（と監査の行）。冪等キーがあれば、D1 の冪等の部品で守る（同じキーの2回目は、作らずに1回目の行を返す。
  // 中身が違えば 422、処理中は 409）。中身（部屋）は、下で同じキーの部屋の印で守る。
  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'doc' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    { operation: 'POST /api/docs', payload: { title, markdown, orgId, folderId } },
    async (idem) => {
      const id = crypto.randomUUID()
      const answer = { id, url: artifactUrl(ctx.origin, 'doc', id), title }
      const guard = idem.guard()
      const results = await batchAll(ctx.db, [
        ...guard,
        insertArtifactStatement(ctx.db, {
          id,
          orgId,
          ownerId: person.userId,
          kind: 'doc',
          title,
          folderId,
          createdAt: now,
          updatedAt: now,
          createdBy: actorOf(person),
          limits: allowance.limits,
          folderShape: entry?.shape ?? null,
        }),
        auditWhenStatement(
          ctx.db,
          {
            orgId,
            actor: actorOf(person),
            action: 'artifact.create',
            targetType: 'artifact',
            targetId: id,
            artifactId: id,
            detail: { kind: 'doc' },
            now,
          },
          artifacts,
          eq(artifacts.id, id),
        ),
        ...idem.commit(201, answer, { artifactId: id, action: 'artifact.read' }, true),
      ])
      if ((results[guard.length] as { id: string }[]).length === 0) {
        // 同時に作った分で、上限に当たった（TC-4）。
        const hit = await limitProblem(ctx.db, orgId, allowance.limits, { artifact: 'doc' })
        if (hit) return refuse(API_STATUS.forbidden, hit)
        // 判定と作る間に、所属を外れた・フォルダが消えた。
        const again = await entryRecheck(ctx.db, person, folderId, null, ctx.placementProjectId ?? null)
        if (again) return deniedEntry(again, folderMissing)
        return folderId !== null ? folderMissing() : notFound()
      }
      return ok(answer)
    },
    {
      statusOf: (o) => (o.ok ? 201 : o.status),
      reply: (status, body, headers) =>
        status >= 200 && status < 300
          ? ok({ ...(body as object), replayed: headers?.[IDEMPOTENCY_REPLAY_HEADER] === 'true' })
          : fail(status, body as ApiErrorBody),
    },
  )
  if (!created.ok) return created
  const row = created.data as { id: string; url: string; title: string; replayed?: boolean }
  const id = row.id
  const made = { id, url: row.url }
  const replayedRow = row.replayed === true

  // 部屋を開く（新しい文書は、部屋が新しい形の空の段落1つで始める）。その段落を、中身に差し替える。
  const read = await readRoom(ctx.env, id, { userId: person.userId, kind: 'doc' })
  if (!read.ok) {
    const failed = roomReadFailure(read)
    return failed.ok ? failed : fillFailed(failed, made)
  }
  if (read.form !== 'editor' || !read.tabs?.[0]) return fillFailed(NOT_EDITOR_FORM() as never, made)
  const tab = read.tabs[0]
  const base = {
    ...made,
    title: row.title,
    version: read.rev,
    tab: { id: tab.id, title: tab.title },
    ...(replayedRow ? { replayed: true } : {}),
  }
  if (markdown.trim() === '') return ok({ ...base, blocks: tab.nodes.map((n) => nodeId(n)) })
  const first = nodeId(tab.nodes[0] as DocNode)
  const op: DocOp = first ? { op: 'replace_block', id: first, markdown } : { op: 'insert_after', after: null, markdown }
  // 中身の書き込みも、doc_edit と同じ判定（content.edit。公開共有中は承認）を通す（T2a-13）。作ったばかりの文書は
  // ふつう公開共有ではないが、同じキーの送り直しの間に、オーナーが公開リンクを作っていることがある。
  // 中身は、同じキーの部屋の印で守る（1回目が保存の後・答えの前に落ちても、2回目は入れ直さずに1回目の結果を返す）。
  // 中身のハッシュは Markdown だけ（2回目では最初の段落の ID や改訂番号が変わっていてもよい）。
  const idem = key === undefined ? null : await roomMark(person, `doc_create ${id}`, key, { markdown })
  const answer = await writeWithJudgment(
    ctx,
    person,
    { id, base_version: read.rev, tab: tab.id, ops: [op], stream: input.stream },
    idem,
    { streamDefault: false },
  )
  if (!answer.ok) return fillFailed(answer, made)
  const losses = markdownReadLosses(markdown)
  if ((answer.data as { status?: unknown }).status === 'approval_required') {
    const asked = answer.data as Record<string, unknown>
    return withLosses(
      ok({
        ...base,
        status: 'approval_required',
        message:
          "The document was created, but it is shared through a public link, so its content waits for the owner's " +
          `approval. Do not create it again. ${APPROVAL_REQUIRED_MESSAGE}`,
        approvalId: asked.approvalId,
        approvalUrl: asked.approvalUrl,
        expiresAt: asked.expiresAt,
        approvalState: asked.approvalState,
      }),
      losses,
    )
  }
  const data = answer.data as { version: number; results?: { changed?: string[]; created?: string[] }[] }
  const result = data.results?.[0]
  return withLosses(
    ok({
      ...base,
      version: data.version,
      blocks: [...(result?.changed ?? []), ...(result?.created ?? [])],
      ...(replayedRow || (data as { replayed?: boolean }).replayed ? { replayed: true } : {}),
    }),
    losses,
  )
}
