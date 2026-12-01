// ボードの要素を動かし続けたとき・エージェントが書き直したときに、部屋の文書の構造の数（部屋の上限 `LIMITS.docStructs` と
// 同じ数え方の `countStructs`）がどう増えるか（T3a-2 の R13 の場面。T3a-2b で、配列の形と前のマップの形を選べるようにした）。
// テスト（board/structs.test.ts）と、数を出す台本（scripts/bench-board-structs.ts）が使う。テストだけが読む（部屋は使わない）。
//
// 画面（人）とエージェントの書き込みを Yjs で再現し、部屋の文書に1通ずつ当てる（部屋の `#commit` と同じ applyUpdate）。
// 「保存から読み直した後」は、部屋のまとめ（compact）と同じく encodeStateAsUpdate を新しい文書に当てたもの。
// 割合 = 増えた構造（読み直した後。種を蒔いた後から）÷ 書いた要素の数。

import { boardKv } from '@app/board'
import * as Y from 'yjs'
import { countStructs } from '../room/structs'

export type BoardForm = 'kv' | 'map'

function element(id: string, i: number, x = 0) {
  return {
    id,
    type: 'rectangle',
    x,
    y: i * 10,
    width: 200,
    height: 120,
    angle: 0,
    index: `a${i.toString(36).padStart(5, '0')}`,
    isDeleted: false,
    version: 1,
    versionNonce: i,
    strokeColor: '#1e1e1e',
    backgroundColor: '#F5E482',
  }
}

type El = ReturnType<typeof element>

/** 要素の読み書き（形ごと）。 */
function store(form: BoardForm) {
  return {
    get: (doc: Y.Doc, id: string) =>
      (form === 'kv' ? boardKv(doc).get(id) : doc.getMap<unknown>('elements').get(id)) as El,
    put: (doc: Y.Doc, entries: [string, El][]) => {
      if (form === 'kv') boardKv(doc).setMany(entries)
      else
        doc.transact(() => {
          for (const [k, v] of entries) doc.getMap<unknown>('elements').set(k, v)
        })
    },
  }
}

/** 部屋（の文書）と、つないでいる画面たち。画面の更新は1取引ごとに部屋へ、部屋から全員へ。 */
class World {
  room = new Y.Doc()
  peers = new Map<string, Y.Doc>()
  updates = 0
  elementWrites = 0
  base = 0
  constructor(readonly form: BoardForm) {}
  peer(name: string, clientID?: number): Y.Doc {
    let d = this.peers.get(name)
    if (!d) {
      d = new Y.Doc()
      if (clientID !== undefined) d.clientID = clientID
      Y.applyUpdate(d, Y.encodeStateAsUpdate(this.room))
      const doc = d
      doc.on('update', (u: Uint8Array, origin: unknown) => {
        if (origin === 'remote') return
        this.updates++
        Y.applyUpdate(this.room, u, 'remote')
        for (const other of this.peers.values()) if (other !== doc) Y.applyUpdate(other, u, 'remote')
      })
      this.peers.set(name, d)
    }
    return d
  }
  /** 画面を閉じる（つなぎ直すと、新しいクライアント番号になる）。 */
  leave(name: string) {
    this.peers.get(name)?.destroy()
    this.peers.delete(name)
  }
  /** 保存から読み直した後の数（まとめ・休眠から起きた後と同じ）。 */
  reloaded(): number {
    const d = new Y.Doc()
    Y.applyUpdate(d, Y.encodeStateAsUpdate(this.room))
    const n = countStructs(d)
    d.destroy()
    return n
  }
  bytes(): number {
    return Y.encodeStateAsUpdate(this.room).byteLength
  }
}

export interface StructRow {
  name: string
  form: BoardForm
  /** 書いた要素の数（種を除く）。 */
  elementWrites: number
  /** 構造の数（部屋。書いた直後）。 */
  structs: number
  /** 構造の数（保存から読み直した後）。 */
  reloaded: number
  /** 増えた構造（読み直した後 − 種を蒔いた後）。 */
  grown: number
  /** grown ÷ elementWrites。 */
  share: number
  bytes: number
  /** 全員（部屋と画面）が同じ要素を読むか。 */
  same: boolean
  extra?: Record<string, unknown>
}

