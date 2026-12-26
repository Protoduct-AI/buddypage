// OAuth の層の答え。機械用の道（`/oauth/token` など）は OAuth の形（`error`、`error_description`）に、
// 製品の形（`message`、`fix`。SPEC 6.1）を足して返す。トークン・コード・メールは、どこにも入れない。

import { STATIC_SECURITY_HEADERS } from '@app/shared'

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export function oauthError(
  status: number,
  error: string,
  description: string,
  fix: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error, error_description: description, message: description, fix },
    { status, headers: { ...NO_STORE, ...headers } },
  )
}

/** 保守のための書き込み止め（WRITE_FREEZE）。`Retry-After` は app.ts の書き込み止めと同じ値。 */
export const maintenance = () =>
  oauthError(503, 'temporarily_unavailable', 'Changes are paused for maintenance.', 'Try again in a few minutes.', {
    'Retry-After': '300',
  })

/** 確かめられない・保存できない（D1 に書けない、ライブラリが落ちた）。券は渡さない。 */
export const unavailable = () =>
  oauthError(503, 'temporarily_unavailable', 'The request could not be completed.', 'Try again in a moment.')

/**
 * 同じ更新券を、別の要求が今使っている（SPEC 7.3「同時の更新」）。**`Retry-After` は付けない**（古い券での
 * 時間を決めた送り直しを促さない）。
 */
export const refreshBusy = () =>
  oauthError(
    503,
    'temporarily_unavailable',
    'This refresh token is being used by another request.',
    'Do not send this refresh token again. Read the newer tokens your other request saved, or sign in again.',
  )

/**
 * 利用者が無効（退会の猶予の間、運営が止めた）なので、更新しない（SPEC v08 2g.10 の D4）。許可は止めていない。
 * 利用者が戻れば、期限の内なら同じ更新券で続けられる。**`Retry-After` は付けない**（すぐには戻らない）。
 */
export const accountUnavailable = () =>
  oauthError(
    503,
    'temporarily_unavailable',
    'This account cannot use agents right now.',
    'Ask the account owner or an administrator. The connection works again once the account is active.',
  )

export function rateLimited(allowance: 'limited' | 'not_configured'): Response {
  return allowance === 'limited'
    ? oauthError(429, 'too_many_requests', 'Too many requests.', 'Wait a minute, then try again.', {
        'Retry-After': '60',
      })
    : oauthError(
        503,
        'temporarily_unavailable',
        'Rate limiting is not configured.',
        'Ask the administrator to bind it.',
      )
}

/**
 * OAuth の層が作った答えに、安全のヘッダーを付ける（本体のアプリの `securityHeaders` は、ここを通らないため）。
 * JSON にも付けてかまわない値だけ（CSP は付けない。CORS の答えを壊さない）。
 */
export function withSecurityHeaders(response: Response): Response {
  const copy = new Response(response.body, response)
  for (const name of [
    'Strict-Transport-Security',
    'X-Content-Type-Options',
    'Referrer-Policy',
    'X-Frame-Options',
  ] as const) {
    if (!copy.headers.has(name)) copy.headers.set(name, STATIC_SECURITY_HEADERS[name])
  }
  return copy
}
