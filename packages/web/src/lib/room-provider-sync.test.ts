// T2a-5: 部屋の受け口の守り（SPEC v05 の条件 b）と、完了の条件 (2)(3)。
// WebSocket を偽物にし、本物の部屋と同じ順で答える: つないだら hello、続けて部屋の step 1。画面の step 1 には step 2。
// 本文の更新は当てて、**送った人にも**配り返す（packages/api/src/room/room.ts の #broadcastUpdate と同じ）。
import { afterEach, expect, test } from 'bun:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { putElements, readElements } from '@app/board'
import { createRoomProvider, HELD_MAX_MESSAGES } from './room-provider'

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

interface Hello {
  role?: string
  rulesVersion?: number
  rulesOk?: boolean
  frozen?: boolean
  canEdit?: boolean
}

/** 偽の部屋。`sockets` は今つながっている画面。 */
class Room {
  doc = new Y.Doc()
  sockets = new Set<FakeSocket>()
  /** 画面から届いた更新（そのまま）。 */
  received: Uint8Array[] = []
  /** true の間、画面からの更新を当てずに捨てる（届く前に切れた、の代わり）。 */
  drop = false
  hello: Hello = {}
  /** 届いた更新を、この理由で断る（write-rejected）。 */
  rejectWith: string | null = null

  helloMessage() {
    const h = this.hello
    return `__YPS:${JSON.stringify({
      type: 'hello',
      role: h.role ?? 'editor',
      canEdit: h.canEdit ?? true,
      kind: 'doc',
      rulesVersion: h.rulesVersion ?? 2,
      rulesOk: h.rulesOk ?? true,
      frozen: h.frozen ?? false,
      rev: 0,
    })}`
  }

  sync(sub: number, data: Uint8Array) {
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, 0)
    encoding.writeVarUint(e, sub)
    encoding.writeVarUint8Array(e, data)
    return encoding.toUint8Array(e)
  }

  /** 部屋が、ほかの人の変更を配る。 */
  broadcast(update: Uint8Array) {
    Y.applyUpdate(this.doc, update)
    for (const s of this.sockets) s.deliver(this.sync(2, update))
  }

  onMessage(from: FakeSocket, data: Uint8Array) {
    const d = decoding.createDecoder(data)
    if (decoding.readVarUint(d) !== 0) return
    const sub = decoding.readVarUint(d)
    const payload = decoding.readVarUint8Array(d)
    if (sub === 0) {
      from.deliver(this.sync(1, Y.encodeStateAsUpdate(this.doc, payload)))
      return
    }
    this.received.push(payload)
    if (this.drop) return
    if (this.rejectWith) {
      from.deliver(`__YPS:${JSON.stringify({ type: 'write-rejected', reason: this.rejectWith })}`)
      return
    }
    Y.applyUpdate(this.doc, payload)
    for (const s of this.sockets) s.deliver(this.sync(2, payload))
  }
}

let room = new Room()

