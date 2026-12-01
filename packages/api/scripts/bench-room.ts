// T1-4c: 部屋の計測（SPEC 10.2 の T1-4c、6.1 の上限の案、10.3 の「部屋のメモリーの実測」）。
//
// 使い方（リポジトリの根から）:
//   bun packages/api/scripts/bench-room.ts                       workerd（`wrangler dev --local`）で全部
//   bun packages/api/scripts/bench-room.ts --engine bun          bun（JavaScriptCore）で参考の数字
//   主な指定: --sizes 1,5,10,20  --shapes block,frag,fine  --people-shape frag  --runs 3  --people 1,5,10,20  --people-sizes 1,5,20
//             --only load,people,hibernation,board  --hib-sizes 1,20  --board-counts 1000,5000  --max-board-elements 1000000  --max-doc-mib 20（0 = 本体の上限）  --port 8861  --out <結果の JSON>
//
// 何を測るか（workerd）:
//   1. 大きい文書（1・5・10・20 MiB）を部屋に入れる（部屋が作った更新の入口 = 確かめる → 保存 → 当てる → 配る）。
//   2. 部屋を落として、保存から読み込む時間（中央値）。読んだ行・書いた行。
//   3. メモリー: V8 のヒープ（インスペクターの Runtime.getHeapUsage。ごみ集めの後）。読み込んだだけ（文書1つ）と、
//      最初の書き込みの後（当てられるかを試す「写し」を含む）。ArrayBuffer の中身（backingStorageSize）も別に読む。
//   4. まとめ（compact）の時間と行、版の写し（manual）と復元（restore）の時間とメモリー。
//   5. 同時の人数（1・5・10・20）: 冷えた部屋に一斉につないで、全員が文書を受け取るまでの時間。1人が打った1文字が
//      全員に届くまでの時間。1文字ごとの読んだ行・書いた行。しばらく黙った後に部屋が起き直すか。
// 時刻は呼ぶ側（bun）で測る（workerd の中の時計は、入出力の間しか進まないため）。
//
// 文書の形は2つ:
//   block  1人が大きく貼り付けた形（構造が少ない。いちばん軽い）。
//   frag   32人が交互に短い文（平均16文字）を書き、ときどき消した形（構造が多い。重い側の現実的な形）。
//   fine   32人が交互に1〜3文字ずつ書いた形（極端に細切れ。同じ段落を何人かが同時に打ち続けた場合）。
// ボード（T3a-2。`--only board --board-counts 1000,2500,5000,10000,18000`）: 要素の数ごとに、部屋に入れる（全部の要素を
//   部屋の検査に通す）・保存から読み込む・1つ動かす・1つ足す（要素の数を数える）・読むだけの口・版の写しと復元の時間と
//   メモリー。要素は付箋（四角と中の文字。日本語 8〜40字）4割ずつ、矢印1割、手書き（点 40）1割。32人が交互に書き、
//   2割を2回動かし、5% を消した印にする。測るときは要素の数の上限を `--max-board-elements`（既定 100万）で外す。
// 文字は日本語（UTF-8 で3バイト、V8 の中では1文字2バイト）。
//
// 計測の Worker は scripts/bench-room/（このスクリプトだけが使う。本体の入口からは届かない）。
// 一時ファイル: $TMPDIR/bench-room-*（終わったら消す。文書の作り置きは --keep-cache のときだけ残す）。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'
import { boardKv } from '@app/board'
import * as Y from 'yjs'

const MIB = 1024 * 1024
const API_DIR = join(import.meta.dir, '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'scripts/bench-room/wrangler.jsonc'
const BODY = 'body' // DOC_TEXT_FIELD
const RULES_VERSION = 1 // ROOM_RULES_VERSION
/** 20 MiB の文書は、上限（20 MiB）の直前にする（少しでも書き込めるように 256 KiB 空ける）。 */
const sizeBytes = (mib: number) => (mib >= 20 ? mib * MIB - 256 * 1024 : mib * MIB)

// ---- 引数 --------------------------------------------------------------------------------------

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const list = (s: string) => s.split(',').filter(Boolean)
const ENGINE = arg('engine', 'workerd')
const SIZES = list(arg('sizes', '1,5,10,20')).map(Number)
const SHAPES = list(arg('shapes', 'block,frag')) as Shape[]
const PEOPLE_SHAPE = arg('people-shape', 'frag') as Shape
const RUNS = Number(arg('runs', '3'))
const PEOPLE = list(arg('people', '1,5,10,20')).map(Number)
const PEOPLE_SIZES = list(arg('people-sizes', '1,5,20')).map(Number)
const HIB_SIZES = list(arg('hib-sizes', '1,20')).map(Number)
const ONLY = new Set(list(arg('only', 'load,people')))
const KEEP_CACHE = process.argv.includes('--keep-cache')
const OUT = arg('out', '')
const BOARD_COUNTS = list(arg('board-counts', '1000,2500,5000,10000,18000')).map(Number)
const AVOID_PORTS = new Set([8797, 9397])

type Shape = 'block' | 'frag' | 'fine'

const results: Record<string, unknown>[] = []
function record(row: Record<string, unknown>) {
  const withLoad = { ...row, load1: Number(loadavg()[0].toFixed(2)) }
  results.push(withLoad)
  console.log(JSON.stringify(withLoad))
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? Number.NaN : s[Math.floor((s.length - 1) / 2)]
}
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? Number.NaN : s[Math.min(s.length - 1, Math.floor(s.length * p))]
}
const mib = (n: number) => Number((n / MIB).toFixed(1))
const ms = (n: number) => Number(n.toFixed(1))
const sleep = (t: number) => new Promise((r) => setTimeout(r, t))

