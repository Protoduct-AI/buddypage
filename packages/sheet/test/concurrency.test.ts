// S1 の持ち方（Yjs、セルは `@app/ykv`）で、同時の操作でも全員が同じ結果になり、式が書いた時に指したセルを指すか。
// 試作の `concurrency.test.ts` の9つの場面（弱めずに）と、強めた乱数の場面（3人＋部屋。片づけは部屋だけ）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { countStructs, slowRead, YKV } from '@app/ykv'
import * as Y from 'yjs'
import { LiveSheetModel } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { cellKey } from '../src/ids'
import { numberToCol, quoteSheet } from '../src/refs'
import {
  addSheet,
  type AxisName,
  type CellRecord,
  cellsKv,
  deleteAxis,
  deleteSheet,
  formatsKv,
  insertAxis,
  moveAxis,
  readA1Book,
  readBookView,
  renameSheet,
  setCells,
  setFormats,
  setInput,
  sheetsMap,
} from '../src/yjs'
import { seededRandom } from './helpers'
import { addCounts, type Counts, emptyCounts, type Pointer, type Target, verifyPointers } from './random'

beforeAll(() => initEngineFromNode())
const NOW = Date.UTC(2026, 10, 26, 3, 0, 0)

function sync(...docs: Y.Doc[]) {
  for (const x of docs)
    for (const y of docs) if (x !== y) Y.applyUpdate(y, Y.encodeStateAsUpdate(x, Y.encodeStateVector(y)))
}
function values(doc: Y.Doc): string[][][] {
  const m = LiveSheetModel.build(readA1Book(doc), NOW)
  const v = m.values()
  m.free()
  return v
}
const at = (doc: Y.Doc, r: number, c: number) => values(doc)[0][r][c]
function input(doc: Y.Doc, sid: string, r: number, c: number, text: string) {
  const res = setInput(doc, sid, r, c, text)
  if (!res.ok) throw new Error(`${text}: ${JSON.stringify(res.error)}`)
}
function base(rows = 10, cols = 5) {
  const a = new Y.Doc()
  const b = new Y.Doc()
  const sid = addSheet(a, 'Sheet1', rows, cols)
  for (let i = 0; i < 5; i++) input(a, sid, i, 0, String(i + 1)) // A1..A5 = 1..5
  sync(a, b)
  return { a, b, sid }
}

