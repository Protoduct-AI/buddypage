// TY-1（SPEC_room_writes_v02 6章）: 部屋は、hello で画面にまとめる間（`sendWindowMs`）を言い、画面の「まとめて送る」の名乗り
// （S9）を接続の状態に持つ。部屋の受け方（届いた1通をその場で1つの取引で保存する）は変えない。
import { afterEach, expect, mock, test } from 'bun:test'
import { seedArtifact, seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const room of rooms.splice(0)) {
    for (const client of room.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

async function setup(tuning: { sendWindowMs?: number } = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, harness }
}

const stateOf = (client: FakeClient) =>
  (WebSocket.prototype.deserializeAttachment.call(client.ws) as { __user: { batches?: boolean } }).__user

test('the hello says the send window (500 ms by default), and the room can change it without a new screen', async () => {
  const s = await setup()
  const a = await s.harness.connect(s.editor)
  expect(a.hello()).toMatchObject({ type: 'hello', sendWindowMs: 500 })
  const off = await setup({ sendWindowMs: 0 })
  expect((await off.harness.connect(off.editor)).hello()).toMatchObject({ type: 'hello', sendWindowMs: 0 })
})

test('S9: a screen that says it batches is kept as such on its connection; one that does not is not', async () => {
  const s = await setup()
  const batching = await s.harness.connect(s.editor, { headers: { [ROOM_HEADER.batches]: '1' } })
  const plain = await s.harness.connect(s.owner)
  expect(stateOf(batching).batches).toBe(true)
  expect(stateOf(plain).batches).toBe(false)
})

test('a sheet room says 0 (each Enter goes at once; batching would not save rows there)', async () => {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet' })
  const harness = makeRoomHarness(Room, { artifactId: id, db })
  harness.control.now = NOW
  rooms.push(harness)
  const hello = (await harness.connect(cast.owner, { kind: 'sheet' })).hello()
  expect(hello).toMatchObject({ type: 'hello', kind: 'sheet', sendWindowMs: 0 })
})
