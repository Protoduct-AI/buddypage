// T1-11（直しの一覧 18）: T1-4b で足した部屋の新しい道を、本物の workerd（wrangler dev --local）で1本ずつ通す。
// それまでは bun の偽の実行環境だけで確かめていた。
// - 写しで試す: 当てられない更新は、送った接続だけを閉じ、何も保存しない。ほかの人は続けられる。
// - purged: 部屋の保存を全部消す。**その後に部屋を開くと空**（新しい実体で、記録0）。
// - 修復: 本物の管理の経路（POST /api/admin/artifacts/:id/room/repair）で、壊れた末尾を点検し、R2 に退避して再開する。
// 本物の workerd でだけ見えた不具合3つ（部屋が答えより先に落ちる。T1-11 の報告）は、直しG で直した。部屋は、答えと
// 閉じる知らせを出した後、アラーム（別の出来事）の中で落ちる（room.ts の `#dropAfterReply`）。
// - 知らせの定期のやり直し: room_outbox の行を、本物の定期実行（src/cron の毎分の仕事）が送り、行を消す。
// 待つのは「条件が成り立つまで」だけ（時刻に頼らない。やり直しの時刻は、列に入れるときに過去の時刻を渡す）。

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOSE_CODES, DOC_TEXT_FIELD, ROOM_RULES_VERSION, type RoomMessage, parseRoomMessage } from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { type DevServer, makeSecret, startDevServer, waitFor } from './dev-server'

const config = 'test/workerd/fixtures/wrangler.t1-11-room.jsonc'
const apiDir = join(import.meta.dir, '../..')
const wrangler = join(apiDir, '../../node_modules/.bin/wrangler')
let stateDir: string
let server: DevServer
const openPeers = new Set<Peer>()

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-recovery-'))
  const result = Bun.spawnSync(
    [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', stateDir],
    { cwd: apiDir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } },
  )
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || result.stdout.toString())
  server = await startDevServer({
    config,
    stateDir,
    vars: { ROOM_TICKET_SECRET: makeSecret() },
    args: ['--test-scheduled'],
  })
})
afterEach(() => {
  for (const peer of openPeers) peer.destroy()
  openPeers.clear()
})
afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

interface Cast {
  orgId: string
  doc: string
  owner: string
  editor: string
  viewer: string
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  user?: string,
): Promise<{ status: number; json: T }> {
  const response = await fetch(server.base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: server.base,
      ...(user ? { 'x-fixture-session': user } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, json: (await response.json()) as T }
}

const cast = async () => (await call<Cast>('POST', '/fixture/cast')).json
const inspect = async (id: string) =>
  (
    await call<{ instance: string; frozen: boolean; store: { rev: number; updateRows: number } }>(
      'GET',
      `/fixture/${id}/inspect`,
    )
  ).json
const repair = (id: string, user: string, body: object) =>
  call<{
    ok: boolean
    mode?: string
    quarantined?: number
    check?: { hash: string; records: number; bad: { reason: string }[] }
  }>('POST', `/api/admin/artifacts/${id}/room/repair`, body, user)

async function ticket(id: string, user: string): Promise<string> {
  const { status, json } = await call<{ ticket: string }>(
    'POST',
    `/api/artifacts/${id}/room-ticket`,
    { rulesVersion: ROOM_RULES_VERSION },
    user,
  )
  if (status !== 200) throw new Error(`room ticket failed with ${status}\n${server.logs()}`)
  return json.ticket
}

/** 部屋の相手（y-protocols の同期だけを話す、小さな相手）。 */
class Peer {
  readonly socket: WebSocket
  readonly doc = new Y.Doc()
  readonly messages: RoomMessage[] = []
  readonly text = this.doc.getText(DOC_TEXT_FIELD)
  closeCode: number | null = null
  synced = false

  constructor(id: string, user: string, value: string) {
    this.socket = new WebSocket(`${server.wsBase}/api/artifacts/${id}/room?ticket=${encodeURIComponent(value)}`, {
      headers: { origin: server.base, 'x-fixture-session': user },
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
      this.sendUpdate(update)
    })
  }

  sendUpdate(update: Uint8Array) {
    if (this.socket.readyState !== WebSocket.OPEN) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, update)
    this.socket.send(encoding.toUint8Array(encoder))
  }

  hello() {
    return this.messages.find((m) => m.type === 'hello')
  }

  destroy() {
    this.socket.close()
    this.doc.destroy()
  }
}

async function connect(id: string, user: string) {
  const peer = new Peer(id, user, await ticket(id, user))
  openPeers.add(peer)
  await waitFor(() => peer.synced || peer.closeCode !== null, 'sync or close', 15_000)
  if (!peer.synced) throw new Error(`unexpected close ${peer.closeCode}\n${server.logs()}`)
  return peer
}

/** 読めるが当てられない更新（room-faults.test.ts と同じ形: 無い隣を指す文字）。 */
function unappliable(client: number, clock = 0): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock)
  encoding.writeUint8(e, 0x80 | 4)
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock + 5)
  encoding.writeVarString(e, 'x')
  encoding.writeVarUint(e, 0)
  return encoding.toUint8Array(e)
}

