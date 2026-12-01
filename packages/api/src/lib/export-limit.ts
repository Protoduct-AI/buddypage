// 書き出しの経路の、頻度の制限（束ね `RL_EXPORT`。人ごと 1 分 10 回。仮の値。docs/SLOTS.md）。TS-6 の
// `GET /api/sheets/:id/export.csv` が使う（1回で最大 10 万マスを計算の Worker に頼めるため。レビュー TS-6 の直したほうがよい2）。
// 形は書き換えの `writeLimit` と同じ: 束ねが無い・確かめられないときは通さない（503）。数えるのは利用者ごと（鍵でも、発行した人）。
// 画面の書き出しはブラウザーの中で作るので、ここを通らない。

import { API_STATUS, apiError } from '@app/shared'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

export const exportLimit = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = c.env.RL_EXPORT
  const unavailable = (detail: string) => {
    console.warn('export refused:', detail)
    return c.json(
      apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  if (!limiter) return unavailable('rate_limit_binding_missing')
  let success: boolean
  try {
    ;({ success } = await limiter.limit({ key: `export:${c.get('person').userId}` }))
  } catch {
    return unavailable('rate_limit_check_failed')
  }
  if (!success) {
    return c.json(
      apiError('rate_limited', 'Too many exports in a short time.', 'Wait a minute, then try again.'),
      API_STATUS.tooMany,
      { 'Retry-After': '60' },
    )
  }
  await next()
})
