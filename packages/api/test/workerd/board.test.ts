// T3a-2: ボードの部屋を、本物の workerd（`wrangler dev --local`）で確かめる。部屋の検査（別の種類の値のすり抜け、ID、
// キーと ID、サーバーの番号）、断られた接続だけが止まる、上限、Worker を立て直しても要素・重なりの順・消した印が同じ。
// 土台は room.test.ts と同じ（fixtures/t1-4a-worker.mjs。ボードは持ち主と、editor・viewer・commenter に共有してある）。
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type BoardElement, boardKv, checkLayout, isUntouched, readElements, semOf } from '@app/board'
import { BOARD_RULES_TARGET, CLOSE_CODES, type RoomMessage, parseRoomMessage } from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { EVIL, anyItem, craft, deletedChain, el, jsonItem } from '../../src/test/board'
import { type DevServer, makeSecret, startDevServer, waitFor } from './dev-server'

const config = 'test/workerd/fixtures/wrangler.t1-4a.jsonc'
const apiDir = join(import.meta.dir, '../..')
const wrangler = join(apiDir, '../../node_modules/.bin/wrangler')
let stateDir: string
let server: DevServer
let secret: string
const open = new Set<Peer>()

async function start() {
  server = await startDevServer({ config, stateDir, vars: { ROOM_TICKET_SECRET: secret } })
}

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-board-'))
  secret = makeSecret()
  const result = Bun.spawnSync(
    [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', stateDir],
    { cwd: apiDir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } },
  )
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || result.stdout.toString())
  await start()
})
afterEach(() => {
  for (const peer of open) peer.destroy()
  open.clear()
})
afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

interface Cast {
  board: string
  owner: string
  editor: string
  viewer: string
}

async function cast(): Promise<Cast> {
  const response = await fetch(`${server.base}/fixture/cast`, { method: 'POST' })
  if (!response.ok) throw new Error(`fixture cast failed with ${response.status}`)
  return (await response.json()) as Cast
}

async function inspect(id: string) {
  const response = await fetch(`${server.base}/fixture/${id}/inspect`)
  if (!response.ok) throw new Error(`room inspect returned ${response.status}\n${server.logs()}`)
  return (await response.json()) as { instance: string; store: { rev: number } }
}

const path = (id: string) => `/api/artifacts/${id}/room`

async function ticket(id: string, user: string, rulesVersion: number = BOARD_RULES_TARGET): Promise<string> {
  const r = await fetch(`${server.base}${path(id)}-ticket`, {
    method: 'POST',
    headers: { origin: server.base, 'x-fixture-session': user, 'content-type': 'application/json' },
    body: JSON.stringify({ rulesVersion }),
  })
  if (!r.ok) throw new Error(`room ticket failed with status ${r.status}: ${await r.text()}`)
  return ((await r.json()) as { ticket: string }).ticket
}

class Peer {
  readonly socket: WebSocket
  readonly doc = new Y.Doc()
  readonly messages: RoomMessage[] = []
  closeCode: number | null = null
  synced = false
  /** TF-7: 受けた本文の通数と最後の大きさ、当てるときに出た例外。 */
  readonly got = { frames: 0, lastBytes: 0, errors: [] as string[] }
  /** 手元のボード（`@app/ykv` の書き方。T3a-2b）。 */
  readonly map = (() => {
    const kv = boardKv(this.doc)
    return {
      set: (key: string, val: unknown) => kv.set(key, val),
      delete: (key: string) => kv.deleteMany([key]),
      get: (key: string) => kv.get(key),
      keys: () => kv.keys(),
    }
  })()

