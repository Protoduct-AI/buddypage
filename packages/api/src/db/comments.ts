// コメントの読み書きと、出来事（events）を足す文（T1-7b。SPEC 5.2、6.3）。
//
// 元にしたもの: Glance の packages/api/src/db/comments.ts（MIT。NOTICE の 1.1）。一覧を「文3つ → 純粋な
// 組み立て」で作る形、消し方の3通り、絵文字の反応のまとめ方を引き継いだ。変えた所:
// - 表が変わった（site・filePath → artifact。時刻は整数のミリ秒。「だれがしたか」は4列）。
// - **位置（anchor）は、サーバーが解釈しない JSON。** 受け取ったものをそのまま持ち、そのまま返す。
//   Glance の位置の形（文の前後、要素のセレクター）と、音声のコメントは、持ってこなかった。
// - その場の配信（Glance は部屋から押し出していた）は、**出来事の連番**に替えた。コメントを書く文と、
//   出来事を足す文は、同じ1回の batch（D1 では1つの取引）。書けたのに出来事が無い、その逆、が起きない。
// - 出来事の中身（payload）は、一覧と同じ組み立てで作る（読み直した一覧と、流れてきた出来事が食い違わない）。
//   見る人ごとに変わるもの（自分の反応か）と、反応した人の ID は、出来事に入れない。
// - **直した・消したコメントの前の本文は、出来事にも残さない**（同じ batch で、前の出来事の本文を空にする）。
//
// このファイルは、権限を確かめない。呼ぶ側（routes/comments.ts）が、authz で確かめてから呼ぶ。
// **書く時点の権限**（fix 7）: 書く関数は `allowed`（文書・ボードの行に掛ける条件。経路が authz の
// `visibleArtifacts(person, now, 'comment.write').where` を渡す）を受け取り、書く文の条件に入れる。確かめてから
// 書くまでの間に、共有が取り消された・組織から外れた・ごみ箱に入った、なら何も書かない（出来事も足さない）。

