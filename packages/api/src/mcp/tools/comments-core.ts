// コメントの道具の中身（T2a-9。SPEC v05 3章 T2a-9、v04 7.1・7.2・7.4）。`list_comments`（list-comments.ts）と
// `reply_comment`（reply-comment.ts）が使う。
//
// 決まり:
// - **書き込み（返信・解決）は、コメントの経路（routes/comments.ts）の同じ書き込みを、呼んだエージェントとして通す**
//   （`callCommentRoute`。共有の道具の `callShareRoute` と同じ形）。門・書く時点の条件・冪等キー・頻度の制限・部屋への
//   合図・送った人の権限との重ね合わせ（3つの重なる範囲）が、画面と API キーの道と同じに動く。決まりを2つに書かない。
// - 読む（`list_comments`）は、ここで読む。権限は authz の判定（`comment.read`）。送られたスレッドごとに、エージェントが
//   今できること（`you_can`）を、3つの重なる範囲で計算して添える（書くときにも、経路と doc_edit が、もう1度確かめる。
//   ここの答えは手がかりで、守りではない）。
// - 人が書いた文字（本文、名前、写し）は、道具の答えの枠（tool.ts の `framed`）に入る。指示に見える文も、データ。
// - エージェントの名前は SPEC v05 5章の決まり（OAuth のクライアントの名前は、だれにでも。API キーの名前は、呼んだ鍵を
//   出した人が、その組織のメンバー以上のときだけ）。db/comments.ts の `commentAgentNameSql` と同じ。

import { type BoardThreadPlace, anchorElementId, boardThreadPlace } from '@app/board'
import { API_STATUS, apiError } from '@app/shared'
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { type Principal, collectFacts, decideArtifact, visibleArtifacts } from '../../authz'
import {
  type ThreadView,
  assembleThreadViews,
  commentsWithAuthorsStmt,
  displayName,
  threadsWithUsersStmt,
} from '../../db/comments'
import { HIDDEN_PERSON_LABEL, commentMentions, labelCommentMentions, viewersAmong } from '../../db/mentions'
import { artifacts, commentThreads } from '../../db/schema'
import { readRoom } from '../../doc/read/room'
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAY_HEADER } from '../../lib/idempotency'
import { comments as commentRoutes } from '../../routes/comments'
import type { AppEnv } from '../../types'
import { type McpCaller, type ToolContext, type ToolOutcome, denied, fail, ok } from '../tool'

/** 1回で返すスレッドの数（文書を指したとき）の既定と上限。 */
export const LIST_DEFAULT_THREADS = 50
export const LIST_MAX_THREADS = 200
/** 受け取り箱（文書を指さないとき）で返すスレッドの数の上限。 */
export const INBOX_MAX_THREADS = 50
/** 受け取り箱で、最初のコメントの本文を、この長さで切って返す。全部は list_comments（id つき）で読む。 */
export const INBOX_SNIPPET_CHARS = 500

// ---------------------------------------------------------------------------------------------
// 経路を、呼んだエージェントとして通す
// ---------------------------------------------------------------------------------------------

export interface CommentCallResult {
  status: number
  body: Record<string, unknown>
  /** 同じ冪等キーの2回目で、1回目の答えを返した。 */
  replayed: boolean
}

