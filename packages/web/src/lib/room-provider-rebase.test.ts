// TC-2: 「軽くする」（世代替え）の画面の側。つなぎ口（room-provider.ts）と、種類ごとの当て直し（sheet/rebase.ts、
// board/rebase.ts）。WebSocket と接続券を偽物にし、偽の部屋が本物の部屋と同じ約束で動く（packages/api/src/room/room.ts）:
//   - 券を取るとき画面が名乗った世代が古ければ、hello も sync もせずに `generation` を送って 4409 で閉じる。1つ前の世代なら、
//     名乗ったクライアント番号を、前の世代の部屋がどこまで受け取っていたか（`received`）を入れる。
//   - 軽くするとき、つながっている全員に `generation`（カーソルの番号＝文書の番号の受け取りの時刻つき）を送って 4409 で閉じる。
//     入れ替えを決めた後に届いた書き込みは捨てる。新しい世代の文書は、今の中身だけを、サーバーの番号で書き直したもの。
// 部屋そのもの（版・番号の持ち越し・自動のきっかけ）は packages/api/src/room/room-compact.test.ts。
import { afterEach, expect, test } from 'bun:test'
import { boardKv, readElements } from '@app/board'
import { addSheet, insertAxis, readA1Book, readBookView, setInput } from '@app/sheet'
import { slowRead } from '@app/ykv'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { boardRebase } from '../board/rebase'
import { sheetRebase } from '../sheet/rebase'
import type { RebaseAdapter, RebaseResult } from './rebase'
import { createRoomProvider } from './room-provider'

const realFetch = globalThis.fetch
let providers: ReturnType<typeof createRoomProvider>[] = []
afterEach(() => {
  globalThis.fetch = realFetch
  for (const p of providers) p.destroy()
  providers = []
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await wait(5)
  }
}

interface Claim {
  generation?: number
  clientId?: number
}

const sync = (sub: number, data: Uint8Array) => {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 0)
  encoding.writeVarUint(e, sub)
  encoding.writeVarUint8Array(e, data)
  return encoding.toUint8Array(e)
}

/** Y.Map と `@app/ykv` の配列を、今の値だけで写す（入れ替えの写しのまね。項目の ID は全部新しくなる）。 */
function copyValue(v: unknown): unknown {
  if (v instanceof Y.Map) {
    const m = new Y.Map<unknown>()
    for (const [k, x] of v.entries()) m.set(k, copyValue(x))
    return m
  }
  if (v instanceof Y.Array) {
    const a = new Y.Array<unknown>()
    a.push([...slowRead(v)].map(([key, val]) => ({ key, val: JSON.parse(JSON.stringify(val)) })))
    return a
  }
  return JSON.parse(JSON.stringify(v))
}

class FakeRoom {
  doc = new Y.Doc()
  generation = 0
  sockets = new Set<FakeSocket>()
  /** 前の世代の状態ベクトル。 */
  oldSv: Map<number, number> | null = null
  /** true の間、画面からの更新を当てずに取っておく（届く途中のまね）。 */
  hold = false
  held: { from: FakeSocket; data: Uint8Array }[] = []
  /** 画面から届いて当てた更新のうち、中身（項目か消す印）のあるものの数。 */
  applied = 0
  constructor(
    readonly rules: number,
    readonly roots: { maps: string[]; arrays: string[] },
  ) {}

  hello() {
    return `__YPS:${JSON.stringify({
      type: 'hello',
      role: 'editor',
      canEdit: true,
      kind: 'sheet',
      rulesVersion: this.rules,
      rulesOk: true,
      frozen: false,
      rev: 0,
      generation: this.generation,
    })}`
  }

  admit(s: FakeSocket) {
    const claimed = s.claim.generation
    if (claimed !== undefined && claimed !== -1 && claimed !== this.generation) {
      const received =
        claimed === this.generation - 1 && s.claim.clientId !== undefined && this.oldSv
          ? (this.oldSv.get(s.claim.clientId) ?? 0)
          : undefined
      s.deliver(
        `__YPS:${JSON.stringify(
          received === undefined
            ? { type: 'generation', generation: this.generation }
            : { type: 'generation', generation: this.generation, client: s.claim.clientId, received },
        )}`,
      )
      s.close(4409)
      return
    }
    this.sockets.add(s)
  }

