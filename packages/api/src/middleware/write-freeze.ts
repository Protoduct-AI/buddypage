import { API_STATUS, apiError } from '@app/shared'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// 保守のための書き込み止め（例: データベースの移行の間）。WRITE_FREEZE=1 のとき、書き換える要求を
// 503 と Retry-After で断る。読むだけの要求は通す。未設定か 0 のときは何もしない。Glance から引き継いだ。
// **例外は、認証情報の取り消しだけ**（SPEC v03 6.1）: API キーと、つないだエージェントの許可の DELETE。
// 書き込み止めはアプリの印で D1 は書けるので、止めている間も漏れた鍵・券をすぐ止められるようにする。
// 書くのは取り消しの行とその監査の行だけ（経路の中身がそうなっている）。共有の取り消しは例外に入れない。
// OAuth の機械用の取り消し（`/oauth/revoke`）は、OAuth の層（oauth/provider.ts）が同じ決まりで通す。
const CREDENTIAL_REVOCATIONS = [/^\/api\/api-keys\/[^/]+$/, /^\/api\/oauth-grants(?:\/[^/]+)?$/] as const
export const isCredentialRevocation = (method: string, path: string): boolean =>
  method === 'DELETE' && CREDENTIAL_REVOCATIONS.some((pattern) => pattern.test(path))

export const writeFreeze = createMiddleware<AppEnv>(async (c, next) => {
  if (c.env.WRITE_FREEZE !== '1' || SAFE_METHODS.has(c.req.method)) return next()
  if (isCredentialRevocation(c.req.method, c.req.path)) return next()
  return c.json(
    apiError('maintenance', 'Changes are paused for maintenance.', 'Try again in a few minutes.'),
    API_STATUS.unavailable,
    { 'Retry-After': '300' },
  )
})
