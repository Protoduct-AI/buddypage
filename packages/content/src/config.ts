// 中身の Worker の設定（SPEC v07 4.2）。秘密は無い（この Worker は、ログイン・cookie・D1・R2 を持たない）。
//
// - `CONTENT_ORIGIN`: この Worker のオリジン（runner の CSP の `script-src`・`font-src` に入る）。
// - `APP_ORIGINS`: 本体のオリジン。空白で区切って並べられる（検証用のように本体が2つあるとき）。runner の
//   `frame-ancestors` に入る（無いと、ほかのサイトが runner を自分の枠に入れて描かせられる。TP-0 の 4.4 の8）。
//
// どれかがおかしいとき（置き換え前の値、オリジンでない、本体と中身が同じオリジン）は、全部の依頼を 503 で断る
// （「起動を断る」。間違った設定のまま、守りの弱い形で配らない）。

export interface ContentEnv {
  ASSETS: { fetch(request: Request): Promise<Response> }
  CONTENT_ORIGIN?: string
  APP_ORIGINS?: string
}

export interface ContentConfig {
  contentOrigin: string
  appOrigins: string[]
}

export type ConfigResult = { ok: true; config: ContentConfig } | { ok: false; problem: string }

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * オリジンとして使える文字か。`https://host[:port]` だけ。`http:` は手元（localhost・127.0.0.1・[::1]）だけ。
 * 道・問い・`#`・ユーザー名・ワイルドカードは断る（CSP にそのまま書くので、空白や `;` も入れさせない）。
 */
export function checkOrigin(raw: string): string | null {
  if (raw === '' || raw !== raw.trim() || /[\s;,'"*]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.origin !== raw) return null
  if (url.protocol === 'https:') return raw
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return raw
  return null
}

export function readConfig(env: Pick<ContentEnv, 'CONTENT_ORIGIN' | 'APP_ORIGINS'>): ConfigResult {
  const rawContent = env.CONTENT_ORIGIN ?? ''
  const rawApps = env.APP_ORIGINS ?? ''
  if (rawContent.includes('REPLACE_WITH_') || rawApps.includes('REPLACE_WITH_'))
    return { ok: false, problem: 'CONTENT_ORIGIN or APP_ORIGINS still has a placeholder value' }
  const contentOrigin = checkOrigin(rawContent)
  if (contentOrigin === null) return { ok: false, problem: 'CONTENT_ORIGIN is not an origin' }
  const parts = rawApps.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { ok: false, problem: 'APP_ORIGINS is empty' }
  const appOrigins: string[] = []
  for (const part of parts) {
    const origin = checkOrigin(part)
    if (origin === null) return { ok: false, problem: 'APP_ORIGINS has a value that is not an origin' }
    if (origin === contentOrigin)
      return { ok: false, problem: 'APP_ORIGINS must not include CONTENT_ORIGIN (the app and the content must differ)' }
    if (!appOrigins.includes(origin)) appOrigins.push(origin)
  }
  return { ok: true, config: { contentOrigin, appOrigins } }
}