describe('持ち方: 試作の9つの場面（2人が同時、その後に同期）', () => {
  test('行を入れる × 下のセルに式を書く', () => {
    const { a, b, sid } = base()
    insertAxis(a, sid, 'rows', 2, 1)
    input(a, sid, 2, 0, '100')
    input(b, sid, 5, 0, '=SUM(A1:A5)')
    input(b, sid, 4, 1, '=A5*2')
    sync(a, b)
    expect(values(a)).toEqual(values(b))
    expect(at(a, 6, 0)).toBe('115')
    expect(at(a, 5, 1)).toBe('10')
  })

  test('行を消す × その行を指す式を書く → 参照エラー。範囲は縮む', () => {
    const { a, b, sid } = base()
    deleteAxis(a, sid, 'rows', 2, 1)
    input(b, sid, 0, 2, '=A3*10')
    input(b, sid, 1, 2, '=SUM(A2:A4)')
    input(b, sid, 6, 3, '=SUM(A3:A5)')
    input(b, sid, 7, 3, '=SUM(A3:A3)')
    sync(a, b)
    expect(values(a)).toEqual(values(b))
    expect(at(a, 0, 2)).toBe('#REF!')
    expect(at(a, 1, 2)).toBe('6')
    expect(at(a, 5, 3)).toBe('9')
    expect(at(a, 6, 3)).toBe('#REF!')
  })

  test('列の並べ替え × 入力（値は列についていく。式は動いた列を指す）', () => {
    const { a, b, sid } = base()
    input(a, sid, 0, 2, 'C1')
    sync(a, b)
    moveAxis(a, sid, 'cols', 2, 1, 0)
    input(b, sid, 1, 2, 'C2')
    input(b, sid, 0, 4, '=C1&C2')
    sync(a, b)
    expect(values(a)).toEqual(values(b))
    expect(at(a, 0, 0)).toBe('C1')
    expect(at(a, 1, 0)).toBe('C2')
    expect(at(a, 0, 4)).toBe('C1C2')
  })

  test('同じ列を2人が違う所へ同時に動かす → どちらか1つに決まり、全員同じ', () => {
    const { a, b, sid } = base()
    moveAxis(a, sid, 'cols', 1, 1, 0)
    moveAxis(b, sid, 'cols', 1, 1, 5)
    sync(a, b)
    expect(readBookView(a).sheets[0].cols.live).toEqual(readBookView(b).sheets[0].cols.live)
    expect(readBookView(a).sheets[0].cols.live.length).toBe(5)
  })

  test('列を消す × 同じ列を動かす → 消すが勝つ', () => {
    const { a, b, sid } = base()
    deleteAxis(a, sid, 'cols', 1, 1)
    moveAxis(b, sid, 'cols', 1, 1, 0)
    sync(a, b)
    expect(readBookView(a).sheets[0].cols.live.length).toBe(4)
    expect(readBookView(a).sheets[0].cols.live).toEqual(readBookView(b).sheets[0].cols.live)
  })

  test('同じセルに2人が同時に入力 → どちらか1つに決まり、全員同じ（配列に2つ生きても、後ろが勝つ）', () => {
    const { a, b, sid } = base()
    input(a, sid, 0, 1, 'from-a')
    input(b, sid, 0, 1, 'from-b')
    sync(a, b)
    expect(at(a, 0, 1)).toBe(at(b, 0, 1))
    expect(['from-a', 'from-b']).toContain(at(a, 0, 1))
    // 重なりは2人とも片づけない（画面は片づけない）。次にそのキーを書く人か、部屋が消す。
    expect(cellsKv(a, sid).duplicateKeys()).toHaveLength(1)
    input(a, sid, 0, 1, 'next')
    expect(cellsKv(a, sid).duplicateKeys()).toHaveLength(0)
  })

  test('同じ場所に2人が同時に行を入れる → 両方残り、順は全員同じ', () => {
    const { a, b, sid } = base()
    insertAxis(a, sid, 'rows', 1, 1)
    input(a, sid, 1, 0, 'ra')
    insertAxis(b, sid, 'rows', 1, 1)
    input(b, sid, 1, 0, 'rb')
    sync(a, b)
    expect(values(a)).toEqual(values(b))
    expect(readBookView(a).sheets[0].rows.live.length).toBe(12)
  })

  test('行を消す × 消した行のセルに書く → 見えない残りになる（全員同じ）', () => {
    const { a, b, sid } = base()
    deleteAxis(a, sid, 'rows', 0, 1)
    input(b, sid, 0, 3, 'orphan')
    sync(a, b)
    expect(values(a)).toEqual(values(b))
    expect(values(a)[0].flat()).not.toContain('orphan')
  })

  test('シートをまたぐ参照と、名前に空白のあるシート', () => {
    const { a, b, sid } = base()
    const s2 = addSheet(a, 'My Sheet', 5, 3)
    input(a, s2, 0, 0, '7')
    input(a, sid, 6, 0, "='My Sheet'!A1*2")
    sync(a, b)
    insertAxis(b, s2, 'rows', 0, 2)
    sync(a, b)
    expect(at(a, 6, 0)).toBe('14')
  })
})

