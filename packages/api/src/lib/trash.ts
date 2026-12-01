// ごみ箱の決まりと、完全に消す処理（SPEC 5.2「30日後に、定期の処理が D1・R2・Durable Object の中身を消す」）。
// 定期実行（cron/trash-purge.ts）と、持ち主が自分で消す道（routes/artifacts.ts の `DELETE /api/trash/:id`）が使う。
//
// 元にしたもの: Glance の packages/api/src/lib/retention.ts（古い行を、日ごとの定期実行で消す作り。MIT。
// NOTICE の 1.1）。消す相手は、利用状況の記録から、ごみ箱の中の文書・ボードに変わった。
//
// 1つを消す順番（`purgeArtifact`）:
//   1. 部屋に知らせる（部屋が、接続を止めて、自分の保存を消す。中身は T1-4a・T1-4b）。
//   2. R2 の中身を消す（その文書・ボードだけが指しているもの）。
//   3. D1 の行を消す（付いている行は、外部キーで一緒に消える）。監査の記録を、同じ取引で足す。
// **D1 の行を最後に消す。** 途中で落ちても、行が残っているので、次の回が 1 からやり直せる
// （1 と 2 は、何回しても同じ結果になる）。先に行を消すと、R2 の鍵が分からなくなり、中身が残る。
//
// 削除を始める前に、D1 で deleted_at を削除中の値に変える。戻す SQL は実際の削除時刻だけを対象に
// するため、同時に操作されても、先に書けた方だけが通る。途中で失敗した行には削除中の印が残り、次の回も拾う。
//
// **1つの中身が、1回の予算に収まらないとき**（fix 58）: R2 の中身は、版は番号の順、添付は ID の順に、1000 個ずつ
// 消す（lib/storage.ts の `deleteArtifactObjects`）。予算（`maxCalls`）に届きそうになったら、そこで止め、
// どこまで消したか（版の番号・添付の ID・真偽と、消した数）を、文書の行の `purge_progress` に書く。次の回は、
// 印付けと同じ文でそれを読み、続きから消す（削除中の印は、今の作りのまま）。読めない形なら、はじめから消す
// （何回消しても同じ結果）。**監査の記録は、処理の入力にしない**（仕様設計の決め）。監査に足すのは、消し始めた
// こと（`stage: 'started'`。続きの位置がまだ無いときの、最初の印付けと同じ batch）と、終わったこと
// （`stage: 'done'`。消した数の合計）だけ。回ごとの途中の記録は足さない。

import { type SQL, and, eq, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ActorColumns } from '../db/actor'
import { artifacts } from '../db/schema'
import type { RoomNotice } from '../room/notify'
import { auditWhenStatement } from './audit'
import { D1_MAX_IN, batchAll } from './d1'
import {
  deleteArtifactObjects,
  deleteRoomQuarantine,
  OBJECTS_CURSOR_START,
  type ObjectsCursor,
  PURGE_CLAIMED,
  toObjectsCursor,
} from './storage'

const DAY_MS = 24 * 60 * 60 * 1000

/** ごみ箱に置いておく長さ（SPEC 5.2）。 */
export const TRASH_RETENTION_MS = 30 * DAY_MS
/**
 * 1回の定期実行で、外へ出してよい要求（D1・R2・部屋への呼び出し）の数（fix 3。案）。Workers の無料の枠は、1回の
 * 呼び出しで 50 まで（"A subrequest is any request a Worker makes using the Fetch API or to Cloudflare services
 * like R2, KV, or D1." https://developers.cloudflare.com/workers/platform/limits/ ）。冪等キーの掃除と、ゆとりの分を残す。
 * 前は「1回 6件」の固定で、1日に7件以上ごみ箱に入ると積み残しが増え続けた。今は、この予算に収まるだけ消す。
 */
export const PURGE_SUBREQUEST_BUDGET = 45
/**
 * 持ち主が「完全に削除」したとき、その要求の中で消すのに使ってよい要求の数（fix 58。案）。要求の中では、門と
 * 印付けにも D1 を使うので、無料の枠の 50 から、その分を残す。消し切れなければ、次の定期実行が続きをする。
 */
