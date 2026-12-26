// OAuth の層（T1-8a1。SPEC 7.3）。index.ts が、Worker の入口をこの `withOAuth` で包む。
//
// 作り（試作D の「案ア」）: `@cloudflare/workers-oauth-provider`（1.3.0 に完全に固定。MIT）に、D1 の台帳
// （ledger.ts）を足す。**ライブラリ（KV）と台帳（D1）の両方が「よい」と言ったときだけ通す。**
// 元にしたもの: 試作D の auth/src/worker.ts（社内）。3回目のレビューの条件を入れて書き直した。
//
// この層が答える道（それ以外は、本体のアプリ `inner` に渡す）:
//   /mcp/upload                                            → エージェントの上げる券の道（TD-6。mcp/upload.ts。券を自分で確かめる）
//   /mcp、/mcp/…、/.well-known/oauth-protected-resource…  → トークン（か API キー）を確かめてから mcp/server.ts
//   /.well-known/oauth-authorization-server…              → ライブラリ（発行元の案内）
//   /oauth/register                                        → ライブラリ（DCR）。頻度の制限つき
//   /oauth/token、/oauth/revoke                            → ライブラリを、台帳で前後から包む（下の順番）
// 人が開く道（/oauth/authorize）は、本体のアプリの oauth/consent.ts が答える（ログインと CSRF の守りがあるため）。
// 道は**完全一致**で見る（`/oauth/TOKEN`、`/oauth/token/` はここで答えず、本体のアプリに渡る）。
//
// トークンの入口の順番（ライブラリが断る要求で、台帳が変わらないように）:
//   1. 前: 出されたコード・更新券のハッシュを計算するだけ。**何も書かない。**
//   2. 中: ライブラリがクライアントを認証し、コード・更新券・PKCE・送り先を確かめた後、書き込む前に、コール
//      バックが呼ばれる。そこで台帳に1文で印を付ける（コード: 使用済みに。更新券: 予約の番号を付けて使用中に）。
//   3. 後: 出た券を、1つの取引で台帳に記録する。書けなければ券を渡さない（503）。
//      ライブラリが断ったときは、**断りの理由（onError の internal）が「クライアントの認証より後の段」で、
//      はっきり再利用と分かるときだけ**、許可を止める（ふつうの 400 には結びつけない）:
//        - コード: ライブラリが `code_replayed`（そのクライアントのコードの2回目）と言ったとき。
//        - 更新券: ライブラリが `refresh_token_mismatch`・`grant_not_found` で断り、台帳がその券を「そのクライアント
//          に出した使用済みの券」と知っているとき（ライブラリは今と直前の世代しか見ないので、何世代前でも、ここで
//          見つける）。
//   取り消し（RFC 7009）は、ライブラリが 200 を返した（クライアントを受け入れた）後に、台帳が知っている、その
//   クライアントの券だけに効かせる。**台帳に書けなければ 200 を返さない**（503）。
//
// 書き込み止め（WRITE_FREEZE=1）: 登録・交換・更新を 503 で断る（OAuth の層は本体のアプリより先に
// 答えるので、ここで見る。SLOTS 7章の 3）。**`/oauth/revoke` の取り消しだけは通す**（SPEC v03 6.1 の例外。
// `/oauth/token` での取り消しは止めたまま）。同意の画面は consent.ts で断る。`/mcp` の書き換えの道具は T1-8a2。