describe('持ち方の決まり', () => {
  test('新しいシートは 100 行 × 26 列（S20）。入力は型つきの値と数の形で入る', () => {
    const doc = new Y.Doc()
    const sid = addSheet(doc, 'S')
    const sv = readBookView(doc).sheets[0]
    expect([sv.rows.live.length, sv.cols.live.length]).toEqual([100, 26])
    input(doc, sid, 0, 0, '¥1,000')
    const key = cellKey(sv.rows.live[0], sv.cols.live[0])
    expect(cellsKv(doc, sid).get(key)).toEqual({ v: 1000 })
    expect(formatsKv(doc, sid)?.get(key)).toBe('"¥"#,##0')
    expect(values(doc)[0][0][0]).toBe('¥1,000')
  })

  test('シートの外への入力: 上限の内は needs_growth、越えると ref_out_of_range（書かない）', () => {
    const doc = new Y.Doc()
    const sid = addSheet(doc, 'S', 3, 3)
    expect(setInput(doc, sid, 5, 0, '1')).toEqual({
      ok: false,
      error: { code: 'needs_growth', grow: [{ sheetId: sid, rows: 6, cols: 3 }] },
    })
    expect(setInput(doc, sid, 0, 0, '=A9')).toMatchObject({ ok: false, error: { code: 'needs_growth' } })
    expect(setInput(doc, sid, 10_000, 0, '1')).toMatchObject({ ok: false, error: { code: 'ref_out_of_range' } })
    expect(cellsKv(doc, sid).size).toBe(0)
  })

  test('1つの書き込み（setCells）は、同じキーを2つ足さない（部屋が断る形を作らない）', () => {
    const doc = new Y.Doc()
    const sid = addSheet(doc, 'S', 3, 3)
    let added = 0
    doc.on('update', (u: Uint8Array) => {
      const d = new Y.Doc()
      Y.applyUpdate(d, u)
      added = Y.decodeUpdate(u).structs.length
      d.destroy()
    })
    setCells(doc, sid, [
      { row: 0, col: 0, cell: { v: 1 } },
      { row: 0, col: 0, cell: { v: 2 } },
      { row: 0, col: 1, cell: { v: 3 } },
      { row: 0, col: 1, cell: null },
    ])
    const kv = cellsKv(doc, sid)
    expect(kv.liveCount()).toBe(1)
    expect([...kv.entries()].map(([, v]) => v)).toEqual([{ v: 2 }])
    expect(added).toBeGreaterThan(0)
  })

  test('行を消すと、その行のセルも消える（生きた項目が減る）', () => {
    const doc = new Y.Doc()
    const sid = addSheet(doc, 'S', 3, 3)
    for (let c = 0; c < 3; c++) input(doc, sid, 1, c, String(c))
    expect(cellsKv(doc, sid).liveCount()).toBe(3)
    deleteAxis(doc, sid, 'rows', 1, 1)
    expect(cellsKv(doc, sid).liveCount()).toBe(0)
  })

  test('構造の数（6.2 の1）: エージェントが1,000セルを13回書き直す ≒ 0%、1人が1,000セルをランダムに1万回 ≦ 20%（読み直した後）', () => {
    const reload = (d: Y.Doc) => {
      const x = new Y.Doc()
      Y.applyUpdate(x, Y.encodeStateAsUpdate(d))
      return countStructs(x)
    }
    const agent = new Y.Doc()
    const sa = addSheet(agent, 'S', 100, 10)
    const all = (k: number) => {
      const w = []
      for (let r = 0; r < 100; r++)
        for (let c = 0; c < 10; c++) w.push({ row: r, col: c, cell: { v: k * 10_000 + r * 10 + c } })
      return w
    }
    setCells(agent, sa, all(0))
    const before = reload(agent)
    for (let k = 1; k <= 13; k++) setCells(agent, sa, all(k))
    const agentRatio = (reload(agent) - before) / 13_000
    const one = new Y.Doc()
    const so = addSheet(one, 'S', 100, 10)
    setCells(one, so, all(0))
    const before1 = reload(one)
    const rand = seededRandom(9)
    for (let i = 0; i < 10_000; i++)
      setCells(one, so, [{ row: Math.floor(rand() * 100), col: Math.floor(rand() * 10), cell: { v: i } }])
    const oneRatio = (reload(one) - before1) / 10_000
    console.log(`[structs] エージェント ${(agentRatio * 100).toFixed(2)}%、1人 ${(oneRatio * 100).toFixed(2)}%`)
    expect(agentRatio).toBeLessThan(0.01)
    expect(oneRatio).toBeLessThanOrEqual(0.2)
    expect(cellsKv(agent, sa).liveCount()).toBe(1000)
  })

  test('値と形の取り合い: 1人が形だけを変え、同時に別の人が値を書いても、値は消えない（50 回。レビュー 2往復めの追記の中2）', () => {
    let lost = 0
    for (let i = 0; i < 50; i++) {
      const a = new Y.Doc()
      const b = new Y.Doc()
      const sid = addSheet(a, 'S', 2, 2)
      input(a, sid, 0, 0, '100')
      sync(a, b)
      if (i % 2) {
        setFormats(a, sid, [{ row: 0, col: 0, numFmt: { kind: 'currency' } }])
        input(b, sid, 0, 0, '200')
      } else {
        input(b, sid, 0, 0, '200')
        setFormats(a, sid, [{ row: 0, col: 0, numFmt: { kind: 'currency' } }])
      }
      sync(a, b)
      if (values(a)[0][0][0] !== '¥200' || values(b)[0][0][0] !== '¥200') lost++
    }
    expect(lost).toBe(0)
  })

  test('値だけを打っても、前の形は残る。¥ で打つと値と形が同じ取引で入る。形だけのセルは空として読む', () => {
    const doc = new Y.Doc()
    const sid = addSheet(doc, 'S', 2, 2)
    setFormats(doc, sid, [{ row: 0, col: 0, numFmt: { kind: 'currency' } }])
    expect(readA1Book(doc).sheets[0].cells).toEqual([])
    input(doc, sid, 0, 0, '1500')
    expect(values(doc)[0][0][0]).toBe('¥1,500')
    let updates = 0
    doc.on('update', () => updates++)
    input(doc, sid, 1, 1, '¥2,000')
    expect(updates).toBe(1)
    expect(values(doc)[0][1][1]).toBe('¥2,000')
    setFormats(doc, sid, [{ row: 0, col: 0, numFmt: null }])
    expect(values(doc)[0][0][0]).toBe('1500')
  })

  test('悪い画面が入れた形でも、読む側は落ちない（そのシート・セルを読み飛ばす）', () => {
    const bad: [string, (s: Y.Map<unknown>, key: string) => void][] = [
      ['cells を消す', (s) => s.delete('cells')],
      ["cells を文字 'x' に", (s) => s.set('cells', 'x')],
      ['cells を Y.Map に', (s) => s.set('cells', new Y.Map())],
      [
        '式の形が違う {f:123, refs:"x"}',
        (s, key) => YKV.of(s.get('cells') as Y.Array<unknown>).set(key, { f: 123, refs: 'x' }),
      ],
      [
        '値が Infinity',
        (s, key) => YKV.of(s.get('cells') as Y.Array<unknown>).set(key, { v: Number.POSITIVE_INFINITY }),
      ],
      ['値がオブジェクト', (s, key) => YKV.of(s.get('cells') as Y.Array<unknown>).set(key, { v: { a: 1 } })],
      ['検査を通らない式', (s, key) => YKV.of(s.get('cells') as Y.Array<unknown>).set(key, { f: '=RAND()', refs: [] })],
      ['余計なキー', (s, key) => YKV.of(s.get('cells') as Y.Array<unknown>).set(key, { v: 1, n: 5 })],
      ['知らない数の形', (s, key) => YKV.of(s.get('formats') as Y.Array<unknown>).set(key, '[$¥-411]0')],
      ['formats が文字', (s) => s.set('formats', 'x')],
    ]
    for (const [name, spoil] of bad) {
      const doc = new Y.Doc()
      const good = addSheet(doc, 'Good', 2, 2)
      const sid = addSheet(doc, 'Bad', 2, 2)
      input(doc, good, 0, 0, '7')
      input(doc, sid, 0, 0, '5')
      const sv = readBookView(doc).byId.get(sid)!
      spoil(sheetsMap(doc).get(sid)!, cellKey(sv.rows.live[0], sv.cols.live[0]))
      let book: ReturnType<typeof readA1Book> | undefined
      expect(() => {
        book = readA1Book(doc)
      }, name).not.toThrow()
      const m = LiveSheetModel.build(book!, NOW)
      expect(m.formatted(0, 0, 0), name).toBe('7') // ほかのシートは読める
      m.free()
    }
  })

  test('保存して読み直しても、同じ値（新しく入る人）', () => {
    const { a, sid } = base()
    input(a, sid, 6, 1, '=SUM(A1:A5)')
    const c = new Y.Doc()
    Y.applyUpdate(c, Y.encodeStateAsUpdate(a))
    expect(values(c)).toEqual(values(a))
    expect(sheetsMap(c).size).toBe(1)
  })
})

