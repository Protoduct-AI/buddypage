// T3a-5b（SPEC v06 R18 のレビューの足し）: `watchAdded` は、見張るキーの、その取引で足された値を、勝ち負け・消えたかを
// 問わず、配列の並びの順で知らせる。足すだけの口（今の口・索引・持ち方は変えない）。今のテスト（ykv.test.ts）は別の
// ファイルのまま、数も中身も変えない（判定の k）。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { type AddedEntry, deleteSetUpdate, YKV } from '../src/index'
import { relative } from './growth'

const NAME = 'kv'
const kvOf = (d: Y.Doc) => YKV.root<unknown>(d, NAME)
function newDoc(clientID: number, gc = true) {
  const d = new Y.Doc({ gc })
  d.clientID = clientID
  return d
}
const all = new Set<string>()
const keysOf = (...k: string[]) => {
  const s = new Set(k)
  return () => s
}

/**
 * 部屋の形: 届いた更新を当て、重なりがあれば片づけ（消す印だけ）を作って当て、**当てた更新と片づけを1通にまとめて**配る
 * （room.ts の `mergeUpdates([...applied, ...extras])`）。
 */
function roomRelay(room: Y.Doc, update: Uint8Array): Uint8Array {
  Y.applyUpdate(room, update)
  const kv = kvOf(room)
  const cleanup = kv.duplicateKeys().length > 0 ? kv.cleanupUpdate() : null
  if (!cleanup) return update
  Y.applyUpdate(room, cleanup)
  return Y.mergeUpdates([update, cleanup])
}

/** 2人（手元 = me、相手 = other）が同じ値から始め、同時に同じキーを書く。部屋が先に受けた方が前、後に受けた方が後。 */
function crossing(opts: { gc?: boolean; meClient: number; otherClient: number }) {
  const room = newDoc(1, opts.gc ?? true)
  const me = newDoc(opts.meClient, opts.gc ?? true)
  const other = newDoc(opts.otherClient, opts.gc ?? true)
  kvOf(room).set('a', { v: 'start' })
  for (const d of [me, other]) Y.applyUpdate(d, Y.encodeStateAsUpdate(room))
  const mineU: Uint8Array[] = []
  const otherU: Uint8Array[] = []
  me.on('update', (u: Uint8Array, o: unknown) => o !== 'net' && mineU.push(u))
  other.on('update', (u: Uint8Array, o: unknown) => o !== 'net' && otherU.push(u))
  kvOf(me).set('a', { v: 'mine' })
  kvOf(other).set('a', { v: 'theirs' })
  return { room, me, other, mineU, otherU }
}

describe('watchAdded: 負けて、片づけと同じ1通で消えた値も読む', () => {
  for (const gc of [true, false]) {
    test(`手元が勝ち、相手の値は片づけと同じ1通で届く: 消えた形で知らせ、値が読める（GC ${gc ? 'あり' : 'なし'}。判定 h・l）`, () => {
      // どちらが勝つかは並び（クライアント番号）で決まる。両方の組を回し、手元が勝つ組があることも見る。
      const winners: string[] = []
      for (const [meClient, otherClient] of [
        [10, 20],
        [20, 10],
      ] as const) {
        const { room, me, mineU, otherU } = crossing({ gc, meClient, otherClient })
        // 部屋は 手元 → 相手 の順に受ける。相手の値は、配列で手元の値より後ろか前か（クライアント番号次第）。
        roomRelay(room, mineU[0]!)
        const toMe = roomRelay(room, otherU[0]!)
        const winner = kvOf(room).get('a') as { v: string }
        winners.push(winner.v)
        const seen: AddedEntry<unknown>[] = []
        const changes: unknown[] = []
        const w = kvOf(me).watchAdded(keysOf('a'), (added) => seen.push(...added))
        kvOf(me).observe((c) => changes.push(...c.values()))
        Y.applyUpdate(me, toMe, 'net')
        w.stop()
        expect(seen.map((e) => [e.key, e.val, e.deleted])).toEqual([['a', { v: 'theirs' }, winner.v === 'mine']])
        expect(seen[0]!.id.client).toBe(otherClient)
        if (winner.v === 'mine') {
          // observe（勝つ値の変化）には出ない（前からの動き。だから読む口が要る）。
          expect(changes).toEqual([])
          expect(kvOf(me).get('a')).toEqual({ v: 'mine' })
        }
      }
      expect(winners.sort()).toEqual(['mine', 'theirs'])
    })
  }

  test('相手の値が生きたまま負けて届く（片づけは後の通）: 消えていない形で知らせる。observe には出ない', () => {
    for (const [meClient, otherClient] of [
      [10, 20],
      [20, 10],
    ] as const) {
      const { me, otherU } = crossing({ meClient, otherClient })
      const seen: AddedEntry<unknown>[] = []
      const changes: unknown[] = []
      kvOf(me).watchAdded(keysOf('a'), (added) => seen.push(...added))
      kvOf(me).observe((c) => changes.push(...c.values()))
      Y.applyUpdate(me, otherU[0]!, 'net')
      expect(seen.map((e) => [e.val, e.deleted])).toEqual([[{ v: 'theirs' }, false]])
      const won = (kvOf(me).get('a') as { v: string }).v
      expect(changes.length).toBe(won === 'theirs' ? 1 : 0)
      kvOf(me).destroy()
    }
  })

  test('見張らないキー・自分の書き込みの取引は、見張りの渡す関数しだい。見張るキーが空なら、知らせない', () => {
    const d = newDoc(5)
    const seen: string[] = []
    let asked = 0
    kvOf(d).watchAdded(
      () => {
        asked++
        return all
      },
      (added) => seen.push(...added.map((e) => e.key)),
    )
    kvOf(d).set('a', 1)
    expect(seen).toEqual([])
    expect(asked).toBe(1)
    const w2 = kvOf(d).watchAdded(keysOf('b'), (added) => seen.push(...added.map((e) => `w2:${e.key}`)))
    kvOf(d).setMany([
      ['a', 2],
      ['b', 3],
    ])
    expect(seen).toEqual(['w2:b'])
    w2.stop()
    kvOf(d).set('b', 4)
    expect(seen).toEqual(['w2:b'])
  })
})

