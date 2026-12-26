// アプリの中の知らせ（T2b-1。SPEC v06 の T2b-1 の行と6章「知らせ」）の芯。経路は routes/notifications.ts。
//
// 知らせる3つ:
//   approval.requested … エージェントが承認を頼んだ → その文書・ボードの持ち主へ（routes/approvals.ts の createApproval）
//   question.asked     … エージェントが質問のカードを出した → その文書を編集できる人へ（mcp/tools/ask-user.ts）
//   agent.replied      … エージェントが、人が「エージェントに送った」スレッドに返信した → 送った人へ（routes/comments.ts）
//   mention.body       … 本文でメンションされた → その人へ（T2b-7。db/mentions.ts。(人, 文書) で読んでいない分を1つに）
//   mention.comment    … コメントでメンションされた → その人へ（T2b-7。コメントごと。消したコメントの分は出ない）
//   comment.thread     … 自分が持ち主の文書などに、新しいスレッドが付いた（TM-3。X19。行は作らない。db/comment-notices.ts）
//   comment.reply      … 自分が書いたスレッドに、返信が付いた（TM-3。X19。同じく、読むときにコメントの表から作る）
//
// 決まり:
// - **知らせに中身を入れない。** 行に入れるのは、種類・文書の ID・承認・質問・スレッドの ID と時刻だけ（`snippet` は空のまま）。
//   文書の題も行に写さない。題は、読むときに、今の権限がある人にだけ文書の表から読む。
// - **読むときに、今の権限で絞る**（種類ごとに、知らせた時と同じ操作の権限: 承認は `approval.decide`、質問は
//   `content.edit`、返信は `comment.read`）。共有を取り消された人・組織から外された人・ごみ箱に入った文書の行は、
//   一覧にも数にも出ない（行があることも分からない）。開いた先の画面も、もう一度権限を確かめる。
// - 自分あての行だけを読み、既読にできる（ほかの人の ID を言っても、無いのと同じ）。
// - 数の上限: 1人あたり新しい順に `perRecipient` 個まで（書くたびに、古いものから消す）。片づけ: cron が、
//   読んだものは `keepReadDays`、読んでいないものも `keepDays` を過ぎたら消す。**段1の `room.damaged` は触らない**
//   （管理者あての別の知らせ。上限と片づけの数にも入れない）。
// - 知らせを書けなくても、元の操作（承認・質問・返信）は止めない（承認と返信は同じ batch の中の文なので一緒に入る。
//   質問は後から別に書き、失敗は記録だけ）。

import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { inJsonList, type Principal, roomAccess, visibleArtifacts } from '../authz'
import { batchAll } from '../lib/d1'
import {
  type CommentNoticeType,
  commentNoticeId,
  countUnreadCommentNotices,
  listCommentNotices,
  markAllCommentNoticesReadStatement,
  markCommentNoticeRead,
  parseCommentNoticeId,
  sweepCommentSeen,
} from './comment-notices'
import {
  artifacts,
  approvals,
  comments,
  commentThreads,
  notifications,
  orgMembers,
  questions,
  shares,
  type StoredArtifactKind,
} from './schema'

export const NOTICE_TYPE = {
  approval: 'approval.requested',
  question: 'question.asked',
  reply: 'agent.replied',
  mentionBody: 'mention.body',
  mentionComment: 'mention.comment',
} as const
export type NoticeType = (typeof NOTICE_TYPE)[keyof typeof NOTICE_TYPE]
const NOTICE_TYPES: readonly NoticeType[] = Object.values(NOTICE_TYPE)

/**
 * プロジェクトの知らせ（T3b。SPEC_projects v08 の 5.1・5.5）。文書に結び付かないので `artifact_id` は空。`snippet` に、
 * 組織とプロジェクトの ID と数だけを JSON で入れる（名前・題は入れない。読むときに、今も組織に居る人にだけ出す）。
 *   project.paused         … 上限で、組織の共有のプロジェクトが止まった（組織ごとに1人1つ）
 *   project.resumed        … 止まっていた共有が戻った（同じ）
 *   project.items_returned … 共有に切り替えたプロジェクトから、自分の項目が直下へ戻された（持ち主へ）
 * 今の一覧（`listNotices`）と読んでいない数には混ぜない（画面がまだ読めない形のため。口につなぐのは後の作業）。
 * 上限（1人 100）・全部を既読・片づけには入れる。
 */
