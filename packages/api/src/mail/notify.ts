// 通知メール（TM-3。SPEC v08 6.1・6.3 の TM-3 の行、2a 章 X19）。毎分の定期実行（cron/mail-send.ts）が、送る前に呼ぶ。
//
// 送る種類（どれも、アプリの中の知らせと**同じ元**から作る）:
//   mention  … メンションされた（知らせの行 mention.body・mention.comment）
//   reply    … 自分のコメントに返信が付いた（行 agent.replied と、コメントの表から作る comment.reply）
//   approval … 承認を頼まれた（行 approval.requested。まだ待っているものだけ）
//   question … 質問のカードが出た（行 question.asked。まだ待っているものだけ）
//   comment  … 自分が持ち主の文書などに、新しいスレッドが付いた（コメントの表から作る comment.thread。X19）
//
// まとめ方（10 分のまとめ）:
// - 時刻を 10 分の区切りに分け、**閉じた区切り**だけを読む（閉じてから 1 分待つ。書き込みの遅れの分）。
// - 同じ人・同じ種類・同じ文書・同じスレッド（スレッドの無いものと、新しいスレッドの知らせは文書ごと）・同じ区切りは、メール1通。
//   印（dedupeKey）が区切りを含むので、同じ区切りを何度読んでも、二重にならない（定期実行が重なっても）。
// - 読むのは、閉じてから `lookbackMs` の間の区切り（定期実行が少し止まっても拾う。それより前は送らない。
//   アプリの中の知らせは残る）。
//
// 送らないもの（どれも、入れる前に確かめ、送る直前に deliver.ts がもう一度権限を見る）:
// - アプリの中で、もう読んだもの（行の既読、コメントの知らせの既読の印）。
// - 受け取る人が、今それを見られない（共有を外された・組織から外された・ごみ箱）。権限は、アプリの中の知らせと同じ操作で見る。
// - 自分のしたこと（人として自分が書いたもの）。エージェントのしたことは、自分の鍵のエージェントでも知らせる。
// - 種類ごとに止めたもの（設定の画面・止めるリンク。mail_blocks。enqueueMail が見る）。
// - 済んだ承認・質問、消されたコメントのメンション。
//
// メールに中身を入れない（TM-1 の決め）: 表に入れるのは ID・ひな形・開く道だけ。題は送る時に、受け取る人の権限で見たときだけ。
// エージェントのしたことは、したことの主を空（actorUserId = null）にして入れ、ひな形が「エージェント」と書く
// （鍵の持ち主の名前を、エージェントの名前として出さない）。

import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ArtifactAction } from '@app/shared'
import { authorize } from '../authz'
import { COMMENT_NOTICE, type CommentNoticeType, commentNoticeSeenAt } from '../db/comment-notices'
import { NOTICE_TYPE } from '../db/notifications'
import type { StoredArtifactKind } from '../db/schema'
import { type MailEnv, readMailConfig } from './config'
import { type EnqueueResult, enqueueMail } from './outbox'
import { type MailLocale, mailLocaleOf } from './locale'
import type { MailTemplate } from './templates'

export const NOTIFY_MAIL = {
  /** まとめる区切り（10 分）。 */
  windowMs: 10 * 60_000,
  /** 区切りが閉じてから読むまでの待ち（書き込みの遅れの分）。 */
  graceMs: 60_000,
  /** 閉じた区切りを、この間まで読み直す（定期実行が止まった分を拾う）。 */
  lookbackMs: 60 * 60_000,
  /** 1回に入れるメールの上限（残りは次の回に）。 */
  maxPerRun: 200,
} as const

/** 知らせの種類 → メールの種類・ひな形・送る前に見る操作。 */
const KINDS = {
  [NOTICE_TYPE.mentionBody]: { category: 'mention', template: 'notify.mention', action: 'artifact.read' },
  [NOTICE_TYPE.mentionComment]: { category: 'mention', template: 'notify.mention', action: 'comment.read' },
  [NOTICE_TYPE.reply]: { category: 'reply', template: 'notify.reply', action: 'comment.read' },
  [COMMENT_NOTICE.reply]: { category: 'reply', template: 'notify.reply', action: 'comment.read' },
  [NOTICE_TYPE.approval]: { category: 'approval', template: 'notify.approval', action: 'approval.decide' },
  [NOTICE_TYPE.question]: { category: 'question', template: 'notify.question', action: 'content.edit' },
  [COMMENT_NOTICE.thread]: { category: 'comment', template: 'notify.comment', action: 'comment.read' },
} as const satisfies Record<string, { category: string; template: MailTemplate; action: ArtifactAction }>
type SourceType = keyof typeof KINDS