/** コメントの経路の1つを、呼んだエージェントとして通す（`callShareRoute` と同じ形）。 */
export async function callCommentRoute(
  ctx: ToolContext,
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<CommentCallResult> {
  const inner = new Hono<AppEnv>()
  inner.use('*', async (c, next) => {
    c.set('db', ctx.db)
    c.set('person', ctx.caller)
    await next()
  })
  inner.route('/', commentRoutes)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (idempotencyKey !== undefined) headers[IDEMPOTENCY_HEADER] = idempotencyKey
  const res = await inner.request(
    `http://internal${path}`,
    { method, headers, body: JSON.stringify(body) },
    ctx.env,
    ctx.executionCtx,
  )
  let parsed: Record<string, unknown> = {}
  try {
    const value = (await res.json()) as unknown
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>
  } catch {
    parsed = {}
  }
  return { status: res.status, body: parsed, replayed: res.headers.get(IDEMPOTENCY_REPLAY_HEADER) === 'true' }
}

/** 経路の断りを、道具の断りにする（本文はサーバーの文だけ。人の文字は入っていない）。 */
export function fromCommentRoute(result: CommentCallResult): ToolOutcome {
  const { error, message, fix } = result.body
  if (typeof error === 'string' && typeof message === 'string') {
    return fail(result.status, apiError(error, message, typeof fix === 'string' ? fix : undefined))
  }
  return fail(
    result.status >= 400 ? result.status : API_STATUS.unavailable,
    apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
  )
}

// ---------------------------------------------------------------------------------------------
// エージェントが今できること（3つの重なる範囲。SPEC v04 7.4）
// ---------------------------------------------------------------------------------------------

/** 送られたスレッドで、呼んだエージェントが今できること。 */
export interface YouCan {
  /**
   * 返信・解決（送った人と、鍵・許可を出した人の両方がコメントを書けて、鍵に `artifacts:write` か `comments:reply` が
   * ある。T2b-2）。
   */
  reply: boolean
  /**
   * doc_edit（`thread_id` つき）で本文を直す。`true`、`false`、または `"needs_approval"`（公開共有中なので、オーナーの
   * 承認を頼む答えになる）。
   */
  edit_document: boolean | 'needs_approval'
}

type Facts = Awaited<ReturnType<typeof collectFacts>>['facts']

function youCan(facts: Facts, caller: McpCaller, requesterId: string, artifactId: string, now: number): YouCan {
  const requester: Principal = { via: 'session', userId: requesterId }
  const reply =
    decideArtifact(facts, requester, artifactId, 'comment.write', now).ok &&
    decideArtifact(facts, caller, artifactId, 'comment.answer', now).ok
  const requesterEdits = decideArtifact(facts, requester, artifactId, 'content.edit', now).ok
  const agentEdit = decideArtifact(facts, caller, artifactId, 'content.edit', now)
  let edit: YouCan['edit_document'] = false
  if (requesterEdits && agentEdit.ok) edit = true
  else if (
    requesterEdits &&
    !agentEdit.ok &&
    agentEdit.outcome === 'needs_approval' &&
    agentEdit.approval === 'public_content_change'
  ) {
    edit = 'needs_approval'
  }
  return { reply, edit_document: edit }
}

// ---------------------------------------------------------------------------------------------
// 1つの文書のコメント
// ---------------------------------------------------------------------------------------------

export interface ListInput {
  id: string
  status?: 'open' | 'resolved' | 'all' | undefined
  sent_to_agent_only?: boolean | undefined
  start?: number | undefined
  limit?: number | undefined
}

/** 呼んだエージェントが書いたコメントか（同じ鍵・同じ許可）。 */
const isMine = (caller: McpCaller, c: { actorVia: string; actorCredentialId: string | null }) =>
  c.actorVia === caller.via && c.actorCredentialId === caller.credentialId

/**
 * ボードのスレッドの位置の答え（T3b-1）。`element_id`（今ある要素。board_edit で直せる）、`point`（キャンバスの点）、
 * `detached: true`（要素が消えた・位置の形が違う。位置の無いコメント）、`on_whole_board: true`（初めから位置が無い）。
 */
export function boardPlaceOut(place: BoardThreadPlace) {
  switch (place.at) {
    case 'element':
      return { element_id: place.element }
    case 'point':
      return { point: place.point }
    case 'detached':
      return { detached: true, ...(place.element ? { former_element_id: place.element } : {}) }
    default:
      return { on_whole_board: true }
  }
}

/** ボードに今ある要素の ID（部屋を読む。読めなければ null: 位置は、あるかどうかを決めずに ID だけを返す）。 */
export async function liveElementIds(ctx: ToolContext, artifactId: string): Promise<ReadonlySet<string> | null> {
  const read = await readRoom(ctx.env, artifactId, { userId: ctx.caller.userId, kind: 'board' })
  if (!read.ok) return null
  const elements = (read as unknown as { elements?: { id?: unknown }[] }).elements
  return Array.isArray(elements)
    ? new Set(elements.flatMap((e) => (typeof e?.id === 'string' ? [e.id] : [])))
    : null
}

function threadOut(
  t: ThreadView,
  raw: Map<string, { actorVia: string; actorCredentialId: string | null }>,
  caller: McpCaller,
  you: YouCan | null,
  names: ReadonlyMap<string, string | null>,
  board: { live: ReadonlySet<string> | null } | null,
) {
  return {
    thread_id: t.id,
    status: t.status,
    // 位置（ボード。T3b-1）: 要素・点・位置の無い・ボード全体。写しは、付けた時の要素の文字（画面が入れる）。
    ...(board
      ? { ...boardPlaceOut(boardThreadPlace(t.anchor, board.live)), ...(t.quote ? { quote: t.quote } : {}) }
      : {
          // 位置: 付けたときのブロックとタブと、付けた文字の写し（今の本文の位置は doc_read で読む）。
          ...(t.blockId ? { block_id: t.blockId } : {}),
          ...(t.tabId ? { tab_id: t.tabId } : {}),
          ...(t.quote ? { quote: t.quote } : {}),
          on_whole_document: t.anchor === null && t.blockId === null,
        }),
    created_by: { name: t.createdByName, kind: t.createdByKind },
    created_at: new Date(t.createdAt).toISOString(),
    sent_to_agent: t.sentToAgent
      ? { at: new Date(t.sentToAgent.at).toISOString(), by_name: t.sentToAgent.byName, you_can: you }
      : null,
    comments: t.comments.map((c) => ({
      comment_id: c.id,
      author: c.author,
      author_kind: c.authorKind,
      ...(c.authorKind === 'agent' ? { agent_name: c.agentName, requested_by_name: c.requestedByName } : {}),
      // メンション（T2b-7）は `@[名前](person:ID)`。名前は、今コメントを見られる人だけ。ほかは `(hidden)`。
      body: c.body ? labelCommentMentions(c.body, names, HIDDEN_PERSON_LABEL) : c.body,
      deleted: c.deleted,
      created_at: new Date(c.createdAt).toISOString(),
      ...(c.editedAt !== null ? { edited: true } : {}),
      ...(raw.has(c.id) && isMine(caller, raw.get(c.id) as never) ? { yours: true } : {}),
    })),
  }
}

export async function listComments(ctx: ToolContext, input: ListInput): Promise<ToolOutcome> {
  const { db, caller } = ctx
  const now = ctx.now()
  const collected = await collectFacts(
    db,
    { principals: [caller], artifactIds: [input.id] },
    threadsWithUsersStmt(db, input.id),
    commentsWithAuthorsStmt(db, input.id, caller.userId),
    db
      .select({ title: artifacts.title, kind: artifacts.kind })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  const decision = decideArtifact(collected.facts, caller, input.id, 'comment.read', now)
  if (!decision.ok) return denied(decision)
  const [threadRows, commentRows, docRows] = collected.extras
  const raw = new Map(commentRows.map((r) => [r.comment.id, r.comment]))
  const status = input.status ?? 'open'
  let views = assembleThreadViews(threadRows, commentRows, [], caller.userId)
  if (status !== 'all') views = views.filter((t) => t.status === status)
  if (input.sent_to_agent_only) views = views.filter((t) => t.sentToAgent !== null)
  const start = input.start ?? 0
  const limit = Math.min(input.limit ?? LIST_DEFAULT_THREADS, LIST_MAX_THREADS)
  const page = views.slice(start, start + limit)

  // 送られたスレッドの、送った人の今の権限（1回で）。
  const requesters = [...new Set(page.flatMap((t) => (t.sentToAgent ? [t.sentToAgent.by] : [])))]
  let facts: Facts | null = null
  if (requesters.length > 0) {
    facts = (
      await collectFacts(db, {
        principals: [caller, ...requesters.map((userId): Principal => ({ via: 'session', userId }))],
        artifactIds: [input.id],
      })
    ).facts
  }
  const mentioned = [...new Set(page.flatMap((t) => t.comments.flatMap((c) => commentMentions(c.body ?? ''))))]
  const names = await viewersAmong(db, input.id, mentioned, 'comment', now)
  // ボード（T3b-1）: 要素が今あるかを、部屋を1回読んで決める（位置の無いコメントを分ける）。
  const board =
    docRows[0]?.kind === 'board' && page.some((t) => anchorElementId(t.anchor) !== null)
      ? { live: await liveElementIds(ctx, input.id) }
      : docRows[0]?.kind === 'board'
        ? { live: null }
        : null
  return ok({
    id: input.id,
    title: docRows[0]?.title ?? '',
    kind: docRows[0]?.kind ?? null,
    role: decision.role,
    threads: page.map((t) =>
      threadOut(
        t,
        raw,
        caller,
        t.sentToAgent && facts ? youCan(facts, caller, t.sentToAgent.by, input.id, now) : null,
        names,
        board,
      ),
    ),
    total_threads: views.length,
    next_start: start + limit < views.length ? start + limit : null,
  })
}

// ---------------------------------------------------------------------------------------------
// 受け取り箱（文書を指さない: 読めるもの全部の、エージェントに送られた、開いているスレッド）
// ---------------------------------------------------------------------------------------------

export async function listInbox(ctx: ToolContext): Promise<ToolOutcome> {
  const { db, caller } = ctx
  const now = ctx.now()
  // 権限は authz の一覧の条件（コメントを見られる文書だけ）。鍵・許可が死んでいれば、何も当たらない。
  const visible = visibleArtifacts(caller, now, 'comment.read')
  const sender = sql<string | null>`(SELECT u."name" FROM "users" u WHERE u."id" = ${commentThreads.sentToAgentBy})`
  const first = sql<string | null>`(SELECT c."body" FROM "comments" c WHERE c."thread_id" = ${commentThreads.id}
    AND c."deleted_at" IS NULL ORDER BY c."created_at", c.rowid LIMIT 1)`
  const count = sql<number>`(SELECT COUNT(*) FROM "comments" c WHERE c."thread_id" = ${commentThreads.id} AND c."deleted_at" IS NULL)`
  const rows = await db
    .select({
      threadId: commentThreads.id,
      artifactId: artifacts.id,
      title: artifacts.title,
      kind: artifacts.kind,
      quote: commentThreads.quote,
      blockId: commentThreads.blockId,
      anchor: commentThreads.anchor,
      sentAt: commentThreads.sentToAgentAt,
      sentBy: commentThreads.sentToAgentBy,
      senderName: sender.as('sender_name'),
      firstBody: first.as('first_body'),
      comments: count.as('comment_count'),
    })
    .from(commentThreads)
    .innerJoin(artifacts, eq(artifacts.id, commentThreads.artifactId))
    // ボードのスレッドも出す（T3b-1。v06 R9 の断りを外した）。
    .where(and(visible.where, isNotNull(commentThreads.sentToAgentAt), eq(commentThreads.status, 'open')))
    .orderBy(desc(commentThreads.sentToAgentAt), desc(commentThreads.id))
    .limit(INBOX_MAX_THREADS)
  const artifactIds = [...new Set(rows.map((r) => r.artifactId))]
  const requesters = [...new Set(rows.flatMap((r) => (r.sentBy ? [r.sentBy] : [])))]
  const facts =
    rows.length === 0
      ? null
      : (
          await collectFacts(db, {
            principals: [caller, ...requesters.map((userId): Principal => ({ via: 'session', userId }))],
            artifactIds,
          })
        ).facts
  return ok({
    threads: rows.map((r) => ({
      thread_id: r.threadId,
      document: { id: r.artifactId, title: r.title, kind: r.kind },
      ...(r.quote ? { quote: r.quote } : {}),
      ...(r.kind === 'board'
        ? // ボード: 付けた要素の ID（今あるかは list_comments で。ここでは部屋を読まない）。
          anchorElementId(r.anchor) !== null
          ? { element_id: anchorElementId(r.anchor) }
          : {}
        : r.blockId
          ? { block_id: r.blockId }
          : {}),
      sent_at: r.sentAt === null ? null : new Date(r.sentAt).toISOString(),
      sent_by_name: displayName(r.senderName),
      first_comment:
        r.firstBody === null
          ? null
          : r.firstBody.length > INBOX_SNIPPET_CHARS
            ? `${r.firstBody.slice(0, INBOX_SNIPPET_CHARS)}…`
            : r.firstBody,
      comment_count: r.comments,
      you_can: facts && r.sentBy ? youCan(facts, caller, r.sentBy, r.artifactId, now) : null,
    })),
    more: rows.length === INBOX_MAX_THREADS,
  })
}
