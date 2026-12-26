import type { Bindings } from '../types'
import { billingSync } from './billing-sync'
import { accountPurge } from './account-purge'
import { linkKeysReseal } from './link-keys-reseal'
import { mailPurge } from './mail-purge'
import { mailSend } from './mail-send'
import { moderationAlert } from './moderation-alert'
import { noticesSweep } from './notices-sweep'
import { oauthLedgerSweep } from './oauth-ledger-sweep'
import { previewsSweep } from './previews-sweep'
import { projectsSharing } from './projects-sharing'
import { questionsSweep } from './questions-sweep'
import { roomOutboxRetry } from './room-outbox-retry'
import { signupSweep } from './signup-sweep'
import { trashPurge } from './trash-purge'
import { uploadTicketsSweep } from './upload-tickets-sweep'
import type { CronJob } from './types'

export { CRON, type CronJob, type CronSchedule } from './types'

// 定期実行の振り分け（SPEC 5.1）。wrangler.jsonc の `triggers.crons` のどの時刻で起きたかを見て、
// その時刻の処理だけを動かす。
//
// 処理を足すとき: このフォルダにファイルを1つ足し、下の JOBS に1行足す（index.ts と wrangler.jsonc は
// 触らない）。段1で要る3つは、空のファイルを置いてある。

export const JOBS: readonly CronJob[] = [
  roomOutboxRetry,
  oauthLedgerSweep,
  trashPurge,
  questionsSweep,
  noticesSweep,
  linkKeysReseal,
  mailSend,
  mailPurge,
  billingSync,
  projectsSharing,
  accountPurge,
  previewsSweep,
  moderationAlert,
  uploadTicketsSweep,
  signupSweep,
]

export interface CronReport {
  ran: string[]
  failed: string[]
}

/** `cron` の時刻の処理を、1つずつ順に動かす。1つが失敗しても、残りは動かす。失敗があれば、最後に
 *  例外を投げる（Cloudflare の記録に「失敗」と残すため）。記録には処理の名前とエラーの種類だけを出す。 */
export async function runCron(
  cron: string,
  env: Bindings,
  ctx: ExecutionContext,
  jobs: readonly CronJob[] = JOBS,
): Promise<CronReport> {
  const report: CronReport = { ran: [], failed: [] }
  for (const job of jobs) {
    if (job.schedule !== cron) continue
    try {
      await job.run(env, ctx)
      report.ran.push(job.name)
    } catch (err) {
      report.failed.push(job.name)
      console.error(`cron job failed: ${job.name}:`, err instanceof Error ? err.name : typeof err)
    }
  }
  if (report.failed.length > 0) throw new CronFailure(report)
  return report
}

export class CronFailure extends Error {
  constructor(readonly report: CronReport) {
    super(`cron jobs failed: ${report.failed.join(', ')}`)
    this.name = 'CronFailure'
  }
}