// ---------------------------------------------------------------- 乱数の場面（3人＋部屋）

const SEEDS = Number(process.env.TS1_CONC_SEEDS ?? 40)
const STEPS = Number(process.env.TS1_CONC_STEPS ?? 80)

interface World {
  room: Y.Doc
  clients: Y.Doc[]
  pointers: Pointer[]
  /** セル → 誰かが書いた全部（値も式も）。 */
  written: Map<string, Set<string>>
  rand: () => number
  next: () => number
}

const kvs = (doc: Y.Doc) => readBookView(doc).sheets.map((s) => cellsKv(doc, s.id))

/**
 * 1人の変更を部屋へ送り、部屋が当てて片づけ、その人に部屋の今を返す（片づけるのは部屋だけ）。`clean = false` は、部屋が
 * 片づける前に配る場面（配るのが片づけより先に届く）。
 */
function deliver(w: World, c: Y.Doc, clean = true) {
  Y.applyUpdate(w.room, Y.encodeStateAsUpdate(c, Y.encodeStateVector(w.room)))
  if (clean) roomCleanup(w)
  Y.applyUpdate(c, Y.encodeStateAsUpdate(w.room, Y.encodeStateVector(c)))
}

function roomCleanup(w: World) {
  for (const kv of kvs(w.room)) {
    const u = kv.cleanupUpdate()
    if (u) Y.applyUpdate(w.room, u)
  }
}