export const PURGE_ON_REQUEST_CALLS = 30
/** 1つを消すときの、R2 の中身のほかに要る要求の数（印付けと続きの位置の読み、部屋への知らせ、最後の書き込み）。 */
export const PURGE_FIXED_CALLS = 3
/**
 * 1つを消し始めてよい、いちばん小さい予算（直しの一覧の 64 (a)）: 決まった分（`PURGE_FIXED_CALLS`）と、R2 の中身の
 * 1ページ（読む1回と消す1回。lib/storage.ts の `deleteArtifactObjects`）。これより小さいと、印付け・部屋への知らせ・
 * 続きの位置の書き込みだけを使って、R2 を1つも消さずに `partial` で返っていた（次の回は進むが、その回の予算の
 * むだ）。足りないときは始めずに `deferred` を返し、次の回に回す（行には何も書かない）。
 */
export const PURGE_MIN_CALLS = PURGE_FIXED_CALLS + 2
/** 1つを消すのに使う要求の数の、最初の見込み（実際に数えた最大で置き換えていく）。 */
export const PURGE_COST_ESTIMATE = 8
/**
 * 消す期限をこの日数より過ぎたものが、回の終わりに残っていたら、その回を失敗として記録する（fix 3。案）。
 * 積み残しが「30日で消える」を守れなくなったことに、Cloudflare の記録で気づけるようにする。定期実行の時刻は変えない。
 */
export const PURGE_OVERDUE_DAYS = 3
/** 続けてこの数だけ失敗したら、その回は止める（上限に当たったときに、空回りしないように）。 */
export const PURGE_STOP_AFTER_FAILURES = 3

/**
 * 完全に消すときに、部屋へ送る知らせ。部屋は接続を閉じ、自分の保存（Yjs の記録など）とアラームを全部消す
 * （T1-4b）。届いたこと（部屋が消し終えたこと）を確かめてから、R2 と D1 を消す（`purgeArtifact`）。
 */
export const PURGE_NOTICE: RoomNotice = { kind: 'purged' }

/** `deleted_at` がこれより後なら、まだごみ箱の中（一覧に出る・戻せる）。 */
export const restoreCutoff = (now: number): number => now - TRASH_RETENTION_MS
/**
 * ごみ箱の中で、まだ戻せる行の条件（ごみ箱の一覧と、戻す道が使う）。**削除中の印（`PURGE_CLAIMED` = -1）など、
 * 0 以下の値の行は入れない**（fix 4。消し始めた行が一覧に「あと0日」で出る・戻せる、を作らない）。
 * `deleted_at > 0` を、30日の境目とは別に置く（境目は、時計の値によっては負になりうる）。
 */
export const restorableTrashSql = (now: number): SQL =>
  sql`("artifacts"."deleted_at" > 0 AND "artifacts"."deleted_at" > ${restoreCutoff(now)})`

/** ごみ箱に入れた時刻から、消える時刻（画面に「あと何日」を出すため）。 */
export const purgeAtOf = (deletedAt: number): number => deletedAt + TRASH_RETENTION_MS

/** 部屋が保存を消し終えたと確かめられなかった（次の回にやり直す）。記録には、この名前だけが出る。 */
export class RoomPurgeNotDelivered extends Error {
  override name = 'RoomPurgeNotDelivered'
}

export interface PurgeDeps {
  db: DrizzleD1Database
  bucket: R2Bucket
  /** 部屋に「完全に消す」を知らせる。届いたかを返す。 */
  notifyPurged(artifactId: string): Promise<{ delivered: boolean }>
  /** 今の時刻（ミリ秒）。 */
  now: number
  /**
   * これまでに外へ出した要求の数（D1・R2・部屋）。定期実行は、本物の呼び出しを数えて渡す（cron/trash-purge.ts）。
   * 無ければ、1つを消すごとに `PURGE_COST_ESTIMATE`、読むごとに 1、と見積もる。
   */
  subrequests?: () => number
}

