// T2a-2: 部屋の、エディターの形の文書を、本物の workerd（`wrangler dev --local`）で確かめる。
// 部屋の Worker は fixtures/t2a-2-worker.mjs（行き先の形を切り替えられる部屋。既定はエディターの形）。
// 段1で、本物の workerd でだけ出る重い不具合が何度も見つかったので、形を変える・断る・保留・読む口を、ここでも通す。

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assignIds, docModel, listTabs, parseMarkdown, tabBody } from '@app/editor'
import {
  DOC_TEXT_FIELD,
  ROOM_RULES_VERSION,
  type RoomMessage,
  parseRoomMessage,
  DOC_EDITOR_RULES,
} from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { nodesToPlainText } from '../../src/doc/convert/plain'
import { readDocContent } from '../../src/doc/read/tabs'
import { type DevServer, makeSecret, startDevServer, waitFor } from './dev-server'

const config = 'test/workerd/fixtures/wrangler.t2a-2.jsonc'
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
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-room-editor-'))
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
  outsider: string
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(server.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`fixture request failed with ${response.status}\n${server.logs()}`)
  return (await response.json()) as T
}
const getJson = async <T>(path: string): Promise<T> => (await (await fetch(server.base + path)).json()) as T
const cast = () => post<Cast>('/fixture/cast')
const setTarget = (id: string, v: 1 | 2) => post(`/t2a2/${id}/target?v=${v}`)
const setEditorRules = (id: string, v: number) => post(`/t2a2/${id}/editor-rules?v=${v}`)
const roomPath = (id: string) => `/api/artifacts/${id}/room`
const inspect = (id: string) =>
  getJson<{ holds: unknown[]; hasPending: boolean; frozen: boolean; store: { rev: number } }>(`/fixture/${id}/inspect`)
const versionRows = (id: string) =>
  getJson<{ versionNo: number; trigger: string; contentFormat: string; storageKey: string }[]>(`/t2a2/${id}/versions`)