export const PROJECT_NOTICE_TYPE = {
  paused: 'project.paused',
  resumed: 'project.resumed',
  itemsReturned: 'project.items_returned',
} as const
export type ProjectNoticeType = (typeof PROJECT_NOTICE_TYPE)[keyof typeof PROJECT_NOTICE_TYPE]
const PROJECT_NOTICE_TYPES: readonly ProjectNoticeType[] = Object.values(PROJECT_NOTICE_TYPE)
/** 上限・既読・片づけで扱う、行のある知らせの種類（room.damaged は入れない）。 */
const STORED_NOTICE_TYPES: readonly string[] = [...NOTICE_TYPES, ...PROJECT_NOTICE_TYPES]

export const NOTICE_LIMITS = {
  /** 1人あたりの数の上限（新しい順に残す）。 */
  perRecipient: 100,
  /** 一覧で返す数の上限。 */
  listMax: 100,
  /** 読んだ知らせを残す日数。 */
  keepReadDays: 30,
  /** 読んでいない知らせも、この日数を過ぎたら消す。 */
  keepDays: 90,
  /** 質問のカードを知らせる相手の上限（組織の全員に編集の共有があるとき）。 */
  questionRecipientsMax: 200,
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 知らせの行を、問い合わせから足すときの列（表の列の順。全部の列を名前つきで並べる。D1 の batch は名前で読むため）。
 * 値は、SQL（ほかの表の列か、束ねた値）。入れない列は NULL。
 */
function noticeColumns(v: {
  id: SQL
  recipientId: SQL
  type: NoticeType
  artifactId: SQL
  threadId?: SQL
  commentId?: SQL
  createdAt: number
  approvalId?: SQL
  questionId?: SQL
}) {
  const nul = sql`NULL`
  return {
    id: sql<string>`${v.id}`.as('id'),
    recipientId: sql<string>`${v.recipientId}`.as('recipient_id'),
    type: sql<string>`${v.type}`.as('type'),
    actorUserId: sql<string | null>`${nul}`.as('actor_user_id'),
    artifactId: sql<string | null>`${v.artifactId}`.as('artifact_id'),
    threadId: sql<string | null>`${v.threadId ?? nul}`.as('thread_id'),
    commentId: sql<string | null>`${v.commentId ?? nul}`.as('comment_id'),
    snippet: sql<string | null>`${nul}`.as('snippet'),
    readAt: sql<number | null>`${nul}`.as('read_at'),
    createdAt: sql<number>`${v.createdAt}`.as('created_at'),
    approvalId: sql<string | null>`${v.approvalId ?? nul}`.as('approval_id'),
    questionId: sql<string | null>`${v.questionId ?? nul}`.as('question_id'),
  }
}

/**
 * 1人あたりの上限を越えた古い知らせを消す文。`recipientIs` は相手を絞る条件（`notifications.recipient_id` について）。
 * 新しい順（時刻、同じ時刻は ID）に数えて、上限より後ろを消す。room.damaged は数えず、消さない。
 */
export function trimStatement(db: DrizzleD1Database, recipientIs: SQL) {
  const ranked = db
    .select({
      id: notifications.id,
      rn: sql<number>`ROW_NUMBER() OVER (
        PARTITION BY ${notifications.recipientId} ORDER BY ${notifications.createdAt} DESC, ${notifications.id} DESC
      )`.as('rn'),
    })
    .from(notifications)
    .where(and(recipientIs, inArray(notifications.type, [...STORED_NOTICE_TYPES])))
    .as('ranked')
  return db
    .delete(notifications)
    .where(
      inArray(
        notifications.id,
        db.select({ id: ranked.id }).from(ranked).where(gt(ranked.rn, NOTICE_LIMITS.perRecipient)),
      ),
    )
}

/**
 * 承認を頼まれた知らせ（持ち主へ）。承認の batch の中に入れる。`when` は「承認の行が入った」条件。
 * 同じ人・同じ承認は1つ（作り直しで2回来ても、2つにならない）。
 */
export function approvalNoticeStatements(
  db: DrizzleD1Database,
  input: { approvalId: string; artifactId: string; now: number; when: SQL },
): BatchItem<'sqlite'>[] {
  const owner = db.select({ id: artifacts.ownerId }).from(artifacts).where(eq(artifacts.id, input.artifactId))
  return [
    db
      .insert(notifications)
      .select(
        db
          .select(
            noticeColumns({
              id: sql`${crypto.randomUUID()}`,
              recipientId: sql`${artifacts.ownerId}`,
              type: NOTICE_TYPE.approval,
              artifactId: sql`${artifacts.id}`,
              createdAt: input.now,
              approvalId: sql`${input.approvalId}`,
            }),
          )
          .from(artifacts)
          .where(and(eq(artifacts.id, input.artifactId), input.when)),
      )
      .onConflictDoNothing(),
    trimStatement(db, inArray(notifications.recipientId, owner)),
  ]
}

/**
 * エージェントが返信した知らせ（スレッドをエージェントに送った人へ）。返信の batch の中に入れる。`when` は
 * 「返信が入った」条件。同じスレッドの読んでいない知らせがあれば、新しく作らず、時刻と返信の ID を進める。
 */
export function replyNoticeStatements(
  db: DrizzleD1Database,
  input: { threadId: string; commentId: string; now: number; when: SQL },
): BatchItem<'sqlite'>[] {
  const t = commentThreads
  const sender = db
    .select({ id: t.sentToAgentBy })
    .from(t)
    .where(and(eq(t.id, input.threadId), isNotNull(t.sentToAgentBy)))
  return [
    db
      .insert(notifications)
      .select(
        db
          .select(
            noticeColumns({
              id: sql`${crypto.randomUUID()}`,
              recipientId: sql`${t.sentToAgentBy}`,
              type: NOTICE_TYPE.reply,
              artifactId: sql`${t.artifactId}`,
              threadId: sql`${t.id}`,
              commentId: sql`${input.commentId}`,
              createdAt: input.now,
            }),
          )
          .from(t)
          .where(and(eq(t.id, input.threadId), isNotNull(t.sentToAgentBy), isNotNull(t.sentToAgentAt), input.when)),
      )
      .onConflictDoUpdate({
        target: [notifications.recipientId, notifications.threadId],
        targetWhere: sql`"type" = 'agent.replied' AND "read_at" IS NULL`,
        set: { createdAt: sql`excluded."created_at"`, commentId: sql`excluded."comment_id"` },
      }),
    trimStatement(db, inArray(notifications.recipientId, sender)),
  ]
}

/**
 * 質問のカードが出た知らせ（その文書を、今、編集できる人へ）。質問が入った後に呼ぶ。
 * 相手の候補: 持ち主、生きている「その人あて」の編集の共有の相手、組織の全員あての編集の共有があれば組織のメンバー。
 * 候補を権限の判定（authz の roomAccess）に通して、編集できる人だけに書く。上限を越える分は書かない。
 * 返すのは、書いた相手の数。
 */
export async function notifyQuestion(
  db: DrizzleD1Database,
  input: { artifactId: string; questionId: string; now: number },
): Promise<number> {
  const { artifactId, questionId, now } = input
  const [art] = await db
    .select({ ownerId: artifacts.ownerId, orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1)
  if (!art) return 0
  const liveEditShares = and(
    eq(shares.artifactId, artifactId),
    isNull(shares.revokedAt),
    eq(shares.role, 'editor'),
    isNull(shares.pinnedVersion),
    sql`(${shares.expiresAt} IS NULL OR ${shares.expiresAt} > ${now})`,
  )
  const max = NOTICE_LIMITS.questionRecipientsMax
  const shareRows = await db
    .select({ type: shares.subjectType, subjectId: shares.subjectId })
    .from(shares)
    .where(and(liveEditShares, inArray(shares.subjectType, ['user', 'org'])))
  const named = shareRows.flatMap((r) => (r.type === 'user' && r.subjectId ? [r.subjectId] : []))
  const orgWide = shareRows.some((r) => r.type === 'org' && r.subjectId === art.orgId)
  const members = orgWide
    ? (
        await db
          .select({ userId: orgMembers.userId })
          .from(orgMembers)
          .where(
            and(
              eq(orgMembers.orgId, art.orgId),
              isNull(orgMembers.removedAt),
              inArray(orgMembers.role, ['member', 'admin', 'owner']),
            ),
          )
          .orderBy(orgMembers.userId)
          .limit(max)
      ).map((r) => r.userId)
    : []
  const everyone = [...new Set([art.ownerId, ...named, ...members])]
  // 上限に当たったら、黙って切らずに記録に残す（どの文書かは出さない。数だけ）。
  if (everyone.length > max || members.length >= max) console.warn('question notice recipients capped at', max)
  const candidates = everyone.slice(0, max)
  const access = await roomAccess(db, artifactId, candidates, now)
  const editors = candidates.filter((id) => access.get(id)?.canEdit === true)
  if (editors.length === 0) return 0
  // 相手が多くても、束ねる値は少し（D1 は1文の値が100個まで）。ID は、ここで作った乱数。
  const pairs = JSON.stringify(editors.map((recipientId) => [crypto.randomUUID(), recipientId]))
  const j = sql.raw('"j"')
  await batchAll(db, [
    db
      .insert(notifications)
      .select(
        db
          .select(
            noticeColumns({
              id: sql`json_extract(${j}."value", '$[0]')`,
              recipientId: sql`json_extract(${j}."value", '$[1]')`,
              type: NOTICE_TYPE.question,
              artifactId: sql`${questions.artifactId}`,
              createdAt: now,
              questionId: sql`${questions.id}`,
            }),
          )
          .from(questions)
          .innerJoin(sql`json_each(${pairs}) AS ${j}`, sql`1 = 1`)
          .where(and(eq(questions.id, questionId), eq(questions.artifactId, artifactId))),
      )
      .onConflictDoNothing(),
    trimStatement(db, inJsonList(notifications.recipientId, editors)),
  ] as const)
  return editors.length
}

// ---------------------------------------------------------------------------------------------
// 読む・既読にする・片づける
// ---------------------------------------------------------------------------------------------

/** 一覧の1件（中身は入れない。題は、今の権限がある人にだけ）。 */
export interface NoticeView {
  id: string
  type: NoticeType | CommentNoticeType
  createdAt: number
  read: boolean
  /** 承認・質問が、もう待っていない（決まった・答えた・期限切れ）。返信は、いつも false。 */
  done: boolean
  artifact: { id: string; kind: StoredArtifactKind; title: string }
  /** 承認の知らせだけ（開く先 `/approvals/:id`）。 */
  approvalId: string | null
  /** コメントのメンション・エージェントの返信・コメントの知らせだけ（開く先で、そのスレッドを見せる）。 */
  threadId: string | null
}

/**
 * 自分あての知らせのうち、今の権限で見えるものの条件（`notifications` と `artifacts` を結んだ問い合わせに足す）。
 * 種類ごとに、知らせた時と同じ操作の権限を求める。知らない種類（room.damaged など）は出さない。
 */
function visibleNotices(person: Principal, now: number): SQL {
  const decide = visibleArtifacts(person, now, 'approval.decide').where
  const edit = visibleArtifacts(person, now, 'content.edit').where
  const read = visibleArtifacts(person, now, 'comment.read').where
  const view = visibleArtifacts(person, now, 'artifact.read').where
  // コメントのメンションは、そのコメントが今もある（消されていない）ときだけ。
  const liveComment = sql`EXISTS (SELECT 1 FROM ${comments} WHERE ${comments.id} = ${notifications.commentId}
    AND ${comments.deletedAt} IS NULL)`
  return and(
    eq(notifications.recipientId, person.userId),
    sql`(
      (${notifications.type} = ${NOTICE_TYPE.approval} AND ${notifications.approvalId} IS NOT NULL AND ${decide})
      OR (${notifications.type} = ${NOTICE_TYPE.question} AND ${notifications.questionId} IS NOT NULL AND ${edit})
      OR (${notifications.type} = ${NOTICE_TYPE.reply} AND ${read})
      OR (${notifications.type} = ${NOTICE_TYPE.mentionBody} AND ${view})
      OR (${notifications.type} = ${NOTICE_TYPE.mentionComment} AND ${notifications.commentId} IS NOT NULL
        AND ${liveComment} AND ${read})
    )`,
  ) as SQL
}

/** 一覧（新しい順）と、読んでいない数。 */
export async function listNotices(
  db: DrizzleD1Database,
  person: Principal,
  now: number,
): Promise<{ items: NoticeView[]; unread: number }> {
  const where = visibleNotices(person, now)
  const done = sql<number>`CASE
    WHEN ${notifications.type} = ${NOTICE_TYPE.approval}
      THEN NOT (${approvals.status} = 'pending' AND ${approvals.expiresAt} > ${now})
    WHEN ${notifications.type} = ${NOTICE_TYPE.question}
      THEN NOT (${questions.status} = 'pending' AND ${questions.expiresAt} > ${now})
    ELSE 0 END`
  const [rows, counted] = await batchAll(db, [
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
        approvalId: notifications.approvalId,
        threadId: notifications.threadId,
        artifactId: sql<string>`${artifacts.id}`.as('artifact_ref'),
        kind: artifacts.kind,
        title: artifacts.title,
        done: done.as('done'),
      })
      .from(notifications)
      .innerJoin(artifacts, eq(artifacts.id, notifications.artifactId))
      .leftJoin(approvals, eq(approvals.id, notifications.approvalId))
      .leftJoin(questions, eq(questions.id, notifications.questionId))
      .where(where)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(NOTICE_LIMITS.listMax),
    db
      .select({ n: sql<number>`count(*)`.as('n') })
      .from(notifications)
      .innerJoin(artifacts, eq(artifacts.id, notifications.artifactId))
      .where(and(where, isNull(notifications.readAt))),
  ] as const)
  const stored: NoticeView[] = rows.map((r) => ({
    id: r.id,
    type: r.type as NoticeType,
    createdAt: r.createdAt,
    read: r.readAt !== null,
    done: Number(r.done) === 1,
    artifact: { id: r.artifactId, kind: r.kind, title: r.title },
    approvalId: r.type === NOTICE_TYPE.approval ? r.approvalId : null,
    threadId: r.type === NOTICE_TYPE.mentionComment || r.type === NOTICE_TYPE.reply ? r.threadId : null,
  }))
  // コメントの知らせ（TM-3）は、読むときにコメントの表から作り、並べて混ぜる。
  const [derived, derivedUnread] = await Promise.all([
    listCommentNotices(db, person, now),
    countUnreadCommentNotices(db, person, now),
  ])
  const fromComments: NoticeView[] = derived.map((n) => ({
    id: commentNoticeId(n.type, n.threadId),
    type: n.type,
    createdAt: n.at,
    read: n.read,
    done: false,
    artifact: { id: n.artifactId, kind: n.kind, title: n.title },
    approvalId: null,
    threadId: n.threadId,
  }))
  const items = [...stored, ...fromComments]
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, NOTICE_LIMITS.listMax)
  return { items, unread: Number(counted[0]?.n ?? 0) + derivedUnread }
}

