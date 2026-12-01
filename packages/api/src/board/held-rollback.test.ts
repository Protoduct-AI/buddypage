// TF-1（SPEC v06 R17）: ボードの部屋の保留の打ち消しが、Yjs がまとめた項目の、範囲の外の（先に受けた）値を消さない。
// TL-2 のレビューの再現: 受けた e1（X:0）→ 保留の悪い値（X:2。左の隣 X:1 が無い）→ 間の e2（X:1）。X:0〜2 は1つの項目に
// まとまる。前は、打ち消しが項目を丸ごと消し、e1 と e2 が消した印なしで全員から消えていた。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { boardKv } from '@app/board'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { EVIL, anyItem, craft, el } from '../test/board'
import { seededRandom } from '../test/held-fuzz'
import { makeDb } from '../test/harness'
import { countLiveElements } from './check'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const h of rooms.splice(0)) {
    for (const c of h.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  }
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string) => harness.connect(user, { kind: 'board' })
  return { ...cast, harness, connect }
}

type Origin = { client: number; clock: number }

/** 利用者 `client` の、番号 `from` からの続いた値（1つずつの項目。最初の左の隣は `first`、次からは前の値）。 */
function chain(client: number, from: number, values: unknown[], first: Origin): Uint8Array {
  return craft(
    client,
    from,
    values.map((v, i) => anyItem([v], { origin: i === 0 ? first : { client, clock: from + i - 1 } })),
  )
}

/** 文書で、その利用者の生きた（消していない）番号。 */
function liveClocks(doc: Y.Doc, client: number): Set<number> {
  const out = new Set<number>()
  for (const s of doc.store.clients.get(client) ?? []) {
    if (s instanceof Y.Item && !s.deleted) for (let c = 0; c < s.length; c++) out.add(s.id.clock + c)
  }
  return out
}

/** 文書で、その利用者の、まとまった（2つ以上の値を持つ）生きた項目があるか。 */
const hasMerged = (doc: Y.Doc, client: number) =>
  (doc.store.clients.get(client) ?? []).some((s) => s instanceof Y.Item && !s.deleted && s.length > 1)

/** 部屋の配列の最後の項目（新しい値の左の隣にする）。 */
function lastOf(doc: Y.Doc): Origin {
  let last: Y.Item | null = null
  for (let n = doc.getArray('elements')._start; n !== null; n = n.right) last = n
  if (!last) throw new Error('empty')
  return { client: last.id.client, clock: last.id.clock + last.length - 1 }
}

describe('TF-1: the board room takes back only the held clocks', () => {
  test('the review case: accepted e1 → held bad value → e2 in between; e1 and e2 stay for everyone, only the bad value goes', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    boardKv(a.doc).set('e0', el('e0'))
    await harness.settle()
    const X = 4301
    const A = lastOf(harness.room.document)
    b.sendUpdate(chain(X, 0, [{ key: 'e1', val: el('e1') }], A)) // X:0 受ける
    await harness.settle()
    b.sendUpdate(chain(X, 2, [{ key: 'e9', val: EVIL.jsLink('e9') }], { client: X, clock: 1 })) // X:2 保留
    await harness.settle()
    expect((await harness.room.look()).holds).toHaveLength(1)
    b.sendUpdate(chain(X, 1, [{ key: 'e2', val: el('e2') }], { client: X, clock: 0 })) // X:1 受ける → X:2 が当たる
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toEqual([])
    // まとめの場面ができている（X:0〜2 が1つの項目にまとまり、打ち消しで X:2 だけが切り離された）。
    expect(liveClocks(harness.room.document, X)).toEqual(new Set([0, 1]))
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      const kv = boardKv(doc)
      expect(kv.has('e0')).toBe(true)
      expect(kv.has('e1')).toBe(true)
      expect(kv.has('e2')).toBe(true)
      expect(kv.has('e9')).toBe(false)
    }
  })

  test('held values merged into one item with an accepted one: the bad value goes and the good held value next to it stays', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    boardKv(a.doc).set('e0', el('e0'))
    await harness.settle()
    const X = 4302
    const A = lastOf(harness.room.document)
    b.sendUpdate(chain(X, 0, [{ key: 'e1', val: el('e1') }], A))
    await harness.settle()
    // X:2〜4: 正しい・悪い・正しい（1つの更新。左の隣 X:1 が無いので保留）
    b.sendUpdate(
      chain(
        X,
        2,
        [
          { key: 'e3', val: el('e3') },
          { key: 'e9', val: EVIL.dataLink('e9') },
          { key: 'e4', val: el('e4') },
        ],
        { client: X, clock: 1 },
      ),
    )
    await harness.settle()
    b.sendUpdate(chain(X, 1, [{ key: 'e2', val: el('e2') }], { client: X, clock: 0 }))
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(liveClocks(harness.room.document, X)).toEqual(new Set([0, 1, 2, 4]))
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(['e0', 'e1', 'e2', 'e3', 'e4'].every((k) => boardKv(doc).has(k))).toBe(true)
      expect(boardKv(doc).has('e9')).toBe(false)
    }
  })

  test('(3) element limit: held values merged with accepted ones are counted and taken back; the accepted ones stay', async () => {
    const { harness, owner, editor, connect } = await setup({ maxBoardElements: 3 })
    const a = await connect(owner)
    const b = await connect(editor)
    boardKv(a.doc).set('e0', el('e0'))
    await harness.settle()
    const X = 4303
    const A = lastOf(harness.room.document)
    b.sendUpdate(chain(X, 0, [{ key: 'e1', val: el('e1') }], A)) // 2つめ
    await harness.settle()
    // X:2〜3: 新しい2つ（保留。数えずに入る）
    b.sendUpdate(
      chain(
        X,
        2,
        [
          { key: 'e3', val: el('e3') },
          { key: 'e4', val: el('e4') },
        ],
        { client: X, clock: 1 },
      ),
    )
    await harness.settle()
    // X:1: e1 を直す（生きた要素を増やさないので、当てる前に数えない）→ X:2〜3 が当たり、数が上限を越える
    b.sendUpdate(chain(X, 1, [{ key: 'e1', val: { ...el('e1'), version: 2 } }], { client: X, clock: 0 }))
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toEqual([])
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(countLiveElements(doc)).toBe(2)
      expect(['e0', 'e1'].every((k) => boardKv(doc).has(k))).toBe(true)
      expect((boardKv(doc).get('e1') as { version: number }).version).toBe(2)
      expect(boardKv(doc).has('e3') || boardKv(doc).has('e4')).toBe(false)
    }
  })
})