/** 消してよい行の条件（ごみ箱の中で、期限を過ぎている）。 */
const dueWhere = (now: number) =>
  or(eq(artifacts.deletedAt, PURGE_CLAIMED), lte(artifacts.deletedAt, restoreCutoff(now)))

/**
 * 1つを消した結果。`partial` は、予算に届いたので途中で止めた（続きの位置を記録した。次の回が続ける）。
 * `deferred` は、使ってよい数が `PURGE_MIN_CALLS` より小さいので、始めなかった（何も書いていない。次の回に回す）。
 */
export type PurgeOutcome = 'purged' | 'partial' | 'skipped' | 'deferred'

/** 文書の行に持つ、完全に消すときの続き（`artifacts.purge_progress`）。位置と、これまでに消した数。 */
export interface PurgeProgress extends ObjectsCursor {
  objects: number
  quarantined: number
}

const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)

/** 列から読んだ値を、続きにする。形が違えば、はじめから（位置）・0（数）。 */
export function toPurgeProgress(value: unknown): PurgeProgress {
  const fields = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return { ...toObjectsCursor(value), objects: count(fields.objects), quarantined: count(fields.quarantined) }
}

/**
 * 1つを完全に消す。消せたら `purged`、予算に届いて途中で止めたら `partial`（もう無い・戻されていた・まだ期限の
 * 内なら `skipped`）。`actor` は、監査の記録に残す「だれがしたか」（定期実行は `SYSTEM_ACTOR`）。
 * `maxCalls` は、この1つに使ってよい外への要求の数（fix 58。無ければ限らない）。
 */
export async function purgeArtifact(
  deps: PurgeDeps,
  artifact: { id: string; orgId: string },
  actor: ActorColumns,
  /** `account` は退会の完全削除（TK-5。lib/account-deletion.ts）。 */
  reason: 'retention' | 'owner' | 'account',
  options: { maxCalls?: number; pageSize?: number } = {},
): Promise<PurgeOutcome> {
  const { db, bucket, now } = deps
  const maxCalls = options.maxCalls ?? Number.POSITIVE_INFINITY
  // R2 を1ページも消せない予算では、始めない（印付けもしない。直しの一覧の 64 (a)）。
  if (maxCalls < PURGE_MIN_CALLS) return 'deferred'
  // A restore racing this write can win only before the claim is written.
  // 印付けと、続きの位置の読み書きを、1回の batch で。続きがまだ無ければ（消し始め）、はじめの位置を入れ、
  // 「消し始めた」を監査に足す（記録の文は、印付けの文より前。同じ条件なので、記録が入る ⇔ 消し始めた）。
  const due = and(eq(artifacts.id, artifact.id), dueWhere(now))
  const start: PurgeProgress = { ...OBJECTS_CURSOR_START, objects: 0, quarantined: 0 }
  const [, claimed] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: artifact.orgId,
        actor,
        action: 'artifact.purge',
        targetType: 'artifact',
        targetId: artifact.id,
        artifactId: artifact.id,
        detail: { stage: 'started', reason },
        now,
      },
      artifacts,
      and(due, isNull(artifacts.purgeProgress)),
    ),
    db
      .update(artifacts)
      .set({
        deletedAt: PURGE_CLAIMED,
        purgeProgress: sql`COALESCE(${artifacts.purgeProgress}, ${JSON.stringify(start)})`,
      })
      .where(due)
      .returning({ id: artifacts.id, purgeProgress: artifacts.purgeProgress }),
  ])
  if (claimed.length === 0) return 'skipped'
  const progress = toPurgeProgress(claimed[0]?.purgeProgress)
  // 1. 部屋。消し終えたと確かめられないうちは、R2 と D1 に進まない。先に D1 の行を消すと、
  //    やり直しの列（room_outbox）の行も外部キーで消え、部屋の保存が残ったまま誰も気づけなくなる。
  //    例外で抜けると、削除中の印が残り、次の定期実行が 1 からやり直す。
  const roomNotified = (await deps.notifyPurged(artifact.id)).delivered
  if (!roomNotified) throw new RoomPurgeNotDelivered()
  // 2. R2。版と添付の中身と、部屋の修復が退避した記録（room-quarantine/<id>/。本文のかけらを含む）。
  //    予算に届きそうなら止めて、続きの位置を記録する（fix 58）。
  const room = maxCalls - PURGE_FIXED_CALLS
  const objects = await deleteArtifactObjects(db, bucket, artifact.id, {
    maxCalls: room,
    from: progress,
    pageSize: options.pageSize,
  })
  const quarantine = objects.done
    ? await deleteRoomQuarantine(bucket, artifact.id, { maxCalls: room - objects.calls })
    : { deleted: 0, done: false, calls: 0 }
  const total = {
    objects: progress.objects + objects.keys.length,
    quarantined: progress.quarantined + quarantine.deleted,
  }
  if (!objects.done || !quarantine.done) {
    // 止めた位置と、ここまでに消した数を、文書の行に書く（監査には足さない）。
    const next: PurgeProgress = { ...objects.cursor, ...total }
    await db
      .update(artifacts)
      .set({ purgeProgress: next })
      .where(and(eq(artifacts.id, artifact.id), eq(artifacts.deletedAt, PURGE_CLAIMED)))
    return 'partial'
  }
  // 3. D1。条件は、記録の文と消す文で同じ（記録が入る ⇔ 行が消える）。
  const claimedRow = and(eq(artifacts.id, artifact.id), eq(artifacts.deletedAt, PURGE_CLAIMED))
  const [, deleted] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: artifact.orgId,
        actor,
        action: 'artifact.purge',
        targetType: 'artifact',
        targetId: artifact.id,
        artifactId: artifact.id,
        detail: { stage: 'done', reason, objects: total.objects, quarantined: total.quarantined, roomNotified },
        now,
      },
      artifacts,
      claimedRow,
    ),
    db.delete(artifacts).where(claimedRow).returning({ id: artifacts.id }),
  ])
  return deleted.length === 1 ? 'purged' : 'skipped'
}

