// TY-1: 画面の側で、自分の更新を W の間まとめて送る（SPEC_room_writes_v02 6.1 の S1〜S10）。
// WebSocket を偽物にし、本物の部屋と同じ順で答える（room-provider-sync.test.ts と同じ作り）: つないだら hello、続けて部屋の
// step 1。画面の step 1 には step 2。本文の更新は当てて、**送った人にも**配り返す。hello の `sendWindowMs` で W を言う。
import { afterEach, expect, test } from 'bun:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
// biome-ignore lint/style/noRestrictedImports: S10 は、provider そのものの送る所の欄を確かめる（部屋にはつながない）。
import YProvider from 'y-partyserver/provider'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import ypsPackage from 'y-partyserver/package.json'
import webPackage from '../../package.json'
import { createRoomProvider, detachProviderSending, OUTBOX_FLUSH_BYTES, resendMessages } from './room-provider'
import { settleRoom } from './room-settle'

const realFetch = globalThis.fetch
let providers: ReturnType<typeof createRoomProvider>[] = []
afterEach(() => {
  globalThis.fetch = realFetch
  for (const p of providers) p.destroy()
  providers = []
  room = new Room()
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await wait(5)
  }
}

/** 偽の部屋。 */
class Room {
  doc = new Y.Doc()
  sockets = new Set<FakeSocket>()
  /** 画面から届いた本文の更新（step 2 と update。そのまま）。 */
  received: Uint8Array[] = []
  /** 届いたものの種類の順（'update'・'step2'・'awareness'・'step1'）。 */
  log: string[] = []
  /** hello で言う、まとめる間（undefined なら言わない＝古い部屋）。 */
  sendWindowMs: number | undefined = 500
  /** true の間、画面からの更新を当てずに捨てる（届く前に切れた、の代わり）。 */
  drop = false
  /** 届いた更新を、この理由で断る（write-rejected）。 */
  rejectWith: string | null = null
  /** 配り返しを、この時間だけ遅らせる（ミリ秒）。 */
  echoDelayMs = 0
  /** 次のこの数の本文の更新を、回数の上限（rate）で断る（TY-2）。 */
  rateLeft = 0
  /** rate の断りに添える待ち（undefined なら添えない）。 */
  rateRetryMs: number | undefined = 200
  /** rate で断った通の数。 */
  rated = 0

  helloMessage() {
    return `__YPS:${JSON.stringify({
      type: 'hello',
      role: 'editor',
      canEdit: true,
      kind: 'doc',
      rulesVersion: 2,
      rulesOk: true,
      frozen: false,
      rev: 0,
      ...(this.sendWindowMs === undefined ? {} : { sendWindowMs: this.sendWindowMs }),
    })}`
  }

  sync(sub: number, data: Uint8Array) {
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, 0)
    encoding.writeVarUint(e, sub)
    encoding.writeVarUint8Array(e, data)
    return encoding.toUint8Array(e)
  }

  onMessage(from: FakeSocket, data: Uint8Array) {
    const d = decoding.createDecoder(data)
    const type = decoding.readVarUint(d)
    if (type === 1) {
      this.log.push('awareness')
      return
    }
    if (type !== 0) return
    const sub = decoding.readVarUint(d)
    const payload = decoding.readVarUint8Array(d)
    if (sub === 0) {
      this.log.push('step1')
      from.deliver(this.sync(1, Y.encodeStateAsUpdate(this.doc, payload)))
      return
    }
    this.log.push(sub === 1 ? 'step2' : 'update')
    this.received.push(payload)
    if (this.drop) return
    if (this.rateLeft > 0 && payload.byteLength > 2) {
      this.rateLeft--
      this.rated++
      from.deliver(
        `__YPS:${JSON.stringify({ type: 'write-rejected', reason: 'rate', ...(this.rateRetryMs === undefined ? {} : { retryAfterMs: this.rateRetryMs }) })}`,
      )
      return
    }
    if (this.rejectWith) {
      from.deliver(`__YPS:${JSON.stringify({ type: 'write-rejected', reason: this.rejectWith })}`)
      return
    }
    Y.applyUpdate(this.doc, payload)
    const echo = () => {
      for (const s of this.sockets) s.deliver(this.sync(2, payload))
    }
    if (this.echoDelayMs > 0) setTimeout(echo, this.echoDelayMs)
    else echo()
  }

  /** 本文の更新の通（step 2 の空の差分は数えない）。 */
  updates() {
    return this.log.filter((k) => k === 'update').length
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

let ticketBodies: Record<string, unknown>[] = []
function tickets() {
  ticketBodies = []
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    ticketBodies.push(JSON.parse(String(init?.body ?? '{}')))
    return Response.json({ ticket: 't', role: 'editor', rulesVersion: 1 })
  }) as unknown as typeof fetch
}