import { type SQL, and, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type SQLiteTable, alias } from 'drizzle-orm/sqlite-core'
import { auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import type { ActorColumns } from './actor'
import {
  type Comment,
  type CommentReactionRow,
  type CommentThread,
  artifacts,
  commentReactions,
  commentThreads,
  comments,
  events,
  users,
} from './schema'

// ---------------------------------------------------------------------------------------------
// 返す形
// ---------------------------------------------------------------------------------------------

/** 書いたのが人か、エージェント（API キー・OAuth）か。色だけで分けないよう、画面は言葉でも出す。 */
export type AuthorKind = 'person' | 'agent'

/** 1つの絵文字のまとめ。`names` は、自分以外で反応した人の名前（反応した順）。ID は外に出さない。 */
export type CommentReaction = { emoji: string; count: number; mine: boolean; names: string[] }

export type CommentView = {
  id: string
  /** 書いた人（エージェントのときは、鍵・許可を出した人）の `users.id`。 */
  authorId: string
  /** 表示用の名前（名前、無ければメール）。消したコメントでも残す。 */
  author: string | null
  /**
   * 書いた人が退会して、消し終えた（TK-5。`users.deleted_at`）。画面は名前の代わりに「退会した人」と出す（SPEC v08 の
   * 2a 章 X3: ほかの人の組織で、その人が書いたコメントは残す）。`author` は null（名前は消してある）。
   */
  authorDeleted: boolean
  authorKind: AuthorKind
  /** 消したコメントは null。 */
  body: string | null
  deleted: boolean
  /** 絵文字ごとに1つ。だれも反応していなければ []。 */
  reactions: CommentReaction[]
  createdAt: number
  editedAt: number | null
  /**
   * エージェントのコメントの「頼んだ人」（T2a-9。SPEC v05 5章: エージェントには、いつも印と頼んだ人の名前）。
   * 人のコメントでは null。「エージェントに送る」で書いたものは、送った人。
   */
  requestedBy: string | null
  requestedByName: string | null
  /**
   * エージェントの名前（T2a-9。SPEC v05 5章）。OAuth はクライアントの名前（だれにでも）。API キーの名前は、見る人が
   * その組織のメンバー以上のときだけ（ゲストと、見る人のいない出来事の中身には出さない）。無ければ null。
   */
  agentName: string | null
}

/** 「エージェントに送る」の状態（T2a-9）。送られていなければ、スレッドの `sentToAgent` は null。 */
export type SentToAgentView = { at: number; by: string; byName: string | null }

export type ThreadView = {
  id: string
  artifactId: string
  /** 位置。**サーバーは中身を見ない。** null は「全体へのコメント」。 */
  anchor: unknown
  tabId: string | null
  blockId: string | null
  /** 付けたときの文の写し。 */
  quote: string | null
  status: 'open' | 'resolved'
  resolvedBy: string | null
  resolvedByName: string | null
  resolvedAt: number | null
  createdBy: string
  createdByName: string | null
  createdByKind: AuthorKind
  createdAt: number
  updatedAt: number
  /** 人が「エージェントに送る」をしたか（T2a-9）。送った人が、エージェントに頼んだ人になる。 */
  sentToAgent: SentToAgentView | null
  comments: CommentView[]
}

/**
 * 名前の出し方は1つ: 表示名、無ければ（空白だけも含めて）null。画面は null を「利用者」と出す。
 * メールアドレスは、表示名の代わりに出さない（SPEC v03 6.1「表示名」。ゲスト・公開の利用者・エージェントにも見えるため）。
 * 引数の email は、呼ぶ側の形をそろえるために受けるだけで、使わない。
 */
export const displayName = (name: string | null | undefined, _email?: string | null | undefined): string | null =>
  typeof name === 'string' && name.trim() !== '' ? name : null

const kindOf = (via: ActorColumns['actorVia']): AuthorKind => (via === 'session' ? 'person' : 'agent')

// ---------------------------------------------------------------------------------------------
// 一覧: 文3つ（スレッド、コメント、反応）と、純粋な組み立て。経路が、権限の材料と同じ batch に入れる。
// ---------------------------------------------------------------------------------------------

// users を2回つなぐ（作った人と、解決にした人）。
const threadCreator = alias(users, 'thread_creator')
const threadResolver = alias(users, 'thread_resolver')
const threadSender = alias(users, 'thread_sender')
const commentRequester = alias(users, 'comment_requester')

export type ThreadWithUsersRow = {
  thread: CommentThread
  creatorName: string | null
  creatorEmail: string | null
  resolverName: string | null
  resolverEmail: string | null
  /** 「エージェントに送る」をした人の名前（T2a-9。無い・送っていなければ null）。 */
  senderName?: string | null
}

export type CommentWithAuthorRow = {
  comment: Comment
  authorName: string | null
  authorEmail: string | null
  /** 書いた人の `users.deleted_at`（退会して消し終えた。TK-5）。 */
  authorDeletedAt?: number | null
  /** 頼んだ人の名前（エージェントのコメント。T2a-9）。 */
  requesterName?: string | null
  /** エージェントの名前（T2a-9。見る人の決まりで絞ったもの）。 */
  agentName?: string | null
}

// D1 の batch は、結果を列の名前で返す。2つの users の `name`・`email` が重ならないよう、別名を付ける。
const THREAD_LIST_COLUMNS = {
  thread: commentThreads,
  creatorName: sql<string | null>`${threadCreator.name}`.as('creatorName'),
  creatorEmail: sql<string | null>`${threadCreator.email}`.as('creatorEmail'),
  resolverName: sql<string | null>`${threadResolver.name}`.as('resolverName'),
  resolverEmail: sql<string | null>`${threadResolver.email}`.as('resolverEmail'),
  senderName: sql<string | null>`${threadSender.name}`.as('senderName'),
}
/**
 * エージェントの名前（T2a-9。SPEC v05 5章の決まり。版の一覧の `versionAgentName`、一覧の最後に直した人と同じ形）:
 * OAuth のクライアントの名前は、だれにでも。API キーの名前は、見る人が、その文書・ボードの組織の今のメンバー以上の
 * ときだけ。見る人が無い（出来事の中身）ときは、API キーの名前を出さない。
 */
export function commentAgentNameSql(viewerId: string | null) {
  const keyName =
    viewerId === null
      ? sql`NULL`
      : sql`CASE WHEN EXISTS (
      SELECT 1 FROM "org_members" om JOIN "artifacts" ca ON ca."org_id" = om."org_id"
      WHERE ca."id" = "comment_threads"."artifact_id" AND om."user_id" = ${viewerId}
        AND om."removed_at" IS NULL AND om."role" IN ('member', 'admin', 'owner')
    ) THEN (SELECT k."name" FROM "api_keys" k WHERE k."id" = "comments"."actor_credential_id") ELSE NULL END`
  return sql<string | null>`CASE "comments"."actor_via"
  WHEN 'api_key' THEN ${keyName}
  WHEN 'oauth' THEN (SELECT g."client_name" FROM "oauth_grants" g WHERE g."id" = "comments"."actor_credential_id")
  ELSE NULL
END`
}

const commentListColumns = (viewerId: string | null) => ({
  comment: comments,
  authorName: sql<string | null>`${users.name}`.as('authorName'),
  authorEmail: sql<string | null>`${users.email}`.as('authorEmail'),
  authorDeletedAt: sql<number | null>`${users.deletedAt}`.as('authorDeletedAt'),
  requesterName: sql<string | null>`${commentRequester.name}`.as('requesterName'),
  agentName: commentAgentNameSql(viewerId).as('agentName'),
})
const REACTION_COLUMNS = {
  commentId: commentReactions.commentId,
  userId: commentReactions.userId,
  emoji: commentReactions.emoji,
  reactorName: sql<string | null>`${users.name}`.as('reactorName'),
  reactorEmail: sql<string | null>`${users.email}`.as('reactorEmail'),
}

export type ReactionRow = Pick<CommentReactionRow, 'commentId' | 'userId' | 'emoji'> & {
  reactorName: string | null
  reactorEmail: string | null
}

// 同じミリ秒の行も、入れた順に並ぶように rowid を添える。
const reactionOrder = [commentReactions.createdAt, sql`"comment_reactions".rowid`] as const

/** 文: その文書・ボードのスレッド（作った人・解決にした人の名前つき）。作った順。 */
export function threadsWithUsersStmt(db: DrizzleD1Database, artifactId: string) {
  return db
    .select(THREAD_LIST_COLUMNS)
    .from(commentThreads)
    .leftJoin(threadCreator, eq(commentThreads.actorUserId, threadCreator.id))
    .leftJoin(threadResolver, eq(commentThreads.resolvedBy, threadResolver.id))
    .leftJoin(threadSender, eq(commentThreads.sentToAgentBy, threadSender.id))
    .where(eq(commentThreads.artifactId, artifactId))
    .orderBy(commentThreads.createdAt, sql`"comment_threads".rowid`)
}

/**
 * 文: その文書・ボードのコメント（書いた人の名前つき）。スレッドをたどって絞る（ID の並びを渡さない）。
 * `viewerId` は、エージェントの名前をだれの目で出すか（T2a-9。null は「見る人なし」で、API キーの名前を出さない）。
 */
export function commentsWithAuthorsStmt(db: DrizzleD1Database, artifactId: string, viewerId: string | null = null) {
  return db
    .select(commentListColumns(viewerId))
    .from(comments)
    .innerJoin(commentThreads, eq(comments.threadId, commentThreads.id))
    .leftJoin(users, eq(comments.actorUserId, users.id))
    .leftJoin(commentRequester, eq(comments.requestedBy, commentRequester.id))
    .where(eq(commentThreads.artifactId, artifactId))
    .orderBy(comments.createdAt, sql`"comments".rowid`)
}

/** 文: その文書・ボードのコメントに付いた反応（1人1行のまま読む。まとめるのは `reactionsByComment`）。 */
export function reactionsStmt(db: DrizzleD1Database, artifactId: string) {
  return db
    .select(REACTION_COLUMNS)
    .from(commentReactions)
    .innerJoin(comments, eq(commentReactions.commentId, comments.id))
    .innerJoin(commentThreads, eq(comments.threadId, commentThreads.id))
    .leftJoin(users, eq(commentReactions.userId, users.id))
    .where(eq(commentThreads.artifactId, artifactId))
    .orderBy(...reactionOrder)
}

/** 文: コメント1つの反応。 */
export function reactionsByCommentStmt(db: DrizzleD1Database, commentId: string) {
  return db
    .select(REACTION_COLUMNS)
    .from(commentReactions)
    .leftJoin(users, eq(commentReactions.userId, users.id))
    .where(eq(commentReactions.commentId, commentId))
    .orderBy(...reactionOrder)
}

/**
 * 反応の行を、コメントごと・絵文字ごとにまとめる（純粋）。行は反応した順に届くので、絵文字は最初に付いた順。
 * `viewerId` が null（見る人がいない＝出来事の中身）なら、`mine` は必ず false。
 */
export function reactionsByComment(rows: ReactionRow[], viewerId: string | null): Map<string, CommentReaction[]> {
  const byComment = new Map<string, CommentReaction[]>()
  for (const r of rows) {
    let list = byComment.get(r.commentId)
    if (!list) {
      list = []
      byComment.set(r.commentId, list)
    }
    const mine = viewerId !== null && r.userId === viewerId
    let entry = list.find((x) => x.emoji === r.emoji)
    if (!entry) {
      entry = { emoji: r.emoji, count: 0, mine: false, names: [] }
      list.push(entry)
    }
    entry.count++
    entry.mine ||= mine
    // 自分は `mine` で表す。名前の分からない人は、数にだけ入れる。
    const name = mine ? null : displayName(r.reactorName, r.reactorEmail)
    if (name !== null) entry.names.push(name)
  }
  return byComment
}

function toCommentView(
  c: Comment,
  author: string | null,
  reactions: CommentReaction[],
  agent: {
    requesterName?: string | null | undefined
    agentName?: string | null | undefined
    authorDeletedAt?: number | null | undefined
  } = {},
): CommentView {
  const deleted = c.deletedAt !== null
  const isAgent = c.actorVia !== 'session'
  return {
    id: c.id,
    // コメントは、サーバー自身（system）が書くことは無い（表の CHECK）。だから、必ず入っている。
    authorId: c.actorUserId as string,
    author, // 本文を消しても、だれのコメントだったかは残す
    authorDeleted: agent.authorDeletedAt !== null && agent.authorDeletedAt !== undefined,
    authorKind: kindOf(c.actorVia),
    body: deleted ? null : c.body,
    deleted,
    reactions,
    createdAt: c.createdAt,
    editedAt: c.editedAt,
    requestedBy: isAgent ? (c.requestedBy ?? c.actorUserId) : null,
    requestedByName: isAgent
      ? c.requestedBy !== null && c.requestedBy !== c.actorUserId
        ? displayName(agent.requesterName)
        : author
      : null,
    agentName: isAgent ? displayName(agent.agentName) : null,
  }
}

/**
 * 3つの文の行から、返す形を組み立てる（純粋）。スレッドは行の順のまま。コメントの無いスレッドも残す。
 * 消したコメントは、行を残して本文だけ空にする。`viewerId` は、反応の `mine` をだれの目で答えるか。
 */
export function assembleThreadViews(
  threadRows: ThreadWithUsersRow[],
  commentRows: CommentWithAuthorRow[],
  reactionRows: ReactionRow[],
  viewerId: string | null,
): ThreadView[] {
  const reactions = reactionsByComment(reactionRows, viewerId)
  const byThread = new Map<string, CommentView[]>()
  for (const r of commentRows) {
    const view = toCommentView(
      r.comment,
      displayName(r.authorName, r.authorEmail),
      reactions.get(r.comment.id) ?? [],
      r,
    )
    const list = byThread.get(r.comment.threadId)
    if (list) list.push(view)
    else byThread.set(r.comment.threadId, [view])
  }
  return threadRows.map(({ thread: t, creatorName, creatorEmail, resolverName, resolverEmail, senderName }) => ({
    id: t.id,
    artifactId: t.artifactId,
    anchor: t.anchor ?? null,
    tabId: t.tabId,
    blockId: t.blockId,
    quote: t.quote,
    status: t.status,
    resolvedBy: t.resolvedBy,
    resolvedByName: t.resolvedBy === null ? null : displayName(resolverName, resolverEmail),
    resolvedAt: t.resolvedAt,
    createdBy: t.actorUserId as string,
    createdByName: displayName(creatorName, creatorEmail),
    createdByKind: kindOf(t.actorVia),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    sentToAgent:
      t.sentToAgentAt !== null && t.sentToAgentBy !== null
        ? { at: t.sentToAgentAt, by: t.sentToAgentBy, byName: displayName(senderName) }
        : null,
    comments: byThread.get(t.id) ?? [],
  }))
}

/** 一覧を1回の batch で読む（テストと、権限の確かめが済んだ所で使う）。 */
export async function listThreads(
  db: DrizzleD1Database,
  artifactId: string,
  viewerId: string | null,
): Promise<ThreadView[]> {
  const [threadRows, commentRows, reactionRows] = await batchAll(db, [
    threadsWithUsersStmt(db, artifactId),
    commentsWithAuthorsStmt(db, artifactId, viewerId),
    reactionsStmt(db, artifactId),
  ] as const)
  return assembleThreadViews(threadRows, commentRows, reactionRows, viewerId)
}

// ---------------------------------------------------------------------------------------------
// 出来事（events）。文書・ボードごとの連番。
// ---------------------------------------------------------------------------------------------

/** コメントの出来事の種類。ほかの作業（共有、版）は、自分の種類を `share.…`・`version.…` で足す。 */
export const COMMENT_EVENT = {
  threadCreated: 'thread.created',
  threadResolved: 'thread.resolved',
  threadReopened: 'thread.reopened',
  threadDeleted: 'thread.deleted',
  commentCreated: 'comment.created',
  commentEdited: 'comment.edited',
  commentDeleted: 'comment.deleted',
  /** 人が「エージェントに送る」をした（T2a-9）。中身は `{ threadId, sentToAgent }`。 */
  threadSentToAgent: 'thread.sent_to_agent',
  /** 送ったのを取りやめた（T2a-9）。中身は `{ threadId }`。 */
  threadAgentCancelled: 'thread.agent_cancelled',
} as const
export type CommentEventType = (typeof COMMENT_EVENT)[keyof typeof COMMENT_EVENT]

/** 出来事の中身。どれも、見る人によらない（`mine` は false、反応した人の ID は無い）。 */
export type CommentEventPayload =
  | { thread: ThreadView }
  | {
      threadId: string
      status: 'open' | 'resolved'
      resolvedBy: string | null
      resolvedByName: string | null
      resolvedAt: number | null
    }
  | { threadId: string }
  | { threadId: string; comment: CommentView }
  | { threadId: string; commentId: string; tombstone: boolean }
  /**
   * 持ち主が、ほかの人のコメントを消した（T2a-8）。上の2つ（`thread.deleted`・`comment.deleted`）の中身に足す:
   * `byOwner: true` と、書いた人の `users.id`（だれのコメントが片づけられたかが、後で分かるように。本文は残さない）。
   */
  | { threadId: string; commentId?: string; tombstone?: boolean; byOwner: true; authorId: string }
  /** 「エージェントに送る」（T2a-9）。取りやめは `{ threadId }`（上の形）。 */
  | { threadId: string; sentToAgent: SentToAgentView }

export interface NewEvent {
  artifactId: string
  /** 1〜64字（表の CHECK）。 */
  type: string
  /** JSON にできる値。 */
  payload: unknown
  actor: ActorColumns
}

/**
 * D1 の時計で作る、整数のミリ秒。出来事の時刻は、Worker の時計ではなく、**書き込んだ時の D1 の時計**で入れる。
 * 書き込みは1つずつ順に行われるので、時刻の順が、書き込まれた順とそろう（文書をまたいで読むとき、
 * 「先に時刻を決めた要求が、あとから書き込まれて、読み飛ばされる」ことを避ける。routes/events.ts）。
 */
export const DB_NOW_MS = sql`CAST(ROUND((julianday('now') - 2440587.5) * 86400000.0) AS INTEGER)`

/**
 * 文: 出来事を1つ足す。**連番は、この文の中で決める**（読んでから書く、をしない。同時に足しても、番号は
 * 抜けず、重ならない）。書き込みと同じ batch に入れて使う。
 *
 * 列の並びは、表の定義と同じにしてある（Drizzle の INSERT … SELECT の決まり。表が変わると、ここが落ちる）。
 */
export function appendEventStatement(db: DrizzleD1Database, event: NewEvent) {
  return eventInsert(db, event.artifactId, event.actor, sql`${event.type}`, sql`${JSON.stringify(event.payload)}`)
}

/**
 * 文: **`when` が成り立つときだけ**、出来事を1つ足す（fix 9。共有の変更など、条件つきの書き込みと同じ batch に
 * 入れ、「書けた ⇔ 出来事が入る」にする）。`when` は、書き込みの文と同じ条件を渡す。書き込みの文の**前**に置くなら
 * 書く前に成り立つ条件、**後**に置くなら書いた結果を見る条件（例: 足した行がある）。
 * `when` は出来事の表の列を使わない条件（`EXISTS (…)` など）にする（集計した結果の行に掛かるため）。
 */
export function appendEventWhenStatement(db: DrizzleD1Database, event: NewEvent, when: SQL) {
  return eventInsert(db, event.artifactId, event.actor, sql`${event.type}`, sql`${JSON.stringify(event.payload)}`, when)
}

/**
 * 文: `appendEventWhenStatement` の、文書がいくつもあるときの形（直しの一覧の 60）。`artifactIds`（文書の ID を返す
 * 副問い合わせ）の文書ごとに、`when` が成り立つときだけ、同じ出来事を1つずつ足す。連番は、文書ごとに、この文の中で
 * 決める（1つの文書に1行なので、同じ文の中で番号は重ならない）。人を外す・戻すときの共有の取り消しのように、
 * どの文書が対象かが、書く取引の中で決まるときに使う。列の並びは `eventInsert` と同じ。
 */
export function appendEventForEachWhenStatement(
  db: DrizzleD1Database,
  event: Omit<NewEvent, 'artifactId'> & { artifactIds: SQL },
  when: SQL,
) {
  const { actor } = event
  return db.insert(events).select(
    db
      .select({
        artifactId: sql<string>`"artifacts"."id"`.as('artifact_id'),
        seq: sql<number>`(SELECT COALESCE(MAX(ev."seq"), 0) + 1 FROM "events" ev WHERE ev."artifact_id" = "artifacts"."id")`.as(
          'seq',
        ),
        type: sql<string>`${event.type}`.as('type'),
        payload: sql<unknown>`${JSON.stringify(event.payload)}`.as('payload'),
        actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
        actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
        actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
        requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
        createdAt: sql<number>`${DB_NOW_MS}`.as('created_at'),
      })
      .from(artifacts)
      .where(sql`"artifacts"."id" IN (${event.artifactIds}) AND ${when}`),
  )
}

// 条件は MAX の入力行ではなく、INSERT の結果行に掛ける。空の文書でも最初の番号は 1。
function eventInsert(
  db: DrizzleD1Database,
  artifactId: string,
  actor: ActorColumns,
  type: SQL,
  payload: SQL,
  when?: SQL,
) {
  const source = db
    .select({
      artifactId: sql<string>`${artifactId}`.as('artifact_id'),
      seq: sql<number>`COALESCE(MAX(${events.seq}), 0) + 1`.as('seq'),
      type: sql<string>`${type}`.as('type'),
      payload: sql<unknown>`${payload}`.as('payload'),
      actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
      actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
      actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
      requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
      createdAt: sql<number>`${DB_NOW_MS}`.as('created_at'),
    })
    .from(events)
    .where(eq(events.artifactId, artifactId))
  return db.insert(events).select(when ? source.having(when) : source)
}

/** 出来事を1つ足す（1回の問い合わせ）。ほかの書き込みと一緒にするときは、`appendEventStatement` を batch に入れる。 */
export async function appendEvent(db: DrizzleD1Database, event: NewEvent): Promise<void> {
  await batchAll(db, [appendEventStatement(db, event)] as const)
}

const COMMENT_BODY_EVENTS = [COMMENT_EVENT.commentCreated, COMMENT_EVENT.commentEdited]

/**
 * 文（2つ）: あるコメントの本文を、前の出来事から消す。直したとき・消したときに、同じ batch に入れる。
 * 出来事は「知らせ」で、本文の履歴ではない。一覧に出なくなった本文を、出来事にだけ残さない。
 */
function redactCommentInEvents(db: DrizzleD1Database, artifactId: string, commentId: string, when?: SQL) {
  return [
    db
      .update(events)
      .set({ payload: sql`json_set(${events.payload}, '$.comment.body', NULL, '$.comment.redacted', json('true'))` })
      .where(
        and(
          eq(events.artifactId, artifactId),
          when,
          inArray(events.type, COMMENT_BODY_EVENTS),
          sql`json_extract(${events.payload}, '$.comment.id') = ${commentId}`,
        ),
      ),
    db
      .update(events)
      .set({
        payload: sql`json_set(${events.payload}, '$.thread.comments[0].body', NULL, '$.thread.comments[0].redacted', json('true'))`,
      })
      .where(
        and(
          eq(events.artifactId, artifactId),
          when,
          eq(events.type, COMMENT_EVENT.threadCreated),
          sql`json_extract(${events.payload}, '$.thread.comments[0].id') = ${commentId}`,
        ),
      ),
  ] as const
}

/** 文（2つ）: スレッドを丸ごと消すとき。そのスレッドの全部のコメントの本文と、文の写しを、出来事から消す。 */
function redactThreadInEvents(db: DrizzleD1Database, artifactId: string, threadId: string, when?: SQL) {
  return [
    db
      .update(events)
      .set({ payload: sql`json_set(${events.payload}, '$.comment.body', NULL, '$.comment.redacted', json('true'))` })
      .where(
        and(
          eq(events.artifactId, artifactId),
          when,
          inArray(events.type, COMMENT_BODY_EVENTS),
          sql`json_extract(${events.payload}, '$.threadId') = ${threadId}`,
        ),
      ),
    db
      .update(events)
      .set({
        payload: sql`json_set(${events.payload}, '$.thread.quote', NULL, '$.thread.anchor', NULL, '$.thread.comments[0].body', NULL, '$.thread.comments[0].redacted', json('true'))`,
      })
      .where(
        and(
          eq(events.artifactId, artifactId),
          when,
          eq(events.type, COMMENT_EVENT.threadCreated),
          sql`json_extract(${events.payload}, '$.thread.id') = ${threadId}`,
        ),
      ),
  ] as const
}

// ---------------------------------------------------------------------------------------------
// 書く
// ---------------------------------------------------------------------------------------------

/** 書く時点の権限（fix 7）: 文書・ボードの行に掛ける条件（`visibleArtifacts(…, 'comment.write').where`）。 */
export type WriteAllowed = SQL

/** 「その文書・ボードの行が、今も `allowed` に当たる」条件。どの文の WHERE・HAVING にも入れられる形。 */
function allowedSql(artifactId: string, allowed: WriteAllowed | undefined): SQL | undefined {
  if (allowed === undefined) return undefined
  return sql`EXISTS (SELECT 1 FROM "artifacts" WHERE "artifacts"."id" = ${artifactId} AND ${allowed})`
}

/**
 * 同じ batch に入れる、書く文の前後の文（fix 8。冪等キーの `idem.guard()` と `idem.commit(…)`）。
 * `after` の `written` は「この batch で書けた」の条件（`idem.commit` の条件に渡す）。
 */
export interface WriteHooks<R> {
  before?: readonly BatchItem<'sqlite'>[]
  after?: (written: SQL, result: R) => readonly BatchItem<'sqlite'>[]
}

/**
 * 文: 行 `row` を、文書・ボード `artifactId` の行が `where` に当たるときだけ足す（INSERT … SELECT。fix 7）。
 * 選ぶ列は表の定義から作る（表と同じ名前・同じ順。Drizzle が確かめる）。値は列の決まりで変換する（JSON など）。
 */
function insertWhen(
  db: DrizzleD1Database,
  table: SQLiteTable,
  row: Record<string, unknown>,
  artifactId: string,
  where: SQL | undefined,
) {
  const fields = Object.fromEntries(
    Object.entries(getTableColumns(table)).map(([key, column]) => {
      const value = row[key]
      return [
        key,
        sql`${value === undefined || value === null ? null : column.mapToDriverValue(value)}`.as(column.name),
      ]
    }),
  )
  return db.insert(table).select(
    db
      .select(fields)
      .from(artifacts)
      .where(and(eq(artifacts.id, artifactId), where)) as never,
  )
}

/** 書いた人の名前（出来事の中身を、読み直さずに作るため。経路が、権限の材料と一緒に読んで渡す）。 */
export interface AuthorName {
  name: string | null
  email: string | null
}

/** 文: 名前とメール（1人）。経路が、権限の材料と同じ batch に入れる。 */
export function authorNameStmt(db: DrizzleD1Database, userId: string) {
  return db
    .select({ authorName: users.name, authorEmail: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
}

export type CreateThreadInput = {
  artifactId: string
  actor: ActorColumns
  author: AuthorName
  body: string
  /** 位置。**中身は見ない。** 無ければ「全体へのコメント」。 */
  anchor?: unknown
  tabId?: string | null
  blockId?: string | null
  quote?: string | null
  /** 書く時点の権限（fix 7）。 */
  allowed?: WriteAllowed
}

/**
 * スレッドと最初のコメントを、出来事と一緒に、1回の batch で作る。返すのは、いま入れた行そのもの
 * （読み直さない）と、出来事に入れた形（一覧が返す形と同じ）。
 */
export type CreatedThread = {
  threadId: string
  openingCommentId: string
  thread: CommentThread
  comment: Comment
  view: ThreadView
}

/** 書けなかった（書く時点の権限が無かった）ときは null。 */
export async function createThread(
  db: DrizzleD1Database,
  input: CreateThreadInput,
  hooks: WriteHooks<CreatedThread> = {},
): Promise<CreatedThread | null> {
  const ts = Date.now()
  const thread: CommentThread = {
    id: crypto.randomUUID(),
    artifactId: input.artifactId,
    anchor: input.anchor ?? null,
    tabId: input.tabId ?? null,
    blockId: input.blockId ?? null,
    quote: input.quote ?? null,
    status: 'open',
    resolvedBy: null,
    resolvedAt: null,
    sentToAgentAt: null,
    sentToAgentBy: null,
    ...input.actor,
    createdAt: ts,
    updatedAt: ts,
  }
  const comment: Comment = {
    id: crypto.randomUUID(),
    threadId: thread.id,
    ...input.actor,
    body: input.body,
    createdAt: ts,
    editedAt: null,
    deletedAt: null,
  }
  const view = buildThreadCreatedView(
    {
      thread,
      creatorName: input.author.name,
      creatorEmail: input.author.email,
      resolverName: null,
      resolverEmail: null,
    },
    { comment, authorName: input.author.name, authorEmail: input.author.email },
  )
  const result: CreatedThread = { threadId: thread.id, openingCommentId: comment.id, thread, comment, view }
  const threadWritten = sql`EXISTS (SELECT 1 FROM "comment_threads" WHERE "id" = ${thread.id})`
  const written = sql`EXISTS (SELECT 1 FROM "comments" WHERE "id" = ${comment.id})`
  const before = hooks.before ?? []
  const results = await batchAll(db, [
    ...before,
    insertWhen(db, commentThreads, thread, input.artifactId, input.allowed),
    insertWhen(db, comments, comment, input.artifactId, threadWritten),
    appendEventWhenStatement(
      db,
      {
        artifactId: input.artifactId,
        type: COMMENT_EVENT.threadCreated,
        payload: { thread: view } satisfies CommentEventPayload,
        actor: input.actor,
      },
      written,
    ),
    db.select({ id: comments.id }).from(comments).where(eq(comments.id, comment.id)),
    ...(hooks.after?.(written, result) ?? []),
  ] as never)
  return (results[before.length + 3] as unknown[]).length > 0 ? result : null
}

/** 出来事の中身: 作ったばかりのスレッド。一覧が返す形と、同じ組み立て（見る人なし、反応なし）。 */
export function buildThreadCreatedView(threadRow: ThreadWithUsersRow, commentRow: CommentWithAuthorRow): ThreadView {
  return assembleThreadViews([threadRow], [commentRow], [], null)[0]
}

/** 出来事の中身: 返信・直したコメント。一覧がスレッドの下に入れる形と同じ。 */
export function buildCommentView(
  threadId: string,
  commentRow: CommentWithAuthorRow,
): { threadId: string; comment: CommentView } {
  const { comment, authorName, authorEmail } = commentRow
  return { threadId, comment: toCommentView(comment, displayName(authorName, authorEmail), [], commentRow) }
}

/** 返信を足す（入れ子にしない）。出来事と一緒に、1回の batch。 */
export type AddedComment = { comment: Comment; view: CommentView }

/** 書けなかった（書く時点の権限が無かった・スレッドが消えていた）ときは null。 */
export async function addComment(
  db: DrizzleD1Database,
  input: {
    thread: Pick<CommentThread, 'id' | 'artifactId'>
    actor: ActorColumns
    author: AuthorName
    /** 頼んだ人の名前（エージェントが「エージェントに送る」のスレッドに返信するとき。T2a-9）。 */
    requesterName?: string | null
    body: string
    /** 書く時点の権限（fix 7）。 */
    allowed?: WriteAllowed
  },
  hooks: WriteHooks<AddedComment> = {},
): Promise<AddedComment | null> {
  const ts = Date.now()
  const comment: Comment = {
    id: crypto.randomUUID(),
    threadId: input.thread.id,
    ...input.actor,
    body: input.body,
    createdAt: ts,
    editedAt: null,
    deletedAt: null,
  }
  const payload = buildCommentView(input.thread.id, {
    comment,
    authorName: input.author.name,
    authorEmail: input.author.email,
    requesterName: input.requesterName ?? null,
  })
  const result: AddedComment = { comment, view: payload.comment }
  const threadThere = sql`EXISTS (SELECT 1 FROM "comment_threads" WHERE "id" = ${input.thread.id} AND "artifact_id" = ${input.thread.artifactId})`
  const written = sql`EXISTS (SELECT 1 FROM "comments" WHERE "id" = ${comment.id})`
  const before = hooks.before ?? []
  const results = await batchAll(db, [
    ...before,
    insertWhen(db, comments, comment, input.thread.artifactId, and(threadThere, input.allowed)),
    db
      .update(commentThreads)
      .set({ updatedAt: ts })
      .where(and(eq(commentThreads.id, input.thread.id), written)),
    appendEventWhenStatement(
      db,
      {
        artifactId: input.thread.artifactId,
        type: COMMENT_EVENT.commentCreated,
        payload: payload satisfies CommentEventPayload,
        actor: input.actor,
      },
      written,
    ),
    db.select({ id: comments.id }).from(comments).where(eq(comments.id, comment.id)),
    ...(hooks.after?.(written, result) ?? []),
  ] as never)
  return (results[before.length + 3] as unknown[]).length > 0 ? result : null
}

/** 解決にする。解決した人の名前は出来事の中身に使う。 */
export function resolveThread(
  db: DrizzleD1Database,
  thread: Pick<CommentThread, 'id' | 'artifactId'>,
  actor: ActorColumns,
  resolver: AuthorName,
  allowed?: WriteAllowed,
): Promise<boolean> {
  return changeThreadStatus(db, thread, actor, 'resolved', displayName(resolver.name, resolver.email), allowed)
}

export function reopenThread(
  db: DrizzleD1Database,
  thread: Pick<CommentThread, 'id' | 'artifactId'>,
  actor: ActorColumns,
  allowed?: WriteAllowed,
): Promise<boolean> {
  return changeThreadStatus(db, thread, actor, 'open', null, allowed)
}

async function changeThreadStatus(
  db: DrizzleD1Database,
  thread: Pick<CommentThread, 'id' | 'artifactId'>,
  actor: ActorColumns,
  status: 'open' | 'resolved',
  resolvedByName: string | null,
  allowed?: WriteAllowed,
): Promise<boolean> {
  const may = allowedSql(thread.artifactId, allowed)
  const ts = Date.now()
  const resolvedBy = status === 'resolved' ? actor.actorUserId : null
  const resolvedAt = status === 'resolved' ? ts : null
  const type = status === 'resolved' ? COMMENT_EVENT.threadResolved : COMMENT_EVENT.threadReopened
  const payload: CommentEventPayload = { threadId: thread.id, status, resolvedBy, resolvedByName, resolvedAt }
  const [, rows] = await batchAll(db, [
    eventInsert(
      db,
      thread.artifactId,
      actor,
      sql`${type}`,
      sql`${JSON.stringify(payload)}`,
      and(sql`EXISTS (SELECT 1 FROM comment_threads WHERE id = ${thread.id})`, may) as SQL,
    ),
    db
      .update(commentThreads)
      .set({ status, resolvedBy, resolvedAt, updatedAt: ts })
      .where(and(eq(commentThreads.id, thread.id), may))
      .returning({ id: commentThreads.id }),
  ] as const)
  return rows.length > 0
}

/**
 * 「エージェントに送る」と、その取りやめ（T2a-9）。`sent` が null なら取りやめ。出来事と一緒に、1回の batch。
 * 書く条件: スレッドがあり、`allowed`（書く時点の権限）が成り立ち、送るときは開いているスレッド、取りやめるときは
 * 送ってあるスレッド。`also` は経路が足す条件（取りやめは、送った本人か持ち主か、など）。書けなければ false。
 */
export async function setSentToAgent(
  db: DrizzleD1Database,
  thread: Pick<CommentThread, 'id' | 'artifactId'>,
  actor: ActorColumns,
  sent: SentToAgentView | null,
  allowed: WriteAllowed,
  also?: SQL,
): Promise<boolean> {
  const may = allowedSql(thread.artifactId, allowed)
  const state = sent === null ? sql`t."sent_to_agent_at" IS NOT NULL` : sql`t."status" = 'open'`
  const target = sql`EXISTS (SELECT 1 FROM "comment_threads" t WHERE t."id" = ${thread.id} AND t."artifact_id" = ${thread.artifactId} AND ${state}${also ? sql` AND ${also}` : sql``})`
  const when = and(target, may) as SQL
  const payload: CommentEventPayload =
    sent === null ? { threadId: thread.id } : { threadId: thread.id, sentToAgent: sent }
  const ts = Date.now()
  const [, rows] = await batchAll(db, [
    eventInsert(
      db,
      thread.artifactId,
      actor,
      sql`${sent === null ? COMMENT_EVENT.threadAgentCancelled : COMMENT_EVENT.threadSentToAgent}`,
      sql`${JSON.stringify(payload)}`,
      when,
    ),
    db
      .update(commentThreads)
      .set({ sentToAgentAt: sent?.at ?? null, sentToAgentBy: sent?.by ?? null, updatedAt: ts })
      .where(and(eq(commentThreads.id, thread.id), when))
      .returning({ id: commentThreads.id }),
  ] as const)
  return rows.length > 0
}

/** コメントを直す。前の本文は、出来事からも消す。`actor` は直した人、`author` は、そのコメントを書いた人の名前。 */
export async function editComment(
  db: DrizzleD1Database,
  input: {
    thread: Pick<CommentThread, 'id' | 'artifactId'>
    comment: Comment
    body: string
    actor: ActorColumns
    author: AuthorName
    /** 書く時点の権限（fix 7）。 */
    allowed?: WriteAllowed
  },
): Promise<boolean> {
  const ts = Date.now()
  const edited: Comment = { ...input.comment, body: input.body, editedAt: ts }
  const payload = buildCommentView(input.thread.id, {
    comment: edited,
    authorName: input.author.name,
    authorEmail: input.author.email,
  })
  const may = allowedSql(input.thread.artifactId, input.allowed)
  const target = and(eq(comments.id, input.comment.id), isNull(comments.deletedAt), may)
  const live = and(
    sql`EXISTS (SELECT 1 FROM comments WHERE id = ${input.comment.id} AND deleted_at IS NULL)`,
    may,
  ) as SQL
  const [, , , changed] = await batchAll(db, [
    ...redactCommentInEvents(db, input.thread.artifactId, input.comment.id, live),
    eventInsert(
      db,
      input.thread.artifactId,
      input.actor,
      sql`${COMMENT_EVENT.commentEdited}`,
      sql`${JSON.stringify(payload satisfies CommentEventPayload)}`,
      live,
    ),
    db.update(comments).set({ body: input.body, editedAt: ts }).where(target).returning({ id: comments.id }),
    db
      .update(commentThreads)
      .set({ updatedAt: ts })
      .where(and(eq(commentThreads.id, input.thread.id), live)),
  ] as const)
  return changed.length > 0
}

type CommentRemoval = 'thread' | 'body' | 'comment'

/**
 * 消し方は書く時点で決める。権限を読んだ後に入った返信も、同じ取引の中で存在を確かめる。
 * event の INSERT は、対象がすでに消えていれば何も足さない。
 */
/**
 * 持ち主が、ほかの人のコメントを消すとき（T2a-8）に渡す。出来事の中身に `byOwner`・`authorId` を足し、同じ取引で
 * 監査の記録（`comment.remove_others`）を1行足す（消せたときだけ）。
 */
export interface Moderation {
  /** 消すコメントを書いた人の `users.id`。 */
  authorId: string
  /** 文書・ボードの組織（監査の記録の行き先）。 */
  orgId: string | null
}

export async function removeComment(
  db: DrizzleD1Database,
  thread: Pick<CommentThread, 'id' | 'artifactId'>,
  commentId: string,
  actor: ActorColumns,
  allowed?: WriteAllowed,
  moderation?: Moderation,
): Promise<CommentRemoval | null> {
  const ts = Date.now()
  const live = and(
    sql`EXISTS (SELECT 1 FROM comments WHERE id = ${commentId} AND thread_id = ${thread.id} AND deleted_at IS NULL)`,
    allowedSql(thread.artifactId, allowed),
  ) as SQL
  const noOtherLive = sql`NOT EXISTS (
    SELECT 1 FROM comments WHERE thread_id = ${thread.id} AND id <> ${commentId} AND deleted_at IS NULL
  )`
  const opening = sql`(SELECT id FROM comments WHERE thread_id = ${thread.id} ORDER BY created_at, rowid LIMIT 1) = ${commentId}`
  const type = sql`CASE WHEN ${noOtherLive} THEN ${COMMENT_EVENT.threadDeleted} ELSE ${COMMENT_EVENT.commentDeleted} END`
  const base = sql`CASE WHEN ${noOtherLive}
    THEN json_object('threadId', ${thread.id})
    ELSE json_object('threadId', ${thread.id}, 'commentId', ${commentId}, 'tombstone',
      json(CASE WHEN ${opening} THEN 'true' ELSE 'false' END))
    END`
  const payload = moderation
    ? sql`json_set(${base}, '$.byOwner', json('true'), '$.authorId', ${moderation.authorId})`
    : base

  const [written] = await batchAll(db, [
    eventInsert(db, thread.artifactId, actor, type, payload, live).returning({
      type: events.type,
      payload: events.payload,
    }),
    // 監査（持ち主がほかの人のコメントを消したときだけ）。出来事と同じ条件で、消す文より前に置く（記録が入る ⇔ 消える）。
    ...(moderation
      ? [
          auditWhenStatement(
            db,
            {
              orgId: moderation.orgId,
              actor,
              action: 'comment.remove_others',
              targetType: 'comment',
              targetId: commentId,
              artifactId: thread.artifactId,
              detail: { threadId: thread.id, authorId: moderation.authorId },
              now: ts,
            },
            comments,
            and(eq(comments.id, commentId), live),
          ),
        ]
      : []),
    ...redactThreadInEvents(db, thread.artifactId, thread.id, and(live, noOtherLive)),
    ...redactCommentInEvents(db, thread.artifactId, commentId, live),
    db
      .update(commentThreads)
      .set({ updatedAt: ts })
      .where(and(eq(commentThreads.id, thread.id), live)),
    db.delete(commentThreads).where(and(eq(commentThreads.id, thread.id), live, noOtherLive)),
    db
      .delete(comments)
      .where(
        and(
          eq(comments.id, commentId),
          isNull(comments.deletedAt),
          sql`NOT ${opening}`,
          allowedSql(thread.artifactId, allowed),
        ),
      ),
    db
      .update(comments)
      .set({ body: '', deletedAt: ts })
      .where(and(eq(comments.id, commentId), isNull(comments.deletedAt), allowedSql(thread.artifactId, allowed))),
  ] as const)
  const event = written[0]
  if (!event) return null
  if (event.type === COMMENT_EVENT.threadDeleted) return 'thread'
  return (event.payload as { tombstone: boolean }).tombstone ? 'body' : 'comment'
}

// ---------------------------------------------------------------------------------------------
// 1件を読む文（URL の ID から。無ければ、空の結果）
// ---------------------------------------------------------------------------------------------

export function commentByIdStmt(db: DrizzleD1Database, commentId: string) {
  return db.select().from(comments).where(eq(comments.id, commentId)).limit(1)
}

/** 文: スレッド1つ。 */
export function threadByIdStmt(db: DrizzleD1Database, threadId: string) {
  return db.select().from(commentThreads).where(eq(commentThreads.id, threadId)).limit(1)
}

// ---------------------------------------------------------------------------------------------
// 出来事を読む文
// ---------------------------------------------------------------------------------------------

/** 文: その文書・ボードの、いちばん新しい連番（まだ無ければ 0）。一覧と同じ batch で読む（同じ時点の値）。 */
export function latestEventSeqStmt(db: DrizzleD1Database, artifactId: string) {
  return db
    .select({ eventSeq: sql<number>`COALESCE(MAX(${events.seq}), 0)`.as('eventSeq') })
    .from(events)
    .where(eq(events.artifactId, artifactId))
}