describe('watchAdded: 並びの順', () => {
  test('3人が同時に同じキーを書き、部屋が1通にまとめて配る: 知らせの順は、片づけの無い写しの配列の順と同じ。isAfter も同じ（200 通り）', () => {
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let run = 0; run < 200; run++) {
      const clients = [100 + rnd(900), 1000 + rnd(900), 2000 + rnd(900)].sort(() => rnd(3) - 1)
      const base = newDoc(1)
      kvOf(base).set('k', 'start')
      const people = clients.map((c) => {
        const d = newDoc(c)
        Y.applyUpdate(d, Y.encodeStateAsUpdate(base))
        return d
      })
      const ups = people.map((d, i) => {
        const before = Y.encodeStateVector(d)
        kvOf(d).set('k', `p${i}`)
        return Y.encodeStateAsUpdate(d, before)
      })
      // 片づけの無い写し: 生きた項目の並び（toArray の順）。
      const plain = newDoc(2, false)
      Y.applyUpdate(plain, Y.encodeStateAsUpdate(base))
      for (const u of ups) Y.applyUpdate(plain, u)
      const order = (plain.getArray(NAME).toArray() as { val: string }[]).map((e) => e.val)
      // 見る人: 3つを1つの取引で受ける（部屋が片づけと一緒にまとめた形）。
      const room = newDoc(3)
      Y.applyUpdate(room, Y.encodeStateAsUpdate(base))
      const viewer = newDoc(4)
      Y.applyUpdate(viewer, Y.encodeStateAsUpdate(base))
      const merged: Uint8Array[] = []
      for (const u of ups) merged.push(roomRelay(room, u))
      const seen: AddedEntry<unknown>[] = []
      const w = kvOf(viewer).watchAdded(keysOf('k'), (added) => seen.push(...added))
      Y.applyUpdate(viewer, Y.mergeUpdates(merged))
      expect(seen.map((e) => e.val)).toEqual(order)
      // 消えたのは、勝つ値（並びの最後）でないもの。
      expect(seen.map((e) => e.deleted)).toEqual(order.map((_, i) => i !== order.length - 1))
      expect(kvOf(viewer).get('k')).toBe(order[order.length - 1])
      // GC の後でも、並びは比べられる。
      for (let i = 0; i < seen.length; i++)
        for (let j = 0; j < seen.length; j++) expect(w.isAfter(seen[i]!.id, seen[j]!.id)).toBe(i > j)
    }
  })

  test('ほかの取引で届いた値とも、GC と項目のまとめの後に、並びを比べられる', () => {
    const base = newDoc(1)
    kvOf(base).set('k', 'start')
    const a = newDoc(50)
    const b = newDoc(60)
    for (const d of [a, b]) Y.applyUpdate(d, Y.encodeStateAsUpdate(base))
    const viewer = newDoc(70)
    Y.applyUpdate(viewer, Y.encodeStateAsUpdate(base))
    const seen: AddedEntry<unknown>[] = []
    const w = kvOf(viewer).watchAdded(keysOf('k'), (added) => seen.push(...added))
    // a が3回続けて書き（毎回前の項目を消す）、別の取引で b が（a の2回目を見た後に）書く。
    const sendA = () => {
      const sv = Y.encodeStateVector(a)
      kvOf(a).set('k', `a${seen.length}`)
      const u = Y.encodeStateAsUpdate(a, sv)
      Y.applyUpdate(viewer, u)
      Y.applyUpdate(b, u)
    }
    sendA()
    sendA()
    const sv = Y.encodeStateVector(b)
    kvOf(b).set('k', 'b')
    Y.applyUpdate(viewer, Y.encodeStateAsUpdate(b, sv))
    sendA()
    expect(seen.map((e) => e.val)).toEqual(['a0', 'a1', 'b', 'a3'])
    // a3 は b を見ていない（b は a にまだ届いていない）ので、b と a3 は同時。並びは全員同じ決め方。
    const ids = seen.map((e) => e.id)
    expect(w.isAfter(ids[1]!, ids[0]!)).toBe(true)
    expect(w.isAfter(ids[2]!, ids[1]!)).toBe(true)
    expect(w.isAfter(ids[0]!, ids[2]!)).toBe(false)
    const last = (viewer.getArray(NAME).toArray() as { val: string }[]).map((e) => e.val).at(-1)
    expect(w.isAfter(ids[3]!, ids[2]!)).toBe(last === 'a3')
    expect(w.isAfter(ids[2]!, ids[3]!)).toBe(last === 'b')
    expect(kvOf(viewer).get('k')).toBe(last)
  })
})

