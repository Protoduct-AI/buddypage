import { afterEach, describe, expect, mock, test } from 'bun:test'
import {
  BOARD_RULES,
  BOARD_RULES_TARGET,
  CLOSE_CODES,
  DOC_RULES,
  DOC_TEXT_FIELD,
  LIMITS,
  ROOM_RULES_VERSION,
} from '@app/shared'
import { and, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { artifacts, orgMembers, shares, users } from '../db/schema'
import { seedArtifact, seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import type { RoomTuning } from './room'
import { countStructs } from './structs'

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
const docs: Y.Doc[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
  for (const doc of docs.splice(0)) doc.destroy()
})

function makeDoc() {
  const doc = new Y.Doc()
  docs.push(doc)
  return doc
}

async function setup(options: Partial<RoomTuning> = {}, kind: 'doc' | 'board' = 'doc') {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = kind === 'board' ? await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind }) : cast.doc
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning: { ...CORE_FORM, ...options } })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, id, harness }
}

function shareFor(artifactId: string, userId: string) {
  return and(eq(shares.artifactId, artifactId), eq(shares.subjectId, userId))
}

function updates(text: string[]) {
  const doc = makeDoc()
  const out: Uint8Array[] = []
  doc.on('update', (bytes: Uint8Array) => out.push(bytes))
  const body = doc.getText(DOC_TEXT_FIELD)
  for (const part of text) body.insert(body.length, part)
  return out
}