  greet(s: FakeSocket) {
    s.deliver(this.hello())
    s.deliver(sync(0, Y.encodeStateVector(this.doc)))
  }

  onMessage(from: FakeSocket, data: Uint8Array) {
    if (this.hold) {
      this.held.push({ from, data })
      return
    }
    this.handle(from, data)
  }

  handle(from: FakeSocket, data: Uint8Array) {
    if (!this.sockets.has(from)) return
    const d = decoding.createDecoder(data)
    if (decoding.readVarUint(d) !== 0) return
    const sub = decoding.readVarUint(d)
    const payload = decoding.readVarUint8Array(d)
    if (sub === 0) {
      from.deliver(sync(1, Y.encodeStateAsUpdate(this.doc, payload)))
      return
    }
    Y.applyUpdate(this.doc, payload)
    const u = Y.decodeUpdate(payload)
    if (u.structs.length > 0 || u.ds.clients.size > 0) this.applied++
    for (const s of this.sockets) s.deliver(sync(2, payload))
  }

  release() {
    this.hold = false
    for (const m of this.held.splice(0)) this.handle(m.from, m.data)
  }

  /** 軽くする。取っておいた（届く途中の）書き込みは捨てる。 */
  compact() {
    this.held = []
    this.hold = false
    this.oldSv = Y.decodeStateVector(Y.encodeStateVector(this.doc))
    const fresh = new Y.Doc()
    fresh.clientID = 1
    fresh.transact(() => {
      for (const name of this.roots.maps) {
        const src = this.doc.getMap(name)
        const dst = fresh.getMap(name)
        for (const [k, v] of src.entries()) dst.set(k, copyValue(v))
      }
      for (const name of this.roots.arrays) {
        const src = this.doc.getArray(name)
        fresh.getArray(name).push([...slowRead(src)].map(([key, val]) => ({ key, val })))
      }
    })
    this.doc = fresh
    this.generation++
    for (const s of [...this.sockets]) {
      const client = s.clientId
      s.deliver(
        `__YPS:${JSON.stringify({ type: 'generation', generation: this.generation, client, received: this.oldSv.get(client) ?? 0 })}`,
      )
      s.close(4409)
    }
  }

  /** 回線が切れる（部屋は知らない間に軽くされる、のまね）。 */
  cut() {
    for (const s of [...this.sockets]) s.close(1006)
  }
}

let room: FakeRoom
let claims = new Map<string, Claim>()
let ticketSeq = 0

class FakeSocket {
  static OPEN = 1
  readonly OPEN = 1
  readyState = 0
  binaryType = 'arraybuffer'
  claim: Claim
  private listeners = new Map<string, ((e: unknown) => void)[]>()
  constructor(readonly url: string) {
    const ticket = new URL(url).searchParams.get('ticket') ?? ''
    this.claim = claims.get(ticket) ?? {}
    setTimeout(() => {
      if (this.readyState === 3) return
      this.readyState = 1
      // 部屋が受けるか決めてから「開いた」にする（画面の step 1 が、受ける前に届いて捨てられないように）。
      room.admit(this)
      if (this.readyState !== 1) return
      this.emit('open', {})
      room.greet(this)
    }, 1)
  }
  get clientId(): number {
    return this.claim.clientId ?? -1
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  emit(type: string, event: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }
  deliver(data: Uint8Array | string) {
    if (this.readyState !== 1) return
    this.emit('message', { data: typeof data === 'string' ? data : data.slice().buffer })
  }
  send(data: Uint8Array) {
    if (this.readyState !== 1) return
    room.onMessage(this, new Uint8Array(data))
  }
  close(code = 1000) {
    if (this.readyState === 3) return
    this.readyState = 3
    room.sockets.delete(this)
    this.emit('close', { code })
  }
}

globalThis.fetch = realFetch
function tickets() {
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const ticket = `t${++ticketSeq}`
    claims.set(ticket, JSON.parse(String(init?.body ?? '{}')) as Claim)
    return Response.json({ ticket, role: 'editor', rulesVersion: 1 })
  }) as unknown as typeof fetch
}