async function ticket(id: string, user: string, rules: number | null): Promise<string> {
  const r = await fetch(`${server.base}${roomPath(id)}-ticket`, {
    method: 'POST',
    headers: { origin: server.base, 'x-fixture-session': user, 'content-type': 'application/json' },
    body: JSON.stringify(rules === null ? {} : { rulesVersion: rules }),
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

  constructor(id: string, userId: string, value: string) {
    this.socket = new WebSocket(`${server.wsBase}${roomPath(id)}?ticket=${encodeURIComponent(value)}`, {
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
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return
      this.send(update)
    })
  }

  send(update: Uint8Array) {
    if (this.socket.readyState !== WebSocket.OPEN) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, update)
    this.socket.send(encoding.toUint8Array(encoder))
  }

  hello() {
    return this.messages.find((m) => m.type === 'hello') as Extract<RoomMessage, { type: 'hello' }> | undefined
  }
  rejections() {
    return this.messages.filter((m) => m.type === 'write-rejected')
  }
  text() {
    return nodesToPlainText(readDocContent(this.doc).tabs[0]?.nodes ?? [])
  }
  root() {
    return tabBody(this.doc, listTabs(this.doc)[0]!.id)
  }
  destroy() {
    this.socket.close()
    this.doc.destroy()
  }
}

async function connect(id: string, user: string, rules: number) {
  const peer = new Peer(id, user, await ticket(id, user, rules))
  openSockets.add(peer)
  await waitFor(() => (peer.synced && peer.hello() !== undefined) || peer.closeCode !== null, 'sync or close')
  if (!peer.synced) throw new Error(`unexpected close ${peer.closeCode}\n${server.logs()}`)
  return peer
}

/** 部屋が閉じると分かっている接続（TE-0 の門）。閉じるまで待つ。 */
async function connectRefused(id: string, user: string, rules: number | null) {
  const peer = new Peer(id, user, await ticket(id, user, rules))
  openSockets.add(peer)
  await waitFor(() => peer.closeCode !== null, 'closed')
  return peer
}

async function restart() {
  for (const peer of openSockets) peer.destroy()
  openSockets.clear()
  await server.stop()
  await start()
}

describe('editor-form documents in real local workerd', () => {
  test('a stage 1 document is converted once on load: same text, the version before is kept in R2, old screens must reload, a restart converts nothing again', async () => {
    const s = await cast()
    await setTarget(s.doc, 1)
    const a = await connect(s.doc, s.owner, ROOM_RULES_VERSION)
    a.doc.getText(DOC_TEXT_FIELD).insert(0, '一行目\r\n二行目\u0007\n\n四行目')
    await waitFor(async () => (await inspect(s.doc)).store.rev === 1, 'stage 1 text stored')
    await setTarget(s.doc, 2)
    await restart()

    const b = await connect(s.doc, s.owner, DOC_EDITOR_RULES)
    expect(b.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: true, canEdit: true })
    expect(b.text()).toBe('一行目\n二行目\n\n四行目')
    expect(b.doc.getText(DOC_TEXT_FIELD).toString()).toBe('')
    const rows = await versionRows(s.doc)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', contentFormat: 'yjs-update-v1;rules=1' })
    const old = new Y.Doc()
    Y.applyUpdate(
      old,
      new Uint8Array(await (await fetch(`${server.base}/t2a2/object?key=${rows[0]!.storageKey}`)).arrayBuffer()),
    )
    expect(old.getText(DOC_TEXT_FIELD).toString()).toBe('一行目\r\n二行目\u0007\n\n四行目')

    // 古い画面（版 1）は、hello だけを受けて閉じられる（TE-0 の門。中身は届かない）。
    const stale = await connectRefused(s.doc, s.editor, ROOM_RULES_VERSION)
    expect(stale.hello()).toMatchObject({ rulesOk: false, canEdit: false, rulesVersion: DOC_EDITOR_RULES })
    expect(stale.doc.getText(DOC_TEXT_FIELD).toString()).toBe('')

    await restart()
    const c = await connect(s.doc, s.editor, DOC_EDITOR_RULES)
    expect(c.text()).toBe('一行目\n二行目\n\n四行目')
    expect(listTabs(c.doc)).toHaveLength(1)
    expect(await versionRows(s.doc)).toHaveLength(1)
  })

  test('an update outside the rules closes nothing but its sender’s editing; the other person keeps going', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner, DOC_EDITOR_RULES)
    const b = await connect(s.doc, s.editor, DOC_EDITOR_RULES)
    a.root().insert(0, [new Y.XmlElement('iframe')])
    await waitFor(() => a.rejections().length === 1, 'refusal')
    expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: 'doc.unknown-node' })
    docModel.insert(b.root(), 1, assignIds(parseMarkdown('B は続けられる [link](https://example.com/)')))
    await waitFor(() => a.text().includes('B は続けられる'), 'B reaches A')
    expect(b.rejections()).toEqual([])
    expect(b.closeCode).toBeNull()
    expect(JSON.stringify(readDocContent(b.doc))).not.toContain('iframe')
  })

  test('completion condition (1): an attribute change arriving before the change it builds on is held, not refused, and settles', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner, DOC_EDITOR_RULES)
    docModel.insert(a.root(), 0, assignIds(parseMarkdown('# 見出し')))
    await waitFor(async () => (await inspect(s.doc)).store.rev >= 2, 'heading stored')
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(a.doc))
    const heading = () => docModel.blocks(tabBody(offline, listTabs(offline)[0]!.id))[0]!
    let sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 2 as never)
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 3 as never)
    const second = Y.encodeStateAsUpdate(offline, sv)
    const b = await connect(s.doc, s.editor, DOC_EDITOR_RULES)
    b.send(second)
    await waitFor(async () => (await inspect(s.doc)).holds.length === 1, 'held')
    expect(b.rejections()).toEqual([])
    b.send(first)
    await waitFor(async () => (await inspect(s.doc)).holds.length === 0, 'hold settled')
    await waitFor(() => docModel.blocks(a.root())[0]?.getAttribute('level') === (3 as never), 'level 3 reaches A')
    expect(b.rejections()).toEqual([])
    expect(b.closeCode).toBeNull()
    expect((await inspect(s.doc)).hasPending).toBe(false)
  })

  test('the read port: the revision and content for people with access; 404 for others; an unopened stage 1 document is converted first', async () => {
    const s = await cast()
    await setTarget(s.doc, 1)
    const a = await connect(s.doc, s.owner, ROOM_RULES_VERSION)
    a.doc.getText(DOC_TEXT_FIELD).insert(0, 'エージェントが先に読む')
    await waitFor(async () => (await inspect(s.doc)).store.rev === 1, 'stage 1 text stored')
    await setTarget(s.doc, 2)
    await restart()
    const outsider = await getJson<{ ok: boolean; status: number }>(`/t2a2/${s.doc}/read?user=${s.outsider}`)
    expect(outsider).toMatchObject({ ok: false, status: 404 })
    expect(await versionRows(s.doc)).toHaveLength(0)
    const viewer = await getJson<{ ok: boolean; rev: number; form: string; tabs: { nodes: never[] }[] }>(
      `/t2a2/${s.doc}/read?user=${s.viewer}`,
    )
    expect(viewer).toMatchObject({ ok: true, form: 'editor', rulesVersion: DOC_EDITOR_RULES })
    expect(nodesToPlainText(viewer.tabs[0]!.nodes)).toBe('エージェントが先に読む')
    expect(viewer.rev).toBe((await inspect(s.doc)).store.rev)
    expect(await versionRows(s.doc)).toHaveLength(1)
  })
})

describe('the rules gate (TE-0) in real local workerd', () => {
  test('after the editor rules move to 3 and the room restarts, a screen on 2 (or one that does not say) gets only the hello and is closed; the content stays; a screen on 3 edits', async () => {
    const s = await cast()
    const a = await connect(s.doc, s.owner, DOC_EDITOR_RULES)
    docModel.insert(a.root(), 0, assignIds(parseMarkdown('門の前に書いた段落')))
    await waitFor(async () => (await inspect(s.doc)).store.rev >= 2, 'written')
    // 開いたままの画面の接続は、部屋の版が上がった後の最初のメッセージで閉じられる（デプロイをまたいで残った場合の守り）。
    await setEditorRules(s.doc, DOC_EDITOR_RULES + 1)
    docModel.insert(a.root(), 0, assignIds(parseMarkdown('版が上がった後の古い画面の書き込み')))
    await waitFor(() => a.closeCode !== null, 'the open old screen is closed')
    await restart()

    const old = await connectRefused(s.doc, s.editor, DOC_EDITOR_RULES)
    expect(old.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES + 1, rulesOk: false, canEdit: false })
    expect(listTabs(old.doc)).toEqual([])
    const unnamed = await connectRefused(s.doc, s.editor, null)
    expect(unnamed.hello()).toMatchObject({ rulesOk: false })
    expect(listTabs(unnamed.doc)).toEqual([])

    const fresh = await connect(s.doc, s.editor, DOC_EDITOR_RULES + 1)
    expect(fresh.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES + 1, rulesOk: true, canEdit: true })
    expect(fresh.text()).toContain('門の前に書いた段落')
    expect(fresh.text()).not.toContain('古い画面の書き込み')
  })
})