function open(opts: { onDiscard?: (d: { text: string }) => void; noTakeover?: boolean; artifactId?: string } = {}) {
  tickets()
  const provider = createRoomProvider({
    artifactId: opts.artifactId ?? 'doc-1',
    rulesVersion: 2,
    WebSocketPolyfill: FakeSocket,
    onDiscard: opts.onDiscard,
    ...(opts.noTakeover ? { detachSending: () => null } : {}),
  })
  providers.push(provider)
  return provider
}

async function connected() {
  const provider = open()
  await until(() => provider.state.status === 'connected')
  return provider
}

const body = (doc: Y.Doc) => doc.getText('t')
/** 1字ずつ、別々の更新として打つ。 */
function typeChars(doc: Y.Doc, chars: string) {
  for (const ch of chars) body(doc).insert(body(doc).length, ch)
}
const socketOf = () => [...room.sockets][0] as FakeSocket

// ---- S10: provider の送る所 ----

test('S10: y-partyserver is pinned, and its provider has both send hooks; once detached it sends nothing by itself', async () => {
  // 版を固定する（^ や ~ を付けない）。上げるときは、このテストが通ること。
  expect(webPackage.dependencies['y-partyserver']).toBe('2.2.0')
  expect(ypsPackage.version).toBe('2.2.0')
  const sent: unknown[] = []
  class Recorder {
    readyState = 1
    readonly OPEN = 1
    binaryType = 'arraybuffer'
    addEventListener() {}
    send(data: unknown) {
      sent.push(data)
    }
    close() {}
  }
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  const provider = new YProvider('localhost', 'x', doc, {
    connect: false,
    awareness,
    disableBc: true,
    WebSocketPolyfill: Recorder as unknown as typeof WebSocket,
  })
  const fields = provider as unknown as { _updateHandler: unknown; _awarenessUpdateHandler: unknown }
  expect(typeof fields._updateHandler).toBe('function')
  expect(typeof fields._awarenessUpdateHandler).toBe('function')
  // つながった形にする（provider が送るのは wsconnected で ws が開いているときだけ）。
  const live = provider as unknown as { ws: unknown; wsconnected: boolean }
  live.ws = new Recorder()
  live.wsconnected = true
  doc.getText('t').insert(0, 'a')
  expect(sent).toHaveLength(1)
  const detached = detachProviderSending(provider)
  expect(detached).not.toBeNull()
  doc.getText('t').insert(1, 'b')
  awareness.setLocalStateField('x', 1)
  expect(sent).toHaveLength(1)
  // 外した送り口を呼ぶと、provider の道で送る。
  detached?.sendUpdate(Y.encodeStateAsUpdate(doc))
  detached?.sendAwareness({ added: [], updated: [doc.clientID], removed: [] })
  expect(sent).toHaveLength(3)
  provider.destroy()
  awareness.destroy()
})