class FakeSocket {
  static OPEN = 1
  readonly OPEN = 1
  readyState = 0
  binaryType = 'arraybuffer'
  private listeners = new Map<string, ((e: unknown) => void)[]>()
  constructor(readonly url: string) {
    setTimeout(() => {
      if (this.readyState === 3) return
      this.readyState = 1
      room.sockets.add(this)
      this.emit('open', {})
      this.deliver(room.helloMessage())
      this.deliver(room.sync(0, Y.encodeStateVector(room.doc)))
    }, 1)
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

function tickets(role = 'editor') {
  globalThis.fetch = (async () => Response.json({ ticket: 't', role, rulesVersion: 1 })) as unknown as typeof fetch
}

function open(
  opts: {
    rulesVersion?: number
    rulesUpTo?: number
    /** 券の発行の代わり（渡さなければ、決まった券）。 */
    fetch?: typeof fetch
    onDiscard?: (d: { text: string; items?: number }) => void
    onCapacity?: (signal: { level: string; refused: boolean }) => void
  } = {},
) {
  tickets()
  if (opts.fetch) globalThis.fetch = opts.fetch
  const states: string[] = []
  const provider = createRoomProvider({
    artifactId: 'doc-1',
    rulesVersion: opts.rulesVersion ?? 2,
    ...(opts.rulesUpTo !== undefined ? { rulesUpTo: opts.rulesUpTo } : {}),
    WebSocketPolyfill: FakeSocket,
    onState: (s) => states.push(s.status),
    onDiscard: opts.onDiscard,
    onCapacity: opts.onCapacity,
  })
  providers.push(provider)
  return { provider, states }
}

const text = (doc: Y.Doc) => doc.getText('t').toString()
/** ほかの人の更新（部屋から届く）。 */
function otherEdit(change: (t: Y.Text) => void) {
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(room.doc))
  const before = Y.encodeStateVector(other)
  change(other.getText('t'))
  return Y.encodeStateAsUpdate(other, before)
}

afterEach(() => {
  room = new Room()
})

test('while the gate holds, updates from the room wait and are applied in order on release; step 1 is never held', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  let holding = true
  let started = 0
  provider.setGate({ holding: () => holding, held: () => started++ })
  room.broadcast(otherEdit((t) => t.insert(0, 'A')))
  room.broadcast(otherEdit((t) => t.insert(1, 'B')))
  await wait(20)
  expect(text(provider.doc)).toBe('')
  expect(provider.heldCount).toBe(2)
  expect(started).toBe(1)
  // 自分が打った分は、ためている間も部屋へ届く。
  provider.doc.getText('t').insert(0, 'me')
  await wait(20)
  expect(room.doc.getText('t').toString()).toContain('me')
  holding = false
  // ためた分があるうちは、続きもためる（順を保つ）。
  room.broadcast(otherEdit((t) => t.insert(0, 'C')))
  await wait(20)
  // A、B、自分の「me」の配り返し、C。
  expect(provider.heldCount).toBe(4)
  provider.release()
  expect(text(provider.doc)).toBe(room.doc.getText('t').toString())
  expect(provider.heldCount).toBe(0)
})

test('a reconnect during composition holds the step 2 diff too, and the screen is connected once it is applied', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  provider.setGate({ holding: () => true })
  for (const s of [...room.sockets]) s.close(1006)
  room.doc.getText('t').insert(0, 'while away')
  await until(() => provider.heldCount > 0)
  expect(provider.state.status).not.toBe('connected')
  expect(text(provider.doc)).toBe('')
  provider.setGate(null)
  expect(text(provider.doc)).toBe('while away')
  await until(() => provider.state.status === 'connected')
})

test('the hold has a cap: past HELD_MAX_MESSAGES, held updates are applied without waiting', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  provider.setGate({ holding: () => true })
  for (let i = 0; i <= HELD_MAX_MESSAGES; i++) room.broadcast(otherEdit((t) => t.insert(t.length, 'x')))
  await until(() => provider.heldCount === 0)
  expect(text(provider.doc).length).toBe(HELD_MAX_MESSAGES + 1)
})

test('completion condition (3): typed updates are kept until the room has them (echo), and resent on reconnect before the diff', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  provider.doc.getText('t').insert(0, 'seen')
  await until(() => provider.pendingCount === 0) // 部屋が配り返した ＝ 受け取った
  room.drop = true
  provider.doc.getText('t').insert(4, ' lost-in-flight')
  await wait(10)
  expect(provider.pendingCount).toBe(1)
  expect(room.doc.getText('t').toString()).toBe('seen')
  room.drop = false
  room.received = []
  for (const s of [...room.sockets]) s.close(1006)
  await until(() => room.doc.getText('t').toString() === 'seen lost-in-flight')
  // 送り直した中身（更新そのもの）が、差分（step 2）より先に着いた。
  const first = Y.decodeUpdate(room.received[0])
  expect(first.structs.some((s) => s instanceof Y.Item && s.content instanceof Y.ContentString)).toBe(true)
  await until(() => provider.pendingCount === 0)
})