/** 読んでいない数だけ（印に使う。軽い問い合わせ）。 */
export async function countUnread(db: DrizzleD1Database, person: Principal, now: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(notifications)
    .innerJoin(artifacts, eq(artifacts.id, notifications.artifactId))
    .where(and(visibleNotices(person, now), isNull(notifications.readAt)))
  return Number(row?.n ?? 0) + (await countUnreadCommentNotices(db, person, now))
}

/**
 * 1つを既読にする。自分あてで、今の権限で見えるものだけ。見えなければ false（無いのと同じ）。
 * もう読んであれば、時刻は変えずに true。
 */
export async function markNoticeRead(
  db: DrizzleD1Database,
  person: Principal,
  id: string,
  now: number,
): Promise<boolean> {
  // コメントの知らせ（TM-3）は ID の形で分かる（`ct-…`・`cr-…`）。
  if (parseCommentNoticeId(id)) return markCommentNoticeRead(db, person, id, now)
  const visible = db
    .select({ id: notifications.id })
    .from(notifications)
    .innerJoin(artifacts, eq(artifacts.id, notifications.artifactId))
    .where(and(eq(notifications.id, id), visibleNotices(person, now)))
  const [, found] = await batchAll(db, [
    db
      .update(notifications)
      .set({ readAt: now })
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.recipientId, person.userId),
          isNull(notifications.readAt),
          inArray(notifications.id, visible),
        ),
      ),
    db
      .select({ id: notifications.id })
      .from(notifications)
      .innerJoin(artifacts, eq(artifacts.id, notifications.artifactId))
      .where(and(eq(notifications.id, id), visibleNotices(person, now))),
  ] as const)
  return found.length > 0
}