test('S10: a provider without the hooks is left alone (null), and the screen sends each update on its own, losing nothing', async () => {
  expect(detachProviderSending({ doc: new Y.Doc(), awareness: null } as unknown as YProvider)).toBeNull()
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (msg: string) => warnings.push(String(msg))
  try {
    const provider = open({ noTakeover: true })
    await until(() => provider.state.status === 'connected')
    typeChars(provider.doc, 'abc')
    await wait(20)
    // 今の動き: 1字ずつ、すぐ届く（W を待たない）。
    expect(room.updates()).toBe(3)
    expect(body(room.doc).toString()).toBe('abc')
    // 次の券では「まとめる」と名乗らない。
    socketOf().close(4500)
    await until(() => ticketBodies.length >= 2 && provider.state.status === 'connected')
    expect(ticketBodies[0]?.batches).toBe(true)
    expect(ticketBodies.at(-1)?.batches).toBe(false)
  } finally {
    console.warn = realWarn
  }
  // 1度だけ（ほかのテストが先に出していれば 0）。中身は出さない。
  expect(warnings.filter((w) => w.includes('send hooks')).length).toBeLessThanOrEqual(1)
})

// ---- S1・S7・S9 ----

test('S9: the screen says it batches when it asks for a ticket', async () => {
  await connected()
  expect(ticketBodies[0]?.batches).toBe(true)
})

test('S1: the first update goes at once; the ones within W go as one merged update at the end of W', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, 'a')
  expect(room.updates()).toBe(1)
  typeChars(provider.doc, 'bcdef')
  await wait(100)
  expect(room.updates()).toBe(1)
  await until(() => room.updates() === 2, 1000)
  expect(body(room.doc).toString()).toBe('abcdef')
  // 合わせて2通（1字ずつなら 6 通）。
  await wait(600)
  expect(room.updates()).toBe(2)
})

test('S1: typing on and on sends about one update per W', async () => {
  const provider = await connected()
  const startedAt = Date.now()
  for (let i = 0; i < 30; i++) {
    body(provider.doc).insert(body(provider.doc).length, 'x')
    await wait(50)
  }
  await until(() => body(room.doc).length === 30, 2000)
  const elapsed = Date.now() - startedAt
  // 1.5 秒ほど打って、1通ずつなら 30 通。W = 500 なら 最初の1通 ＋ 打った時間 ÷ W ほど。
  expect(room.updates()).toBeLessThanOrEqual(Math.ceil(elapsed / 500) + 2)
})

test('S7: a room that does not say a window (older room) or says 0 gets each update at once', async () => {
  for (const w of [undefined, 0]) {
    room = new Room()
    room.sendWindowMs = w
    const provider = await connected()
    typeChars(provider.doc, 'abc')
    expect(room.updates()).toBe(3)
    provider.destroy()
  }
})

// ---- S2 ----

test('S2: hiding the tab, leaving the editing place, a big paste and closing the screen send at once', async () => {
  const provider = await connected()
  typeChars(provider.doc, 'ab')
  expect(room.updates()).toBe(1)
  // タブが隠れた。
  const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  try {
    document.dispatchEvent(new Event('visibilitychange'))
  } finally {
    if (visibility) Object.defineProperty(document, 'visibilityState', visibility)
    else delete (document as unknown as { visibilityState?: string }).visibilityState
  }
  expect(room.updates()).toBe(2)
  // フォーカスが外れた。
  typeChars(provider.doc, 'c')
  typeChars(provider.doc, 'd')
  const before = room.updates()
  document.body.dispatchEvent(new Event('focusout', { bubbles: true }))
  expect(room.updates()).toBe(before + 1)
  expect(body(room.doc).toString()).toBe('abcd')
  // ためた分が 16 KiB を越えた。
  typeChars(provider.doc, 'e')
  const big = 'y'.repeat(OUTBOX_FLUSH_BYTES / 2)
  const atBig = room.updates()
  body(provider.doc).insert(body(provider.doc).length, big)
  body(provider.doc).insert(body(provider.doc).length, big)
  body(provider.doc).insert(body(provider.doc).length, 'z')
  expect(room.updates()).toBeGreaterThan(atBig)
  // 画面を閉じる（別の文書へ移る）: ためた分を、閉じる前に送る。
  typeChars(provider.doc, 'END')
  provider.destroy()
  expect(body(room.doc).toString().endsWith('zEND')).toBe(true)
})

