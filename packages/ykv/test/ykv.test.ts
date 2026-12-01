// @app/ykv の決まり（SPEC v07 6.2 の1、v06 R15）: 書くと古い生きた項目を消して終わりに足す。同じキーが2つ生きていたら
// 並びで後ろが勝つ。読む側は片づけない。部屋の片づけは消す印だけ。どの場面でも、公開の口だけで書いた遅い読み手と同じ。
import { describe, expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { countStructs, deleteSetUpdate, isEntry, slowRead, YJS_PINNED_VERSION, YKV } from '../src/index'
import { growth } from './growth'

const NAME = 'kv'

function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

function newDoc(clientID?: number) {
  const d = new Y.Doc()
  if (clientID !== undefined) d.clientID = clientID
  return d
}
const kvOf = (d: Y.Doc) => YKV.root<unknown>(d, NAME)
const fast = (d: Y.Doc) => new Map([...kvOf(d).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const slow = (d: Y.Doc) => new Map([...slowRead(d.getArray(NAME))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
}
const reload = (d: Y.Doc) => {
  const c = newDoc()
  Y.applyUpdate(c, Y.encodeStateAsUpdate(d))
  return c
}
/** 速い読み手と遅い読み手が同じで、数（生きた項目、重なり）も公開の口で数えたものと同じ。 */
function expectSameAsSlow(d: Y.Doc) {
  expect(fast(d)).toEqual(slow(d))
  const all = d.getArray(NAME).toArray().filter(isEntry)
  expect(kvOf(d).liveCount()).toBe(all.length)
  const counts = new Map<string, number>()
  for (const e of all) counts.set(e.key, (counts.get(e.key) ?? 0) + 1)
  expect(kvOf(d).duplicateKeys().sort()).toEqual(
    [...counts]
      .filter(([, n]) => n > 1)
      .map(([k]) => k)
      .sort(),
  )
}

describe('Yjs の版の見張り', () => {
  test(`yjs の版は ${YJS_PINNED_VERSION}（違えば落ちる。上げるときは、このテストと計測を通し直す）`, () => {
    const pkg = createRequire(import.meta.url)('yjs/package.json') as { version: string }
    expect(pkg.version).toBe(YJS_PINNED_VERSION)
  })

  test('どのパッケージから読んでも、同じ1つの yjs（二重に入ると instanceof が壊れる）', () => {
    const root = path.resolve(import.meta.dir, '../..')
    const seen = new Set<string>()
    for (const p of ['ykv', 'board', 'api', 'web', 'editor']) {
      const req = createRequire(path.join(root, p, 'package.json'))
      const file = req.resolve('yjs/package.json')
      expect((req(file) as { version: string }).version).toBe(YJS_PINNED_VERSION)
      seen.add(path.dirname(file))
    }
    expect(seen.size).toBe(1)
  })
})

describe('書く・読む', () => {
  test('書いて読む。上書きは前の項目を消し、生きた項目はキーごとに1つ', () => {
    const d = newDoc()
    const kv = kvOf(d)
    kv.set('a', 1)
    kv.set('b', { x: 1 })
    kv.set('a', 2)
    expect(kv.get('a')).toBe(2)
    expect(kv.get('b')).toEqual({ x: 1 })
    expect(kv.get('zz')).toBeUndefined()
    expect(kv.size).toBe(2)
    expect(kv.liveCount()).toBe(2)
    expectSameAsSlow(d)
    expectSameAsSlow(reload(d))
  })

  test('setMany は1つの取引。同じキーが2つあれば後ろの値だけ（1つの更新で同じキーを2つ足さない）', () => {
    const d = newDoc()
    const kv = kvOf(d)
    const updates: Uint8Array[] = []
    d.on('update', (u: Uint8Array) => updates.push(u))
    kv.setMany([
      ['a', 1],
      ['b', 2],
      ['a', 3],
    ])
    expect(updates.length).toBe(1)
    expect(kv.get('a')).toBe(3)
    expect(d.getArray(NAME).toArray()).toEqual([
      { key: 'a', val: 3 },
      { key: 'b', val: 2 },
    ])
  })

  test('外の取引の中で同じキーを2回書いても、生きた項目は1つ（前に足した項目を消す）', () => {
    const d = newDoc()
    const kv = kvOf(d)
    d.transact(() => {
      kv.set('a', 1)
      kv.set('a', 2)
      kv.setMany([
        ['a', 3],
        ['b', 1],
      ])
    })
    expect(kv.liveCount()).toBe(2)
    expect(kv.get('a')).toBe(3)
    expectSameAsSlow(d)
    const c = reload(d)
    expect(kvOf(c).liveCount()).toBe(2)
  })

  test('deleteMany はキーの生きた項目を全部消す', () => {
    const d = newDoc()
    const kv = kvOf(d)
    kv.setMany([
      ['a', 1],
      ['b', 2],
    ])
    kv.deleteMany(['a', 'nope'])
    expect(kv.has('a')).toBe(false)
    expect(kv.get('b')).toBe(2)
    expectSameAsSlow(d)
  })

  test('形に合わない項目（キーが文字でない、val が無い、ふつうの値でない）は、どちらの読み手も読み飛ばす', () => {
    const d = newDoc()
    const arr = d.getArray<unknown>(NAME)
    arr.push([
      { key: 'ok', val: 1 },
      { key: 5, val: 1 },
      { key: 'noval' },
      'str',
      null,
      [1],
      { key: 'u', val: undefined },
    ])
    arr.push([new Y.Map()])
    d.getText('other').insert(0, 'x')
    expectSameAsSlow(d)
    expect(fast(d)).toEqual(
      new Map<string, unknown>([
        ['ok', 1],
        ['u', undefined],
      ]),
    )
  })

  // T3a-2b レビュー2回目（中）: ふつうの値（ContentAny）以外の数える項目も索引に入るので、消したときも索引から外す。
  test('ContentJSON・文字・入れ子の型の項目を足して消しても、索引に残らない（遅い読み手と同じ）', () => {
    const d = newDoc(5)
    const kv = kvOf(d)
    kv.set('a', 1)
    // ContentJSON の項目 [{ key: 'k', val: 1 }] を、別の利用者の更新として手で書く（今の Yjs の API では作れない）。
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, 1)
    encoding.writeVarUint(enc, 1)
    encoding.writeVarUint(enc, 600)
    encoding.writeVarUint(enc, 0)
    encoding.writeUint8(enc, 2) // ContentJSON、隣なし
    encoding.writeVarUint(enc, 1)
    encoding.writeVarString(enc, NAME)
    encoding.writeVarUint(enc, 1)
    encoding.writeVarString(enc, JSON.stringify({ key: 'k', val: 1 }))
    encoding.writeVarUint(enc, 0)
    Y.applyUpdate(d, encoding.toUint8Array(enc))
    expect(kv.has('k')).toBe(true)
    expectSameAsSlow(d)
    // 公開の口で、文字と入れ子の型も足す（形に合わないので、どちらの読み手も読まない）。
    d.getArray<unknown>(NAME).push(['str', new Y.Map()])
    expectSameAsSlow(d)
    // 全部を番号で消す（JSON の項目を含む）。
    const arr = d.getArray<unknown>(NAME)
    arr.delete(0, arr.length)
    expect(kv.has('k')).toBe(false)
    expect(kv.has('a')).toBe(false)
    expect(kv.liveCount()).toBe(0)
    expectSameAsSlow(d)
    // 別の利用者の消す印だけの更新で消す形も（JSON の項目をもう一度足して、消す印で消す）。
    const d2 = newDoc(6)
    Y.applyUpdate(d2, encoding.toUint8Array(enc))
    expect(kvOf(d2).has('k')).toBe(true)
    Y.applyUpdate(d2, deleteSetUpdate(new Map([[600, [0]]])))
    expect(kvOf(d2).has('k')).toBe(false)
    expectSameAsSlow(d2)
  })

  test('配列を公開の口で書き換えても（間に入れる・番号で消す）、遅い読み手と同じ', () => {
    const d = newDoc()
    const kv = kvOf(d)
    const arr = d.getArray<unknown>(NAME)
    kv.setMany([
      ['a', 1],
      ['b', 1],
    ])
    arr.insert(0, [{ key: 'a', val: 'front' }]) // 前に入れた a は負ける
    arr.insert(1, [{ key: 'c', val: 1 }])
    kv.set('b', 2)
    arr.delete(0, 1)
    arr.push([{ key: 'b', val: 'pushed' }]) // 後ろの b が勝つ
    expectSameAsSlow(d)
    expect(kv.get('b')).toBe('pushed')
    expect(kv.get('a')).toBe(1)
    kv.set('b', 3)
    expect(kv.duplicateKeys()).toEqual([])
    expectSameAsSlow(d)
  })

  test('項目を直接足し・消した後も、番号で読む公開の口（get・slice・insert）がずれない（Yjs の位置の印を捨てる）', () => {
    const d = newDoc()
    const kv = kvOf(d)
    const arr = d.getArray<unknown>(NAME)
    for (let i = 0; i < 200; i++) kv.set(`k${i}`, i)
    const r = rng(3)
    for (let step = 0; step < 300; step++) {
      // 番号で読む（位置の印ができる）→ 前のほうの項目を消して終わりに足す → また番号で読む
      const i = Math.floor(r() * arr.length)
      expect(arr.get(i)).toEqual(arr.toArray()[i])
      kv.set(`k${Math.floor(r() * 200)}`, step)
      const j = Math.floor(r() * arr.length)
      expect(arr.get(j)).toEqual(arr.toArray()[j])
      expect(arr.slice(j, j + 3)).toEqual(arr.toArray().slice(j, j + 3))
      if (step % 50 === 0) {
        arr.insert(j, [{ key: `ins${step}`, val: step }])
        expect(arr.toArray()[j]).toEqual({ key: `ins${step}`, val: step })
      }
    }
    expectSameAsSlow(d)
  })

  test('入れ子の配列（マップの中。シートの形）でも使える', () => {
    const d = newDoc()
    const sheets = d.getMap<Y.Array<unknown>>('sheets')
    sheets.set('s1', new Y.Array())
    const kv = YKV.of<number>(sheets.get('s1')!)
    kv.set('r1:c1', 5)
    kv.set('r1:c1', 6)
    expect(kv.get('r1:c1')).toBe(6)
    const c = reload(d)
    expect(YKV.of<number>(c.getMap<Y.Array<unknown>>('sheets').get('s1')!).get('r1:c1')).toBe(6)
  })

  test('YKV.of は同じ配列に同じものを返す。destroy の後は作り直す', () => {
    const d = newDoc()
    const a = kvOf(d)
    expect(kvOf(d)).toBe(a)
    a.destroy()
    const b = kvOf(d)
    expect(b).not.toBe(a)
    b.set('x', 1)
    expect(b.get('x')).toBe(1)
  })
})

describe('同時の書き込み', () => {
  test('3人が離れて同じキーを書いて同期する 200 通りで、全員同じ値。遅い読み手とも同じ。読み直しても同じ', () => {
    let dupSeen = 0
    for (let round = 0; round < 200; round++) {
      const r = rng(round + 1)
      const docs = [newDoc(100 + round * 3), newDoc(101 + round * 3), newDoc(102 + round * 3)]
      const keys = ['a', 'b', 'c', 'd']
      // まず共通の値
      kvOf(docs[0]!).setMany(keys.map((k) => [k, `base-${k}`]))
      sync(docs[0]!, docs[1]!)
      sync(docs[0]!, docs[2]!)
      // 離れて書く（時々、2人だけ同期する）
      const steps = 5 + Math.floor(r() * 30)
      for (let s = 0; s < steps; s++) {
        const who = docs[Math.floor(r() * 3)]!
        const op = r()
        if (op < 0.75) {
          const n = 1 + Math.floor(r() * 3)
          const batch: [string, unknown][] = []
          for (let i = 0; i < n; i++)
            batch.push([keys[Math.floor(r() * keys.length)]!, { round, s, i, who: who.clientID }])
          kvOf(who).setMany(batch)
        } else if (op < 0.85) {
          kvOf(who).deleteMany([keys[Math.floor(r() * keys.length)]!])
        } else {
          const other = docs[Math.floor(r() * 3)]!
          if (other !== who) sync(who, other)
        }
        if (s % 7 === 0) for (const d of docs) expectSameAsSlow(d)
      }
      // 全員を同期
      sync(docs[0]!, docs[1]!)
      sync(docs[1]!, docs[2]!)
      sync(docs[0]!, docs[2]!)
      const want = fast(docs[0]!)
      for (const d of docs) {
        expect(fast(d)).toEqual(want)
        expectSameAsSlow(d)
        expect(fast(reload(d))).toEqual(want)
      }
      if (kvOf(docs[0]!).duplicateKeys().length > 0) dupSeen++
      // 部屋の片づけ: 1人が作った消す印だけの更新を全員に当てると、重なりが消え、値は変わらない。
      const clean = kvOf(docs[0]!).cleanupUpdate()
      if (clean) for (const d of docs) Y.applyUpdate(d, clean)
      for (const d of docs) {
        expect(kvOf(d).duplicateKeys()).toEqual([])
        expect(fast(d)).toEqual(want)
        expectSameAsSlow(d)
      }
    }
    // 場面の中に、同時の書き込みで2つ生きたキーが本当にあること（テストが弱くないこと）。
    expect(dupSeen).toBeGreaterThan(50)
  })

  test('同時に同じキーを書くと2つ生きる。勝つのは並びで後ろ（全員同じ）。次に書く人が全部消す', () => {
    const a = newDoc(1000)
    const b = newDoc(2000)
    kvOf(a).set('k', 0)
    sync(a, b)
    kvOf(a).set('k', 'A')
    kvOf(b).set('k', 'B')
    sync(a, b)
    expect(kvOf(a).liveCount()).toBe(2)
    expect(kvOf(a).duplicateKeys()).toEqual(['k'])
    expect(kvOf(a).get('k')).toBe(kvOf(b).get('k'))
    expect(kvOf(a).get('k')).toBe(slowRead(a.getArray(NAME)).get('k'))
    kvOf(b).set('k', 'C')
    sync(a, b)
    expect(kvOf(a).liveCount()).toBe(1)
    expect(kvOf(a).get('k')).toBe('C')
  })

  test('片づけの更新は消す印だけ（新しい項目を作らない）で、勝たない方だけを消す', () => {
    const a = newDoc(1000)
    const b = newDoc(2000)
    kvOf(a).set('k', 0)
    sync(a, b)
    kvOf(a).set('k', 'A')
    kvOf(b).set('k', 'B')
    sync(a, b)
    const winner = kvOf(a).get('k')
    const u = kvOf(a).cleanupUpdate(['k'])!
    const decoded = Y.decodeUpdate(u)
    expect(decoded.structs.length).toBe(0)
    expect(decoded.ds.clients.size).toBe(1)
    Y.applyUpdate(a, u)
    expect(kvOf(a).liveCount()).toBe(1)
    expect(kvOf(a).get('k')).toBe(winner)
    expect(kvOf(a).cleanupUpdate()).toBeNull()
  })

  test('変更の知らせ: 勝つ値が変わったキーだけ。同時の書き込みで負けた値は知らせない', () => {
    const a = newDoc(1000)
    const b = newDoc(2000)
    kvOf(a).set('k', 0)
    sync(a, b)
    const seen: [string, unknown][][] = []
    kvOf(a).observe((changes) => seen.push([...changes]))
    kvOf(a).setMany([
      ['k', 1],
      ['n', 1],
    ])
    expect(seen.pop()).toEqual([
      ['k', 1],
      ['n', 1],
    ])
    // b が先に（並びで前に）入る値を書く: a の値が勝つので、a には知らせが無い。
    kvOf(b).set('k', 'loser?')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
    const winnerIsA = kvOf(a).get('k') === 1
    if (winnerIsA) expect(seen.length).toBe(0)
    else expect(seen.pop()).toEqual([['k', 'loser?']])
    kvOf(a).deleteMany(['n'])
    expect(seen.pop()).toEqual([['n', undefined]])
  })
})

describe('構造の数', () => {
  test('1人が10キーを1万回書いても、構造は書いた回数の 1% 未満（マップは100%）', () => {
    const d = newDoc(7)
    const kv = kvOf(d)
    const r = rng(9)
    for (let i = 0; i < 10_000; i++) kv.set(`k${Math.floor(r() * 10)}`, { i })
    expect(countStructs(reload(d))).toBeLessThan(100)
    expectSameAsSlow(d)
  })

  test('全部を1つの取引で書き直すのを100回くり返しても、構造は増えない', () => {
    const d = newDoc(7)
    const kv = kvOf(d)
    for (let round = 0; round < 100; round++) kv.setMany(Array.from({ length: 500 }, (_, i) => [`e${i}`, { round }]))
    expect(countStructs(reload(d))).toBeLessThanOrEqual(3)
    expect(kv.liveCount()).toBe(500)
  })

  test('2人が交互に書いても、書く時間は回数に比例しない（消えた項目を全部たどらない）', () => {
    const a = newDoc(1)
    const b = newDoc(2)
    // 画面と部屋と同じく、差分の更新だけを相手に渡す。状態ベクトルからの書き出し（sync）は、毎回消した印を全部
    // 書き出すので、それ自体が履歴に比例して遅くなり、作りの後戻りと見分けられない（コードレビューの指摘）。
    const RELAY = Symbol('relay')
    a.on('update', (u: Uint8Array, origin: unknown) => origin !== RELAY && Y.applyUpdate(b, u, RELAY))
    b.on('update', (u: Uint8Array, origin: unknown) => origin !== RELAY && Y.applyUpdate(a, u, RELAY))
    const time = (n: number) => {
      const t0 = performance.now()
      for (let i = 0; i < n; i++) {
        const w = i % 2 ? a : b
        kvOf(w).set(`k${i % 50}`, i)
      }
      return performance.now() - t0
    }
    // 負荷のゆれを除くため、3回のうちいちばん速いもので比べる。
    const best = (n: number) => Math.min(time(n), time(n), time(n))
    time(2000)
    const t1 = best(1000)
    // 履歴の差を約13倍にする（t1 は約 2,500、t2 は約 3万3千の所）。2乗なら t2 は t1 の十数倍になる
    // （YKeyValue は 1万回で 0.76 ms、3万回で 4.6 ms／回。試作 TS-0 の 16章）。傾きがその4分の1の緩い2乗も、3倍で捕まえる。
    time(30000)
    // ほかのテストと並んで機械が重いときは、t2 だけが遅く出ることがある（負荷は遅くする向きにしか効かない）。
    // そのときは測り直す。測り直すたびに消えた項目は増えるので、2乗の作りなら何回測っても越え続け、隠れない。
    let t2 = best(1000)
    for (let retry = 0; retry < 4 && t2 >= t1 * 3 + 20; retry++) t2 = best(1000)
    expect(t2).toBeLessThan(t1 * 3 + 20)
    expect(fast(a)).toEqual(fast(b))
    expectSameAsSlow(a)
    expectSameAsSlow(b)
  })
})

/**
 * 利用者を1人ずつ替えた、消した印（ContentDeleted）の項目の鎖（update v1 を手で書く。yjs 13.6.33 の形）。最初の項目は根 `root`
 * の配列の先頭、次からは前の項目の終わりを左の隣にする。消した印は長さを自由に名乗れ、Yjs は当てるときにその長さを消す印に足す。
 */
export function deletedChainUpdate(
  root: string,
  firstClient: number,
  clients: number,
  len: number,
  clock = 0,
): Uint8Array {
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, clients)
  for (let i = 0; i < clients; i++) {
    encoding.writeVarUint(enc, 1) // 項目の数
    encoding.writeVarUint(enc, firstClient + i)
    encoding.writeVarUint(enc, clock) // 番号
    encoding.writeUint8(enc, 1 | (i > 0 ? 0x80 : 0)) // ContentDeleted、左の隣あり
    if (i > 0) {
      encoding.writeVarUint(enc, firstClient + i - 1)
      encoding.writeVarUint(enc, len - 1)
    } else {
      encoding.writeVarUint(enc, 1)
      encoding.writeVarString(enc, root)
    }
    encoding.writeVarUint(enc, len)
  }
  encoding.writeVarUint(enc, 0) // 消す印
  return encoding.toUint8Array(enc)
}

describe('悪い更新で遅くならない', () => {
  // T3a-2b レビュー1回目（重）: 消す印を番号1つずつたどっていたので、利用者を替えた長い消した印をたくさん送ると止まった
  // （レビューの再現: 利用者 2万 × 長さ 20,015 で 27 秒。部屋は 60 秒）。今は、生きた項目の無い利用者の範囲を見ず、項目ごとにたどる。
  test('利用者を替えた長い消した印をたくさん並べた更新（約 6千万の番号）を、すぐに当てる', () => {
    // 掛かった秒ではなく、増え方で見る（TF-2）。消した印の名乗る長さだけを 8 倍にする（利用者の数と生きた項目は同じ）。
    // 項目ごとにたどる作りなら、手間は長さに頼らない（比は約 1）。番号を1つずつたどる作り（前の作り）なら約 8。間（8 の
    // 0.5 乗 ≒ 2.8）で分ける。大きい方が、前の判定と同じ「利用者 3000 × 長さ 4×生きた数＋15（約 6千万の番号）」。
    const LIVE = 5000
    const seed = newDoc(9)
    kvOf(seed).setMany(Array.from({ length: LIVE }, (_, i) => [`k${i}`, { gone: true }]))
    const base = Y.encodeStateAsUpdate(seed)
    const received = (update: Uint8Array) => {
      const d = newDoc(9)
      Y.applyUpdate(d, update)
      kvOf(d)
      return d
    }
    const FULL = 4 * LIVE + 15
    const chain = (eighths: number) => deletedChainUpdate(NAME, 100_000, 3000, Math.round((FULL * eighths) / 8))
    const g = growth(
      (eighths) => {
        const u = chain(eighths)
        return () => {
          const d = received(base)
          return () => Y.applyUpdate(d, u)
        }
      },
      1,
      { factor: 8, rounds: 7 },
    )
    if (process.env.SHOW_MS) console.log('deleted chain', JSON.stringify(g))
    expect(g.ratio).toBeLessThan(2.8)
    const u = chain(8)
    expect(u.byteLength).toBeLessThan(1024 * 1024)
    const d = received(base)
    Y.applyUpdate(d, u)
    const kv = kvOf(d)
    expect(kv.liveCount()).toBe(LIVE)
    expectSameAsSlow(d)

    // 生きた項目を持つ利用者が、自分の次の番号で長い消した印を送っても、項目ごとにたどるので、手間は長さに頼らない（同じ比で見る。
    // 大きい方が、前の判定と同じ 5千万）。
    const other = newDoc(77)
    Y.applyUpdate(other, base)
    kvOf(other).set('live77', 1)
    const withOwn = Y.mergeUpdates([base, Y.encodeStateAsUpdate(other, Y.encodeStateVector(seed))])
    const own = (eighths: number) =>
      deletedChainUpdate(NAME, 77, 1, (50_000_000 * eighths) / 8, Y.getState(other.store, 77))
    const g2 = growth(
      (eighths) => {
        const u2 = own(eighths)
        return () => {
          const d2 = received(withOwn)
          return () => Y.applyUpdate(d2, u2)
        }
      },
      1,
      { factor: 8, rounds: 7 },
    )
    if (process.env.SHOW_MS) console.log('own chain', JSON.stringify(g2))
    expect(g2.ratio).toBeLessThan(2.8)
    const d2 = received(withOwn)
    Y.applyUpdate(d2, own(8))
    expect(Y.getState(d2.store, 77)).toBeGreaterThan(50_000_000) // 本当に当たった
    expect(kvOf(d2).get('live77')).toBe(1)
    expect(kvOf(d2).liveCount()).toBe(LIVE + 1)
    expectSameAsSlow(d2)
  })

  test('全部のキーに、配列の先頭の方へ重なりを足す更新を受けても、勝つ方を決めるのは配列を1回たどる手間', () => {
    // 掛かった秒ではなく、増え方で見る（TF-2）。大きさ n: キー n 個を2人が交互に書いて、構造を約 7n に増やした文書に、
    // 全部のキーの重なりを配列の先頭へ足す更新を当てる。キーと構造の両方が4倍になるので、配列を1回たどる作りなら手間は約 4 倍、
    // キーごとに配列をたどる作り（前の作り。3000 キー・約 2 万の構造で 561 ms、1回たどる形で 6 ms）なら約 16 倍。
    const RELAY = Symbol('relay')
    const built = new Map<number, { base: Uint8Array; evil: Uint8Array }>()
    const build = (n: number) => {
      const done = built.get(n)
      if (done) return done
      const a = newDoc(1)
      const b = newDoc(2)
      a.on('update', (u: Uint8Array, origin: unknown) => origin !== RELAY && Y.applyUpdate(b, u, RELAY))
      b.on('update', (u: Uint8Array, origin: unknown) => origin !== RELAY && Y.applyUpdate(a, u, RELAY))
      kvOf(a).setMany(Array.from({ length: n }, (_, i) => [`k${i}`, 0]))
      for (let i = 0; i < 7 * n; i++) kvOf(i % 2 ? a : b).set(`k${i % n}`, i)
      expect(countStructs(a)).toBeGreaterThan(5 * n)
      const base = Y.encodeStateAsUpdate(a)
      const evil = newDoc(3)
      Y.applyUpdate(evil, base)
      const sv = Y.encodeStateVector(evil)
      evil.getArray(NAME).insert(
        0,
        Array.from({ length: n }, (_, i) => ({ key: `k${i}`, val: 'evil' })),
      )
      const made = { base, evil: Y.encodeStateAsUpdate(evil, sv) }
      built.set(n, made)
      return made
    }
    const received = ({ base }: { base: Uint8Array }) => {
      const d = newDoc(1)
      Y.applyUpdate(d, base)
      kvOf(d)
      return d
    }
    const g = growth(
      (n) => {
        const made = build(n)
        return () => {
          const d = received(made)
          return () => Y.applyUpdate(d, made.evil)
        }
      },
      750,
      { factor: 4, rounds: 15 },
    )
    if (process.env.SHOW_MS) console.log('evil apply', JSON.stringify(g))
    // 4倍の大きさで、1回たどる作りは約 4、2乗は約 16。間（4 の 1.5 乗 = 8）で分ける。
    expect(g.ratio).toBeLessThan(8)
    // 前に入ったので、悪い値は勝たない。重なりは全部のキー。
    const made = build(3000)
    const d = received(made)
    Y.applyUpdate(d, made.evil)
    expect(kvOf(d).duplicateKeys().length).toBe(3000)
    expect([...kvOf(d).entries()].some(([, v]) => v === 'evil')).toBe(false)
    expectSameAsSlow(d)
  })
})

describe('消す印だけの更新', () => {
  test('deleteSetUpdate は番号を範囲にまとめ、Yjs が読める', () => {
    const u = deleteSetUpdate(
      new Map([
        [5, [3, 1, 2, 9]],
        [6, [0]],
      ]),
    )
    const d = Y.decodeUpdate(u)
    expect(d.structs).toEqual([])
    expect(d.ds.clients.get(5)).toEqual([
      { clock: 1, len: 3 },
      { clock: 9, len: 1 },
    ] as never)
    expect(d.ds.clients.get(6)).toEqual([{ clock: 0, len: 1 }] as never)
  })
})