/** 知らせの元の1つ（行か、コメントの表から作ったもの）。 */
interface Source {
  recipientId: string
  type: SourceType
  orgId: string
  artifactId: string
  kind: StoredArtifactKind
  threadId: string | null
  approvalId: string | null
  at: number
  /** 人のしたこと: その人。エージェントのしたこと: null。 */
  actorUserId: string | null
}

export interface NotifyReport {
  /** 読んだ知らせの元の数。 */
  sources: number
  queued: number
  /** 前の回に入れた（同じ区切り）。 */
  already: number
  /** アプリで読んだ・権限が無い・止めた・上限など。 */
  skipped: number
}

/** 種類ごとの、送る前に見る操作（deliver.ts の確かめと同じ）。 */
export const notifyActionFor = (type: SourceType): ArtifactAction => KINDS[type].action

/** 区切りの番号。 */
export const windowOf = (at: number) => Math.floor(at / NOTIFY_MAIL.windowMs)

/** 文書などを開く道（web の lib/kinds.ts の KIND_UI の道と同じ）。 */
export function artifactPath(kind: StoredArtifactKind, id: string): string {
  const prefix = kind === 'board' ? 'b' : kind === 'slides' ? 'l' : 'd'
  return `/${prefix}/${encodeURIComponent(id)}`
}

type Raw = {
  recipient_id: string
  type: string
  org_id: string
  artifact_id: string
  kind: StoredArtifactKind
  thread_id: string | null
  approval_id: string | null
  at: number
  actor_via: string | null
  actor_user_id: string | null
}

