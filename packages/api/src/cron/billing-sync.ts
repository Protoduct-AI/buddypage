// 課金の突き合わせ（TK-3。SPEC v08 の 7.3）。毎時。中身は差し込み口（クラウド版の `billing.reconcile`）。
// 外の支払いの仕組みを正として、写しの表を直す（外からの知らせが止まっていても、ここで直る）。
// 差し込みが無ければ（OSS 版）、何もしない。書き込み止めの間も何もしない。

import { primaryDb } from '../db/client'
import { billingSlot } from '../slots'
import { CRON, type CronJob } from './types'

export const billingSync: CronJob = {
  name: 'billing-sync',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    const slot = billingSlot()
    if (!slot || env.WRITE_FREEZE === '1') return
    await slot.reconcile({
      env: env as unknown as Readonly<Record<string, unknown>>,
      db: primaryDb(env.DB),
      now: Date.now(),
    })
  },
}