// ---- 文書を作る ---------------------------------------------------------------------------------

// 再現できる乱数（mulberry32）。
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const POOL =
  'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんがぎぐげござじずぜぞだでどばびぶべぼ' +
  '日本語文書共有同時編集会議資料計画予定結果報告確認変更追加削除保存読込時間記録設定画面利用者部屋版写復元上限測定。、'
function text(rand: () => number, n: number): string {
  let s = ''
  for (let i = 0; i < n; i++) s += POOL[Math.floor(rand() * POOL.length)]
  return s
}

const CACHE = join(tmpdir(), 'bench-room-cache')

/** 文書を作る（作り置きがあれば読む）。返すのは、文書の全体（Yjs の update v1）。 */
function makeDoc(shape: Shape, sizeMib: number): Uint8Array {
  const file = join(CACHE, `${shape}-${sizeMib}.bin`)
  if (existsSync(file)) return new Uint8Array(readFileSync(file))
  const target = sizeBytes(sizeMib)
  const doc = new Y.Doc()
  const body = doc.getText(BODY)
  const rand = rng(sizeMib * 1000 + (shape === 'block' ? 3 : 7))
  const runLength = shape === 'fine' ? () => 1 + Math.floor(rand() * 3) : () => 4 + Math.floor(rand() * 25)
  if (shape === 'block') {
    // 1人が 64Ki 文字ずつ貼り付けた形。1文字は3バイト。
    doc.clientID = 1
    let written = 0
    while (written < target - 64) {
      const chars = Math.min(65536, Math.floor((target - written - 64) / 3))
      if (chars <= 0) break
      body.insert(body.length, text(rand, chars))
      written += chars * 3
    }
  } else {
    // 32人が交互に、平均16文字を末尾に足す。20回に1回、末尾の近くの数文字を消す。
    // 大きさは、ときどき測る（近づいたら細かく）。目標を越えるのは、最後の数百回の分（数十 KiB）まで。
    const stop = target - 32 * 1024
    let runs = 0
    let nextCheck = 20000
    for (;;) {
      doc.clientID = 1000 + (runs % 32)
      body.insert(body.length, text(rand, runLength()))
      runs++
      if (runs % 20 === 0) {
        const len = body.length
        const at = Math.max(0, len - 1 - Math.floor(rand() * 200))
        body.delete(at, Math.min(1 + Math.floor(rand() * 8), len - at))
      }
      if (runs === nextCheck) {
        const now = Y.encodeStateAsUpdate(doc).byteLength
        if (now >= stop) break
        nextCheck = runs + Math.max(500, Math.floor(((stop - now) / (now / runs)) * 0.9))
      }
    }
  }
  const bytes = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  mkdirSync(CACHE, { recursive: true })
  writeFileSync(file, bytes)
  return bytes
}

/** 文書の数（構造の数・文字の数）。 */
function describeDoc(bytes: Uint8Array) {
  const decoded = Y.decodeUpdate(bytes)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  const chars = doc.getText(BODY).length
  doc.destroy()
  let deleteRanges = 0
  for (const ranges of decoded.ds.clients.values()) deleteRanges += ranges.length
  return { bytes: bytes.byteLength, structs: decoded.structs.length, chars, deleteRanges }
}

/** 部屋の文書の写し（呼ぶ側）。小さい書き込みを作るのに使う。 */
class Mirror {
  readonly doc = new Y.Doc()
  readonly body = this.doc.getText(BODY)
  constructor(bytes: Uint8Array) {
    Y.applyUpdate(this.doc, bytes)
    this.doc.clientID = 777_000 + Math.floor(Math.random() * 1000)
  }
  /**
   * 1つの取引の更新を取り出す（画面の provider と同じく、Yjs の update の合図の中身）。
   * `encodeStateAsUpdate(doc, 前の状態)` は、文書全体の「消した印」を毎回含むので使わない
   * （消した印の多い文書では、1文字の更新が数十 KiB になってしまう）。
   */
  #capture(change: () => void): Uint8Array {
    let out: Uint8Array | null = null
    const take = (u: Uint8Array) => {
      out = u
    }
    this.doc.on('update', take)
    try {
      this.doc.transact(change)
    } finally {
      this.doc.off('update', take)
    }
    if (!out) throw new Error('no update')
    return out
  }
  /** 末尾に文字を足す更新。 */
  append(s: string): Uint8Array {
    return this.#capture(() => this.body.insert(this.body.length, s))
  }
  /** 真ん中の share の割合を消し、新しい文字を addChars だけ足す更新（版の復元の前の「大きな変更」）。 */
  bigEdit(share: number, addChars: number): Uint8Array {
    const len = this.body.length
    const count = Math.floor(len * share)
    const at = Math.floor((len - count) / 2)
    return this.#capture(() => {
      this.body.delete(at, count)
      this.body.insert(at, text(rng(42), addChars))
    })
  }
  destroy() {
    this.doc.destroy()
  }
}

// ---- ボード（T3a-2） ------------------------------------------------------------------------------

