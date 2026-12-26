// 版の写し（snapshot.ts。T1-7a）のテスト。部屋は偽の実行環境（testing.ts）、D1 は bun:sqlite、R2 は偽物。
// 時刻は、部屋の時計を止めて動かす（`harness.control.now`）。本物の時間には頼らない。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { DOC_EDITOR_RULES, DOC_TEXT_FIELD } from '@app/shared'
import { and, asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { SYSTEM_ACTOR, actorOf } from '../db/actor'
import { addTab, assignIds, docModel, parseMarkdown, tabBody } from '@app/editor'
import { artifacts, attachments, auditLog, events, versions } from '../db/schema'
import { seedArtifact, seedAttachment, seedCast, seedVersion } from '../db/seed'
import { attachmentRefsIn } from '../lib/attachments'
import { batchAll } from '../lib/d1'
import { PURGE_CLAIMED, contentKey, sha256HexOfBytes } from '../lib/storage'
import { IDEMPOTENCY_TTL_MS } from '../lib/idempotency'
import { makeDb, makeR2 } from '../test/harness'
import type { Bindings } from '../types'
import {
  SNAPSHOT_IDLE_MS,
  SNAPSHOT_MARK_TTL_MS,
  SNAPSHOT_MAX_DIRTY_MS,
  SNAPSHOT_RETRY_BASE_MS,
  SNAPSHOT_WAKE_SLACK_MS,
  type SnapshotBucket,
  type SnapshotResult,
  revertUpdate,
  snapshotContentFormat,
  snapshotIo,
  versionAttachmentsStatement,
  versionImageRefs,
} from './snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness, visibleText } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const MIN = 60_000
/**
 * 新しい文書の部屋が、最初に入れる中身の改訂番号。本体の既定（エディターの形）では、部屋が空の段落を1つ入れて
 * 1 から始まる（T2a-2）。このファイルは本体の既定で回す（T2a-12。前は段1の素の文字に固定していて 0 だった）。
 */
const SEED = 1
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })

/** R2 の偽物に、失敗を起こすつまみを付ける。 */
function faultyBucket() {
  const r2 = makeR2()
  const fail = { put: 0, get: 0 }
  let puts = 0
  const bucket = {
    put: async (...args: Parameters<typeof r2.put>) => {
      if (fail.put > 0) {
        fail.put--
        throw new Error('injected R2 put failure')
      }
      puts++
      return r2.put(...args)
    },
    head: (key: string) => r2.head(key),
    get: async (key: string) => {
      if (fail.get > 0) {
        fail.get--
        throw new Error('injected R2 get failure')
      }
      return r2.get(key)
    },
  }
  return { r2, bucket, fail, puts: () => puts }
}

async function setup(o: { kind?: 'doc' | 'board'; env?: Partial<Bindings> } = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id =
    o.kind === 'board' ? await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board' }) : cast.doc
  const storage = faultyBucket()
  const dbFault = { fail: 0 }
  snapshotIo.db = () => {
    if (dbFault.fail > 0) {
      dbFault.fail--
      throw new Error('injected D1 failure')
    }
    return db
  }
  snapshotIo.bucket = () => storage.bucket as unknown as SnapshotBucket
  // 一覧の下見（TH-2）は切る: ここは、部屋のアラームの時刻が版の写しの予定と同じことを確かめる（下見の予定は
  // room/preview-wake.room.test.ts が確かめる）。
  const harness = makeRoomHarness(Room, { artifactId: id, db, env: o.env, tuning: { previewWake: false } })
  harness.control.now = NOW
  cleanups.push(() => {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  })
  return { ...cast, db, id, harness, storage, dbFault }
}

/** 本体（`requestSnapshot`）が部屋に送るのと同じ要求。 */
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

const manual = (userId: string) => ({ trigger: 'manual', actor: actorOf(session(userId)) })
const restoreTo = (userId: string, n: number) => ({
  trigger: 'restore',
  actor: actorOf(session(userId)),
  restoredFrom: n,
})

async function rowsOf(db: ReturnType<typeof makeDb>, id: string) {
  return db.select().from(versions).where(eq(versions.artifactId, id)).orderBy(asc(versions.versionNo))
}

/** R2 に置いた版の写しを、文書にして字を読む。 */
async function textOf(storage: ReturnType<typeof faultyBucket>, key: string): Promise<string> {
  const object = await storage.r2.get(key)
  if (!object || !('arrayBuffer' in object)) throw new Error(`missing ${key}`)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, new Uint8Array(await object.arrayBuffer()))
  const text = visibleText(doc)
  doc.destroy()
  return text
}

const versionKeys = (storage: ReturnType<typeof faultyBucket>) =>
  [...storage.r2.store.keys()].filter((key) => key.startsWith('sha256/'))

