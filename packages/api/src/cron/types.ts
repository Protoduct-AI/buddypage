import type { Bindings } from '../types'

// 定期実行の時刻。wrangler.jsonc の `triggers.crons` と同じ並び（cron/index.test.ts が見張る）。
// 時刻は UTC。値は案（毎分は、部屋への知らせのやり直しのため。SPEC 6.2 の「最大30秒」の備えの外側）。
export const CRON = {
  /** 毎分。 */
  everyMinute: '* * * * *',
  /** 毎時17分（OAuth の台帳の掃除は1時間ごと。SPEC 7.3）。 */
  hourly: '17 * * * *',
  /** 毎日 03:00 UTC（日本時間の正午）。 */
  daily: '0 3 * * *',
} as const

export type CronSchedule = (typeof CRON)[keyof typeof CRON]

/** 定期の処理1つ。1つの処理は1つのファイルに書く。 */
export interface CronJob {
  /** 記録に出す名前（英数字と `-`）。 */
  name: string
  schedule: CronSchedule
  run(env: Bindings, ctx: ExecutionContext): Promise<void>
}
