import { apiError } from '@app/shared'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { checkPublicOrigin } from '../auth/config'
import { bearerOf } from '../auth/request'
import type { AppEnv } from '../types'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** 部屋の接続でも使う。設定したオリジンと、実際の Origin ヘッダーを比べる。 */
export function isSameOrigin(c: Context<AppEnv>): boolean {
  const origin = checkPublicOrigin(c.env.PUBLIC_ORIGIN)
  return origin.ok && c.req.header('Origin') === origin.origin
}

// Glance の Origin 検査を、Cookie の名前に関係なく、Bearer の無い書き換え全部に適用する。
// Bearer の要求を、ログインの門で Cookie の認証に戻してはいけない（auth/person.ts）。
export const requireSameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  if (UNSAFE_METHODS.has(c.req.method) && bearerOf(c) === null && !isSameOrigin(c)) {
    return c.json(
      apiError('csrf', 'This request came from a different or unknown origin.', 'Open the app and try again.'),
      403,
    )
  }
  await next()
})
