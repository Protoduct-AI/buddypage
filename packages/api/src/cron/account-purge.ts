// 定期実行（毎時17分）: 退会の猶予（30 日）が切れた人を、完全に消す（TK-5。SPEC v08 の 7.5、2a 章 X3）。
// 中身は lib/account-deletion.ts。文書などの中身は、今のごみ箱の完全削除の道（lib/trash.ts の `purgeArtifact`）で消す。
//
// - 重なっても二重に消さない: 1人ごとに印（`claim_id`）を取り、取れた回だけが進める（印の期限 10 分）。
// - 途中で止まっても続きから: どの段も何回しても同じ結果。予算に届く・部屋に届かない・ログインの提供元に聞けないときは、
//   印を手放して次の回へ回す。
// - 外へ出す要求（D1・R2・KV・部屋・ログインの提供元）を数え、予算（`ACCOUNT_PURGE_BUDGET`）に収める（trash-purge と同じ）。
// - 消し終えた後に数え直し、残りがあれば、その回を失敗として記録する（Cloudflare の記録で気づくため）。記録に出すのは数と
//   段の名前だけ（利用者の ID・メール・名前は出さない）。
// - 毎時にしたのは、1回の予算が小さく（無料の枠は 50）、1人の中身が多いと何回かに分かれるため。
// - セルフホスト（Access）では、申し込みの道が無いので、行が無く、何もしない（読む1回だけ）。

import { loginConfig } from '../auth/config'
import { D1_DEADLINE_MS, primaryDb } from '../db/client'
import {
  ACCOUNT_PURGE_BUDGET,
  type AccountPurgeOutcome,
  claimDeletion,
  dueDeletions,
  purgeAccount,
  releaseDeletion,
  totalRemains,
} from '../lib/account-deletion'
import { PURGE_NOTICE } from '../lib/trash'
import { notifyRoom } from '../room/notify'
import type { Bindings } from '../types'
import { meteredBucket } from './trash-purge'
import { CRON, type CronJob } from './types'

export interface AccountPurgeReport {
  /** 消し終えた人の数。 */
  done: number
  /** 途中で止めた人の数（次の回が続ける）と、止めた段。 */
  partial: { stage: string; reason?: string }[]
  /** 消し終えたのに、数え直して残りがあった人の数（失敗として記録する）。 */
  leftovers: number
  /** 提供元の側を消せなかった（差し込みに道が無い）人の数。 */
  externalUnsupported: number
  subrequests: number
}

type DeleteExternal = (externalId: string) => Promise<{ ok: true } | { ok: false; reason: string }>

/** 差し込んだログインの `deleteUser`（無ければ null）。設定が読めないときも null（提供元の側は、消さずに次の回）。 */
async function externalDeleter(env: Bindings): Promise<DeleteExternal | null | 'unavailable'> {
  const checked = await loginConfig(env)
  if (!checked.ok) return 'unavailable'
  const config = checked.config
  if (config.provider === 'access') return null
  const del = config.slot.deleteUser
  if (typeof del !== 'function') return null
  return (externalId) => del.call(config.slot, config.config, externalId)
}

/** KV の束ねを、呼び出しごとに `count` を呼ぶ形に包む（list・delete・get）。 */
function meteredKv(kv: KVNamespace, count: () => void): KVNamespace {
  return {
    list: (...a: Parameters<KVNamespace['list']>) => {
      count()
      return kv.list(...a)
    },
    delete: (...a: Parameters<KVNamespace['delete']>) => {
      count()
      return kv.delete(...a)
    },
    get: (...a: Parameters<KVNamespace['get']>) => {
      count()
      return (kv.get as (...x: unknown[]) => unknown)(...a)
    },
  } as unknown as KVNamespace
}