export interface Scenario {
  name: string
  /** 1人（1接続、または1つのエージェント）が書く場面（R15 の判定の「1人が書く3場面」はこの印）。 */
  oneWriter?: 'drag' | 'rewrite' | 'twenty'
  run(form: BoardForm): StructRow
}

function seed(w: World, n: number) {
  const d = w.peer('seed')
  store(w.form).put(
    d,
    Array.from({ length: n }, (_, i) => [`e${i}`, element(`e${i}`, i)] as [string, El]),
  )
  w.leave('seed')
  w.updates = 0
  w.base = w.reloaded()
}

function move(w: World, doc: Y.Doc, ids: string[], dx = 1) {
  const s = store(w.form)
  s.put(
    doc,
    ids.map((id) => {
      const cur = s.get(doc, id)
      return [id, { ...cur, x: cur.x + dx, version: cur.version + 1 }]
    }),
  )
  w.elementWrites += ids.length
}

function readAll(form: BoardForm, d: Y.Doc): string {
  const entries = form === 'kv' ? [...boardKv(d).entries()] : [...d.getMap<unknown>('elements').entries()]
  return JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : 1)))
}

function finish(name: string, w: World, extra?: Record<string, unknown>): StructRow {
  const reloaded = w.reloaded()
  const want = readAll(w.form, w.room)
  const same = [...w.peers.values()].every((p) => readAll(w.form, p) === want)
  const grown = reloaded - w.base
  return {
    name,
    form: w.form,
    elementWrites: w.elementWrites,
    structs: countStructs(w.room),
    reloaded,
    grown,
    share: w.elementWrites > 0 ? grown / w.elementWrites : 0,
    bytes: w.bytes(),
    same,
    ...(extra ? { extra } : {}),
  }
}

/** エージェント（サーバーの番号 1）の書き込み: 部屋の文書の写しから作り、当ててから番号を決め、部屋に当てる。 */
class Agent {
  readonly mirror = new Y.Doc()
  constructor(readonly w: World) {
    // 部屋と同じ中身の写しを持ち続ける（この場面では、エージェントのほかに書く人がいない。毎回写し直すのと構造は同じ）。
    Y.applyUpdate(this.mirror, Y.encodeStateAsUpdate(w.room))
    this.mirror.clientID = 1
  }
  write(ids: string[], dx = 3) {
    const sv = Y.encodeStateVector(this.mirror)
    move(this.w, this.mirror, ids, dx)
    Y.applyUpdate(this.w.room, Y.encodeStateAsUpdate(this.mirror, sv))
    this.w.updates++
  }
}

