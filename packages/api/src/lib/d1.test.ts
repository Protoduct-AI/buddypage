import { describe, expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { integer, sqliteTable } from 'drizzle-orm/sqlite-core'
import { makeDb } from '../test/harness'
import { D1_MAX_BOUND_PARAMETERS, D1_MAX_IN, batchAll, chunk } from './d1'

// T1-1 で足したテスト。Glance では、この部品は経路のテストを通して確かめていた。
describe('d1 helpers', () => {
  test('chunk splits into runs of at most `size`, keeping order', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 3)).toEqual([])
    expect(chunk([1], 3)).toEqual([[1]])
  })

  test('the IN budget leaves room under the D1 bind cap', () => {
    expect(D1_MAX_BOUND_PARAMETERS).toBe(100)
    expect(D1_MAX_IN).toBeLessThan(D1_MAX_BOUND_PARAMETERS)
  })

  test('batchAll on an empty list answers [] without touching the database', async () => {
    const db = makeDb()
    db.resetCounters()
    expect(await batchAll(db, [])).toEqual([])
    expect(db.counters.batches).toBe(0)
  })

  test('batchAll runs every statement in one batch and returns results in order', async () => {
    const db = makeDb(undefined, { setupSql: ['CREATE TABLE t (n integer NOT NULL)'] })
    await db.run(sql`insert into t (n) values (1), (2)`)
    db.resetCounters()
    const t = sqliteTable('t', { n: integer('n').notNull() })
    const [a, b] = await batchAll(db, [db.select().from(t).where(eq(t.n, 1)), db.select().from(t).where(eq(t.n, 2))])
    expect(a).toEqual([{ n: 1 }])
    expect(b).toEqual([{ n: 2 }])
    expect(db.counters.batches).toBe(1)
    expect(db.counters.batchStmts).toBe(2)
  })
})