test('S2: pagehide sends what is waiting before it takes my cursor back', async () => {
  const provider = await connected()
  typeChars(provider.doc, 'ab')
  provider.awareness.setLocalStateField('text', { at: 1 })
  room.log = []
  window.dispatchEvent(new Event('pagehide'))
  expect(body(room.doc).toString()).toBe('ab')
  expect(room.log[0]).toBe('update')
  expect(room.log).toContain('awareness')
})

// ---- S5 ----

test('S5: my cursor goes right after the batched update, not before; with nothing waiting it goes at once', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, 'a')
  room.log = []
  provider.awareness.setLocalStateField('text', { at: 1 })
  expect(room.log).toEqual(['awareness'])
  typeChars(provider.doc, 'bc')
  provider.awareness.setLocalStateField('text', { at: 3 })
  expect(room.log).toEqual(['awareness'])
  await until(() => room.log.length >= 3, 1000)
  expect(room.log).toEqual(['awareness', 'update', 'awareness'])
})

// ---- S3 ----

test('S3: when the room refuses a batched update, the text only this screen had is handed over', async () => {
  const lost: string[] = []
  const provider = open({ onDiscard: (d) => lost.push(d.text) })
  await until(() => provider.state.status === 'connected')
  body(provider.doc).insert(0, 'kept ')
  await until(() => body(room.doc).length === 5)
  room.rejectWith = 'content'
  typeChars(provider.doc, 'hello')
  // まとめている間も、「部屋が受け取ったと分かっていない」に数える。
  expect(provider.pendingCount).toBeGreaterThan(0)
  await until(() => lost.length > 0, 2000)
  expect(lost[0]).toBe('hello')
})

// ---- S8 ----

test('S8: after typing 300 characters while cut off, the resend on reconnect is at most 5 updates and the room has it all', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, '>')
  await until(() => body(room.doc).length === 1)
  // 切れている（届かない）間に 300 字。
  room.drop = true
  for (let i = 0; i < 300; i++) body(provider.doc).insert(body(provider.doc).length, String(i % 10))
  provider.awareness.setLocalStateField('x', 1)
  await wait(20)
  room.drop = false
  room.log = []
  room.received = []
  socketOf().close(4500)
  await until(() => body(room.doc).toString() === body(provider.doc).toString(), 3000)
  const resent = room.log.filter((k) => k === 'update').length
  expect(resent).toBeLessThanOrEqual(5)
  expect(resent).toBeGreaterThanOrEqual(1)
  // 送り直しは、差分（step 2）より先。
  expect(room.log.indexOf('update')).toBeLessThan(room.log.indexOf('step2'))
  await until(() => provider.pendingCount === 0)
})

test('S8: the resend merges only what is continuous, and splits past the size limit', () => {
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on('update', (u: Uint8Array) => updates.push(u))
  for (const ch of 'abcdef') doc.getText('t').insert(doc.getText('t').length, ch)
  const me = doc.clientID
  const items = updates.map((update) => {
    const meta = Y.parseUpdateMeta(update)
    return { update, start: meta.from.get(me) ?? 0, end: meta.to.get(me) ?? 0 }
  })
  // 続いている 6 つ → 1通。
  const all = resendMessages(items, 1 << 20)
  expect(all).toHaveLength(1)
  const check = new Y.Doc()
  Y.applyUpdate(check, all[0] as Uint8Array)
  expect(check.getText('t').toString()).toBe('abcdef')
  // 古い分を手放して抜けた（b と c が無い）: 抜けの前後で分ける。
  const gapped = [items[0], items[3], items[4], items[5]] as typeof items
  const parts = resendMessages(gapped, 1 << 20)
  expect(parts).toHaveLength(2)
  for (const part of parts) {
    const decoded = Y.decodeUpdate(part)
    expect(decoded.structs.some((s) => s.constructor.name === 'Skip')).toBe(false)
  }
  // 大きさの上限で分ける。
  const one = (items[0] as (typeof items)[number]).update.byteLength
  expect(resendMessages(items, one * 2).length).toBeGreaterThan(1)
})