export const SCENARIOS: Scenario[] = [
  {
    name: '1 note x 10,000 moves, one person, one session',
    run(form) {
      const w = new World(form)
      seed(w, 1)
      const a = w.peer('a')
      for (let k = 0; k < 10_000; k++) move(w, a, ['e0'])
      return finish(this.name, w)
    },
  },
  {
    name: '1 note x 10,000 moves, 100 sessions x 100',
    run(form) {
      const w = new World(form)
      seed(w, 1)
      for (let s = 0; s < 100; s++) {
        const a = w.peer(`a${s}`)
        for (let k = 0; k < 100; k++) move(w, a, ['e0'])
        w.leave(`a${s}`)
      }
      return finish(this.name, w)
    },
  },
  {
    name: '1 note x 10,000 moves, two people alternating',
    run(form) {
      const w = new World(form)
      seed(w, 1)
      const a = w.peer('a')
      const b = w.peer('b')
      for (let k = 0; k < 5_000; k++) {
        move(w, a, ['e0'])
        move(w, b, ['e0'])
      }
      return finish(this.name, w)
    },
  },
  ...(['each element 100 times in a row', 'round robin'] as const).map(
    (order): Scenario => ({
      name: `100 elements x 100 moves, one person, ${order}`,
      run(form) {
        const w = new World(form)
        seed(w, 100)
        const a = w.peer('a')
        if (order === 'round robin') {
          for (let k = 0; k < 100; k++) for (let i = 0; i < 100; i++) move(w, a, [`e${i}`])
        } else {
          for (let i = 0; i < 100; i++) for (let k = 0; k < 100; k++) move(w, a, [`e${i}`])
        }
        return finish(this.name, w)
      },
    }),
  ),
  // 付箋（四角と中の文字の2要素）を、1回のドラッグで何回か動かす。1,000回のドラッグ。ドラッグごとにつなぎ直す日もあるので、
  // 10回のドラッグごとに新しい接続（または1接続のまま）。R14 の A: 画面はドラッグ中 200 ms に1回＋最後（1秒で6回）。
  ...(
    [
      [60, true, undefined],
      [6, true, 'drag'],
      [6, false, 'drag'],
    ] as const
  ).map(
    ([frames, reconnect, oneWriter]): Scenario => ({
      name: `1,000 drags of a note (2 elements x ${frames} writes${frames === 6 ? ' = every 200 ms + the last' : ' = 60 fps'}), ${reconnect ? 'new session every 10 drags' : 'one session'}`,
      ...(oneWriter ? { oneWriter } : {}),
      run(form) {
        const w = new World(form)
        seed(w, 200)
        for (let drag = 0; drag < 1000; drag++) {
          const session = reconnect ? drag - (drag % 10) : 0
          if (reconnect && drag % 10 === 0 && drag > 0) w.leave(`p${drag - 10}`)
          const a = w.peer(`p${session}`)
          const i = (drag * 2) % 200
          for (let f = 0; f < frames; f++) move(w, a, [`e${i}`, `e${i + 1}`])
        }
        return finish(this.name, w)
      },
    }),
  ),
  {
    name: '3 people, 200 elements, 30,000 random moves, someone reconnects every 300',
    run(form) {
      const w = new World(form)
      seed(w, 200)
      let seedN = 1
      const rand = () => {
        seedN = (seedN * 1103515245 + 12345) % 2 ** 31
        return seedN / 2 ** 31
      }
      let gen = 0
      const names = ['a0', 'b0', 'c0']
      for (let k = 0; k < 30_000; k++) {
        if (k % 300 === 299) {
          const who = Math.floor(rand() * 3)
          w.leave(names[who] as string)
          names[who] = `${'abc'[who]}${++gen}`
        }
        const p = w.peer(names[Math.floor(rand() * 3)] as string)
        move(w, p, [`e${Math.floor(rand() * 200)}`])
      }
      return finish(this.name, w)
    },
  },
  {
    name: 'agent rewrites all of 1,000 elements, 150 rounds',
    oneWriter: 'rewrite',
    run(form) {
      const w = new World(form)
      seed(w, 1000)
      const agent = new Agent(w)
      const ids = Array.from({ length: 1000 }, (_, i) => `e${i}`)
      const roundsAt: Record<number, number> = {}
      for (let round = 1; round <= 150; round++) {
        agent.write(ids)
        if ([1, 10, 50, 100, 150].includes(round)) roundsAt[round] = countStructs(w.room)
      }
      return finish(this.name, w, { roundsAt })
    },
  },
  {
    name: 'agent edits 20 of 1,000 elements per call, 10,000 calls (in id order)',
    oneWriter: 'twenty',
    run(form) {
      const w = new World(form)
      seed(w, 1000)
      const agent = new Agent(w)
      for (let k = 0; k < 10_000; k++)
        agent.write(
          Array.from({ length: 20 }, (_, j) => `e${(k * 20 + j) % 1000}`),
          1,
        )
      return finish(this.name, w)
    },
  },
  {
    name: 'agent edits 20 random elements of 1,000 per call, 10,000 calls',
    oneWriter: 'twenty',
    run(form) {
      const w = new World(form)
      seed(w, 1000)
      const agent = new Agent(w)
      let s = 7
      const rand = () => {
        s = (s * 1103515245 + 12345) % 2 ** 31
        return s / 2 ** 31
      }
      for (let k = 0; k < 10_000; k++) {
        const pick = new Set<string>()
        while (pick.size < 20) pick.add(`e${Math.floor(rand() * 1000)}`)
        agent.write([...pick], 1)
      }
      return finish(this.name, w)
    },
  },
]