const recordOf = (doc: Y.Doc, sid: string, key: string): CellRecord | undefined => {
  try {
    return cellsKv(doc, sid).get(key)
  } catch {
    return undefined
  }
}
const cellOnly = (rec: CellRecord | undefined) => rec

/** setCells と同じく書き、そのセルに書いたもの（値も式も。空にしたら ''）を控える。 */
function put(w: World, d: Y.Doc, sid: string, writes: { row: number; col: number; cell: CellRecord | null }[]) {
  const sv = readBookView(d).byId.get(sid)!
  for (const x of writes) {
    const key = cellKey(sv.rows.live[x.row], sv.cols.live[x.col])
    const all = w.written.get(`${sid}|${key}`) ?? new Set()
    all.add(x.cell === null ? '' : JSON.stringify(x.cell))
    w.written.set(`${sid}|${key}`, all)
  }
  setCells(d, sid, writes)
}

function act(w: World, d: Y.Doc) {
  const { rand } = w
  const pick = (k: number) => Math.floor(rand() * k)
  const view = readBookView(d)
  const sv = view.sheets[pick(view.sheets.length)]
  const axis: AxisName = rand() < 0.5 ? 'rows' : 'cols'
  const n = sv[axis].live.length
  const op = rand()
  if (op < 0.03 && n > 3) deleteAxis(d, sv.id, axis, pick(n), 1)
  else if (op < 0.12) {
    const ids = insertAxis(d, sv.id, axis, pick(n + 1), 1 + pick(2))
    const v2 = readBookView(d).byId.get(sv.id)!
    const writes = []
    for (const id of ids) {
      const idx = v2[axis].index.get(id)!
      const other = axis === 'rows' ? v2.cols.live.length : v2.rows.live.length
      for (let k = 0; k < other; k++)
        if (rand() < 0.7)
          writes.push({ row: axis === 'rows' ? idx : k, col: axis === 'rows' ? k : idx, cell: { v: w.next() } })
    }
    put(w, d, sv.id, writes)
  } else if (op < 0.2 && n > 2) {
    const from = pick(n)
    moveAxis(d, sv.id, axis, from, 1 + pick(Math.min(2, n - from)), pick(n + 1))
  } else if (op < 0.22) {
    renameSheet(d, sv.id, `${sv.name.startsWith('My') ? 'Sheet' : 'My Sheet'} ${pick(9)}`)
  } else if (op < 0.225 && view.sheets.length > 1) {
    deleteSheet(d, sv.id)
  } else if (op < 0.29) {
    // 数の形だけを変える（値に触らない）。表示の値が変わらない形（標準・数・通貨）だけ（答え合わせは ¥ と , を外して比べる）。
    const kinds = [null, { kind: 'number' as const }, { kind: 'currency' as const }]
    setFormats(d, sv.id, [{ row: pick(sv.rows.live.length), col: pick(sv.cols.live.length), numFmt: kinds[pick(3)] }])
  } else if (op < 0.32) {
    put(w, d, sv.id, [{ row: pick(sv.rows.live.length), col: pick(sv.cols.live.length), cell: null }])
  } else if (op < 0.5) {
    put(w, d, sv.id, [{ row: pick(sv.rows.live.length), col: pick(sv.cols.live.length), cell: { v: w.next() } }])
  } else writeFormula(w, d)
}