/** Excalidraw の要素に近い形（`@app/board` の checkElement を通る）。 */
function boardElement(kind: 'rect' | 'text' | 'arrow' | 'free', id: string, i: number, rand: () => number) {
  const base = {
    id,
    x: (i % 100) * 220,
    y: Math.floor(i / 100) * 160,
    width: 200,
    height: 120,
    angle: 0,
    index: `a${i.toString(36).padStart(6, '0')}`,
    isDeleted: false,
    version: 1,
    versionNonce: Math.floor(rand() * 2 ** 31),
    seed: Math.floor(rand() * 2 ** 31),
    updated: 1_800_000_000_000,
    strokeColor: '#1e1e1e',
    backgroundColor: '#F5E482',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    roundness: { type: 3, value: 14 },
    groupIds: [],
    frameId: null,
    boundElements: null,
    link: null,
    locked: false,
  }
  if (kind === 'rect') return { ...base, type: 'rectangle', boundElements: [{ id: `${id}t`, type: 'text' }] }
  if (kind === 'text') {
    const t = text(rand, 8 + Math.floor(rand() * 33))
    return {
      ...base,
      type: 'text',
      text: t,
      originalText: t,
      fontSize: 20,
      fontFamily: 2,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: id.slice(0, -1),
      autoResize: true,
      lineHeight: 1.25,
      backgroundColor: 'transparent',
      roundness: null,
    }
  }
  if (kind === 'arrow')
    return {
      ...base,
      type: 'arrow',
      points: [
        [0, 0],
        [180, 40],
      ],
      startBinding: { elementId: `e${Math.max(0, i - 4)}`, focus: 0, gap: 4 },
      endBinding: null,
      startArrowhead: null,
      endArrowhead: 'arrow',
      backgroundColor: 'transparent',
      roundness: { type: 2 },
    }
  const points: [number, number][] = []
  for (let k = 0; k < 40; k++) points.push([Math.round(rand() * 200), Math.round(rand() * 120)])
  return { ...base, type: 'freedraw', points, backgroundColor: 'transparent', roundness: null }
}

/** ボードの要素の読み書き（`@app/ykv` の配列の形。T3a-2b。前のマップの形と同じ名前の口）。 */
function elementsOf(doc: Y.Doc) {
  const kv = boardKv(doc)
  return {
    get: (id: string) => kv.get(id),
    set: (id: string, v: unknown) => kv.set(id, v),
    forEach: (fn: (v: unknown, k: string) => void) => {
      for (const [k, v] of kv.entries()) fn(v, k)
    },
  }
}

/** 要素 `count` 個のボード（作り置きがあれば読む）。 */
function makeBoard(count: number): Uint8Array {
  const file = join(CACHE, `board-kv-${count}.bin`) // 配列の形（T3a-2b）。前のマップの形の作り置きと分ける
  if (existsSync(file)) return new Uint8Array(readFileSync(file))
  const doc = new Y.Doc()
  const map = elementsOf(doc)
  const rand = rng(count)
  const ids: string[] = []
  let i = 0
  while (i < count) {
    doc.clientID = 2000 + (i % 32)
    const r = rand()
    if (r < 0.8 && i + 1 < count) {
      const id = `e${i}`
      map.set(id, boardElement('rect', id, i, rand))
      map.set(`${id}t`, boardElement('text', `${id}t`, i + 1, rand))
      ids.push(id, `${id}t`)
      i += 2
    } else {
      const id = `e${i}`
      map.set(id, boardElement(r < 0.9 ? 'arrow' : 'free', id, i, rand))
      ids.push(id)
      i++
    }
  }
  // 2割を2回動かす（ほかの人が）。5% を消した印にする。
  for (let round = 0; round < 2; round++) {
    for (const id of ids) {
      if (rand() >= 0.2) continue
      doc.clientID = 3000 + Math.floor(rand() * 32)
      const cur = map.get(id) as { x: number; version: number }
      map.set(id, { ...cur, x: cur.x + 10, version: cur.version + 1 })
    }
  }
  for (const id of ids) {
    if (rand() >= 0.05) continue
    const cur = map.get(id) as { version: number }
    map.set(id, { ...cur, isDeleted: true, version: cur.version + 1 })
  }
  const bytes = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  mkdirSync(CACHE, { recursive: true })
  writeFileSync(file, bytes)
  return bytes
}

/** 部屋のボードの写し（呼ぶ側）。1つの取引の更新を取り出す。 */
class BoardMirror {
  readonly doc = new Y.Doc()
  readonly map = elementsOf(this.doc)
  constructor(bytes: Uint8Array) {
    Y.applyUpdate(this.doc, bytes)
    this.doc.clientID = 888_000 + Math.floor(Math.random() * 1000)
  }
  #capture(change: () => void): Uint8Array {
    let out: Uint8Array | null = null
    const take = (u: Uint8Array) => {
      out = u
    }
    this.doc.on('update', take)
    try {
      this.doc.transact(change)
    } finally {
      this.doc.off('update', take)
    }
    if (!out) throw new Error('no update')
    return out
  }
  live(): string[] {
    const out: string[] = []
    this.map.forEach((v, k) => {
      if (!(v as { isDeleted?: boolean }).isDeleted) out.push(k)
    })
    return out
  }
  move(id: string, dx = 5): Uint8Array {
    return this.#capture(() => {
      const cur = this.map.get(id) as { x: number; version: number }
      this.map.set(id, { ...cur, x: cur.x + dx, version: cur.version + 1 })
    })
  }
  add(id: string): Uint8Array {
    return this.#capture(() => this.map.set(id, boardElement('rect', id, 0, rng(9))))
  }
  /** `share` の割合の生きた要素を動かす（版の復元の前の「大きな変更」）。 */
  moveMany(share: number): Uint8Array {
    const live = this.live()
    const n = Math.floor(live.length * share)
    return this.#capture(() => {
      for (const id of live.slice(0, n)) {
        const cur = this.map.get(id) as { x: number; version: number }
        this.map.set(id, { ...cur, x: cur.x + 1000, version: cur.version + 1 })
      }
    })
  }
  destroy() {
    this.doc.destroy()
  }
}

