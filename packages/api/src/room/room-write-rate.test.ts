// TY-2（SPEC_room_writes_v02 9.1・10章）: 人の更新の、利用者ごとの回数の上限。
// - まとめると名乗った接続（部屋の W > 0）は 10 秒に 60 通、そのほか（シートの部屋、名乗らない画面）は 300 通。
// - `rate` を知る接続（券の r:1）は、越えた分を `rate` と待つ時間で断る（切らない）。知らない接続は、手元を捨てずに
//   間を空けてつなぎ直すコード（4503）で閉じる（TY-1 の画面は、まとめると名乗るが `rate` を読み捨てる）。
import { CLOSE_CODES, DOC_RULES, RATE_CLOSE_CODE } from '@app/shared'
import { addSheet, readBookView, setInput } from '@app/sheet'
import { afterEach, expect, mock, test } from 'bun:test'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { makeDb } from '../test/harness'
import { actorOf } from '../db/actor'
import type { RoomTuning } from './room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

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

/** テストの上限（既定の 60・300 は、1つのテストで確かめる）。 */
const SMALL = { windowMs: 10_000, batched: 5, single: 12 }

async function setup(o: { kind?: 'doc' | 'sheet'; tuning?: Partial<RoomTuning> } = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const kind = o.kind ?? 'doc'
  let id = cast.doc
  if (kind === 'sheet') {
    id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet' })
    await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  }
  const harness = makeRoomHarness(Room, {
    artifactId: id,
    db,
    tuning: { writeRate: SMALL, ...(kind === 'doc' ? { docRulesTarget: DOC_RULES.editor } : {}), ...o.tuning },
  })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, id, kind, harness }
}

type Screen = 'new' | 'ty1' | 'old'
const headersOf = (screen: Screen): Record<string, string> =>
  screen === 'new'
    ? { [ROOM_HEADER.batches]: '1', [ROOM_HEADER.knowsRate]: '1' }
    : screen === 'ty1'
      ? { [ROOM_HEADER.batches]: '1' }
      : {}

async function open(s: Awaited<ReturnType<typeof setup>>, user: string, screen: Screen): Promise<FakeClient> {
  const client = await s.harness.connect(user, { kind: s.kind, headers: headersOf(screen) })
  if (s.kind === 'sheet' && readBookView(client.doc).sheets.length === 0) {
    // 表を作る1通は、窓の外（10 秒前）に置く（数えるテストの通に混ぜない）。
    const now = s.harness.control.now
    s.harness.control.now = (now ?? NOW) - SMALL.windowMs
    addSheet(client.doc, 'Sheet1', 400, 3)
    await s.harness.settle()
    s.harness.control.now = now
  }
  return client
}

let mark = 0
/** 1通ずつ、n 通の本文の更新を送る（1通ごとに部屋に渡す）。 */
async function write(s: Awaited<ReturnType<typeof setup>>, client: FakeClient, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    mark++
    if (s.kind === 'sheet') {
      const sheet = readBookView(client.doc).sheets[0]!.id
      setInput(client.doc, sheet, mark % 400, 0, `<${mark}>`)
    } else {
      client.text.insert(client.text.length, `<${mark}>`)
    }
    await s.harness.settle()
  }
}

const rateRejections = (c: FakeClient) => c.rejections().filter((r) => r.reason === 'rate')
const byes = (c: FakeClient) => c.notices.filter((n) => n.type === 'bye')

test('a batching screen in a doc room: 5 (the batched tier) get in; the 6th is refused with rate and a wait, and it stays connected', async () => {
  const s = await setup()
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.batched)
  expect(a.rejections()).toEqual([])
  s.harness.control.now = NOW + 1_000
  await write(s, a, 1)
  expect(rateRejections(a)).toEqual([{ type: 'write-rejected', reason: 'rate', retryAfterMs: 9_000 }])
  expect(a.open).toBe(true)
  // The refused write was not stored: a fresh reader sees only the first 5.
  const seen = (await s.harness.readText(s.owner)).match(/<\d+>/g) ?? []
  expect(seen).toHaveLength(SMALL.batched)
})