function writeFormula(w: World, d: Y.Doc) {
  const { rand } = w
  const pick = (k: number) => Math.floor(rand() * k)
  const view = readBookView(d)
  const here = view.sheets[pick(view.sheets.length)]
  const there = rand() < 0.3 ? view.sheets[pick(view.sheets.length)] : here
  const R = there.rows.live.length
  const C = there.cols.live.length
  const isValue = (r: number, c: number) => {
    const rec = recordOf(d, there.id, cellKey(there.rows.live[r], there.cols.live[c]))
    return rec !== undefined && 'v' in rec
  }
  const valueCell = (): [number, number] => {
    for (let t = 0; t < 20; t++) {
      const p: [number, number] = [pick(R), pick(C)]
      if (isValue(...p)) return p
    }
    return [pick(R), pick(C)]
  }
  const a1 = (r: number, c: number) =>
    `${rand() < 0.3 ? '$' : ''}${numberToCol(c + 1)}${rand() < 0.3 ? '$' : ''}${r + 1}`
  const prefix = there.id === here.id ? '' : `${quoteSheet(there.name)}!`
  const kind = rand()
  let text: string
  let target: Target
  let inside: (r: number, c: number) => boolean
  if (kind < 0.45) {
    const [tr, tc] = valueCell()
    text = `=${prefix}${a1(tr, tc)}`
    target = { k: 'cell', sheetId: there.id, r: there.rows.live[tr], c: there.cols.live[tc] }
    inside = (r, c) => r === tr && c === tc
  } else if (kind < 0.85) {
    const [r1, c1] = valueCell()
    const [r2, c2] = [pick(R), pick(C)]
    text = `=SUM(${prefix}${a1(r1, c1)}:${a1(r2, c2)})`
    target = {
      k: 'range',
      sheetId: there.id,
      r1: there.rows.live[r1],
      c1: there.cols.live[c1],
      r2: there.rows.live[r2],
      c2: there.cols.live[c2],
    }
    inside = (r, c) => r >= Math.min(r1, r2) && r <= Math.max(r1, r2) && c >= Math.min(c1, c2) && c <= Math.max(c1, c2)
  } else if (kind < 0.93) {
    const c1 = pick(C)
    const c2 = Math.min(C - 1, c1 + pick(2))
    text = `=SUM(${prefix}${numberToCol(c1 + 1)}:${numberToCol(c2 + 1)})`
    target = { k: 'cols', sheetId: there.id, c1: there.cols.live[c1], c2: there.cols.live[c2] }
    inside = (_r, c) => c >= c1 && c <= c2
  } else {
    const r1 = pick(R)
    text = `=SUM(${prefix}${r1 + 1}:${r1 + 1})`
    target = { k: 'rows', sheetId: there.id, r1: there.rows.live[r1], r2: there.rows.live[r1] }
    inside = (r) => r === r1
  }
  // 式は、指す範囲の外で、ほかの生きた式が指していない所に置く（incremental.test.ts と同じ理由）。
  const targeted = (rowId: string, colId: string) =>
    w.pointers.some((p) => {
      if (p.target.sheetId !== here.id) return false
      if (JSON.stringify(cellOnly(recordOf(d, p.sheetId, p.key))) !== p.written) return false
      const t = p.target
      const ax = (all: readonly string[], x: string, y: string, id: string) => {
        const [i, j, k] = [all.indexOf(x), all.indexOf(y), all.indexOf(id)]
        return k >= Math.min(i, j) && k <= Math.max(i, j)
      }
      if (t.k === 'cell') return t.r === rowId && t.c === colId
      if (t.k === 'range') return ax(here.rows.all, t.r1, t.r2, rowId) && ax(here.cols.all, t.c1, t.c2, colId)
      if (t.k === 'cols') return ax(here.cols.all, t.c1, t.c2, colId)
      return ax(here.rows.all, t.r1, t.r2, rowId)
    })
  let r = pick(here.rows.live.length)
  let c = pick(here.cols.live.length)
  for (
    let t = 0;
    t < 30 && ((here.id === there.id && inside(r, c)) || targeted(here.rows.live[r], here.cols.live[c]));
    t++
  ) {
    r = pick(here.rows.live.length)
    c = pick(here.cols.live.length)
  }
  const res = setInput(d, here.id, r, c, text)
  if (!res.ok) throw new Error(`${text}: ${JSON.stringify(res.error)}`)
  const key = cellKey(here.rows.live[r], here.cols.live[c])
  const written = JSON.stringify(cellOnly(recordOf(d, here.id, key)))
  w.pointers.push({ sheetId: here.id, key, written, target })
  const all = w.written.get(`${here.id}|${key}`) ?? new Set()
  all.add(written)
  w.written.set(`${here.id}|${key}`, all)
}

