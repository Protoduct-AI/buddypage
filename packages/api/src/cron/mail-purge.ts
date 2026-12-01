// メールの片づけ（TM-1。SPEC v08 6.1）。1日1回。中身は mail/deliver.ts の purgeMail。
// 送り終えて 30 日の宛先のメールを消す。180 日の行を消す（止めるリンクも効かなくなる）。期限の過ぎた「届かない」を消す。

import { primaryDb } from '../db/client'
import { purgeMail } from '../mail/deliver'
import { CRON, type CronJob } from './types'

export const mailPurge: CronJob = {
  name: 'mail-purge',
  schedule: CRON.daily,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    await purgeMail(primaryDb(env.DB), Date.now())
  },
}