test('after the wait, the screen resends and everything gets in (nothing lost)', async () => {
  const s = await setup()
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.batched + 3) // 3 refused
  expect(rateRejections(a)).toHaveLength(3)
  s.harness.control.now = NOW + SMALL.windowMs
  // The screen resends what was not taken as one merged update (S8); here: the whole local state.
  const Y = await import('yjs')
  const reader = await open(s, s.owner, 'new')
  a.sendUpdate(Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(reader.doc)))
  await s.harness.settle()
  expect(a.rejections()).toHaveLength(3)
  const text = await s.harness.readText(s.owner)
  expect(text).toBe(a.text.toString())
})

test('an old screen (does not know rate) is closed with the keep-and-retry code and bye rate, not refused', async () => {
  const s = await setup()
  const warn = mock(() => {})
  const original = console.warn
  console.warn = warn
  try {
    const a = await open(s, s.editor, 'old')
    await write(s, a, SMALL.single) // not batching: the 300 tier (here 12)
    expect(a.open).toBe(true)
    await write(s, a, 1)
    expect(a.closeCode).toBe(RATE_CLOSE_CODE)
    expect(RATE_CLOSE_CODE).toBe(CLOSE_CODES.authzUnavailable)
    expect(byes(a)).toEqual([{ type: 'bye', reason: 'rate', code: RATE_CLOSE_CODE }])
    expect(rateRejections(a)).toEqual([])
    expect(warn).toHaveBeenCalled()
  } finally {
    console.warn = original
  }
})

test('a TY-1 screen (batches, but does not know rate) gets the batched tier and is closed, not refused', async () => {
  const s = await setup()
  const a = await open(s, s.editor, 'ty1')
  await write(s, a, SMALL.batched)
  expect(a.open).toBe(true)
  await write(s, a, 1)
  expect(a.closeCode).toBe(RATE_CLOSE_CODE)
  expect(rateRejections(a)).toEqual([])
})

for (const screen of ['old', 'ty1'] as const) {
  test(`a closed ${screen} screen keeps its edits, reconnects after the wait, sends the difference, and everything gets in`, async () => {
    const s = await setup()
    const warn = mock(() => {})
    const original = console.warn
    console.warn = warn
    try {
      const a = await open(s, s.editor, screen)
      await write(s, a, (screen === 'old' ? SMALL.single : SMALL.batched) + 2)
      expect(a.closeCode).toBe(RATE_CLOSE_CODE)
      // Closed before the room took the last writes: they live only on the screen.
      const before = (await s.harness.readText(s.owner)).match(/<\d+>/g) ?? []
      expect(before.length).toBeLessThan((a.text.toString().match(/<\d+>/g) ?? []).length)
      // The screen waits (keep-and-retry), reconnects as the same person, and sends what the room lacks.
      s.harness.control.now = NOW + SMALL.windowMs
      const Y = await import('yjs')
      const b = await open(s, s.editor, screen)
      b.sendUpdate(Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)))
      await s.harness.settle()
      expect(b.open).toBe(true)
      expect(b.rejections()).toEqual([])
      expect(await s.harness.readText(s.owner)).toBe(a.text.toString())
    } finally {
      console.warn = original
    }
  })
}

test('a sheet room uses the single tier even for a batching screen (W is 0 there)', async () => {
  const s = await setup({ kind: 'sheet' })
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.single)
  expect(a.rejections()).toEqual([])
  await write(s, a, 1)
  expect(rateRejections(a)).toHaveLength(1)
  expect(a.open).toBe(true)
})

test('a doc room with W = 0 also uses the single tier', async () => {
  const s = await setup({ tuning: { sendWindowMs: 0 } })
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.single)
  expect(a.rejections()).toEqual([])
  await write(s, a, 1)
  expect(rateRejections(a)).toHaveLength(1)
})

test('the count is per user: two tabs share it, reconnecting does not reset it, another person is apart', async () => {
  const s = await setup()
  const tab1 = await open(s, s.editor, 'new')
  const tab2 = await open(s, s.editor, 'new')
  await write(s, tab1, 3)
  await write(s, tab2, 2)
  await write(s, tab2, 1)
  expect(rateRejections(tab2)).toHaveLength(1)
  await s.harness.close(tab1)
  const again = await open(s, s.editor, 'new')
  await write(s, again, 1)
  expect(rateRejections(again)).toHaveLength(1)
  const other = await open(s, s.owner, 'new')
  await write(s, other, SMALL.batched)
  expect(other.rejections()).toEqual([])
})