/** 自分あての知らせを、全部既読にする（見えないものも。中身を返さないので、漏れは無い）。 */
export async function markAllNoticesRead(db: DrizzleD1Database, userId: string, now: number): Promise<void> {
  await markAllCommentNoticesReadStatement(db, userId, now)
  await db
    .update(notifications)
    .set({ readAt: now })
    .where(
      and(
        eq(notifications.recipientId, userId),
        isNull(notifications.readAt),
        inArray(notifications.type, [...STORED_NOTICE_TYPES]),
      ),
    )
}

/** 片づけ（cron）。読んだものは keepReadDays、読んでいないものも keepDays を過ぎたら消す。room.damaged は触らない。 */
export async function sweepNotices(db: DrizzleD1Database, now: number): Promise<void> {
  const readBefore = now - NOTICE_LIMITS.keepReadDays * DAY_MS
  const anyBefore = now - NOTICE_LIMITS.keepDays * DAY_MS
  await db
    .delete(notifications)
    .where(
      and(
        inArray(notifications.type, [...STORED_NOTICE_TYPES]),
        or(
          lt(notifications.createdAt, anyBefore),
          and(isNotNull(notifications.readAt), lt(notifications.readAt, readBefore)),
        ),
      ),
    )
  await sweepCommentSeen(db, now)
}

