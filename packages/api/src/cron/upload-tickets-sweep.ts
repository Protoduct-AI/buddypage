// エージェントの上げる券の片づけ（TD-6。SPEC_files_v02 の 5.1）。1時間ごと（毎時17分）。
//
// 期限（30 分）の切れた券の行を消す（使ったものも、使わなかったものも）。使う時にも期限を見るので、ここは表を小さく
// 保つため。書き込み止め（WRITE_FREEZE=1）の間は、何もしない（次の回にまとめて消える）。記録は数だけ。

import { primaryDb } from '../db/client'
import { sweepUploadTickets } from '../lib/upload-tickets'
import { CRON, type CronJob } from './types'

export const uploadTicketsSweep: CronJob = {
  name: 'upload-tickets-sweep',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    const removed = await sweepUploadTickets(primaryDb(env.DB), Date.now())
    console.log('upload tickets sweep:', removed)
  },
}
