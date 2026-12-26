// 同意の画面に渡す中身（T1-8a1）。`GET・POST /oauth/authorize` は、画面（packages/web の shell/consent/）の
// HTML に、この中身を `<script type="application/json" id="oauth-consent-data">` として埋めて返す。画面は、それを
// 読んで描くだけ（追加の API は無い。人が開く OAuth の道は `/oauth/authorize` だけ。SPEC 10.2）。
//
// 形は packages/web/src/shell/consent/view.ts と同じ（画面の側は、受け取った値を、形を確かめてから使う）。

import type { OAuthScope } from '@app/shared'

export const CONSENT_DATA_ELEMENT_ID = 'oauth-consent-data'

export type ConsentErrorCode =
  /** 依頼そのものが正しくない（クライアントが無い、送り先が登録と違う）。クライアントには送り返さない。 */
  | 'invalid_request'
  /** 画面の期限切れ、使用済み、別のブラウザーから送られた。 */
  | 'expired'
  /** 画面に出していない権限が送られた。 */
  | 'scope_not_shown'
  /** 確かめられない・保存できない。 */
  | 'unavailable'
  /** 保守のための書き込み止め。 */
  | 'maintenance'
  /** 頻度の上限。 */
  | 'rate_limited'
  /** 申し込みの門（クラウド版の招待制。TK-7）が、まだ利用者でない人を入れなかった。 */
  | 'signup_closed'
  /** 短い間に、同じ接続元からの登録が多すぎる（クラウド版。TU-6）。まだ利用者でない人だけ。 */
  | 'signup_limited'
  /** 退会の猶予の間の人（TK-5）。エージェントをつながない（取り消すと、また使える）。 */
  | 'deletion_pending'
  /** 規約などに同意していない（クラウド版。TK-6）。先に画面で同意してもらう（新しい許可を出さない）。 */
  | 'terms_required'

export type ConsentView =
  | {
      kind: 'consent'
      /** 同意の画面の印（フォームの hidden の欄に入れて返す）。 */
      handle: string
      client: {
        /** クライアントが言ってきた名前（無害にしてある）。確かめていない。 */
        name: string
        /** CIMD のクライアントの、確かめたドメイン。DCR のクライアントは null（名前は確かめていない）。 */
        domain: string | null
      }
      /** 許可を送る先のホスト。 */
      redirectHost: string
      /** 送る先が、この機械の中（127.0.0.1、localhost）。 */
      redirectIsLoopback: boolean
      /** 画面に出す権限（この並びの外は、送っても断る）。`artifacts:read` は外せない。 */
      scopes: OAuthScope[]
      /** ログイン中の人（本人にだけ見せる）。 */
      person: { name: string | null; email: string | null }
      /** 画面の期限（ミリ秒）。 */
      expiresAt: number
    }
  | { kind: 'signin' }
  | { kind: 'error'; code: ConsentErrorCode }

/** HTML の中の `<script>` に安全に入れられる JSON（`<`、`>`、`&`、行の区切りの文字を逃がす）。 */
export function embedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * クライアントが言ってきた文字を、画面に出せる形にする: 制御文字・向きを変える文字・見えない文字を除き、
 * 前後の空白を詰め、長さを限る（画面は、さらに React の文字として出す。HTML としては出さない）。
 */
export function displayText(value: string, max = 80): string {
  const cleaned = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 取り除くための指定。
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...cleaned]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : cleaned
}