// ---------------------------------------------------------------------------------------------
// プロジェクトの知らせ（T3b）
// ---------------------------------------------------------------------------------------------

/** 行の `snippet` の形（ID と数だけ）。 */
interface ProjectNoticeData {
  orgId: string
  projectId?: string
  /** 止まった・戻ったプロジェクトの数、または戻された項目の数。 */
  count: number
}

/** 知らせの行を、相手の問い合わせ（列 `uid`）から足す文。相手ごとに1行（ID は SQL で作る）。 */
function projectNoticeInsert(
  db: DrizzleD1Database,
  input: { type: ProjectNoticeType; data: ProjectNoticeData; actorUserId: string | null; now: number },
  recipients: SQL,
) {
  const snippet = JSON.stringify(input.data)
  return db.insert(notifications).select(sql`
    SELECT lower(hex(randomblob(16))), r."uid", ${input.type}, ${input.actorUserId}, NULL, NULL, NULL, ${snippet}, NULL,
      ${input.now}, NULL, NULL
    FROM (${recipients}) r`)
}

/**
 * 共有が止まった・戻った知らせ（SPEC_projects 5.5）。組織ごとに1人1つ: 相手は、組織の owner と、変わったプロジェクトの
 * 外されていないメンバー（組織に今も居る人。ゲストも）。前の、読んでいない「止まった」「戻った」の知らせ（同じ組織）は
 * 消してから足す（1人に1つ。やり直しても二重にしない）。`when` は「印が本当に変わる」条件（同じ batch の、印を書く文
 * より前に置く）。
 */