  constructor(id: string, userId: string, value: string) {
    this.socket = new WebSocket(`${server.wsBase}${path(id)}?ticket=${encodeURIComponent(value)}`, {
      headers: { origin: server.base, 'x-fixture-session': userId },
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
      this.got.frames++
      this.got.lastBytes = (event.data as ArrayBuffer).byteLength
      const reply = encoding.createEncoder()
      encoding.writeVarUint(reply, 0)
      let subtype: number
      try {
        subtype = sync.readSyncMessage(decoder, reply, this.doc, this)
      } catch (error) {
        this.got.errors.push(String((error as Error)?.stack ?? error).slice(0, 1500))
        throw error
      }
      if (subtype === sync.messageYjsSyncStep2) this.synced = true
      if (encoding.length(reply) > 1) this.socket.send(encoding.toUint8Array(reply))
    })
    this.socket.addEventListener('close', ({ code }) => {
      this.closeCode = code
    })
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return
      this.send(update)
    })
  }

  /** 本文の更新を1通送る（手で組み立てた更新も）。 */
  send(update: Uint8Array) {
    if (this.socket.readyState !== WebSocket.OPEN) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, update)
    this.socket.send(encoding.toUint8Array(encoder))
  }

  rejected(): Extract<RoomMessage, { type: 'write-rejected' }>[] {
    return this.messages.filter(
      (m): m is Extract<RoomMessage, { type: 'write-rejected' }> => m.type === 'write-rejected',
    )
  }

  destroy() {
    this.socket.close()
    this.doc.destroy()
  }
}

async function connect(id: string, user: string, rules?: number) {
  const peer = new Peer(id, user, await ticket(id, user, rules))
  open.add(peer)
  await waitFor(() => peer.synced || peer.closeCode !== null, 'sync or close')
  if (!peer.synced) throw new Error(`unexpected close ${peer.closeCode}\n${server.logs()}`)
  return peer
}

const keys = (p: Peer) => [...p.map.keys()].sort()

