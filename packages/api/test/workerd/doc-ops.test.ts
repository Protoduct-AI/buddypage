// T2a-3: エージェントの書き込みと文字を救う仕組みを、本物の workerd（`wrangler dev --local`）で確かめる。
// Worker は fixtures/t2a-3-worker.mjs（T2a-2 の部屋に、書き込みの入口と、救う仕組みの入り切りを足したもの）。
// 部屋を本当に落とす（Worker を止めて立て直す）ので、対応表が部屋の SQLite にあることを、ここで確かめる。

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { docModel, listTabs, tabBody } from '@app/editor'
import { DOC_RULES, type RoomMessage, parseRoomMessage } from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { type DevServer, makeSecret, startDevServer, waitFor } from './dev-server'

const config = 'test/workerd/fixtures/wrangler.t2a-3.jsonc'
const apiDir = join(import.meta.dir, '../..')
const wrangler = join(apiDir, '../../node_modules/.bin/wrangler')
const EDITOR = DOC_RULES.editor
let stateDir: string
let server: DevServer
let secret: string
const openSockets = new Set<Peer>()

async function start() {
  server = await startDevServer({ config, stateDir, vars: { ROOM_TICKET_SECRET: secret } })
}

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-doc-ops-'))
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
  owner: string
  editor: string
  viewer: string
}

async function post<T>(path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(server.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as T }
}
const getJson = async <T>(path: string): Promise<T> => (await (await fetch(server.base + path)).json()) as T
const cast = async () => (await post<Cast>('/fixture/cast')).body
const inspect = (id: string) =>
  getJson<{ store: { rev: number; rows: number }; docOps: { rescueRows: Record<string, number> | null } | null }>(
    `/fixture/${id}/inspect`,
  )
// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中で読む
const edit = (id: string, user: string, body: unknown) => post<any>(`/t2a3/${id}/edit?user=${user}`, body)
const events = (id: string) =>
  getJson<{ type: string; payload: { block: string | null; text?: string } }[]>(`/t2a3/${id}/events`)

async function ticket(id: string, user: string): Promise<string> {
  const r = await fetch(`${server.base}/api/artifacts/${id}/room-ticket`, {
    method: 'POST',
    headers: { origin: server.base, 'x-fixture-session': user, 'content-type': 'application/json' },
    body: JSON.stringify({ rulesVersion: EDITOR }),
  })
  if (!r.ok) throw new Error(`room ticket failed with status ${r.status}: ${await r.text()}`)
  return ((await r.json()) as { ticket: string }).ticket
}

class Peer {
  readonly socket: WebSocket
  readonly messages: RoomMessage[] = []
  closeCode: number | null = null
  synced = false

  constructor(
    id: string,
    userId: string,
    value: string,
    readonly doc: Y.Doc = new Y.Doc(),
  ) {
    this.socket = new WebSocket(`${server.wsBase}/api/artifacts/${id}/room?ticket=${encodeURIComponent(value)}`, {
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
      const reply = encoding.createEncoder()
      encoding.writeVarUint(reply, 0)
      const subtype = sync.readSyncMessage(decoder, reply, this.doc, this)
      if (subtype === sync.messageYjsSyncStep2) this.synced = true
      if (encoding.length(reply) > 1) this.socket.send(encoding.toUint8Array(reply))
    })
    this.socket.addEventListener('close', ({ code }) => {
      this.closeCode = code
    })
    this.#listener = (update: Uint8Array, origin: unknown) => {
      if (origin === this) return
      this.send(update)
    }
    this.doc.on('update', this.#listener)
  }

  #listener: (update: Uint8Array, origin: unknown) => void

  send(update: Uint8Array) {
    if (this.socket.readyState !== WebSocket.OPEN) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, update)
    this.socket.send(encoding.toUint8Array(encoder))
  }

  rejections() {
    return this.messages.filter((m) => m.type === 'write-rejected')
  }
  root() {
    return tabBody(this.doc, listTabs(this.doc)[0]?.id as string)
  }
  blocks() {
    return docModel.blocks(this.root()).map((b) => ({
      id: docModel.blockId(b),
      type: b.nodeName,
      text: docModel
        .texts(b)
        .map((t) => t.toString())
        .join(''),
    }))
  }
  /** 手元の文書は残したまま、通信だけを閉じる（つないでいない画面のまね）。 */
  detach() {
    this.doc.off('update', this.#listener)
    this.socket.close()
  }
  destroy() {
    this.socket.close()
  }
}

async function connect(id: string, user: string, doc?: Y.Doc) {
  const peer = new Peer(id, user, await ticket(id, user), doc)
  openSockets.add(peer)
  await waitFor(() => peer.synced || peer.closeCode !== null, 'sync or close')
  if (!peer.synced) throw new Error(`unexpected close ${peer.closeCode}\n${server.logs()}`)
  return peer
}

async function restart() {
  for (const peer of openSockets) peer.destroy()
  openSockets.clear()
  await server.stop()
  await start()
}

/** 新しい文書を開いて、中身を入れる（最初の空の段落を差し替える）。 */
async function fill(s: Cast, markdown: string) {
  const a = await connect(s.doc, s.owner)
  const first = a.blocks()[0]?.id
  const rev = (await inspect(s.doc)).store.rev
  const res = await edit(s.doc, s.editor, { base_version: rev, ops: [{ op: 'replace_block', id: first, markdown }] })
  if (res.status !== 200) throw new Error(`fill failed: ${JSON.stringify(res.body)}\n${server.logs()}`)
  a.destroy()
  openSockets.delete(a)
}

const MD = '# 題\n\n一つめの段落\n\n二つめの段落\n'

