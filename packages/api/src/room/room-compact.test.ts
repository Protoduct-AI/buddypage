// TC-2: 「軽くする」（世代替え）の部屋の側（SPEC v07 6.5 と TS-2c の判定、v06 R14、v08 5章の TC-2）。
// 部屋は偽の実行環境（room/testing.ts）、D1 は bun:sqlite、R2 は偽物。画面の当て直しは packages/web の rebase のテスト。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { boardKv, readElements, type BoardElement } from '@app/board'
import { addSheet, cellsKv, readA1Book, readBookView, setFormats, setInput } from '@app/sheet'
import { addSlide, deleteSlide, readSlides, readSlotNodes, setSlotNodes } from '@app/slides'
import { CLOSE_CODES, type RoomMessage } from '@app/shared'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { el } from '../test/board'
import { makeDb, makeR2 } from '../test/harness'
import { KV_COMPACT_WAKE, KV_GENERATION } from './compact'
import type { RoomTuning } from './room'
import { type SnapshotBucket, type SnapshotResult, snapshotIo } from './snapshot'
import { countStructs } from './structs'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

type Kind = 'board' | 'sheet' | 'slides'

async function setup(kind: Kind, tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const)
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  cleanups.push(() => {
    for (const c of harness.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  })
  const connect = (user: string, o: { generation?: number; client?: number; doc?: Y.Doc } = {}) =>
    harness.connect(user, {
      kind,
      ...(o.doc ? { doc: o.doc } : {}),
      headers: {
        ...(o.generation !== undefined ? { [ROOM_HEADER.generation]: String(o.generation) } : {}),
        ...(o.client !== undefined ? { [ROOM_HEADER.clientId]: String(o.client) } : {}),
      },
    })
  const call = async (path: string, init: { method: string; user?: string; body?: unknown }) => {
    const res = await harness.state.event(
      () =>
        harness.room.fetch(
          new Request(`http://room${path}`, {
            method: init.method,
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: id,
              ...(init.user ? { [ROOM_HEADER.user]: init.user, [ROOM_HEADER.kind]: kind } : {}),
            },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          }),
        ),
      { reply: true },
    )
    const body = (await res.json()) as Record<string, unknown>
    await harness.settle()
    return { status: res.status, body }
  }
  const compact = (user: string = cast.editor) => call(ROOM_PATH.compact, { method: 'POST', user })
  /** 落とすアラームを鳴らして、新しい実体で開き直す（本物は、落ちた後の次の要求で、保存から開き直す）。 */
  const reopen = async () => {
    await Promise.all(harness.state.waited.splice(0))
    await harness.alarm()
    expect(harness.state.aborted).not.toBeNull()
    harness.wake()
  }
  const agentEdit = (body: Record<string, unknown>) =>
    call(ROOM_PATH.edit, {
      method: 'POST',
      user: cast.editor,
      body: {
        ...body,
        actor: actorOf({ via: 'api_key', userId: cast.editor, credentialId: 'k', scopes: [] } as never),
      },
    })
  const read = () => call(ROOM_PATH.read, { method: 'GET', user: cast.owner })
  const snapshot = (body: unknown) =>
    call(ROOM_PATH.snapshot, { method: 'POST', body }) as Promise<{ status: number; body: SnapshotResult }>
  return { ...cast, db, id, r2, harness, connect, compact, reopen, agentEdit, read, snapshot }
}

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const byeOf = (c: FakeClient) =>
  (c.notices.find((n) => n.type === 'bye') as Extract<RoomMessage, { type: 'bye' }> | undefined)?.code ?? c.closeCode
const generationOf = (c: FakeClient) =>
  c.notices.filter((n): n is Extract<RoomMessage, { type: 'generation' }> => n.type === 'generation')

/** 2人が、同じセルを代わる代わる書く（構造が書いた回数だけ増える、いちばん悪い場面。v07 6.2 の1）。 */
async function churnSheet(h: RoomHarness, a: FakeClient, b: FakeClient, sheet: string, n: number) {
  for (let i = 0; i < n; i++) {
    setInput(i % 2 === 0 ? a.doc : b.doc, sheet, i % 3, 0, `v${i}`)
    await h.settle()
  }
}