/** 1回ぶんの処理。テストが、時刻・部屋への知らせ・提供元の削除・予算を差し替えられるように、引数にしてある。 */
export async function runAccountPurge(
  env: Pick<Bindings, 'DB' | 'FILES' | 'ROOM' | 'OAUTH_KV'> & Partial<Bindings>,
  options: {
    now?: number
    budget?: number
    notify?: typeof notifyRoom
    deleteExternal?: DeleteExternal | null
  } = {},
): Promise<AccountPurgeReport> {
  let subrequests = 0
  const count = () => {
    subrequests += 1
  }
  const db = primaryDb(env.DB, D1_DEADLINE_MS, count)
  const bucket = meteredBucket(env.FILES, count)
  const oauthKv = meteredKv(env.OAUTH_KV, count)
  const now = options.now ?? Date.now()
  const budget = options.budget ?? ACCOUNT_PURGE_BUDGET
  const notify = options.notify ?? notifyRoom
  const report: AccountPurgeReport = { done: 0, partial: [], leftovers: 0, externalUnsupported: 0, subrequests: 0 }

  const due = await dueDeletions(db, now, 10)
  if (due.length === 0) return { ...report, subrequests }
  const found = options.deleteExternal !== undefined ? options.deleteExternal : await externalDeleter(env as Bindings)
  // ログインの設定が読めない: 提供元の側を消せないので、中身だけ進めて、提供元の段で止める（次の回にやり直す）。
  const deleteExternal: DeleteExternal | null =
    found === 'unavailable'
      ? async () => ({ ok: false, reason: 'login_config_unavailable' })
      : found === null
        ? null
        : async (externalId) => {
            count()
            return found(externalId)
          }

  for (const userId of due) {
    if (budget - subrequests < 6) break
    const claim = await claimDeletion(db, userId, now)
    if (!claim) continue
    let outcome: AccountPurgeOutcome
    try {
      outcome = await purgeAccount(
        {
          db,
          bucket,
          oauthKv,
          notifyPurged: (id) => {
            count()
            return notify(env as Bindings, id, PURGE_NOTICE)
          },
          deleteExternal,
          now,
          subrequests: () => subrequests,
          budget,
        },
        claim,
      )
    } catch (err) {
      console.error('account purge: one person failed:', err instanceof Error ? err.name : typeof err)
      outcome = { outcome: 'partial', artifacts: 0, stage: 'error' }
    }
    if (outcome.outcome === 'partial') {
      report.partial.push({ stage: outcome.stage, ...(outcome.reason ? { reason: outcome.reason } : {}) })
      try {
        await releaseDeletion(db, claim)
      } catch {
        // 手放せなくても、印の期限（10 分）で次の回が取れる。
      }
      continue
    }
    report.done++
    if (outcome.external === 'unsupported') report.externalUnsupported++
    if (totalRemains(outcome.remains) > 0) {
      report.leftovers++
      const where = Object.entries(outcome.remains)
        .filter(([, n]) => n > 0)
        .map(([name, n]) => `${name}=${n}`)
        .join(',')
      console.error(`account purge: rows remain after the purge: ${where}`)
    }
  }
  return { ...report, subrequests }
}

const NORMAL_STOPS = new Set(['budget', 'partial', 'deferred'])

/** その回を「失敗」として記録する理由（無ければ null）。途中で止めたのが予算だけなら、失敗にしない（次の回が続ける）。 */
export function accountPurgeFailure(report: AccountPurgeReport): string | null {
  // 予算に届いた（`budget`）・1つの文書を途中まで消した（`partial`）・始めなかった（`deferred`）は、ふつうの止め方。
  const stuck = report.partial.filter((p) => !NORMAL_STOPS.has(p.reason ?? ''))
  if (stuck.length === 0 && report.leftovers === 0) return null
  return (
    `account purge: ${report.done} done, ${report.partial.length} paused` +
    (stuck.length > 0 ? ` (${stuck.map((p) => `${p.stage}:${p.reason ?? '-'}`).join(', ')})` : '') +
    (report.leftovers > 0 ? `, ${report.leftovers} with rows left` : '')
  )
}

export const accountPurge: CronJob = {
  name: 'account-purge',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    const failure = accountPurgeFailure(await runAccountPurge(env))
    if (failure !== null) throw new Error(failure)
  },
}