test('completion condition (3): text typed into a block that someone else deleted before the room got it still reaches the room', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  // 段落の代わりに、入れ子の型（Y.XmlElement）を1つ。
  const frag = room.doc.getXmlFragment('body')
  const para = new Y.XmlElement('paragraph')
  para.insert(0, [new Y.XmlText('base')])
  frag.insert(0, [para])
  room.broadcast(Y.encodeStateAsUpdate(room.doc))
  await until(() => provider.doc.getXmlFragment('body').length === 1)
  room.drop = true
  const mine = provider.doc.getXmlFragment('body').get(0) as Y.XmlElement
  ;(mine.get(0) as Y.XmlText).insert(4, '打った字')
  await wait(10)
  // 部屋に届く前に、ほかの人がその段落を消し、それが自分の画面に届く（Yjs は、消えた中身を手元で捨てる）。
  room.drop = false
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(room.doc))
  const sv = Y.encodeStateVector(other)
  other.getXmlFragment('body').delete(0, 1)
  const deletion = Y.encodeStateAsUpdate(other, sv)
  Y.applyUpdate(room.doc, deletion)
  for (const s of room.sockets) s.deliver(room.sync(2, deletion))
  await wait(10)
  const diff = Y.decodeUpdate(Y.encodeStateAsUpdate(provider.doc, Y.encodeStateVector(room.doc)))
  // 手元の差分には、もう文字の中身が無い（だから更新そのものを持っておく）。
  expect(diff.structs.some((s) => s instanceof Y.Item && s.content instanceof Y.ContentString)).toBe(false)
  room.received = []
  for (const s of [...room.sockets]) s.close(1006)
  await until(() => room.received.length > 0)
  const strings = room.received.flatMap((u) =>
    Y.decodeUpdate(u).structs.flatMap((s) =>
      s instanceof Y.Item && s.content instanceof Y.ContentString ? [s.content.str] : [],
    ),
  )
  expect(strings).toContain('打った字')
})

test('completion condition (2): when the room rejects, the text only this screen has is handed over before the document is dropped', async () => {
  const discarded: string[] = []
  const { provider } = open({ onDiscard: (d) => discarded.push(d.text) })
  await until(() => provider.state.status === 'connected')
  provider.doc.getText('t').insert(0, 'kept ')
  await until(() => provider.pendingCount === 0)
  room.rejectWith = 'content'
  const before = provider.doc
  provider.doc.getText('t').insert(5, 'never stored')
  await until(() => provider.doc !== before)
  expect(discarded).toEqual(['never stored'])
  room.rejectWith = null
  await until(() => provider.state.status === 'connected')
  expect(text(provider.doc)).toBe('kept ')
  expect(provider.pendingCount).toBe(0)
})

test('T3a-5: on a board, the count of elements only this screen had (and their words) is handed over before the document is dropped', async () => {
  const discarded: { text: string; items?: number }[] = []
  const { provider } = open({ onDiscard: (d) => discarded.push(d) })
  await until(() => provider.state.status === 'connected')
  const el = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    index: `a${id}`,
    isDeleted: false,
    version: 1,
    versionNonce: 1,
    ...extra,
  })
  putElements(provider.doc, [el('kept')])
  await until(() => provider.pendingCount === 0)
  room.rejectWith = 'content'
  const before = provider.doc
  // 2つ目の書き込みは、左に隣（kept）があるので、更新に配列の名前が書かれない（形で見分ける）。同じ要素を2回書いても1つ。
  before.transact(() => {
    putElements(before, [el('box1'), { ...el('t1'), type: 'text', text: '付箋の文字' }])
    putElements(before, [el('box1', { x: 50, version: 2 })])
  })
  await until(() => provider.doc !== before)
  expect(discarded).toEqual([{ text: '付箋の文字', reason: 'rejected', items: 2 } as never])
  room.rejectWith = null
  await until(() => provider.state.status === 'connected')
  expect(readElements(provider.doc).map((e) => e.id)).toEqual(['kept'])
})

test('T3a-6: the room’s capacity signal reaches the screen; a refusal for being full says “full, refused” before the document is dropped, other refusals do not', async () => {
  const events: string[] = []
  const { provider } = open({
    onCapacity: (c) => events.push(`${c.level}${c.refused ? ' refused' : ''}`),
    onDiscard: () => events.push('discard'),
  })
  await until(() => provider.state.status === 'connected')
  for (const s of room.sockets) s.deliver(`__YPS:${JSON.stringify({ type: 'capacity', level: 'near' })}`)
  // 知らない段は無視する。
  for (const s of room.sockets) s.deliver(`__YPS:${JSON.stringify({ type: 'capacity', level: 'huge' })}`)
  expect(events).toEqual(['near'])
  // ほかの理由で断られた: 「いっぱい」ではない。
  room.rejectWith = 'content'
  let before = provider.doc
  before.getText('t').insert(0, 'a')
  await until(() => provider.doc !== before)
  expect(events).toEqual(['near', 'discard'])
  room.rejectWith = null
  await until(() => provider.state.status === 'connected')
  // 構造の数の上限で断られた: 手元を捨てる前に「いっぱい（断られた）」。
  room.rejectWith = 'too-many-parts'
  before = provider.doc
  before.getText('t').insert(0, 'b')
  await until(() => provider.doc !== before)
  expect(events).toEqual(['near', 'discard', 'full refused', 'discard'])
  room.rejectWith = null
  await until(() => provider.state.status === 'connected')
})

