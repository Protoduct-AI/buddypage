// アプリの中の知らせの片づけ（T2b-1）。1日1回。
//
// 読んだ知らせは30日、読んでいない知らせも90日を過ぎたら消す（db/notifications.ts の `sweepNotices`）。
// 数の上限（1人100個）は、書くたびに掛けてある。段1の `room.damaged`（管理者あて）は触らない。
// 書き込み止め（WRITE_FREEZE=1）の間は、何もしない（次の回にまとめて片づく）。

import { primaryDb } from '../db/client'
import { sweepNotices } from '../db/notifications'
import { CRON, type CronJob } from './types'

export const noticesSweep: CronJob = {
  name: 'notices-sweep',
  schedule: CRON.daily,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    await sweepNotices(primaryDb(env.DB), Date.now())
  },
}