/** 区切り [from, to) の知らせの元を、全部の人について読む。 */
export async function readSources(db: DrizzleD1Database, from: number, to: number, now: number): Promise<Source[]> {
  const stored = sql`
    SELECT "n"."recipient_id", "n"."type", "a"."org_id", "a"."id" AS "artifact_id", "a"."kind_v2" AS "kind",
      "n"."thread_id", "n"."approval_id", "n"."created_at" AS "at",
      COALESCE("c"."actor_via", "ap"."actor_via", "q"."actor_via", 'session') AS "actor_via",
      CASE WHEN "c"."id" IS NOT NULL THEN "c"."actor_user_id"
        WHEN "ap"."id" IS NOT NULL THEN "ap"."actor_user_id"
        WHEN "q"."id" IS NOT NULL THEN "q"."actor_user_id"
        ELSE "n"."actor_user_id" END AS "actor_user_id"
    FROM "notifications" "n"
    INNER JOIN "artifacts" "a" ON "a"."id" = "n"."artifact_id"
    LEFT JOIN "comments" "c" ON "c"."id" = "n"."comment_id"
    LEFT JOIN "approvals" "ap" ON "ap"."id" = "n"."approval_id"
    LEFT JOIN "questions" "q" ON "q"."id" = "n"."question_id"
    WHERE "n"."created_at" >= ${from} AND "n"."created_at" < ${to}
      AND "n"."read_at" IS NULL
      AND (
        ("n"."type" = ${NOTICE_TYPE.mentionBody})
        OR ("n"."type" = ${NOTICE_TYPE.mentionComment} AND "c"."id" IS NOT NULL AND "c"."deleted_at" IS NULL)
        OR ("n"."type" = ${NOTICE_TYPE.reply})
        OR ("n"."type" = ${NOTICE_TYPE.approval} AND "ap"."status" = 'pending' AND "ap"."expires_at" > ${now})
        OR ("n"."type" = ${NOTICE_TYPE.question} AND "q"."status" = 'pending' AND "q"."expires_at" > ${now})
      )`

  // 新しいスレッド（スレッドの最初のコメントが、この区切りに付いた）→ 持ち主へ。
  const threads = sql`
    SELECT "a"."owner_id" AS "recipient_id", ${COMMENT_NOTICE.thread} AS "type", "a"."org_id", "a"."id" AS "artifact_id",
      "a"."kind_v2" AS "kind", "t"."id" AS "thread_id", NULL AS "approval_id", "c"."created_at" AS "at",
      "c"."actor_via", "c"."actor_user_id"
    FROM "comments" "c"
    INNER JOIN "comment_threads" "t" ON "t"."id" = "c"."thread_id"
    INNER JOIN "artifacts" "a" ON "a"."id" = "t"."artifact_id"
    WHERE "c"."created_at" >= ${from} AND "c"."created_at" < ${to} AND "c"."deleted_at" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "comments" "p" WHERE "p"."thread_id" = "c"."thread_id"
        AND ("p"."created_at" < "c"."created_at" OR ("p"."created_at" = "c"."created_at" AND "p".rowid < "c".rowid)))
      AND NOT ("c"."actor_via" = 'session' AND "c"."actor_user_id" = "a"."owner_id")
      AND NOT EXISTS (SELECT 1 FROM "notifications" "nm" WHERE "nm"."recipient_id" = "a"."owner_id"
        AND "nm"."type" = 'mention.comment' AND "nm"."comment_id" = "c"."id")`

  // 返信（この区切りに付いたコメント）→ そのスレッドに、それより前に人として書いた人へ。
  // その人がこのコメントより後に書いていれば、見たものとして送らない（アプリの中の知らせと同じ決め）。
  // 前後は（時刻、rowid）の順。同じミリ秒は入れた順（TF-8。ID は乱数なので順に使わない）。
  const replies = sql`
    SELECT DISTINCT "m"."actor_user_id" AS "recipient_id", ${COMMENT_NOTICE.reply} AS "type", "a"."org_id",
      "a"."id" AS "artifact_id", "a"."kind_v2" AS "kind", "t"."id" AS "thread_id", NULL AS "approval_id",
      "c"."created_at" AS "at", "c"."actor_via", "c"."actor_user_id"
    FROM "comments" "c"
    INNER JOIN "comment_threads" "t" ON "t"."id" = "c"."thread_id"
    INNER JOIN "artifacts" "a" ON "a"."id" = "t"."artifact_id"
    INNER JOIN "comments" "m" ON "m"."thread_id" = "t"."id" AND "m"."id" <> "c"."id" AND "m"."actor_via" = 'session'
      AND "m"."deleted_at" IS NULL
      AND ("m"."created_at" < "c"."created_at" OR ("m"."created_at" = "c"."created_at" AND "m".rowid < "c".rowid))
    WHERE "c"."created_at" >= ${from} AND "c"."created_at" < ${to} AND "c"."deleted_at" IS NULL
      AND NOT ("c"."actor_via" = 'session' AND "c"."actor_user_id" = "m"."actor_user_id")
      AND NOT EXISTS (SELECT 1 FROM "comments" "m3" WHERE "m3"."thread_id" = "t"."id" AND "m3"."actor_via" = 'session'
        AND "m3"."actor_user_id" = "m"."actor_user_id"
        AND ("m3"."created_at" > "c"."created_at" OR ("m3"."created_at" = "c"."created_at" AND "m3".rowid > "c".rowid)))
      AND NOT EXISTS (SELECT 1 FROM "notifications" "nm" WHERE "nm"."recipient_id" = "m"."actor_user_id"
        AND "nm"."type" = 'mention.comment' AND "nm"."comment_id" = "c"."id")
      AND NOT ("c"."actor_via" <> 'session' AND "t"."sent_to_agent_by" = "m"."actor_user_id"
        AND "t"."sent_to_agent_at" IS NOT NULL)`

  const rows = await db.all<Raw>(sql`${stored} UNION ALL ${threads} UNION ALL ${replies} ORDER BY "at", "type"`)
  return rows.flatMap((r) => {
    if (!Object.hasOwn(KINDS, r.type) || !r.recipient_id) return []
    return [
      {
        recipientId: r.recipient_id,
        type: r.type as SourceType,
        orgId: r.org_id,
        artifactId: r.artifact_id,
        kind: r.kind,
        threadId: r.thread_id,
        approvalId: r.approval_id,
        at: Number(r.at),
        actorUserId: r.actor_via === 'session' ? r.actor_user_id : null,
      },
    ]
  })
}

interface Group {
  key: string
  last: Source
}

/** まとめの印（同じ人・種類・文書・スレッド・区切りは1つ）。 */
export function groupKey(s: Source): string {
  const category = KINDS[s.type].category
  // 新しいスレッドは、文書ごとに1通（短い間にスレッドを次々に作られても、持ち主にスレッドの数だけ送らない。レビュー1）。
  const thread = category === 'comment' ? '-' : (s.threadId ?? '-')
  return `n:${s.recipientId}:${category}:${s.artifactId}:${thread}:${windowOf(s.at)}`
}