// ---- S4 ----

test('S4: settleRoom sends what is waiting and resolves once the room has echoed it back', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, 'a')
  await until(() => provider.pendingCount === 0)
  room.echoDelayMs = 150
  typeChars(provider.doc, 'bcd')
  const startedAt = Date.now()
  const waiting = settleRoom('doc-1')
  // 待たずに送った。
  expect(room.updates()).toBe(2)
  expect(body(room.doc).toString()).toBe('abcd')
  await waiting
  const took = Date.now() - startedAt
  expect(took).toBeGreaterThanOrEqual(140)
  expect(took).toBeLessThan(1000)
  expect(provider.pendingCount).toBe(0)
})

test('S4: a deletion only is waited for too (by the deletions the room echoes back)', async () => {
  const provider = await connected()
  typeChars(provider.doc, 'abc')
  await until(() => provider.pendingCount === 0 && body(room.doc).length === 3)
  await wait(600)
  room.echoDelayMs = 150
  body(provider.doc).delete(0, 1)
  body(provider.doc).delete(0, 1)
  const startedAt = Date.now()
  expect(await provider.settle(3000)).toBe(true)
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140)
  expect(body(room.doc).toString()).toBe('c')
})

test('S4: it does not wait when cut off, gives up at the limit, and does nothing for a room that is not open', async () => {
  const provider = await connected()
  // 開いていない部屋: すぐ終わる。
  await settleRoom('doc-other')
  // 上限: 配り返されない（届く前に切れた、の代わり）。
  room.drop = true
  body(provider.doc).insert(0, 'x')
  const startedAt = Date.now()
  expect(await provider.settle(200)).toBe(false)
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(190)
  // 切れた: 待っている操作は、待たずに進む。
  const waiting = provider.settle(3000)
  socketOf().close(4500)
  expect(await waiting).toBe(false)
  // つなぎ直している間は、待たない。
  const t0 = Date.now()
  await provider.settle(3000)
  expect(Date.now() - t0).toBeLessThan(100)
})

test('S4 and S8 together: two screens typing at once end up the same, and settle on both', async () => {
  const a = open({ artifactId: 'doc-a' })
  const b = open({ artifactId: 'doc-a' })
  await until(() => a.state.status === 'connected' && b.state.status === 'connected')
  for (let i = 0; i < 20; i++) {
    body(a.doc).insert(body(a.doc).length, 'a')
    body(b.doc).insert(0, 'b')
    await wait(15)
  }
  await settleRoom('doc-a')
  await until(() => body(a.doc).toString() === body(b.doc).toString() && body(a.doc).length === 40, 2000)
  expect(body(room.doc).toString()).toBe(body(a.doc).toString())
})

// ---- TY-2: 回数の上限の断り（rate） ----

test('TY-2: the screen says it knows the rate refusal when it asks for a ticket (and stops saying so once it cannot batch)', async () => {
  await connected()
  expect(ticketBodies[0]?.knowsRate).toBe(true)
})