describe('room persistence and sync', () => {
  test('simultaneous insertions converge for both participants and the stored document', async () => {
    const { harness, editor, owner } = await setup()
    const a = await harness.connect(editor)
    const b = await harness.connect(owner)
    a.text.insert(0, 'A')
    b.text.insert(0, 'B')
    await harness.settle()
    expect(a.text.toString()).toBe(b.text.toString())
    expect([...b.text.toString()].sort()).toEqual(['A', 'B'])
    expect(harness.room.text()).toBe(b.text.toString())
  })

  test('sends the server state vector before the room content on reconnect', async () => {
    const { harness, editor, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'online')
    await harness.settle()
    const offline = makeDoc()
    offline.getText(DOC_TEXT_FIELD).insert(0, 'offline')
    const b = await harness.connect(editor, { doc: offline })
    expect(b.order.slice(0, 3)).toEqual(['step1', 'update', 'step2'])
    expect(a.text.toString()).toContain('offline')
    expect(b.text.toString()).toEqual(a.text.toString())
  })

  test('a new instance replays the log from SQLite', async () => {
    const { harness, owner } = await setup()
    const client = await harness.connect(owner)
    client.text.insert(0, 'saved')
    await harness.settle()
    harness.wake()
    expect(await harness.readText(owner)).toBe('saved')
    expect((await harness.room.look()).store.rev).toBe(1)
  })

  test('compaction replaces the log by a snapshot without changing content or revision', async () => {
    const { harness, owner } = await setup({ compactAfterUpdates: 2 })
    const client = await harness.connect(owner)
    client.text.insert(0, 'A')
    client.text.insert(1, 'B')
    await harness.settle()
    expect((await harness.room.look()).store).toMatchObject({ rev: 2, snapshotRows: 1, updateRows: 0 })
    harness.wake()
    expect(await harness.readText(owner)).toBe('AB')
  })

  test('a 3 MiB reconnect diff is split into 1 MiB rows and replays from SQLite', async () => {
    const { harness, owner } = await setup({ compactAfterBytes: 12 * 1024 * 1024 })
    const doc = makeDoc()
    const size = 3 * 1024 * 1024
    doc.getText(DOC_TEXT_FIELD).insert(0, 'x'.repeat(size))
    await harness.connect(owner, { doc })
    expect((await harness.room.look()).store.updateRows).toBeGreaterThan(3)
    const sizes = harness.state.storage.sql
      .exec<{ n: number }>('SELECT length(data) AS n FROM y_log')
      .toArray()
      .map((r) => r.n)
    expect(Math.max(...sizes)).toBe(1024 * 1024)
    harness.wake()
    expect((await harness.readText(owner)).length).toBe(size)
  })

  test('out-of-order changes remain available after wake and apply when the missing prefix arrives', async () => {
    const { harness, editor, owner } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    const [first, second] = updates(['A', 'B'])
    a.sendUpdate(second)
    await harness.settle()
    expect((await harness.room.look()).hasPending).toBe(true)
    expect(b.text.toString()).toBe('')
    harness.wake()
    a.sendUpdate(first)
    await harness.settle()
    expect(b.text.toString()).toBe('AB')
    expect(await harness.readText(owner)).toBe('AB')
  })

  test('compaction preserves a change waiting for a missing prefix', async () => {
    const { harness, owner } = await setup({ compactAfterUpdates: 1 })
    const a = await harness.connect(owner)
    const [first, second] = updates(['A', 'B'])
    a.sendUpdate(second)
    await harness.settle()
    expect((await harness.room.look()).store.snapshotRows).toBe(1)
    harness.wake()
    a.sendUpdate(first)
    await harness.settle()
    expect(await harness.readText(owner)).toBe('AB')
  })

  test('a failed transaction does not apply or publish; reconnect with the same document replays it', async () => {
    const { harness, editor, owner } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    harness.state.storage.sql.failNext(/INSERT INTO y_meta/)
    a.text.insert(0, 'retry me')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(b.text.toString()).toBe('')
    expect((await harness.room.look()).store).toMatchObject({ rev: 0, updateRows: 0 })
    expect(harness.state.storage.sql.exec('SELECT COUNT(*) AS n FROM y_log').one()).toEqual({ n: 0 })
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.toString()).toBe('retry me')
    expect((await harness.room.look()).store.rev).toBe(1)
  })

  test('forced compaction failure closes with 4500; the uncommitted difference can be retried', async () => {
    const { harness, owner, editor } = await setup({ maxDocBytes: 260, compactAfterBytes: 1024 })
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    for (let i = 0; i < 9; i++) a.text.insert(i, 'x')
    await harness.settle()
    const before = await harness.room.look()
    const n = 260 - before.store.updateBytes + 25
    harness.state.storage.sql.failNext(/DELETE FROM y_log/)
    a.text.insert(9, 'z'.repeat(n))
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(b.text.length).toBe(9)
    expect((await harness.room.look()).store.rev).toBe(before.store.rev)
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.length).toBe(9 + n)
  })

  test('large offline changes are accepted within quota; a further over-quota diff is discarded', async () => {
    const { harness, owner, editor } = await setup({ maxDocBytes: 6 * 1024 * 1024 })
    const doc = makeDoc()
    doc.getText(DOC_TEXT_FIELD).insert(0, 'x'.repeat(5 * 1024 * 1024))
    const a = await harness.connect(owner, { doc })
    expect((await harness.room.look()).store.rev).toBe(1)
    const extra = makeDoc()
    extra.getText(DOC_TEXT_FIELD).insert(0, 'q'.repeat(2 * 1024 * 1024))
    const b = await harness.connect(editor, { doc: extra })
    expect(b.rejections()[0]).toMatchObject({ reason: 'too-large' })
    expect(a.text.length).toBe(5 * 1024 * 1024)
    expect((await harness.room.look()).store.rev).toBe(1)
  }, 15_000)

  // 構造の数の上限（SPEC v03 6.1）。テストでは上限を小さくして、境目を確かめる。
  test('an update that would push the document past the struct limit is refused before it is saved; only that connection stops', async () => {
    const { harness, owner, editor } = await setup({ maxStructs: 40 })
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    const before = await harness.room.look()
    const structsBefore = countStructs(harness.room.document)
    // 1文字ずつ別の位置に入れて、構造を細かく増やす更新を、オフラインで作って1度に送る。
    const offline = makeDoc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(b.doc))
    const t = offline.getText(DOC_TEXT_FIELD)
    for (let i = 0; i < 60; i++) {
      offline.clientID = 5000 + (i % 7) // 書き手を替えると、隣とまとまらずに構造が増える
      t.insert(t.length, String.fromCharCode(97 + (i % 26)))
    }
    const c = await harness.connect(editor, { doc: offline })
    expect(c.rejections()[0]).toMatchObject({ reason: 'too-many-parts' })
    expect(countStructs(harness.room.document)).toBe(structsBefore)
    expect((await harness.room.look()).store.rev).toBe(before.store.rev)
    // ほかの人は続けられる。
    a.text.insert(4, '!')
    await harness.settle()
    expect(b.text.toString()).toBe('base!')
  })

  test('an update that stays just under the struct limit is accepted', async () => {
    const { harness, owner } = await setup({ maxStructs: 40 })
    const a = await harness.connect(owner)
    for (let i = 0; i < 10; i++) {
      a.text.insert(0, String(i))
      await harness.settle()
    }
    expect(a.rejections()).toEqual([])
    expect(countStructs(harness.room.document)).toBeLessThanOrEqual(40)
    expect(harness.room.text()).toBe('9876543210')
  })

  test('a large document written the ordinary way (about 100k structs, interleaved writers) fits under the default limit', async () => {
    // 32人が交互に書いた形（T1-4c の frag）を、構造の数だけ同じにして作る（中身は小さくする）。書き手を順に
    // 替えながら末尾に足すと、隣の構造と1つにまとまらないので、足した数だけ構造ができる。
    const main = makeDoc()
    const text = main.getText(DOC_TEXT_FIELD)
    for (let i = 0; i < 100_000; i++) {
      main.clientID = 1000 + (i % 32)
      text.insert(text.length, 'ab')
    }
    expect(countStructs(main)).toBeLessThan(LIMITS.docStructs)
    const { harness, owner } = await setup()
    const a = await harness.connect(owner, { doc: main })
    expect(a.rejections()).toEqual([])
    expect(countStructs(harness.room.document)).toBeGreaterThanOrEqual(100_000)
  }, 60_000)

  test('an update that fails during application is rolled back before reopening the room', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'good')
    await harness.settle()
    harness.control.failApply = 1
    a.text.insert(4, 'bad')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(b.text.toString()).toBe('good')
    expect(harness.state.storage.syncs).toBe(1)
    // 直しG: 部屋は、送った人に 4401 を届けた後、次のアラームで落ちる。それまでは、つなげない。
    expect(harness.state.aborted).toBeNull()
    expect((await harness.connectRaw(owner)).res.status).toBe(503)
    await harness.alarm()
    expect(harness.state.aborted).toContain('transaction could not be applied')
    harness.wake()
    expect(await harness.readText(owner)).toBe('good')
    expect((await harness.room.look()).store.rev).toBe(1)
  })

  test('a partially applied update cannot escape before the transaction commits', async () => {
    const { harness, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    a.text.insert(0, 'prior')
    await harness.settle()
    const frames = b.docMessages
    harness.control.failAfterApply = 1
    a.text.insert(5, ' uncommitted')
    await harness.settle()
    expect(b.docMessages).toBe(frames)
    expect(b.text.toString()).toBe('prior')
    expect(harness.state.storage.sql.exec('SELECT COUNT(*) AS n FROM y_log').one()).toEqual({ n: 1 })
    harness.wake()
    expect(await harness.readText(owner)).toBe('prior')
  })

  test('three consecutive apply failures block only the sender for ten minutes', async () => {
    const { harness, owner, editor } = await setup()
    for (let i = 0; i < 3; i++) {
      const a = await harness.connect(owner)
      harness.control.failApply = 1
      a.text.insert(0, 'bad')
      await harness.settle()
      harness.wake()
    }
    expect((await harness.connectRaw(owner)).res.status).toBe(429)
    expect((await harness.connect(editor)).synced).toBe(true)
    harness.control.now = NOW + 600_000
    expect((await harness.connect(owner)).synced).toBe(true)
  })

  test('malformed stored data keeps its original row and freezes editing across wake', async () => {
    const { harness, owner } = await setup({ compactAfterUpdates: 2 })
    const a = await harness.connect(owner)
    a.text.insert(0, 'good')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    harness.wake()
    const b = await harness.connect(owner)
    expect(b.hello()).toMatchObject({ frozen: true, canEdit: false })
    b.text.insert(0, 'bad')
    await harness.settle()
    expect(b.rejections()[0]).toMatchObject({ reason: 'frozen' })
    expect(harness.room.text()).toBe('good')
    expect((await harness.room.look()).store.updateRows).toBe(2)
  })

  test('incomplete final chunk freezes editing without losing the last good text', async () => {
    const { harness, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'good')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 1, X'FF')")
    harness.wake()
    const b = await harness.connect(owner)
    expect(b.hello()).toMatchObject({ frozen: true, canEdit: false })
    expect(b.text.toString()).toBe('good')
    expect((await harness.room.look()).store.updateRows).toBe(2)
  })
})

