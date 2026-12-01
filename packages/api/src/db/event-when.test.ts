// fix 9: 条件つきで出来事を足す部品（appendEventWhenStatement）。条件が成り立つときだけ1つ足し、連番は抜けない。
import { expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { appendEventStatement, appendEventWhenStatement } from '../routes/events'
import { makeDb } from '../test/harness'
import { SYSTEM_ACTOR } from './actor'
import { batchAll } from '../lib/d1'
import { events } from './schema'
import { seedArtifact, seedCast } from './seed'

const NOW = Date.UTC(2026, 10, 25)

test('a conditional event is added only when the condition holds; the first one on an empty artifact is number 1', async () => {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
  const event = (n: number) => ({ artifactId: id, type: 'share.changed', payload: { n }, actor: SYSTEM_ACTOR })
  const seqs = async () =>
    (await db.select({ seq: events.seq, payload: events.payload }).from(events).where(eq(events.artifactId, id))).map(
      (r) => [r.seq, (r.payload as { n: number }).n],
    )

  await batchAll(db, [appendEventWhenStatement(db, event(1), sql`1 = 0`)] as const)
  expect(await seqs()).toEqual([]) // 成り立たなければ、何も足さない
  await batchAll(db, [appendEventWhenStatement(db, event(2), sql`1 = 1`)] as const)
  expect(await seqs()).toEqual([[1, 2]]) // 空の文書でも、最初は 1
  // 書き込みと同じ batch: 前の文が書いた行を、条件で見られる。
  await batchAll(db, [
    appendEventStatement(db, event(3)),
    appendEventWhenStatement(
      db,
      event(4),
      sql`EXISTS (SELECT 1 FROM "events" e WHERE e."artifact_id" = ${id} AND e."seq" = 2)`,
    ),
    appendEventWhenStatement(
      db,
      event(5),
      sql`EXISTS (SELECT 1 FROM "events" e WHERE e."artifact_id" = ${id} AND e."seq" = 99)`,
    ),
  ] as const)
  expect(await seqs()).toEqual([
    [1, 2],
    [2, 3],
    [3, 4],
  ])
})