// ---- bun（JavaScriptCore）での参考の数字 ----------------------------------------------------------

async function benchBun() {
  const { revertUpdate } = await import('../src/room/snapshot')
  const { heapStats } = await import('bun:jsc')
  // JavaScriptCore のヒープ（ごみ集めの後）。V8 とは物の大きさが違うので、参考として分けて書く。
  const heap = () => {
    Bun.gc(true)
    Bun.gc(true)
    return heapStats().heapSize
  }
  for (const shape of SHAPES) {
    for (const size of SIZES) {
      const bytes = makeDoc(shape, size)
      const info = describeDoc(bytes)
      // 1 MiB の行に分けて保存したものを読み込むのと同じ形（行をつないで1回当てる）。
      const rows: Uint8Array[] = []
      for (let i = 0; i < bytes.byteLength; i += MIB) rows.push(bytes.slice(i, i + MIB))
      const loads: number[] = []
      const probes: number[] = []
      let docHeap = 0
      let probeHeap = 0
      for (let r = 0; r < RUNS; r++) {
        const h0 = heap()
        const t0 = performance.now()
        const joined = new Uint8Array(bytes.byteLength)
        let off = 0
        for (const row of rows) {
          joined.set(row, off)
          off += row.byteLength
        }
        const doc = new Y.Doc()
        Y.applyUpdate(doc, joined)
        loads.push(performance.now() - t0)
        const h1 = heap()
        const t1 = performance.now()
        const probe = new Y.Doc()
        Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc))
        probes.push(performance.now() - t1)
        const h2 = heap()
        docHeap = h1 - h0
        probeHeap = h2 - h0
        probe.destroy()
        doc.destroy()
      }
      // 復元: 大きな変更（真ん中の10%を消して1%を足す）を、版（元の文書）に戻す更新を作る。
      const current = new Y.Doc()
      Y.applyUpdate(current, bytes)
      const mirror = new Mirror(bytes)
      Y.applyUpdate(current, mirror.bigEdit(0.1, Math.floor(info.chars * 0.01)))
      mirror.destroy()
      const h3 = heap()
      const t3 = performance.now()
      const update = revertUpdate(current, bytes)
      const restoreMs = performance.now() - t3
      const restorePeakApprox = heapStats().heapSize - h3
      current.destroy()
      record({
        engine: 'bun',
        shape,
        size,
        ...info,
        loadMs: ms(median(loads)),
        probeMs: ms(median(probes)),
        docHeapMiB: mib(docHeap),
        docAndProbeHeapMiB: mib(probeHeap),
        restoreMs: ms(restoreMs),
        restoreUpdateMiB: mib(update?.byteLength ?? 0),
        restoreHeapNoGcMiB: mib(restorePeakApprox),
      })
    }
  }
}

// ---- workerd -----------------------------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => (AVOID_PORTS.has(port) ? freePort().then(resolve, reject) : resolve(port)))
    })
  })
}

interface Server {
  base: string
  wsBase: string
  stop(): Promise<void>
  logs(): string
  cdp(method: string, params?: object): Promise<Record<string, unknown>>
}

async function startServer(stateDir: string): Promise<Server> {
  const port = Number(arg('port', '0')) || (await freePort())
  const inspector = port === Number(arg('port', '0')) ? port + 600 : await freePort()
  const base = `http://127.0.0.1:${port}`
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' }
  const migrate = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    { cwd: API_DIR, env },
  )
  if (migrate.exitCode !== 0) throw new Error(migrate.stderr.toString())
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
  const proc = Bun.spawn(
    [
      WRANGLER,
      'dev',
      '--local',
      '--config',
      CONFIG,
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspector),
      '--persist-to',
      stateDir,
      '--show-interactive-dev-session=false',
      '--log-level',
      'warn',
      '--var',
      `PUBLIC_ORIGIN:${base}`,
      '--var',
      `ROOM_TICKET_SECRET:${secret}`,
      '--var',
      `BENCH_MAX_DOC_MIB:${arg('max-doc-mib', '20')}`,
      '--var',
      `BENCH_MAX_BOARD_ELEMENTS:${arg('max-board-elements', '1000000')}`,
    ],
    { cwd: API_DIR, env, stdout: 'pipe', stderr: 'pipe' },
  )
  let log = ''
  const drain = async (s: ReadableStream<Uint8Array>) => {
    const d = new TextDecoder()
    for await (const c of s) log += d.decode(c, { stream: true })
  }
  void drain(proc.stdout)
  void drain(proc.stderr)
  for (let i = 0; ; i++) {
    if (proc.exitCode !== null) throw new Error(`wrangler dev exited: ${log}`)
    try {
      if ((await fetch(`${base}/api/health`)).ok) break
    } catch {}
    if (i > 300) throw new Error(`wrangler dev did not start: ${log}`)
    await sleep(200)
  }
  // インスペクター（Chrome DevTools Protocol）。
  const targets = (await (await fetch(`http://127.0.0.1:${inspector}/json/list`)).json()) as {
    webSocketDebuggerUrl: string
  }[]
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r)
    ws.addEventListener('error', j)
  })
  let next = 0
  const waiting = new Map<number, (v: Record<string, unknown>) => void>()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; result?: Record<string, unknown> }
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)?.(m.result ?? {})
      waiting.delete(m.id)
    }
  })
  const cdp = (method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next
      waiting.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  return {
    base,
    wsBase: base.replace(/^http/, 'ws'),
    logs: () => log,
    cdp,
    stop: async () => {
      ws.close()
      proc.kill()
      await proc.exited
    },
  }
}