function open(adapter: RebaseAdapter | undefined, onDiscard?: (d: { text: string }) => void) {
  const rebased: (RebaseResult & { generation: number })[] = []
  // 画面に渡っている文書（世代替えの間は、そろうまで前の世代の手元）。
  const screen: { doc: Y.Doc | null } = { doc: null }
  const provider = createRoomProvider({
    onDocument: (doc) => {
      screen.doc = doc
    },
    artifactId: 'x-1',
    rulesVersion: room.rules,
    WebSocketPolyfill: FakeSocket,
    ...(adapter ? { rebase: adapter } : {}),
    onRebase: (r) => rebased.push(r),
    onDiscard,
  })
  providers.push(provider)
  return { provider, rebased, screen }
}

function newRoom(kind: 'sheet' | 'board') {
  claims = new Map()
  room =
    kind === 'sheet'
      ? new FakeRoom(5, { maps: ['book', 'sheets', 'sheetsGone'], arrays: [] })
      : new FakeRoom(3, { maps: [], arrays: ['elements'] })
  tickets()
}

const inputs = (doc: Y.Doc) =>
  readA1Book(doc)
    .sheets.flatMap((s) => s.cells.map((c) => `${c.row},${c.col}=${c.input.replace(/^'/, '')}`))
    .sort()
const connected = (p: ReturnType<typeof createRoomProvider>) => p.state.status === 'connected'

async function sheetPair() {
  newRoom('sheet')
  const a = open(sheetRebase)
  const b = open(sheetRebase)
  await until(() => connected(a.provider) && connected(b.provider))
  const sheet = addSheet(a.provider.doc, 'S', 10, 4)
  await until(() => readBookView(b.provider.doc).sheets.length === 1)
  setInput(a.provider.doc, sheet, 0, 0, 'a-confirmed')
  setInput(b.provider.doc, sheet, 1, 0, 'b-confirmed')
  await until(() => inputs(room.doc).length === 2)
  await wait(10)
  return { a, b, sheet }
}

test('sheet: two people typing while the room compacts; both cells reach the new generation, nothing is duplicated, and everyone ends equal', async () => {
  const { a, b, sheet } = await sheetPair()
  // 2人が打つ。書き込みは部屋へ向かう途中（入れ替えの後に届く＝捨てられる）。
  room.hold = true
  setInput(a.provider.doc, sheet, 2, 1, 'a-typed')
  setInput(b.provider.doc, sheet, 3, 2, 'b-typed')
  setInput(a.provider.doc, sheet, 1, 0, 'a-over-b') // 確かめ済みのセルを上書き
  await wait(10)
  room.compact()
  expect(inputs(room.doc)).toEqual(['0,0=a-confirmed', '1,0=b-confirmed'])
  await until(() => a.rebased.length === 1 && b.rebased.length === 1)
  await until(() => inputs(room.doc).length === 4)
  await wait(20)
  expect(inputs(room.doc)).toEqual(['0,0=a-confirmed', '1,0=a-over-b', '2,1=a-typed', '3,2=b-typed'])
  expect(inputs(a.provider.doc)).toEqual(inputs(room.doc))
  expect(inputs(b.provider.doc)).toEqual(inputs(room.doc))
  expect(a.rebased[0]).toMatchObject({ generation: 1, reapplied: 2, dropped: 0 })
  expect(b.rebased[0]).toMatchObject({ generation: 1, reapplied: 1, dropped: 0 })
  // 新しい世代の文書は、軽い（前の世代の項目は持ってこない）。
  expect(a.provider.generation).toBe(1)
})

test('sheet: changes the room already had are not re-applied (the room tells where it stood), even if the echo had not come back', async () => {
  const { a, sheet } = await sheetPair()
  // 部屋は受け取って当てたが、配り返しが画面に届く前に入れ替わる。
  const sock = [...room.sockets][0]!
  const deliver = sock.deliver.bind(sock)
  sock.deliver = () => {}
  setInput(a.provider.doc, sheet, 4, 0, 'got it')
  await until(() => inputs(room.doc).includes('4,0=got it'))
  sock.deliver = deliver
  const before = room.applied
  room.compact()
  await until(() => a.rebased.length === 1)
  await wait(20)
  expect(a.rebased[0]).toMatchObject({ reapplied: 0, dropped: 0 })
  expect(room.applied).toBe(before)
})

