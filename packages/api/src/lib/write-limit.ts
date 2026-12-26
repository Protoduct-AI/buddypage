// 書き換えの入口の、頻度の制限（束ね `RL_WRITE`。SPEC 5.1、6.1）。T1-5a の経路（アーティファクト、フォルダ）が使う。
//
// - 束ねが無ければ、通さない（503。SPEC 6.1「確かめられないとき: 頻度の制限の束ねが無い、も通さない」）。
// - 数えるのは、利用者ごと（`person.userId`）。API キーや OAuth で来ても、発行した人の枠で数える。
// - 荒いブレーキ（Cloudflare の場所ごとに数える。正確な回数ではない）:
//   "Rate limits that you define and enforce in your Worker are local to the Cloudflare location"
//   https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ （2026-11-24 に確かめた）
// - 呼び方は `const { success } = await env.RL_WRITE.limit({ key })`（同じ資料）。

import { API_STATUS, apiError } from '@app/shared'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

export const writeLimit = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = c.env.RL_WRITE
  const unavailable = (detail: string) => {
    // 断った理由を記録する（だれか、は記録しない）。
    console.warn('write refused:', detail)
    return c.json(
      apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  if (!limiter) return unavailable('rate_limit_binding_missing')
  let success: boolean
  try {
    ;({ success } = await limiter.limit({ key: `write:${c.get('person').userId}` }))
  } catch {
    return unavailable('rate_limit_check_failed')
  }
  if (!success) {
    return c.json(
      apiError('rate_limited', 'Too many changes in a short time.', 'Wait a minute, then try again.'),
      API_STATUS.tooMany,
      { 'Retry-After': '60' },
    )
  }
  await next()
})

/**
 * ファイルを上げる経路の頻度の制限（TD-1。SPEC_files_v02 の 5.5: 1人 1分 10 回）。束ね `RL_UPLOAD` で数える。
 * `RL_UPLOAD` の無い配置（手で書いた古い設定や、テストの設定）では `RL_WRITE` に落とす（束ねの設定は変えない）。
 * どちらも無ければ通さない（503。`writeLimit` と同じ）。数えるのは利用者ごと（券の道も、券を出した人の枠）。
 * 呼ぶ側の道（`PUT /files`・後で `PUT /mcp/upload`）が使う。
 */
export async function uploadAllowed(
  env: Pick<AppEnv['Bindings'], 'RL_UPLOAD' | 'RL_WRITE'>,
  userId: string,
): Promise<'ok' | 'limited' | 'unavailable'> {
  const limiter = env.RL_UPLOAD ?? env.RL_WRITE
  if (!limiter) return 'unavailable'
  try {
    const { success } = await limiter.limit({ key: `upload:${userId}` })
    return success ? 'ok' : 'limited'
  } catch {
    return 'unavailable'
  }
}

export const uploadLimit = createMiddleware<AppEnv>(async (c, next) => {
  const verdict = await uploadAllowed(c.env, c.get('person').userId)
  if (verdict === 'unavailable') {
    console.warn(
      'upload refused:',
      c.env.RL_UPLOAD || c.env.RL_WRITE ? 'rate_limit_check_failed' : 'rate_limit_binding_missing',
    )
    return c.json(
      apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  if (verdict === 'limited') {
    return c.json(
      apiError('rate_limited', 'Too many uploads in a short time.', 'Wait a minute, then try again.'),
      API_STATUS.tooMany,
      { 'Retry-After': '60' },
    )
  }
  await next()
})
