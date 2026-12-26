import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { CRON, CronFailure, type CronJob, JOBS, runCron } from './index'

const env = {} as never
const ctx = {} as never

function job(
  name: string,
  schedule: CronJob['schedule'],
  run: () => Promise<void> = async () => {},
): CronJob & { calls: number } {
  const j = {
    name,
    schedule,
    calls: 0,
    async run() {
      j.calls++
      await run()
    },
  }
  return j
}

describe('cron dispatch', () => {
  test('only the jobs of the tick that fired run', async () => {
    const a = job('a', CRON.everyMinute)
    const b = job('b', CRON.hourly)
    const c = job('c', CRON.daily)
    const report = await runCron(CRON.hourly, env, ctx, [a, b, c])
    expect([a.calls, b.calls, c.calls]).toEqual([0, 1, 0])
    expect(report).toEqual({ ran: ['b'], failed: [] })
  })

  test('an unknown cron expression runs nothing', async () => {
    const a = job('a', CRON.everyMinute)
    expect(await runCron('5 5 * * *', env, ctx, [a])).toEqual({ ran: [], failed: [] })
    expect(a.calls).toBe(0)
  })

  test('one failing job does not stop the others; the run is then reported as failed', async () => {
    const bad = job('bad', CRON.daily, async () => {
      throw new Error('boom with a secret-looking detail')
    })
    const good = job('good', CRON.daily)
    let caught: unknown
    try {
      await runCron(CRON.daily, env, ctx, [bad, good])
    } catch (err) {
      caught = err
    }
    expect(good.calls).toBe(1)
    expect(caught).toBeInstanceOf(CronFailure)
    expect((caught as CronFailure).report).toEqual({ ran: ['good'], failed: ['bad'] })
    // the thrown message names the job, not the inner error text
    expect((caught as Error).message).toBe('cron jobs failed: bad')
  })
})

describe('cron registry', () => {
  test('the three stage-1 jobs, the questions sweep (T2a-10), the notices sweep (T2b-1), the link keys reseal (T2b-8) the two mail jobs (TM-1) and the billing sync (TK-3) are registered, with unique names', () => {
    expect(JOBS.map((j) => [j.name, j.schedule])).toEqual([
      ['room-outbox-retry', CRON.everyMinute],
      ['oauth-ledger-sweep', CRON.hourly],
      ['trash-purge', CRON.daily],
      ['questions-sweep', CRON.hourly],
      ['notices-sweep', CRON.daily],
      ['link-keys-reseal', CRON.hourly],
      ['mail-send', CRON.everyMinute],
      ['mail-purge', CRON.daily],
      ['billing-sync', CRON.hourly],
      // 共有のプロジェクトの上限を確かめ直す（T3b。毎時。課金の突き合わせの後。差し込み口が無い配置では何もしない）。
      ['projects-sharing', CRON.hourly],
      // 退会の完全削除（TK-5。毎時。1回の予算が小さく、1人の中身が多いと何回かに分かれるため）。
      ['account-purge', CRON.hourly],
      // 一覧のカードの下見を後から埋める（TH-3。毎時）。
      ['previews-sweep', CRON.hourly],
      // 運営あての通報の知らせ（SPEC_open_abuse_v01 の TU-1。毎分。差し込み口が無い配置では何もしない）。
      ['moderation-alert', CRON.everyMinute],
      // エージェントの上げる券の片づけ（TD-6。毎時。期限の切れた券を消す）。
      ['upload-tickets-sweep', CRON.hourly],
      // 登録の数えの古い行を消す（SPEC_open_abuse_v01 の TU-6。毎時。差し込み口が無い配置では何もしない）。
      ['signup-sweep', CRON.hourly],
    ])
    expect(new Set(JOBS.map((j) => j.name)).size).toBe(JOBS.length)
  })

  // 段1の3つの仕事は、どれも中身が入った（T1-4b の知らせのやり直し、T1-5a のごみ箱の削除、T1-8a1 の台帳の掃除）。
  // 中身の入った仕事は、束ねが無いと失敗を返す作り（黙って飛ばさない）なので、ここでは回さない。
  // それぞれの確かめは各仕事のテスト（room-outbox-retry.test.ts、trash-purge.test.ts、oauth/routes.test.ts、db/questions.test.ts、
  // db/notifications.test.ts）が行う。
  // 新しい差し込み口を足したら、中身が入るまでは空のまま何もしないことを、ここで確かめる。
  const FILLED = new Set([
    'room-outbox-retry',
    'trash-purge',
    'oauth-ledger-sweep',
    'questions-sweep',
    'notices-sweep',
    'link-keys-reseal',
    'mail-send',
    'mail-purge',
    'account-purge',
    'previews-sweep',
    'upload-tickets-sweep',
  ])
  test('every registered job is either filled (tested on its own) or an empty slot that does nothing', async () => {
    for (const name of FILLED) expect(JOBS.map((job) => job.name)).toContain(name)
    const empty = JOBS.filter((job) => !FILLED.has(job.name))
    for (const tick of Object.values(CRON)) expect((await runCron(tick, env, ctx, empty)).failed).toEqual([])
  })

  test('wrangler.jsonc triggers exactly the ticks in CRON', () => {
    const raw = readFileSync(join(import.meta.dir, '..', '..', 'wrangler.jsonc'), 'utf8')
    const crons = /"triggers":\s*\{\s*"crons":\s*(\[[^\]]*\])/.exec(raw)?.[1]
    expect(crons).toBeDefined()
    expect(JSON.parse(crons as string)).toEqual(Object.values(CRON))
  })
})