test('sheet: an inserted row is not re-applied and is reported; the cells in that row are dropped; a cleared cell is cleared again', async () => {
  const { a, sheet } = await sheetPair()
  room.hold = true
  const [row] = insertAxis(a.provider.doc, sheet, 'rows', 5, 1)
  setInput(a.provider.doc, sheet, 5, 0, 'in the new row')
  setInput(a.provider.doc, sheet, 0, 0, '') // 確かめ済みのセルを消す
  await wait(10)
  room.compact()
  await until(() => a.rebased.length === 1)
  await until(() => !inputs(room.doc).includes('0,0=a-confirmed'))
  expect(row).toBeTruthy()
  expect(a.rebased[0]!.dropped).toBe(2) // 行を入れた・その行のセル
  expect(inputs(room.doc)).toEqual(['1,0=b-confirmed'])
  expect(readBookView(room.doc).byId.get(sheet)!.rows.live).toHaveLength(10)
})

test('sheet: a screen that was offline while the room compacted claims the old generation on reconnect, learns where the room stood, and re-applies only what was not sent', async () => {
  const { a, sheet } = await sheetPair()
  room.cut()
  setInput(a.provider.doc, sheet, 6, 3, 'typed offline')
  room.compact()
  await until(() => a.rebased.length === 1)
  await until(() => inputs(room.doc).includes('6,3=typed offline'))
  expect(a.rebased[0]).toMatchObject({ reapplied: 1 })
  expect(inputs(a.provider.doc)).toEqual(inputs(room.doc))
})

test('board: a note moved while the room compacts is re-applied as the whole element; elements the room already had are left alone', async () => {
  newRoom('board')
  const a = open(boardRebase)
  const b = open(boardRebase)
  await until(() => connected(a.provider) && connected(b.provider))
  const base = { type: 'rectangle', y: 0, width: 10, height: 10, version: 1, isDeleted: false }
  boardKv(a.provider.doc).setMany([
    ['n1', { id: 'n1', x: 0, ...base }],
    ['n2', { id: 'n2', x: 50, ...base }],
  ])
  await until(() => readElements(b.provider.doc).length === 2)
  room.hold = true
  boardKv(a.provider.doc).set('n1', { id: 'n1', x: 999, ...base, version: 2 })
  boardKv(b.provider.doc).set('n2', { id: 'n2', x: 777, ...base, version: 2 })
  await wait(10)
  room.compact()
  await until(() => a.rebased.length === 1 && b.rebased.length === 1)
  await until(() => (boardKv(room.doc).get('n2') as { x: number } | undefined)?.x === 777)
  expect((boardKv(room.doc).get('n1') as { x: number }).x).toBe(999)
  expect(a.rebased[0]).toMatchObject({ reapplied: 1 })
  await wait(20)
  expect(readElements(a.provider.doc)).toEqual(readElements(room.doc))
  expect(readElements(b.provider.doc)).toEqual(readElements(room.doc))
  expect(boardKv(room.doc).duplicateKeys()).toEqual([])
})

test('a kind without re-applying (documents) discards the local copy and shows the unsent text, then reconnects fresh', async () => {
  newRoom('sheet')
  const lost: string[] = []
  const a = open(undefined, (d) => lost.push(d.text))
  await until(() => connected(a.provider))
  room.hold = true
  a.provider.doc.getText('t').insert(0, 'unsent words')
  await wait(10)
  room.compact()
  await until(() => connected(a.provider) && a.provider.generation === 1)
  expect(lost).toEqual(['unsent words'])
  expect(a.provider.doc.getText('t').toString()).toBe('')
})

test('sheet: what is typed on the screen after the room closed with 4409 but before the new generation synced is kept too', async () => {
  const { a, b, sheet } = await sheetPair()
  room.compact()
  // 画面は、そろうまで前の世代の手元を見せている。その間に打つ。
  const shown = a.screen.doc!
  expect(shown).not.toBe(a.provider.doc)
  setInput(shown, sheet, 7, 1, 'typed in the gap')
  await until(() => a.rebased.length === 1 && b.rebased.length === 1)
  expect(a.screen.doc).toBe(a.provider.doc)
  await until(() => inputs(room.doc).includes('7,1=typed in the gap'))
  await until(() => inputs(b.provider.doc).includes('7,1=typed in the gap'))
  expect(a.rebased[0]).toMatchObject({ reapplied: 1 })
})