test('TY-2: on rate, the screen keeps its text, sends nothing until the wait is over, then sends what was not taken as one update', async () => {
  const lost: string[] = []
  const provider = open({ onDiscard: (d) => lost.push(d.text) })
  await until(() => provider.state.status === 'connected')
  body(provider.doc).insert(0, '>')
  await until(() => body(room.doc).length === 1)
  await wait(600) // the next one goes at once
  room.rateLeft = 1
  room.rateRetryMs = 1200 // well past the typing below, even on a busy machine
  room.log = []
  body(provider.doc).insert(1, 'a') // refused with rate
  await until(() => room.rated === 1)
  // Typing on while paused: nothing reaches the room, not even after W.
  for (const ch of 'bcdefgh') {
    body(provider.doc).insert(body(provider.doc).length, ch)
    await wait(30)
  }
  await wait(50)
  expect(room.updates()).toBe(1)
  expect(provider.state.status).toBe('connected')
  // After the wait: one merged update, and the room has everything in order.
  await until(() => body(room.doc).toString() === '>abcdefgh', 4000)
  expect(room.updates()).toBe(2)
  expect(lost).toEqual([])
  expect(provider.pendingCount).toBe(0)
  expect(ticketBodies).toHaveLength(1) // not reconnected
})

test('TY-2: the cursor waits until after the resend; a missing or odd wait is clamped (at least 100 ms)', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, '>')
  await until(() => body(room.doc).length === 1)
  await wait(600)
  room.rateLeft = 1
  room.rateRetryMs = undefined // the default wait (2 s) is used
  room.log = []
  body(provider.doc).insert(1, 'a')
  await until(() => room.rated === 1)
  body(provider.doc).insert(2, 'b')
  provider.awareness.setLocalStateField('cursor', 2)
  await wait(700)
  expect(room.log.filter((k) => k === 'update' || k === 'awareness')).toEqual(['update'])
  await until(() => body(room.doc).toString() === '>ab', 3000)
  // The resend first, then my cursor.
  const after = room.log.slice(1).filter((k) => k === 'update' || k === 'awareness')
  expect(after[0]).toBe('update')
  await until(() => room.log.includes('awareness'))
})

test('TY-2: closing the screen while paused still sends what was typed (S2), and so does pagehide', async () => {
  for (const leave of ['destroy', 'pagehide'] as const) {
    const provider = await connected()
    const start = body(room.doc).length
    body(provider.doc).insert(body(provider.doc).length, '>')
    await until(() => body(room.doc).length === start + 1)
    await wait(600)
    room.rateLeft = 1
    room.rateRetryMs = 5000 // longer than the test: the resume timer must not be what sends it
    body(provider.doc).insert(body(provider.doc).length, 'a')
    await until(() => room.rated === (leave === 'destroy' ? 1 : 2))
    typeChars(provider.doc, 'bc')
    await wait(50)
    expect(body(room.doc).toString().endsWith('>')).toBe(true)
    if (leave === 'destroy') provider.destroy()
    else window.dispatchEvent(new Event('pagehide'))
    expect(body(room.doc).toString().endsWith('>abc')).toBe(true)
    provider.destroy()
  }
})

test('TY-2: refused again after the wait: it waits again and still loses nothing', async () => {
  const provider = await connected()
  body(provider.doc).insert(0, '>')
  await until(() => body(room.doc).length === 1)
  await wait(600)
  room.rateLeft = 2
  room.rateRetryMs = 150
  typeChars(provider.doc, 'xyz')
  await until(() => body(room.doc).toString() === '>xyz', 3000)
  expect(room.rated).toBe(2)
  expect(provider.pendingCount).toBe(0)
})

test('TY-2: a connection whose sending could not be taken over reconnects after the wait, keeping its text', async () => {
  const realWarn = console.warn
  console.warn = () => {}
  try {
    const lost: string[] = []
    const provider = open({ noTakeover: true, onDiscard: (d) => lost.push(d.text) })
    await until(() => provider.state.status === 'connected')
    room.rateLeft = 1
    room.rateRetryMs = 150
    body(provider.doc).insert(0, 'kept')
    await until(() => room.rated === 1)
    await until(() => body(room.doc).toString() === 'kept', 3000)
    expect(ticketBodies.length).toBeGreaterThanOrEqual(2)
    expect(ticketBodies.at(-1)?.knowsRate).toBe(false)
    expect(lost).toEqual([])
  } finally {
    console.warn = realWarn
  }
})