import { PRODUCT, isOAuthScope } from '@app/shared'
import { primaryDb, primaryOnly } from '../db/client'
import { sha256Hex } from '../db/hash'
import { checkApiKey, looksLikeApiKey } from '../lib/api-key'
import { mcpHandler } from '../mcp/server'
import { MCP_UPLOAD_PATH, mcpUpload } from '../mcp/upload'
import type { Bindings, OAuthPerson, Person } from '../types'
import { presentedClientId } from './client-id'
import {
  GRANTABLE_SCOPES,
  GRANT_IDLE_TTL_MS,
  GRANT_IDLE_TTL_SECONDS,
  GRANT_LAST_USED_THROTTLE_MS,
  SCOPE_OFFLINE,
  SCOPE_READ,
} from './constants'
import { makeIssuer, publicOrigin, resourceOf } from './issuer'
import { oauthLibrary } from './library'
import { type Ledger, ledger } from './ledger'
import { allow, clientAddress } from './rate-limit'
import {
  accountUnavailable,
  maintenance,
  oauthError,
  rateLimited,
  refreshBusy,
  unavailable,
  withSecurityHeaders,
} from './responses'
import { sqlOf } from './sql'

export type WorkerHandler = ExportedHandler<Bindings> & { fetch: NonNullable<ExportedHandler<Bindings>['fetch']> }

/** `/mcp` の先（T1-8a2 の mcp/server.ts）。テストが差し替えられるように、引数にしてある。 */
export interface McpTarget {
  fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response>
}

export interface OAuthLayerOptions {
  mcp?: McpTarget
  /**
   * `PUT /mcp/upload`（TD-6。エージェントの上げる券。mcp/upload.ts）。券は OAuth の券でも API キーでもないので、
   * `/mcp` の守り（トークンの確かめ）の前で分けて、ここへ渡す。テストが差し替えられるように、引数にしてある。
   */
  upload?: McpTarget
  /** 今の時刻（ミリ秒）。既定は Date.now。 */
  now?: () => number
}

/** 台帳（主のデータベースだけを読む D1 の上）。 */
export const ledgerFor = (env: Pick<Bindings, 'DB'>): Ledger => ledger(sqlOf(primaryOnly(env.DB)))

/** 秒をミリ秒に（ライブラリの数は秒。台帳はミリ秒。SLOTS 7章の 13）。 */
const ms = (seconds: number) => seconds * 1000

const isWriteFrozen = (env: Bindings) => env.WRITE_FREEZE === '1'

/** ライブラリの断りの理由のうち、クライアントの認証を通った後の段（認証の前の断りでは、台帳に触らない）。 */
const AFTER_CLIENT_AUTH = new Set(['authorization-code-grant', 'refresh-token-grant'])

/** コード・券の形（`利用者:許可:秘密`）から、許可の ID を取る。ライブラリの形。形が違えば null（断る側に倒れる）。 */
export function grantIdOfIssued(value: string): string | null {
  const parts = value.split(':')
  return parts.length === 3 && parts[1] ? parts[1] : null
}

// ---------------------------------------------------------------------------------------------
// トークンの入口（交換・更新・取り消し）
// ---------------------------------------------------------------------------------------------

interface TokenContext {
  presentedHash?: string
  grantId?: string
  codeClaimed?: boolean
  reservationId?: string
  busy?: boolean
  /** 利用者が無効で、更新を断った（SPEC v08 2g.10 の D4）。 */
  inactive?: boolean
  refused: { category: string; reason: string }[]
}

