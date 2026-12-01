// メールの設定（TM-1。SPEC v08 6.1）。送る所は2つだけ: `cloudflare`（Worker の束ね `send_email`）と `none`（既定）。
//
// 設定（wrangler.jsonc の `vars` と束ね）:
//   MAIL_PROVIDER  "none"（既定。無い・空も none）か "cloudflare"。ほかの値は、使えない設定。
//   MAIL_FROM      送り元の住所（cloudflare のときだけ要る）。**配置の設定の1つだけ。利用者は変えられない**
//                  （送り元を、題や本文のように利用者の入力から作らない）。Cloudflare に載せた送り元のドメインの住所。
//   MAIL           束ね（`"send_email": [{ "name": "MAIL" }]`）。cloudflare のときだけ要る。
//
// 束ねが無いのに cloudflare を選んだ・送り元がおかしいときは、**使えない設定**として、
//   - `/api/health` が 503 と、どの設定かを答える（配置の直後の確かめで分かる。値は出さない）。
//   - 定期実行のメールの処理が失敗する（Cloudflare の記録に残る）。
//   - メールを入れる口（enqueueMail）は「メールは使えない」と答える（招待はリンクのコピーで続けられる）。
// Workers には「起動の時」の差し込み口が無いので、最初の要求と、毎分の定期実行で分かるようにした。
//
// ほかのサービス（Resend など）の口は作らない（本人の決定）。足すときは、`MailProvider` と transport.ts に足す。

import { isPlaceholderValue } from '../db/bootstrap-owner'

export type MailProvider = 'none' | 'cloudflare'

/** ここで読む設定。値は、実行時には文字とは限らないので、使う前に確かめる。 */
export interface MailEnv {
  MAIL_PROVIDER?: unknown
  MAIL_FROM?: unknown
  MAIL?: unknown
}

export type MailConfig =
  | { provider: 'none' }
  | {
      provider: 'cloudflare'
      /** 送り元の住所（小文字にしない。Cloudflare に載せたとおり）。 */
      from: string
      binding: SendEmail
    }

export type MailConfigProblem = {
  setting: 'MAIL_PROVIDER' | 'MAIL_FROM' | 'MAIL'
  reason: 'unknown' | 'missing' | 'placeholder' | 'not_an_email' | 'not_a_binding'
}

export type MailConfigResult = { ok: true; config: MailConfig } | { ok: false; problem: MailConfigProblem }

/** 住所の形（ゆるい形。送り先が最後に確かめる）。改行・空白・山かっこは入れさせない（ヘッダーに混ぜないため）。 */
export const EMAIL_SHAPE =
  /^[^\s@<>"',;:()[\]\\]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

export function isEmailShape(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL_SHAPE.test(value)
}

function isSendEmailBinding(value: unknown): value is SendEmail {
  return typeof value === 'object' && value !== null && typeof (value as { send?: unknown }).send === 'function'
}

export function readMailConfig(env: MailEnv): MailConfigResult {
  const raw = env.MAIL_PROVIDER
  const provider = typeof raw === 'string' ? raw.trim() : raw === undefined || raw === null ? '' : null
  if (provider === '' || provider === 'none') return { ok: true, config: { provider: 'none' } }
  if (provider !== 'cloudflare') return { ok: false, problem: { setting: 'MAIL_PROVIDER', reason: 'unknown' } }

  const from = typeof env.MAIL_FROM === 'string' ? env.MAIL_FROM.trim() : ''
  if (from === '') return { ok: false, problem: { setting: 'MAIL_FROM', reason: 'missing' } }
  if (isPlaceholderValue(from)) return { ok: false, problem: { setting: 'MAIL_FROM', reason: 'placeholder' } }
  if (!isEmailShape(from)) return { ok: false, problem: { setting: 'MAIL_FROM', reason: 'not_an_email' } }
  if (env.MAIL === undefined || env.MAIL === null) return { ok: false, problem: { setting: 'MAIL', reason: 'missing' } }
  if (!isSendEmailBinding(env.MAIL)) return { ok: false, problem: { setting: 'MAIL', reason: 'not_a_binding' } }
  return { ok: true, config: { provider: 'cloudflare', from, binding: env.MAIL } }
}

/** 画面・道具に見せる、メールの状態（秘密も住所も入れない）。 */
export type MailMode = MailProvider | 'unavailable'

export function mailMode(env: MailEnv): MailMode {
  const result = readMailConfig(env)
  return result.ok ? result.config.provider : 'unavailable'
}