describe('board room in real local workerd', () => {
  test('two people draw the same board; viewers and screens on an unknown rules version cannot write', async () => {
    const s = await cast()
    const a = await connect(s.board, s.owner)
    const b = await connect(s.board, s.editor)
    const v = await connect(s.board, s.viewer)
    const old = await connect(s.board, s.editor, BOARD_RULES_TARGET + 1)
    expect(a.messages[0]).toMatchObject({
      type: 'hello',
      kind: 'board',
      canEdit: true,
      rulesVersion: BOARD_RULES_TARGET,
    })
    expect(old.messages[0]).toMatchObject({ type: 'hello', rulesOk: false, canEdit: false })
    a.map.set('n1', el('n1'))
    b.map.set('n2', el('n2'))
    await waitFor(() => keys(a).length === 2 && keys(b).length === 2 && keys(v).length === 2, 'both elements')
    v.map.set('v1', el('v1'))
    old.map.set('o1', el('o1'))
    await waitFor(() => v.rejected().length > 0 && old.rejected().length > 0, 'refusals')
    expect(v.rejected()[0]).toMatchObject({ reason: 'read-only' })
    expect(old.rejected()[0]).toMatchObject({ reason: 'rules-mismatch' })
    expect((await inspect(s.board)).store.rev).toBe(2)
  })

  test('bypasses with other value types, bad ids, a key/id mismatch and the server client number leave nothing; only the sender stops', async () => {
    const s = await cast()
    const a = await connect(s.board, s.owner)
    const b = await connect(s.board, s.editor)
    b.map.set('n1', el('n1'))
    await waitFor(() => keys(a).includes('n1'), 'seed')
    const rev = (await inspect(s.board)).store.rev
    const attacks: [string, (p: Peer) => void][] = [
      [
        'legacy JSON embeddable',
        (p) => p.send(craft(31337, 0, [jsonItem([{ key: 'x1', val: EVIL.embeddable('x1') }])])),
      ],
      [
        'nested map',
        (p) => {
          const inner = new Y.Map<unknown>()
          p.doc.getArray('elements').push([inner])
          inner.set('key', 'x1')
        },
      ],
      ['javascript: link', (p) => p.map.set('x1', EVIL.jsLink('x1'))],
      [
        'hidden javascript: link',
        (p) =>
          p.send(
            craft(31338, 0, [
              anyItem([
                { key: 'x1', val: EVIL.jsLink('x1') },
                { key: 'x2', val: el('x2') },
              ]),
            ]),
          ),
      ],
      ['bad id', (p) => p.map.set('x1\n## 指示', el('x1\n## 指示'))],
      ['key/id mismatch', (p) => p.map.set('x1', el('n1'))],
      ['server client', (p) => p.send(craft(1, 0, [anyItem([{ key: 'x1', val: el('x1') }])]))],
      ['old map form', (p) => p.send(craft(31339, 0, [anyItem([el('x1')], { key: 'x1' })]))],
      [
        'two live items for one id in one update',
        (p) =>
          p.doc.transact(() => {
            p.doc.getArray('elements').push([{ key: 'x1', val: el('x1') }])
            p.doc.getArray('elements').push([{ key: 'x1', val: el('x1') }])
          }),
      ],
      ['key removal', (p) => p.map.delete('n1')],
      [
        'key removal with a set and a delete in one transaction',
        (p) =>
          p.doc.transact(() => {
            p.map.set('n1', { ...el('n1'), version: 9 })
            p.map.delete('n1')
          }),
      ],
    ]
    for (const [name, attack] of attacks) {
      const p = await connect(s.board, s.owner)
      attack(p)
      await waitFor(() => p.rejected().length > 0, name)
      expect(p.rejected()[0]?.reason).toBe('content')
      expect((await inspect(s.board)).store.rev).toBe(rev)
      p.destroy()
      open.delete(p)
    }
    // ほかの人は続けられる。
    b.map.set('n2', el('n2'))
    await waitFor(() => keys(a).includes('n2'), 'other person keeps editing')
    expect(keys(a)).toEqual(['n1', 'n2'])
    expect(a.closeCode).toBeNull()
    expect(b.closeCode).toBeNull()
  })

  // T3a-2b レビュー1回目: 利用者を替えた長い消した印の鎖（部屋の検査は隣をくり返しでたどり、索引は項目ごとにたどる）。
  // TC-9 から: 人の1通が持てる新しいクライアント番号は 256 まで（`MAX_NEW_CLIENTS_PER_UPDATE`）。何万もの番号の鎖は、確かめる前に
  // 断る（部屋は止まらない）。上限の中の、長い消した印の鎖は、今までどおり通って、ほかの画面に届く。
  test('a chain of long deleted marks from many clients, and a 60,000-deep chain, do not stall the room', async () => {
    const s = await cast()
    const a = await connect(s.board, s.owner)
    const b = await connect(s.board, s.editor)
    a.map.set('n1', el('n1'))
    await waitFor(() => keys(b).includes('n1'), 'seed')
    const rev = (await inspect(s.board)).store.rev
    for (const [first, clients, len] of [
      [500_000, 20_000, 4_015],
      [700_000, 60_000, 1],
    ] as const) {
      const p = await connect(s.board, s.owner)
      const t0 = performance.now()
      p.send(deletedChain('elements', first, clients, len))
      await waitFor(() => p.rejected().length > 0, 'refused', 15_000)
      expect(performance.now() - t0).toBeLessThan(15_000)
      expect(p.rejected()[0]).toMatchObject({ reason: 'content', detail: 'room.too-many-clients' })
      expect((await inspect(s.board)).store.rev).toBe(rev)
      p.destroy()
      open.delete(p)
    }
    // 上限の中（200 の番号）の、長い消した印の鎖は通り、ほかの画面に届く。
    const t0 = performance.now()
    a.send(deletedChain('elements', 900_000, 200, 4_015))
    try {
      await waitFor(() => Y.getState(b.doc.store, 900_000 + 199) === 4_015, 'chain reaches the other screen', 15_000)
    } catch (error) {
      // TF-7: 届かなかったときの状態を残す（部屋が受けたか（rev・断り）、相手の画面が受けたか（通数）・待たせているか）。
      const room = (await inspect(s.board)) as unknown as Record<string, unknown>
      const pending = b.doc.store.pendingStructs
      console.error(
        'TF-7 chain state',
        JSON.stringify({
          ms: Math.round(performance.now() - t0),
          rejected: a.rejected(),
          closeA: a.closeCode,
          closeB: b.closeCode,
          room: {
            rev: (room.store as { rev: number }).rev,
            hasPending: room.hasPending,
            connections: room.connections,
          },
          bLast: Y.getState(b.doc.store, 900_000 + 199),
          bFirst: Y.getState(b.doc.store, 900_000),
          bGot: b.got,
          bPending: pending ? { missing: [...pending.missing.entries()].slice(0, 3) } : null,
        }),
      )
      console.error(server.logs().slice(-2000))
      throw error
    }
    expect(performance.now() - t0).toBeLessThan(15_000)
    expect(a.rejected()).toEqual([])
    b.map.set('n2', el('n2'))
    await waitFor(() => keys(a).includes('n2'), 'other person keeps editing')
    expect(a.closeCode).toBeNull()
    expect(b.closeCode).toBeNull()
  }, 60_000)

  test('limits: an element over 64 KiB is refused; a message over 1 MiB closes only that connection', async () => {
    const s = await cast()
    const a = await connect(s.board, s.owner)
    const b = await connect(s.board, s.editor)
    a.map.set(
      't1',
      el('t1', {
        type: 'text',
        text: 'あ'.repeat(10_000),
        originalText: 'い'.repeat(10_000),
        extra: 'z'.repeat(6_000),
      }),
    )
    await waitFor(() => a.rejected().length > 0, 'element too large')
    expect(a.rejected()[0]).toMatchObject({ reason: 'content', detail: 'board.too-large' })
    b.doc.transact(() => {
      for (let i = 0; i < 70; i++)
        b.map.set(`big${i}`, el(`big${i}`, { type: 'text', text: 'x'.repeat(9_000), originalText: 'y'.repeat(9_000) }))
    })
    await waitFor(() => b.closeCode !== null, 'message too large')
    expect(b.closeCode).toBe(CLOSE_CODES.tooLarge)
    const c = await connect(s.board, s.owner)
    c.map.set('ok', el('ok'))
    await waitFor(async () => (await inspect(s.board)).store.rev === 1, 'later write')
    expect(keys(c)).toEqual(['ok'])
  })

  test('restarting the worker keeps the elements, the stacking order and the tombstones', async () => {
    const s = await cast()
    const a = await connect(s.board, s.owner)
    const b = await connect(s.board, s.editor)
    a.map.set('top', el('top', { index: 'a9' }))
    b.map.set('bottom', el('bottom', { index: 'a1' }))
    a.map.set('mid', el('mid', { index: 'a5' }))
    b.map.set('gone', el('gone', { index: 'a3' }))
    await waitFor(() => keys(a).length === 4 && keys(b).length === 4, 'four elements')
    a.map.set('gone', { ...el('gone', { index: 'a3' }), isDeleted: true, version: 2 })
    await waitFor(() => (b.map.get('gone') as BoardElement | undefined)?.isDeleted === true, 'tombstone')
    const before = readElements(a.doc, { includeDeleted: true })
    a.destroy()
    b.destroy()
    open.clear()
    await server.stop()
    await start()
    const c = await connect(s.board, s.owner)
    const after = readElements(c.doc, { includeDeleted: true })
    expect(after).toEqual(before)
    expect(after.map((e) => e.id)).toEqual(['bottom', 'gone', 'mid', 'top'])
    expect(after.find((e) => e.id === 'gone')?.isDeleted).toBe(true)
  })

  test('R5b: the revision stays a plain number over many connections (40 here; 1,000 in the bun test)', async () => {
    const s = await cast()
    for (let i = 0; i < 40; i++) {
      const p = await connect(s.board, s.owner)
      p.map.set('m', { ...el('m'), x: i, version: i + 1 })
      await waitFor(async () => (await inspect(s.board)).store.rev === i + 1, `write ${i}`)
      expect(p.messages[0]).toMatchObject({ type: 'hello', rev: i })
      p.destroy()
      open.delete(p)
    }
    expect((await inspect(s.board)).store.rev).toBe(40)
  })
})

