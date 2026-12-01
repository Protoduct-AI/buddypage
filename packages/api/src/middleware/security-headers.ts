import { STATIC_SECURITY_HEADERS, buildCsp, parseContentOrigin, serializeCsp } from '@app/shared'
import { createMiddleware } from 'hono/factory'
import { secureHeaders } from 'hono/secure-headers'
import { withLoginConfigurationResponse } from '../auth/config-error'
import { loginCspExtras } from '../auth/csp'
import type { AppEnv } from '../types'

// 安全のヘッダー（SPEC 8.1）。値は @app/shared の定義（Glance の値を引き継いだもの）。
// 画面の静的ファイルには、同じ定義から作った `_headers` が付く（packages/web/vite.config.ts）。
// 要求ごとに作るのは、配置の設定（ログインの提供元）で足す先が変わるため。
//
// **道ごとの厳しい上書き**（SPEC v03 9.1「公開リンクの決まり」）。経路が自分で付けた値は使わず、ここで道から決める
// （経路が自分の CSP で緩められないように。一覧は `STRICTER_PATHS` だけで、テストが見張る）:
// - 公開リンクの添付（`/s/<印>/attachments/<ハッシュ>`）: `Content-Security-Policy: default-src 'none'; sandbox;
//   frame-ancestors 'none'`。
//   人が上げたファイルを同じオリジンで返すので、万一ブラウザーが中身を文書として開いても、何も読み込まず、
//   スクリプトも動かず、別のオリジン扱いにする。
// - 文書の添付（`/api/artifacts/<ID>/attachments/<添付の ID>`。T2a-7）: 同じ CSP。上げた画像を同じオリジンで返すので、
//   公開リンクの添付と同じ理由（画面は <img> でしか描かないが、直接開かれたときの守り）。
// - 公開リンクの道（`/s/…`）: `Referrer-Policy: no-referrer`。印が URL の道にあるので、どこへも送らない。
export const PUBLIC_ATTACHMENT_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'"
export const STRICTER_PATHS = [
  { pattern: /^\/s\/[^/]+\/attachments\/[^/]+$/, header: 'Content-Security-Policy', value: PUBLIC_ATTACHMENT_CSP },
  {
    pattern: /^\/api\/artifacts\/[^/]+\/attachments\/[^/]+$/,
    header: 'Content-Security-Policy',
    value: PUBLIC_ATTACHMENT_CSP,
  },
  { pattern: /^\/s\//, header: 'Referrer-Policy', value: 'no-referrer' },
  // メールの止めるページ（TM-1）。URL に印があるので、ほかへ渡さない。
  { pattern: /^\/mail\//, header: 'Referrer-Policy', value: 'no-referrer' },
] as const

declare module '../types' {
  interface Variables {
    /** 同意の画面（`/oauth/authorize`）だけ: フォームの送り先として足す、クライアントの戻り先（T1-2b の直し J）。 */
    'oauth.formAction'?: string
  }
}

/** 同意の画面の道。ここだけ、`form-action` に、確かめ済みのクライアントの戻り先を1つ足せる。 */
export const CONSENT_PATH = '/oauth/authorize'

/**
 * クライアントの戻り先（`redirect_uri`）から、`form-action` に足す値を作る（直し J）。
 * Chrome などは、フォームを送った後の**転送の先**にも `form-action` を当てる。同意の画面の「許可する」「断る」は、
 * 自分の道へ送った後、クライアントの戻り先へ 302 で転送するので、`'self'` だけだと、転送が止まる（本物の環境の
 * T1-2b で見つけた。手元の試験は fetch で答えを読んでいたので、見えなかった）。
 * - http・https: その出どころ（`http://127.0.0.1:9999` など）。道や問いは入れない。
 * - アプリの独自の形: RFC 8252 7.1 の逆ドメインの形（`com.example.app:` のように「.」を含む）か、
 *   知っているエージェントのアプリの形（`KNOWN_APP_SCHEMES`）だけ。その形だけを足す（CSP の scheme-source）。
 *   OS の受け口（`ms-msdt:`、`search-ms:` など）は、登録はできても足さない（レビューの指摘。前は `'self'` だけなので
 *   たまたま止まっていた）。
 * - それ以外（形の崩れたもの、`javascript:`・`data:` など）: 足さない（転送は止まるが、守りは緩めない）。
 */
const REVERSE_DOMAIN_SCHEME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+:$/
export const KNOWN_APP_SCHEMES: ReadonlySet<string> = new Set([
  'cursor:',
  'vscode:',
  'vscode-insiders:',
  'windsurf:',
  'zed:',
])
const HTTP_ORIGIN = /^https?:\/\/[a-z0-9.\-[\]:]+$/
export function formActionSourceFor(redirectUri: string): string | null {
  let url: URL
  try {
    url = new URL(redirectUri)
  } catch {
    return null
  }
  const scheme = url.protocol.toLowerCase()
  if (scheme === 'http:' || scheme === 'https:') {
    const origin = `${scheme}//${url.host.toLowerCase()}`
    return HTTP_ORIGIN.test(origin) ? origin : null
  }
  if (KNOWN_APP_SCHEMES.has(scheme) || REVERSE_DOMAIN_SCHEME.test(scheme)) return scheme
  return null
}

/** 配置の中身のオリジン（確かめた値）。無い・だめなら null（殻の `frame-src` は今までどおり）。 */
export function contentOriginOf(env: { CONTENT_ORIGIN?: string; PUBLIC_ORIGIN?: string } | undefined): string | null {
  return parseContentOrigin(env?.CONTENT_ORIGIN, env?.PUBLIC_ORIGIN)
}

export const securityHeaders = createMiddleware<AppEnv>(async (c, next) => {
  // 中身のオリジンは、殻の全体の `frame-src` に足す（v07 3b 章の V4）。同意の画面には足さない（v07 4.2。ページの枠を
  // 出さない画面で、許す先を増やさない）。そこは今までどおり（`'self'` とログインの提供元）。
  // 末尾の `/` があっても同じ画面として扱う（外し損ねて許す先が増えないように。TP-4 のレビュー1の任意4）。
  const onConsent = c.req.path.replace(/\/+$/, '') === CONSENT_PATH
  const contentOrigin = onConsent ? null : contentOriginOf(c.env)
  await secureHeaders({
    strictTransportSecurity: STATIC_SECURITY_HEADERS['Strict-Transport-Security'],
    xFrameOptions: STATIC_SECURITY_HEADERS['X-Frame-Options'],
    xContentTypeOptions: STATIC_SECURITY_HEADERS['X-Content-Type-Options'],
    referrerPolicy: STATIC_SECURITY_HEADERS['Referrer-Policy'],
    contentSecurityPolicy: buildCsp(loginCspExtras(c.env), contentOrigin),
  })(c, () => withLoginConfigurationResponse(c, next))
  const formAction = c.req.path === CONSENT_PATH ? c.get('oauth.formAction') : undefined
  if (formAction) {
    const directives = buildCsp(loginCspExtras(c.env), contentOrigin)
    if (!directives.formAction.includes(formAction)) directives.formAction.push(formAction)
    c.res = new Response(c.res.body, c.res)
    c.res.headers.set('Content-Security-Policy', serializeCsp(directives))
  }
  const rules = STRICTER_PATHS.filter((rule) => rule.pattern.test(c.req.path))
  if (rules.length === 0) return
  // 画面の静的ファイルの答えは、ヘッダーを書き換えられない（workerd）ので、写しに替えてから付ける。
  // Hono は c.res を替えるときに前の答えのヘッダーを写すので、替えた**後に**付ける。
  c.res = new Response(c.res.body, c.res)
  for (const rule of rules) c.res.headers.set(rule.header, rule.value)
})