describe('taking a version', () => {
  test('a manual version stores the Yjs state in R2 under its hash, and adds the row, the event and current_version together', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'hello')
    await harness.settle()
    const result = await ask(harness, id, manual(owner))
    expect(result).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })

    const [row] = await rowsOf(db, id)
    const bytes = Y.encodeStateAsUpdate(harness.room.document)
    const hash = await sha256HexOfBytes(bytes)
    expect(row).toMatchObject({
      versionNo: 1,
      rev: SEED + 1,
      contentFormat: snapshotContentFormat(DOC_EDITOR_RULES),
      storageKey: contentKey(hash),
      contentHash: hash,
      sizeBytes: bytes.byteLength,
      actorVia: 'session',
      actorUserId: owner,
      trigger: 'manual',
      restoredFrom: null,
      createdAt: NOW,
    })
    expect(await textOf(storage, row.storageKey)).toBe('hello')
    const [art] = await db.select({ v: artifacts.currentVersion }).from(artifacts).where(eq(artifacts.id, id))
    expect(art.v).toBe(1)
    const evs = await db.select().from(events).where(eq(events.artifactId, id))
    expect(evs).toHaveLength(1)
    expect(evs[0]).toMatchObject({
      type: 'version.created',
      payload: { versionNo: 1, rev: SEED + 1, trigger: 'manual', restoredFrom: null },
      actorVia: 'session',
      actorUserId: owner,
    })
  })

  test('the same content is stored once in R2, and is put again every time', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'same')
    await harness.settle()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 1 })
    expect(await ask(harness, id, { trigger: 'share', actor: actorOf(session(owner)) })).toMatchObject({
      ok: true,
      versionNo: 2,
    })
    const rows = await rowsOf(db, id)
    expect(rows.map((r) => r.trigger)).toEqual(['manual', 'share'])
    expect(rows[0].storageKey).toBe(rows[1].storageKey)
    expect(versionKeys(storage)).toEqual([rows[0].storageKey])
    // 同じ鍵でも毎回置く（完全削除の片づけと重なったときの守り。lib/storage.ts）。
    expect(storage.puts()).toBe(2)
  })

  test('two boards with the same (empty) content share one R2 object', async () => {
    const first = await setup({ kind: 'board' })
    expect(await ask(first.harness, first.id, manual(first.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const other = await seedArtifact(first.db, { orgId: first.orgId, ownerId: first.owner, kind: 'board' })
    const second = makeRoomHarness(Room, { artifactId: other, db: first.db })
    second.control.now = NOW
    expect(await ask(second, other, manual(first.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const [a] = await rowsOf(first.db, first.id)
    const [b] = await rowsOf(first.db, other)
    expect(a.storageKey).toBe(b.storageKey)
    expect(versionKeys(first.storage)).toEqual([a.storageKey])
  })

  test('versions cannot be changed in D1', async () => {
    const { harness, db, id, owner } = await setup()
    await ask(harness, id, manual(owner))
    let error: unknown = null
    try {
      await db.update(versions).set({ rev: 99 }).where(eq(versions.artifactId, id))
    } catch (err) {
      error = err
    }
    expect(String(error)).toMatch(/versions are immutable/)
  })

  test('requests running together get consecutive numbers', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'x')
    await harness.settle()
    const results = await Promise.all([ask(harness, id, manual(owner)), ask(harness, id, manual(owner))])
    expect(results.map((r) => (r.ok ? r.versionNo : 0)).sort()).toEqual([1, 2])
    expect((await rowsOf(db, id)).map((r) => r.versionNo)).toEqual([1, 2])
  })

  test('a malformed request adds nothing', async () => {
    const { harness, db, id, owner } = await setup()
    const bad = [
      { trigger: 'auto', actor: SYSTEM_ACTOR },
      { trigger: 'manual' },
      { trigger: 'manual', actor: { ...actorOf(session(owner)), actorVia: 'system' } },
      { trigger: 'manual', actor: { ...actorOf(session(owner)), requestedBy: owner } },
      { trigger: 'manual', actor: actorOf(session(owner)), restoredFrom: 1 },
      { trigger: 'restore', actor: actorOf(session(owner)) },
      { trigger: 'restore', actor: actorOf(session(owner)), restoredFrom: 0 },
      { trigger: 'restore', actor: actorOf(session(owner)), restoredFrom: 1.5 },
      'manual',
    ]
    for (const body of bad) expect(await ask(harness, id, body)).toMatchObject({ ok: false, reason: 'bad_request' })
    expect(await rowsOf(db, id)).toHaveLength(0)
  })

  test('a manual version that cannot be stored reports storage_failed; the room keeps editing and the alarm still takes it', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'kept')
    await harness.settle()
    storage.fail.put = 1
    expect(await ask(harness, id, manual(owner))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'version_write',
    })
    expect(await rowsOf(db, id)).toHaveLength(0)
    a.text.insert(4, '!')
    await harness.settle()
    expect(harness.room.text()).toBe('kept!')
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows.map((r) => r.trigger)).toEqual(['auto'])
    expect(await textOf(storage, rows[0].storageKey)).toBe('kept!')
  })

  test('a room that stopped editing on a damaged log takes no manual version (the damaged content never becomes the latest)', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'kept')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await harness.close(a)
    harness.wake()
    expect(await ask(harness, id, manual(owner))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'apply_frozen',
    })
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(versionKeys(storage)).toEqual([])
  })

  test('a document in the trash gets no version', async () => {
    const { harness, db, id, owner, storage } = await setup()
    await db
      .update(artifacts)
      .set({ deletedAt: NOW - 1000 })
      .where(eq(artifacts.id, id))
    expect(await ask(harness, id, manual(owner))).toEqual({ ok: false, reason: 'bad_request', detail: 'artifact_gone' })
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(versionKeys(storage)).toEqual([])
  })

  test('a document that is gone or being purged gets no version', async () => {
    const { harness, db, id, owner, storage } = await setup()
    await db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, id))
    expect(await ask(harness, id, manual(owner))).toEqual({ ok: false, reason: 'bad_request', detail: 'artifact_gone' })
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(versionKeys(storage)).toEqual([])
  })
})

describe('automatic versions (the room alarm)', () => {
  test('5 minutes after the last change, the alarm takes an automatic version by the system', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'draft')
    await harness.settle()
    expect((await harness.room.look()).alarm).toBe(NOW + SNAPSHOT_IDLE_MS)
    harness.control.now = NOW + 2 * MIN
    a.text.insert(5, '!')
    await harness.settle()
    // 最後の変更から数え直す。
    expect((await harness.room.look()).alarm).toBe(NOW + 2 * MIN + SNAPSHOT_IDLE_MS)
    // 早く鳴っても（期限の見張りと共用のアラーム）、まだ写さない。
    harness.control.now = NOW + 3 * MIN
    await harness.alarm({ early: true })
    expect(await rowsOf(db, id)).toHaveLength(0)

    harness.control.now = NOW + 2 * MIN + SNAPSHOT_IDLE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', rev: SEED + 2, ...SYSTEM_ACTOR })
    expect(await textOf(storage, rows[0].storageKey)).toBe('draft!')
    expect((await harness.room.look()).alarm).toBeNull()
    // 何も変わっていなければ、次は写さない。
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(1)
  })

  test('changes that never stop are still saved 30 minutes after the first one', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    for (let t = 0; t < SNAPSHOT_MAX_DIRTY_MS; t += 4 * MIN) {
      harness.control.now = NOW + t
      a.text.insert(a.text.length, '.')
      await harness.settle()
    }
    expect((await harness.room.look()).alarm).toBe(NOW + SNAPSHOT_MAX_DIRTY_MS)
    harness.control.now = NOW + SNAPSHOT_MAX_DIRTY_MS
    await harness.alarm()
    expect((await rowsOf(db, id)).map((r) => r.trigger)).toEqual(['auto'])
  })

  test('the alarm survives the room going to sleep', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'asleep')
    await harness.settle()
    await harness.close(a)
    harness.wake()
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect((await rowsOf(db, id)).map((r) => r.rev)).toEqual([SEED + 1])
  })

  test('an explicit version already covers the change, so the alarm adds nothing', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'saved by hand')
    await harness.settle()
    await ask(harness, id, manual(owner))
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect((await rowsOf(db, id)).map((r) => r.trigger)).toEqual(['manual'])
  })

  test('a failed save is retried after 1, then 2 minutes; edits in between do not pull it earlier; the editor keeps writing', async () => {
    const { harness, db, id, owner, storage, dbFault } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'one')
    await harness.settle()
    const firstDue = NOW + SNAPSHOT_IDLE_MS

    // 1回目: R2 に置けない。
    storage.fail.put = 1
    harness.control.now = firstDue
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect((await harness.room.look()).alarm).toBe(firstDue + SNAPSHOT_RETRY_BASE_MS)

    // やり直しの前に、間を空けずに編集が続いても、やり直しの時刻より早くは起こさない。
    a.text.insert(3, ' two')
    await harness.settle()
    expect(harness.room.text()).toBe('one two')
    expect((await harness.room.look()).alarm).toBe(firstDue + SNAPSHOT_RETRY_BASE_MS)

    // 2回目: D1 が使えない。間は倍になる。
    dbFault.fail = 1
    harness.control.now = firstDue + SNAPSHOT_RETRY_BASE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect((await harness.room.look()).alarm).toBe(firstDue + 3 * SNAPSHOT_RETRY_BASE_MS)

    // 3回目: 通る。
    harness.control.now = firstDue + 3 * SNAPSHOT_RETRY_BASE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows.map((r) => [r.trigger, r.rev])).toEqual([['auto', SEED + 2]])
    expect(await textOf(storage, rows[0].storageKey)).toBe('one two')
    expect((await harness.room.look()).alarm).toBeNull()

    // 通った後は、やり直しの印が消えている（次の変更は、ふつうに5分後）。
    harness.control.now = firstDue + 4 * SNAPSHOT_RETRY_BASE_MS
    a.text.insert(0, '>')
    await harness.settle()
    expect((await harness.room.look()).alarm).toBe(firstDue + 4 * SNAPSHOT_RETRY_BASE_MS + SNAPSHOT_IDLE_MS)
  })

  test('while writes are frozen for maintenance, nothing is written; the change is saved after the freeze', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'before the freeze')
    await harness.settle()
    harness.env.WRITE_FREEZE = '1'
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(versionKeys(storage)).toEqual([])
    expect((await harness.room.look()).alarm).toBe(NOW + 2 * SNAPSHOT_IDLE_MS)
    expect(await ask(harness, id, manual(owner))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'write_frozen',
    })
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'write_frozen',
    })
    expect(await rowsOf(db, id)).toHaveLength(0)

    harness.env.WRITE_FREEZE = '0'
    harness.control.now = NOW + 2 * SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect((await rowsOf(db, id)).map((r) => [r.trigger, r.rev])).toEqual([['auto', SEED + 1]])
  })

  test('a room that stopped editing on a damaged log takes no automatic version', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'kept')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await harness.close(a)
    harness.wake()
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
  })

  test('a document that is being purged stops the automatic versions', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'bye')
    await harness.settle()
    await db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, id))
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect((await harness.room.look()).alarm).toBeNull()
  })
})