describe('room authorization', () => {
  test.each(['viewer', 'commenter'] as const)(
    '%s updates are never applied, delivered or stored, even in sync replies',
    async (role) => {
      const s = await setup()
      const writer = await s.harness.connect(s.owner)
      const reader = await s.harness.connect(s[role])
      const [change] = updates(['denied'])
      reader.sendUpdate(change)
      reader.sendAsSyncStep2(change)
      reader.awareness.setLocalState({ cursor: { from: 1 } })
      await s.harness.settle()
      expect(reader.hello()?.canEdit).toBe(false)
      expect(reader.rejections().map((n) => n.reason)).toEqual(['read-only', 'read-only'])
      expect(writer.awareness.getStates().has(reader.doc.clientID)).toBe(true)
      expect(writer.text.toString()).toBe('')
      expect((await s.harness.room.look()).store.rev).toBe(0)
      s.harness.wake()
      expect(await s.harness.readText(s.owner)).toBe('')
    },
  )

  test('a reader with the server deletion history is silent; an offline insertion is rejected', async () => {
    const { harness, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'ABC')
    a.text.delete(1, 1)
    await harness.settle()
    const b = await harness.connect(viewer)
    await harness.drop(b)
    const clean = await harness.connect(viewer, { doc: b.doc })
    expect(clean.rejections()).toEqual([])
    await harness.drop(clean)
    b.text.insert(0, 'offline')
    const dirty = await harness.connect(viewer, { doc: b.doc })
    expect(dirty.rejections()[0]).toMatchObject({ reason: 'read-only' })
    expect(harness.room.text()).toBe('AC')
  })

  test('a ticket does not carry the role; the room uses permissions at connect time', async () => {
    const { harness, db, doc, editor } = await setup()
    await db.update(shares).set({ role: 'viewer' }).where(shareFor(doc, editor))
    const a = await harness.connect(editor, { headers: { 'x-room-role': 'owner' } })
    expect(a.hello()).toMatchObject({ role: 'viewer', canEdit: false })
  })

  test('role downgrade closes existing sockets and a fresh ticket uses the new role', async () => {
    const { harness, db, doc, editor } = await setup()
    const a = await harness.connect(editor, { jti: 'once' })
    await db.update(shares).set({ role: 'viewer' }).where(shareFor(doc, editor))
    expect((await harness.notify({ kind: 'access-changed' })).status).toBe(200)
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect((await harness.connectRaw(editor, { jti: 'once' })).res.status).toBe(401)
    expect((await harness.connect(editor)).hello()?.role).toBe('viewer')
  })

  test('role upgrade also closes the existing socket and requests a fresh document', async () => {
    const { harness, db, doc, viewer } = await setup()
    const a = await harness.connect(viewer)
    await db.update(shares).set({ role: 'editor' }).where(shareFor(doc, viewer))
    await harness.notify({ kind: 'access-changed' })
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect((await harness.connect(viewer)).hello()?.canEdit).toBe(true)
  })

  test('revocation stops the socket and both the old and new tickets are refused', async () => {
    const { harness, db, doc, editor } = await setup()
    const a = await harness.connect(editor, { jti: 'once' })
    await db.update(shares).set({ revokedAt: NOW }).where(shareFor(doc, editor))
    await harness.notify({ kind: 'access-changed' })
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect((await harness.connectRaw(editor, { jti: 'once' })).res.status).toBe(404)
    expect((await harness.connectRaw(editor)).res.status).toBe(404)
  })

  test('removing organization membership stops the socket despite a remaining share', async () => {
    const { harness, db, orgId, editor } = await setup()
    const a = await harness.connect(editor)
    await db
      .update(orgMembers)
      .set({ removedAt: NOW })
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, editor)))
    await harness.notify({ kind: 'access-changed' })
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect((await harness.connectRaw(editor)).res.status).toBe(404)
  })

  test('a trash notice ends connections while the artifact is in the trash', async () => {
    const { harness, db, doc, owner, editor } = await setup()
    const a = await harness.connect(editor)
    await db.update(artifacts).set({ deletedAt: NOW, deletedBy: owner }).where(eq(artifacts.id, doc))
    await harness.notify({ kind: 'trashed' })
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect((await harness.connectRaw(editor)).res.status).toBe(404)
  })

  test('an expired peer receives no update, including when waking from hibernation', async () => {
    const { harness, db, doc, owner, viewer } = await setup()
    await db
      .update(shares)
      .set({ expiresAt: NOW + 100 })
      .where(shareFor(doc, viewer))
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    const before = b.docMessages
    harness.control.now = NOW + 101
    harness.wake()
    a.text.insert(0, 'after expiry')
    await harness.settle()
    expect(b.docMessages).toBe(before)
    expect(b.closeCode).toBe(CLOSE_CODES.roleChanged)
  })

  test('the single alarm closes an expired peer even when no one writes', async () => {
    const { harness, db, doc, viewer } = await setup()
    await db
      .update(shares)
      .set({ expiresAt: NOW + 200 })
      .where(shareFor(doc, viewer))
    const a = await harness.connect(viewer)
    expect((await harness.room.look()).alarm).toBe(NOW + 205)
    harness.control.now = NOW + 205
    await harness.alarm()
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect((await harness.room.look()).alarm).toBeNull()
  })

  test('without a notice, the next message refreshes stale permissions before read or write', async () => {
    const { harness, db, doc, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    await db.update(shares).set({ revokedAt: NOW }).where(shareFor(doc, editor))
    harness.control.now = NOW + 30_000
    b.text.insert(0, 'after revocation')
    a.text.insert(0, 'owner only')
    await harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(b.text.toString()).toBe('after revocation')
    expect(harness.room.text()).toBe('owner only')
  })

  // TF-7: 受けた時は確かめが新しかったが、確かめる・当てるの間に期限を越えた。前は、配る時に黙って外していた
  // （workerd のボードで、6万の利用者の鎖が相手に届かなかった）。今は聞き直してから送る。
  test('a write whose checks outlast the recheck window still reaches the others, after one recheck', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    harness.control.accessCalls.length = 0
    harness.control.now = NOW + 30_000 - 10
    harness.control.probeMs = 50
    a.text.insert(0, 'slow check')
    await harness.settle()
    expect(harness.room.text()).toBe('slow check')
    expect(b.text.toString()).toBe('slow check')
    expect(b.closeCode).toBeNull()
    expect(a.closeCode).toBeNull()
    expect(harness.control.accessCalls).toHaveLength(1)
    // 続きの書き込みも、待たされずに当たる（前は、届かなかった分を待って止まった）。
    harness.control.probeMs = 0
    a.text.insert(10, ' and more')
    await harness.settle()
    expect(b.text.toString()).toBe('slow check and more')
    expect(b.doc.store.pendingStructs).toBeNull()
  })

  test('a write held for a recheck is not sent to someone whose access was removed meanwhile', async () => {
    const { harness, db, doc, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    await db.update(shares).set({ revokedAt: NOW }).where(shareFor(doc, editor))
    harness.control.now = NOW + 30_000 - 10
    harness.control.probeMs = 50
    a.text.insert(0, 'owner only')
    await harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(b.text.toString()).toBe('')
    expect(a.closeCode).toBeNull()
    expect(harness.room.text()).toBe('owner only')
  })

  test('a held write whose recheck fails closes the waiting connection with 4503; it syncs after reconnecting', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    harness.control.now = NOW + 30_000 - 10
    harness.control.probeMs = 50
    harness.control.failAccess = 1
    a.text.insert(0, 'saved')
    await harness.settle()
    expect(harness.room.text()).toBe('saved')
    expect(b.closeCode).toBe(CLOSE_CODES.authzUnavailable)
    expect(b.text.toString()).toBe('')
    await harness.connect(editor, { doc: b.doc })
    expect(b.text.toString()).toBe('saved')
  })

  test('all users on stale sockets are rechecked in one query, deduplicated across tabs', async () => {
    const { harness, owner, editor, viewer, db } = await setup()
    const a = await harness.connect(owner)
    await harness.connect(editor)
    await harness.connect(editor)
    await harness.connect(viewer)
    harness.control.accessCalls.length = 0
    db.resetCounters()
    harness.control.now = NOW + 30_000
    a.text.insert(0, 'batched')
    await harness.settle()
    expect(harness.control.accessCalls).toHaveLength(1)
    expect(new Set(harness.control.accessCalls[0])).toEqual(new Set([owner, editor, viewer]))
    expect(harness.control.accessCalls[0]).toHaveLength(3)
  })

  test('failed permission refresh closes with 4503 and unsaved text syncs after a fresh ticket', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    harness.control.now = NOW + 30_000
    harness.control.failAccess = 1
    a.text.insert(0, 'kept')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.authzUnavailable)
    expect(b.text.toString()).toBe('')
    expect((await harness.room.look()).store.rev).toBe(0)
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.toString()).toBe('kept')
  })

  test('a failed permission check denies a join without consuming the ticket', async () => {
    const { harness, owner } = await setup()
    harness.control.failAccess = 1
    expect((await harness.connectRaw(owner, { jti: 'later' })).res.status).toBe(503)
    expect((await harness.room.look()).usedTickets).toBe(0)
    expect((await harness.connect(owner, { jti: 'later' })).synced).toBe(true)
  })

  test('used tickets survive wake and expired ticket rows are cleaned and indexed', async () => {
    const { harness, owner } = await setup()
    await harness.connect(owner, { jti: 'one', ticketExp: NOW + 5 })
    harness.wake()
    expect((await harness.connectRaw(owner, { jti: 'one', ticketExp: NOW + 5 })).res.status).toBe(401)
    const plan = harness.state.storage.sql
      .exec<{ detail: string }>('EXPLAIN QUERY PLAN SELECT jti FROM used_tokens WHERE exp <= ?', NOW)
      .toArray()
    expect(plan.some((r) => /index/i.test(r.detail))).toBe(true)
    harness.control.now = NOW + 6
    expect((await harness.connectRaw(owner, { jti: 'one', ticketExp: NOW + 5 })).res.status).toBe(401)
    await harness.connect(owner, { jti: 'new' })
    expect((await harness.room.look()).usedTickets).toBe(1)
  })
})

