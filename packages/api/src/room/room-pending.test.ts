// TC-10: 部屋の「当たらない待ち」（Yjs が待たせている分）の中身の大きさの上限（SPEC v08 2f F7）。
// 部屋の芯の道（形に依らない）なので、段1の素の文字で見る（room-client-ids.test.ts と同じ）。版は snapshot.test.ts と同じ偽の R2。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { seedCast } from '../db/seed'
import { makeDb, makeR2 } from '../test/harness'
import {
  EMPTY_V1,
  MAX_PENDING_BYTES_PER_ROOM,
  MAX_PENDING_BYTES_PER_USER,
  PENDING_TOO_LARGE,
  checkPendingGrowth,
  encodeWithoutPending,
  pendingBytes,
  pendingBytesOf,
  pendingClients,
  pendingRefs,
} from './pending'
import type { RoomTuning } from './room'
import { type SnapshotBucket, type SnapshotResult, revertUpdate, snapshotIo } from './snapshot'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const CORE_FORM = { docRulesTarget: DOC_RULES.plainText } as const
const NOW = 1_800_000_000_000
const KIB = 1024
const realIo = { ...snapshotIo }
const rooms: RoomHarness[] = []
const docs: Y.Doc[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
  for (const doc of docs.splice(0)) doc.destroy()
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: { ...CORE_FORM, ...tuning } })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, r2, harness }
}

/**
 * 番号 `client` の、当たらない待ちになる項目を1つ書く: 通し番号 `clock` に `size` 字。左の隣は同じ番号の `clock - 1`
 * （まだ無い）。`clock` が 0 なら、本文の頭に入る（待ちを解く項目）。
 */
function piece(client: number, clock: number, size: number, fill = 'p'): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 1) // 番号の数
  encoding.writeVarUint(e, 1) // 構造の数
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock)
  if (clock === 0) {
    encoding.writeUint8(e, 4) // 文字。親は名前の付いた型
    encoding.writeVarUint(e, 1)
    encoding.writeVarString(e, 'body')
  } else {
    encoding.writeUint8(e, 0x80 | 4) // 文字。左の隣あり
    encoding.writeVarUint(e, client)
    encoding.writeVarUint(e, clock - 1)
  }
  encoding.writeVarString(e, fill.repeat(size))
  encoding.writeVarUint(e, 0) // 消す印 0
  return encoding.toUint8Array(e)
}

/** 番号 `client` に、`size` 字の待ちを `n` 個続けて積む更新の列（最初の通し番号は 1。0 が届くまで当たらない）。 */
function pieces(client: number, n: number, size: number): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let i = 0; i < n; i++) out.push(piece(client, 1 + i * size, size))
  return out
}

const detail = (c: FakeClient) => c.rejections().map((r) => r.detail)
const look = (h: RoomHarness) => h.room.look()

