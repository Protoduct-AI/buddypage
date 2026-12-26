// 送る所（TM-1。SPEC v08 6.1）。Cloudflare のメール送信の束ね（`send_email`）を、1か所で包む。
//
// 束ねの形（公式の資料。2026-11-28 に確かめた）:
//   `env.MAIL.send({ to, from, subject, text, html, headers })` → `{ messageId }`
//   https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
// 断られたときは、`code` のついた Error を投げる（同じ頁の「Error codes」）。引数の形が悪いと、`code` の無い TypeError。
// 手元（`wrangler dev`）では、束ねは送らずに、宛先と題を端末に出し、本文をファイルに置く（送るまね）。
//   https://developers.cloudflare.com/email-service/observability/local-development/sending/
// まねは断りの種類（1日の上限など）を返さないので、断りの動きは、偽の束ね（テスト）で確かめる。

import { PRODUCT } from '@app/shared'
import type { MailConfig } from './config'

export interface OutgoingMail {
  to: string
  subject: string
  text: string
  html: string
  /** `List-Unsubscribe` など。資料の許可の一覧にあるものだけ（https://developers.cloudflare.com/email-service/reference/headers/）。 */
  headers: Record<string, string>
}

export interface MailTransport {
  send(mail: OutgoingMail): Promise<{ messageId: string }>
}

/** 断りの扱い（deliver.ts が読む）。 */
export type SendFailure =
  /** 1日の上限 → その日は全部止めて、翌日に送る。 */
  | { kind: 'daily_limit'; code: string }
  /** 短い間の上限 → 少し待って、続きは次の回に。 */
  | { kind: 'rate_limit'; code: string }
  /** 送り先が止めた宛先 → 「届かない」と覚える。 */
  | { kind: 'suppressed'; code: string }
  /** アカウントが止められた → 全部止めて、管理者に知らせる。 */
  | { kind: 'account_suspended'; code: string }
  /** 送り元のドメインの設定が無い・まだ → 全部止めて、管理者に知らせる（設定を直すまで、どれも送れない）。 */
  | { kind: 'sender_not_ready'; code: string }
  /** 一時的 → 間を空けて、3回まで。 */
  | { kind: 'transient'; code: string }
  /** このメールは、何度送っても断られる → やめる。 */
  | { kind: 'permanent'; code: string }

const BY_CODE: Record<string, SendFailure['kind']> = {
  E_DAILY_LIMIT_EXCEEDED: 'daily_limit',
  E_RATE_LIMIT_EXCEEDED: 'rate_limit',
  E_RECIPIENT_SUPPRESSED: 'suppressed',
  E_ACCOUNT_SUSPENDED: 'account_suspended',
  E_SENDER_NOT_VERIFIED: 'sender_not_ready',
  E_SENDER_DOMAIN_NOT_AVAILABLE: 'sender_not_ready',
  E_SENDER_DOMAIN_NOT_CONFIGURED: 'sender_not_ready',
  // 送り元のドメインの準備が終わっていない（資料: 後でやり直す）。全部に効くので、全体を短く待たせる。
  E_EMAIL_SENDING_NOT_READY: 'rate_limit',
  E_INTERNAL_SERVER_ERROR: 'transient',
  E_DELIVERY_FAILED: 'transient',
  E_VALIDATION_ERROR: 'permanent',
  E_FIELD_MISSING: 'permanent',
  E_TOO_MANY_RECIPIENTS: 'permanent',
  E_TOO_MANY_ATTACHMENTS: 'permanent',
  E_RECIPIENT_NOT_ALLOWED: 'permanent',
  E_RECIPIENT_PLAN_RESTRICTED: 'permanent',
  E_CONTENT_TOO_LARGE: 'permanent',
  E_HEADER_NOT_ALLOWED: 'permanent',
  E_HEADER_USE_API_FIELD: 'permanent',
  E_HEADER_VALUE_INVALID: 'permanent',
  E_HEADER_VALUE_TOO_LONG: 'permanent',
  E_HEADER_NAME_INVALID: 'permanent',
  E_HEADERS_TOO_LARGE: 'permanent',
  E_HEADERS_TOO_MANY: 'permanent',
}

/**
 * 投げられたものを、扱いに分ける。知らない `code` は一時的（3回で終わる）。**`code` の無い例外（接続が切れたなど）は、
 * 送り先に届いたかが分からないので、送り直さない**（`E_UNKNOWN_OUTCOME`。期限切れの「送っている最中」と同じ側。レビュー1）。
 */
export function classifySendError(err: unknown): SendFailure {
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : null
  if (code !== null) {
    const safe = /^E_[A-Z0-9_]{1,60}$/.test(code) ? code : 'E_UNKNOWN'
    return { kind: BY_CODE[safe] ?? 'transient', code: safe } as SendFailure
  }
  if (err instanceof TypeError) return { kind: 'permanent', code: 'TYPE_ERROR' }
  return { kind: 'permanent', code: 'E_UNKNOWN_OUTCOME' }
}

/** 設定から、送る所を作る。`none` は送る所が無い（null）。 */
export function transportFor(config: MailConfig): MailTransport | null {
  if (config.provider === 'none') return null
  const { binding, from } = config
  return {
    async send(mail) {
      // 送り元は設定の1つだけ。表示名は製品の名前（決まった文字）だけを付ける（TV-2 の後の直し: 名前が無いと、
      // 受け取った人のメールの一覧に住所の頭の「notify」が出ていた）。利用者の名前は、送り元に入れない（なりすましの道を作らない）。
      // 資料の EmailAddress は email と name の両方が要る: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/ （2026-12-10 確認）
      const result = await binding.send({
        to: mail.to,
        from: { email: from, name: PRODUCT.name },
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: mail.headers,
      })
      return { messageId: typeof result?.messageId === 'string' ? result.messageId.slice(0, 200) : '' }
    },
  }
}
