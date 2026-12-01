import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BOARD_RULES_TARGET,
  CLOSE_CODES,
  DOC_TEXT_FIELD,
  ROOM_RULES_VERSION,
  type RoomMessage,
  parseRoomMessage,
} from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import YProvider from 'y-partyserver/provider'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { type DevServer, makeSecret, sleep, startDevServer, waitFor } from './dev-server'

const config = 'test/workerd/fixtures/wrangler.t1-4a.jsonc'
const apiDir = join(import.meta.dir, '../..')
const wrangler = join(apiDir, '../../node_modules/.bin/wrangler')
let stateDir: string
let server: DevServer
let secret: string
const openSockets = new Set<Peer>()

async function start() {
  server = await startDevServer({ config, stateDir, vars: { ROOM_TICKET_SECRET: secret } })
}

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-room-'))
  secret = makeSecret()
  const result = Bun.spawnSync(
    [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', stateDir],
    { cwd: apiDir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } },
  )
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || result.stdout.toString())
  await start()
})
afterEach(() => {
  for (const peer of openSockets) peer.destroy()
  openSockets.clear()
})
afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

interface Cast {
  doc: string
  board: string
  owner: string
  editor: string
  viewer: string
  commenter: string
  outsider: string
  orgId: string
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(server.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`fixture request failed with ${response.status}`)
  return (await response.json()) as T
}

const cast = () => post<Cast>('/fixture/cast')
const path = (id: string) => `/api/artifacts/${id}/room`
const change = (id: string, data: object) => post(`/fixture/${id}/change`, data)
const notices = (id: string, data: object) =>
  post<{ delivered: boolean; status?: number }>(`/fixture/${id}/notify`, data)

async function inspect(id: string) {
  const response = await fetch(`${server.base}/fixture/${id}/inspect`)
  if (!response.ok) throw new Error(`room inspect returned ${response.status}\n${server.logs()}`)
  return (await response.json()) as { instance: string; frozen: boolean; store: { rev: number; updateRows: number } }
}

async function ticketResponse(id: string, user: string, origin = server.base, rulesVersion = ROOM_RULES_VERSION) {
  return fetch(`${server.base}${path(id)}-ticket`, {
    method: 'POST',
    headers: { origin, 'x-fixture-session': user, 'content-type': 'application/json' },
    body: JSON.stringify({ rulesVersion }),
  })
}
async function ticket(id: string, user: string, rules?: number): Promise<string> {
  const r = await ticketResponse(id, user, server.base, rules)
  if (!r.ok) throw new Error(`room ticket failed with status ${r.status}: ${await r.text()}`)
  return ((await r.json()) as { ticket: string }).ticket
}
function upgrade(id: string, user: string, value: string, origin = server.base) {
  return fetch(`${server.base}${path(id)}?ticket=${encodeURIComponent(value)}`, {
    headers: {
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-version': '13',
      origin,
      'x-fixture-session': user,
    },
    redirect: 'manual',
  })
}

class Peer {
  readonly socket: WebSocket
  readonly doc = new Y.Doc()
  readonly messages: RoomMessage[] = []
  readonly sequence: number[] = []
  closeCode: number | null = null
  synced = false
  readonly text = this.doc.getText(DOC_TEXT_FIELD)

