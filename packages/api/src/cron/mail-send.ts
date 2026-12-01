// メールを送る（TM-1。SPEC v08 6.1）。毎分。中身は mail/deliver.ts の deliverMail。
//
// - 送る前に、閉じた 10 分の区切りの知らせを、通知メールとして表に入れる（TM-3。mail/notify.ts）。
//   入れるのに失敗しても、送る方は止めない（記録に残す。次の回に、同じ区切りを読み直す）。
// - `none` なら何もしない。使えない設定（cloudflare なのに束ねが無いなど）は、例外にする（Cloudflare の記録に
//   「失敗」と残る。設定の名前だけ。値は出さない）。
// - 書き込み止め（WRITE_FREEZE=1）の間は、送らない（送った結果を表に書けないと、二重に送る道になるため）。

import { primaryDb } from '../db/client'
import { deliverMail } from '../mail/deliver'
import { enqueueNoticeMails } from '../mail/notify'
import { CRON, type CronJob } from './types'

export const mailSend: CronJob = {
  name: 'mail-send',
  schedule: CRON.everyMinute,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    const now = Date.now()
    try {
      await enqueueNoticeMails(primaryDb(env.DB), env, now)
    } catch (err) {
      console.error('notice mail enqueue failed:', err instanceof Error ? err.name : typeof err)
    }
    await deliverMail(env, now)
  },
}