export function projectStateNoticeStatements(
  db: DrizzleD1Database,
  input: { orgId: string; projectIds: readonly string[]; type: 'paused' | 'resumed'; now: number; when: SQL },
): BatchItem<'sqlite'>[] {
  const ids = JSON.stringify(input.projectIds)
  const recipientsWhen = (when: SQL) => sql`
    SELECT ro."user_id" AS "uid" FROM "org_members" ro JOIN "users" ru ON ru."id" = ro."user_id"
    WHERE ro."org_id" = ${input.orgId} AND ro."role" = 'owner' AND ro."removed_at" IS NULL AND ru."is_active" = 1
      AND ${when}
    UNION
    SELECT rp."user_id" AS "uid" FROM "project_members" rp
    JOIN "org_members" rm ON rm."org_id" = ${input.orgId} AND rm."user_id" = rp."user_id" AND rm."removed_at" IS NULL
    JOIN "users" rpu ON rpu."id" = rp."user_id" AND rpu."is_active" = 1
    WHERE rp."removed_at" IS NULL AND rp."project_id" IN (SELECT "value" FROM json_each(${ids})) AND ${when}`
  const recipients = recipientsWhen(input.when)
  const sameOrg = and(
    inArray(notifications.type, [PROJECT_NOTICE_TYPE.paused, PROJECT_NOTICE_TYPE.resumed]),
    isNull(notifications.readAt),
    sql`json_valid(${notifications.snippet}) AND json_extract(${notifications.snippet}, '$.orgId') = ${input.orgId}`,
    sql`${notifications.recipientId} IN (SELECT "uid" FROM (${recipients}))`,
  )
  return [
    db.delete(notifications).where(sameOrg),
    projectNoticeInsert(
      db,
      {
        type: input.type === 'paused' ? PROJECT_NOTICE_TYPE.paused : PROJECT_NOTICE_TYPE.resumed,
        data: { orgId: input.orgId, count: input.projectIds.length },
        actorUserId: null,
        now: input.now,
      },
      recipients,
    ),
    // 上限の手入れは、印を書いた後に置かれるので、条件なしの相手で（多めに手入れしても害は無い）。
    trimStatement(db, sql`${notifications.recipientId} IN (SELECT "uid" FROM (${recipientsWhen(sql`1`)}))`),
  ]
}