describe('content and notices', () => {
  test.each(['map', 'nested', 'format', 'unknown-root', 'embed'])('rejects unsupported content: %s', async (kind) => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    switch (kind) {
      case 'map':
        a.doc.getMap('other').set('x', 'bad')
        break
      case 'nested':
        a.doc.getArray('other').push([new Y.Text('bad')])
        break
      case 'format':
        a.text.insert(0, 'bad', { bold: true })
        break
      case 'unknown-root':
        a.doc.getText('title').insert(0, 'bad')
        break
      case 'embed':
        a.text.insertEmbed(0, { link: 'bad' })
        break
    }
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'content' })
    expect((await harness.room.look()).store.rev).toBe(0)
    expect(b.text.toString()).toBe('')
  })

  // T3a-2: ボードは段3a の決まり（src/board/）で書ける。ボードの決まりに無い中身（文字の欄）は、持ち主でも断る。
  // 段1の版（1）を名乗る画面も、知らない版と同じく書けない（T3a-5 で移行の例外を外した）。中身の検査は src/board/。
  test('a board takes only its own content; an unknown rules version cannot write to it', async () => {
    const { harness, owner } = await setup({}, 'board')
    const a = await harness.connect(owner, { kind: 'board' })
    a.text.insert(0, 'no text on a board')
    await harness.settle()
    expect(a.hello()).toMatchObject({ kind: 'board', canEdit: true, rulesVersion: BOARD_RULES_TARGET })
    expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: 'board.content-type' })
    expect((await harness.room.look()).store.rev).toBe(0)
    const old = await harness.connect(owner, { kind: 'board', rules: BOARD_RULES.empty })
    // T3a-5 から: 段1のボードの画面（版 1）は例外にしない。決まりが合わない、と答える（画面は「画面が古い」と出す）。
    expect(old.hello()).toMatchObject({ rulesVersion: BOARD_RULES_TARGET, rulesOk: false, canEdit: false })
    const future = await harness.connect(owner, { kind: 'board', rules: BOARD_RULES_TARGET + 1 })
    expect(future.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    // T3a-2b: マップの形（版 2）を名乗る画面も、書けない。
    const mapForm = await harness.connect(owner, { kind: 'board', rules: BOARD_RULES.elements })
    expect(mapForm.hello()).toMatchObject({ rulesOk: false, canEdit: false, rulesVersion: BOARD_RULES_TARGET })
    // 文書には、ボードの段1の版の例外は効かない（版 1 の文書の画面は、エディターの形の文書を書けない）。
    const doc = await setup({ docRulesTarget: DOC_RULES.editor })
    const stale = await doc.harness.connect(doc.owner, { rules: BOARD_RULES.empty })
    expect(stale.hello()).toMatchObject({ rulesOk: false })
  })

  test.each([ROOM_RULES_VERSION + 1, null])('refuses writes when the rules version is %s', async (rules) => {
    const { harness, owner } = await setup()
    const a = await harness.connect(owner, { rules })
    a.text.insert(0, 'old rules')
    await harness.settle()
    expect(a.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    expect(a.rejections()[0]).toMatchObject({ reason: 'rules-mismatch' })
    expect((await harness.room.look()).store.rev).toBe(0)
  })

  test('a held update and its block revision use the same transaction; the room update follows the same rules', async () => {
    const { harness, owner } = await setup()
    const sources: string[] = []
    harness.control.rules = {
      check({ source }) {
        sources.push(source)
        return source === 'person'
          ? { verdict: 'hold', rule: 'missing-neighbor', writes: (tx) => tx.setBlockVersion('block') }
          : { verdict: 'reject', rule: 'room-update-check' }
      },
      afterApply({ held }) {
        expect(held[0]).toMatchObject({ rule: 'missing-neighbor', rev: 1 })
      },
    }
    const a = await harness.connect(owner)
    a.text.insert(0, 'pending')
    await harness.settle()
    const inspection = await harness.room.look()
    expect(inspection.holds).toEqual([{ seq: 1, rev: 1, rule: 'missing-neighbor', by: owner }])
    expect(harness.state.storage.sql.exec('SELECT rev FROM block_ver WHERE block_id = ?', 'block').one()).toEqual({
      rev: 1,
    })
    const [change] = updates(['room change'])
    expect(harness.room.roomUpdate(change)).toMatchObject({ ok: false, reason: 'content' })
    expect((await harness.room.look()).store.rev).toBe(1)
    expect(sources).toEqual(['person', 'room'])
  })

  test('a title notice reaches both roles with the D1 revision, without adding Yjs state', async () => {
    const { harness, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    await harness.notify({ kind: 'title-changed', title: 'New title', metaRev: 11 })
    for (const c of [a, b]) expect(c.notices.at(-1)).toEqual({ type: 'title', title: 'New title', metaRev: 11 })
    expect(a.doc.share.has('title')).toBe(false)
    expect((await harness.room.look()).store.rev).toBe(0)
  })

  test('a cursor state larger than the limit is neither kept nor passed on (SPEC v03 6.1)', async () => {
    const { harness, owner, editor } = await setup({ maxCursorBytes: 256 })
    const a = await harness.connect(owner)
    const observer = await harness.connect(editor)
    a.awareness.setLocalState({ cursor: 1, note: 'x'.repeat(1000) })
    await harness.settle()
    expect(observer.awareness.getStates().has(a.doc.clientID)).toBe(false)
    a.awareness.setLocalState({ cursor: 2 })
    await harness.settle()
    expect(observer.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 2, user: { id: owner } })
  })

  test('cursor changes and removals cannot modify another connection; the server assigns the user id', async () => {
    const { harness, owner, viewer, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    const observer = await harness.connect(editor)
    // ほかの人の id を名乗る状態は、丸ごと捨てる（T3a-6 のレビュー1回目。前は id を本人に置き換えて通していた）。
    a.awareness.setLocalState({ user: { id: 'forged' }, cursor: 6 })
    await harness.settle()
    expect(observer.awareness.getStates().has(a.doc.clientID)).toBe(false)
    a.awareness.setLocalState({ user: { name: '名乗り' }, cursor: 7 })
    await harness.settle()
    const id = a.doc.clientID
    const original = { user: { id: owner }, cursor: 7 }
    expect(observer.awareness.getStates().get(id)).toEqual(original)
    b.sendRawAwareness([{ clientID: id, clock: 500, state: { cursor: 1 } }])
    await harness.settle()
    expect(observer.awareness.getStates().get(id)).toEqual(original)
    b.sendRawAwareness([{ clientID: id, clock: 501, state: null }])
    await harness.settle()
    expect(observer.awareness.getStates().get(id)).toEqual(original)
    harness.wake()
    b.start()
    await harness.settle()
    const fresh = await harness.connect(viewer)
    expect(fresh.awareness.getStates().get(id)?.user.id).toBe(owner)
    await harness.drop(a)
    expect(fresh.awareness.getStates().has(id)).toBe(false)
  })
})