test('rules: a doc screen (rules 2) opens a stage 1 document that could not be converted read-only; a newer room asks to reload', async () => {
  room.hello = { rulesVersion: 1, rulesOk: false, frozen: true, canEdit: false }
  const a = open()
  await until(() => a.provider.state.status === 'connected')
  expect(a.provider.state).toMatchObject({ status: 'connected', canEdit: false, rulesVersion: 1 })
  room.hello = { rulesVersion: 3, rulesOk: false, canEdit: false }
  const b = open()
  await until(() => b.provider.state.status === 'reload-required')
})

test('rules: a screen that understands a newer version (rulesUpTo) names it again and connects; one newer than that still asks to reload', async () => {
  const named: number[] = []
  room.hello = { rulesVersion: 4, rulesOk: false, canEdit: false }
  const fetchTicket = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    named.push(JSON.parse(String(init?.body ?? '{}')).rulesVersion)
    // 名乗り直した版がそろえば、部屋は書ける接続を返す。
    if (named.at(-1) === 4) room.hello = { rulesVersion: 4, rulesOk: true, canEdit: true }
    return Response.json({ ticket: 't', role: 'editor', rulesVersion: 1 })
  }) as unknown as typeof fetch
  const { provider, states } = open({ rulesVersion: 3, rulesUpTo: 4, fetch: fetchTicket })
  await until(() => provider.state.status === 'connected')
  expect(provider.state).toMatchObject({ status: 'connected', canEdit: true, rulesVersion: 4 })
  expect(named).toEqual([3, 4])
  expect(states).not.toContain('reload-required')

  room.hello = { rulesVersion: 5, rulesOk: false, canEdit: false }
  const b = open({ rulesVersion: 3, rulesUpTo: 4 })
  await until(() => b.provider.state.status === 'reload-required')
})

test('rules: a screen that names the stage 1 version (an old tab) is told to reload and keeps its text on the page', async () => {
  room.hello = { rulesVersion: 2, rulesOk: false, canEdit: false }
  const { provider } = open({ rulesVersion: 1 })
  const doc = provider.doc
  doc.getText('t').insert(0, 'typed while away')
  await until(() => provider.state.status === 'reload-required')
  expect(provider.doc).toBe(doc)
  expect(text(provider.doc)).toBe('typed while away')
})

test('completion condition (2): text typed and then deleted on this screen is not shown as unsent', async () => {
  const discarded: string[] = []
  const { provider } = open({ onDiscard: (d) => discarded.push(d.text) })
  await until(() => provider.state.status === 'connected')
  room.drop = true
  const t = provider.doc.getText('t')
  t.insert(0, 'abc😀d')
  t.delete(1, 1) // 「b」を消す
  await wait(10)
  room.drop = false
  room.rejectWith = 'content'
  for (const s of [...room.sockets]) s.close(1006)
  await until(() => discarded.length > 0)
  expect(discarded).toEqual(['ac😀d'])
})

test('updates held on a connection that has since been replaced are applied without marking that old connection synced', async () => {
  const { provider } = open()
  await until(() => provider.state.status === 'connected')
  provider.setGate({ holding: () => true })
  room.broadcast(otherEdit((t) => t.insert(0, 'held before')))
  await until(() => provider.heldCount === 1)
  for (const s of [...room.sockets]) s.close(1006)
  await until(() => provider.state.status === 'connected' || provider.heldCount > 1)
  provider.setGate(null)
  expect(text(provider.doc)).toBe('held before')
  await until(() => provider.state.status === 'connected')
})