export interface PurgeReport {
  /** 消した ID。 */
  purged: string[]
  /** 失敗した ID（次の回がやり直す）。 */
  failed: string[]
  /** 予算に届いて途中で止めた ID（続きの位置を記録した。次の回が続ける。fix 58）。 */
  partial: string[]
  /** まだ残りがあるか（予算・上限に達した、または途中で止めた、または失敗があった）。 */
  remaining: boolean
  /** 回の終わりに、消す期限を `PURGE_OVERDUE_DAYS` より過ぎて残っている数（0 でなければ、その回は失敗。fix 3）。 */
  overdue: number
}

/**
 * 期限を過ぎたものを、古い順に消す。**外へ出す要求の予算（`budget`）に収まるだけ**、何度でも読み直して続ける
 * （fix 3）。1つが失敗しても、次へ進む（続けて失敗したら、その回は止める）。途中で止めたときは、最後に1回だけ
 * 「期限を大きく過ぎて残っている数」を数える（`overdue`）。`limit` は、1回に消す数の上限（テスト用。既定は無し）。
 */
export async function purgeDueArtifacts(
  deps: PurgeDeps,
  actor: ActorColumns,
  options: { limit?: number; budget?: number; pageSize?: number } = {},
): Promise<PurgeReport> {
  const limit = options.limit ?? Number.POSITIVE_INFINITY
  const budget = options.budget ?? PURGE_SUBREQUEST_BUDGET
  let estimated = 0
  const spent = deps.subrequests ?? (() => estimated)
  const report: PurgeReport = { purged: [], failed: [], partial: [], remaining: false, overdue: 0 }
  const tried: string[] = []
  // 1つを消すのに使った要求の数の最大（まだ消していなければ、見込み）。
  let measured = 0
  const costOf = () => (measured > 0 ? measured : PURGE_COST_ESTIMATE)
  let failuresInARow = 0
  // 回の終わりの数え直し（1回）の分を、いつも残しておく。
  const fits = (cost: number) => spent() + cost + 1 <= budget
  let stoppedEarly = false
  outer: while (true) {
    const done = report.purged.length + report.failed.length
    // `tried` は「次に読まない ID」として文に入る。D1 の1文の値の上限（100）を越えないように。
    const room = Math.min(limit - done, Math.floor((budget - spent() - 2) / costOf()), D1_MAX_IN - tried.length)
    if (room <= 0) {
      stoppedEarly = true
      break
    }
    const page = await deps.db
      .select({ id: artifacts.id, orgId: artifacts.orgId })
      .from(artifacts)
      .where(and(dueWhere(deps.now), tried.length === 0 ? undefined : notInArray(artifacts.id, tried)))
      .orderBy(artifacts.deletedAt, artifacts.id)
      .limit(room + 1)
    estimated += 1
    if (page.length === 0) break
    for (const artifact of page.slice(0, room)) {
      if (!fits(costOf())) {
        stoppedEarly = true
        break outer
      }
      tried.push(artifact.id)
      const before = spent()
      try {
        // この1つに使ってよいのは、予算の残りから、回の終わりの数え直し（1回）を引いた分（fix 58）。
        const outcome = await purgeArtifact(deps, artifact, actor, 'retention', {
          maxCalls: budget - spent() - 1,
          pageSize: options.pageSize,
        })
        if (outcome === 'purged') report.purged.push(artifact.id)
        if (outcome === 'deferred') {
          // 予算の残りが、1ページも消せない数だった。次の回に回す（回の終わりの数え直しが、残りに数える）。
          stoppedEarly = true
          break outer
        }
        if (outcome === 'partial') {
          report.partial.push(artifact.id)
          report.remaining = true
          stoppedEarly = true
          failuresInARow = 0
          break outer
        }
        failuresInARow = 0
      } catch (err) {
        // 記録には、エラーの種類だけを出す（題や本文が、エラーの文に入りうる）。
        console.error('trash purge: one item failed:', err instanceof Error ? err.name : typeof err)
        report.failed.push(artifact.id)
        report.remaining = true
        failuresInARow += 1
        if (failuresInARow >= PURGE_STOP_AFTER_FAILURES) {
          stoppedEarly = true
          break outer
        }
      } finally {
        estimated += PURGE_COST_ESTIMATE
        if (deps.subrequests) measured = Math.max(measured, spent() - before)
      }
    }
    if (page.length <= room) break // 全部を読み終えた
  }
  if (stoppedEarly) {
    // 残りと、期限を大きく過ぎたものを、1回で数える（削除中の印の行は、失敗として上で数えている）。
    const overdueBefore = restoreCutoff(deps.now) - PURGE_OVERDUE_DAYS * DAY_MS
    const [counts] = await deps.db
      .select({
        due: sql<number>`count(*)`.as('due'),
        overdue:
          sql<number>`coalesce(sum(CASE WHEN ${artifacts.deletedAt} > 0 AND ${artifacts.deletedAt} <= ${overdueBefore} THEN 1 ELSE 0 END), 0)`.as(
            'overdue',
          ),
      })
      .from(artifacts)
      .where(dueWhere(deps.now))
    estimated += 1
    report.remaining = report.remaining || Number(counts?.due ?? 0) > 0
    report.overdue = Number(counts?.overdue ?? 0)
  }
  return report
}

/** Claims manual deletion once, even if another request tries to restore or delete the same row. */
export function requestPurgeWhere(artifactId: string, ownerId: string) {
  return and(
    eq(artifacts.id, artifactId),
    eq(artifacts.ownerId, ownerId),
    isNotNull(artifacts.deletedAt),
    ne(artifacts.deletedAt, PURGE_CLAIMED),
  )
}

export function expediteStatement(db: DrizzleD1Database, where: SQL | undefined) {
  return db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(where).returning({ id: artifacts.id })
}
