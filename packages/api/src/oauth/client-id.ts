// トークンの入口の要求が名乗るクライアントの ID を、**ライブラリと同じ読み方で**読む。
//
// 元にしたもの: `@cloudflare/workers-oauth-provider` 1.3.0（MIT、Copyright (c) 2025 Cloudflare, Inc.。NOTICE）の
// `parseTokenEndpointRequest`・`parseBasicAuthorizationHeader`・`decodeFormUrlEncodedComponent`。版は完全に固定
// してあり（package.json）、版を上げるときは、この写しも見直す（flow.test.ts の「H1 a 200 to a revocation means D1 has it too」が見張る）。
//
//
// **版を上げるたびに、下の3つの写しを元と1行ずつ見比べる**（直しの一覧の 20）。元の場所（1.3.0 の
// `dist/oauth-provider.js`）と、見比べた版は、それぞれの関数の上に書いた。版を上げたら、元を開いて違いを写し、
// `CHECKED_AGAINST` を新しい版に書き換える（client-id.test.ts が、入っている版と合わないと落ちる）。
//
// 使ってよいのは、**ライブラリがそのクライアントを認証し終えたと分かった後だけ**（provider.ts）: 応答が 200、
// またはライブラリの断りの理由がクライアントの認証より後の段（`authorization-code-grant`・`refresh-token-grant`）。
// 試作D は Basic の中身を自前で読み、`+` の扱いがライブラリと違った（レビューの重い指摘の1）。

/** 下の写しを見比べた、ライブラリの版。版を上げたら、写しを見比べてから書き換える。 */
export const CHECKED_AGAINST = '1.3.0'

/**
 * クライアントの認証に使う欄。空の値は、無いものとして扱う（ライブラリと同じ）。
 * 写し 1/3: 元は `CLIENT_AUTHENTICATION_PARAMETERS` と `OAuthProviderImpl.parseTokenEndpointRequest` の欄の読み方
 * （1.3.0 の dist/oauth-provider.js、2606行目と3246〜3259行目あたり）。版を上げるたびに見比べる。
 */
const CLIENT_AUTHENTICATION_PARAMETERS = new Set([
  'client_id',
  'client_secret',
  'client_assertion',
  'client_assertion_type',
])

/**
 * 写し 2/3: 元は `decodeFormUrlEncodedComponent`（1.3.0 の dist/oauth-provider.js、5443行目あたり）。
 * 版を上げるたびに見比べる。
 */
function decodeFormUrlEncodedComponent(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, ' '))
}

type Basic = { kind: 'not-basic' } | { kind: 'malformed' } | { kind: 'credentials'; clientId: string }

/**
 * 写し 3/3: 元は `parseBasicAuthorizationHeader`（1.3.0 の dist/oauth-provider.js、5418行目あたり）。元は
 * `clientSecret` も返すが、ここでは ID だけを読む。版を上げるたびに見比べる。
 */
export function parseBasicAuthorizationHeader(header: string | null): Basic {
  if (!header) return { kind: 'not-basic' }
  const schemeEnd = header.search(/[ \t]/)
  if ((schemeEnd === -1 ? header : header.slice(0, schemeEnd)).toLowerCase() !== 'basic') return { kind: 'not-basic' }
  if (schemeEnd === -1) return { kind: 'malformed' }
  const encoded = header.slice(schemeEnd).trim()
  if (!encoded || /[ \t]/.test(encoded)) return { kind: 'malformed' }
  try {
    const credentials = atob(encoded)
    const separator = credentials.indexOf(':')
    if (separator === -1) return { kind: 'malformed' }
    return { kind: 'credentials', clientId: decodeFormUrlEncodedComponent(credentials.slice(0, separator)) }
  } catch {
    return { kind: 'malformed' }
  }
}

/** JWT の本体の `iss`（署名は見ない。ライブラリが確かめ終えた後にしか使わないため）。 */
function assertionIssuer(assertion: string): string | null {
  const part = assertion.split('.')[1]
  if (!part) return null
  try {
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)),
    )
    const iss = (JSON.parse(json) as { iss?: unknown }).iss
    return typeof iss === 'string' && iss.length > 0 ? iss : null
  } catch {
    return null
  }
}

/** 欄の値（クライアントの認証の欄は、空を除く）。2つ以上ならライブラリが断るので、null。 */
function field(form: FormData, name: string): string | null {
  const all = form.getAll(name).filter((v): v is string => typeof v === 'string')
  const values = CLIENT_AUTHENTICATION_PARAMETERS.has(name) ? all.filter((v) => v !== '') : all
  return values.length === 1 ? values[0] : null
}

/** 要求が名乗るクライアントの ID。読めなければ null。 */
export function presentedClientId(request: Request, form: FormData): string | null {
  const basic = parseBasicAuthorizationHeader(request.headers.get('Authorization'))
  if (basic.kind === 'credentials') return basic.clientId || null
  if (basic.kind === 'malformed') return null
  const assertion = field(form, 'client_assertion')
  if (assertion !== null || field(form, 'client_assertion_type') !== null) {
    return field(form, 'client_id') ?? (assertion ? assertionIssuer(assertion) : null)
  }
  return field(form, 'client_id')
}