interface Heap {
  used: number
  total: number
  backing: number
  embedder: number
}

async function heapOf(s: Server, gc: boolean): Promise<Heap> {
  if (gc) {
    for (let i = 0; i < 2; i++) {
      // workerd は、ごみ集めの頼みを、次に isolate が動くときに行う。要求を1つ送って促す。
      let done = false
      const p = s.cdp('HeapProfiler.collectGarbage').then(() => {
        done = true
      })
      while (!done) {
        await fetch(`${s.base}/api/health`)
        await Promise.race([p, sleep(50)])
      }
    }
  }
  const r = (await s.cdp('Runtime.getHeapUsage')) as {
    usedSize: number
    totalSize: number
    backingStorageSize?: number
    embedderHeapUsedSize?: number
  }
  return {
    used: r.usedSize,
    total: r.totalSize,
    backing: r.backingStorageSize ?? 0,
    embedder: r.embedderHeapUsedSize ?? 0,
  }
}

interface Tally {
  statements: number
  transactions: number
  rowsRead: number
  rowsWritten: number
  alarmWrites: number
}
interface OpResult {
  instance: string
  starts: number
  loads: number
  tally?: Tally
  result?: { ok: boolean; reason?: string; detail?: string; rev?: number; versionNo?: number }
  status?: number
}

async function op(
  s: Server,
  id: string,
  name: string,
  body?: Uint8Array | string,
): Promise<{ ms: number; r: OpResult }> {
  const t0 = performance.now()
  const res = await fetch(`${s.base}/bench/room/${name}?id=${id}`, {
    method: body === undefined ? 'GET' : 'POST',
    body,
  })
  const r = (await res.json()) as OpResult
  return { ms: performance.now() - t0, r }
}

async function cast(s: Server, editors = 0) {
  const res = await fetch(`${s.base}/bench/cast`, { method: 'POST', body: JSON.stringify({ editors }) })
  return (await res.json()) as { doc: string; owner: string; editors: string[] }
}

/** 部屋を落として、次の要求で保存から読み込み直させる。 */
async function dropRoom(s: Server, id: string) {
  await op(s, id, 'abort')
  await sleep(300)
}

const actor = (owner: string) => ({
  actorVia: 'session',
  actorUserId: owner,
  actorCredentialId: null,
  requestedBy: null,
})

async function benchLoad(s: Server) {
  for (const shape of SHAPES) {
    for (const size of SIZES) {
      const bytes = makeDoc(shape, size)
      const info = describeDoc(bytes)
      const { doc: id, owner } = await cast(s)
      const mirror = new Mirror(bytes)
      const h0 = await heapOf(s, true)
      // 1. 入れる（大きい貼り付け・切れていた間の差分と同じ道）。
      const seed = await op(s, id, 'commit', bytes)
      const hSeedNoGc = await heapOf(s, false)
      const hSeed = await heapOf(s, true)
      if (!seed.r.result?.ok) throw new Error(`seed failed: ${JSON.stringify(seed.r)}`)
      // 2. 読み込み（RUNS 回）。
      const loads: number[] = []
      const firstWrites: number[] = []
      const nextWrites: number[] = []
      let loadTally: Tally | undefined
      let hBase = h0
      let hLoad = h0
      let hLoadNoGc = h0
      let hProbe = h0
      let lastLoads = seed.r.loads
      for (let r = 0; r < RUNS; r++) {
        await dropRoom(s, id)
        hBase = await heapOf(s, true)
        const loaded = await op(s, id, 'load')
        if (loaded.r.loads <= lastLoads) throw new Error('the room did not reload from storage')
        lastLoads = loaded.r.loads
        loads.push(loaded.ms)
        loadTally = loaded.r.tally
        hLoadNoGc = await heapOf(s, false)
        hLoad = await heapOf(s, true)
        // 最初の書き込み（写しを作る）と、次の書き込み。
        const w1 = await op(s, id, 'commit', mirror.append('あ'))
        if (!w1.r.result?.ok) throw new Error(`write failed: ${JSON.stringify(w1.r)}`)
        firstWrites.push(w1.ms)
        const w2 = await op(s, id, 'commit', mirror.append('い'))
        nextWrites.push(w2.ms)
        hProbe = await heapOf(s, true)
      }
      const statsBefore = ((await op(s, id, 'inspect')).r as unknown as { info: { store: unknown } }).info.store
      const writeTally = (await op(s, id, 'commit', mirror.append('う'))).r.tally
      // 3. まとめ。
      const compact = await op(s, id, 'compact')
      // 4. 版の写し（手動）→ 大きな変更 → 復元。
      const snap = await op(s, id, 'snapshot', JSON.stringify({ trigger: 'manual', actor: actor(owner) }))
      const hSnapNoGc = await heapOf(s, false)
      const edit = await op(s, id, 'commit', mirror.bigEdit(0.1, Math.floor(info.chars * 0.01)))
      const hBeforeRestore = await heapOf(s, true)
      const restore = await op(
        s,
        id,
        'snapshot',
        JSON.stringify({ trigger: 'restore', actor: actor(owner), restoredFrom: snap.r.result?.versionNo ?? 1 }),
      )
      const hRestoreNoGc = await heapOf(s, false)
      const hRestore = await heapOf(s, true)
      mirror.destroy()
      record({
        engine: 'workerd',
        test: 'load',
        shape,
        size,
        ...info,
        seedMs: ms(seed.ms),
        seedTally: seed.r.tally,
        seedHeapNoGcMiB: mib(hSeedNoGc.used - h0.used),
        seedTotalMiB: mib(hSeedNoGc.total),
        loadMs: ms(median(loads)),
        loadMsAll: loads.map(ms),
        loadTally,
        firstWriteMs: ms(median(firstWrites)),
        nextWriteMs: ms(median(nextWrites)),
        writeTally,
        statsBefore,
        heapBaseMiB: mib(hBase.used),
        docHeapMiB: mib(hLoad.used - hBase.used),
        loadNoGcMiB: mib(hLoadNoGc.used - hBase.used),
        loadTotalMiB: mib(hLoadNoGc.total),
        docAndProbeHeapMiB: mib(hProbe.used - hBase.used),
        docAndProbeTotalMiB: mib(hProbe.total),
        backingMiB: mib(hProbe.backing),
        seedDocAndProbeMiB: mib(hSeed.used - h0.used),
        compactMs: ms(compact.ms),
        compactTally: compact.r.tally,
        snapshotMs: ms(snap.ms),
        snapshotResult: snap.r.result,
        snapshotTotalMiB: mib(hSnapNoGc.total),
        editMs: ms(edit.ms),
        editResult: edit.r.result,
        restoreMs: ms(restore.ms),
        restoreResult: restore.r.result,
        restoreNoGcMiB: mib(hRestoreNoGc.used - hBeforeRestore.used),
        restoreTotalMiB: mib(hRestoreNoGc.total),
        afterRestoreHeapMiB: mib(hRestore.used - hBase.used),
      })
      // 次の文書の前に、この部屋を落としてメモリーを空ける。
      await op(s, id, 'abort')
      await sleep(200)
    }
  }
}

