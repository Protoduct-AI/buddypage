// Glance site-room.test.ts の42ケースを、文書ごとの部屋で確かめる。
// 下の番号は元のテストの順。サイト全体の通知・コメント・typing はこの部屋の経路から外れたため、
// それらのケースは、旧経路を受けないことと、今の本文・題・カーソルの配信を分けて確かめる。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { CLOSE_CODES, DOC_RULES, LIMITS, ROOM_RULES_VERSION } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import { readdirSync, readFileSync } from 'node:fs'
import { shares } from '../db/schema'
import { seedArtifact, seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import type { Bindings } from '../types'
import { type RoomNotice, notifyRoom } from './notify'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH, roomRequest } from './wire'

const Room = await loadRoomClass(mock.module)
/**
 * 部屋の芯のテスト（形に依らない）。T2a-12 で分けた: ここで見ているのは、つなぐ・保存する・起き直す・権限・障害で、
 * 中身の形に関わらず同じ道を通る。中身の代わりに段1の素の文字を使い、改訂番号・行の数・届く順を、その素の更新に
 * 合わせて細かく見ているので、行き先を段1の形（1）に明示して固定する。本体の既定（エディターの形）の同じ道は、
 * room-editor.test.ts、doc/ops の乱数の試し（fuzz.test.ts、inflight.test.ts。起き直しと立て直しをはさむ）、
 * snapshot.test.ts・versions.test.ts（本体の既定で回す）と、workerd の room-editor・doc-ops で見ている。
 */
const CORE_FORM = { docRulesTarget: DOC_RULES.plainText } as const
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const room of rooms.splice(0)) {
    for (const client of room.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: CORE_FORM })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, harness }
}

type Scenario = Awaited<ReturnType<typeof setup>>

function attachment(client: FakeClient) {
  return WebSocket.prototype.deserializeAttachment.call(client.ws) as {
    __pk: { id: string; tags: string[]; uri: string }
    __user: { userId: string; artifactId: string; role: string; expiresAt: number | null }
  }
}

function alterAttachment(client: FakeClient, change: Partial<ReturnType<typeof attachment>['__user']>) {
  // partyserver exposes the same operation on its Connection wrapper and updates its cache.
  client.ws.serializeAttachment({ ...attachment(client).__user, ...change })
}

const notice = { kind: 'title-changed', title: 'title from D1', metaRev: 6 } as const

function binding(fetch: (request: Request) => Promise<Response> | Response, names: string[] = []) {
  return {
    ROOM: {
      idFromName(name: string) {
        names.push(name)
        return name
      },
      get() {
        return { fetch }
      },
    },
  } as unknown as Pick<Bindings, 'ROOM' | 'DB'>
}

function targetShare(s: Scenario, userId: string) {
  return and(eq(shares.artifactId, s.doc), eq(shares.subjectId, userId))
}

async function expire(s: Scenario, userId: string) {
  await s.db
    .update(shares)
    .set({ expiresAt: NOW + 80 })
    .where(targetShare(s, userId))
}

async function rawText(s: Scenario, c: FakeClient, text: string) {
  const before = c.ws.sent.length
  await s.harness.room.webSocketMessage(c.ws as unknown as WebSocket, text)
  await s.harness.settle()
  return c.ws.sent.length - before
}

const presenceFrames = (c: FakeClient) => c.ws.sent.filter((f) => f instanceof Uint8Array && f[0] === 1)

async function assertNoLegacyTypingOutbound(message: object) {
  const s = await setup()
  const a = await s.harness.connect(s.owner)
  const b = await s.harness.connect(s.viewer)
  const count = b.ws.sent.length
  expect(await rawText(s, a, JSON.stringify(message))).toBe(0)
  expect(b.ws.sent.length).toBe(count)
  expect(b.closeCode).toBeNull()
  expect(a.closeCode).toBeNull()
}

