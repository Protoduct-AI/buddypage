// 部屋への知らせ（SPEC 6.2「本体は、共有・役割・所属・ごみ箱を変えたら、部屋に知らせる」「知らせが欠けたとき」）。
//
// 呼ぶ側（T1-5a、T1-6a、T1-10 など）は、D1 を書き換えた**後**で呼ぶ（部屋は、知らせを受けて D1 に聞き直す）。
//
// - 例外にしない。届いたかどうかは、答えで返す（`delivered`）。
// - 部屋が断った状態コード（503 = 部屋が権限を聞けなかった、立て直し中、など）は `status` で返す。**成功として
//   扱わない**（試作A の3回目のレビューの、中くらいの2）。
// - **届かなかったら、その場で3回まで送り直す。** それでもだめなら、D1 の `room_outbox` に入れて、定期実行
//   （outbox.ts の `retryRoomOutbox`）がやり直す（T1-4b）。同じ文書の、同じ種類の知らせは1行にまとめる。
// - それでも、知らせの仕組みが壊れている間は、部屋は30秒ごとの聞き直しで追いつく（取り消した人にも最大30秒は
//   配られる。SPEC 6.2 が備えとして許す）。
// - 知らせの中身を記録に出さない（題は本文と同じ扱い）。

import { and, eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { roomOutbox } from '../db/schema'
import type { Bindings } from '../types'
import { ARTIFACT_ID_PATTERN, ROOM_PATH, roomRequest, roomStub } from './wire'

export type RoomNotice =
  /** 共有・役割・所属が変わった。部屋は、つないでいる人の権限を聞き直す。 */
  | { kind: 'access-changed' }
  /** ごみ箱に入った。部屋は、接続を止める。 */
  | { kind: 'trashed' }
  /** ごみ箱から戻った。 */
  | { kind: 'restored' }
  /**
   * 完全に消す（T1-4b）。部屋は、全部の接続を閉じ（4403）、部屋の保存（Yjs の記録、接続券、文字の値、アラーム）を
   * 全部消してから答える。消す最中と消した後の接続は断る。呼ぶ側（lib/trash.ts）は、D1 の行を消す前に呼ぶ。
   */
  | { kind: 'purged' }
  /** 題が変わった（題は D1 が正。SPEC 5.3）。部屋は、つないでいる全員に新しい題を配る。 */
  | { kind: 'title-changed'; title: string; metaRev: number }
  /**
   * コメントが変わった（T2a-8）。部屋は、権限を聞き直してから、コメントを読める接続にだけ `{ type: 'comments' }` を
   * 送る（中身は送らない）。**やり直しの列には入れない**（`nudgeComments`。届かなくても、画面はつなぎ直しと、
   * ゆっくりの読み直しで追いつく）。
   */
  | { kind: 'comments-changed' }
  /**
   * エージェントの質問のカードが変わった（T2a-10）。部屋は、権限を聞き直してから、文書を編集できる接続にだけ
   * `{ type: 'questions' }` を送る（中身は送らない）。コメントの合図と同じく、やり直しの列には入れない（`nudgeQuestions`）。
   */
  | { kind: 'questions-changed' }

export const ROOM_NOTICE_KINDS = [
  'access-changed',
  'trashed',
  'restored',
  'purged',
  'title-changed',
  'comments-changed',
  'questions-changed',
] as const

/** その場で送る回数（1回目を含む）。 */
export const NOTICE_ATTEMPTS = 3

/**
 * 届いたときは、T1-4a と同じ形（`{ delivered: true, status }`）。届かなかったときだけ、やり直しの列に入れたか
 * （`queued`）が付く。
 */
export interface NotifyResult {
  /** 部屋に届いて、部屋が受け取ったか。 */
  delivered: boolean
  /** 最後の答えの状態コード。部屋に届かなかった（例外）ときは無い。 */
  status?: number
  /** 届かなかったときだけ: `room_outbox` に入れたか。 */
  queued?: boolean
}

export interface NotifyOptions {
  /** `room_outbox` を書くデータベース。既定は `primaryDb(env.DB)`（経路からは `c.get('db')` を渡す）。 */
  db?: DrizzleD1Database
  /** 今の時刻（ミリ秒）。 */
  now?: number
}

/** 受け取った値が、知らせの形か（部屋の側の確かめ）。 */
export function isRoomNotice(value: unknown): value is RoomNotice {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (!(ROOM_NOTICE_KINDS as readonly unknown[]).includes(v.kind)) return false
  if (v.kind !== 'title-changed') return true
  return typeof v.title === 'string' && typeof v.metaRev === 'number' && Number.isInteger(v.metaRev)
}

/** 1回だけ送る（定期実行のやり直しも、これを使う）。 */
export async function sendNoticeOnce(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  notice: RoomNotice,
): Promise<{ delivered: boolean; status?: number }> {
  try {
    const res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.notice, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(notice),
      }),
    )
    return { delivered: res.ok, status: res.status }
  } catch {
    // 部屋に届かなかった。理由は記録するが、知らせの中身は出さない。
    console.warn('room notice was not delivered:', notice.kind)
    return { delivered: false }
  }
}