/** 閉じた区切りの知らせを、まとめてメールの表に入れる。メールが無い配置（none）では、何もしない。 */
export async function enqueueNoticeMails(db: DrizzleD1Database, env: MailEnv, now: number): Promise<NotifyReport> {
  const report: NotifyReport = { sources: 0, queued: 0, already: 0, skipped: 0 }
  const config = readMailConfig(env)
  if (!config.ok || config.config.provider === 'none') return report

  const to = windowOf(now - NOTIFY_MAIL.graceMs) * NOTIFY_MAIL.windowMs
  const from = to - NOTIFY_MAIL.lookbackMs
  const sources = await readSources(db, from, to, now)
  report.sources = sources.length

  // コメントの知らせは、アプリで読んだ印を、まとめる前に1つずつ見る（行の知らせは、問い合わせで既読を除いた）。
  const unseen: Source[] = []
  for (const s of sources) {
    if (s.type === COMMENT_NOTICE.thread || s.type === COMMENT_NOTICE.reply) {
      if (!s.threadId) continue
      const seen = await commentNoticeSeenAt(db, s.recipientId, s.type as CommentNoticeType, s.threadId)
      if (seen >= s.at) {
        report.skipped++
        continue
      }
    }
    unseen.push(s)
  }

  // まとめる（区切りの中で一番新しいものを残す。開く道・したことの主は、それから）。
  const groups = new Map<string, Group>()
  for (const s of unseen) {
    const key = groupKey(s)
    const g = groups.get(key)
    if (!g || s.at >= g.last.at) groups.set(key, { key, last: s })
  }
  if (groups.size === 0) return report

  // 前の回に入れたものを、まとめて除く（1回の問い合わせ。D1 の値の数に当たらないように JSON で渡す）。
  const keys = [...groups.keys()]
  const done = new Set<string>()
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = JSON.stringify(keys.slice(i, i + 500))
    const rows = await db.all<{ k: string }>(
      sql`SELECT "dedupe_key" AS "k" FROM "mail_outbox" WHERE "dedupe_key" IN (SELECT "value" FROM json_each(${chunk}))`,
    )
    for (const r of rows) done.add(r.k)
  }

  const locales = await readLocales(db, [...new Set([...groups.values()].map((g) => g.last.recipientId))])
  const pending = [...groups.values()]
    .filter((g) => {
      if (done.has(g.key)) {
        report.already++
        return false
      }
      return true
    })
    .sort((a, b) => a.last.at - b.last.at)

  for (const g of pending) {
    if (report.queued >= NOTIFY_MAIL.maxPerRun) break
    const s = g.last
    // 受け取る人が、今それを見られるか（送る直前に、deliver.ts がもう一度見る）。
    const action = notifyActionFor(s.type)
    const decision = await authorize(db, { via: 'session', userId: s.recipientId }, s.artifactId, action, now)
    if (!decision.ok) {
      report.skipped++
      continue
    }
    const kind = KINDS[s.type]
    const result: EnqueueResult = await enqueueMail(db, env, {
      orgId: s.orgId,
      template: kind.template,
      locale: locales.get(s.recipientId) ?? 'en',
      to: { userId: s.recipientId },
      actorUserId: s.actorUserId,
      artifactId: s.artifactId,
      check: { userId: s.recipientId, artifactAction: action },
      linkPath:
        s.type === NOTICE_TYPE.approval && s.approvalId
          ? `/approvals/${encodeURIComponent(s.approvalId)}`
          : artifactPath(s.kind, s.artifactId),
      dedupeKey: g.key,
      now,
    })
    if (result.status === 'queued') report.queued++
    else if (result.status === 'duplicate') report.already++
    else if (result.status === 'off') return report
    else report.skipped++
  }
  return report
}

/** メールの言葉（`users.preferences.mailLocale`。10 の言語。無ければ英語。SPEC_i18n_v01 4.5 M2）。 */
async function readLocales(db: DrizzleD1Database, userIds: string[]): Promise<Map<string, MailLocale>> {
  const out = new Map<string, MailLocale>()
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = JSON.stringify(userIds.slice(i, i + 500))
    const rows = await db.all<{ id: string; locale: string | null }>(
      sql`SELECT "id", json_extract("preferences", '$.mailLocale') AS "locale" FROM "users"
        WHERE "id" IN (SELECT "value" FROM json_each(${chunk}))`,
    )
    for (const r of rows) out.set(r.id, mailLocaleOf(r.locale, 'notify'))
  }
  return out
}