describe('fix G: a snapshot alarm that is still writing when the room is erased', () => {
  test('touches no storage afterwards and does not push back the alarm that drops the room', async () => {
    const { harness, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'slow')
    await harness.settle()
    // R2 への書き込みを、テストが放すまで止める（写しの途中を作る）。
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reached = () => {}
    const atPut = new Promise<void>((resolve) => {
      reached = resolve
    })
    const put = storage.bucket.put
    storage.bucket.put = async (...args: Parameters<typeof put>) => {
      reached()
      await gate
      return put(...args)
    }
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    const alarm = harness.room.alarm()
    await atPut
    expect((await harness.notify({ kind: 'purged' })).status).toBe(200)
    const dropAt = harness.state.storage.alarm
    // 答えが出た後の時刻（room.ts の DROP_AFTER_REPLY_MS。TF-10）。
    expect(dropAt).toBe(NOW + SNAPSHOT_IDLE_MS + 1_000)
    release()
    await alarm
    expect(harness.state.storage.alarm).toBe(dropAt)
    const tables = harness.state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .toArray()
    expect(tables).toEqual([])
    await harness.alarm()
    expect(harness.state.aborted).toBe('room purged')
  })
})

describe('restoring a version', () => {
  async function history() {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.editor)
    a.text.insert(0, 'hello world')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    // 消して、足す（版1の後の変更）。
    a.text.delete(6, 5)
    a.text.insert(6, 'there')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 2 })
    b.text.insert(b.text.length, '!!')
    await s.harness.settle()
    expect(s.harness.room.text()).toBe('hello there!!')
    return { ...s, a, b }
  }

  test('restoring adds a new version; every earlier row stays as it was; everyone sees the old text', async () => {
    const { harness, db, id, editor, a, b, storage } = await history()
    const before = await rowsOf(db, id)
    const result = await ask(harness, id, restoreTo(editor, 1))
    // 戻す前に、版になっていない変更（版2の後の「!!」）が版3として写り（自動・システム）、戻した中身が版4になる
    // （仕様設計の決め 2026-11-26: どの復元でも、戻す前に写す）。
    expect(result).toMatchObject({ ok: true, versionNo: 4 })
    expect(harness.room.text()).toBe('hello world')
    expect(a.text.toString()).toBe('hello world')
    expect(b.text.toString()).toBe('hello world')

    const after = await rowsOf(db, id)
    expect(after.slice(0, 2)).toEqual(before)
    expect(after[2]).toMatchObject({ versionNo: 3, trigger: 'auto', restoredFrom: null, ...SYSTEM_ACTOR })
    expect(await textOf(storage, after[2].storageKey)).toBe('hello there!!')
    expect(after[3]).toMatchObject({
      versionNo: 4,
      trigger: 'restore',
      restoredFrom: 1,
      actorVia: 'session',
      actorUserId: editor,
    })
    expect(await textOf(storage, after[3].storageKey)).toBe('hello world')
    // 戻した版の中身と、元の版1の中身は、同じ字でも別の写し（履歴が違う）。版1の写しは、そのまま残る。
    expect(await textOf(storage, after[0].storageKey)).toBe('hello world')
    expect(await textOf(storage, after[1].storageKey)).toBe('hello there')

    const audits = await db.select().from(auditLog).where(eq(auditLog.artifactId, id))
    expect(audits.map((r) => [r.action, r.detail])).toEqual([['version.restore', { versionNo: 4, restoredFrom: 1 }]])
    const evs = await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.artifactId, id), eq(events.type, 'version.created')))
    expect(evs.map((e) => e.payload)).toContainEqual({
      versionNo: 4,
      rev: result.ok ? result.rev : -1,
      trigger: 'restore',
      restoredFrom: 1,
    })
  })

  test('one can go back and forth between versions, and keep editing after a restore', async () => {
    const { harness, id, owner, a, b } = await history()
    // 版3 = 戻す前に写した書きかけ（hello there!!）、版4 = 版1へ戻した中身。その後は書きかけが無いので、前の写しは増えない。
    expect(await ask(harness, id, restoreTo(owner, 1))).toMatchObject({ ok: true, versionNo: 4 })
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 5 })
    expect(harness.room.text()).toBe('hello there')
    expect(await ask(harness, id, restoreTo(owner, 4))).toMatchObject({ ok: true, versionNo: 6 })
    expect(harness.room.text()).toBe('hello world')
    // 戻す前に写した書きかけへも戻し直せる。
    expect(await ask(harness, id, restoreTo(owner, 3))).toMatchObject({ ok: true, versionNo: 7 })
    expect(harness.room.text()).toBe('hello there!!')
    expect(await ask(harness, id, restoreTo(owner, 6))).toMatchObject({ ok: true, versionNo: 8 })
    expect(harness.room.text()).toBe('hello world')
    a.text.insert(0, '> ')
    await harness.settle()
    expect(b.text.toString()).toBe('> hello world')
    expect(harness.room.text()).toBe('> hello world')
  })

  test('restoring the current content changes nothing but still records the restore', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'same')
    await harness.settle()
    await ask(harness, id, manual(owner))
    const rev = (await harness.room.look()).store.rev
    // 戻す直前の中身は版1（変わっていないので写さない。TC-8 の `before`）。
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({ ok: true, versionNo: 2, rev, before: 1 })
    expect(harness.room.text()).toBe('same')
    expect((await rowsOf(db, id)).map((r) => [r.trigger, r.restoredFrom])).toEqual([
      ['manual', null],
      ['restore', 1],
    ])
  })

  test('a missing version, a missing object and a corrupt object restore nothing', async () => {
    const { harness, db, id, owner, storage } = await history()
    const rows = await rowsOf(db, id)
    expect(await ask(harness, id, restoreTo(owner, 9))).toEqual({
      ok: false,
      reason: 'bad_request',
      detail: 'version_not_found',
    })
    // 版1と版2は中身が違う。版1の物を、別の中身で置き換える（R2 の中身が壊れたまね）。
    const v2 = await storage.r2.get(rows[1].storageKey)
    if (!v2 || !('arrayBuffer' in v2)) throw new Error('missing v2')
    await storage.r2.put(rows[0].storageKey, new Uint8Array(await v2.arrayBuffer()))
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'version_content_corrupt',
    })
    storage.r2.store.delete(rows[0].storageKey)
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'version_content_missing',
    })
    storage.fail.get = 1
    expect(await ask(harness, id, restoreTo(owner, 2))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'version_read',
    })
    expect(harness.room.text()).toBe('hello there!!')
    expect(await rowsOf(db, id)).toEqual(rows)
  })

  test('a room that stopped editing on a damaged log does not restore (the repair comes first)', async () => {
    const { harness, db, id, owner, a, b } = await history()
    const rows = await rowsOf(db, id)
    // 壊れた記録を足して、部屋を起こし直す（T1-4b の「復元が不完全」→ 編集を止める）。
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await harness.close(a)
    await harness.close(b)
    harness.wake()
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'apply_frozen',
    })
    expect(harness.room.text()).toBe('hello there!!')
    expect(await rowsOf(db, id)).toEqual(rows)
  })

  test('the restore update goes through the content check of the room', async () => {
    const { harness, db, id, owner } = await history()
    const rows = await rowsOf(db, id)
    harness.control.rules = {
      check: () => ({ verdict: 'reject', rule: 'test.refuse-all' }),
    }
    expect(await ask(harness, id, restoreTo(owner, 1))).toEqual({
      ok: false,
      reason: 'bad_request',
      detail: 'apply_content',
    })
    harness.control.rules = null
    expect(harness.room.text()).toBe('hello there!!')
    // 戻す前の写し（書きかけの「hello there!!」）は残る（自動の写しの前倒しと同じ。本物の中身なので失わない）。
    // 戻した版は増えない。
    const after = await rowsOf(db, id)
    expect(after.slice(0, rows.length)).toEqual(rows)
    expect(after.slice(rows.length).map((r) => r.trigger)).toEqual(['auto'])
  })
})