async function tokenEndpoint(
  request: Request,
  env: Bindings,
  ctx: ExecutionContext,
  origin: string,
  now: () => number,
  mode: 'token' | 'revoke',
): Promise<Response> {
  // 書き込み止めの間も、`/oauth/revoke` の取り消しだけは通す（SPEC v03 6.1。認証情報の取り消しの例外）。
  // コードの交換・更新（`/oauth/token`）は止めたまま。
  if (isWriteFrozen(env) && mode !== 'revoke') return maintenance()

  let form: FormData | null = null
  try {
    form = await request.clone().formData()
  } catch {
    form = null // 形の誤りは、ライブラリが答える（台帳には触らない）。
  }
  const text = (name: string) => {
    const value = form?.getAll(name)
    return value?.length === 1 && typeof value[0] === 'string' && value[0] ? value[0] : null
  }
  const grantType = text('grant_type')
  const clientId = form ? presentedClientId(request, form) : null
  const kind = grantType ?? (text('token') ? 'revocation' : 'unknown')

  // `/oauth/revoke` は取り消しだけ（交換・更新は `/oauth/token`）。
  if (mode === 'revoke' && kind !== 'revocation') {
    return oauthError(
      400,
      'invalid_request',
      'This endpoint only revokes tokens.',
      'Send token requests to /oauth/token.',
    )
  }

  const limited = await allow(env.RL_TOKEN, `token:${kind}:${clientId ?? '-'}:${clientAddress(request)}`)
  if (limited !== 'ok') return rateLimited(limited)

  const context: TokenContext = { refused: [] }
  const presented =
    grantType === 'authorization_code' ? text('code') : grantType === 'refresh_token' ? text('refresh_token') : null
  if (presented) context.presentedHash = await sha256Hex(presented)
  const book = ledgerFor(env)
  const { OAuthError } = await oauthLibrary()

  const issuer = await makeIssuer(origin, {
    onRefused: (internal) =>
      context.refused.push({ category: internal?.category ?? '', reason: internal?.reason ?? '' }),
    // ライブラリがクライアントを認証し、コード・更新券・PKCE を確かめた後、書き込む前に呼ばれる。
    tokenExchangeCallback: async (o) => {
      const hash = context.presentedHash
      if (!hash) {
        throw new OAuthError('server_error', {
          description: 'Token request was not recorded.',
          statusCode: 500,
          internal: { category: 'ledger', reason: 'not_recorded' },
        })
      }
      context.grantId = o.grantId

      if (o.grantType === 'authorization_code') {
        const claim = await book.claimCode(hash, o.grantId, o.clientId, now())
        if (claim !== 'claimed') {
          // 2回目の利用は、コードが漏れたということ。その許可は、ここで終わり（OAuth 2.1）。
          if (claim === 'used') await book.revokeGrant(o.grantId, 'code_replayed', now())
          // invalid_grant は、ライブラリにも KV の許可と券を消させる。
          throw new OAuthError('invalid_grant', {
            description: claim === 'expired' ? 'Authorization code expired.' : 'Authorization code is not valid.',
            internal: { category: 'ledger', reason: `code_${claim}` },
          })
        }
        context.codeClaimed = true
        // 更新券は「離れている間も使い続ける」に同意した人だけ（SPEC 7.3）。
        if (!o.scope.includes(SCOPE_OFFLINE)) return { refreshTokenTTL: 0 }
        return { refreshTokenTTL: GRANT_IDLE_TTL_SECONDS }
      }

      if (o.grantType === 'refresh_token') {
        if (!o.scope.includes(SCOPE_OFFLINE)) {
          throw new OAuthError('invalid_grant', {
            description: 'This grant cannot be refreshed.',
            internal: { category: 'ledger', reason: 'no_offline_access' },
          })
        }
        const claim = await book.claimRefresh(hash, o.grantId, o.clientId, now())
        if (claim.kind === 'claimed') {
          context.reservationId = claim.reservationId
          return undefined
        }
        if (claim.kind === 'inactive') {
          // 利用者が無効（退会の猶予の間、運営が止めた）: 券を出さず、期限も延ばさず、許可は止めない（SPEC v08
          // 2g.10 の D4）。予約はしていない。temporarily_unavailable なので、ライブラリも KV の許可を消さない。
          context.inactive = true
          throw new OAuthError('temporarily_unavailable', {
            description: 'This account cannot use agents right now.',
            statusCode: 503,
            internal: { category: 'ledger', reason: 'user_inactive' },
          })
        }
        if (claim.kind === 'busy') {
          // 同じ券を、ほかの要求が今使っている。まだ再利用ではない: 何も止めない（SPEC 7.3）。
          context.busy = true
          throw new OAuthError('temporarily_unavailable', {
            description: 'This refresh token is being used by another request.',
            statusCode: 503,
            internal: { category: 'ledger', reason: 'refresh_busy' },
          })
        }
        if (claim.kind === 'grace') {
          // 直前の世代の券が、同じクライアントから猶予の内に来た（同時の更新の2つめ）。許可は止めず、券も出さない。
          // 回数は記録に残す（SPEC v03 7.3）。
          console.warn('oauth refresh grace: previous generation within the grace window')
          context.busy = true
          throw new OAuthError('temporarily_unavailable', {
            description: 'This refresh token was just replaced by another request.',
            statusCode: 503,
            internal: { category: 'ledger', reason: 'refresh_grace' },
          })
        }
        // 使用済みの券（猶予に当たらないもの）: 持ち主と盗んだ人を見分けられないので、許可ごと止める（RFC 9700 4.14.2）。
        if (claim.kind === 'reused') await book.revokeGrant(o.grantId, 'refresh_token_reused', now())
        // ライブラリは知っていて、台帳が記録していない券（渡していない券）。食い違いは、断る側に倒す。
        if (claim.kind === 'unknown') await book.revokeGrant(o.grantId, 'unrecorded_refresh_token', now())
        throw new OAuthError('invalid_grant', {
          description: 'This refresh token is no longer valid.',
          internal: { category: 'ledger', reason: `refresh_${claim.kind}` },
        })
      }

      // ほかの種類は開けていない。開けるときは、先に台帳に教える（SPEC 7.3）。
      throw new OAuthError('unsupported_grant_type', {
        description: 'Unsupported grant type.',
        internal: { category: 'ledger', reason: 'grant_type_unknown' },
      })
    },
  })

  // `/oauth/revoke` は、ライブラリの入口（`/oauth/token`）に、同じ中身で渡す。
  const forLibrary = mode === 'revoke' ? new Request(`${origin}/oauth/token`, request) : request
  let response: Response
  try {
    response = await issuer.fetch(forLibrary, env, ctx)
  } catch (error) {
    // ライブラリか台帳が落ちた。予約していれば、自分の予約だけ戻す。券は渡さない。
    console.warn('oauth token endpoint failed:', error instanceof Error ? error.name : typeof error)
    if (context.reservationId && context.presentedHash) {
      await book.releaseRefresh(context.presentedHash, context.reservationId, now()).catch(() => undefined)
    }
    return unavailable()
  }
  const refusedAfterAuth = (reason: string) =>
    context.refused.some((r) => AFTER_CLIENT_AUTH.has(r.category) && r.reason === reason)

  // ── 取り消し ──
  if (kind === 'revocation') {
    // 200 は「ライブラリがクライアントを受け入れた」こと（知らない券にも 200 を返す）。台帳は、その券が何かを
    // 自分で決め、そのクライアントのものだけに触る。台帳に書けなければ、200 を返さない。
    const token = text('token')
    if (response.status === 200 && clientId && token) {
      try {
        const done = await book.revokePresentedToken(await sha256Hex(token), clientId, now())
        if (done.kind === 'grant') await forgetGrantsInKv(env, origin, [done.grantId], grantOwner(token))
      } catch {
        return unavailable()
      }
    }
    return response
  }

  // ── コードの交換 ──
  if (grantType === 'authorization_code') {
    if (response.status === 200) {
      if (!context.codeClaimed || !context.grantId || !context.presentedHash) return unavailable()
      try {
        const issued = (await response.clone().json()) as {
          access_token?: unknown
          refresh_token?: unknown
          expires_in?: unknown
        }
        if (typeof issued.access_token !== 'string' || typeof issued.expires_in !== 'number') return unavailable()
        const at = now()
        const refresh = typeof issued.refresh_token === 'string' ? issued.refresh_token : null
        const recorded = await book.recordFirstTokens({
          grantId: context.grantId,
          codeHash: context.presentedHash,
          accessHash: await sha256Hex(issued.access_token),
          accessExpiresAt: at + ms(issued.expires_in),
          refreshHash: refresh ? await sha256Hex(refresh) : null,
          grantExpiresAt: at + (refresh ? GRANT_IDLE_TTL_MS : ms(issued.expires_in)),
          now: at,
        })
        // 台帳が知らない券は `/mcp` で通らないので、渡しても役に立たない。コードは使い切ったので、同意し直し。
        if (!recorded) return unavailable()
      } catch {
        return unavailable()
      }
      return response
    }
    // ライブラリが「そのクライアントの、使い終わったコードの2回目」と確かめた。許可を止める（KV はライブラリが
    // もう消した）。ほかの断り（形の誤り、認証の失敗、別のクライアント、PKCE の違い）では、何も変えない。
    if (refusedAfterAuth('code_replayed') && context.presentedHash && presented) {
      const grantId = grantIdOfIssued(presented)
      if (grantId) await book.endGrantOfReplayedCode(context.presentedHash, grantId, now()).catch(() => undefined)
    }
    return response
  }

  // ── 更新 ──
  if (grantType === 'refresh_token' && context.presentedHash) {
    if (response.status === 200) {
      if (!context.reservationId) return unavailable() // 予約なしで出た券は、決して渡さない。
      try {
        const issued = (await response.clone().json()) as {
          access_token?: unknown
          refresh_token?: unknown
          expires_in?: unknown
        }
        if (
          typeof issued.access_token !== 'string' ||
          typeof issued.refresh_token !== 'string' ||
          typeof issued.expires_in !== 'number'
        ) {
          return unavailable()
        }
        const at = now()
        const done = await book.completeRefresh({
          oldHash: context.presentedHash,
          reservationId: context.reservationId,
          newRefreshHash: await sha256Hex(issued.refresh_token),
          accessHash: await sha256Hex(issued.access_token),
          accessExpiresAt: at + ms(issued.expires_in),
          // ライブラリは、この更新で KV の許可の期限を「今から30日」にした（発行元の `refreshTokenIdleTTL`）。台帳も、
          // 同じ取引で同じだけ延ばす（SPEC v08 2g.10 の D2）。書けなければ券は渡さないので、KV だけ延びた許可は、
          // 台帳の期限（短いほう）で切れる。
          grantExpiresAt: at + GRANT_IDLE_TTL_MS,
          now: at,
        })
        // 記録できない（予約を引き継がれた、許可が止まった、利用者が無効になった）: 何も渡さない。予約がまだ自分のものなら、
        // 30秒たてば、元の券でやり直せる（その間は「待って」）。
        if (!done) return unavailable()
      } catch {
        return unavailable()
      }
      return response
    }
    if (context.inactive) return accountUnavailable()
    if (context.busy) return refreshBusy()
    // ライブラリが出さなかった。予約していたら、自分の予約だけ戻す。
    if (context.reservationId) {
      await book.releaseRefresh(context.presentedHash, context.reservationId, now()).catch(() => undefined)
    }
    // ライブラリが先に断った古い世代: 台帳が「そのクライアントに出した使用済みの券」と知っていれば、許可ごと止める。
    if ((refusedAfterAuth('refresh_token_mismatch') || refusedAfterAuth('grant_not_found')) && clientId) {
      try {
        await book.endGrantOfUsedRefresh(context.presentedHash, clientId, now())
      } catch {
        return unavailable()
      }
    }
    return response
  }

  return response
}

