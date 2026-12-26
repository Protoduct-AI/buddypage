// `@cloudflare/workers-oauth-provider`（1.3.0 に完全に固定。MIT）の発行元を作る。
//
// **要求ごとに作る。** トークンの入口では、ライブラリの断りの理由（`onError` の `internal`）と、コールバックが
// 決めたこと（どのコード・どの予約）を、その要求だけの入れ物に集めるため。作るのは、設定を確かめるだけの軽い
// 仕事（KV にも D1 にも触らない）。設定（本体の URL）は `PUBLIC_ORIGIN` から作り、Host ヘッダーからは作らない。

import type {
  OAuthAuthorizationServer,
  OAuthErrorInternal,
  TokenExchangeCallbackOptions,
  TokenExchangeCallbackResult,
} from '@cloudflare/workers-oauth-provider'
import type { Bindings } from '../types'
import { ACCESS_TOKEN_TTL_SECONDS, GRANTABLE_SCOPES, GRANT_IDLE_TTL_SECONDS } from './constants'
import { oauthLibrary } from './library'

/** 本体の URL（末尾の `/` を除く）。http(s) の origin でなければ null（その配置は OAuth を答えない: 503）。 */
export function publicOrigin(env: Pick<Bindings, 'PUBLIC_ORIGIN'>): string | null {
  const raw = env.PUBLIC_ORIGIN?.trim().replace(/\/+$/, '')
  if (!raw) return null
  try {
    const url = new URL(raw)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== raw) return null
    return raw
  } catch {
    return null
  }
}

/** トークンの宛先（SPEC 7.3: `<本体の URL>/mcp`）。 */
export const resourceOf = (origin: string) => `${origin}/mcp`

export interface IssuerHooks {
  /** ライブラリが断ったときの理由（記録用。応答には出ない）。 */
  onRefused?(internal: OAuthErrorInternal): void
  /** コードの交換と更新の、ライブラリの確かめの後・書き込みの前に呼ばれる（provider.ts の台帳の印）。 */
  tokenExchangeCallback?(
    options: TokenExchangeCallbackOptions<Bindings>,
  ): Promise<TokenExchangeCallbackResult | undefined>
}

export async function makeIssuer(origin: string, hooks: IssuerHooks = {}): Promise<OAuthAuthorizationServer<Bindings>> {
  const { OAuthAuthorizationServer, OAuthError } = await oauthLibrary()
  return new OAuthAuthorizationServer<Bindings>({
    issuer: origin,
    resources: [resourceOf(origin)],
    authorizeEndpoint: `${origin}/oauth/authorize`,
    tokenEndpoint: `${origin}/oauth/token`,
    clientRegistrationEndpoint: `${origin}/oauth/register`,
    scopesSupported: [...GRANTABLE_SCOPES],
    // CIMD を主に、DCR も開ける（SPEC 7.3）。CIMD を開くには互換フラグ global_fetch_strictly_public が要る（wrangler.jsonc）。
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    // 許可の寿命（SPEC v08 2g.10）: つないだ時から30日（コードの交換のコールバックも同じ値を返す）。更新が通るたびに、
    // ライブラリが KV の許可の期限を「今から30日」に動かす。上限は置かない（本人の決め）。台帳（D1）の期限は、
    // provider.ts が同じ更新の取引で延ばす。KV は自分で書き換えない。
    refreshTokenTTL: GRANT_IDLE_TTL_SECONDS,
    refreshTokenIdleTTL: GRANT_IDLE_TTL_SECONDS,
    // コールバックが無い発行元で、券を出させない（台帳の印なしに出さない）。トークンの入口は必ず hooks を渡す。
    tokenExchangeCallback: async (options) => {
      if (!hooks.tokenExchangeCallback) {
        throw new OAuthError('server_error', {
          description: 'Token requests must go through the ledger.',
          statusCode: 500,
          internal: { category: 'ledger', reason: 'no_ledger_hook' },
        })
      }
      return hooks.tokenExchangeCallback(options)
    },
    onError: ({ internal }) => {
      hooks.onRefused?.(internal)
      // 記録は、段と理由の短い印だけ（トークン・コード・メールは、ここに来ない。説明文も出さない）。
      console.warn('oauth refused:', internal?.category ?? '-', internal?.reason ?? '-')
      return undefined
    },
  })
}