function note(id: string, x: number, text = ''): BoardElement {
  return el(id, { x, ...(text ? { link: null } : {}) })
}

async function churnBoard(h: RoomHarness, a: FakeClient, b: FakeClient, id: string, n: number) {
  for (let i = 0; i < n; i++) {
    const c = i % 2 === 0 ? a : b
    const cur = boardKv(c.doc).get(id) as BoardElement
    boardKv(c.doc).set(id, { ...cur, x: cur.x + 1, version: (Number(cur.version) || 0) + 1 })
    await h.settle()
  }
}

describe('compacting a sheet (TS-2c)', () => {
  async function grown() {
    const s = await setup('sheet')
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    const sheet = addSheet(a.doc, 'S', 10, 4)
    await s.harness.settle()
    setInput(a.doc, sheet, 5, 1, '=A1&"!"')
    setFormats(a.doc, sheet, [{ row: 0, col: 0, numFmt: { kind: 'percent', decimals: 0 } }])
    await s.harness.settle()
    await churnSheet(s.harness, a, b, sheet, 600)
    // カーソルを出す（部屋が、接続のクライアント番号を知る。入れ替えの知らせに「どこまで受け取っていたか」が入る）。
    a.awareness.setLocalState({ cursor: null })
    b.awareness.setLocalState({ cursor: null })
    await s.harness.settle()
    return { ...s, a, b, sheet }
  }

  test('an editor compacts: a version is taken first, the generation goes up, the structs drop to about the content, and connected screens are told where the room stood and closed with 4409', async () => {
    const s = await grown()
    const before = countStructs(s.harness.room.document)
    const book = readA1Book(s.harness.room.document)
    const rev = (await s.harness.room.look()).store.rev
    const res = await s.compact()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, generation: 1, rev })
    expect(res.body.structsBefore).toBe(before)
    expect(res.body.structsAfter as number).toBeLessThan(before / 10)
    expect(typeof res.body.versionNo).toBe('number')
    for (const c of [s.a, s.b]) {
      expect(c.closeCode).toBe(CLOSE_CODES.generation)
      const g = generationOf(c)
      expect(g).toHaveLength(1)
      expect(g[0]).toMatchObject({ generation: 1, client: c.doc.clientID })
      expect(g[0]!.received).toBe(Y.decodeStateVector(Y.encodeStateVector(c.doc)).get(c.doc.clientID) ?? 0)
    }
    await s.reopen()
    // 新しい世代を名乗る画面: 同じ中身。構造は、今の中身の数の近く。
    const c = await s.connect(s.owner, { generation: 1 })
    expect(c.hello()).toMatchObject({ generation: 1, canEdit: true })
    expect(readA1Book(c.doc)).toEqual(book)
    const after = countStructs(s.harness.room.document)
    expect(after).toBe(res.body.structsAfter as number)
    // 改訂番号は持ち越す（中身は同じ）。
    expect((await s.harness.room.look()).store.rev).toBe(rev)
    expect(s.harness.state.storage.sql.exec("SELECT COUNT(*) AS n FROM y_log WHERE kind = 'u'").one().n).toBe(0)
  })

  test('TS-8: the read hint kept in the room’s memory does not outlive the swap (the revision carries over, the hint does not)', async () => {
    const s = await grown()
    const call = async (path: string, body?: unknown) => {
      const res = await s.harness.state.event(
        () =>
          s.harness.room.fetch(
            new Request(`http://room${path}`, {
              method: body === undefined ? 'GET' : 'POST',
              headers: {
                'content-type': 'application/json',
                [ROOM_HEADER.name]: s.id,
                [ROOM_HEADER.kind]: 'sheet',
                ...(body === undefined ? { [ROOM_HEADER.user]: s.owner } : {}),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          ),
        { reply: true },
      )
      return (await res.json()) as Record<string, unknown> & { readHints?: unknown[]; rev?: number }
    }
    const before = await s.read()
    const book = before.body.book as { sheets: { cells: { row: number; col: number; id: string; mark?: string }[] }[] }
    const cell = book.sheets[0]?.cells.find((c) => c.row === 5 && c.col === 1)
    const hint = { cell: cell?.id, mark: cell?.mark }
    expect(await call(ROOM_PATH.sheetReadHints, { rev: before.body.rev, marks: [hint] })).toMatchObject({ kept: 1 })
    expect((await call(ROOM_PATH.read)).readHints).toEqual([hint])
    expect((await s.compact()).status).toBe(200)
    // 入れ替えの後、部屋は開き直すまで読む口を断る（世代替えの決まり）。開き直した後も、控えは残らない。
    await s.reopen()
    const after = await call(ROOM_PATH.read)
    expect(after.rev).toBe(before.body.rev)
    expect(after.readHints).toEqual([])
  })

  test('old-generation screens are refused before any sync; a fresh (empty) screen and the current generation connect; an old bundle is asked to reload', async () => {
    const s = await grown()
    await s.compact()
    await s.reopen()
    // 古い世代: 部屋の中身は送られず、手元の差分も受けない。どこまで受け取っていたかは、1つ前の世代なら答える。
    const oldDoc = new Y.Doc()
    Y.applyUpdate(oldDoc, Y.encodeStateAsUpdate(s.a.doc))
    oldDoc.clientID = s.a.doc.clientID
    setInput(oldDoc, s.sheet, 9, 3, 'late')
    const oldState = Y.encodeStateAsUpdate(oldDoc)
    const old = await s.connect(s.owner, { generation: 0, client: oldDoc.clientID, doc: oldDoc })
    expect(byeOf(old)).toBe(CLOSE_CODES.generation)
    expect(generationOf(old)[0]).toMatchObject({ generation: 1, client: oldDoc.clientID })
    expect(generationOf(old)[0]!.received).toBe(Y.decodeStateVector(Y.encodeStateVector(s.a.doc)).get(oldDoc.clientID))
    expect(old.hello()).toBeUndefined()
    expect(Y.encodeStateAsUpdate(old.doc)).toEqual(oldState)
    expect(readA1Book(s.harness.room.document).sheets[0]!.cells.some((c) => c.input === "'late")).toBe(false)
    // 2つ前の世代（や、知らない番号）は、受け取りの時刻を答えない。
    // ほかの人の番号・持ち主の無い番号を名乗っても、受け取りの時刻は答えない。
    const others = await s.connect(s.editor, { generation: 0, client: oldDoc.clientID })
    expect(generationOf(others)[0]).toEqual({ type: 'generation', generation: 1 })
    const older = await s.connect(s.owner, { generation: 0, client: 12345 })
    expect(generationOf(older)[0]).toEqual({ type: 'generation', generation: 1 })
    const twoBack = await s.connect(s.owner, { generation: 5, client: 12345 })
    expect(generationOf(twoBack)[0]).toEqual({ type: 'generation', generation: 1 })
    // 手元が空の画面と、今の世代の画面はつながる。
    const fresh = await s.connect(s.editor, { generation: -1 })
    expect(fresh.hello()).toMatchObject({ generation: 1, canEdit: true })
    // 世代を名乗らない前の版の画面: 決まりの版が違う hello（読み込み直し）で閉じる。
    const legacy = await s.connect(s.editor)
    expect(legacy.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    expect(byeOf(legacy)).toBe(CLOSE_CODES.generation)
  })

  test('numbers per cell and idempotency marks carry over: the same key is not written twice, and a write based on an old number is still refused', async () => {
    const s = await grown()
    const r0 = (await s.read()).body as { version?: number; rev: number }
    const base = r0.rev
    const first = await s.agentEdit({
      base_version: base,
      ops: [{ op: 'set_cells', range: 'C8', values: [['agent']] }],
      idem: { mark: '1'.padStart(64, '0'), hash: 'a'.repeat(64) },
    })
    expect([first.status, first.body]).toEqual([200, expect.anything()])
    // 人が A1 を書き換える（エージェントは、その前の番号を持っている）。
    setInput(s.a.doc, s.sheet, 0, 0, 'person')
    await s.harness.settle()
    expect((await s.compact()).status).toBe(200)
    await s.reopen()
    const again = await s.agentEdit({
      base_version: base,
      ops: [{ op: 'set_cells', range: 'C8', values: [['agent']] }],
      idem: { mark: '1'.padStart(64, '0'), hash: 'a'.repeat(64) },
    })
    expect(again.body).toMatchObject({ replayed: true })
    await s.read()
    const cells = readA1Book(s.harness.room.document).sheets[0]!.cells.filter((c) => c.input === "'agent")
    expect(cells).toHaveLength(1)
    const stale = await s.agentEdit({
      base_version: base,
      ops: [{ op: 'set_cells', range: 'A1', values: [['overwrite']] }],
    })
    expect(stale.status).toBe(409)
    expect(readA1Book(s.harness.room.document).sheets[0]!.cells.find((c) => c.input === "'person")).toBeTruthy()
  })

  test('the version before compacting can be restored afterwards', async () => {
    const s = await grown()
    const before = readA1Book(s.harness.room.document)
    const res = await s.compact()
    await s.reopen()
    const c = await s.connect(s.owner, { generation: 1 })
    setInput(c.doc, s.sheet, 0, 0, 'after compaction')
    await s.harness.settle()
    expect(readA1Book(s.harness.room.document)).not.toEqual(before)
    const restored = await s.snapshot({
      trigger: 'restore',
      actor: actorOf(session(s.owner)),
      restoredFrom: res.body.versionNo,
    })
    expect(restored.body.ok).toBe(true)
    expect(readA1Book(s.harness.room.document)).toEqual(before)
    expect(readA1Book(c.doc)).toEqual(before)
  })

  test('a write that arrives after the swap was decided is not saved (the screen re-applies it in the new generation)', async () => {
    const s = await grown()
    // b の書き込みを、入れ替えの後に届くようにする（送る前に入れ替える）。
    setInput(s.b.doc, s.sheet, 8, 0, 'in flight')
    const pending = s.b.outbox.splice(0)
    await s.compact()
    for (const m of pending) s.b.outbox.push(m)
    await s.harness.settle()
    await s.reopen()
    await s.read()
    expect(readA1Book(s.harness.room.document).sheets[0]!.cells.some((c) => c.input === "'in flight")).toBe(false)
    // b の受け取りの時刻は、その書き込みより前（画面は、これより後を当て直す）。
    const g = generationOf(s.b)[0]!
    expect(g.received).toBeLessThan(Y.decodeStateVector(Y.encodeStateVector(s.b.doc)).get(s.b.doc.clientID)!)
  })
})

describe('pending updates (SPEC v08 2f F7)', () => {
  test('an update the room holds because an earlier one is missing is not carried into the new generation', async () => {
    const s = await setup('board')
    const a = await s.connect(s.owner)
    boardKv(a.doc).set('el_000a', note('el_000a', 0))
    await s.harness.settle()
    // 画面の外で、続きの2つを書き、後ろの1つだけを送る（前の分を待つ「当たらない待ち」になる）。
    const side = new Y.Doc()
    Y.applyUpdate(side, Y.encodeStateAsUpdate(a.doc))
    side.clientID = a.doc.clientID
    boardKv(side).set('el_000b', note('el_000b', 200))
    const mid = Y.encodeStateVector(side)
    boardKv(side).set('el_000c', note('el_000c', 400))
    a.sendUpdate(Y.encodeStateAsUpdate(side, mid))
    await s.harness.settle()
    expect((await s.harness.room.look()).hasPending).toBe(true)
    const res = await s.compact()
    expect(res.status).toBe(200)
    await s.reopen()
    await s.read()
    const look = await s.harness.room.look()
    expect(look.hasPending).toBe(false)
    expect(look.holds).toEqual([])
    expect(readElements(s.harness.room.document).map((e) => e.id)).toEqual(['el_000a'])
    const rows = s.harness.state.storage.sql.exec('SELECT kind FROM y_log').toArray() as { kind: string }[]
    expect(rows.map((r) => r.kind)).toEqual(['s'])
  })
})

describe('who may compact, and when', () => {
  test('only people who can edit; not again within the minimum interval; documents are not compacted', async () => {
    const s = await setup('sheet')
    const a = await s.connect(s.owner)
    addSheet(a.doc, 'S', 5, 5)
    await s.harness.settle()
    expect((await s.compact(s.viewer)).status).toBe(403)
    expect((await s.compact(s.outsider)).status).toBe(404)
    expect((await s.compact(s.editor)).status).toBe(200)
    await s.reopen()
    s.harness.control.now = NOW + 10_000
    expect((await s.compact(s.editor)).body).toMatchObject({ error: 'compact_too_soon' })
    s.harness.control.now = NOW + 121_000
    expect((await s.compact(s.editor)).status).toBe(200)
    const d = await setup('board')
    expect((await d.compact()).body).toMatchObject({ error: 'compact_nothing' })
    const doc = makeRoomHarness(Room, { artifactId: d.id, db: d.db })
    expect(doc).toBeTruthy()
  })
})

describe('automatic compaction (8 割 and nobody typing)', () => {
  test('passing 80% plans a compaction after a quiet moment; typing pushes it back, up to the longest wait; then it runs', async () => {
    const s = await setup('sheet', { maxStructs: 300 })
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    const sheet = addSheet(a.doc, 'S', 5, 3)
    await s.harness.settle()
    let t = NOW
    let i = 0
    while (countStructs(s.harness.room.document) < 245) {
      setInput(i % 2 ? a.doc : b.doc, sheet, 0, 0, `x${i++}`)
      s.harness.control.now = t += 100
      await s.harness.settle()
    }
    const wake = Number(
      s.harness.state.storage.sql.exec('SELECT value FROM room_kv WHERE key = ?', KV_COMPACT_WAKE).toArray()[0]?.value,
    )
    expect(wake).toBeGreaterThan(t)
    // 打ち続ける間（3秒に満たない間）は、鳴っても入れ替えない。
    s.harness.control.now = t = wake
    setInput(a.doc, sheet, 1, 1, 'still typing')
    await s.harness.settle()
    await s.harness.alarm()
    expect(s.harness.state.aborted).toBeNull()
    // 静かになって3秒たつと、入れ替える。
    s.harness.control.now = t + 3_100
    await s.harness.alarm()
    expect(a.closeCode).toBe(CLOSE_CODES.generation)
    await s.reopen()
    const gen = s.harness.state.storage.sql.exec('SELECT value FROM room_kv WHERE key = ?', KV_GENERATION).toArray()
    expect(gen[0]?.value).toBe('1')
    expect(countStructs(s.harness.room.document)).toBeLessThan(60)
  })

  test('someone typing without a pause is not waited on longer than the longest wait', async () => {
    const s = await setup('sheet', { maxStructs: 300, compactMaxWaitMs: 10_000 })
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    const sheet = addSheet(a.doc, 'S', 5, 3)
    await s.harness.settle()
    let t = NOW
    let i = 0
    while (a.closeCode === null && t < NOW + 120_000) {
      setInput(i % 2 ? a.doc : b.doc, sheet, 0, 0, `x${i++}`)
      t += 100
      s.harness.control.now = t
      await s.harness.settle()
      const alarm = s.harness.state.storage.alarm
      if (alarm !== null && alarm <= t) await s.harness.alarm()
    }
    expect(a.closeCode).toBe(CLOSE_CODES.generation)
    expect(t - NOW).toBeLessThan(40_000)
  })

  test('after a compaction, it is not planned again until the structs have grown by the regrow share', async () => {
    const s = await setup('board', { maxStructs: 200, compactRegrowShare: 0.9 })
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    let n = 0
    // 2人が代わる代わる新しい要素を足す（構造がまとまらない）。
    const add = async (count: number, c1: FakeClient, c2: FakeClient) => {
      for (let i = 0; i < count; i++) {
        const e = note(`el_${String(n++).padStart(4, '0')}`, n * 120)
        boardKv(i % 2 ? c1.doc : c2.doc).set(e.id, e)
        await s.harness.settle()
      }
    }
    await add(165, a, b)
    expect(a.rejections()).toEqual([])
    s.harness.control.now = NOW + 5_000
    await s.harness.alarm()
    await s.reopen()
    const c = await s.connect(s.owner, { generation: 1 })
    const d = await s.connect(s.editor, { generation: 1 })
    const wake = () =>
      s.harness.state.storage.sql.exec('SELECT value FROM room_kv WHERE key = ?', KV_COMPACT_WAKE).toArray()
    // 8 割（160）を越えても、前の後（数個）から上限の 9 割（180）増えるまでは置かない。
    await add(170, c, d)
    expect(countStructs(s.harness.room.document)).toBeGreaterThanOrEqual(160)
    expect(wake()).toEqual([])
    await add(20, c, d)
    expect(wake()).toHaveLength(1)
  })
})

describe('compacting a board (要素) and slides (空の根の掃除)', () => {
  test('board: two people moving the same note; after compacting, the structs are about the number of live elements; deleted ones are gone; the before version restores', async () => {
    const s = await setup('board')
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    boardKv(a.doc).setMany(
      [note('el_000a', 0, 'keep'), note('el_000b', 200), note('el_000c', 400)].map((e) => [e.id, e] as const),
    )
    await s.harness.settle()
    await churnBoard(s.harness, a, b, 'el_000a', 400)
    const gone = boardKv(a.doc).get('el_000c') as BoardElement
    boardKv(a.doc).set(gone.id, { ...gone, isDeleted: true, version: 9 })
    await s.harness.settle()
    const live = readElements(s.harness.room.document)
    const res = await s.compact()
    expect(res.status).toBe(200)
    expect(res.body.structsAfter as number).toBeLessThanOrEqual(10)
    await s.reopen()
    const c = await s.connect(s.owner, { generation: 1 })
    expect(readElements(c.doc)).toEqual(live)
    expect(boardKv(c.doc).get('el_000c')).toBeUndefined()
    boardKv(c.doc).set('el_000b', { ...(boardKv(c.doc).get('el_000b') as BoardElement), x: 999 })
    await s.harness.settle()
    const restored = await s.snapshot({
      trigger: 'restore',
      actor: actorOf(session(s.owner)),
      restoredFrom: res.body.versionNo,
    })
    expect(restored.body.ok).toBe(true)
    const look = (list: BoardElement[]) =>
      list.map(({ id, x, y, width, height, type }) => ({ id, x, y, width, height, type }))
    expect(look(readElements(s.harness.room.document))).toEqual(look(live))
  })

  test('slides: deleted slides and the empty slot roots are not carried; live slides keep their ids and text', async () => {
    const s = await setup('slides')
    const a = await s.connect(s.owner)
    const ids: string[] = []
    for (let i = 0; i < 12; i++) {
      ids.push(addSlide(a.doc, { layout: 'title' } as never))
      await s.harness.settle()
    }
    for (const id of ids)
      setSlotNodes(a.doc, id, 'title', [
        { type: 'paragraph', attrs: { id: `b_${id}` }, content: [{ type: 'text', text: `t${id}` }] },
      ] as never)
    await s.harness.settle()
    // 10枚を消す（消した印と、欄の根が残る）。
    for (const id of ids.slice(2)) deleteSlide(a.doc, id)
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    const live = readSlides(s.harness.room.document)
    const roots = s.harness.room.document.share.size
    const res = await s.compact()
    expect(res.status).toBe(200)
    await s.reopen()
    const c = await s.connect(s.owner, { generation: 1 })
    expect(readSlides(c.doc)).toEqual(live)
    expect(s.harness.room.document.share.size).toBeLessThan(roots)
    expect(res.body.structsAfter as number).toBeLessThan(res.body.structsBefore as number)
    // 入れ替えの前の版に戻す（前の世代の版は、今の文書と項目の番号を分け合わないので、中身で戻す）。
    const text = (d: Y.Doc, id: string) => JSON.stringify(readSlotNodes(d, id, 'title'))
    const kept = ids.slice(0, 2)
    const textsBefore = kept.map((id) => text(s.harness.room.document, id))
    setSlotNodes(c.doc, kept[0]!, 'title', [{ type: 'paragraph', content: [{ type: 'text', text: 'after' }] }] as never)
    addSlide(c.doc, { layout: 'title' } as never)
    await s.harness.settle()
    expect(c.rejections()).toEqual([])
    const restored = await s.snapshot({
      trigger: 'restore',
      actor: actorOf(session(s.owner)),
      restoredFrom: res.body.versionNo,
    })
    expect(restored.body.ok).toBe(true)
    expect(readSlides(s.harness.room.document).map((x) => x.id)).toEqual(live.map((x) => x.id))
    expect(kept.map((id) => text(s.harness.room.document, id))).toEqual(textsBefore)
    expect(readSlides(c.doc)).toEqual(readSlides(s.harness.room.document))
  })
})

// 使っていない読み込みの警告を避ける（型だけ）。
void cellsKv
void readBookView