// ---- 同時の人数 ----------------------------------------------------------------------------------

/** 画面の代わり（文書は持たない。受け取った大きさと時刻だけを見る）。 */
class Peer {
  readonly socket: WebSocket
  syncedAt = 0
  syncBytes = 0
  closeCode: number | null = null
  readonly updates: number[] = []
  constructor(url: string, origin: string, userId: string) {
    this.socket = new WebSocket(url, { headers: { origin, 'x-fixture-session': userId } } as unknown as string[])
    this.socket.binaryType = 'arraybuffer'
    this.socket.addEventListener('open', () => {
      // sync step 1（手元は空）: [sync=0, step1=0, 状態の長さ=1, 空の状態=0]
      this.socket.send(new Uint8Array([0, 0, 1, 0]))
    })
    this.socket.addEventListener('message', (e) => {
      if (typeof e.data === 'string') return
      const b = new Uint8Array(e.data as ArrayBuffer)
      if (b[0] !== 0) return
      if (b[1] === 1 && this.syncedAt === 0) {
        this.syncedAt = performance.now()
        this.syncBytes = b.byteLength
      } else if (b[1] === 2) {
        this.updates.push(performance.now())
      }
    })
    this.socket.addEventListener('close', (e) => {
      this.closeCode = e.code
    })
  }
  sendUpdate(update: Uint8Array) {
    const head = [0, 2]
    let n = update.byteLength
    const len: number[] = []
    do {
      let byte = n & 0x7f
      n = Math.floor(n / 128)
      if (n > 0) byte |= 0x80
      len.push(byte)
    } while (n > 0)
    const out = new Uint8Array(head.length + len.length + update.byteLength)
    out.set(head, 0)
    out.set(len, head.length)
    out.set(update, head.length + len.length)
    this.socket.send(out)
  }
  close() {
    try {
      this.socket.close()
    } catch {}
  }
}

async function ticket(s: Server, id: string, user: string): Promise<string> {
  const r = await fetch(`${s.base}/api/artifacts/${id}/room-ticket`, {
    method: 'POST',
    headers: { origin: s.base, 'x-fixture-session': user, 'content-type': 'application/json' },
    body: JSON.stringify({ rulesVersion: RULES_VERSION }),
  })
  if (!r.ok) throw new Error(`ticket ${r.status}: ${await r.text()}`)
  return ((await r.json()) as { ticket: string }).ticket
}

async function waitUntil(cond: () => boolean, label: string, timeout = 120_000) {
  const t0 = performance.now()
  while (!cond()) {
    if (performance.now() - t0 > timeout) throw new Error(`timeout: ${label}`)
    await sleep(5)
  }
}