describe('TC-8: a restore answers the version that holds the content just before it (before)', () => {
  type RoomStore = { kvGet(k: string): string | null; kvDelete(k: string): void }
  const storeOf = (harness: RoomHarness) => (harness.room as unknown as { store: RoomStore }).store

  async function twoVersions() {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'one')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    a.text.insert(3, ' two')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 2 })
    return { ...s, a }
  }

  test('unsaved edits: before is the version the room wrote just before the restore, with that content', async () => {
    const { harness, db, id, owner, storage, a } = await twoVersions()
    a.text.insert(a.text.length, ' three')
    await harness.settle()
    const result = await ask(harness, id, restoreTo(owner, 1))
    expect(result).toMatchObject({ ok: true, versionNo: 4, before: 3 })
    const rows = await rowsOf(db, id)
    expect(await textOf(storage, rows[2].storageKey)).toBe('one two three')
  })

  test('nothing unsaved: before is the last saved version (no extra version); also after an automatic version', async () => {
    const { harness, db, id, owner, a } = await twoVersions()
    expect(await ask(harness, id, restoreTo(owner, 1))).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    // 戻した版の後に書いて、自動の写しが版にした。
    a.text.insert(0, '> ')
    await harness.settle()
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.room.alarm()
    expect(await rowsOf(db, id)).toHaveLength(4)
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 5, before: 4 })
    expect(await rowsOf(db, id)).toHaveLength(5)
  })

  test('a room from before TC-8 (no remembered version number) writes the current content once to know it', async () => {
    const { harness, db, id, owner, storage } = await twoVersions()
    storeOf(harness).kvDelete('snapshot:version')
    const result = await ask(harness, id, restoreTo(owner, 1))
    expect(result).toMatchObject({ ok: true, versionNo: 4, before: 3 })
    const rows = await rowsOf(db, id)
    expect(rows[2]).toMatchObject({ trigger: 'auto', restoredFrom: null, ...SYSTEM_ACTOR })
    expect(await textOf(storage, rows[2].storageKey)).toBe('one two')
    // 覚え直したので、次の復元は写さない。
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 5, before: 4 })
  })

  test('a room whose storage was lost restarts its numbers: before is never an old version with the same rev', async () => {
    const { harness, db, id, owner, storage, a } = await twoVersions()
    // 古い版の rev を、たくさん作る（版3〜6）。
    for (const word of [' a', ' b', ' c', ' d']) {
      a.text.insert(a.text.length, word)
      await harness.settle()
      await ask(harness, id, manual(owner))
    }
    const old = await rowsOf(db, id)
    expect(old).toHaveLength(6)
    // 部屋の保存が全部消えた（同じ文書の、空の部屋）。部屋は今の版（6）から始め、rev は始め直す。
    const fresh = makeRoomHarness(Room, { artifactId: id, db })
    fresh.control.now = NOW
    cleanups.push(() => {
      for (const client of fresh.clients) {
        client.awareness.destroy()
        client.doc.destroy()
      }
    })
    const b = await fresh.connect(owner)
    await fresh.settle()
    expect(b.text.toString()).toBe('one two a b c d')
    // 変わっていなければ、始めた版が戻す直前の中身。
    expect(await ask(fresh, id, restoreTo(owner, 1))).toMatchObject({ ok: true, versionNo: 7, before: 6 })
    // 書いてから戻すと、その直前の中身を写した版（古い版の rev と重なっていても、古い版を選ばない）。
    b.text.insert(0, 'x')
    await fresh.settle()
    const result = await ask(fresh, id, restoreTo(owner, 2))
    expect(result).toMatchObject({ ok: true, versionNo: 9, before: 8 })
    const rows = await rowsOf(db, id)
    expect(await textOf(storage, rows[7].storageKey)).toBe('xone')
  })

  test('the same request mark returns the same before; a mark from before TC-8 answers without it', async () => {
    const { harness, id, owner } = await twoVersions()
    const mark = 'd'.repeat(64)
    const first = await ask(harness, id, { ...restoreTo(owner, 1), mark })
    expect(first).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    expect(await ask(harness, id, { ...restoreTo(owner, 1), mark })).toEqual(first)
    // 前の形の印（before の欄が無い）。
    const store = storeOf(harness) as RoomStore & { kvSet(k: string, v: string): void }
    const old = 'e'.repeat(64)
    store.kvSet(`snapshot:mark:${old}`, `3:${first.ok ? first.rev : 0}:${NOW + 60_000}`)
    const replay = await ask(harness, id, { ...restoreTo(owner, 1), mark: old })
    expect(replay).toEqual({ ok: true, versionNo: 3, rev: first.ok ? first.rev : 0 })
  })
})