describe('room recovery paths in real local workerd (T1-4b, fix list 18)', () => {
  test('probe: an unappliable update closes only its sender (4401, invalid-update); nothing is stored; the others go on', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    const viewer = await connect(c.doc, c.viewer)
    owner.text.insert(0, 'good')
    await waitFor(() => viewer.text.toString() === 'good', 'viewer sees good')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    const before = await inspect(c.doc)

    const bad = await connect(c.doc, c.editor)
    bad.sendUpdate(unappliable(9_001))
    await waitFor(() => bad.closeCode !== null, 'bad sender closed')
    expect(bad.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(bad.messages.at(-1)).toMatchObject({ type: 'bye', reason: 'invalid-update' })

    const after = await inspect(c.doc)
    expect(after.instance).toBe(before.instance) // 部屋は立て直していない
    expect(after.store).toEqual(before.store) // 記録も改訂番号も増えていない
    expect(owner.closeCode).toBeNull()
    expect(viewer.closeCode).toBeNull()
    owner.text.insert(4, '!')
    await waitFor(() => viewer.text.toString() === 'good!', 'viewer sees the next edit')
  })

  test('purged: every connection closes with 4403, the room storage is wiped, and opening the room again shows it empty', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    const viewer = await connect(c.doc, c.viewer)
    owner.text.insert(0, '消える文書')
    await waitFor(() => viewer.text.toString() === '消える文書', 'viewer sees the text')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    const before = await inspect(c.doc)
    expect(before.store.updateRows).toBeGreaterThan(0)

    // 答えと閉じ方のコードは、下の2本で見る。
    await call('POST', `/fixture/${c.doc}/notify`, { kind: 'purged' })
    await waitFor(() => owner.closeCode !== null && viewer.closeCode !== null, 'both closed')

    // 部屋は、答えを返した後のアラームで落ちる。新しい実体になるまで待つ（時刻ではなく、条件を待つ）。
    // 部屋を開き直す（この試しでは D1 の行は消していないので、券は出る）。新しい実体で、保存は空。
    // 部屋は答えを出した後（room.ts の DROP_AFTER_REPLY_MS 後）に落ちる。見に行った要求が落ちる瞬間に重なると、その要求は
    // 落とされる（試しの覗き口は、落とす待ちの間も断らない）。それは「まだ」として数え直す（TF-10）。
    await waitFor(async () => (await inspect(c.doc).catch(() => before)).instance !== before.instance, 'the room was dropped')
    const after = await inspect(c.doc)
    expect(after.store).toMatchObject({ rev: 0, updateRows: 0 })
    const again = await connect(c.doc, c.owner)
    expect(again.text.toString()).toBe('')
    expect(again.hello()).toMatchObject({ type: 'hello', rev: 0 })
  })

  // T1-11 で見つけた不具合（直しG で直した）: 部屋が `ctx.abort()` を答えより先に起こし、呼ぶ側は答えを受け取れな
  // かった（3回とも届かず、room_outbox に入る）。lib/trash.ts の purgeArtifact は「届いた」を完全削除の条件にしている。
  test('purged: the caller is told that the notice was delivered (T1-11 bug, fix G)', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    owner.text.insert(0, 'x')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    const { json } = await call<{ delivered: boolean; queued?: boolean }>('POST', `/fixture/${c.doc}/notify`, {
      kind: 'purged',
    })
    expect(json).toMatchObject({ delivered: true })
    expect((await call<{ n: number }>('GET', `/fixture/${c.doc}/outbox`)).json.n).toBe(0)
  })

  // TF-10（2026-12-01、本物の Cloudflare で見つけた）: 上の試しは notifyRoom の送り直しで隠れていた。1回めの知らせの
  // 答えが届く前に、落とすアラームが鳴って部屋を落とし、1回めは例外になっていた（2回めが新しい空の部屋に届いていた）。
  // 送り直しの無い1回だけで、答えが届くことを見る。部屋の中身が空になったことも見る。何度か繰り返す（競争なので）。
  test('purged: the first single send gets the answer, without a retry (TF-10)', async () => {
    for (let round = 0; round < 5; round++) {
      const c = await cast()
      const owner = await connect(c.doc, c.owner)
      owner.text.insert(0, 'x')
      await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
      const { json } = await call<{ delivered: boolean; status?: number }>('POST', `/fixture/${c.doc}/notify-once`, {
        kind: 'purged',
      })
      expect({ round, ...json }).toEqual({ round, delivered: true, status: 200 })
      await waitFor(() => owner.closeCode !== null, 'closed')
      expect(owner.closeCode).toBe(CLOSE_CODES.forbidden)
      await waitFor(async () => (await inspect(c.doc)).store.updateRows === 0, 'the room storage is empty')
    }
  })

  // 同じ原因: 閉じる知らせ（4403、つなぎ直さない）が届く前に部屋が落ち、相手には 1006（通信が切れた）に見えていた。
  test('purged: open connections are closed with 4403 (T1-11 bug, fix G)', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    owner.text.insert(0, 'x')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    await call('POST', `/fixture/${c.doc}/notify`, { kind: 'purged' })
    await waitFor(() => owner.closeCode !== null, 'closed')
    expect(owner.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(owner.messages.at(-1)).toMatchObject({ type: 'bye', reason: 'revoked' })
  })

  test('repair: a broken tail freezes the room; the admin route checks, quarantines to R2 with the checked hash, and editing reopens', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    owner.text.insert(0, 'good')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    owner.destroy()
    openPeers.delete(owner)

    await call('GET', `/fixture/${c.doc}/break-tail`)
    await call('GET', `/fixture/${c.doc}/restart`)
    const frozen = await connect(c.doc, c.owner)
    await waitFor(() => frozen.hello() !== undefined, 'hello')
    expect(frozen.hello()).toMatchObject({ frozen: true, canEdit: false })
    expect(frozen.text.toString()).toBe('good')

    // 管理者でない人には、経路そのものが無い（404）。
    expect((await repair(c.doc, c.editor, { mode: 'check' })).status).toBe(404)
    const checked = await repair(c.doc, c.owner, { mode: 'check' })
    expect(checked.status).toBe(200)
    expect(checked.json.check?.bad).toEqual([expect.objectContaining({ reason: 'incomplete' })])
    // 点検のハッシュが無いと、何も書き換えない。
    expect((await repair(c.doc, c.owner, { mode: 'quarantine' })).status).toBe(409)
    // 答えは、下の1本で見る。
    await repair(c.doc, c.owner, { mode: 'quarantine', expectHash: checked.json.check?.hash })

    const { json: moved } = await call<{ key: string; size: number }[]>('GET', `/fixture/${c.doc}/quarantine`)
    expect(moved).toEqual([{ key: expect.stringMatching(new RegExp(`^room-quarantine/${c.doc}/`)), size: 1 }])
    const { json: audit } = await call<string[]>('GET', `/fixture/${c.doc}/audit`)
    expect(audit).toEqual(expect.arrayContaining(['room.repair.check', 'room.repair.quarantine']))

    await waitFor(() => frozen.closeCode !== null, 'the frozen connection is closed for the restart')
    const reopened = await connect(c.doc, c.owner)
    expect(reopened.hello()).toMatchObject({ frozen: false, canEdit: true })
    expect(reopened.text.toString()).toBe('good')
  })

  // T1-11 で見つけた不具合（直しG で直した）: 修復の後の立て直し（#resetFromStorage）が、答えを返す前に部屋を落とし、
  // 管理の経路は 503 を返し、監査にも失敗と残っていた（修復そのものは済んでいる。上の test）。
  test('repair: the admin is told that the quarantine succeeded (T1-11 bug, fix G)', async () => {
    const c = await cast()
    const owner = await connect(c.doc, c.owner)
    owner.text.insert(0, 'good')
    await waitFor(async () => (await inspect(c.doc)).store.rev > 0, 'stored')
    owner.destroy()
    openPeers.delete(owner)
    await call('GET', `/fixture/${c.doc}/break-tail`)
    await call('GET', `/fixture/${c.doc}/restart`)
    const checked = await repair(c.doc, c.owner, { mode: 'check' })
    const fixed = await repair(c.doc, c.owner, { mode: 'quarantine', expectHash: checked.json.check?.hash })
    expect(fixed.status).toBe(200)
    expect(fixed.json).toMatchObject({ ok: true, mode: 'quarantine', quarantined: 1 })
    const { json: rows } = await call<{ action: string; detail: { status: number; ok: boolean } }[]>(
      'GET',
      `/fixture/${c.doc}/audit-detail`,
    )
    expect(rows.find((r) => r.action === 'room.repair.quarantine')?.detail).toMatchObject({ status: 200, ok: true })
  })

  test('outbox: the real every-minute job sends a queued notice to the room and removes the row', async () => {
    const c = await cast()
    const viewer = await connect(c.doc, c.viewer)
    const { json } = await call<{ queued: boolean }>('POST', `/fixture/${c.doc}/enqueue`, {
      kind: 'title-changed',
      title: '列から届いた題',
      metaRev: 7,
    })
    expect(json.queued).toBe(true)
    expect((await call<{ n: number }>('GET', `/fixture/${c.doc}/outbox`)).json.n).toBe(1)

    // 本物の定期実行の入口（scheduled → src/cron の振り分け → room-outbox-retry）を起こす。
    const fired = await fetch(`${server.base}/__scheduled?cron=${encodeURIComponent('* * * * *')}`)
    expect(fired.status).toBe(200)
    await waitFor(
      () => viewer.messages.some((m) => m.type === 'title' && m.title === '列から届いた題' && m.metaRev === 7),
      'the queued title reaches the open connection',
      15_000,
    )
    expect((await call<{ n: number }>('GET', `/fixture/${c.doc}/outbox`)).json.n).toBe(0)
  })
})
