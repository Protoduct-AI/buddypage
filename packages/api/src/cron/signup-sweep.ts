// 登録の数えの古い行を消す（SPEC_open_abuse_v01 の TU-6）。毎時。中身は差し込み口（クラウド版の `signup.sweep`）。
// 差し込みが無ければ（OSS 版）、何もしない。書き込み止めの間も何もしない。

import { primaryDb } from '../db/client'
import { signupGateSlot } from '../slots'
import { CRON, type CronJob } from './types'

export const signupSweep: CronJob = {
  name: 'signup-sweep',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    const slot = signupGateSlot()
    if (!slot?.sweep || env.WRITE_FREEZE === '1') return
    await slot.sweep({
      env: env as unknown as Readonly<Record<string, unknown>>,
      db: primaryDb(env.DB),
      now: Date.now(),
    })
  },
}