describe('乱数の場面: 3人＋部屋（片づけは部屋だけ）', () => {
  test(`${SEEDS} 通り × ${STEPS} 手`, { timeout: 300_000 }, () => {
    let total: Counts = emptyCounts()
    const failures: string[] = []
    let dupSeen = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rand = seededRandom(seed * 104729)
      let v = 1
      const room = new Y.Doc()
      const s1 = addSheet(room, 'Sheet1', 9, 6, rand)
      const s2 = addSheet(room, 'My Sheet', 6, 4, rand)
      const s3 = addSheet(room, 'Extra', 4, 3, rand)
      // 全部のセルに重ならない値。
      const clients = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
      const w: World = { room, clients, pointers: [], written: new Map(), rand, next: () => 10_000 + v++ }
      for (const sid of [s1, s2, s3]) {
        const sv = readBookView(room).byId.get(sid)!
        const writes = []
        for (let r = 0; r < sv.rows.live.length; r++)
          for (let c = 0; c < sv.cols.live.length; c++) writes.push({ row: r, col: c, cell: { v: v++ } })
        put(w, room, sid, writes)
      }
      for (const c of clients) Y.applyUpdate(c, Y.encodeStateAsUpdate(room))
      // 1人目の画面は、少しずつ当てる（手がかり無し。同期で何が変わったかは分からない）。
      let live = LiveSheetModel.build(readA1Book(clients[0]), NOW)
      for (let s = 0; s < STEPS; s++) {
        const who = Math.floor(rand() * 3)
        if (rand() < 0.1) {
          // 取り合い: 2人が、同期の前に同じセルへ値を書く（配列に同じキーが2つ生きる。後ろが勝つ。片づけは部屋だけ）。
          // 先に全員をそろえる（違うのは、取り合ったセルだけにする）。
          for (let round = 0; round < 2; round++) for (const c of clients) deliver(w, c)
          const other = (who + 1 + Math.floor(rand() * 2)) % 3
          const view = readBookView(clients[who])
          const sv = view.sheets[Math.floor(rand() * view.sheets.length)]
          const ov = readBookView(clients[other]).byId.get(sv.id)
          if (ov) {
            const rowId = sv.rows.live[Math.floor(rand() * sv.rows.live.length)]
            const colId = sv.cols.live[Math.floor(rand() * sv.cols.live.length)]
            for (const [doc, vw] of [
              [clients[who], sv],
              [clients[other], ov],
            ] as const) {
              const r = vw.rows.index.get(rowId)
              const c = vw.cols.index.get(colId)
              if (r === undefined || c === undefined) continue
              // 半分は、2人目が値でなく形だけを変える（値と形の取り合い。値は消えないこと）。
              if (doc === clients[other] && rand() < 0.5)
                setFormats(doc, sv.id, [{ row: r, col: c, numFmt: { kind: 'currency' } }])
              else put(w, doc, sv.id, [{ row: r, col: c, cell: { v: w.next() } }])
            }
          }
          // 部屋は2人の書き込みを当て、片づける前に全員へ配る。全員が、重なりを同じに読む（後ろが勝つ）。
          deliver(w, clients[who], false)
          deliver(w, clients[other], false)
          for (const c of clients) Y.applyUpdate(c, Y.encodeStateAsUpdate(room, Y.encodeStateVector(c)))
          for (const c of clients) for (const kv of kvs(c)) dupSeen += kv.duplicateKeys().length
          const reads = clients.map((c) => JSON.stringify(readA1Book(c)))
          if (reads.some((x) => x !== reads[0])) failures.push(`seed ${seed} step ${s}: duplicates read differently`)
          if (rand() < 0.5) roomCleanup(w)
        } else act(w, clients[who])
        if (rand() < 0.35) deliver(w, clients[Math.floor(rand() * 3)])
        for (const c of clients) for (const kv of kvs(c)) dupSeen += kv.duplicateKeys().length
        live = live.update(readA1Book(clients[0]), NOW).model
      }
      // 全員を同期（部屋を通して2周）。
      for (let round = 0; round < 2; round++) for (const c of clients) deliver(w, c)
      const books = clients.map((c) => JSON.stringify(readA1Book(c)))
      if (books.some((b) => b !== books[0])) failures.push(`seed ${seed}: A1 books differ`)
      expect(JSON.stringify(readA1Book(room))).toBe(books[0])
      const snaps = clients.map(values)
      for (const s of snaps.slice(1))
        if (JSON.stringify(s) !== JSON.stringify(snaps[0])) failures.push(`seed ${seed}: values differ`)
      // 部屋が片づけた後は、重なりが残らない。速い読み手と、公開の口だけの遅い読み手が同じ。
      for (const doc of [room, ...clients])
        for (const sv of readBookView(doc).sheets) {
          const kv = cellsKv(doc, sv.id)
          if (kv.duplicateKeys().length) failures.push(`seed ${seed}: duplicates left`)
          const arr = sheetsMap(doc).get(sv.id)!.get('cells') as Y.Array<unknown>
          const slow = slowRead<CellRecord>(arr)
          if (JSON.stringify([...slow].sort()) !== JSON.stringify([...kv.entries()].sort()))
            failures.push(`seed ${seed}: slow reader differs`)
          expect(YKV.of<CellRecord>(arr) === kv).toBe(true)
        }
      // 少しずつ当てた1人目の画面 ＝ 作り直し。
      live = live.update(readA1Book(clients[0]), NOW).model
      const fresh = LiveSheetModel.build(readA1Book(clients[0]), NOW)
      if (JSON.stringify(live.values()) !== JSON.stringify(fresh.values()))
        failures.push(`seed ${seed}: incremental differs`)
      fresh.free()
      // 指した先の答え合わせ（部屋の正で）。
      const view = readBookView(room)
      const counts = verifyPointers(
        view,
        w.pointers,
        (sid, key) => cellOnly(recordOf(room, sid, key)) as never,
        (sid, key) => ({ all: w.written.get(`${sid}|${key}`) ?? new Set() }),
        (si, r, c) => live.formatted(si, r, c).replace(/[¥,]/g, ''),
        (msg) => failures.push(`seed ${seed}: ${msg}`),
      )
      total = addCounts(total, counts)
      live.free()
    }
    console.log(
      `[concurrency] 確かめ ${total.checks}（空でない ${total.nonEmpty}、${((100 * total.nonEmpty) / total.checks).toFixed(1)}%。#REF! ${total.ref}、空 ${total.empty}）` +
        ` 飛ばした: ${JSON.stringify(total.skipped)}、途中で見た重なり ${dupSeen}`,
    )
    expect(failures.slice(0, 10)).toEqual([])
    expect(total.skipped.unexpected).toBe(0)
    expect(total.skipped.no_pointer).toBe(0)
    expect(total.checks).toBeGreaterThan(SEEDS * 10)
    expect(total.nonEmpty / total.checks).toBeGreaterThanOrEqual(0.8)
  })
})