describe('agent edits in real local workerd', () => {
  test('an agent edit reaches open screens; a stale base on a changed block is refused whole; other blocks pass', async () => {
    const s = await cast()
    await fill(s, MD)
    const a = await connect(s.doc, s.owner)
    const base = (await inspect(s.doc)).store.rev
    const one = a.blocks().find((b) => b.text === '一つめの段落')?.id as string
    const two = a.blocks().find((b) => b.text === '二つめの段落')?.id as string
    const text = docModel.textOf(docModel.blocks(a.root())[1] as Y.XmlElement, false) as Y.XmlText
    text.insert(0, '人')
    await waitFor(async () => (await inspect(s.doc)).store.rev === base + 1, 'person edit stored')
    const ok = await edit(s.doc, s.editor, {
      base_version: base,
      ops: [{ op: 'replace_text', id: two, find: '二つめ', replace: '2つめ' }],
    })
    expect(ok.status).toBe(200)
    await waitFor(() => a.blocks().some((b) => b.text === '2つめの段落'), 'agent edit reaches A')
    const ng = await edit(s.doc, s.editor, {
      base_version: base,
      ops: [
        { op: 'replace_text', id: one, find: '一つめ', replace: '1つめ' },
        { op: 'replace_text', id: two, find: '段落', replace: '文' },
      ],
    })
    expect(ng.status).toBe(409)
    expect(ng.body.problems.map((p: { reason: string }) => p.reason)).toEqual(['block_changed', 'block_changed'])
    const viewer = await edit(s.doc, s.viewer, { base_version: base, ops: [{ op: 'delete_block', id: one }] })
    expect(viewer.status).toBe(403)
    expect(a.rejections()).toEqual([])
  })

  test('text typed into a rebuilt block is rescued after the room really restarts (the table is in the room SQLite); with rescue off it is lost and logged', async () => {
    for (const rescue of [true, false]) {
      const s = await cast()
      if (!rescue) await post(`/t2a3/${s.doc}/rescue?ttl=0`)
      await fill(s, MD)
      // 古い画面: 中身を持ったまま切れる。
      const a = await connect(s.doc, s.owner)
      const id = a.blocks().find((b) => b.text === '二つめの段落')?.id as string
      const doc = a.doc
      a.detach()
      openSockets.delete(a)
      const res = await edit(s.doc, s.editor, {
        base_version: (await inspect(s.doc)).store.rev,
        ops: [{ op: 'replace_block', id, markdown: '> 二つめの段落' }],
      })
      expect(res.body.results[0].recreated).toEqual([id])
      if (rescue) expect((await inspect(s.doc)).docOps?.rescueRows?.rescue_char).toBeGreaterThan(0)
      await restart()
      // 切れていた画面が、古い段落に打ってから、つなぎ直す。
      const para = docModel.blocks(tabBody(doc, listTabs(doc)[0]?.id as string))[2] as Y.XmlElement
      ;(docModel.textOf(para, false) as Y.XmlText).insert(3, 'ＡＢＣ')
      const back = await connect(s.doc, s.owner, doc)
      const fresh = await connect(s.doc, s.editor)
      if (rescue) {
        await waitFor(() => fresh.blocks().some((b) => b.text.includes('ＡＢＣ')), 'rescued text')
        expect(fresh.blocks().find((b) => b.id === id)).toMatchObject({
          type: 'blockquote',
          text: '二つめＡＢＣの段落',
        })
        await waitFor(
          () => back.blocks().some((b) => b.text === '二つめＡＢＣの段落'),
          'rescued text reaches the old screen',
        )
        await waitFor(async () => (await events(s.doc)).some((e) => e.type === 'text.rescued'), 'event')
      } else {
        await waitFor(async () => (await events(s.doc)).some((e) => e.type === 'text.lost'), 'lost event')
        expect(fresh.blocks().some((b) => b.text.includes('ＡＢＣ'))).toBe(false)
        expect(
          (await events(s.doc))
            .filter((e) => e.type === 'text.lost')
            .map((e) => e.payload.text)
            .join(''),
        ).toBe('ＡＢＣ')
      }
      expect(back.rejections()).toEqual([])
    }
  })

  test('after a real restart, open screens resend their delete records: the revision does not move and nothing is stored', async () => {
    const s = await cast()
    await fill(s, MD)
    const a = await connect(s.doc, s.owner)
    const text = docModel.textOf(docModel.blocks(a.root())[1] as Y.XmlElement, false) as Y.XmlText
    text.insert(0, 'けす')
    text.delete(0, 2)
    await waitFor(async () => (await inspect(s.doc)).store.rev >= 3, 'edits stored')
    await new Promise((r) => setTimeout(r, 300))
    const before = await inspect(s.doc)
    const doc = a.doc
    a.detach()
    openSockets.delete(a)
    await restart()
    const back = await connect(s.doc, s.owner, doc)
    await new Promise((r) => setTimeout(r, 500))
    const after = await inspect(s.doc)
    expect(after.store.rev).toBe(before.store.rev)
    expect(back.rejections()).toEqual([])
  })

  test('a streamed write reaches the open screen in pieces and is stored once', async () => {
    const s = await cast()
    await fill(s, MD)
    const a = await connect(s.doc, s.owner)
    const rev = (await inspect(s.doc)).store.rev
    const long = '少しずつ届く段落です。'.repeat(30)
    const res = await edit(s.doc, s.editor, {
      base_version: rev,
      stream: true,
      agent: { name: 'Writer' },
      ops: [{ op: 'insert_after', after: null, markdown: long }],
    })
    expect(res.status).toBe(200)
    expect(res.body.streamed).toBeGreaterThan(1)
    await waitFor(() => a.blocks().some((b) => b.text === long), 'streamed text')
    expect((await inspect(s.doc)).store.rev).toBe(rev + 1)
  })
})