async function takeVersion(harness: RoomHarness, id: string, userId: string): Promise<SnapshotResult> {
  const res = await harness.room.fetch(
    new Request(`http://room${ROOM_PATH.snapshot}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify({ trigger: 'manual', actor: actorOf({ userId, via: 'session', loginProvider: 'access' }) }),
    }),
  )
  await harness.settle()
  expect(res.status).toBe(200)
  return (await res.json()) as SnapshotResult
}

describe('待ちの大きさを数える（pending.ts）', () => {
  test('部屋の合計と、番号の持ち主ごとの合計。待ちを外した写しには、待ちが入らない', () => {
    const doc = new Y.Doc()
    docs.push(doc)
    Y.applyUpdate(doc, piece(100, 0, 3, 'a'))
    expect(pendingBytes(pendingRefs(doc))).toBe(0)
    for (const u of pieces(200, 2, 10 * KIB)) Y.applyUpdate(doc, u)
    for (const u of pieces(300, 1, 30 * KIB)) Y.applyUpdate(doc, u)
    const refs = pendingRefs(doc)
    expect(pendingClients(refs).sort()).toEqual([200, 300])
    const total = pendingBytes(refs)
    const a = pendingBytesOf(refs, (c) => c === 200)
    const b = pendingBytesOf(refs, (c) => c === 300)
    // 中身（1字1バイト）と、項目ごとの頭の少し。
    expect(a).toBeGreaterThanOrEqual(20 * KIB)
    expect(a).toBeLessThan(20 * KIB + 64)
    expect(b).toBeGreaterThanOrEqual(30 * KIB)
    expect(b).toBeLessThan(30 * KIB + 64)
    expect(Math.abs(total - (a + b))).toBeLessThan(16)
    expect(pendingBytesOf(refs, () => false)).toBe(0)
    // 版の写し: 待ちを入れない。文書の待ちは、そのまま残る。
    const full = Y.encodeStateAsUpdate(doc)
    const without = encodeWithoutPending(doc)
    expect(full.byteLength).toBeGreaterThan(50 * KIB)
    expect(without.byteLength).toBeLessThan(64)
    expect(pendingBytes(pendingRefs(doc))).toBe(total)
    const copy = new Y.Doc()
    docs.push(copy)
    Y.applyUpdate(copy, without)
    expect(copy.getText('body').toString()).toBe('aaa')
    expect(copy.store.pendingStructs).toBeNull()
  })

  test('消す印の待ちも数える（持ち主ごと）', () => {
    const doc = new Y.Doc()
    docs.push(doc)
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, 0) // 構造 0
    encoding.writeVarUint(e, 1) // 消す印の番号 1
    encoding.writeVarUint(e, 400)
    encoding.writeVarUint(e, 1000)
    for (let i = 0; i < 1000; i++) {
      encoding.writeVarUint(e, 10 + i * 3)
      encoding.writeVarUint(e, 1)
    }
    Y.applyUpdate(doc, encoding.toUint8Array(e))
    const refs = pendingRefs(doc)
    expect(refs.ds).not.toBeNull()
    expect(pendingBytesOf(refs, (c) => c === 400)).toBeGreaterThan(2500)
    expect(pendingBytesOf(refs, (c) => c === 401)).toBe(0)
    expect(Math.abs(pendingBytes(refs) - pendingBytesOf(refs, (c) => c === 400))).toBeLessThan(16)
  })

  test('待ちが変わらない・減る更新は、上限の上でも断らない。増えて越えたら断る', () => {
    const doc = new Y.Doc()
    docs.push(doc)
    for (const u of pieces(200, 2, 10 * KIB)) Y.applyUpdate(doc, u)
    const limits = { perUser: 5 * KIB, perRoom: 1000 * KIB }
    const mine = (c: number) => c === 200
    const before = pendingRefs(doc)
    // 変わらない（ふつうの打鍵: ほかの番号の当たる項目）。
    Y.applyUpdate(doc, piece(500, 0, 3))
    expect(checkPendingGrowth(before, pendingRefs(doc), mine, limits)).toBeNull()
    // 増える。
    const grown = pendingRefs(doc)
    Y.applyUpdate(doc, piece(200, 1 + 20 * KIB, 10))
    expect(checkPendingGrowth(grown, pendingRefs(doc), mine, limits)).toBe(PENDING_TOO_LARGE)
    // 部屋の合計だけで越える。
    expect(checkPendingGrowth(grown, pendingRefs(doc), () => false, { perUser: 1, perRoom: 5 * KIB })).toBe(
      PENDING_TOO_LARGE,
    )
    // 減る（待ちが解ける）。
    const high = pendingRefs(doc)
    Y.applyUpdate(doc, piece(200, 0, 1))
    expect(pendingBytes(pendingRefs(doc))).toBe(0)
    expect(checkPendingGrowth(high, pendingRefs(doc), mine, limits)).toBeNull()
  })
})

describe('版から戻す更新に、待ちを入れない', () => {
  test('前の形の版（待ちが入った写し）から戻しても、待ちは戻らない', () => {
    const old = new Y.Doc()
    docs.push(old)
    Y.applyUpdate(old, piece(100, 0, 3, 'o'))
    for (const u of pieces(200, 1, 50 * KIB)) Y.applyUpdate(old, u)
    const oldBytes = Y.encodeStateAsUpdate(old) // TC-10 の前の版の写しは、待ちを持つ
    const current = new Y.Doc()
    docs.push(current)
    Y.applyUpdate(current, piece(100, 0, 3, 'o'))
    current.getText('body').insert(3, 'new')
    const update = revertUpdate(current, oldBytes)
    expect(update).not.toBeNull()
    expect(update!.byteLength).toBeLessThan(1024)
    Y.applyUpdate(current, update!)
    expect(current.getText('body').toString()).toBe('ooo')
    expect(current.store.pendingStructs).toBeNull()
  })
})

describe('部屋の待ちの上限（TC-10）', () => {
  test('待ちだけを送り続けても、1人の待ちは上限の内。部屋の保存と版も上限の内。立て直しの後も効く', async () => {
    const { harness, owner, editor, viewer, doc: id, r2 } = await setup()
    const seed = await harness.connect(owner)
    seed.text.insert(0, 'a')
    await harness.settle()
    // 100 KiB ずつの待ちを、番号を替えながら送り続ける（断られたら、つなぎ直して続ける）。
    let attacker = await harness.connect(editor)
    let refused = 0
    for (let round = 0; round < 12; round++) {
      const client = 70_000 + (round % 3)
      attacker.sendUpdate(piece(client, 1 + Math.floor(round / 3) * 100 * KIB, 100 * KIB))
      await harness.settle()
      if (attacker.rejections().length > 0) {
        expect(detail(attacker)).toEqual([PENDING_TOO_LARGE])
        refused++
        attacker = await harness.connect(editor)
      }
      const state = await look(harness)
      expect(state.pendingBytes).toBeLessThanOrEqual(MAX_PENDING_BYTES_PER_USER)
    }
    // 2つ（200 KiB）までは通り、残りは断られる。
    expect(refused).toBe(10)
    const state = await look(harness)
    expect(state.pendingBytes).toBeGreaterThan(200 * KIB)
    expect(state.store.updateBytes + state.store.snapshotBytes).toBeLessThan(MAX_PENDING_BYTES_PER_USER + 16 * KIB)
    // 版の写しには、待ちが入らない。
    const version = await takeVersion(harness, id, owner)
    expect(version.ok).toBe(true)
    const objects = [...r2.store.keys()].filter((k) => k.startsWith('sha256/'))
    expect(objects.length).toBe(1)
    const object = await r2.get(objects[0]!)
    if (!object || !('arrayBuffer' in object)) throw new Error('missing version object')
    const sizes = [(await object.arrayBuffer()).byteLength]
    expect(sizes[0]).toBeLessThan(1024)
    // ほかの人のふつうの打鍵は、待ちが上限にあっても通る。
    seed.text.insert(1, 'b')
    await harness.settle()
    expect(seed.rejections()).toEqual([])
    expect(await harness.readText(viewer)).toBe('ab')
    // 立て直し（休眠から起きる）の後も、待ちは保存から戻り、上限も効く。
    harness.wake()
    const after = await harness.connect(editor)
    expect((await look(harness)).pendingBytes).toBe(state.pendingBytes)
    after.sendUpdate(piece(70_009, 1, 100 * KIB))
    await harness.settle()
    expect(detail(after)).toEqual([PENDING_TOO_LARGE])
  })

  test('部屋の合計の上限: 2人目の待ちで越えたら断る。待ちを解く更新と、ふつうの打鍵は通る', async () => {
    const { harness, owner, editor, viewer } = await setup({
      maxPendingBytesPerUser: 64 * KIB,
      maxPendingBytesPerRoom: 100 * KIB,
    })
    const a = await harness.connect(owner)
    a.text.insert(0, 'x')
    await harness.settle()
    const mine = 80_001
    a.sendUpdate(piece(mine, 1, 60 * KIB, 'm'))
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const b = await harness.connect(editor)
    b.sendUpdate(piece(80_002, 1, 60 * KIB))
    await harness.settle()
    expect(detail(b)).toEqual([PENDING_TOO_LARGE])
    expect((await look(harness)).pendingBytes).toBeLessThanOrEqual(100 * KIB)
    // 断られた人も、つなぎ直せば、ふつうに打てる。
    const b2 = await harness.connect(editor)
    b2.text.insert(0, 'y')
    await harness.settle()
    expect(b2.rejections()).toEqual([])
    // 待ちを解く（先の項目が届く）更新は通り、待っていた中身が当たる。
    const a2 = await harness.connect(owner)
    a2.sendUpdate(piece(mine, 0, 1, 'M'))
    await harness.settle()
    expect(a2.rejections()).toEqual([])
    expect((await look(harness)).pendingBytes).toBe(0)
    const text = await harness.readText(viewer)
    expect(text.length).toBe(2 + 1 + 60 * KIB)
    expect(text).toContain(`M${'m'.repeat(10)}`)
  })

  // ふつうの使い方で、待ちが一番大きくなる形: 1人の大きな貼り付けが続けて3回、逆の順で部屋に届く（先の2通は、前の分を待つ）。
  test('80 KiB の貼り付け3回が逆の順で届いても、既定の上限に当たらない（待ちの最大を測る）', async () => {
    const { harness, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'a')
    await harness.settle()
    const local = new Y.Doc()
    docs.push(local)
    Y.applyUpdate(local, Y.encodeStateAsUpdate(a.doc))
    local.clientID = a.doc.clientID
    const updates: Uint8Array[] = []
    for (let i = 0; i < 3; i++) {
      const sv = Y.encodeStateVector(local)
      local.getText('body').insert(local.getText('body').length, String(i).repeat(80 * KIB))
      updates.push(Y.encodeStateAsUpdate(local, sv))
    }
    harness.control.maxPendingBytes = 0
    for (const u of updates.reverse()) a.sendUpdate(u)
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect((await harness.readText(viewer)).length).toBe(1 + 3 * 80 * KIB)
    const peak = harness.control.maxPendingBytes
    console.log(JSON.stringify({ case: 'paste 3 x 80 KiB reversed', peakPendingBytes: peak }))
    expect(peak).toBeGreaterThanOrEqual(160 * KIB)
    expect(peak).toBeLessThan(MAX_PENDING_BYTES_PER_USER)
  })

  test('既定の数', () => {
    expect(EMPTY_V1).toBe(Y.encodeStateAsUpdate(new Y.Doc()).byteLength)
    expect(MAX_PENDING_BYTES_PER_USER).toBe(256 * KIB)
    expect(MAX_PENDING_BYTES_PER_ROOM).toBe(1024 * KIB)
  })
})