/** 券の形（`利用者:許可:秘密`）から、利用者の ID（KV のキーに要る）。 */
const grantOwner = (value: string): string | null => {
  const parts = value.split(':')
  return parts.length === 3 && parts[0] ? parts[0] : null
}

/**
 * D1 で止めたと確定した許可を、KV からも消す（ライブラリの `revokeGrant`）。**渡された ID だけ。** KV の一覧から
 * 探して消さない（その間に正しく作られた新しい許可まで消さないため。試作D の3回目のレビューの中くらいの1）。
 * 失敗しても通す（D1 で止めてあるので、券は `/mcp` で通らない）。
 */
export async function forgetGrantsInKv(
  env: Bindings,
  origin: string,
  grantIds: readonly string[],
  userId: string | null,
): Promise<void> {
  if (!userId || grantIds.length === 0) return
  const api = (await makeIssuer(origin)).getOAuthApi(env)
  await Promise.allSettled(grantIds.map((id) => api.revokeGrant(id, userId)))
}

// ---------------------------------------------------------------------------------------------
// `/mcp`（守られる側）
// ---------------------------------------------------------------------------------------------

async function resourceServer(origin: string, options: Required<OAuthLayerOptions>) {
  const resource = resourceOf(origin)
  const { OAuthResourceServer, insufficientScope } = await oauthLibrary()
  const issuer = await makeIssuer(origin)
  return new OAuthResourceServer<Bindings, Person>({
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
      scopes_supported: [...GRANTABLE_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: PRODUCT.name,
    },
    validateToken: (env) => async (audience, token) => {
      // API キーは形で見分け、OAuth の照合より先に確かめる（SPEC 7.3）。キーの形なら、その答えで終わる。
      if (looksLikeApiKey(token)) {
        const checked = await checkApiKey(primaryDb(env.DB), token, { writeFrozen: isWriteFrozen(env) })
        if (!checked.ok) {
          // 確かめられない（D1 に聞けない）は 503。キーが無い・止まっているは 401。
          if (checked.reason === 'unavailable') throw new Error(checked.detail)
          return null
        }
        const key = checked.person
        if (key.via !== 'api_key') return null
        return { props: key, audience, scope: [...key.scopes], userId: key.userId }
      }
      // ライブラリ（KV）が「よい」と言い、かつ、台帳（D1）が「出した券で、止まっておらず、許可が生きていて、
      // 利用者が有効」と言ったときだけ通す。D1 に聞けなければ例外 → 503（答えが無ければ通さない）。
      const valid = await issuer.validateToken<unknown>(audience, token, env)
      if (!valid) return null
      const at = options.now()
      const book = ledgerFor(env)
      const live = await book.liveAccess(await sha256Hex(token), at)
      if (!live || live.userId !== valid.userId || live.clientId !== valid.clientId) return null
      // 範囲は、券の範囲と、許可の範囲の重なり（両方が「よい」と言う言葉だけ）。
      const scopes = valid.scope.filter((s) => isOAuthScope(s) && live.scopes.includes(s))
      const person: OAuthPerson = {
        via: 'oauth',
        userId: live.userId,
        scopes: scopes.filter(isOAuthScope),
        credentialId: live.grantId,
        clientId: live.clientId,
      }
      // 最後に使った時刻（設定の画面に出す）。1時間に1回まで。書き込み止めの間は書かない。失敗しても通す。
      if (!isWriteFrozen(env) && (live.lastUsedAt === null || at - live.lastUsedAt >= GRANT_LAST_USED_THROTTLE_MS)) {
        await book.touchGrant(live.grantId, at).catch(() => undefined)
      }
      return {
        props: person,
        audience: valid.audience,
        expiresAt: valid.expiresAt,
        scope: [...person.scopes],
        userId: person.userId,
        clientId: person.clientId,
      }
    },
    handler: {
      // 「誰か」は、この要求の ctx.props（要求ごと。Worker 全体の変数に置かない。SPEC 7.3）。
      fetch(request, env, ctx) {
        if (!ctx.auth.scope.includes(SCOPE_READ)) return insufficientScope(ctx.auth, [SCOPE_READ])
        return options.mcp.fetch(request, env, ctx)
      },
    },
  })
}

