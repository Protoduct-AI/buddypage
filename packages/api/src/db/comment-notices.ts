// コメントの相手への知らせ（TM-3。SPEC v08 2a 章 X19）。アプリの中の知らせ（T2b-1）に足す2つ:
//   comment.thread … 自分が持ち主の文書などに、新しいスレッドが付いた → 持ち主へ
//   comment.reply  … 自分が書いた（コメントした）スレッドに、返信が付いた（人でも、エージェントでも） → その人へ
//
// 作り方（X19 の決め。T2b-1 と同じ）:
// - **書きためない。** 知らせの行は作らず、読むときに、コメントの表から作る（コメントの経路は触らない）。
// - 中身を入れない（種類・時刻・文書とスレッドの ID だけ。題は、今の権限がある人にだけ）。
// - **権限は、読むたびに確かめる**（`comment.read`。共有を外された人・組織から外された人・ごみ箱の中のものは出ない）。
// - **自分のしたことは、自分に知らせない**（人として自分が書いたもの。自分の鍵のエージェントが書いたものは、
//   エージェントのしたこととして知らせる。「エージェントの返信も知らせる」）。
// - 同じものを2つ出さない: そのコメントでメンションされた人には `mention.comment` だけ。「エージェントに送った」
//   スレッドのエージェントの返信は、送った人には `agent.replied` だけ。
// - 1つのスレッドで1つ（返信が何件来ても、読んでいない返信の1つにまとめる。時刻は一番新しい返信）。
// - 「返信」は、その人が**最後に書いた後**のコメント（自分で返信したら、それより前の返信は見たものとする）。前後は
//   （時刻、rowid）の順（同じミリ秒は入れた順。コメントの一覧と同じ。TF-8: 前は同じミリ秒を知らせる側に倒していて、
//   先に書かれた持ち主のコメントが、後から書いた人への「返信」になっていた）。
// - 消されたコメントは数えない。新しいスレッドは、生きているコメントが1つも無ければ出さない。
// - 既読は、印の行（`comment.seen`）で持つ。1つを読んだら `cs:<人>:<t|r>:<スレッド>`、全部を読んだら `cs:<人>:all`
//   （時刻より古いものは既読）。印は中身を持たない。`keepDays` を過ぎた印は片づけで消す（それより古い知らせは出ないため）。
// - 出すのは `keepDays` 日の間に付いたものだけ（読む問い合わせの範囲を限る）。

import { sql, type SQL } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Principal, visibleArtifacts } from '../authz'
import type { StoredArtifactKind } from './schema'

export const COMMENT_NOTICE = {
  thread: 'comment.thread',
  reply: 'comment.reply',
} as const
export type CommentNoticeType = (typeof COMMENT_NOTICE)[keyof typeof COMMENT_NOTICE]

/** 既読の印の種類（一覧にも数にも出ない）。 */
export const COMMENT_SEEN = 'comment.seen'