describe('revertUpdate', () => {
  const docs: Y.Doc[] = []
  afterEach(() => {
    for (const doc of docs.splice(0)) doc.destroy()
  })
  const make = () => {
    const doc = new Y.Doc()
    docs.push(doc)
    return doc
  }

  test('returns null when nothing changed since the old version', () => {
    const doc = make()
    doc.getText('t').insert(0, 'abc')
    expect(revertUpdate(doc, Y.encodeStateAsUpdate(doc))).toBeNull()
  })

  test('brings back text, map and array content of any root, without touching the current document', () => {
    const doc = make()
    doc.getText('t').insert(0, 'abc')
    doc.getMap('m').set('k', 1)
    doc.getArray<number>('a').push([1, 2])
    const old = Y.encodeStateAsUpdate(doc)
    doc.getText('t').delete(0, 1)
    doc.getText('t').insert(2, 'XYZ')
    doc.getMap('m').set('k', 2)
    doc.getMap('m').set('new', true)
    doc.getArray<number>('a').delete(0, 1)
    doc.getArray<number>('a').push([3])
    doc.getText('later').insert(0, 'only later')
    const before = Y.encodeStateAsUpdate(doc)

    const update = revertUpdate(doc, old)
    expect(update).not.toBeNull()
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before) // 読むだけ

    const peer = make()
    Y.applyUpdate(peer, before)
    Y.applyUpdate(peer, update as Uint8Array)
    expect(peer.getText('t').toString()).toBe('abc')
    expect(peer.getMap('m').toJSON()).toEqual({ k: 1 })
    expect(peer.getArray('a').toJSON()).toEqual([1, 2])
    expect(peer.getText('later').toString()).toBe('')
  })
})

// ---- 段1の残りの直し B ---------------------------------------------------------------------------

const markKeys = (harness: RoomHarness) =>
  (
    harness.state.storage.sql.exec("SELECT key FROM room_kv WHERE key LIKE 'snapshot:mark:%' ORDER BY key") as {
      toArray(): { key: string }[]
    }
  )
    .toArray()
    .map((r) => r.key)

describe('fix 1: a request mark is remembered by the room', () => {
  const MARK = 'a'.repeat(64)

  test('the same mark returns the same version for 24 hours without a new row, also after sleep; then it is forgotten and swept', async () => {
    expect(SNAPSHOT_MARK_TTL_MS).toBe(IDEMPOTENCY_TTL_MS)
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'one')
    await harness.settle()
    const first = await ask(harness, id, { ...manual(owner), mark: MARK })
    expect(first).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })
    a.text.insert(3, ' two')
    await harness.settle()
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual(first)
    expect(await rowsOf(db, id)).toHaveLength(1)
    // 別の印は、ふつうに写す。印が無いものも同じ。
    expect(await ask(harness, id, { ...manual(owner), mark: 'b'.repeat(64) })).toMatchObject({ ok: true, versionNo: 2 })
    // 休眠をまたいでも覚えている（部屋の SQLite）。
    await harness.close(a)
    harness.wake()
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual(first)
    expect(await rowsOf(db, id)).toHaveLength(2)

    // 復元も同じ。
    const restoreMark = 'c'.repeat(64)
    const restored = await ask(harness, id, { ...restoreTo(owner, 1), mark: restoreMark })
    expect(restored).toMatchObject({ ok: true, versionNo: 3 })
    expect(await ask(harness, id, { ...restoreTo(owner, 1), mark: restoreMark })).toEqual(restored)
    expect((await rowsOf(db, id)).map((r) => r.trigger)).toEqual(['manual', 'manual', 'restore'])

    // 24時間後は忘れている（新しく写す）。期限の切れた印は消える。
    harness.control.now = NOW + SNAPSHOT_MARK_TTL_MS
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({ ok: true, versionNo: 4 })
    expect(markKeys(harness)).toEqual([`snapshot:mark:${MARK}`])
  })

  test('two requests with the same mark at once add one version (the second waits in the lane and reads the mark)', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'same time')
    await harness.settle()
    const [x, y] = await Promise.all([
      ask(harness, id, { ...manual(owner), mark: MARK }),
      ask(harness, id, { ...manual(owner), mark: MARK }),
    ])
    expect(x).toEqual(y)
    expect(await rowsOf(db, id)).toHaveLength(1)
  })

  test('a refused request is not remembered, and a malformed mark is refused', async () => {
    const { harness, db, id, owner, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'x')
    await harness.settle()
    storage.fail.put = 1
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({
      ok: false,
      reason: 'storage_failed',
    })
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({ ok: true, versionNo: 1 })
    expect(await ask(harness, id, { ...manual(owner), mark: 'not-a-hash' })).toEqual({
      ok: false,
      reason: 'bad_request',
      detail: 'request',
    })
    expect(await rowsOf(db, id)).toHaveLength(1)
  })
})

// ---- 段1の残りの直し D ---------------------------------------------------------------------------