describe('watchAdded: 足すだけ（ほかの動きを変えない）', () => {
  test('見張りがあってもなくても、observe の知らせ・読み・索引は同じ（でたらめな 3人 × 300 通り）', () => {
    let seed = 99
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let run = 0; run < 300; run++) {
      const logs: string[][] = [[], []]
      const views = [newDoc(900), newDoc(901)]
      views.forEach((v, i) => {
        kvOf(v).observe((c) => logs[i]!.push(JSON.stringify([...c])))
        if (i === 1) kvOf(v).watchAdded(keysOf('k0', 'k1'), () => {})
      })
      const room = newDoc(1)
      const people = [newDoc(10 + rnd(50)), newDoc(100 + rnd(50)), newDoc(200 + rnd(50))]
      const queue: Uint8Array[] = []
      for (let step = 0; step < 15; step++) {
        const p = people[rnd(3)]!
        const sv = Y.encodeStateVector(p)
        kvOf(p).set(`k${rnd(3)}`, step)
        queue.push(Y.encodeStateAsUpdate(p, sv))
        if (rnd(2) === 0) {
          const u = queue.shift()!
          const out = roomRelay(room, u)
          for (const v of views) Y.applyUpdate(v, out)
          for (const q of people) Y.applyUpdate(q, out)
        }
      }
      while (queue.length > 0) {
        const out = roomRelay(room, queue.shift()!)
        for (const v of views) Y.applyUpdate(v, out)
      }
      expect(logs[1]).toEqual(logs[0]!)
      expect([...kvOf(views[1]!).entries()].sort()).toEqual([...kvOf(views[0]!).entries()].sort())
      expect(kvOf(views[1]!).liveCount()).toBe(kvOf(views[0]!).liveCount())
      expect(kvOf(views[1]!).duplicateKeys().sort()).toEqual(kvOf(views[0]!).duplicateKeys().sort())
    }
  })

  test('足して消す項目を大量に含む更新（2万）でも、見張るキーの分しか知らせず、手間は見張りの無いときの数倍まで（判定 m）', () => {
    // 手間は、掛かった秒ではなく、見張りの無いときとの比で見る（TF-2）。2つを交互に1回ずつ測り、それぞれいちばん速い回で比べる
    // （機械が重くても、両方が同じだけ遅くなる）。前は 5万で、2回ずつの測りの合計が、重い機械で 5 秒の時間切れを越えた。
    const N = 20_000
    const sender = newDoc(10)
    const sv0 = Y.encodeStateVector(sender)
    sender.transact(() => {
      for (let i = 0; i < N; i++) kvOf(sender).set(`x${i}`, i)
      kvOf(sender).set('watched', 'w')
    })
    const adds = Y.encodeStateAsUpdate(sender, sv0)
    // 足した項目を全部消す印（同じ1通にまとめる）。見張るキーの項目（番号 N）だけ残す。
    const kill = new Map([[10, Array.from({ length: N }, (_, i) => i)]])
    expect(kvOf(sender).liveIds('watched')[0]!.clock).toBe(N)
    const msg = Y.mergeUpdates([adds, deleteSetUpdate(kill)])
    const runs: { d: Y.Doc; seen: AddedEntry<unknown>[] }[] = []
    const make = (watch: boolean) => () => {
      const d = newDoc(20)
      const seen: AddedEntry<unknown>[] = []
      if (watch) kvOf(d).watchAdded(keysOf('watched'), (a) => seen.push(...a))
      else kvOf(d)
      runs.push({ d, seen })
      return () => Y.applyUpdate(d, msg)
    }
    const r = relative(make(false), make(true))
    if (process.env.SHOW_MS) console.log('watched vs plain', JSON.stringify(r))
    for (const { d } of runs) {
      expect(kvOf(d).get('watched')).toBe('w')
      expect(kvOf(d).size).toBe(1)
    }
    const watchedRuns = runs.filter((x) => x.seen.length > 0)
    expect(watchedRuns.length).toBeGreaterThan(0)
    for (const { seen } of watchedRuns)
      expect(seen.map((e) => [e.key, e.val, e.deleted])).toEqual([['watched', 'w', false]])
    expect(r.ratio).toBeLessThan(3)
  })
})
