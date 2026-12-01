// T1-4b: 部屋の、障害への守り（SPEC 6.2、試作A の 6.4 と追記）。
// 保存の障害、立て直しの最中、当てられない更新、壊れた記録の知らせと修復、知らせのやり直し。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { CLOSE_CODES, DOC_RULES, DOC_TEXT_FIELD } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { artifacts, auditLog, notifications, roomOutbox, shares } from '../db/schema'
import { seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import type { Bindings } from '../types'
import { enqueueNotice, notifyRoom } from './notify'
import { retryRoomOutbox } from './outbox'
import type { RoomLogCheck } from './repair'
import type { RoomTuning } from './room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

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

async function setup(options: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: { ...CORE_FORM, ...options } })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, id: cast.doc, harness }
}

function makeDoc() {
  const doc = new Y.Doc()
  docs.push(doc)
  return doc
}

/**
 * 形は読めて、段1の中身の検査も通るが、当てると例外になる更新（本物の Yjs で確かめた）。
 * 隣（origin）が、送った人自身の「まだ無い時刻」を指す。Yjs は、同じ送り手の隣を「待つ」扱いにせず、探して失敗する。
 */
function unappliable(client: number, clock = 0): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock)
  encoding.writeUint8(e, 0x80 | 4) // 隣あり・文字
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock + 5)
  encoding.writeVarString(e, 'x')
  encoding.writeVarUint(e, 0)
  return encoding.toUint8Array(e)
}

const rows = (h: RoomHarness) => (h.state.storage.sql.exec('SELECT COUNT(*) AS n FROM y_log').one() as { n: number }).n

/** 画面の代わりが溜めたメッセージを、待たずに部屋へ渡す（`settle()` は、立て直しの `sync()` を待ってしまうため）。 */
async function deliver(h: RoomHarness, client: FakeClient): Promise<void> {
  while (client.outbox.length > 0) {
    const message = client.outbox.shift() as Uint8Array
    await h.room.webSocketMessage(client.ws as unknown as WebSocket, message)
  }
}

function held() {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  return { gate, release }
}