/** `/mcp` に渡った要求の「誰か」（T1-8a2 が読む）。OAuth の層が確かめた後の ctx だけが持つ。 */
export function mcpCaller(ctx: ExecutionContext): Person | null {
  const props = (ctx as { props?: unknown }).props as Person | undefined
  if (!props || typeof props !== 'object') return null
  if (props.via !== 'oauth' && props.via !== 'api_key') return null
  return props
}

// ---------------------------------------------------------------------------------------------
// 振り分け
// ---------------------------------------------------------------------------------------------

/** OAuth の層が答える道か（完全一致）。 */
export function oauthLayerRoute(
  pathname: string,
): 'mcp-upload' | 'mcp' | 'resource-metadata' | 'as-metadata' | 'register' | 'token' | 'revoke' | null {
  if (pathname === MCP_UPLOAD_PATH) return 'mcp-upload'
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) return 'mcp'
  if (
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname.startsWith('/.well-known/oauth-protected-resource/')
  ) {
    return 'resource-metadata'
  }
  if (
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname.startsWith('/.well-known/oauth-authorization-server/')
  ) {
    return 'as-metadata'
  }
  if (pathname === '/oauth/register') return 'register'
  if (pathname === '/oauth/token') return 'token'
  if (pathname === '/oauth/revoke') return 'revoke'
  return null
}