describe('cursor names come from the room (T1-9, SPEC v03 T1-9 (う))', () => {
  test('the room puts the display name it read with the access check into user.name; a forged user.name is dropped and a forged user.id drops the state', async () => {
    const { harness, db, owner, editor } = await setup()
    await db.update(users).set({ name: 'うめ' }).where(eq(users.id, owner))
    const a = await harness.connect(owner)
    const observer = await harness.connect(editor)
    a.awareness.setLocalState({ user: { id: 'forged', name: '社長', color: 'gold' }, cursor: 2 })
    await harness.settle()
    expect(observer.awareness.getStates().has(a.doc.clientID)).toBe(false)
    a.awareness.setLocalState({ user: { name: '社長', color: 'gold' }, cursor: 3 })
    await harness.settle()
    expect(observer.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 3, user: { id: owner, name: 'うめ' } })
  })

  test('no name, a blank name, or an email-like name gives no user.name (the screen shows 利用者); a long name is cut', async () => {
    const { harness, db, owner, editor, viewer } = await setup()
    await db.update(users).set({ name: 'owner@example.com' }).where(eq(users.id, owner))
    await db.update(users).set({ name: '   ' }).where(eq(users.id, viewer))
    await db
      .update(users)
      .set({ name: 'あ'.repeat(300) })
      .where(eq(users.id, editor))
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    const c = await harness.connect(editor)
    const observer = await harness.connect(editor)
    a.awareness.setLocalState({ user: { name: 'owner@example.com' }, cursor: 1 })
    b.awareness.setLocalState({ cursor: 2 })
    c.awareness.setLocalState({ cursor: 3 })
    await harness.settle()
    const states = observer.awareness.getStates()
    expect(states.get(a.doc.clientID)).toEqual({ cursor: 1, user: { id: owner } })
    expect(states.get(b.doc.clientID)).toEqual({ cursor: 2, user: { id: viewer } })
    const long = states.get(c.doc.clientID) as { user: { name: string } }
    expect(Array.from(long.user.name)).toHaveLength(80)
    expect(new TextEncoder().encode(JSON.stringify(long)).byteLength).toBeLessThan(LIMITS.cursorStateBytes)
  })

  test('the 30-second recheck reads the name again; peers see the new name without the client resending', async () => {
    const { harness, db, owner, editor } = await setup()
    await db.update(users).set({ name: 'うめ' }).where(eq(users.id, owner))
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.awareness.setLocalState({ cursor: 5 })
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 5, user: { id: owner, name: 'うめ' } })
    await db.update(users).set({ name: '梅野' }).where(eq(users.id, owner))
    harness.control.now = NOW + 30_000
    b.text.insert(0, 'triggers the recheck')
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 5, user: { id: owner, name: '梅野' } })
    // 後からつないだ人にも、新しい名前で届く。
    const late = await harness.connect(editor)
    expect(late.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 5, user: { id: owner, name: '梅野' } })
  })
})