const internal = (h: RoomHarness, id: string, path: string, body: unknown) =>
  h.room.fetch(
    new Request(`http://room${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify(body),
    }),
  )

describe('unappliable updates (SPEC 6.2)', () => {
  test('an editor sending a readable but unappliable update loses only that connection; nothing is stored; others keep editing; three strikes block', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const a = await harness.connect(owner)
    const c = await harness.connect(viewer)
    a.text.insert(0, 'good')
    await harness.settle()
    for (let strike = 1; strike <= 3; strike++) {
      const before = { rows: rows(harness), rev: (await harness.room.look()).store.rev }
      const bad = await harness.connect(editor)
      bad.sendUpdate(unappliable(9_000 + strike))
      await harness.settle()
      // その接続だけが閉じる（4401: 手元の文書を捨てて取り直す）。
      expect(bad.closeCode).toBe(CLOSE_CODES.roleChanged)
      expect(bad.notices.at(-1)).toMatchObject({ type: 'bye', reason: 'invalid-update' })
      // 保存に行が残らない。改訂番号も進まない。部屋は立て直さない。
      expect(rows(harness)).toBe(before.rows)
      expect((await harness.room.look()).store.rev).toBe(before.rev)
      expect(harness.state.aborted).toBeNull()
      expect(harness.state.storage.syncs).toBe(0)
      // ほかの人は、つながったまま、編集を続けられる。
      expect(a.open && c.open).toBe(true)
      a.text.insert(a.text.length, String(strike))
      await harness.settle()
      expect(c.text.toString()).toBe(`good${'123'.slice(0, strike)}`)
    }
    // 3回続いたので、その人は10分つながせない。ほかの人は、つなげる。
    expect((await harness.connectRaw(editor)).res.status).toBe(429)
    expect((await harness.connect(viewer)).synced).toBe(true)
    harness.control.now = NOW + 10 * 60_000 + 1
    expect((await harness.connect(editor)).synced).toBe(true)
    harness.wake()
    expect(await harness.readText(owner)).toBe('good123')
  })

  test('an unappliable update that partly changes Yjs before throwing leaves the room document and other peers untouched', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const a = await harness.connect(owner)
    const c = await harness.connect(viewer)
    a.text.insert(0, 'good')
    await harness.settle()
    // 正しい挿入（!）と、当てられない構造を1つの更新にまとめる。Yjs は「!」を当ててから例外を投げる。
    const side = makeDoc()
    Y.applyUpdate(side, Y.encodeStateAsUpdate(a.doc))
    const valid: Uint8Array[] = []
    side.on('update', (u: Uint8Array) => valid.push(u))
    side.getText(DOC_TEXT_FIELD).insert(4, '!')
    const mixed = Y.mergeUpdates([valid[0], unappliable(7_777)])
    const probe = makeDoc()
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(a.doc))
    expect(() => Y.applyUpdate(probe, mixed)).toThrow()
    expect(probe.getText(DOC_TEXT_FIELD).toString()).toBe('good!') // 本物の Yjs は、途中まで当ててしまう

    const b = await harness.connect(editor)
    b.sendUpdate(mixed)
    await harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(harness.room.text()).toBe('good')
    expect(c.text.toString()).toBe('good')
    expect(harness.state.aborted).toBeNull()
    expect((await harness.room.look()).probing).toBe(false) // 汚れた写しは捨てた
    // 汚れた写しは捨てて作り直すので、次の正しい更新は、そのまま通る。
    a.text.insert(4, '?')
    await harness.settle()
    expect(c.text.toString()).toBe('good?')
    expect(harness.room.text()).toBe('good?')
  })

  test('the same holds when the unappliable update arrives as a reconnect diff (sync step 2)', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'base')
    await harness.settle()
    const before = rows(harness)
    const b = await harness.connect(editor)
    b.sendAsSyncStep2(unappliable(6_100))
    await harness.settle()
    expect(b.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(rows(harness)).toBe(before)
    expect(a.open).toBe(true)
    expect(harness.state.aborted).toBeNull()
  })

  test('a room-made update that cannot be applied is refused without storing it or restarting', async () => {
    const { harness, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'kept')
    await harness.settle()
    const before = rows(harness)
    expect(harness.room.roomUpdate(unappliable(5_555))).toEqual({
      ok: false,
      reason: 'malformed',
      detail: 'not-applicable',
    })
    expect(rows(harness)).toBe(before)
    expect(harness.state.aborted).toBeNull()
    expect(a.open).toBe(true)
  })

  test('a consecutive count resets after a successful write by the same person', async () => {
    const { harness, owner, editor } = await setup()
    await harness.connect(owner)
    for (let i = 0; i < 2; i++) {
      const bad = await harness.connect(editor)
      bad.sendUpdate(unappliable(8_000 + i))
      await harness.settle()
    }
    const good = await harness.connect(editor)
    good.text.insert(0, 'fine')
    await harness.settle()
    const bad = await harness.connect(editor)
    bad.sendUpdate(unappliable(8_100))
    await harness.settle()
    expect((await harness.connectRaw(editor)).res.status).toBe(101)
  })
})

describe('storage failures', () => {
  test('a failed log append closes only the sender with 4500; the probe copy is dropped; the same edit lands after reconnect', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    harness.state.storage.sql.failNext(/INSERT INTO y_log/)
    a.text.insert(4, ' unsaved')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(b.open).toBe(true)
    expect(b.text.toString()).toBe('base')
    expect((await harness.room.look()).probing).toBe(false)
    expect(rows(harness)).toBe(1)
    // 画面は、手元の編集を捨てずに、つなぎ直す（4500）。
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.toString()).toBe('base unsaved')
    harness.wake()
    expect(await harness.readText(owner)).toBe('base unsaved')
  })

  test('a failed storage sync during a restart still restarts; the unconfirmed edit is kept by the client and lands after reconnect', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'ok')
    await harness.settle()
    harness.state.storage.failSync = true
    harness.control.failAfterApply = 1 // 写しには当たり、本物で失敗する（起きないはずの場合）
    a.text.insert(2, '-lost')
    await harness.settle()
    // 直しG: 送った人には、閉じる知らせ（4401）が届いてから、部屋が落ちる（次のアラーム）。
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(harness.state.aborted).toBeNull()
    await harness.alarm()
    expect(harness.state.aborted).toContain('transaction could not be applied')
    expect(b.closeCode).toBe(1006)
    harness.wake()
    expect(await harness.readText(owner)).toBe('ok')
    // b は保存を確かめられていない編集を持ったまま、つなぎ直す。
    b.doc.getText(DOC_TEXT_FIELD).insert(2, '+kept')
    await harness.connect(editor, { doc: b.doc })
    expect(await harness.readText(owner)).toBe('ok+kept')
  })
})

describe('during a restart (追記 重3)', () => {
  test('messages, joins, notices and snapshot requests during a restart are refused; queued handlers do not resume; edits survive the restart', async () => {
    const { harness, db, id, owner, editor, viewer } = await setup()
    // b の役割には期限がある（アラームが、立て直しの最中に期限の来た接続を見に行かないことを確かめる）。
    await db
      .update(shares)
      .set({ expiresAt: NOW + 60_000 })
      .where(and(eq(shares.artifactId, id), eq(shares.subjectId, editor)))
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    const c = await harness.connect(viewer)
    a.text.insert(0, 'base')
    await harness.settle()
    const sync = held()
    harness.state.storage.syncGate = sync.gate
    harness.control.failAfterApply = 1
    a.text.insert(4, '#')
    await deliver(harness, a)
    expect(harness.state.storage.syncs).toBe(1)
    expect(harness.state.aborted).toBeNull() // まだ保存の確定を待っている

    // 立て直しの最中に、更新を送る: 保存しない・当てない・配らない。
    const rowsBefore = rows(harness)
    b.text.insert(0, 'during ')
    await deliver(harness, b)
    expect(rows(harness)).toBe(rowsBefore)
    expect(harness.room.text()).not.toContain('during')
    expect(c.text.toString()).toBe('base')
    // 新しい接続、知らせ、版の写しの頼み、アラームも受けない。
    expect((await harness.connectRaw(viewer)).res.status).toBe(503)
    expect((await internal(harness, id, ROOM_PATH.notice, { kind: 'access-changed' })).status).toBe(503)
    expect((await internal(harness, id, ROOM_PATH.snapshot, { reason: 'manual' })).status).toBe(503)
    const calls = harness.control.accessCalls.length
    harness.control.now = NOW + 120_000
    await harness.room.alarm()
    expect(harness.control.accessCalls.length).toBe(calls)

    sync.release()
    await Promise.all(harness.state.waited.splice(0))
    expect(harness.state.aborted).toBeNull() // 落とすのは、保存が確かになった後のアラーム（直しG）
    expect((await harness.connectRaw(viewer)).res.status).toBe(503)
    await harness.alarm()
    expect(harness.state.aborted).toContain('transaction could not be applied')
    expect(b.closeCode).toBe(1006) // 画面の決まりでは「そのほか」: 手元の編集を持ったまま、つなぎ直す
    harness.wake()
    harness.control.now = NOW
    await harness.connect(editor, { doc: b.doc })
    expect(await harness.readText(owner)).toBe('during base')
  })

  test('a snapshot request that was waiting for the room to load does not resume once a restart began', async () => {
    const { harness, id, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'base')
    await harness.settle()
    await harness.close(a)
    harness.wake()
    const init = held()
    harness.state.initGate = init.gate
    const snapshot = internal(harness, id, ROOM_PATH.snapshot, { reason: 'manual' })
    // 起動を待っている間に、立て直しが始まる（管理者の修復）。
    const { check } = (await (await harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    const sync = held()
    harness.state.storage.syncGate = sync.gate
    const repaired = await internal(harness, id, ROOM_PATH.repair, {
      mode: 'revert-to-snapshot',
      expectHash: check.hash,
      acceptLoss: true,
    })
    expect(repaired.status).toBe(200)
    harness.state.initGate = null
    init.release()
    const res = await snapshot
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'room_resetting' })
    sync.release()
    await Promise.all(harness.state.waited.splice(0))
  })

  test('a join and a message that were waiting for the access check do not resume once a restart began', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    const access = held()
    harness.control.accessGate = access.gate
    // 1. つなぐ途中（権限を聞いている）。
    const joining = harness.connectRaw(viewer)
    // 2. 確かめが古いので、b のメッセージは聞き直しを待つ。
    harness.control.now = NOW + 31_000
    b.text.insert(4, ' waited')
    const message = b.outbox.shift() as Uint8Array
    const waiting = harness.room.webSocketMessage(b.ws as unknown as WebSocket, message)
    // 3. その間に、部屋の立て直しが始まる（管理者の修復。最初からの記録を退避して、空の写しに戻す）。
    const check = (await (await harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    const sync = held()
    harness.state.storage.syncGate = sync.gate
    const repaired = harness.room.fetch(
      new Request(`http://room${ROOM_PATH.repair}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: harness.state.id.name ?? '' },
        body: JSON.stringify({ mode: 'revert-to-snapshot', expectHash: check.check.hash, acceptLoss: true }),
      }),
    )
    expect((await repaired).status).toBe(200)
    // 4. 権限の答えが返っても、待っていた処理は続かない。保存の確定（sync）も済む（本物の答えは、それを待つ）。
    access.release()
    harness.control.accessGate = null
    sync.release()
    expect((await joining).res.status).toBe(503)
    await waiting
    expect(harness.room.text()).toBe('base') // 立て直しの前の文書に、b の更新は当たっていない
    expect(a.ws.sent.some((f) => f instanceof Uint8Array && new TextDecoder().decode(f).includes('waited'))).toBe(false)
    await Promise.all(harness.state.waited.splice(0))
    await harness.alarm()
    expect(harness.state.aborted).not.toBeNull()
  })
})

