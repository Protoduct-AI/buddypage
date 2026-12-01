// 版を写すときの題（直しの一覧の 11。SPEC 5.2 の versions「写したときの題」）。snapshot.ts の writeVersion が、
// 自動・手動・共有・エージェント・復元のすべての写しで、その時の題を版の行に入れることを確かめる。
// 部屋は偽の実行環境（testing.ts）、D1 は bun:sqlite、R2 は偽物。時刻は部屋の時計を動かす（本物の時間に頼らない）。
// snapshot.test.ts と分けたのは、同じファイルを並べて直している作業（直し D）とぶつからないようにするため。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { asc, eq } from 'drizzle-orm'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedCast } from '../db/seed'
import { makeDb, makeR2 } from '../test/harness'
import { SNAPSHOT_IDLE_MS, type SnapshotBucket, type SnapshotResult, snapshotIo } from './snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const rooms: RoomHarness[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const room of rooms.splice(0)) {
    for (const client of room.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, harness }
}

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })

async function ask(harness: RoomHarness, id: string, body: unknown): Promise<SnapshotResult> {
  const res = await harness.room.fetch(
    new Request(`http://room${ROOM_PATH.snapshot}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify(body),
    }),
  )
  await harness.settle()
  expect(res.status).toBe(200)
  return (await res.json()) as SnapshotResult
}

describe('fix 11: every version keeps the title it was taken with', () => {
  test('auto, manual, share, agent_done and restore each record the title of that moment', async () => {
    const { db, doc, owner, harness } = await setup()
    const rename = (title: string) => db.update(artifacts).set({ title }).where(eq(artifacts.id, doc))
    const client = await harness.connect(owner)

    // 自動（部屋のアラーム）。
    await rename('Title auto')
    client.text.insert(0, 'a')
    await harness.settle()
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()

    // 明示のきっかけ。
    const person = actorOf(session(owner))
    const agent = { actorVia: 'api_key', actorUserId: owner, actorCredentialId: 'key-1', requestedBy: owner }
    await rename('Title manual')
    expect(await ask(harness, doc, { trigger: 'manual', actor: person })).toMatchObject({ ok: true, versionNo: 2 })
    await rename('Title share')
    expect(await ask(harness, doc, { trigger: 'share', actor: person })).toMatchObject({ ok: true, versionNo: 3 })
    await rename('Title agent')
    expect(await ask(harness, doc, { trigger: 'agent_done', actor: agent })).toMatchObject({ ok: true, versionNo: 4 })
    // 復元は、戻す先の版の題ではなく、戻した時の題（題は版の中身ではない。戻しても題は変わらない）。
    await rename('Title restore')
    expect(await ask(harness, doc, { trigger: 'restore', actor: person, restoredFrom: 1 })).toMatchObject({
      ok: true,
      versionNo: 5,
    })
    // 空の題も、そのまま写す（「覚えていない」の null とは分ける）。
    await rename('')
    expect(await ask(harness, doc, { trigger: 'manual', actor: person })).toMatchObject({ ok: true, versionNo: 6 })

    const rows = await db.select().from(versions).where(eq(versions.artifactId, doc)).orderBy(asc(versions.versionNo))
    expect(rows.map((r) => [r.trigger, r.title])).toEqual([
      ['auto', 'Title auto'],
      ['manual', 'Title manual'],
      ['share', 'Title share'],
      ['agent_done', 'Title agent'],
      ['restore', 'Title restore'],
      ['manual', ''],
    ])
  })
})