async function benchPeople(s: Server) {
  const maxPeople = Math.max(...PEOPLE)
  for (const size of PEOPLE_SIZES) {
    const shape = PEOPLE_SHAPE
    const bytes = makeDoc(shape, size)
    const people = await cast(s, maxPeople + 1)
    const id = people.doc
    const mirror = new Mirror(bytes)
    const seeded = await op(s, id, 'commit', bytes)
    if (!seeded.r.result?.ok) throw new Error(`seed failed: ${JSON.stringify(seeded.r)}`)
    for (const n of PEOPLE) {
      await dropRoom(s, id)
      await sleep(100)
      const hBase = await heapOf(s, true)
      await op(s, id, 'tally') // 数を0に戻す（このとき新しいインスタンスが起きるが、読み込みはまだ）
      const tickets = await Promise.all(people.editors.slice(0, n).map((u) => ticket(s, id, u)))
      const t0 = performance.now()
      const peers = people.editors
        .slice(0, n)
        .map(
          (u, i) =>
            new Peer(`${s.wsBase}/api/artifacts/${id}/room?ticket=${encodeURIComponent(tickets[i])}`, s.base, u),
        )
      await waitUntil(() => peers.every((p) => p.syncedAt > 0 || p.closeCode !== null), `sync ${n}`)
      const closed = peers.filter((p) => p.closeCode !== null).length
      const syncTimes = peers.map((p) => p.syncedAt - t0)
      const hJoined = await heapOf(s, true)
      const joinTally = (await op(s, id, 'tally')).r
      // 1人（書く人。最後の編集者）が打つ。1文字ずつ、全員に届いたのを見てから次を打つ。
      const writerId = people.editors[maxPeople]
      const writer = new Peer(
        `${s.wsBase}/api/artifacts/${id}/room?ticket=${encodeURIComponent(await ticket(s, id, writerId))}`,
        s.base,
        writerId,
      )
      await waitUntil(() => writer.syncedAt > 0, 'writer sync')
      await op(s, id, 'tally')
      const latencies: number[] = []
      const KEYS = 40
      for (let k = 0; k < KEYS; k++) {
        const target = k + 1
        const t1 = performance.now()
        writer.sendUpdate(mirror.append('あ'))
        await waitUntil(() => peers.every((p) => p.updates.length >= target || p.closeCode !== null), `key ${k}`)
        latencies.push(Math.max(...peers.map((p) => (p.updates[k] ?? t1) - t1)))
        await sleep(20)
      }
      const typingTally = (await op(s, id, 'tally')).r
      // 速く打つ（20 ms ごとに40文字）。最後の1文字が全員に届くまで。
      let lastSent = 0
      for (let k = 0; k < KEYS; k++) {
        writer.sendUpdate(mirror.append('い'))
        lastSent = performance.now()
        await sleep(20)
      }
      await waitUntil(() => peers.every((p) => p.updates.length >= KEYS * 2 || p.closeCode !== null), 'burst')
      // 最後の1文字を送ってから、全員に届くまで（溜まりが無ければ、1文字の時間と同じくらい）。
      const burstMs = Math.max(...peers.map((p) => p.updates[KEYS * 2 - 1] ?? 0)) - lastSent
      const burstTally = (await op(s, id, 'tally')).r
      record({
        engine: 'workerd',
        test: 'people',
        shape,
        size,
        people: n,
        closed,
        syncMedianMs: ms(median(syncTimes)),
        syncMaxMs: ms(Math.max(...syncTimes)),
        syncMiB: mib(peers[0]?.syncBytes ?? 0),
        joinedHeapMiB: mib(hJoined.used - hBase.used),
        joinedBackingMiB: mib(hJoined.backing),
        joinTally: joinTally.tally,
        starts: joinTally.starts,
        loads: joinTally.loads,
        keyMedianMs: ms(median(latencies)),
        keyP95Ms: ms(pct(latencies, 0.95)),
        typingPerKey: perKey(typingTally.tally, KEYS),
        burstMs: ms(burstMs),
        burstPerKey: perKey(burstTally.tally, KEYS),
      })
      writer.close()
      for (const p of peers) p.close()
      await sleep(300)
    }
    mirror.destroy()
    await op(s, id, 'abort')
    await sleep(200)
  }
}

function perKey(t: Tally | undefined, keys: number) {
  if (!t) return null
  return {
    rowsWritten: Number((t.rowsWritten / keys).toFixed(2)),
    rowsRead: Number((t.rowsRead / keys).toFixed(2)),
    transactions: Number((t.transactions / keys).toFixed(2)),
    alarmWrites: Number((t.alarmWrites / keys).toFixed(2)),
    statements: Number((t.statements / keys).toFixed(2)),
  }
}