export const COMMENT_NOTICE_LIMITS = {
  /** この日数より前のコメントは、知らせにしない。 */
  keepDays: 30,
  /** 一覧に出す数の上限。 */
  listMax: 100,
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/** 知らせの ID（道の形 `[A-Za-z0-9_-]` に収まる。スレッドの ID は乱数の UUID）。 */
export const commentNoticeId = (type: CommentNoticeType, threadId: string) =>
  `${type === COMMENT_NOTICE.thread ? 'ct' : 'cr'}-${threadId}`

/** 知らせの ID を読む。形が違えば null。 */
export function parseCommentNoticeId(id: string): { type: CommentNoticeType; threadId: string } | null {
  const m = /^(ct|cr)-([A-Za-z0-9_-]{1,61})$/.exec(id)
  if (!m) return null
  return { type: m[1] === 'ct' ? COMMENT_NOTICE.thread : COMMENT_NOTICE.reply, threadId: m[2] as string }
}

const seenId = (userId: string, type: CommentNoticeType, threadId: string) =>
  `cs:${userId}:${type === COMMENT_NOTICE.thread ? 't' : 'r'}:${threadId}`
const seenAllId = (userId: string) => `cs:${userId}:all`

export interface CommentNoticeRow {
  type: CommentNoticeType
  threadId: string
  artifactId: string
  kind: StoredArtifactKind
  title: string
  /** 一番新しいコメントの時刻。 */
  at: number
  read: boolean
}

/** 人 `p`（SQL の値）が、コメント `c` を、人として自分で書いたか。 */
const selfWrote = (c: string, p: SQL) =>
  sql`(${sql.raw(c)}."actor_via" = 'session' AND ${sql.raw(c)}."actor_user_id" = ${p})`

/**
 * コメント `c`（別名）を、人 `p` に知らせない理由（メンション・エージェントの返信で、もう知らせた）。
 * `t` はスレッドの別名。
 */
function coveredElsewhere(c: string, t: string, p: SQL): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM "notifications" "nm" WHERE "nm"."recipient_id" = ${p} AND "nm"."type" = 'mention.comment'
      AND "nm"."comment_id" = ${sql.raw(c)}."id")
    OR (${sql.raw(c)}."actor_via" <> 'session' AND ${sql.raw(t)}."sent_to_agent_by" = ${p}
      AND ${sql.raw(t)}."sent_to_agent_at" IS NOT NULL)
  )`
}

/** スレッド `t` の最初のコメントの ID（時刻、同じ時刻は入れた順 = rowid。ID は乱数なので順に使わない）。 */
const rootCommentId = (t: string) =>
  sql.raw(
    `(SELECT "r"."id" FROM "comments" "r" WHERE "r"."thread_id" = ${t}."id" ORDER BY "r"."created_at", "r".rowid LIMIT 1)`,
  )

/**
 * 人 `person` あての、コメントの知らせ（権限で絞った後）の問い合わせ。列: type, thread_id, artifact_id, kind, title, at, read。
 * 新しい順。`onlyUnread` なら読んでいないものだけ。
 */
function commentNoticeQuery(person: Principal, now: number, o: { onlyUnread: boolean; limit: number | null }): SQL {
  const p = sql`${person.userId}`
  const since = now - COMMENT_NOTICE_LIMITS.keepDays * DAY_MS
  const visible = visibleArtifacts(person, now, 'comment.read').where
  const seenAll = sql`COALESCE((SELECT "read_at" FROM "notifications" WHERE "id" = ${seenAllId(person.userId)}), 0)`
  const seenOne = (prefix: 't' | 'r') =>
    sql`COALESCE((SELECT "read_at" FROM "notifications" WHERE "id" = ('cs:' || ${person.userId} || ${`:${prefix}:`} || "t"."id")), 0)`

  // 新しいスレッド（持ち主へ）。時刻はスレッドを作った時。
  const threads = sql`
    SELECT 'comment.thread' AS "type", "t"."id" AS "thread_id", "t"."artifact_id" AS "artifact_id",
      "t"."created_at" AS "at", (${seenOne('t')}) AS "seen"
    FROM "comment_threads" "t"
    INNER JOIN "artifacts" ON "artifacts"."id" = "t"."artifact_id"
    WHERE "artifacts"."owner_id" = ${p}
      AND "t"."created_at" > ${since}
      AND NOT ${selfWrote('"t"', p)}
      AND EXISTS (SELECT 1 FROM "comments" "lc" WHERE "lc"."thread_id" = "t"."id" AND "lc"."deleted_at" IS NULL)
      AND NOT EXISTS (SELECT 1 FROM "notifications" "nm" WHERE "nm"."recipient_id" = ${p}
        AND "nm"."type" = 'mention.comment' AND "nm"."comment_id" = ${rootCommentId('"t"')})
      AND ${visible}`

  // 返信（そのスレッドに、人として書いたことのある人へ）。最後に書いた後のコメントだけ。
  const replies = sql`
    SELECT 'comment.reply' AS "type", "t"."id" AS "thread_id", "t"."artifact_id" AS "artifact_id",
      MAX("c"."created_at") AS "at", (${seenOne('r')}) AS "seen"
    FROM "comment_threads" "t"
    INNER JOIN "artifacts" ON "artifacts"."id" = "t"."artifact_id"
    INNER JOIN "comments" "c" ON "c"."thread_id" = "t"."id"
    WHERE "t"."id" IN (SELECT "m"."thread_id" FROM "comments" "m" WHERE "m"."actor_user_id" = ${p}
        AND "m"."actor_via" = 'session' AND "m"."deleted_at" IS NULL)
      AND "c"."deleted_at" IS NULL
      AND "c"."created_at" > ${since}
      AND NOT EXISTS (SELECT 1 FROM "comments" "m2" WHERE "m2"."thread_id" = "t"."id"
        AND "m2"."actor_user_id" = ${p} AND "m2"."actor_via" = 'session'
        AND ("m2"."created_at" > "c"."created_at" OR ("m2"."created_at" = "c"."created_at" AND "m2".rowid > "c".rowid)))
      AND NOT ${selfWrote('"c"', p)}
      AND NOT ${coveredElsewhere('"c"', '"t"', p)}
      AND ${visible}
    GROUP BY "t"."id"`

  const unread = sql`("u"."at" > "u"."seen" AND "u"."at" > ${seenAll})`
  return sql`
    SELECT "u"."type", "u"."thread_id", "u"."artifact_id", "a"."kind_v2" AS "kind", "a"."title" AS "title", "u"."at",
      CASE WHEN ${unread} THEN 0 ELSE 1 END AS "read"
    FROM (${threads} UNION ALL ${replies}) "u"
    INNER JOIN "artifacts" "a" ON "a"."id" = "u"."artifact_id"
    ${o.onlyUnread ? sql`WHERE ${unread}` : sql``}
    ORDER BY "u"."at" DESC, "u"."thread_id" DESC
    ${o.limit === null ? sql`` : sql`LIMIT ${o.limit}`}`
}

type RawRow = {
  type: string
  thread_id: string
  artifact_id: string
  kind: StoredArtifactKind
  title: string
  at: number
  read: number
}

/** 自分あての、コメントの知らせ（新しい順。最大 listMax）。 */
export async function listCommentNotices(
  db: DrizzleD1Database,
  person: Principal,
  now: number,
): Promise<CommentNoticeRow[]> {
  if (person.via !== 'session') return []
  const rows = await db.all<RawRow>(
    commentNoticeQuery(person, now, { onlyUnread: false, limit: COMMENT_NOTICE_LIMITS.listMax }),
  )
  return rows.map((r) => ({
    type: r.type as CommentNoticeType,
    threadId: r.thread_id,
    artifactId: r.artifact_id,
    kind: r.kind,
    title: r.title,
    at: Number(r.at),
    read: Number(r.read) === 1,
  }))
}

/** 読んでいない、コメントの知らせの数。 */
export async function countUnreadCommentNotices(
  db: DrizzleD1Database,
  person: Principal,
  now: number,
): Promise<number> {
  if (person.via !== 'session') return 0
  const rows = await db.all<{ n: number }>(
    sql`SELECT count(*) AS "n" FROM (${commentNoticeQuery(person, now, { onlyUnread: true, limit: null })})`,
  )
  return Number(rows[0]?.n ?? 0)
}

/**
 * 1つを既読にする（今の権限で見えるものだけ。見えなければ false）。印の時刻は今（それまでのコメントは既読）。
 */
export async function markCommentNoticeRead(
  db: DrizzleD1Database,
  person: Principal,
  id: string,
  now: number,
): Promise<boolean> {
  const parsed = parseCommentNoticeId(id)
  if (!parsed || person.via !== 'session') return false
  const all = await listCommentNotices(db, person, now)
  const found = all.find((n) => n.type === parsed.type && n.threadId === parsed.threadId)
  if (!found) {
    // 一覧の上限の外にあるものも、見えるなら既読にできるように、1つだけ確かめる。
    const one = await db.all<RawRow>(
      sql`SELECT * FROM (${commentNoticeQuery(person, now, { onlyUnread: false, limit: null })}) "x"
        WHERE "x"."type" = ${parsed.type} AND "x"."thread_id" = ${parsed.threadId} LIMIT 1`,
    )
    if (one.length === 0) return false
    await writeSeen(db, person.userId, parsed.type, parsed.threadId, one[0]?.artifact_id ?? null, now)
    return true
  }
  if (!found.read) await writeSeen(db, person.userId, parsed.type, parsed.threadId, found.artifactId, now)
  return true
}

async function writeSeen(
  db: DrizzleD1Database,
  userId: string,
  type: CommentNoticeType,
  threadId: string,
  artifactId: string | null,
  at: number,
) {
  await db.run(sql`
    INSERT INTO "notifications" ("id", "recipient_id", "type", "artifact_id", "thread_id", "read_at", "created_at")
    VALUES (${seenId(userId, type, threadId)}, ${userId}, ${COMMENT_SEEN}, ${artifactId}, ${threadId}, ${at}, ${at})
    ON CONFLICT ("id") DO UPDATE SET "read_at" = MAX("notifications"."read_at", excluded."read_at"),
      "created_at" = excluded."created_at"`)
}

/** 全部を既読にする印（今より前のコメントの知らせは、全部既読）。 */
export function markAllCommentNoticesReadStatement(db: DrizzleD1Database, userId: string, now: number) {
  return db.run(sql`
    INSERT INTO "notifications" ("id", "recipient_id", "type", "read_at", "created_at")
    VALUES (${seenAllId(userId)}, ${userId}, ${COMMENT_SEEN}, ${now}, ${now})
    ON CONFLICT ("id") DO UPDATE SET "read_at" = MAX("notifications"."read_at", excluded."read_at"),
      "created_at" = excluded."created_at"`)
}

/**
 * 人 `userId` が、スレッド `threadId` の、この種類の知らせを、時刻 `at` までに読んだか（メールのまとめが、
 * アプリで読んだ分を送らないために使う）。
 */
export async function commentNoticeSeenAt(
  db: DrizzleD1Database,
  userId: string,
  type: CommentNoticeType,
  threadId: string,
): Promise<number> {
  const rows = await db.all<{ at: number | null }>(sql`
    SELECT MAX(COALESCE((SELECT "read_at" FROM "notifications" WHERE "id" = ${seenId(userId, type, threadId)}), 0),
      COALESCE((SELECT "read_at" FROM "notifications" WHERE "id" = ${seenAllId(userId)}), 0)) AS "at"`)
  return Number(rows[0]?.at ?? 0)
}

/** 片づけ（cron）。keepDays を過ぎた印を消す（それより古いコメントは、知らせにならないため）。 */
export async function sweepCommentSeen(db: DrizzleD1Database, now: number): Promise<void> {
  await db.run(
    sql`DELETE FROM "notifications" WHERE "type" = ${COMMENT_SEEN} AND "read_at" < ${now - COMMENT_NOTICE_LIMITS.keepDays * DAY_MS}`,
  )
}