describe('fix 61: a version written to D1 whose mark the room did not keep is not written twice', () => {
  const MARK = 'd'.repeat(64)

  /** D1 の batch を、書いた後で失敗させる（書けたが、答えが届かない＝書いた直後に部屋が落ちたのと同じ形）。 */
  function loseAnswers(db: ReturnType<typeof makeDb>) {
    const lose = { after: 0, before: 0 }
    snapshotIo.db = () =>
      new Proxy(db, {
        get(target, prop, receiver) {
          if (prop !== 'batch') return Reflect.get(target, prop, receiver)
          return async (...args: Parameters<typeof db.batch>) => {
            if (lose.before > 0) {
              lose.before--
              throw new Error('injected D1 failure before the write')
            }
            const result = await db.batch(...args)
            if (lose.after > 0) {
              lose.after--
              throw new Error('injected: the write landed but the answer was lost')
            }
            return result
          }
        },
      })
    return lose
  }

  test('the write landed but the room never heard back: the same mark (also after sleep) returns that version, no second row', async () => {
    const { harness, db, id, owner } = await setup()
    const lose = loseAnswers(db)
    const a = await harness.connect(owner)
    a.text.insert(0, 'once')
    await harness.settle()
    lose.after = 1
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({
      ok: false,
      reason: 'storage_failed',
    })
    expect(await rowsOf(db, id)).toHaveLength(1)
    await harness.close(a)
    harness.wake()
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })
    expect(await rowsOf(db, id)).toHaveLength(1)
    // 書き終えた印になったので、次は D1 に聞かずに同じ答え。
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })
    expect(await rowsOf(db, id)).toHaveLength(1)
  })

  test('a restore whose write landed is not written twice either', async () => {
    const { harness, db, id, owner } = await setup()
    const lose = loseAnswers(db)
    const a = await harness.connect(owner)
    a.text.insert(0, 'first')
    await harness.settle()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 1 })
    a.text.insert(5, ' second')
    await harness.settle()
    // 書きかけを先に版にしておく（戻す前の写しが無い形で、復元の書き込みだけの答えを落とす）。
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    lose.after = 1
    expect(await ask(harness, id, { ...restoreTo(owner, 1), mark: MARK })).toMatchObject({ ok: false })
    const again = await ask(harness, id, { ...restoreTo(owner, 1), mark: MARK })
    expect(again).toMatchObject({ ok: true, versionNo: 3 })
    expect((await rowsOf(db, id)).map((r) => r.trigger)).toEqual(['manual', 'manual', 'restore'])
  })

  test('the write never landed: the same mark writes the version normally', async () => {
    const { harness, db, id, owner } = await setup()
    const lose = loseAnswers(db)
    const a = await harness.connect(owner)
    a.text.insert(0, 'not yet')
    await harness.settle()
    lose.before = 1
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({ ok: false })
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })
    expect(await rowsOf(db, id)).toHaveLength(1)
  })

  test('if D1 cannot be asked about a half-written mark, nothing is written and the next try settles it', async () => {
    const { harness, db, id, owner, dbFault } = await setup()
    const lose = loseAnswers(db)
    const a = await harness.connect(owner)
    a.text.insert(0, 'later')
    await harness.settle()
    lose.after = 1
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toMatchObject({ ok: false })
    // D1 に聞けない間は、写さずに断る。
    const real = snapshotIo.db
    snapshotIo.db = (env) => {
      if (dbFault.fail > 0) {
        dbFault.fail--
        throw new Error('injected D1 failure')
      }
      return real(env)
    }
    dbFault.fail = 1
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual({
      ok: false,
      reason: 'storage_failed',
      detail: 'mark_check',
    })
    expect(await rowsOf(db, id)).toHaveLength(1)
    expect(await ask(harness, id, { ...manual(owner), mark: MARK })).toEqual({ ok: true, versionNo: 1, rev: SEED + 1 })
    expect(await rowsOf(db, id)).toHaveLength(1)
  })
})

describe('fix 2: after a repair or a restore from the trash, unsaved changes are saved without a new change', () => {
  test('a document restored from the trash gets the automatic version it missed', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'written before the trash')
    await harness.settle()
    await harness.close(a)
    await db.update(artifacts).set({ deletedAt: NOW }).where(eq(artifacts.id, id))
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect((await harness.room.look()).alarm).toBeNull()

    await db.update(artifacts).set({ deletedAt: null }).where(eq(artifacts.id, id))
    harness.control.now = NOW + 2 * SNAPSHOT_IDLE_MS
    expect((await harness.notify({ kind: 'restored' })).status).toBe(200)
    expect((await harness.room.look()).alarm).toBe(NOW + 3 * SNAPSHOT_IDLE_MS)
    harness.control.now = NOW + 3 * SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect((await rowsOf(db, id)).map((r) => [r.trigger, r.rev])).toEqual([['auto', SEED + 1]])
    // 写した後の知らせでは、もう付け直さない。
    expect((await harness.notify({ kind: 'restored' })).status).toBe(200)
    expect((await harness.room.look()).alarm).toBeNull()
  })

  test('a repaired room takes the automatic version it skipped while editing was stopped', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'good')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await harness.close(a)
    harness.wake()
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(0)
    expect(harness.state.storage.alarm).toBeNull()

    const { check } = (await (await harness.repair({ mode: 'check' })).json()) as { check: { hash: string } }
    expect((await harness.repair({ mode: 'quarantine', expectHash: check.hash })).status).toBe(200)
    expect(harness.state.storage.alarm).not.toBeNull()
    harness.wake()
    harness.control.now = NOW + 2 * SNAPSHOT_IDLE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows.map((r) => [r.trigger, r.rev])).toEqual([['auto', SEED + 1]])
  })
})

describe('fix 30: the snapshot wake is rewritten only when it moves 30 seconds or more', () => {
  test('keystrokes within 30 seconds write neither the room value nor the alarm; a later or earlier wake is written', async () => {
    const { harness, db, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'a')
    await harness.settle()
    expect((await harness.room.look()).alarm).toBe(NOW + SNAPSHOT_IDLE_MS)
    const setAlarm = harness.state.storage.setAlarm.bind(harness.state.storage)
    let alarmWrites = 0
    harness.state.storage.setAlarm = (async (...args: Parameters<typeof setAlarm>) => {
      alarmWrites++
      return setAlarm(...args)
    }) as typeof harness.state.storage.setAlarm
    for (let t = 1_000; t < SNAPSHOT_WAKE_SLACK_MS; t += 1_000) {
      harness.control.now = NOW + t
      a.text.insert(a.text.length, '.')
      await harness.settle()
    }
    expect(alarmWrites).toBe(0)
    expect((await harness.room.look()).alarm).toBe(NOW + SNAPSHOT_IDLE_MS)
    // 30秒動いたら書き直す（この時刻には権限の聞き直しもアラームをかけ直すので、回数ではなく値で見る）。
    harness.control.now = NOW + SNAPSHOT_WAKE_SLACK_MS
    a.text.insert(a.text.length, '!')
    await harness.settle()
    expect(alarmWrites).toBeGreaterThan(0)
    expect((await harness.room.look()).alarm).toBe(NOW + SNAPSHOT_WAKE_SLACK_MS + SNAPSHOT_IDLE_MS)
    // 早く鳴った分（最後の変更から4分30秒より後）でも写す。中身は最後の打鍵まで。
    harness.control.now = NOW + SNAPSHOT_WAKE_SLACK_MS + SNAPSHOT_IDLE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows).toHaveLength(1)
    expect(rows[0].rev).toBe((await harness.room.look()).store.rev)
  })
})

