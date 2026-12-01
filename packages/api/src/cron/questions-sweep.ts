// 質問のカードの片づけ（T2a-10）。1時間ごと（毎時17分）。
//
// 期限を過ぎて待っているカードを「答えなし」にし、終わって（答えた・閉じた・答えなし）から30日たった行を消す
// （db/questions.ts の `sweepQuestions`）。読むときにもその場で「答えなし」にするので、ここは表を小さく保つため。
// 書き込み止め（WRITE_FREEZE=1）の間は、何もしない（次の回にまとめて片づく）。

import { primaryDb } from '../db/client'
import { sweepQuestions } from '../db/questions'
import { CRON, type CronJob } from './types'

export const questionsSweep: CronJob = {
  name: 'questions-sweep',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    await sweepQuestions(primaryDb(env.DB), Date.now())
  },
}