  constructor(id: string, userId: string, value: string) {
    this.socket = new WebSocket(`${server.wsBase}${path(id)}?ticket=${encodeURIComponent(value)}`, {
      headers: { origin: server.base, 'x-fixture-session': userId, 'x-room-role': 'owner' },
    })
    this.socket.binaryType = 'arraybuffer'
    this.socket.addEventListener('open', () => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      sync.writeSyncStep1(encoder, this.doc)
      this.socket.send(encoding.toUint8Array(encoder))
    })
    this.socket.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        if (event.data.startsWith('__YPS:')) {
          const parsed = parseRoomMessage(event.data.slice(6))
          if (parsed) this.messages.push(parsed)
        }
        return
      }
      const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer))
      if (decoding.readVarUint(decoder) !== 0) return
      const reply = encoding.createEncoder()
      encoding.writeVarUint(reply, 0)
      const subtype = sync.readSyncMessage(decoder, reply, this.doc, this)
      this.sequence.push(subtype)
      if (subtype === sync.messageYjsSyncStep2) this.synced = true
      if (encoding.length(reply) > 1) this.socket.send(encoding.toUint8Array(reply))
    })
    this.socket.addEventListener('close', ({ code }) => {
      this.closeCode = code
    })
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this || this.socket.readyState !== WebSocket.OPEN) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      sync.writeUpdate(encoder, update)
      this.socket.send(encoding.toUint8Array(encoder))
    })
  }

  destroy() {
    this.socket.close()
    this.doc.destroy()
  }
}

async function connect(id: string, user: string, rules?: number) {
  const peer = new Peer(id, user, await ticket(id, user, rules))
  openSockets.add(peer)
  await waitFor(() => peer.synced || peer.closeCode !== null, 'sync or close')
  if (!peer.synced) throw new Error(`unexpected close ${peer.closeCode}\n${server.logs()}`)
  return peer
}

