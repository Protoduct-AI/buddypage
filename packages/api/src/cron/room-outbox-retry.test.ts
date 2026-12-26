import { expect, test } from 'bun:test'
import { CRON, JOBS, runCron } from './index'
import { roomOutboxRetry } from './room-outbox-retry'

// 差し込み口が、部屋への知らせのやり直し（room/outbox.ts の retryRoomOutbox）につながっていること。
// やり直しそのものの中身は room/ のテストが確かめる。ここでは、毎分の時刻で D1 の列を読みに行くことだけを見る。
test('the every-minute tick reads the room outbox; other ticks leave it untouched', async () => {
  let statements = 0
  const statement = {
    bind: () => statement,
    all: async () => ({ success: true, results: [], meta: {} }),
    raw: async () => [],
    run: async () => ({ success: true, results: [], meta: { changes: 0 } }),
    first: async () => null,
  }
  const env = {
    DB: {
      prepare() {
        statements++
        return statement
      },
      batch: async () => [],
    },
    ROOM: {},
  } as never
  expect(JOBS.find((job) => job.name === 'room-outbox-retry')).toBe(roomOutboxRetry)
  expect(await runCron(CRON.hourly, env, {} as never, [roomOutboxRetry])).toEqual({ ran: [], failed: [] })
  expect(statements).toBe(0)
  expect(await runCron(CRON.everyMinute, env, {} as never, [roomOutboxRetry])).toEqual({
    ran: ['room-outbox-retry'],
    failed: [],
  })
  expect(statements).toBeGreaterThan(0)
})