export function createWithOAuth(options: OAuthLayerOptions = {}) {
  const resolved: Required<OAuthLayerOptions> = {
    mcp: options.mcp ?? mcpHandler,
    upload: options.upload ?? mcpUpload,
    now: options.now ?? (() => Date.now()),
  }
  return function withOAuth(inner: WorkerHandler): WorkerHandler {
    return {
      ...inner,
      async fetch(request, env, ctx) {
        const route = oauthLayerRoute(new URL(request.url).pathname)
        if (!route) return inner.fetch(request, env, ctx)
        const origin = publicOrigin(env)
        if (!origin) {
          console.warn('oauth unavailable: PUBLIC_ORIGIN is not a usable origin')
          return withSecurityHeaders(unavailable())
        }
        try {
          return withSecurityHeaders(await answer(route, request, env, ctx, origin, resolved))
        } catch (error) {
          // 保存やライブラリの失敗を、通すことに変えない。記録はエラーの種類だけ。
          console.warn('oauth layer failed:', error instanceof Error ? error.name : typeof error)
          return withSecurityHeaders(unavailable())
        }
      },
    }
  }
}

async function answer(
  route: NonNullable<ReturnType<typeof oauthLayerRoute>>,
  request: Request,
  env: Bindings,
  ctx: ExecutionContext,
  origin: string,
  options: Required<OAuthLayerOptions>,
): Promise<Response> {
  switch (route) {
    case 'mcp-upload':
      return options.upload.fetch(request, env, ctx)
    case 'mcp':
    case 'resource-metadata':
      return (await resourceServer(origin, options)).fetch(request, env, ctx)
    case 'as-metadata': {
      const response = await (await makeIssuer(origin)).fetch(request, env, ctx)
      if (response.status !== 200 || request.method !== 'GET') return response
      // 取り消しの入口は `/oauth/revoke`（SPEC 6.3。中身はライブラリの入口と同じ）。
      const metadata = (await response.json()) as Record<string, unknown>
      return Response.json(
        { ...metadata, revocation_endpoint: `${origin}/oauth/revoke` },
        { headers: response.headers },
      )
    }
    case 'register': {
      if (isWriteFrozen(env)) return maintenance()
      // 登録は誰でもできる（DCR）。数える手がかりは住所だけ（共有の回線の人は、枠を分け合う）。
      const limited = await allow(env.RL_REGISTER, `register:${clientAddress(request)}`)
      if (limited !== 'ok') return rateLimited(limited)
      return (await makeIssuer(origin)).fetch(request, env, ctx)
    }
    case 'token':
      return tokenEndpoint(request, env, ctx, origin, options.now, 'token')
    case 'revoke':
      return tokenEndpoint(request, env, ctx, origin, options.now, 'revoke')
  }
}

/** 本体が使う OAuth の層。 */
export const withOAuth = createWithOAuth()