describe('fix 53: a cursor sent while the room restamps the name is not lost', () => {
  // 部屋が名前を出し直す（clock+1）のと、画面がカーソルを送る（同じ clock+1）のが行き違うと、y-protocols は
  // 「同じ clock」を捨てるので、部屋もほかの人も、画面の次の送信まで古い位置のままになっていた（直しの一覧の 53）。
  test('the cursor the client sent in flight reaches peers with the new name', async () => {
    const { harness, db, owner, editor } = await setup()
    await db.update(users).set({ name: 'うめ' }).where(eq(users.id, owner))
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.awareness.setLocalState({ cursor: 5 })
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 5, user: { id: owner, name: 'うめ' } })

    // 画面はカーソルを動かして送った（まだ部屋に届いていない）。
    a.awareness.setLocalState({ cursor: 9 })
    const inFlight = a.outbox.splice(0)
    expect(inFlight).toHaveLength(1)
    // その間に、30秒の聞き直しで部屋が新しい名前を出し直す（古い位置 5 のまま、clock+1）。
    await db.update(users).set({ name: '梅野' }).where(eq(users.id, owner))
    harness.control.now = NOW + 30_000
    b.text.insert(0, 'triggers the recheck')
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 5, user: { id: owner, name: '梅野' } })
    // 画面の送ったカーソルが、遅れて届く。
    a.outbox.push(...inFlight)
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 9, user: { id: owner, name: '梅野' } })
    // 後からつないだ人にも、新しい位置で届く（部屋の一覧も新しい）。
    const late = await harness.connect(editor)
    expect(late.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 9, user: { id: owner, name: '梅野' } })
    // その後の送信も、ふつうに届く（部屋の clock が先に進んでいても、捨てられない）。
    a.awareness.setLocalState({ cursor: 12 })
    await harness.settle()
    expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 12, user: { id: owner, name: '梅野' } })
    expect(late.awareness.getStates().get(a.doc.clientID)).toEqual({ cursor: 12, user: { id: owner, name: '梅野' } })
  })
})

