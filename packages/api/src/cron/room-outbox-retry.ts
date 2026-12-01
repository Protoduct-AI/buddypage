// 差し込み口: 部屋への知らせのやり直し（`room_outbox`。SPEC 6.2、9.4）。中身は room/outbox.ts の retryRoomOutbox（T1-4b）。
// cron/index.ts と wrangler.jsonc は触らずに済む。時刻を変えたいときは、仕様設計に言う。

import { retryRoomOutbox } from '../room/outbox'
import { CRON, type CronJob } from './types'

export const roomOutboxRetry: CronJob = {
  name: 'room-outbox-retry',
  schedule: CRON.everyMinute,
  async run(env, _ctx) {
    await retryRoomOutbox(env)
  },
}
