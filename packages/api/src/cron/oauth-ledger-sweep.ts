// OAuth の台帳の掃除（T1-8a1。SPEC 7.3）。1時間ごと（毎時17分）。
//
// 消すもの（試作D の値。ledger.ts の `purge`）: 期限の切れた同意の記録とアクセス券、期限から1日たったコード、
// 終わって（取り消し・期限切れ）から30日たった許可（とその券。外部キーの CASCADE）。使っている許可は、コードの
// 期限が過ぎても消さない。使用済みの更新券は、使ってから30日で消す（SPEC v08 2g.10 の D5。許可に上限が無くなった
// ので、行が増え続けないように）。30日の内の使用済みの券は残す（何世代前の再利用でも見つけるため）。
// ライブラリの KV は、記録ごとの寿命（expirationTtl）で消える。ここでは触らない。
//
// 書き込み止め（WRITE_FREEZE=1）の間は、何も消さない（次の回にまとめて消える）。

import { ledgerFor } from '../oauth/provider'
import { CRON, type CronJob } from './types'

export const oauthLedgerSweep: CronJob = {
  name: 'oauth-ledger-sweep',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    const removed = await ledgerFor(env).purge(Date.now())
    // 記録は数だけ（ID も券も出さない）。
    console.log('oauth ledger sweep:', JSON.stringify(removed))
  },
}