// SPEC_open_abuse_v01 の TU-2（2章の3）: 運営が無効にした人（users.is_active = 0）の開いている部屋の接続は、30 秒の聞き直しで閉じる。
// 部屋は止めの表を読まない（今の is_active の効きに乗る）。聞き直しは、だれかのメッセージ（カーソルの更新を含む）で走る。
// y-protocols の画面は、動かなくても 15 秒ごとにカーソルの状態を送り直すので、閉じるのは無効にしてから 30〜45 秒の間。
describe('TU-2: a disabled person is dropped by the 30-second recheck', () => {
  test('before 30 s the socket stays; at 30 s the next message (even a cursor renewal) closes it with 4403', async () => {
    const { harness, db, editor, owner } = await setup()
    const a = await harness.connect(editor)
    const b = await harness.connect(owner)
    await db.update(users).set({ isActive: false, deactivatedAt: NOW + 1000 }).where(eq(users.id, editor))
    harness.control.now = NOW + 29_000
    a.awareness.setLocalState({ cursor: 1 })
    await harness.settle()
    expect(a.closeCode).toBeNull()
    harness.control.now = NOW + 30_000
    // 無効にされた本人の画面の、カーソルの送り直しだけで閉じる（ほかの人が書かなくても）。
    a.awareness.setLocalState({ cursor: 2 })
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(b.closeCode).toBeNull()
    expect((await harness.connectRaw(editor)).res.status).toBe(404)
    // 戻すと、またつなげる。
    await db.update(users).set({ isActive: true, deactivatedAt: null }).where(eq(users.id, editor))
    expect((await harness.connectRaw(editor)).res.status).not.toBe(404)
  })

  test('after 30 s, an edit by someone else is not delivered to the disabled person; their socket closes with 4403', async () => {
    const { harness, db, editor, owner } = await setup()
    const a = await harness.connect(editor)
    const b = await harness.connect(owner)
    await harness.settle()
    await db.update(users).set({ isActive: false, deactivatedAt: NOW + 1000 }).where(eq(users.id, editor))
    harness.control.now = NOW + 30_000
    const before = a.docMessages
    b.text.insert(0, 'secret after disable')
    await harness.settle()
    expect(a.docMessages).toBe(before)
    expect(a.text.toString()).not.toContain('secret after disable')
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(b.closeCode).toBeNull()
  })
})