describe('fix L: a copy asks for a version only if something changed (onlyIfChanged)', () => {
  const early = (userId: string) => ({ ...manual(userId), onlyIfChanged: true })

  test('no version yet: the room takes one now as an automatic version by the system (the asker is not named)', async () => {
    const { harness, db, id, owner, viewer, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'written just now')
    await harness.settle()
    const result = await ask(harness, id, early(viewer))
    expect(result).toMatchObject({ ok: true, versionNo: 1 })
    const rows = await rowsOf(db, id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', ...SYSTEM_ACTOR })
    expect(await textOf(storage, rows[0].storageKey)).toBe('written just now')
    // その後の自動の写しは、同じ中身をもう1度写さない。
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    expect(await rowsOf(db, id)).toHaveLength(1)
  })

  test('nothing changed since the last version: nothing is written, however many times it is asked', async () => {
    const { harness, db, id, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'saved')
    await harness.settle()
    await ask(harness, id, manual(owner))
    for (let i = 0; i < 3; i++)
      expect(await ask(harness, id, early(viewer))).toEqual({ ok: true, unchanged: true, rev: SEED + 1 })
    expect((await rowsOf(db, id)).map((r) => r.trigger)).toEqual(['manual'])
  })

  test('changed since the last version: exactly one more automatic version, and the alarm adds nothing after it', async () => {
    const { harness, db, id, owner, viewer, storage } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'v1')
    await harness.settle()
    await ask(harness, id, manual(owner))
    a.text.insert(2, ' and more')
    await harness.settle()
    expect(await ask(harness, id, early(viewer))).toMatchObject({ ok: true, versionNo: 2 })
    expect(await ask(harness, id, early(viewer))).toMatchObject({ ok: true, unchanged: true })
    harness.control.now = NOW + SNAPSHOT_IDLE_MS
    await harness.alarm()
    const rows = await rowsOf(db, id)
    expect(rows.map((r) => r.trigger)).toEqual(['manual', 'auto'])
    expect(rows[1]).toMatchObject(SYSTEM_ACTOR)
    expect(await textOf(storage, rows[1].storageKey)).toBe('v1 and more')
  })

  test('onlyIfChanged must be exactly true, and a restore cannot carry it; such requests write nothing', async () => {
    const { harness, db, id, owner } = await setup()
    expect(await ask(harness, id, { ...restoreTo(owner, 1), onlyIfChanged: true })).toMatchObject({
      ok: false,
      reason: 'bad_request',
    })
    expect(await ask(harness, id, { ...manual(owner), onlyIfChanged: false })).toMatchObject({
      ok: false,
      reason: 'bad_request',
    })
    expect(await rowsOf(db, id)).toHaveLength(0)
  })
})

