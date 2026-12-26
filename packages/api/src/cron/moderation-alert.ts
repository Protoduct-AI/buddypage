// 運営あての知らせ（SPEC_open_abuse_v01 の TU-1、9.1・8.1）。毎分。差し込み口の `ModerationSlot.alert` を呼ぶだけ。
//
// - 差し込み口が無い・`alert` が無い配置（OSS 版）では、何もしない（D1 にも触らない）。
// - 書き込み止め（WRITE_FREEZE=1）の間は呼ばない（送った印を書けないと、毎分送り直す道になるため）。
// - 知らせる・知らせない、文、二重に送らない決まりは、差し込む側が持つ。本体は「1通を送る」関数とメールの様子だけを渡す。
//   送り元は本体の `MAIL_FROM`（差し込む側は選べない）。宛先は、差し込む側が配置の設定から読む。
// - 失敗しても、ほかの定期の処理とメールの送信は止めない（runCron が1つずつ分けて動かす。記録には処理の名前と種類だけ）。

import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { isEmailShape, readMailCaps, readMailConfig } from '../mail/config'
import { DAY_MS, readMailState } from '../mail/outbox'
import { sql } from 'drizzle-orm'
import { classifySendError, transportFor } from '../mail/transport'
import {
  type AlertMail,
  type AlertMailState,
  type AlertSendResult,
  type ModerationSlot,
  moderationSlot,
} from '../slots'
import { CRON, type CronJob } from './types'

type Alert = NonNullable<ModerationSlot['alert']>

/** 定期実行の1回ぶん（テストは、ここを直に呼ぶ）。 */
export async function runModerationAlert(
  env: Readonly<Record<string, unknown>>,
  db: DrizzleD1Database,
  now: number,
  alert: Alert,
): Promise<void> {
  const config = readMailConfig(env)
  let mail: AlertMailState = !config.ok ? 'unavailable' : config.config.provider === 'none' ? 'off' : 'ready'
  if (mail === 'ready' && (await readMailState(db))?.pausedReason) mail = 'paused'
  const transport = mail === 'ready' && config.ok ? transportFor(config.config) : null
  const send = transport
    ? async (m: AlertMail): Promise<AlertSendResult> => {
        if (!isEmailShape(m.to)) return { ok: false, code: 'bad_recipient' }
        try {
          await transport.send({ to: m.to, subject: m.subject, text: m.text, html: m.html, headers: {} })
          return { ok: true }
        } catch (err) {
          return { ok: false, code: classifySendError(err).code }
        }
      }
    : null
  // 過去 24 時間の招待メールの数（索引 mail_outbox_purpose_created）と、全体の上限（運営の画面に出す。TU-3）。
  // 数えられなくても、通報の知らせは続ける（数を渡さないだけ）。
  let invites: { last24h: number; cap: number | null } | undefined
  try {
    const counted = await db.all<{ n: number }>(
      sql`SELECT count(*) AS "n" FROM "mail_outbox" WHERE "purpose" = 'invite' AND "created_at" > ${now - DAY_MS}`,
    )
    const caps = readMailCaps(env.MAIL_CAPS)
    invites = { last24h: Number(counted[0]?.n ?? 0), cap: caps.ok ? (caps.caps?.invitesPerDay ?? null) : null }
  } catch {
    console.warn('moderation alert: invite counts unavailable')
  }
  await alert({ env, db, now, mail, send, ...(invites ? { invites } : {}) })
}

export const moderationAlert: CronJob = {
  name: 'moderation-alert',
  schedule: CRON.everyMinute,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    const slot = moderationSlot()
    if (!slot?.alert) return
    const alert = slot.alert
    await runModerationAlert(
      env as unknown as Readonly<Record<string, unknown>>,
      primaryDb(env.DB),
      Date.now(),
      (input) => alert.call(slot, input),
    )
  },
}