describe('room in real local workerd', () => {
  test('separate sessions, same Origin, and one-use tickets are enforced across the boundary', async () => {
    const s = await cast()
    const value = await ticket(s.doc, s.editor)
    const badIssue = await ticketResponse(s.doc, s.editor, 'https://other.example')
    expect(badIssue.status).toBe(403)
    expect((await ticketResponse(s.doc, s.outsider)).status).toBe(404)
    expect((await upgrade(s.doc, s.editor, value, 'https://other.example')).status).toBe(403)
    expect((await upgrade(s.doc, s.owner, value)).status).toBe(403)
    expect((await upgrade(s.board, s.editor, value)).status).toBe(401)
    expect((await upgrade(s.doc, s.editor, 'invalid')).status).toBe(401)
    const a = new Peer(s.doc, s.editor, value)
    openSockets.add(a)
    await waitFor(() => a.synced || a.closeCode !== null, 'valid ticket sync')
    expect(a.synced).toBe(true)
    expect(a.messages[0]).toMatchObject({ type: 'hello', role: 'editor' })
    expect((await upgrade(s.doc, s.editor, value)).status).toBe(401)
  })

  test('the official client exchanges both directions with the real room', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const value = await ticket(s.doc, s.editor)
    class FixtureSocket extends WebSocket {
      constructor(url: string | URL) {
        super(url, { headers: { origin: server.base, 'x-fixture-session': s.editor } })
      }
    }
    const doc = new Y.Doc()
    const provider = new YProvider(new URL(server.base).host, s.doc, doc, {
      prefix: path(s.doc),
      protocol: 'ws',
      params: { ticket: value },
      connect: false,
      disableBc: true,
      WebSocketPolyfill: FixtureSocket,
    })
    try {
      await provider.connect()
      await waitFor(() => provider.synced, 'official provider sync')
      const body = doc.getText(DOC_TEXT_FIELD)
      a.text.insert(0, 'from room')
      await waitFor(() => body.toString() === 'from room', 'official provider receive')
      body.insert(body.length, ' and client')
      await waitFor(() => a.text.toString() === 'from room and client', 'official provider send')
      expect((await inspect(s.doc)).store.rev).toBe(2)
    } finally {
      provider.destroy()
      doc.destroy()
    }
  })

  test('roles, content kind, and rules version gate real WebSocket updates', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const viewer = await connect(s.doc, s.viewer)
    const commenter = await connect(s.doc, s.commenter)
    const outdated = await connect(s.doc, s.editor, ROOM_RULES_VERSION + 1)
    // ボードは段3a の版を名乗る（T3a-2）。ボードの決まりに無い中身（文字の欄）は、持ち主でも断る（content）。
    const board = await connect(s.board, s.owner, BOARD_RULES_TARGET)
    a.text.insert(0, 'shared')
    await waitFor(() => viewer.text.toString() === 'shared', 'owner update')
    expect(a.sequence[0]).toBe(sync.messageYjsSyncStep1)
    expect(outdated.messages[0]).toMatchObject({ type: 'hello', rulesOk: false, canEdit: false })
    expect(board.messages[0]).toMatchObject({ type: 'hello', kind: 'board', canEdit: true })
    for (const peer of [viewer, commenter, outdated, board]) peer.text.insert(0, 'local only')
    for (const [peer, reason] of [
      [viewer, 'read-only'],
      [commenter, 'read-only'],
      [outdated, 'rules-mismatch'],
      [board, 'content'],
    ] as const) {
      await waitFor(() => peer.messages.some((m) => m.type === 'write-rejected' && m.reason === reason), reason)
    }
    a.doc.getMap('not-allowed').set('key', 'bad')
    await waitFor(
      () => a.messages.some((m) => m.type === 'write-rejected' && m.reason === 'content'),
      'wrong content type',
    )
    expect((await inspect(s.doc)).store.rev).toBe(1)
    expect((await inspect(s.board)).store.rev).toBe(0)
  })

  test('downgrade, revocation, membership removal and idle expiry close real connections', async () => {
    const s = await cast()
    const old = await ticket(s.doc, s.editor)
    const a = new Peer(s.doc, s.editor, old)
    openSockets.add(a)
    await waitFor(() => a.synced, 'old access')
    const b = await connect(s.doc, s.commenter)
    const c = await connect(s.doc, s.viewer)
    await change(s.doc, { userId: s.editor, role: 'viewer' })
    expect(await notices(s.doc, { kind: 'access-changed' })).toEqual({ delivered: true, status: 200 })
    await waitFor(() => a.closeCode === CLOSE_CODES.roleChanged, 'downgraded editor close')
    expect((await upgrade(s.doc, s.editor, old)).status).toBe(401)
    const lower = await connect(s.doc, s.editor)
    expect(lower.messages[0]).toMatchObject({ role: 'viewer', canEdit: false })
    await change(s.doc, { userId: s.editor, action: 'revoke' })
    await change(s.doc, { userId: s.commenter, action: 'remove', orgId: s.orgId })
    await change(s.doc, { userId: s.viewer, expiresAt: Date.now() + 700 })
    await notices(s.doc, { kind: 'access-changed' })
    await waitFor(
      () => lower.closeCode === CLOSE_CODES.forbidden && b.closeCode === CLOSE_CODES.forbidden,
      'revocation',
    )
    await waitFor(() => c.closeCode === CLOSE_CODES.forbidden, 'expiry alarm')
    expect((await ticketResponse(s.doc, s.editor)).status).toBe(404)
    expect((await ticketResponse(s.doc, s.commenter)).status).toBe(404)
    expect((await ticketResponse(s.doc, s.viewer)).status).toBe(404)
  })

  test('SQLite rollback withholds a failed update; restarting the worker retains the preceding revision', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const b = await connect(s.doc, s.editor)
    a.text.insert(0, 'durable')
    await waitFor(() => b.text.toString() === 'durable', 'committed update')
    expect((await fetch(`${server.base}/fixture/${s.doc}/fail-save`)).status).toBe(200)
    a.text.insert(7, ' discarded')
    await waitFor(() => a.closeCode === CLOSE_CODES.saveFailed, 'failed save close')
    expect(b.text.toString()).toBe('durable')
    expect((await inspect(s.doc)).store.rev).toBe(1)
    b.destroy()
    await server.stop()
    await start()
    const next = await connect(s.doc, s.owner)
    expect(next.text.toString()).toBe('durable')
    expect((await inspect(s.doc)).store.rev).toBe(1)
  })

  test('a failed apply leaves no durable row and a fresh instance can open the room', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const b = await connect(s.doc, s.editor)
    a.text.insert(0, 'prior')
    await waitFor(() => b.text.toString() === 'prior', 'prior update')
    const before = await inspect(s.doc)
    expect((await fetch(`${server.base}/fixture/${s.doc}/fail-apply`)).status).toBe(200)
    a.text.insert(5, ' discarded')
    await waitFor(() => a.closeCode !== null, 'failed transaction close')
    expect(b.text.toString()).toBe('prior')
    // 部屋は答えを出した後（room.ts の DROP_AFTER_REPLY_MS 後）に落ちる。見に行った要求が落ちる瞬間に重なると、その要求は
    // 落とされる（試しの覗き口は、落とす待ちの間も断らない）。それは「まだ」として数え直す（TF-10）。
    await waitFor(async () => (await inspect(s.doc).catch(() => before)).instance !== before.instance, 'room reset')
    const next = await connect(s.doc, s.owner)
    expect(next.text.toString()).toBe('prior')
    expect((await inspect(s.doc)).store.rev).toBe(before.store.rev)
  })

  test('TC-9: a write under another person’s client number is refused, also after a restart; the owner’s offline edit lands', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const viewer = await connect(s.doc, s.viewer)
    a.text.insert(0, 'a')
    await waitFor(() => viewer.text.toString() === 'a', 'first write')
    // 切れている間の編集のまね: 同じ番号の文書で、続きを書く（まだ送らない）。
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(a.doc))
    offline.clientID = a.doc.clientID
    const sv = Y.encodeStateVector(offline)
    offline.getText(DOC_TEXT_FIELD).insert(1, 'b')
    const mine = Y.encodeStateAsUpdate(offline, sv)
    a.destroy()
    // 部屋の実体を立て直す（持ち主は本物の SQLite に残る）。
    viewer.destroy()
    await server.stop()
    await start()
    // ほかの人（編集の人）が、同じ番号・同じ通し番号で先に書く。
    const attacker = await connect(s.doc, s.editor)
    const forged = new Y.Doc()
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(attacker.doc))
    forged.clientID = a.doc.clientID
    const fsv = Y.encodeStateVector(forged)
    forged.getText(DOC_TEXT_FIELD).insert(1, 'X')
    const send = (peer: Peer, update: Uint8Array) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      sync.writeUpdate(encoder, update)
      peer.socket.send(encoding.toUint8Array(encoder))
    }
    send(attacker, Y.encodeStateAsUpdate(forged, fsv))
    const refused = () => attacker.messages.some((m) => m.type === 'write-rejected' && m.detail === 'room.client-taken')
    // 断られるか、（直しが無ければ）部屋が受けるまで待つ。
    await waitFor(async () => refused() || (await inspect(s.doc)).store.rev > 1, 'forged write handled')
    // 本人がつなぎ直して、切れていた間の編集を送る。
    const back = await connect(s.doc, s.owner)
    send(back, mine)
    await waitFor(async () => (await inspect(s.doc)).store.rev > 1, 'owner write handled')
    const reader = await connect(s.doc, s.viewer)
    expect(reader.text.toString()).toBe('ab')
    expect(back.messages.some((m) => m.type === 'write-rejected')).toBe(false)
    expect(refused()).toBe(true)
    forged.destroy()
    offline.destroy()
  })

  test('TC-10: pending-only writes stay within the per-person cap, also after a restart; the stored rows stay small', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    a.text.insert(0, 'a')
    await waitFor(async () => (await inspect(s.doc)).store.rev >= 1, 'first write')
    const KIB = 1024
    /** 番号 `client` の待ち: 通し番号 `clock` から `size` 字。左の隣は、まだ無い `clock - 1`。 */
    const piece = (client: number, clock: number, size: number) => {
      const e = encoding.createEncoder()
      encoding.writeVarUint(e, 1)
      encoding.writeVarUint(e, 1)
      encoding.writeVarUint(e, client)
      encoding.writeVarUint(e, clock)
      encoding.writeUint8(e, 0x80 | 4)
      encoding.writeVarUint(e, client)
      encoding.writeVarUint(e, clock - 1)
      encoding.writeVarString(e, 'p'.repeat(size))
      encoding.writeVarUint(e, 0)
      return encoding.toUint8Array(e)
    }
    const send = (peer: Peer, update: Uint8Array) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      sync.writeUpdate(encoder, update)
      peer.socket.send(encoding.toUint8Array(encoder))
    }
    const look = async () =>
      (await inspect(s.doc)) as unknown as {
        pendingBytes: number
        store: { rev: number; updateBytes: number; snapshotBytes: number }
      }
    const refused = (peer: Peer) =>
      peer.messages.some((m) => m.type === 'write-rejected' && m.detail === 'room.pending-too-large')
    let attacker = await connect(s.doc, s.editor)
    for (let i = 0; i < 2; i++) {
      // 待ちだけの書き込みは、改訂番号を進めない（見える中身が変わらない）。待ちの大きさで待つ。
      const pending = (await look()).pendingBytes
      send(attacker, piece(90_000 + i, 1, 100 * KIB))
      await waitFor(async () => (await look()).pendingBytes > pending, `pending write ${i}`)
    }
    const kept = (await look()).pendingBytes
    expect(kept).toBeGreaterThan(200 * KIB)
    for (let i = 2; i < 6; i++) {
      send(attacker, piece(90_000 + i, 1, 100 * KIB))
      await waitFor(() => refused(attacker), `pending write ${i} refused`)
      attacker = await connect(s.doc, s.editor)
    }
    const before = await look()
    expect(before.pendingBytes).toBe(kept)
    expect(before.store.updateBytes + before.store.snapshotBytes).toBeLessThan(256 * KIB + 16 * KIB)
    // 立て直し（本物の SQLite から読み直す）の後も、待ちは残り、上限も効く。
    for (const peer of openSockets) peer.destroy()
    openSockets.clear()
    await server.stop()
    await start()
    const again = await connect(s.doc, s.editor)
    send(again, piece(90_010, 1, 100 * KIB))
    await waitFor(() => refused(again), 'refused after restart')
    expect((await look()).pendingBytes).toBe(kept)
    // ふつうの打鍵は通る。
    const writer = await connect(s.doc, s.owner)
    const rev = (await look()).store.rev
    writer.text.insert(1, 'b')
    await waitFor(async () => (await look()).store.rev > rev, 'ordinary write')
    expect(writer.messages.some((m) => m.type === 'write-rejected')).toBe(false)
  })

  test('real SQLite accepts the 1 MiB room row size and a 2 MB BLOB', async () => {
    const s = await cast()
    for (const bytes of [1_048_576, 2_000_000]) {
      const response = await fetch(`${server.base}/fixture/${s.doc}/blob?bytes=${bytes}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ length: bytes })
    }
  })

  test('idle hibernation preserves an open socket, its role, its state, and ping/pong', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner)
    const b = await connect(s.doc, s.viewer)
    a.text.insert(0, 'before')
    await waitFor(() => b.text.toString() === 'before', 'pre-hibernation update')
    const before = await inspect(s.doc)
    let pong = false
    b.socket.addEventListener('message', (event) => {
      if (event.data === 'pong') pong = true
    })
    await sleep(12_500)
    b.socket.send('ping')
    await waitFor(() => pong, 'automatic pong')
    const after = await inspect(s.doc)
    expect(after.instance).not.toBe(before.instance)
    expect(a.closeCode).toBeNull()
    a.text.insert(6, ' after')
    await waitFor(() => b.text.toString() === 'before after', 'post-hibernation update')
    expect((await inspect(s.doc)).store.rev).toBe(2)
  })
})