describe('42 restored room checks', () => {
  test('01 accepts a tagged socket through the hibernation API', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    expect(s.harness.state.accepted[0].ws).toBe(a.ws)
    expect(s.harness.state.getTags(a.ws)).toContain(`u:${s.owner}`)
    expect(a.ws.accepts).toBe(0)
  })

  test('02 a new instance delivers to sockets discovered from their attachments', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    s.harness.wake()
    a.text.insert(0, 'after wake')
    await s.harness.settle()
    expect(b.text.toString()).toBe('after wake')
    expect(b.closeCode).toBeNull()
  })

  test('03 the room and the production modules around it introduce no timers', () => {
    const here = import.meta.dir
    const files = readdirSync(here).filter((name) => name.endsWith('.ts') && !/test|fake-runtime/.test(name))
    expect(files).toContain('room.ts')
    for (const name of files) {
      const code = readFileSync(`${here}/${name}`, 'utf8').replace(/^\s*\/\/.*$/gm, '')
      expect(code).not.toMatch(/\bset(?:Timeout|Interval)\s*\(/)
    }
  })

  test('04 ping is registered as automatic pong and the handler does not send one', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    expect(s.harness.state.getWebSocketAutoResponse()).toMatchObject({ request: 'ping', response: 'pong' })
    expect(await rawText(s, a, 'ping')).toBe(0)
  })

  test('05 role, person and room round-trip in an attachment without a ticket or its number', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.editor, { jti: 'one-time-number' })
    expect(attachment(a).__user).toMatchObject({ role: 'editor', userId: s.editor, artifactId: s.doc })
    const wire = JSON.stringify(attachment(a))
    expect(wire).not.toContain('one-time-number')
    expect(wire).not.toContain('ticket')
    expect(Buffer.byteLength(wire)).toBeLessThan(16_384)
    s.harness.wake()
    expect((await s.harness.room.look()).connections[0]).toMatchObject({ userId: s.editor, role: 'editor' })
  })

  test('06 a peer whose attachment expires during sleep gets no title', async () => {
    const s = await setup()
    await expire(s, s.viewer)
    const a = await s.harness.connect(s.viewer)
    s.harness.wake()
    s.harness.control.now = NOW + 81
    await s.harness.notify(notice)
    expect(a.noticeTypes()).not.toContain('title')
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
  })

  test('07 identity cannot change over an open socket; a fresh connection reauthorizes it', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.viewer)
    await rawText(s, a, JSON.stringify({ type: 'auth', userId: s.owner, ticket: 'other' }))
    expect(attachment(a).__user).toMatchObject({ role: 'viewer', userId: s.viewer })
    await s.db.update(shares).set({ role: 'editor' }).where(targetShare(s, s.viewer))
    await s.harness.notify({ kind: 'access-changed' })
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect((await s.harness.connect(s.viewer)).hello()?.role).toBe('editor')
  })

  test('08 an internal upgrade without ticket metadata never reaches acceptWebSocket', async () => {
    const s = await setup()
    const response = await s.harness.room.fetch(
      roomRequest(s.doc, ROOM_PATH.connect, { headers: { Upgrade: 'websocket' } }),
    )
    expect(response.status).toBe(400)
    expect(s.harness.state.accepted).toHaveLength(0)
  })

  test('09 a trusted room request addressed to another artifact never joins this object', async () => {
    const s = await setup()
    const response = await s.harness.room.fetch(
      roomRequest('another-doc', ROOM_PATH.connect, {
        headers: { Upgrade: 'websocket', [ROOM_HEADER.user]: s.owner, [ROOM_HEADER.jti]: 'fresh' },
      }),
    )
    expect(response.status).toBe(404)
    expect(s.harness.state.accepted).toHaveLength(0)
  })

  test('10 HTTP without upgrade never allocates a socket or consumes a ticket', async () => {
    const s = await setup()
    expect((await s.harness.connectRaw(s.owner, { noUpgrade: true, jti: 'fresh' })).res.status).toBe(426)
    expect(s.harness.state.accepted).toHaveLength(0)
    expect((await s.harness.connect(s.owner, { jti: 'fresh' })).synced).toBe(true)
  })

  test('11 a peer with access to their own artifact cannot read the private artifact of another person', async () => {
    const s = await setup()
    const otherId = await seedArtifact(s.db, { orgId: s.otherOrgId, ownerId: s.outsider })
    const other = makeRoomHarness(Room, { artifactId: otherId, db: s.db, tuning: CORE_FORM })
    rooms.push(other)
    const a = await s.harness.connect(s.owner)
    const b = await other.connect(s.outsider)
    a.text.insert(0, 'private')
    await s.harness.settle()
    expect((await s.harness.connectRaw(s.outsider)).res.status).toBe(404)
    expect(b.text.toString()).toBe('')
    expect(a.text.toString()).toBe('private')
  })

  test('12 fresh recipient attachments can fan out without a D1 read', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    s.harness.control.accessCalls.length = 0
    s.harness.wake()
    a.text.insert(0, 'edit')
    await s.harness.settle()
    expect(b.text.toString()).toBe('edit')
    expect(s.harness.control.accessCalls).toEqual([])
  })

  test('13 a socket whose attachment names another artifact gets no document frame', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    alterAttachment(b, { artifactId: 'wrong-room' })
    a.text.insert(0, 'private')
    await s.harness.settle()
    expect(b.text.toString()).toBe('')
    expect(a.text.toString()).toBe('private')
  })

  test('14 the WebSocket exposes Yjs sync and document revision without exposing raw SQLite row sequence', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'stored in the log')
    await s.harness.settle()
    const b = await s.harness.connect(s.viewer)
    expect(b.text.toString()).toBe('stored in the log')
    expect(b.hello()).toMatchObject({ rev: 1 })
    expect(JSON.stringify(b.notices)).not.toMatch(/"seq"|"y_log"|"jti"/)
  })

  test('15 a body delivery failure closes that peer without stopping another delivery', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    const c = await s.harness.connect(s.editor)
    b.ws.failNextSend(new Error('fixture socket closed'))
    a.text.insert(0, 'kept')
    await s.harness.settle()
    expect(b.closeCode).toBe(1011)
    expect(c.text.toString()).toBe('kept')
  })

  test('16 the retired comments subscription cannot receive room frames', async () => {
    const s = await setup()
    const res = await s.harness.room.fetch(
      roomRequest(s.doc, '/subscribe?channel=comments', { headers: { Upgrade: 'websocket' } }),
    )
    expect(res.status).toBe(404)
    expect(s.harness.state.accepted).toHaveLength(0)
  })

  test('17 default socket membership follows the artifact without a channel parameter', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.viewer)
    expect(a.hello()).toMatchObject({ role: 'viewer', rulesVersion: ROOM_RULES_VERSION })
    expect(a.synced).toBe(true)
  })

  test('18 an unknown legacy channel header does not grant a second subscription', async () => {
    const s = await setup()
    const res = await s.harness.connectRaw(s.outsider, { headers: { 'x-room-channel': 'db' } })
    expect(res.res.status).toBe(404)
    expect(s.harness.state.accepted).toHaveLength(0)
  })

  test('19 binary sync frames retain their protocol tags alongside the typed room messages', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    expect(a.order).toEqual(['step1', 'step2'])
    expect(a.ws.sent.some((m) => m instanceof Uint8Array && m[0] === 0 && m[1] === 1)).toBe(true)
    expect(a.notices[0]).toMatchObject({ type: 'hello', kind: 'doc', rev: 0 })
  })

  test('20 a title frame carries every payload field, with the metadata revision unchanged', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    await s.harness.notify({ kind: 'title-changed', title: '題 📝', metaRev: 9 })
    expect(a.notices.at(-1)).toEqual({ type: 'title', title: '題 📝', metaRev: 9 })
  })

  test('21 a misrouted title notice reaches no peer and closes no peer', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const r = await s.harness.room.fetch(
      roomRequest('other', ROOM_PATH.notice, { method: 'POST', body: JSON.stringify(notice) }),
    )
    expect(r.status).toBe(404)
    expect(a.noticeTypes()).not.toContain('title')
    expect(a.closeCode).toBeNull()
  })

  test('22 a legacy comment broadcast reaches neither this artifact nor another', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const r = await s.harness.room.fetch(
      roomRequest(s.doc, '/broadcast-comment', {
        method: 'POST',
        body: JSON.stringify({ siteId: 'other', comment: 'private' }),
      }),
    )
    expect(r.status).toBe(404)
    expect(a.noticeTypes()).toEqual(['hello'])
    expect(a.closeCode).toBeNull()
  })

  test('23 a correctly-routed title still fans out only to that artifact', async () => {
    const s = await setup()
    const other = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await other.harness.connect(other.owner)
    expect(await (await s.harness.notify(notice)).json()).toEqual({ ok: true, sent: 1 })
    expect(a.notices.at(-1)).toMatchObject({ type: 'title', title: notice.title })
    expect(b.noticeTypes()).not.toContain('title')
  })

  test('24 presence is sent to other sockets in the artifact, without echoing to its sender', async () => {
    const s = await setup()
    const other = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    const c = await other.harness.connect(other.owner)
    const before = presenceFrames(a).length
    a.awareness.setLocalState({ cursor: { index: 5 } })
    await s.harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: { index: 5 }, user: { id: s.owner } })
    expect(presenceFrames(a)).toHaveLength(before)
    expect(c.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  test('25 claimed presence identity is never shown; the sender is named by the attachment', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.viewer)
    const b = await s.harness.connect(s.editor)
    // Claiming someone else is dropped whole (T3a-6 review 1, light 1 and 2), never shown as the owner.
    a.awareness.setLocalState({ user: { id: s.owner }, cursor: 5 })
    await s.harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toBeUndefined()
    // A correct send (no claimed id) passes and is named by the attachment.
    a.awareness.setLocalState({ cursor: 6 })
    await s.harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ user: { id: s.viewer }, cursor: 6 })
  })

  test('26 an expired sender is closed and cannot publish new presence', async () => {
    const s = await setup()
    await expire(s, s.viewer)
    const a = await s.harness.connect(s.viewer)
    const b = await s.harness.connect(s.editor)
    s.harness.control.now = NOW + 81
    // An unsupported message still checks the sender before any recipient selection can close it.
    a.sendRaw(new Uint8Array([90]))
    await s.harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    a.awareness.setLocalState({ cursor: 'after expiry' })
    await s.harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  test('27 an expired recipient is closed before presence delivery', async () => {
    const s = await setup()
    await expire(s, s.viewer)
    const a = await s.harness.connect(s.editor)
    const b = await s.harness.connect(s.viewer)
    s.harness.control.now = NOW + 81
    a.awareness.setLocalState({ cursor: 'after expiry' })
    await s.harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  test('28 unknown input types have no effect and a subsequent valid change is accepted', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    await rawText(s, a, '__YPS:{"type":"unknown"}')
    a.sendRaw(new Uint8Array([90, 1, 1]))
    await s.harness.settle()
    expect((await s.harness.room.look()).store.rev).toBe(0)
    expect(a.closeCode).toBeNull()
    a.text.insert(0, 'valid')
    await s.harness.settle()
    expect(b.text.toString()).toBe('valid')
  })

  test('29 removing presence fans out immediately', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    a.awareness.setLocalState({ cursor: 'there' })
    await s.harness.settle()
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(true)
    a.awareness.setLocalState(null)
    await s.harness.settle()
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  test('30 presence remains visible to a newly joined peer while its sender is still connected', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.editor)
    a.awareness.setLocalState({ cursor: 'here' })
    await s.harness.settle()
    s.harness.control.now = NOW + 5000
    const b = await s.harness.connect(s.viewer)
    expect(b.awareness.getStates().get(a.doc.clientID)).toMatchObject({ cursor: 'here' })
  })

  test('31 legacy typing spam cannot amplify, and a socket can only retain the configured number of cursor IDs', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.editor)
    const b = await s.harness.connect(s.viewer)
    const before = b.ws.sent.length
    for (let i = 0; i < 40; i++) await rawText(s, a, JSON.stringify({ type: 'typing', threadId: 'thread' }))
    expect(b.ws.sent).toHaveLength(before)
    a.sendRawAwareness(Array.from({ length: 40 }, (_, i) => ({ clientID: i + 1, clock: 1, state: { cursor: i } })))
    await s.harness.settle()
    expect(b.awareness.getStates().size - 1).toBe(LIMITS.cursorsPerConnection)
  })

  test('32 an immediate stop is sent even when no clock time elapsed since the cursor appeared', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    a.awareness.setLocalState({ cursor: 1 })
    await s.harness.settle()
    a.awareness.setLocalState(null)
    await s.harness.settle()
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false)
    await assertNoLegacyTypingOutbound({ type: 'typing.stop', threadId: 'thread' })
  })

  test('33 an oversized legacy thread ID or awareness frame cannot be amplified', async () => {
    await assertNoLegacyTypingOutbound({ type: 'typing', threadId: 'x'.repeat(1024 * 1024) })
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    const before = presenceFrames(b).length
    a.sendRawAwareness([{ clientID: 7, clock: 1, state: { cursor: 'x'.repeat(LIMITS.messageBytes) } }])
    await s.harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.tooLarge)
    expect(presenceFrames(b)).toHaveLength(before)
  })

  test('34 a misplaced attachment is closed and never receives presence', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    alterAttachment(b, { artifactId: 'wrong' })
    a.awareness.setLocalState({ cursor: 1 })
    await s.harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  test('35 a peer with a failed presence send does not stop the other peers', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.viewer)
    const c = await s.harness.connect(s.editor)
    b.ws.failNextSend(new Error('fixture failure'))
    a.awareness.setLocalState({ cursor: 1 })
    await s.harness.settle()
    expect(b.closeCode).toBe(1011)
    expect(c.awareness.getStates().get(a.doc.clientID)).toMatchObject({ cursor: 1 })
  })

  test('36 notifyRoom produces a request the room actually accepts; 503 can be retried', async () => {
    // T1-4b: the retry now happens inside notifyRoom. The room answers 503 to the first POST, which the caller
    // must not treat as delivered; the second POST succeeds and closes the revoked socket.
    const s = await setup()
    const a = await s.harness.connect(s.editor)
    const statuses: number[] = []
    const env = binding(async (r) => {
      const res = await s.harness.room.fetch(r)
      statuses.push(res.status)
      return res
    })
    await s.db.update(shares).set({ revokedAt: NOW }).where(targetShare(s, s.editor))
    s.harness.control.failAccess = 1
    expect(await notifyRoom(env, s.doc, { kind: 'access-changed' }, { db: s.db })).toEqual({
      delivered: true,
      status: 200,
    })
    expect(statuses).toEqual([503, 200])
    await s.harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
  })

  test('37 the shipped Durable Object binding and Worker export name the same room class', () => {
    const api = new URL('../../', import.meta.url)
    const wrangler = readFileSync(new URL('wrangler.jsonc', api), 'utf8')
    const index = readFileSync(new URL('src/index.ts', api), 'utf8')
    expect(wrangler).toMatch(/"name":\s*"ROOM",\s*"class_name":\s*"ArtifactRoom"/)
    expect(wrangler).toMatch(/"new_sqlite_classes":\s*\["ArtifactRoom"\]/)
    expect(index).toMatch(/export \{ ArtifactRoom \} from '.\/room\/room'/)
  })

  test('38 a title notification reaches the real room with the full corresponding payload', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.viewer)
    expect(
      await notifyRoom(
        binding((r) => s.harness.room.fetch(r)),
        s.doc,
        notice,
      ),
    ).toEqual({ delivered: true, status: 200 })
    expect(a.notices.at(-1)).toStrictEqual({ type: 'title', title: notice.title, metaRev: notice.metaRev })
  })

  test('39 a missing room binding returns an undelivered result instead of throwing', async () => {
    // Three attempts, then the outbox; with no database the notice cannot be queued either, and nothing throws.
    await expect(notifyRoom({} as Pick<Bindings, 'ROOM' | 'DB'>, 'doc', notice)).resolves.toEqual({
      delivered: false,
      queued: false,
    })
  })

  test('40 a rejecting room stub returns an undelivered result instead of throwing', async () => {
    const env = binding(() => Promise.reject(new Error('fixture failure')))
    await expect(notifyRoom(env, 'doc', notice)).resolves.toEqual({ delivered: false, queued: false })
  })

  test('41 an absent notice creates neither a room stub nor a placeholder frame', async () => {
    const names: string[] = []
    const env = binding(() => {
      throw new Error('undefined notice must not be sent')
    }, names)
    expect(await notifyRoom(env, 'doc', undefined)).toEqual({ delivered: false, queued: false })
    expect(names).toEqual([])
  })

  test('42 a notice uses one POST addressed to the artifact and sends the exact JSON payload', async () => {
    const names: string[] = []
    const calls: Request[] = []
    const env = binding((r) => {
      calls.push(r)
      return new Response(null, { status: 204 })
    }, names)
    expect(await notifyRoom(env, 'doc', notice)).toEqual({ delivered: true, status: 204 })
    expect(names).toEqual(['doc'])
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(new URL(calls[0].url).pathname).toBe(ROOM_PATH.notice)
    expect(calls[0].headers.get(ROOM_HEADER.name)).toBe('doc')
    expect((await calls[0].json()) as RoomNotice).toEqual(notice)
  })
})