/**
 * 共有に切り替えたとき、ほかの人の項目を直下へ戻した知らせ（持ち主へ。SPEC_projects 5.1）。`owners` は、持ち主ごとの戻した
 * 数（ごみ箱の中の項目は数えない）。`when` は「切り替えが入る」条件。
 */
export function itemsReturnedNoticeStatements(
  db: DrizzleD1Database,
  input: {
    orgId: string
    projectId: string
    actorUserId: string
    owners: ReadonlyMap<string, number>
    now: number
    when: SQL
  },
): BatchItem<'sqlite'>[] {
  const out: BatchItem<'sqlite'>[] = []
  for (const [ownerId, count] of input.owners) {
    if (count <= 0) continue
    out.push(
      projectNoticeInsert(
        db,
        {
          type: PROJECT_NOTICE_TYPE.itemsReturned,
          data: { orgId: input.orgId, projectId: input.projectId, count },
          actorUserId: input.actorUserId,
          now: input.now,
        },
        sql`SELECT ${ownerId} AS "uid" WHERE ${input.when}`,
      ),
    )
  }
  if (out.length > 0) {
    out.push(trimStatement(db, inArray(notifications.recipientId, [...input.owners.keys()])))
  }
  return out
}

/** プロジェクトの知らせの1件（中身は入れない。組織とプロジェクトの ID と数だけ）。 */
export interface ProjectNoticeView {
  id: string
  type: ProjectNoticeType
  createdAt: number
  read: boolean
  orgId: string
  projectId: string | null
  count: number
}

/**
 * 自分あてのプロジェクトの知らせ（新しい順）。今もその組織に居る（外されていない）ときだけ出す。口につなぐのは後の作業
 * （今の `GET /api/notifications` には混ぜない）。
 */
export async function listProjectNotices(db: DrizzleD1Database, userId: string): Promise<ProjectNoticeView[]> {
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
      snippet: notifications.snippet,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.recipientId, userId),
        inArray(notifications.type, [...PROJECT_NOTICE_TYPES]),
        sql`json_valid(${notifications.snippet})`,
        sql`EXISTS (SELECT 1 FROM ${orgMembers} WHERE ${orgMembers.userId} = ${userId}
          AND ${orgMembers.orgId} = json_extract(${notifications.snippet}, '$.orgId') AND ${orgMembers.removedAt} IS NULL)`,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(NOTICE_LIMITS.listMax)
  return rows.map((r) => {
    const data = JSON.parse(r.snippet ?? '{}') as Partial<ProjectNoticeData>
    return {
      id: r.id,
      type: r.type as ProjectNoticeType,
      createdAt: r.createdAt,
      read: r.readAt !== null,
      orgId: String(data.orgId ?? ''),
      projectId: typeof data.projectId === 'string' ? data.projectId : null,
      count: Number(data.count ?? 0),
    }
  })
}