/**
 * コメントが変わったことを、部屋に1回だけ知らせる（T2a-8）。送り直さず、やり直しの列にも入れない（知らせは
 * 「読み直して」の合図だけで、失っても画面が追いつく。コメントを書くたびに列が伸びないため）。例外にしない。
 */
export async function nudgeComments(env: Pick<Bindings, 'ROOM'>, artifactId: string): Promise<boolean> {
  // 部屋の束ねが無い（部屋を持たない試しの道）なら、送らない。
  if (!env.ROOM || !ARTIFACT_ID_PATTERN.test(artifactId)) return false
  return (await sendNoticeOnce(env, artifactId, { kind: 'comments-changed' })).delivered
}

/**
 * 質問のカードが変わったことを、部屋に1回だけ知らせる（T2a-10）。コメントの合図と同じく、送り直さず、やり直しの列にも
 * 入れない（画面は、つなぎ直しと、ゆっくりの読み直しで追いつく）。例外にしない。
 */
export async function nudgeQuestions(env: Pick<Bindings, 'ROOM'>, artifactId: string): Promise<boolean> {
  if (!env.ROOM || !ARTIFACT_ID_PATTERN.test(artifactId)) return false
  return (await sendNoticeOnce(env, artifactId, { kind: 'questions-changed' })).delivered
}

export async function notifyRoom(
  env: Pick<Bindings, 'ROOM' | 'DB'>,
  artifactId: string,
  notice: RoomNotice | undefined,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  if (!notice || !ARTIFACT_ID_PATTERN.test(artifactId)) return { delivered: false, queued: false }
  let status: number | undefined
  for (let attempt = 0; attempt < NOTICE_ATTEMPTS; attempt++) {
    const sent = await sendNoticeOnce(env, artifactId, notice)
    status = sent.status
    if (sent.delivered && status !== undefined) return { delivered: true, status }
    // 4xx は、送り直しても変わらない（形の誤り、無い部屋）。やり直しの列にも入れない。
    if (status !== undefined && status >= 400 && status < 500) return { delivered: false, status, queued: false }
  }
  const queued = await enqueueNotice(env, artifactId, notice, status, options)
  return status === undefined ? { delivered: false, queued } : { delivered: false, status, queued }
}

/** やり直しの間（ミリ秒）。1分から倍にして、1時間まで。 */
export function outboxDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000)
}

/** 最後に失敗した理由の短い印（本文・メール・券は入れない）。 */
export const failureMark = (status: number | undefined) => (status === undefined ? 'unreachable' : `status-${status}`)

/**
 * `room_outbox` に入れる。同じ文書・同じ種類の行があれば、1行にまとめる（題は新しいほうを残す）。
 * 入れられなかったら false（記録だけ残す。部屋は30秒ごとの聞き直しで追いつく）。
 */
export async function enqueueNotice(
  env: Pick<Bindings, 'DB'>,
  artifactId: string,
  notice: RoomNotice,
  status: number | undefined,
  options: NotifyOptions = {},
): Promise<boolean> {
  const now = options.now ?? Date.now()
  try {
    const db = options.db ?? primaryDb(env.DB)
    const payload = notice.kind === 'title-changed' ? { title: notice.title, metaRev: notice.metaRev } : null
    const same = and(eq(roomOutbox.artifactId, artifactId), eq(roomOutbox.kind, notice.kind))
    const [existing] = await db
      .select({ id: roomOutbox.id, payload: roomOutbox.payload })
      .from(roomOutbox)
      .where(same)
      .limit(1)
    const next = now + outboxDelayMs(1)
    if (existing) {
      const older = (existing.payload as { metaRev?: unknown } | null)?.metaRev
      const keepOld = notice.kind === 'title-changed' && typeof older === 'number' && older > notice.metaRev
      await db
        .update(roomOutbox)
        .set({
          ...(keepOld ? {} : { payload }),
          nextAttemptAt: next,
          lastError: failureMark(status),
        })
        .where(eq(roomOutbox.id, existing.id))
      return true
    }
    await db.insert(roomOutbox).values({
      id: crypto.randomUUID(),
      artifactId,
      kind: notice.kind,
      payload,
      attempts: NOTICE_ATTEMPTS,
      nextAttemptAt: next,
      lastError: failureMark(status),
      createdAt: now,
    })
    return true
  } catch {
    console.error('room notice could not be queued:', notice.kind)
    return false
  }
}
