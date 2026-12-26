// TU-1（SPEC_open_abuse_v01 の 8.1）: 本体の定期の処理 `moderation-alert`。差し込み口が無い配置（OSS 版）では何もしない。
// メールの様子（none・使えない・止まっている・1日の上限で待っている）を差し込む側に渡し、送る関数は MAIL_FROM で1通を送る。
import { describe, expect, test } from 'bun:test'
import { PRODUCT } from '@app/shared'
import { sql } from 'drizzle-orm'
import type { AlertMailState, AlertSendResult } from '../slots'
import { makeDb } from '../test/harness'
import { JOBS } from './index'
import { moderationAlert, runModerationAlert } from './moderation-alert'

const NOW = 1_800_000_000_000
const TO = 'ops-alerts@example.com'
const mailOk = { to: TO, subject: 's', text: 't', html: 'h' }

function binding(fail?: unknown) {
  const calls: Record<string, unknown>[] = []
  return {
    calls,
    async send(m: Record<string, unknown>) {
      if (fail) throw fail
      calls.push(m)
      return { messageId: 'm1' }
    },
  }
}

async function seen(env: Record<string, unknown>, setup?: (db: ReturnType<typeof makeDb>) => Promise<void>) {
  const db = makeDb()
  if (setup) await setup(db)
  let state: AlertMailState | null = null
  let result: AlertSendResult | undefined
  let hadSend = false
  await runModerationAlert(env, db, NOW, async (input) => {
    state = input.mail
    hadSend = input.send !== null
    result = await input.send?.(mailOk)
  })
  return { state, hadSend, result }
}

describe('moderation-alert (TU-1)', () => {
  test('without a moderation slot (OSS) the job does nothing and touches no binding', async () => {
    expect(JOBS).toContain(moderationAlert)
    // DB の束ねが無いので、触れば落ちる。
    await moderationAlert.run({} as never, {} as never)
    await moderationAlert.run({ WRITE_FREEZE: '1' } as never, {} as never)
  })

  test('mail off or unusable: no sender', async () => {
    expect(await seen({})).toEqual({ state: 'off', hadSend: false, result: undefined })
    expect(await seen({ MAIL_PROVIDER: 'none' })).toEqual({ state: 'off', hadSend: false, result: undefined })
    expect(await seen({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com' })).toEqual({
      state: 'unavailable',
      hadSend: false,
      result: undefined,
    })
  })

  test('paused mail gives no sender; a daily-limit hold still sends (verified recipients are not counted)', async () => {
    const env = { MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com', MAIL: binding() }
    const paused = await seen(env, async (db) => {
      await db.run(sql`INSERT INTO "mail_state" ("key", "paused_reason", "paused_error", "paused_at", "updated_at")
        VALUES ('sending', 'account_suspended', 'E_ACCOUNT_SUSPENDED', ${NOW}, ${NOW})`)
    })
    expect(paused).toEqual({ state: 'paused', hadSend: false, result: undefined })
    const held = await seen(env, async (db) => {
      await db.run(sql`INSERT INTO "mail_state" ("key", "hold_until", "hold_error", "updated_at")
        VALUES ('sending', ${NOW + 3600_000}, 'E_DAILY_LIMIT_EXCEEDED', ${NOW})`)
    })
    expect(held).toEqual({ state: 'ready', hadSend: true, result: { ok: true } })
  })

  test('the sender uses MAIL_FROM, refuses a malformed recipient, and returns the refusal code', async () => {
    const ok = binding()
    expect(await seen({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com', MAIL: ok })).toEqual({
      state: 'ready',
      hadSend: true,
      result: { ok: true },
    })
    expect(ok.calls).toEqual([{ ...mailOk, from: { email: 'notify@example.com', name: PRODUCT.name }, headers: {} }])
    const refused = binding(Object.assign(new Error('x'), { code: 'E_RECIPIENT_SUPPRESSED' }))
    expect(
      (await seen({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com', MAIL: refused })).result,
    ).toEqual({
      ok: false,
      code: 'E_RECIPIENT_SUPPRESSED',
    })
    const db = makeDb()
    const b = binding()
    await runModerationAlert(
      { MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com', MAIL: b },
      db,
      NOW,
      async (input) => {
        expect(await input.send?.({ ...mailOk, to: 'a@b.c\r\nBcc: x@y.z' })).toEqual({
          ok: false,
          code: 'bad_recipient',
        })
      },
    )
    expect(b.calls).toEqual([])
  })
})

describe('moderation-alert passes the invitation mail count (TU-3)', () => {
  test('the last 24 hours of invitation mails and the global cap', async () => {
    const db = makeDb()
    let seen: unknown = null
    const env = { MAIL_CAPS: '{"invitesPerDay": 300}' }
    await runModerationAlert(env, db, NOW, async (input) => {
      seen = input.invites
    })
    expect(seen).toEqual({ last24h: 0, cap: 300 })
    await runModerationAlert({}, db, NOW, async (input) => {
      seen = input.invites
    })
    expect(seen).toEqual({ last24h: 0, cap: null })
  })

  test('if counting fails, the alert still runs, without counts (review TU-3)', async () => {
    const db = makeDb()
    const broken = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'all') return async () => Promise.reject(new Error('no such column'))
        return Reflect.get(target, prop, receiver)
      },
    })
    let called = false
    let seen: unknown = 'unset'
    await runModerationAlert({}, broken as typeof db, NOW, async (input) => {
      called = true
      seen = input.invites
    })
    expect(called).toBe(true)
    expect(seen).toBeUndefined()
  })
})
