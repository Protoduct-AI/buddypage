// 定期実行（毎日 03:00 UTC）: ごみ箱の30日後の削除（D1・R2・部屋の中身。SPEC 5.2）と、期限の切れた冪等キーの掃除。
// 中身は lib/trash.ts（消す順番と、戻す操作と重ならないための決まり）と lib/idempotency.ts。
//
// 元にしたもの: Glance の packages/api/src/lib/retention.ts と、src/index.ts の「日ごとの時刻で掃除を動かす」
// 作り（MIT。NOTICE の 1.1）。
//
// - 定期実行の時刻は UTC（"Cron Triggers execute on UTC time."
//   https://developers.cloudflare.com/workers/configuration/cron-triggers/ 2026-11-24 に確かめた）。
// - 1回に外へ出す要求の数に、予算がある（lib/trash.ts の `PURGE_SUBREQUEST_BUDGET`。fix 3）。無料の枠では、
//   1回の呼び出しで外へ出せる要求が 50 まで（D1・R2 への呼び出しも数える。"A subrequest is any request a Worker
//   makes using the Fetch API or to Cloudflare services like R2, KV, or D1."
//   https://developers.cloudflare.com/workers/platform/limits/ ）。ここで、D1・R2・部屋への呼び出しを本当に数えて
//   渡し、予算に収まるだけ消す。残りは、次の回が続きをする（行は消していないので、やり直せる）。
// - 失敗があれば、最後に例外を投げる（cron/index.ts が、Cloudflare の記録に「失敗」と残す）。記録に出すのは数だけ。
//   消す期限を `PURGE_OVERDUE_DAYS` より過ぎたものが残っているときも、失敗にする（積み残しに気づくため。fix 3）。

import { SYSTEM_ACTOR } from '../db/actor'
import { D1_DEADLINE_MS, primaryDb } from '../db/client'
import { sweepIdempotencyStatement } from '../lib/idempotency'
import { PURGE_NOTICE, PURGE_OVERDUE_DAYS, type PurgeReport, purgeDueArtifacts } from '../lib/trash'
import { notifyRoom } from '../room/notify'
import type { Bindings } from '../types'
import { CRON, type CronJob } from './types'

export interface TrashPurgeResult extends PurgeReport {
  /** 期限の切れた冪等キーを掃除できたか。 */
  sweptIdempotencyKeys: boolean
  /** この回に外へ出した要求の数（D1・R2・部屋）。 */
  subrequests: number
}

/** 1回ぶんの処理。テストが、時刻と部屋への知らせを差し替えられるように、引数にしてある。 */
export async function runTrashPurge(
  env: Pick<Bindings, 'DB' | 'FILES' | 'ROOM'>,
  options: { now?: number; limit?: number; budget?: number; notify?: typeof notifyRoom; pageSize?: number } = {},
): Promise<TrashPurgeResult> {
  // 外へ出す要求（D1 の文・batch、R2 の呼び出し、部屋への知らせ）を数える。
  let subrequests = 0
  const count = () => {
    subrequests += 1
  }
  const db = primaryDb(env.DB, D1_DEADLINE_MS, count)
  const bucket = meteredBucket(env.FILES, count)
  const now = options.now ?? Date.now()
  const notify = options.notify ?? notifyRoom
  const report = await purgeDueArtifacts(
    {
      db,
      bucket,
      notifyPurged: (artifactId) => {
        count()
        return notify(env, artifactId, PURGE_NOTICE)
      },
      now,
      subrequests: () => subrequests,
    },
    SYSTEM_ACTOR,
    { limit: options.limit, budget: options.budget, pageSize: options.pageSize },
  )
  // 冪等キーの掃除は、上の失敗に引きずられない。
  let sweptIdempotencyKeys = true
  try {
    await sweepIdempotencyStatement(db, now)
  } catch (err) {
    sweptIdempotencyKeys = false
    console.error('idempotency sweep failed:', err instanceof Error ? err.name : typeof err)
  }
  return { ...report, sweptIdempotencyKeys, subrequests }
}

/** R2 の束ねを、呼び出しごとに `count` を呼ぶ形に包む（消す処理が使う list・delete と、読み書き）。退会の完全削除
 *  （cron/account-purge.ts）も使う。 */
export function meteredBucket(bucket: R2Bucket, count: () => void): R2Bucket {
  const metered =
    <A extends unknown[], R>(call: (...a: A) => R) =>
    (...a: A): R => {
      count()
      return call(...a)
    }
  return {
    list: metered((...a: Parameters<R2Bucket['list']>) => bucket.list(...a)),
    delete: metered((...a: Parameters<R2Bucket['delete']>) => bucket.delete(...a)),
    get: metered((...a: Parameters<R2Bucket['get']>) => bucket.get(...a)),
    head: metered((...a: Parameters<R2Bucket['head']>) => bucket.head(...a)),
    put: metered((...a: Parameters<R2Bucket['put']>) => bucket.put(...a)),
  } as unknown as R2Bucket
}

/** その回を「失敗」として記録する理由（無ければ null）。失敗・掃除の失敗・期限を大きく過ぎた積み残し（fix 3）。 */
export function trashPurgeFailure(result: TrashPurgeResult): string | null {
  if (result.failed.length === 0 && result.sweptIdempotencyKeys && result.overdue === 0) return null
  return (
    `trash purge: ${result.failed.length} item(s) failed, ${result.purged.length} purged` +
    (result.overdue > 0 ? `, ${result.overdue} overdue by more than ${PURGE_OVERDUE_DAYS} days` : '') +
    (result.sweptIdempotencyKeys ? '' : ', idempotency sweep failed')
  )
}

export const trashPurge: CronJob = {
  name: 'trash-purge',
  schedule: CRON.daily,
  async run(env, _ctx) {
    const failure = trashPurgeFailure(await runTrashPurge(env))
    if (failure !== null) throw new Error(failure)
  },
}