/** T3a-2: ボードの要素の数ごとの、部屋の時間とメモリー。 */
async function benchBoard(s: Server) {
  for (const count of BOARD_COUNTS) {
    const bytes = makeBoard(count)
    const decoded = Y.decodeUpdate(bytes)
    const info = { elements: count, bytes: bytes.byteLength, structs: decoded.structs.length }
    const res = await fetch(`${s.base}/bench/cast`, { method: 'POST', body: JSON.stringify({ kind: 'board' }) })
    const { doc: id, owner } = (await res.json()) as { doc: string; owner: string }
    const kop = (name: string, body?: Uint8Array | string) => op(s, `${id}&kind=board`, name, body)
    const mirror = new BoardMirror(bytes)
    const h0 = await heapOf(s, true)
    const seed = await kop('commit', bytes)
    if (!seed.r.result?.ok) {
      record({ engine: 'workerd', test: 'board', ...info, seedRefused: seed.r.result })
      mirror.destroy()
      continue
    }
    const hSeedNoGc = await heapOf(s, false)
    const loads: number[] = []
    const firstMoves: number[] = []
    const nextMoves: number[] = []
    const adds: number[] = []
    const reads: number[] = []
    let hBase = h0
    let hLoad = h0
    let hProbe = h0
    const live = mirror.live()
    for (let r = 0; r < RUNS; r++) {
      await dropRoom(s, id)
      hBase = await heapOf(s, true)
      const loaded = await kop('load')
      loads.push(loaded.ms)
      hLoad = await heapOf(s, true)
      const target = live[(r * 7919) % live.length] as string
      const m1 = await kop('commit', mirror.move(target))
      if (!m1.r.result?.ok) throw new Error(`move failed: ${JSON.stringify(m1.r)}`)
      firstMoves.push(m1.ms)
      const m2 = await kop('commit', mirror.move(target))
      nextMoves.push(m2.ms)
      hProbe = await heapOf(s, true)
      const a1 = await kop('commit', mirror.add(`new${r}`))
      if (!a1.r.result?.ok) throw new Error(`add failed: ${JSON.stringify(a1.r)}`)
      adds.push(a1.ms)
      const base = (await kop('tally')).ms
      const rd = await kop('board-read')
      reads.push(Math.max(0, rd.ms - base))
    }
    const readInfo = (await kop('board-read')).r as unknown as { elements: number; deleted: number; bytes: number }
    const snap = await kop('snapshot', JSON.stringify({ trigger: 'manual', actor: actor(owner) }))
    const big = await kop('commit', mirror.moveMany(0.1))
    const hBeforeRestore = await heapOf(s, true)
    const restore = await kop(
      'snapshot',
      JSON.stringify({ trigger: 'restore', actor: actor(owner), restoredFrom: snap.r.result?.versionNo ?? 1 }),
    )
    const hRestoreNoGc = await heapOf(s, false)
    record({
      engine: 'workerd',
      test: 'board',
      ...info,
      seedMs: ms(seed.ms),
      seedHeapNoGcMiB: mib(hSeedNoGc.used - h0.used),
      loadMs: ms(median(loads)),
      docHeapMiB: mib(hLoad.used - hBase.used),
      docAndProbeHeapMiB: mib(hProbe.used - hBase.used),
      firstMoveMs: ms(median(firstMoves)),
      nextMoveMs: ms(median(nextMoves)),
      addMs: ms(median(adds)),
      readMs: ms(median(reads)),
      readJsonMiB: mib(readInfo.bytes),
      liveElements: readInfo.elements,
      snapshotMs: ms(snap.ms),
      snapshotOk: snap.r.result?.ok,
      bigMoveMs: ms(big.ms),
      bigMoveOk: big.r.result?.ok,
      restoreMs: ms(restore.ms),
      restoreOk: restore.r.result?.ok,
      restoreHeapNoGcMiB: mib(hRestoreNoGc.used - hBeforeRestore.used),
      totalHeapMiB: mib(hRestoreNoGc.total),
    })
    mirror.destroy()
    await kop('abort')
    await sleep(300)
  }
}

/** 休眠: つないだまま黙ると、部屋はメモリーから降りるか。起き直したら、保存から読み直すか。 */
async function benchHibernation(s: Server) {
  for (const size of HIB_SIZES) {
    const shape = PEOPLE_SHAPE
    const bytes = makeDoc(shape, size)
    const people = await cast(s, 1)
    const id = people.doc
    const mirror = new Mirror(bytes)
    await op(s, id, 'commit', bytes)
    await dropRoom(s, id)
    const user = people.editors[0]
    const peer = new Peer(
      `${s.wsBase}/api/artifacts/${id}/room?ticket=${encodeURIComponent(await ticket(s, id, user))}`,
      s.base,
      user,
    )
    await waitUntil(() => peer.syncedAt > 0, 'sync')
    const before = (await op(s, id, 'tally')).r
    const waits = [5_000, 15_000, 70_000]
    const rows: Record<string, unknown>[] = []
    let k = 0
    for (const wait of waits) {
      await sleep(wait)
      const t1 = performance.now()
      peer.sendUpdate(mirror.append('え'))
      k++
      await waitUntil(() => peer.updates.length >= k || peer.closeCode !== null, 'echo after idle')
      const latency = (peer.updates[k - 1] ?? t1) - t1
      // 部屋に聞くと、その要求で起きてしまう。だから、文字の往復の後に聞く。
      const after = (await op(s, id, 'tally')).r
      rows.push({
        idleMs: wait,
        echoMs: ms(latency),
        starts: after.starts,
        loads: after.loads,
        instance: after.instance,
      })
    }
    record({
      engine: 'workerd',
      test: 'hibernation',
      shape,
      size,
      before: { starts: before.starts, loads: before.loads },
      rows,
    })
    peer.close()
    mirror.destroy()
    await op(s, id, 'abort')
    await sleep(200)
  }
}

// ---- 始め ---------------------------------------------------------------------------------------

async function main() {
  console.log(JSON.stringify({ start: new Date().toISOString(), engine: ENGINE, loadavg: loadavg(), runs: RUNS }))
  if (ENGINE === 'bun') {
    await benchBun()
  } else {
    const stateDir = mkdtempSync(join(tmpdir(), 'bench-room-state-'))
    const s = await startServer(stateDir)
    try {
      if (ONLY.has('load')) await benchLoad(s)
      if (ONLY.has('people')) await benchPeople(s)
      if (ONLY.has('hibernation')) await benchHibernation(s)
      if (ONLY.has('board')) await benchBoard(s)
    } catch (err) {
      console.error(String(err))
      console.error(s.logs().slice(-4000))
      process.exitCode = 1
    } finally {
      await s.stop()
      rmSync(stateDir, { recursive: true, force: true })
    }
  }
  if (!KEEP_CACHE) rmSync(CACHE, { recursive: true, force: true })
  if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2))
  console.log(JSON.stringify({ end: new Date().toISOString(), loadavg: loadavg() }))
}

await main()