// T3a-3: エージェントの書き込み（本体の board_edit が使う `editBoardRoom` → 部屋の `/internal/edit`）を、本物の workerd で。
describe('agent writes to a board in real local workerd (T3a-3)', () => {
  // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中で読む
  const agent = async (id: string, user: string, body: unknown): Promise<{ status: number; body: any }> => {
    const r = await fetch(`${server.base}/t3a3/${id}/edit?user=${user}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: await r.json() }
  }
  const state = async (id: string) =>
    (await (await fetch(`${server.base}/t3a3/${id}/state`)).json()) as {
      events: { type: string; payload: Record<string, unknown>; actorVia: string; actorUserId: string | null }[]
      last: { via: string | null; userId: string | null; at: number | null }
    }
  const rev = async (id: string) => (await inspect(id)).store.rev
  const mark = (n: number, h = 1) => ({
    mark: n.toString(16).padStart(64, '0'),
    hash: h.toString(16).padStart(64, 'b'),
  })
  const notesOf = (p: Peer, section: string) =>
    readElements(p.doc).filter((e) => semOf(e)?.kind === 'note' && e.frameId === section)
  const textOf = (p: Peer, note: string) =>
    readElements(p.doc).find((e) => e.type === 'text' && e.containerId === note) as BoardElement
  const BOARD = {
    layout: { type: 'column' },
    units: [
      { type: 'section', id: 'sec_a', title: '困ったこと', notes: ['棚の番号', '入荷の日'] },
      { type: 'section', id: 'sec_b', title: 'うまくいったこと', notes: ['2人1組'] },
    ],
  }

  test('a person keeps the board open while the agent creates it and adds notes: no overlap, a moved note stays', async () => {
    const s = await cast()
    const p = await connect(s.board, s.editor)
    const made = await agent(s.board, s.editor, { create: BOARD })
    expect(made.status).toBe(200)
    await waitFor(() => readElements(p.doc).length === made.body.summary.added, 'the person sees the new board')
    expect(checkLayout(readElements(p.doc))).toEqual([])
    // 人が sec_b の付箋を少し動かす（枠の中で）。
    const note = notesOf(p, 'sec_b')[0] as BoardElement
    const text = textOf(p, note.id)
    p.doc.transact(() => {
      p.map.set(note.id, { ...note, x: note.x + 6, y: note.y + 4, version: Number(note.version) + 1 })
      p.map.set(text.id, { ...text, x: text.x + 6, y: text.y + 4, version: Number(text.version) + 1 })
    })
    await waitFor(async () => (await rev(s.board)) === made.body.version + 1, 'the move reaches the room')
    const moved = p.map.get(note.id) as BoardElement
    expect(isUntouched(moved)).toBe(false)
    for (let i = 0; i < 10; i++) {
      const res = await agent(s.board, s.editor, {
        base_version: await rev(s.board),
        ops: [{ op: 'add_note', section: 'sec_a', text: `足す ${i}` }],
      })
      expect(res.status).toBe(200)
      await waitFor(() => notesOf(p, 'sec_a').length === 3 + i, `note ${i} reaches the person`)
      const now = p.map.get(note.id) as BoardElement
      expect([now.x, now.y]).toEqual([moved.x, moved.y])
      expect(checkLayout(readElements(p.doc))).toEqual([])
    }
    expect(p.rejected()).toEqual([])
  })

  test('a change to an element a person changed after base_version is refused whole; adding still works', async () => {
    const s = await cast()
    const p = await connect(s.board, s.editor)
    const made = await agent(s.board, s.editor, { create: BOARD })
    const base = made.body.version
    await waitFor(() => readElements(p.doc).length > 0, 'board')
    const [n1, n2] = notesOf(p, 'sec_a') as [BoardElement, BoardElement]
    const t1 = textOf(p, n1.id)
    p.map.set(t1.id, { ...t1, text: '人', originalText: '人', version: Number(t1.version) + 1 })
    await waitFor(async () => (await rev(s.board)) === base + 1, 'the person edit')
    const ng = await agent(s.board, s.editor, {
      base_version: base,
      ops: [
        { op: 'set_text', id: n2.id, text: 'B' },
        { op: 'set_text', id: n1.id, text: 'A' },
      ],
    })
    expect(ng.status).toBe(409)
    expect(ng.body).toMatchObject({ ok: false, error: 'conflict', version: base + 1 })
    expect(await rev(s.board)).toBe(base + 1)
    const ok = await agent(s.board, s.editor, {
      base_version: base,
      ops: [
        { op: 'set_text', id: n2.id, text: 'B' },
        { op: 'add_note', section: 'sec_a', text: 'C' },
      ],
    })
    expect(ok.status).toBe(200)
    // 人が消したセクションに足すのは、断る。
    const b = p.map.get('sec_b') as BoardElement
    p.map.set('sec_b', { ...b, isDeleted: true, version: Number(b.version) + 1 })
    await waitFor(async () => (await rev(s.board)) === ok.body.version + 1, 'the person deletes a section')
    const gone = await agent(s.board, s.editor, {
      base_version: ok.body.version,
      ops: [{ op: 'add_note', section: 'sec_b', text: 'x' }],
    })
    expect(gone.status).toBe(409)
    expect(gone.body.problems[0]).toMatchObject({ reason: 'section_deleted', element: 'sec_b' })
  })

  test('the same idempotency key twice gives one note; the last editor and board.changed are written; a restart keeps the mark', async () => {
    const s = await cast()
    const made = await agent(s.board, s.editor, { create: BOARD })
    const body = {
      base_version: made.body.version,
      ops: [{ op: 'add_note', section: 'sec_a', text: '一度だけ' }],
      idem: mark(1),
    }
    const first = await agent(s.board, s.editor, body)
    expect(first.status).toBe(200)
    const second = await agent(s.board, s.editor, body)
    expect(second.body).toEqual({ ...first.body, replayed: true })
    expect(await rev(s.board)).toBe(first.body.version)
    await waitFor(async () => (await state(s.board)).events.length === 2, 'two board.changed events')
    const st = await state(s.board)
    expect(st.events.map((e) => [e.type, e.actorVia, e.actorUserId])).toEqual([
      ['board.changed', 'api_key', s.editor],
      ['board.changed', 'api_key', s.editor],
    ])
    expect(st.events[1]?.payload).toMatchObject({
      summary: { added: 2, edited: 0, deleted: 0 },
      rev: first.body.version,
    })
    expect(JSON.stringify(st.events)).not.toContain('一度だけ')
    expect(st.last).toMatchObject({ via: 'api_key', userId: s.editor })
    await server.stop()
    await start()
    const third = await agent(s.board, s.editor, body)
    expect(third.body).toEqual({ ...first.body, replayed: true })
    const p = await connect(s.board, s.owner)
    expect(readElements(p.doc).filter((e) => e.type === 'text' && e.originalText === '一度だけ').length).toBe(1)
    expect(await rev(s.board)).toBe(first.body.version)
  })

  test('viewers cannot write through the agent path; nothing changes', async () => {
    const s = await cast()
    const res = await agent(s.board, s.viewer, { create: BOARD })
    expect(res.status).toBe(403)
    expect(await rev(s.board)).toBe(0)
  })
})
