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
//   MAIL_CAPS      招待メールの全体の上限と、登録したての人の少ない枠（SPEC_open_abuse_v01 の TU-3。JSON。秘密ではない）:
//                  `{"invitesPerDay": 300, "newAccountDays": 7, "newAccountInvitesPerDay": 5}`。無い・空なら上限なし（OSS 版の既定）。
//                  読めない・形が違うと、使えない設定（下と同じ扱い）。
//
// ほかのサービス（Resend など）の口は作らない（本人の決定）。足すときは、`MailProvider` と transport.ts に足す。

import { isPlaceholderValue } from '../db/bootstrap-owner'

export type MailProvider = 'none' | 'cloudflare'

/** ここで読む設定。値は、実行時には文字とは限らないので、使う前に確かめる。 */
export interface MailEnv {
  MAIL_PROVIDER?: unknown
  MAIL_FROM?: unknown
  MAIL?: unknown
  MAIL_CAPS?: unknown
}

/**
 * 招待メールの上限（`MAIL_CAPS`。TU-3）。`invitesPerDay` は配置の全体で 24 時間に入れる招待メールの数（無ければ全体の上限なし）。
 * `newAccount` は登録から `days` 日の人が、文書などへの招待（`invite.artifact`）を 24 時間に入れられる数（無ければ枠なし）。
 */
export interface MailCaps {
  invitesPerDay: number | null
  newAccount: { days: number; invitesPerDay: number } | null
}

export type MailConfig =
  | { provider: 'none' }
  | {
      provider: 'cloudflare'
      /** 送り元の住所（小文字にしない。Cloudflare に載せたとおり）。 */
      from: string
      binding: SendEmail
      /** 招待メールの上限（無ければ null）。 */
      caps: MailCaps | null
    }

export type MailConfigProblem = {
  setting: 'MAIL_PROVIDER' | 'MAIL_FROM' | 'MAIL' | 'MAIL_CAPS'
  reason: 'unknown' | 'missing' | 'placeholder' | 'not_an_email' | 'not_a_binding' | 'invalid'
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

const CAP_KEYS = ['invitesPerDay', 'newAccountDays', 'newAccountInvitesPerDay'] as const
const isCount = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/**
 * `MAIL_CAPS` を読む。無い・空（空の文字・空のオブジェクト）は null（上限なし）。文字なら JSON として読む（wrangler の vars は
 * オブジェクトのままでも渡せるので、オブジェクトも受ける）。知らない項目・範囲の外の数・片方だけの新しい人の枠は、使えない。
 */
export function readMailCaps(raw: unknown): { ok: true; caps: MailCaps | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, caps: null }
  let value: unknown = raw
  if (typeof raw === 'string') {
    if (raw.trim() === '') return { ok: true, caps: null }
    try {
      value = JSON.parse(raw)
    } catch {
      return { ok: false }
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false }
  const o = value as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.some((k) => !(CAP_KEYS as readonly string[]).includes(k))) return { ok: false }
  if (keys.length === 0) return { ok: true, caps: null }
  if (o.invitesPerDay !== undefined && !isCount(o.invitesPerDay, 1, 1_000_000)) return { ok: false }
  const hasDays = o.newAccountDays !== undefined
  const hasNew = o.newAccountInvitesPerDay !== undefined
  if (hasDays !== hasNew) return { ok: false }
  if (hasDays && !(isCount(o.newAccountDays, 1, 365) && isCount(o.newAccountInvitesPerDay, 0, 1_000)))
    return { ok: false }
  return {
    ok: true,
    caps: {
      invitesPerDay: (o.invitesPerDay as number | undefined) ?? null,
      newAccount: hasDays
        ? { days: o.newAccountDays as number, invitesPerDay: o.newAccountInvitesPerDay as number }
        : null,
    },
  }
}

export function readMailConfig(env: MailEnv): MailConfigResult {
  // 上限の設定が読めないときは、送る所がどれでも使えない設定にする（黙って上限なしで送らない）。
  const caps = readMailCaps(env.MAIL_CAPS)
  if (!caps.ok) return { ok: false, problem: { setting: 'MAIL_CAPS', reason: 'invalid' } }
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
  return { ok: true, config: { provider: 'cloudflare', from, binding: env.MAIL, caps: caps.caps } }
}

/** 画面・道具に見せる、メールの状態（秘密も住所も入れない）。 */
export type MailMode = MailProvider | 'unavailable'

export function mailMode(env: MailEnv): MailMode {
  const result = readMailConfig(env)
  return result.ok ? result.config.provider : 'unavailable'
}