describe('TF-1 random: accept, hold and take-back mixed at random never remove an accepted item nobody deleted', () => {
  const SEEDS = 60
  test(`board: ${SEEDS} seeds`, async () => {
    let merged = 0
    let takenBack = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rand = seededRandom(seed)
      const limit = rand() < 0.3 ? 4 + Math.floor(rand() * 4) : undefined
      const { harness, owner, editor, connect } = await setup(limit ? { maxBoardElements: limit } : {})
      const a = await connect(owner)
      const b = await connect(editor)
      boardKv(a.doc).set('p0', el('p0'))
      await harness.settle()
      const X = 7000 + seed
      const A = lastOf(harness.room.document)
      // X の値: 番号ごとに、正しいか悪いか。
      const n = 6 + Math.floor(rand() * 8)
      const bad = new Set<number>()
      const values = Array.from({ length: n }, (_, i) => {
        if (rand() < 0.3) {
          bad.add(i)
          return { key: `x${i}`, val: EVIL.jsLink(`x${i}`) }
        }
        return { key: `x${i}`, val: el(`x${i}`) }
      })
      // 続いた番号の塊（1〜3）に分けて、でたらめな順で送る。
      const chunks: { from: number; to: number }[] = []
      for (let i = 0; i < n; ) {
        const len = Math.min(n - i, 1 + Math.floor(rand() * 3))
        chunks.push({ from: i, to: i + len - 1 })
        i += len
      }
      for (let i = chunks.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1))
        ;[chunks[i], chunks[j]] = [chunks[j]!, chunks[i]!]
      }
      /** 一度でも部屋で生きて見えた、X の正しい番号と、a の番号。 */
      const seenX = new Set<number>()
      const seenA = new Set<number>()
      let p = 1
      for (const c of chunks) {
        const first = c.from === 0 ? A : { client: X, clock: c.from - 1 }
        b.sendUpdate(chain(X, c.from, values.slice(c.from, c.to + 1), first))
        await harness.settle()
        // ときどき、ほかの人がふつうに書く（受けて見える）。
        if (rand() < 0.4) {
          boardKv(a.doc).set(`p${p}`, el(`p${p}`))
          p++
          await harness.settle()
        }
        const room = harness.room.document
        if (hasMerged(room, X)) merged++
        const liveX = liveClocks(room, X)
        for (const k of seenX) expect({ seed, clock: k, live: liveX.has(k) }).toEqual({ seed, clock: k, live: true })
        for (const k of liveX) if (!bad.has(k)) seenX.add(k)
        const liveA = liveClocks(room, a.doc.clientID)
        for (const k of seenA) expect(liveA.has(k)).toBe(true)
        for (const k of liveA) seenA.add(k)
        // 悪い値は、部屋にも、ほかの人の画面にも、生きて残らない。
        for (const doc of [room, a.doc]) for (const k of bad) expect(boardKv(doc).has(`x${k}`)).toBe(false)
      }
      // 上限: 数えずに入った分は、打ち消しで上限に戻る（上限より前に受けた分は残る）。
      if (limit !== undefined) expect(countLiveElements(harness.room.document)).toBeLessThanOrEqual(limit)
      takenBack += [...bad].filter((k) => liveClocks(harness.room.document, X).has(k) === false).length
      // 全員の画面が部屋と同じ（X の分。a の画面は、上限で断られた自分の書き込みを持つことがある）。
      expect([...liveClocks(a.doc, X)].sort()).toEqual([...liveClocks(harness.room.document, X)].sort())
    }
    // まとめの場面が実際に起きている（試験が空回りしていない）。
    expect(merged).toBeGreaterThan(SEEDS / 4)
    expect(takenBack).toBeGreaterThan(0)
  }, 120_000)
})