describe('fix L: a room with nothing stored starts from the current version (a copy opens with content)', () => {
  /** 元に版1を作り、その中身を指す版1を持つ文書を作る（部屋の保存は作らない）。`copy` で複製の印を付ける。 */
  async function withStartingVersion(o: {
    copy: boolean
    corrupt?: boolean
    sourcePurged?: boolean
    startedBefore?: boolean
    missing?: boolean
    env?: Partial<Bindings>
  }) {
    const t = await setup()
    const a = await t.harness.connect(t.owner)
    a.text.insert(0, 'copy me')
    await t.harness.settle()
    expect(await ask(t.harness, t.id, manual(t.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const [source] = await rowsOf(t.db, t.id)
    const target = await seedArtifact(t.db, { orgId: t.orgId, ownerId: t.owner, kind: 'doc' })
    await t.db.insert(versions).values({
      ...source,
      artifactId: target,
      versionNo: 1,
      rev: 0,
      ...(o.corrupt ? { contentHash: 'f'.repeat(64) } : {}),
      ...(o.missing ? { storageKey: 'sha256/missing' } : {}),
    })
    await t.db
      .update(artifacts)
      .set({
        currentVersion: 1,
        ...(o.copy ? { copiedFromArtifactId: o.sourcePurged ? null : t.id, copiedFromVersion: 1 } : {}),
      })
      .where(eq(artifacts.id, target))
    if (o.startedBefore) {
      // 前に1度、この写しの部屋が版から始めた（D1 の印）。その後、部屋の保存が消えた。
      await t.db.insert(auditLog).values({
        id: crypto.randomUUID(),
        orgId: t.orgId,
        ...SYSTEM_ACTOR,
        action: 'room.started_from_version',
        targetType: 'artifact',
        targetId: target,
        artifactId: target,
        detail: { versionNo: 1, freshCopy: true },
        createdAt: NOW - 1000,
      })
    }
    const room = makeRoomHarness(Room, { artifactId: target, db: t.db, env: o.env })
    room.control.now = NOW
    const audits = async (action: string) =>
      (await t.db.select().from(auditLog).where(eq(auditLog.targetId, target))).filter((r) => r.action === action)
    const damaged = () => audits('room.damaged')
    return { ...t, target, room, damaged, audits }
  }

  test('① a fresh copy opens with the copied text; no damage notice; the alarm does not save it again', async () => {
    const { owner, db, target, room, damaged } = await withStartingVersion({ copy: true })
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('copy me')
    expect(await damaged()).toEqual([])
    room.control.now = NOW + SNAPSHOT_IDLE_MS
    await room.alarm()
    expect(await rowsOf(db, target)).toHaveLength(1)
  })

  test('② a version whose content does not match its hash keeps the room closed (it never opens empty)', async () => {
    const { owner, room } = await withStartingVersion({ copy: true, corrupt: true })
    await expect(room.connect(owner)).rejects.toThrow(/503/)
  })

  test('③ a document that is not a fresh copy, with its room storage gone, starts from its version and raises the damage notice', async () => {
    const { owner, room, damaged } = await withStartingVersion({ copy: false })
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('copy me')
    const rows = await damaged()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actorVia: 'system', detail: { startedFromVersion: 1, reason: 'storage_empty' } })
  })

  test('⑤ a fresh copy whose source was purged (copied_from_artifact_id is null) still opens without a notice', async () => {
    const { owner, room, damaged, audits } = await withStartingVersion({ copy: true, sourcePurged: true })
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('copy me')
    expect(await damaged()).toEqual([])
    expect(await audits('room.started_from_version')).toHaveLength(1)
  })

  test('⑥ a copy whose room started before (the D1 mark) and lost its storage is not fresh: it starts with the notice', async () => {
    const { owner, room, damaged } = await withStartingVersion({ copy: true, startedBefore: true })
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('copy me')
    expect(await damaged()).toHaveLength(1)
  })

  test('⑦ a version whose content is missing in R2 keeps the room closed', async () => {
    const { owner, room } = await withStartingVersion({ copy: true, missing: true })
    await expect(room.connect(owner)).rejects.toThrow(/503/)
  })

  test('⑧ while writes are frozen, the room does not read the version (it opens empty and writes nothing)', async () => {
    const { owner, room, audits } = await withStartingVersion({ copy: true, env: { WRITE_FREEZE: '1' } })
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('')
    expect(await audits('room.started_from_version')).toEqual([])
  })

  test('⑨ if the notice cannot be written, the room still opens with the content; the notice is sent once on the next wake', async () => {
    const { owner, room, damaged } = await withStartingVersion({ copy: false })
    room.control.failReport = 1
    const b = await room.connect(owner)
    await room.settle()
    expect(b.text.toString()).toBe('copy me')
    expect(await damaged()).toEqual([])
    await room.close(b)
    room.wake()
    const c = await room.connect(owner)
    await room.settle()
    expect(c.text.toString()).toBe('copy me')
    expect(await damaged()).toHaveLength(1)
    await room.close(c)
    room.wake()
    await room.connect(owner)
    await room.settle()
    expect(await damaged()).toHaveLength(1)
  })

  test('④ a new document without a version still starts empty, with no notice', async () => {
    const { harness, owner, db, id } = await setup()
    const a = await harness.connect(owner)
    await harness.settle()
    expect(a.text.toString()).toBe('')
    expect(
      (await db.select().from(auditLog).where(eq(auditLog.targetId, id))).filter((r) => r.action === 'room.damaged'),
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------
// T2a-7: 版の添付の行（版の中身が指す画像を、その文書の下書きの行から写す）
// ---------------------------------------------------------------------------------------------

describe('T2a-7: the version attachment statement', () => {
  async function prepared(deletedAt: number | null) {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const other = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    const hashA = await sha256HexOfBytes(new TextEncoder().encode('image A'))
    const hashB = await sha256HexOfBytes(new TextEncoder().encode('image B'))
    await seedAttachment(db, { artifactId: cast.doc, versionNo: null, contentHash: hashA, createdBy: cast.editor })
    await seedAttachment(db, { artifactId: cast.doc, versionNo: null, contentHash: hashB })
    // ほかの文書の下書き（同じ中身ではない。中身が指しても、写さない）。
    const hashC = await sha256HexOfBytes(new TextEncoder().encode('image C'))
    await seedAttachment(db, { artifactId: other, versionNo: null, contentHash: hashC })
    const versionNo = await seedVersion(db, { artifactId: cast.doc })
    if (deletedAt !== null) {
      await db.update(artifacts).set({ deletedAt, deletedBy: cast.owner }).where(eq(artifacts.id, cast.doc))
    }
    const rows = () =>
      db
        .select({ hash: attachments.contentHash, createdBy: attachments.createdBy, createdAt: attachments.createdAt })
        .from(attachments)
        .where(and(eq(attachments.artifactId, cast.doc), eq(attachments.versionNo, versionNo)))
    return { db, cast, versionNo, hashA, hashB, hashC, rows }
  }

  test('copies only the drafts of this document that the content points at, with the uploader kept', async () => {
    const t = await prepared(null)
    await batchAll(t.db, [
      versionAttachmentsStatement(t.db, t.cast.doc, t.versionNo, [t.hashA.slice(0, 32), t.hashC.slice(0, 32)], NOW),
    ])
    expect(await t.rows()).toEqual([{ hash: t.hashA, createdBy: t.cast.editor, createdAt: NOW }])
  })

  for (const [name, deletedAt] of [
    ['in the trash', NOW - 1],
    ['being purged', PURGE_CLAIMED],
  ] as const) {
    test(`adds nothing to a document ${name} (the guard is inside the statement)`, async () => {
      const t = await prepared(deletedAt)
      await batchAll(t.db, [
        versionAttachmentsStatement(t.db, t.cast.doc, t.versionNo, [t.hashA.slice(0, 32), t.hashB.slice(0, 32)], NOW),
      ])
      expect(await t.rows()).toEqual([])
    })
  }

  test('one JSON value for the IDs: 500 IDs do not hit the bound value cap', async () => {
    const t = await prepared(null)
    const many = Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(32, '0'))
    await batchAll(t.db, [
      versionAttachmentsStatement(t.db, t.cast.doc, t.versionNo, [...many, t.hashB.slice(0, 32)], NOW),
    ])
    expect((await t.rows()).map((r) => r.hash)).toEqual([t.hashB])
  })

  test('attachmentRefsIn finds images in every tab and inside lists, quotes and tables, once each, and skips other IDs', () => {
    const doc = new Y.Doc()
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const first = addTab(doc, 'one')
    const second = addTab(doc, 'two')
    docModel.insert(
      tabBody(doc, first),
      0,
      assignIds(parseMarkdown(`![x](attachment:${a})\n\n> ![y](attachment:${b})\n\n- item\n\n  ![z](attachment:${a})`)),
    )
    docModel.insert(tabBody(doc, second), 0, assignIds(parseMarkdown(`![w](attachment:${b})`)))
    expect(attachmentRefsIn(doc).sort()).toEqual([a, b])
    // UUID の形の ID は、この経路では作らないので、版の行を探さない。
    const uuidDoc = new Y.Doc()
    const t = addTab(uuidDoc, 'x')
    docModel.insert(
      tabBody(uuidDoc, t),
      0,
      assignIds(parseMarkdown('![u](attachment:01234567-89ab-cdef-0123-456789abcdef)')),
    )
    expect(attachmentRefsIn(uuidDoc)).toEqual([])
    // 段1の素の文字の文書には、画像は無い。
    const plain = new Y.Doc()
    plain.getText(DOC_TEXT_FIELD).insert(0, '![x](attachment:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)')
    expect(attachmentRefsIn(plain)).toEqual([])
  })

  test('TD-2: attachmentRefsIn (the version rows and the room `images`) also finds file blocks, in every tab and nested', () => {
    const doc = new Y.Doc()
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const c = 'c'.repeat(32)
    const first = addTab(doc, 'one')
    const second = addTab(doc, 'two')
    docModel.insert(
      tabBody(doc, first),
      0,
      assignIds(parseMarkdown(`[x.pdf](attachment:${a})\n\n> [y.mp4](attachment:${b})\n\n![i](attachment:${c})`)),
    )
    docModel.insert(tabBody(doc, second), 0, assignIds(parseMarkdown(`- item\n\n  [z](attachment:${a})`)))
    expect(attachmentRefsIn(doc).sort()).toEqual([a, b, c])
    expect(versionImageRefs({ kind: 'doc', doc }).sort()).toEqual([a, b, c])
    // 文の中のファイル（名前の文字になる）は、何も指さない。
    const inline = new Y.Doc()
    docModel.insert(tabBody(inline, addTab(inline, 'x')), 0, assignIds(parseMarkdown(`see [x](attachment:${a})`)))
    expect(attachmentRefsIn(inline)).toEqual([])
  })
})