test('updates that change nothing are neither counted nor refused', async () => {
  const s = await setup()
  const a = await open(s, s.editor, 'new')
  const Y = await import('yjs')
  for (let i = 0; i < 20; i++) {
    a.sendUpdate(Y.encodeStateAsUpdate(a.doc)) // already in the room
    await s.harness.settle()
  }
  expect(a.rejections()).toEqual([])
  await write(s, a, SMALL.batched)
  expect(a.rejections()).toEqual([])
  // At the limit, an update that changes nothing is still let through quietly.
  a.sendUpdate(Y.encodeStateAsUpdate(a.doc))
  await s.harness.settle()
  expect(a.rejections()).toEqual([])
})

test('agent writes are not counted', async () => {
  const s = await setup()
  const agent = {
    via: 'api_key',
    userId: s.editor,
    credentialId: 'key-a',
    scopes: ['artifacts:read', 'artifacts:write'],
  }
  const room = () => s.harness.room as unknown as { store: { rev: number } }
  for (let i = 0; i < 8; i++) {
    const res = await s.harness.state.event(
      () =>
        s.harness.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: s.id,
              [ROOM_HEADER.user]: s.editor,
              [ROOM_HEADER.kind]: 'doc',
            },
            body: JSON.stringify({
              base_version: room().store.rev,
              ops: [{ op: 'insert_after', after: null, markdown: `agent ${i}` }],
              actor: actorOf(agent as never),
            }),
          }),
        ),
      { reply: true },
    )
    await s.harness.settle()
    expect(res.status).toBe(200)
  }
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.batched)
  expect(a.rejections()).toEqual([])
})

test('the count lives only in memory: after the room wakes up, it starts from 0', async () => {
  const s = await setup()
  const a = await open(s, s.editor, 'new')
  await write(s, a, SMALL.batched)
  await s.harness.close(a)
  s.harness.wake()
  const b = await open(s, s.editor, 'new')
  await write(s, b, SMALL.batched)
  expect(b.rejections()).toEqual([])
})

test('the default numbers: 60 for a batching doc screen, 300 for a sheet', async () => {
  const doc = await setup({ tuning: { writeRate: { windowMs: 10_000, batched: 60, single: 300 } } })
  const a = await open(doc, doc.editor, 'new')
  await write(doc, a, 60)
  expect(a.rejections()).toEqual([])
  await write(doc, a, 1)
  expect(rateRejections(a)).toHaveLength(1)

  const sheet = await setup({ kind: 'sheet', tuning: { writeRate: { windowMs: 10_000, batched: 60, single: 300 } } })
  const b = await open(sheet, sheet.editor, 'new')
  await write(sheet, b, 300)
  expect(b.rejections()).toEqual([])
  await write(sheet, b, 1)
  expect(rateRejections(b)).toHaveLength(1)
}, 60_000)

test('random normal concurrent editing (3 people, batching, 2 per second each) never gets a refusal', async () => {
  const s = await setup({ tuning: { writeRate: { windowMs: 10_000, batched: 60, single: 300 } } })
  const people = [s.owner, s.editor, s.editor]
  const clients: FakeClient[] = []
  for (const p of people) clients.push(await open(s, p, 'new'))
  // A fixed seed keeps the run the same each time.
  let seed = 12345
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31
    return seed / 2 ** 31
  }
  // 60 s of editing; each tab sends at most once per W (500 ms), about half the time.
  for (let tick = 0; tick < 120; tick++) {
    s.harness.control.now = NOW + tick * 500
    for (const c of clients) {
      if (rnd() < 0.5) continue
      const at = Math.floor(rnd() * (c.text.length + 1))
      c.doc.transact(() => {
        c.text.insert(at, String.fromCharCode(97 + Math.floor(rnd() * 26)))
        if (c.text.length > 4 && rnd() < 0.3) c.text.delete(Math.floor(rnd() * (c.text.length - 1)), 1)
      })
    }
    await s.harness.settle()
  }
  for (const c of clients) {
    expect(c.rejections()).toEqual([])
    expect(c.open).toBe(true)
  }
  const texts = clients.map((c) => c.text.toString())
  expect(new Set(texts).size).toBe(1)
}, 60_000)
