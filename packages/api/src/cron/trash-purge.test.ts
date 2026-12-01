import { expect, test } from 'bun:test'
import { CRON, JOBS, runCron } from './index'
import { trashPurge } from './trash-purge'

test('the daily tick invokes actual trash purge with local bindings; the hourly tick leaves it untouched', async () => {
  let statements = 0
  const statement = {
    bind: () => statement,
    raw: async () => [],
    run: async () => ({ success: true, results: [], meta: { changes: 0 } }),
  }
  const env = {
    DB: {
      prepare() {
        statements++
        return statement
      },
    },
    FILES: {
      delete() {
        throw new Error('nothing to delete')
      },
    },
  } as never
  expect(JOBS.find((job) => job.name === 'trash-purge')).toBe(trashPurge)
  expect(await runCron(CRON.hourly, env, {} as never, [trashPurge])).toEqual({ ran: [], failed: [] })
  expect(statements).toBe(0)
  expect(await runCron(CRON.daily, env, {} as never, [trashPurge])).toEqual({ ran: ['trash-purge'], failed: [] })
  expect(statements).toBe(2)
})
