// OAuth の発行元の数字と言葉（SPEC 7.3）。時刻の数字は、ことわりが無ければミリ秒。
//
// 元にしたもの: 試作D の auth/src/lib/ledger.ts と src/lib/scopes.ts（同じリポジトリ。社内）。

import { OAUTH_SCOPES, type OAuthScope } from '@app/shared'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** コードの期限。ライブラリの KV の記録は 600秒で消える（ライブラリの決まり）。台帳も同じ長さにする。 */
export const CODE_TTL_MS = 10 * MINUTE
/** 同意の画面の期限（ライブラリの同意の記録と同じ 600秒）。 */
export const CONSENT_TTL_MS = 10 * MINUTE
/**
 * 更新を始めた（予約した）まま終わらなかった要求を、別の要求が引き継げるまでの時間（SPEC 7.3 の「30秒」。
 * T1-8a1 で確定）。その間に同じ券で来た要求は「待って」（503）。
 */
export const REFRESH_TAKEOVER_MS = 30 * SECOND
/** アクセス券の寿命（秒。ライブラリに渡す）。ライブラリの既定と同じ1時間。 */
export const ACCESS_TOKEN_TTL_SECONDS = 3600
/**
 * 更新券つきの許可が、使われないまま生きる長さ（ミリ秒。SPEC v08 2g.10 の D1。**仮の値。ここ1か所**）。
 * つないだときの期限も、更新が通るたびの期限も「その時から、この長さ」。上限は置かない（本人の決め、2026-12-03）。
 * ライブラリへは秒で渡す（`refreshTokenTTL` と `refreshTokenIdleTTL`。issuer.ts・provider.ts）。
 */
export const GRANT_IDLE_TTL_MS = 30 * DAY
/** 同じ長さの秒（ライブラリの数）。 */
export const GRANT_IDLE_TTL_SECONDS = GRANT_IDLE_TTL_MS / SECOND

/** 台帳の掃除（SPEC 7.3。試作D の値）。使い終わったコードは、期限から1日残す（再利用を見分けるため）。 */
export const KEEP_USED_CODES_MS = DAY
/** 終わった（取り消した・期限が切れた）許可は、30日残す（再利用の説明のため）。 */
export const KEEP_ENDED_GRANTS_MS = 30 * DAY
/**
 * 使用済みの更新券の行は、使ってから30日で消す（SPEC v08 2g.10 の D5）。上限が無くなった許可でも、行が増え続けない
 * ように。前も、行が残るのは長くて30日（許可が30日で終わった）なので、弱くなる所は無い。消えた古い券は、ライブラリ
 * にも台帳にも知られず、断られるだけ（許可は止まらないが、出した人は何も得ない）。
 */
export const KEEP_USED_REFRESH_TOKENS_MS = 30 * DAY

/** 最後に使った時刻（許可の一覧に出す）を書く間隔。読むだけの要求を遅くしないため、間を空ける。 */
export const GRANT_LAST_USED_THROTTLE_MS = HOUR

/** 同意の画面に出せる言葉（`artifacts:delete` は出さない。SPEC 7.3）。 */
export const GRANTABLE_SCOPES: readonly OAuthScope[] = OAUTH_SCOPES
/** 読む権限。`/mcp` は、この言葉への同意が無い券を通さない（SPEC 7.3「文書を読む道具は…必須」）。 */
export const SCOPE_READ = 'artifacts:read' satisfies OAuthScope
/** 更新券（「離れている間も使い続ける」）。 */
export const SCOPE_OFFLINE = 'offline_access' satisfies OAuthScope
/** クライアントが言葉を1つも頼まなかったときに、画面に出す言葉（RFC 6749 3.3 の「既定の範囲」）。 */
export const DEFAULT_REQUESTED_SCOPES: readonly OAuthScope[] = [SCOPE_READ]

/** 人が開く OAuth の道（`/oauth` の下）。これだけ（SPEC 10.2 の T1-8a1、SLOTS 7章の 7）。 */
export const HUMAN_OAUTH_PATHS = ['/oauth/authorize'] as const
/** 機械用の OAuth の道。OAuth の層（provider.ts）が答える。 */
export const MACHINE_OAUTH_PATHS = ['/oauth/token', '/oauth/register', '/oauth/revoke'] as const