describe('damaged log: report, freeze, check and repair (6.4-2, 追記 重2)', () => {
  /** 正しい記録「good」の後に、当てられない1行を足して、部屋を起こし直す。`limit` は、その後の文書の上限。 */
  async function damaged(limit?: number) {
    const options: Partial<RoomTuning> = {}
    const s = await setup(options)
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'good')
    await s.harness.settle()
    s.harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await s.harness.close(a)
    s.harness.wake()
    if (limit !== undefined) options.maxDocBytes = limit // 部屋の数字は、呼ぶたびに読み直される
    return s
  }

  test('a damaged log notifies each organization admin once, writes an audit row without content, and stops the log from growing', async () => {
    const s = await damaged()
    const b = await s.harness.connect(s.owner)
    expect(b.hello()).toMatchObject({ frozen: true, canEdit: false })
    const notes = await s.db.select().from(notifications).where(eq(notifications.type, 'room.damaged'))
    expect(notes.map((n) => n.recipientId).sort()).toEqual([s.admin, s.orgOwner].sort())
    expect(notes.every((n) => n.artifactId === s.id && n.snippet === null)).toBe(true)
    const audits = await s.db.select().from(auditLog).where(eq(auditLog.action, 'room.damaged'))
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ targetId: s.id, actorVia: 'system', detail: { skipped: 1, rows: 2 } })
    expect(JSON.stringify(audits[0])).not.toContain('good')
    // 編集を止めている間、記録は増えない（人の更新も、部屋が作る更新も）。
    const before = rows(s.harness)
    b.text.insert(0, 'more')
    await s.harness.settle()
    expect(b.rejections()[0]).toMatchObject({ reason: 'frozen' })
    const extra = makeDoc()
    const made: Uint8Array[] = []
    extra.on('update', (u: Uint8Array) => made.push(u))
    extra.getText(DOC_TEXT_FIELD).insert(0, 'agent')
    expect(s.harness.room.roomUpdate(made[0])).toEqual({ ok: false, reason: 'frozen' })
    expect(rows(s.harness)).toBe(before)
    // 起き直しても、同じ壊れ方は知らせ直さない。
    s.harness.wake()
    await s.harness.connect(s.owner)
    expect(await s.db.select().from(auditLog).where(eq(auditLog.action, 'room.damaged'))).toHaveLength(1)
  })

  test('a failed report is retried on the next load', async () => {
    const s = await damaged()
    s.harness.control.failReport = 1
    s.harness.wake()
    await s.harness.connect(s.owner)
    expect(await s.db.select().from(auditLog).where(eq(auditLog.action, 'room.damaged'))).toHaveLength(0)
    s.harness.wake()
    await s.harness.connect(s.owner)
    expect(await s.db.select().from(auditLog).where(eq(auditLog.action, 'room.damaged'))).toHaveLength(1)
  })

  test('check replays the log in a separate document without loading the room, ignores the size limit and returns counts and a hash only', async () => {
    const s = await damaged(8)
    const res = await s.harness.repair({ mode: 'check' })
    expect(res.status).toBe(200)
    const raw = await res.text()
    expect(raw).not.toContain('good')
    const body = JSON.parse(raw) as { check: RoomLogCheck }
    expect(body.check).toMatchObject({
      rows: 2,
      records: 2,
      bad: [{ rows: 1, bytes: 1, reason: 'apply' }],
      stranded: 0,
      lastSnapshotSeq: null,
    })
    expect(body.check.hash).toMatch(/^[0-9a-f]{64}$/)
    expect((await s.harness.room.look()).loaded).toBe(false)
  })

  test('quarantine needs the checked hash, moves the bad record to R2, rewrites the verified document and reopens editing', async () => {
    const s = await damaged(8)
    expect((await s.harness.repair({ mode: 'quarantine' })).status).toBe(409)
    expect((await s.harness.repair({ mode: 'quarantine', expectHash: '0'.repeat(64) })).status).toBe(409)
    expect(s.harness.control.quarantined).toHaveLength(0)
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    const res = await s.harness.repair({ mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, mode: 'quarantine', quarantined: 1, rows: 1 })
    expect(s.harness.control.quarantined).toEqual([
      {
        key: `room-quarantine/${s.id}/${NOW}-${check.bad[0].firstSeq}.bin`,
        bytes: 1,
        meta: expect.objectContaining({ kind: 'u', rows: '1' }),
      },
    ])
    await s.harness.alarm() // 部屋は、答えを返した後のアラームで落ち、保存から立て直す（直しG）
    expect(s.harness.state.aborted).not.toBeNull()
    s.harness.wake()
    const b = await s.harness.connect(s.owner)
    expect(b.hello()).toMatchObject({ frozen: false, canEdit: true })
    expect(b.text.toString()).toBe('good')
    expect(rows(s.harness)).toBe(1)
  })

  test('fix G: the repair answer reaches the admin before the room restarts; until then it takes no joins', async () => {
    const s = await damaged(8)
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    // 部屋が答えより先に落ちると、偽の実行環境でも、repair は例外になる（本物の workerd では 503 と監査の失敗）。
    const res = await s.harness.repair({ mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(200)
    expect(s.harness.state.aborted).toBeNull()
    expect((await s.harness.connectRaw(s.owner)).res.status).toBe(503)
    await s.harness.alarm()
    expect(s.harness.state.aborted).toContain('room reset')
    // 立て直しのアラームは、やり直させる（新しい実体が、期限と版の写しの予定をかけ直す）。
    expect(s.harness.state.abortRetriesAlarm).toBe(true)
    expect(s.harness.state.storage.alarm).not.toBeNull()
    s.harness.wake()
    await s.harness.alarm()
    const b = await s.harness.connect(s.owner)
    expect(b.hello()).toMatchObject({ frozen: false, canEdit: true })
    expect(b.text.toString()).toBe('good')
  })

  test('fix I: re-arming while the room prepares to drop stops after 30 s and drops the room then', async () => {
    const s = await damaged(8)
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    const sync = held()
    s.harness.state.storage.syncGate = sync.gate
    const res = await internal(s.harness, s.id, ROOM_PATH.repair, { mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(200)
    const started = s.harness.control.now ?? Date.now()
    s.harness.control.now = started
    s.harness.state.storage.alarm = null
    await s.harness.room.alarm() // 1回目: かけ直す
    expect(s.harness.state.aborted).toBeNull()
    s.harness.control.now = started + 29_000
    await s.harness.room.alarm() // 30秒の内: まだかけ直す
    expect(s.harness.state.aborted).toBeNull()
    s.harness.control.now = started + 30_001
    await s.harness.room.alarm() // 30秒を越えた: その場で落とす（やり直しは残す）
    expect(s.harness.state.aborted).toContain('room reset did not finish')
    expect(s.harness.state.abortRetriesAlarm).toBe(true)
    sync.release()
    await Promise.all(s.harness.state.waited.splice(0))
  })

  test('fix G: an alarm that rings while the repaired room waits to drop does not load the log', async () => {
    const s = await damaged(8)
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    const sync = held()
    s.harness.state.storage.syncGate = sync.gate
    const res = await internal(s.harness, s.id, ROOM_PATH.repair, { mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(200)
    // 保存の確定を待っている間に、前からのアラームが鳴る（鳴ったアラームは使い切られる）。読み込まず、
    // 少し後にかけ直す（使い切ったままだと、落とす用意が止まったときに部屋が 503 のまま残りうる）。
    s.harness.state.storage.alarm = null
    await s.harness.room.alarm()
    expect((await s.harness.room.look()).loaded).toBe(false)
    expect(s.harness.state.aborted).toBeNull()
    expect(s.harness.state.storage.alarm).not.toBeNull()
    sync.release()
    await Promise.all(s.harness.state.waited.splice(0))
    await s.harness.alarm()
    expect(s.harness.state.aborted).toContain('room reset')
  })

  test('an incomplete final chunk can be quarantined the same way', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'good')
    await s.harness.settle()
    s.harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 1, X'FF')")
    s.harness.wake()
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    expect(check.bad).toEqual([{ firstSeq: expect.any(Number), rows: 1, bytes: 1, reason: 'incomplete' }])
    expect((await s.harness.repair({ mode: 'quarantine', expectHash: check.hash })).status).toBe(200)
    s.harness.wake()
    expect(await s.harness.readText(s.owner)).toBe('good')
  })

  test('removing a bad record does not bring back the edits that depend on it: the loss is shown and needs consent', async () => {
    const s = await setup()
    // u1: A が書いた「abc」。u2: B が「c」の後ろに書いた「d」（u1 に頼る）。u1 だけを壊して入れる。
    const da = makeDoc()
    const u1: Uint8Array[] = []
    da.on('update', (u: Uint8Array) => u1.push(u))
    da.getText(DOC_TEXT_FIELD).insert(0, 'abc')
    const db = makeDoc()
    Y.applyUpdate(db, u1[0])
    const u2: Uint8Array[] = []
    db.on('update', (u: Uint8Array) => u2.push(u))
    db.getText(DOC_TEXT_FIELD).insert(3, 'd')
    await s.harness.room.look() // 部屋の表を作る
    s.harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    s.harness.state.storage.sql.exec(
      "INSERT INTO y_log (kind, more, data) VALUES ('u', 0, ?)",
      u2[0].buffer.slice(u2[0].byteOffset, u2[0].byteOffset + u2[0].byteLength),
    )
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    expect(check).toMatchObject({ records: 2, stranded: 1 })
    const refused = await s.harness.repair({ mode: 'quarantine', expectHash: check.hash })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: 'loss_requires_consent' })
    expect(rows(s.harness)).toBe(2)
    expect((await s.harness.repair({ mode: 'quarantine', expectHash: check.hash, acceptLoss: true })).status).toBe(200)
    s.harness.wake()
    expect(await s.harness.readText(s.owner)).toBe('')
  })

  test('revert-to-snapshot keeps the last good snapshot, moves every later record to R2 and needs consent for the loss', async () => {
    const s = await setup({ compactAfterUpdates: 2 })
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'A')
    a.text.insert(1, 'B') // 2行で、まとめて写し1つになる
    await s.harness.settle()
    a.text.insert(2, 'C')
    await s.harness.settle()
    s.harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    s.harness.wake()
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    expect(check).toMatchObject({ records: 3, afterSnapshot: 2, lastSnapshotSeq: expect.any(Number) })
    expect((await s.harness.repair({ mode: 'revert-to-snapshot', expectHash: check.hash })).status).toBe(409)
    const res = await s.harness.repair({ mode: 'revert-to-snapshot', expectHash: check.hash, acceptLoss: true })
    expect(await res.json()).toMatchObject({ ok: true, quarantined: 2 })
    expect(s.harness.control.quarantined).toHaveLength(2)
    await s.harness.alarm()
    s.harness.wake()
    expect(await s.harness.readText(s.owner)).toBe('AB')
  })

  test('a write that lands while the check is hashing makes the repair refuse instead of overwriting it', async () => {
    const { harness, owner } = await setup()
    const a = await harness.connect(owner)
    a.text.insert(0, 'one')
    await harness.settle()
    const { check } = (await (await harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    // 点検が記録を読んだ後、ハッシュを作っている間に、書き込みが届く（ハッシュの関数に割り込む）。
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const spy = mock(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      spy.mockImplementation(digest)
      a.text.insert(3, ' two')
      await deliver(harness, a)
      return digest(algorithm, data)
    })
    crypto.subtle.digest = spy as typeof crypto.subtle.digest
    let res: Response
    try {
      res = await harness.room.fetch(
        new Request(`http://room${ROOM_PATH.repair}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: harness.state.id.name ?? '' },
          body: JSON.stringify({ mode: 'revert-to-snapshot', expectHash: check.hash, acceptLoss: true }),
        }),
      )
    } finally {
      crypto.subtle.digest = digest
    }
    expect(spy).toHaveBeenCalled()
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'hash_mismatch' })
    expect(harness.state.aborted).toBeNull()
    expect(harness.room.text()).toBe('one two')
    expect(harness.control.quarantined).toHaveLength(0)
  })

  test('a failed move to R2 changes nothing', async () => {
    const s = await damaged()
    const { check } = (await (await s.harness.repair({ mode: 'check' })).json()) as { check: RoomLogCheck }
    s.harness.control.failQuarantine = true
    const res = await s.harness.repair({ mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'quarantine_failed' })
    expect(rows(s.harness)).toBe(2)
  })
})

describe('notices: retry, outbox and trash (6.4-4, 追記 中2)', () => {
  function roomBinding(h: RoomHarness, script: (number | 'throw' | 'room')[]) {
    const statuses: (number | 'throw')[] = []
    const env = {
      ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (r: Request) => {
            const step = script.shift() ?? 'room'
            if (step === 'throw') {
              statuses.push('throw')
              throw new Error('room unreachable')
            }
            if (typeof step === 'number') {
              statuses.push(step)
              return new Response('{}', { status: step })
            }
            const res = await h.room.fetch(r)
            statuses.push(res.status)
            return res
          },
        }),
      },
    } as unknown as Pick<Bindings, 'ROOM' | 'DB'>
    return { env, statuses }
  }

  test('moving to the trash: the first notice gets 503, the retry succeeds and the old connection stops', async () => {
    const { harness, db, id, owner, editor } = await setup()
    const a = await harness.connect(editor)
    await db.update(artifacts).set({ deletedAt: NOW, deletedBy: owner }).where(eq(artifacts.id, id))
    harness.control.failAccess = 1 // 部屋が D1 に聞けず、503 を返す
    const { env, statuses } = roomBinding(harness, ['room', 'room'])
    expect(await notifyRoom(env, id, { kind: 'trashed' }, { db, now: NOW })).toEqual({ delivered: true, status: 200 })
    expect(statuses).toEqual([503, 200])
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect((await harness.connectRaw(editor)).res.status).toBe(404)
    expect(await db.select().from(roomOutbox)).toHaveLength(0)
  })

  test('three failures queue the notice once; the scheduled retry delivers it and stops the revoked connection', async () => {
    const { harness, db, id, owner, editor } = await setup()
    const a = await harness.connect(editor)
    await db.update(artifacts).set({ deletedAt: NOW, deletedBy: owner }).where(eq(artifacts.id, id))
    const { env, statuses } = roomBinding(harness, [503, 'throw', 503, 503, 503, 503])
    expect(await notifyRoom(env, id, { kind: 'trashed' }, { db, now: NOW })).toEqual({
      delivered: false,
      status: 503,
      queued: true,
    })
    // 同じ文書・同じ種類の2回目は、1行にまとめる。
    expect(await notifyRoom(env, id, { kind: 'trashed' }, { db, now: NOW + 1 })).toMatchObject({ queued: true })
    const queued = await db.select().from(roomOutbox)
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ kind: 'trashed', attempts: 3, lastError: 'status-503' })
    expect(JSON.stringify(queued[0])).not.toContain('Bearer')
    expect(a.open).toBe(true)
    // 時刻前は送らない。
    expect(await retryRoomOutbox(env, { db, now: NOW })).toEqual({ delivered: 0, retried: 0, dropped: 0 })
    expect(statuses).toHaveLength(6)
    expect(await retryRoomOutbox(env, { db, now: NOW + 61_001 })).toEqual({ delivered: 1, retried: 0, dropped: 0 })
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(await db.select().from(roomOutbox)).toHaveLength(0)
  })

  test('the scheduled retry backs off on failure, drops a refused notice and gives up after the limit', async () => {
    const { harness, db, id } = await setup()
    const { env } = roomBinding(harness, [503, 503, 503, 503, 400])
    await notifyRoom(env, id, { kind: 'access-changed' }, { db, now: NOW })
    expect(await retryRoomOutbox(env, { db, now: NOW + 61_000 })).toEqual({ delivered: 0, retried: 1, dropped: 0 })
    const [row] = await db.select().from(roomOutbox)
    expect(row).toMatchObject({ attempts: 4, nextAttemptAt: NOW + 61_000 + 8 * 60_000 })
    expect(await retryRoomOutbox(env, { db, now: NOW + 3_600_000 })).toEqual({ delivered: 0, retried: 0, dropped: 1 })
    // 回数の上限
    const always = roomBinding(harness, Array(40).fill(503)).env
    await notifyRoom(always, id, { kind: 'restored' }, { db, now: NOW })
    await db.update(roomOutbox).set({ attempts: 19 }).where(eq(roomOutbox.kind, 'restored'))
    expect(await retryRoomOutbox(always, { db, now: NOW + 10_000_000 })).toEqual({
      delivered: 0,
      retried: 0,
      dropped: 1,
    })
    expect(await db.select().from(roomOutbox)).toHaveLength(0)
  })

  test('a notice merged into the row while it is being resent is kept for the next run', async () => {
    const { harness, db, id } = await setup()
    const { env } = roomBinding(harness, [503, 503, 503])
    await notifyRoom(env, id, { kind: 'access-changed' }, { db, now: NOW })
    const merging = {
      ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async () => {
            // 送っている間に、同じ種類の新しい知らせが届いて、同じ行にまとめられる。
            await enqueueNotice(merging, id, { kind: 'access-changed' }, 503, { db, now: NOW + 70_000 })
            return new Response('{}', { status: 200 })
          },
        }),
      },
    } as unknown as Pick<Bindings, 'ROOM' | 'DB'>
    expect(await retryRoomOutbox(merging, { db, now: NOW + 61_000 })).toMatchObject({ delivered: 1 })
    expect(await db.select().from(roomOutbox)).toHaveLength(1)
  })

  test('a queued title keeps the newest metadata revision', async () => {
    const { harness, db, id, viewer } = await setup()
    const c = await harness.connect(viewer)
    const { env } = roomBinding(harness, Array(6).fill(503))
    await notifyRoom(env, id, { kind: 'title-changed', title: 'new', metaRev: 7 }, { db, now: NOW })
    await notifyRoom(env, id, { kind: 'title-changed', title: 'old', metaRev: 6 }, { db, now: NOW })
    const rowsNow = await db
      .select()
      .from(roomOutbox)
      .where(and(eq(roomOutbox.artifactId, id)))
    expect(rowsNow).toHaveLength(1)
    expect(rowsNow[0].payload).toEqual({ title: 'new', metaRev: 7 })
    expect(await retryRoomOutbox(env, { db, now: NOW + 3_600_000 })).toMatchObject({ delivered: 1 })
    expect(c.notices.at(-1)).toEqual({ type: 'title', title: 'new', metaRev: 7 })
  })
})

describe('permanent deletion erases the room storage (T1-5a review)', () => {
  async function filled() {
    const s = await setup()
    // 期限つきの共有で、アラームがかかった部屋にする。
    await s.db
      .update(shares)
      .set({ expiresAt: NOW + 60_000 })
      .where(and(eq(shares.artifactId, s.id), eq(shares.subjectId, s.editor)))
    const a = await s.harness.connect(s.owner)
    const b = await s.harness.connect(s.editor)
    a.text.insert(0, 'to be erased')
    await s.harness.settle()
    expect(s.harness.state.storage.alarm).not.toBeNull()
    return { ...s, a, b }
  }
  const tables = (h: RoomHarness) =>
    (
      h.state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'") as {
        toArray(): { name: string }[]
      }
    )
      .toArray()
      .map((r) => r.name)

  test('a purge notice closes every connection, erases the stored log, tickets, values and alarm, and a woken room has none of the old content', async () => {
    const s = await filled()
    const res = await s.harness.notify({ kind: 'purged' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, purged: true })
    expect(s.a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(s.b.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(s.harness.state.storage.deletes).toBe(1)
    expect(tables(s.harness)).toEqual([])
    // 直しG: 答えと閉じる知らせを出した後に落とす。残るのは、落とすためのアラームだけ。鳴ると落ち、やり直さない。
    expect(s.harness.state.aborted).toBeNull()
    expect(s.harness.state.storage.alarm).not.toBeNull()
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBe('room purged')
    expect(s.harness.state.abortRetriesAlarm).toBe(false)
    expect(s.harness.state.storage.alarm).toBeNull()
    expect(tables(s.harness)).toEqual([])
    // 起こし直しても、前の中身は無い（読み込めるように、D1 の行だけを戻して確かめる）。
    s.harness.wake()
    expect((await s.harness.room.look()).store).toMatchObject({ rows: 0, rev: 0 })
    await s.db.update(artifacts).set({ deletedAt: null }).where(eq(artifacts.id, s.id))
    const again = await s.harness.connect(s.owner)
    expect(again.text.toString()).toBe('')
  })

  test('joins, messages and notices during the erase are refused, and a join after it is refused', async () => {
    const s = await filled()
    const gate = held()
    s.harness.state.storage.deleteGate = gate.gate
    const erasing = internal(s.harness, s.id, ROOM_PATH.notice, { kind: 'purged' })
    await Promise.resolve()
    expect(s.a.closeCode).toBe(CLOSE_CODES.forbidden) // 消し始める前に閉じる
    expect((await s.harness.connectRaw(s.viewer)).res.status).toBe(503)
    expect((await internal(s.harness, s.id, ROOM_PATH.notice, { kind: 'access-changed' })).status).toBe(503)
    const before = rows(s.harness)
    await s.harness.room.webSocketMessage(s.b.ws as unknown as WebSocket, new Uint8Array([0, 2, 0]))
    expect(rows(s.harness)).toBe(before)
    gate.release()
    expect((await erasing).status).toBe(200)
    await Promise.all(s.harness.state.waited.splice(0))
    // 消した後: 部屋は落ちている。次の部屋は空で、D1 の行も消えた（完全削除の流れ）ので、つなげない。
    await s.db.delete(artifacts).where(eq(artifacts.id, s.id))
    s.harness.wake()
    expect((await s.harness.connectRaw(s.owner)).res.status).toBe(404)
    expect((await s.harness.room.look()).store).toMatchObject({ rows: 0, rev: 0 })
  })

  test('a failed erase answers 503 so the caller retries, and still drops the room from memory', async () => {
    const s = await filled()
    s.harness.state.storage.failDelete = true
    const res = await s.harness.notify({ kind: 'purged' })
    expect(res.status).toBe(503)
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBe('room purge failed')
    s.harness.wake()
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    expect(tables(s.harness)).toEqual([])
  })

  test('fix G: the purge answer and the 4403 closes reach their receivers before the room drops; until then it takes nothing', async () => {
    const s = await filled()
    // 部屋が答えより先に落ちると、偽の実行環境でも、notify は例外になり、閉じ方は 1006 になる（本物の workerd と同じ）。
    const res = await s.harness.notify({ kind: 'purged' })
    expect(await res.json()).toEqual({ ok: true, purged: true })
    for (const client of [s.a, s.b]) {
      expect(client.closeCode).toBe(CLOSE_CODES.forbidden)
      expect(client.notices.at(-1)).toMatchObject({ type: 'bye', reason: 'revoked', code: CLOSE_CODES.forbidden })
    }
    // 落ちるまでの間: 新しい接続、知らせ、版の写しの頼み、修復を受けない。保存は空のまま。
    expect(s.harness.state.aborted).toBeNull()
    expect((await s.harness.connectRaw(s.owner)).res.status).toBe(503)
    expect((await s.harness.notify({ kind: 'access-changed' })).status).toBe(503)
    expect((await internal(s.harness, s.id, ROOM_PATH.snapshot, { reason: 'manual' })).status).toBe(503)
    expect((await s.harness.repair({ mode: 'check' })).status).toBe(503)
    expect(tables(s.harness)).toEqual([])
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBe('room purged')
    expect(tables(s.harness)).toEqual([])
  })

  // TF-10: 落とすアラームは、答えが出た後の時刻（DROP_AFTER_REPLY_MS 後）にかかる。その間に、前から走っていた権限の
  // 聞き直しが終わっても、アラームを消したり替えたりしない（消すと、部屋は落ちずに 503 のまま残る）。表も作らない。
  test('TF-10: a recheck that ends while the erased room waits to drop keeps the drop alarm, and the room still drops', async () => {
    const s = await filled()
    const access = held()
    s.harness.control.accessGate = access.gate
    const calls = s.harness.control.accessCalls.length
    const recheck = s.harness.notify({ kind: 'access-changed' })
    while (s.harness.control.accessCalls.length === calls) await Bun.sleep(1)
    // 権限を聞いている途中で、完全に消す。
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    const dropAt = s.harness.state.storage.alarm
    expect(dropAt).not.toBeNull()
    access.release()
    s.harness.control.accessGate = null
    await recheck.catch(() => undefined)
    await s.harness.settle()
    expect(s.harness.state.storage.alarm).toBe(dropAt)
    expect(tables(s.harness)).toEqual([])
    expect(s.harness.state.aborted).toBeNull()
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBe('room purged')
    expect(tables(s.harness)).toEqual([])
  })

  // TF-10: 落とすアラームより早く鳴ったアラーム（ほかの用のかけ直しなど）では、落とさず、落とす時刻にかけ直す。
  test('TF-10: an alarm that rings before the drop time re-arms for it instead of dropping early', async () => {
    const s = await filled()
    s.harness.control.now = NOW
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    const dropAt = s.harness.state.storage.alarm as number
    expect(dropAt).toBeGreaterThan(NOW) // 答えが出た後の時刻（room.ts の DROP_AFTER_REPLY_MS）
    // 早いアラームのまね: かけた時刻を今にして鳴らす。
    s.harness.state.storage.alarm = NOW
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBeNull()
    expect(s.harness.state.storage.alarm).toBe(dropAt)
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBe('room purged')
  })

  test('fix G: an alarm that reaches a new instance of an erased room does nothing and creates no tables', async () => {
    const s = await filled()
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    s.harness.wake() // 落とすアラームが鳴る前に、実体が入れ替わった
    const queries = s.harness.control.accessCalls.length
    await s.harness.alarm()
    expect(tables(s.harness)).toEqual([])
    expect(s.harness.control.accessCalls.length).toBe(queries)
  })

  test('fix 19: a join after the erase asks for access before loading, so the erased room gets no empty tables', async () => {
    const s = await filled()
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    await s.db.delete(artifacts).where(eq(artifacts.id, s.id))
    s.harness.wake()
    expect((await s.harness.connectRaw(s.owner)).res.status).toBe(404)
    expect(tables(s.harness)).toEqual([])
    // 権限を聞けないときも、読み込まない（503）。
    s.harness.control.failAccess = 1
    expect((await s.harness.connectRaw(s.owner)).res.status).toBe(503)
    expect(tables(s.harness)).toEqual([])
  })

  test('fix 19: an access notice that arrives while the room loads makes the join ask again', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner)
    a.text.insert(0, 'loaded later')
    await s.harness.settle()
    await s.harness.close(a)
    s.harness.wake()
    // 読み込みの間に、編集者の共有が取り消され、知らせが届く。
    const room = s.harness.room as unknown as { __unsafe_ensureInitialized(): Promise<void> }
    const load = room.__unsafe_ensureInitialized.bind(room)
    room.__unsafe_ensureInitialized = async () => {
      await s.db
        .update(shares)
        .set({ revokedAt: NOW - 1 })
        .where(and(eq(shares.artifactId, s.id), eq(shares.subjectId, s.editor)))
      expect((await s.harness.notify({ kind: 'access-changed' })).status).toBe(200)
      return load()
    }
    expect((await s.harness.connectRaw(s.editor)).res.status).toBe(404)
  })

  test('the permanent-deletion path sends the purge notice', async () => {
    const { PURGE_NOTICE } = await import('../lib/trash')
    expect(PURGE_NOTICE).toEqual({ kind: 'purged' })
  })
})
