// T3a-2: ボードの版（写す、戻す、写しの部屋を版から始める）。SPEC v06 2.5「版の写しと復元」。
// 部屋は偽の実行環境（room/testing.ts）、D1 は bun:sqlite、R2 は偽物（snapshot.test.ts と同じ）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type BoardElement, boardKv, readElements } from '@app/board'
import { BOARD_RULES, BOARD_RULES_TARGET } from '@app/shared'
import { asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { SYSTEM_ACTOR, actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, type SnapshotResult, snapshotContentFormat, snapshotIo } from '../room/snapshot'
import type { RoomTuning } from '../room/room'
import { countStructs } from '../room/structs'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { EVIL, el } from '../test/board'
import { makeDb, makeR2 } from '../test/harness'
import { sha256HexOfBytes } from '../lib/storage'
import { boardFreshStartUpdate, boardRestoreUpdate, publicBoard } from './content'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const manual = (userId: string) => ({ trigger: 'manual', actor: actorOf(session(userId)) })
const restoreTo = (userId: string, n: number) => ({
  trigger: 'restore',
  actor: actorOf(session(userId)),
  restoredFrom: n,
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, { artifactId, db, tuning })
    h.control.now = NOW
    track(h)
    return h
  }
  const track = (h: RoomHarness) =>
    cleanups.push(() => {
      for (const c of h.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    })
  track(harness)
  return { ...cast, db, id, r2, harness, open }
}

async function ask(harness: RoomHarness, id: string, body: unknown): Promise<SnapshotResult> {
  const res = await harness.room.fetch(
    new Request(`http://room${ROOM_PATH.snapshot}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify(body),
    }),
  )
  await harness.settle()
  expect(res.status).toBe(200)
  return (await res.json()) as SnapshotResult
}

const rowsOf = (db: ReturnType<typeof makeDb>, id: string) =>
  db.select().from(versions).where(eq(versions.artifactId, id)).orderBy(asc(versions.versionNo))

async function bytesOf(r2: ReturnType<typeof makeR2>, key: string): Promise<Uint8Array> {
  const object = await r2.get(key)
  if (!object || !('arrayBuffer' in object)) throw new Error(`missing ${key}`)
  return new Uint8Array(await object.arrayBuffer())
}

function elementsIn(bytes: Uint8Array, includeDeleted = false): BoardElement[] {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  const out = readElements(doc, { includeDeleted })
  doc.destroy()
  return out
}

/** 画面の手元のボード（`@app/ykv` の書き方。前のマップの形のテストと同じ名前の口）。 */
const map = (c: FakeClient) => {
  const kv = boardKv(c.doc)
  return { set: (key: string, val: unknown) => kv.set(key, val), get: (key: string) => kv.get(key) }
}
const ids = (els: BoardElement[]) => els.map((e) => e.id).sort()

describe('board versions', () => {
  async function history() {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    const b = await s.harness.connect(s.editor, { kind: 'board' })
    map(a).set('keep', el('keep', { index: 'a1' }))
    map(a).set('moved', el('moved', { index: 'a2', x: 0 }))
    map(b).set('dropped', el('dropped', { index: 'a3' }))
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    // 版1の後: 動かす、消す（消した印）、足す。
    map(a).set('moved', { ...el('moved', { index: 'a2', x: 900 }), version: 5 })
    map(b).set('dropped', { ...el('dropped', { index: 'a3' }), isDeleted: true, version: 2 })
    map(b).set('added', el('added', { index: 'a4' }))
    await s.harness.settle()
    return { ...s, a, b }
  }

  test('a version stores the board with the board rules version in its format', async () => {
    const { db, id, r2 } = await history()
    const [row] = await rowsOf(db, id)
    expect(row).toMatchObject({ versionNo: 1, contentFormat: snapshotContentFormat(BOARD_RULES_TARGET) })
    expect(ids(elementsIn(await bytesOf(r2, row.storageKey)))).toEqual(['dropped', 'keep', 'moved'])
  })

  test('restoring: unsaved changes are saved first, then every screen shows the old board; tombstones are written, keys are not removed', async () => {
    const { harness, db, id, editor, a, b, r2 } = await history()
    const result = await ask(harness, id, restoreTo(editor, 1))
    // TC-8: 戻す直前の中身は、戻す前に写した版2。
    expect(result).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    const rows = await rowsOf(db, id)
    // 版2: 戻す前の、版になっていない変更（自動・システム）。
    expect(rows[1]).toMatchObject({ versionNo: 2, trigger: 'auto', restoredFrom: null, ...SYSTEM_ACTOR })
    expect(ids(elementsIn(await bytesOf(r2, rows[1].storageKey)))).toEqual(['added', 'keep', 'moved'])
    expect(rows[2]).toMatchObject({ versionNo: 3, trigger: 'restore', restoredFrom: 1, actorUserId: editor })
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      const live = readElements(doc)
      expect(ids(live)).toEqual(['dropped', 'keep', 'moved'])
      expect(live.find((e) => e.id === 'moved')?.x).toBe(0)
      // 版の後に足した要素は、消した印になる（キーは残る）。
      const all = readElements(doc, { includeDeleted: true })
      expect(all.find((e) => e.id === 'added')?.isDeleted).toBe(true)
    }
    // 開いている画面（Excalidraw）が古い値を捨てないよう、戻した値の version は今より大きい。
    const moved = readElements(harness.room.document).find((e) => e.id === 'moved') as BoardElement
    expect(moved.version).toBeGreaterThan(5)
    // 変わらなかった要素は書かない（version もそのまま）。
    expect(readElements(harness.room.document).find((e) => e.id === 'keep')?.version).toBe(1)
    // 戻した版の写しも、同じ中身。
    expect(ids(elementsIn(await bytesOf(r2, rows[2].storageKey)))).toEqual(['dropped', 'keep', 'moved'])
  })

  test('restoring the latest content again changes nothing (no room update)', async () => {
    const { harness, id, owner } = await history()
    const first = await ask(harness, id, manual(owner))
    expect(first).toMatchObject({ ok: true, versionNo: 2 })
    const rev = (await harness.room.look()).store.rev
    const result = await ask(harness, id, restoreTo(owner, 2))
    expect(result).toMatchObject({ ok: true, versionNo: 3, rev })
    expect((await harness.room.look()).store.rev).toBe(rev)
  })

  test('a copy whose room is empty starts from the current version of the board', async () => {
    const { harness, db, id, owner, orgId, open } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const [, source] = await rowsOf(db, id)
    const target = await seedArtifact(db, { orgId, ownerId: owner, kind: 'board' })
    await db.insert(versions).values({ ...source, artifactId: target, versionNo: 1, rev: 0 })
    await db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = open(target)
    const c = await copy.connect(owner, { kind: 'board' })
    expect(c.hello()).toMatchObject({ kind: 'board', canEdit: true })
    expect(ids(readElements(c.doc))).toEqual(['added', 'keep', 'moved'])
    // 複製したばかりの部屋は、今の要素だけから始める（R14。消した印と履歴は持ってこない）。配列の形では、今の要素を
    // 全部1つの項目に入れるので、構造は1つ（T3a-2b）。
    expect(readElements(c.doc, { includeDeleted: true }).find((e) => e.id === 'dropped')).toBeUndefined()
    expect(countStructs(copy.room.document)).toBe(1)
    // 写しの部屋でも書ける。
    map(c).set('more', el('more'))
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(ids(readElements(copy.room.document))).toEqual(['added', 'keep', 'more', 'moved'])
    // 元の部屋は変わらない。
    expect(ids(readElements(harness.room.document))).toEqual(['added', 'keep', 'moved'])
  })
})

describe('R14: a board at the struct limit can be continued by copying it', () => {
  test('writes are refused at the limit; a fresh copy starts with one struct per live element and takes writes', async () => {
    const LIMIT = 300
    const s = await setup({ maxStructs: LIMIT })
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    const b = await s.harness.connect(s.editor, { kind: 'board' })
    for (let i = 0; i < 20; i++) map(a).set(`e${i}`, el(`e${i}`, { index: `a${i.toString().padStart(2, '0')}` }))
    await s.harness.settle()
    // 2人が交互に20要素を順番に動かす（配列の形でも、別の人の項目が交互に並ぶとまとまらない。1人では増えない。R15）。
    // 上限で断られるまで。
    const writers = [a, b]
    let refused = false
    for (let k = 0; k < 40 && !refused; k++) {
      for (let i = 0; i < 20 && !refused; i++) {
        const w = writers[(k * 20 + i) % 2]!
        map(w).set(`e${i}`, { ...(map(w).get(`e${i}`) as BoardElement), x: k, version: k + 2 })
        await s.harness.settle()
        refused = a.rejections().length > 0 || b.rejections().length > 0
      }
    }
    expect([...a.rejections(), ...b.rejections()][0]).toMatchObject({ reason: 'too-many-parts' })
    expect(countStructs(s.harness.room.document)).toBeGreaterThan(LIMIT - 30)
    // 版にして、複製する（複製の経路と同じく、版1の行を写し、複製の印を付ける）。
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true })
    const rows = await rowsOf(s.db, s.id)
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'board' })
    await s.db
      .insert(versions)
      .values({ ...(rows.at(-1) as (typeof rows)[number]), artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { kind: 'board' })
    // 今の20要素を1つの項目で（構造1つ）。
    expect(countStructs(copy.room.document)).toBe(1)
    expect(ids(readElements(c.doc))).toEqual(ids(readElements(s.harness.room.document)))
    map(c).set('e0', { ...(map(c).get('e0') as BoardElement), x: 999, version: 99 })
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect((readElements(copy.room.document).find((e) => e.id === 'e0') as BoardElement).x).toBe(999)
  })

  // レビュー3回目の中: 生きた要素が0（全部消して上限に達した）ボードの複製は、空のまま始める。起き直しても、版から始め直さない。
  test('a board with no live elements: the copy starts empty, takes new elements, and stays empty-based after a restart', async () => {
    const LIMIT = 300
    const s = await setup({ maxStructs: LIMIT })
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    const b = await s.harness.connect(s.editor, { kind: 'board' })
    for (let i = 0; i < 20; i++) map(a).set(`e${i}`, el(`e${i}`))
    await s.harness.settle()
    // 2人が交互に書いて、構造を増やす（1人では増えない。R15）。
    for (let k = 0; k < 13; k++) {
      for (let i = 0; i < 20; i++) {
        const w = (k * 20 + i) % 2 ? b : a
        map(w).set(`e${i}`, { ...(map(w).get(`e${i}`) as BoardElement), x: k, version: k + 2 })
        await s.harness.settle()
      }
    }
    a.doc.transact(() => {
      for (let i = 0; i < 20; i++)
        map(a).set(`e${i}`, { ...(map(a).get(`e${i}`) as BoardElement), isDeleted: true, version: 99 })
    })
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    expect(countStructs(s.harness.room.document)).toBeGreaterThan(LIMIT * 0.8)
    expect(readElements(s.harness.room.document)).toEqual([])
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true })
    const rows = await rowsOf(s.db, s.id)
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'board' })
    await s.db
      .insert(versions)
      .values({ ...(rows.at(-1) as (typeof rows)[number]), artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { kind: 'board' })
    expect(countStructs(copy.room.document)).toBe(0)
    c.doc.transact(() => {
      for (let i = 0; i < 100; i++) map(c).set(`n${i}`, el(`n${i}`))
    })
    await copy.settle()
    expect(c.rejections()).toEqual([])
    // 1回の書き込みで構造1つ（元の履歴 240 ほどは持ってこない）。
    expect(countStructs(copy.room.document)).toBe(1)
    // 起き直しても、版（元の履歴つき）から始め直さない。
    copy.wake()
    const d = await copy.connect(s.owner, { kind: 'board' })
    expect(readElements(d.doc)).toHaveLength(100)
    expect(countStructs(copy.room.document)).toBe(1)
  })
})

describe('boardRestoreUpdate (unit)', () => {
  function docWith(els: BoardElement[]): Y.Doc {
    const d = new Y.Doc()
    boardKv(d).setMany(els.map((e) => [e.id, e] as const))
    return d
  }

  test('nothing to restore returns null; the result uses the server client and never removes a key', () => {
    const cur = docWith([el('a'), el('b')])
    expect(boardRestoreUpdate(cur, Y.encodeStateAsUpdate(cur), NOW)).toBeNull()
    const old = Y.encodeStateAsUpdate(docWith([el('a')]))
    const u = boardRestoreUpdate(cur, old, NOW) as Uint8Array
    const decoded = Y.decodeUpdate(u)
    expect(decoded.structs.every((s) => s.id.client === 1)).toBe(true)
    Y.applyUpdate(cur, u)
    expect(boardKv(cur).has('b')).toBe(true)
    expect((boardKv(cur).get('b') as BoardElement).isDeleted).toBe(true)
  })

  test('values in an old version that break today’s rules are not restored', () => {
    const cur = docWith([el('a')])
    const bad = new Y.Doc()
    boardKv(bad).set('x', EVIL.jsLink('x'))
    boardKv(bad).set('y', el('zz'))
    const u = boardRestoreUpdate(cur, Y.encodeStateAsUpdate(bad), NOW)
    Y.applyUpdate(cur, u as Uint8Array)
    expect(readElements(cur).map((e) => e.id)).toEqual([])
    expect(boardKv(cur).has('x')).toBe(false)
  })

  test('two restores in a row continue the server client clock (no duplicate item ids)', () => {
    const cur = docWith([el('a')])
    const v1 = Y.encodeStateAsUpdate(docWith([el('a'), el('b')]))
    const v2 = Y.encodeStateAsUpdate(docWith([el('c')]))
    Y.applyUpdate(cur, boardRestoreUpdate(cur, v1, NOW) as Uint8Array)
    const second = boardRestoreUpdate(cur, v2, NOW) as Uint8Array
    const start = Y.decodeUpdate(second).structs[0]?.id.clock
    expect(start).toBe(Y.getState(cur.store, 1))
    Y.applyUpdate(cur, second)
    expect(readElements(cur).map((e) => e.id)).toEqual(['c'])
  })

  // T3a-2b: 配列の形の重なり（同じキーが2つ生きている）がある時の復元と複製。
  test('a restore writes over every live item of a key: duplicates in the room are gone afterwards', () => {
    const cur = docWith([el('a', { x: 1 })])
    cur.getArray('elements').push([{ key: 'a', val: { ...el('a'), x: 2, version: 2 } }]) // 重なり（後ろが勝つ）
    expect(boardKv(cur).duplicateKeys()).toEqual(['a'])
    const old = Y.encodeStateAsUpdate(docWith([el('a', { x: 50 })]))
    Y.applyUpdate(cur, boardRestoreUpdate(cur, old, NOW) as Uint8Array)
    expect(boardKv(cur).duplicateKeys()).toEqual([])
    expect((boardKv(cur).get('a') as BoardElement).x).toBe(50)
  })

  test('a fresh copy takes the winning item of a duplicated key (the later one), once', () => {
    const src = docWith([el('a', { x: 1 })])
    src.getArray('elements').push([{ key: 'a', val: { ...el('a'), x: 2, version: 2 } }])
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, boardFreshStartUpdate(Y.encodeStateAsUpdate(src)) as Uint8Array)
    expect(boardKv(fresh).liveCount()).toBe(1)
    expect((boardKv(fresh).get('a') as BoardElement).x).toBe(2)
    expect(countStructs(fresh)).toBe(1)
  })
})

describe('publicBoard (unit)', () => {
  test('only live, valid elements, in stacking order, with listed fields only', () => {
    const d = new Y.Doc()
    const m = boardKv(d)
    m.set('top', el('top', { index: 'a9', link: 'https://example.com/', customData: { sem: undefined } }))
    m.set('low', { ...el('low', { index: 'a1' }), secret: 'not for the public', updated: 123, seed: 9 })
    m.set('gone', { ...el('gone', { index: 'a5' }), isDeleted: true })
    m.set('bad', EVIL.jsLink('bad'))
    m.set('mismatch', el('other'))
    const out = publicBoard(Y.encodeStateAsUpdate(d))
    expect(out.map((e) => e.id)).toEqual(['low', 'top'])
    for (const e of out) {
      expect(Object.keys(e)).not.toContain('secret')
      expect(Object.keys(e)).not.toContain('customData')
      expect(Object.keys(e)).not.toContain('versionNonce')
      expect(Object.keys(e)).not.toContain('isDeleted')
    }
    expect(out[1]?.link).toBe('https://example.com/')
  })

  test('an empty stage 1 board is an empty list', () => {
    expect(publicBoard(Y.encodeStateAsUpdate(new Y.Doc()))).toEqual([])
  })
})

// SPEC v06 3a 章 R16 の 2: 版 2（マップの形。T3a-2 から T3a-2b までの間の決まり）の写しを、読む口・復元・公開リンク・複製に
// 通しても、落ちずに空として読む（配列の形の読み手は、マップの項目を読まない）。
describe('R16: a version 2 (map form) copy reads as empty everywhere, without failing', () => {
  /** 版 2 の形の中身: 根 `elements` がマップで、キーごとに要素の JSON。 */
  function mapFormBytes(): Uint8Array {
    const doc = new Y.Doc()
    const m = doc.getMap('elements')
    m.set('old1', el('old1', { index: 'a1' }))
    m.set('old2', el('old2', { index: 'a2' }))
    const bytes = Y.encodeStateAsUpdate(doc)
    doc.destroy()
    return bytes
  }

  /** 版 2 の形の中身の版を、新しい番号で足し、最新の版にする（版の行は書き換えられないので、写した行を元に足す）。 */
  async function makeMapFormVersion(s: Awaited<ReturnType<typeof setup>>, artifactId: string): Promise<number> {
    const result = await ask(s.harness, artifactId, manual(s.owner))
    if (!result.ok || !('versionNo' in result)) throw new Error('no version')
    const rows = await rowsOf(s.db, artifactId)
    const last = rows.at(-1)
    if (!last) throw new Error('no row')
    const bytes = mapFormBytes()
    const versionNo = last.versionNo + 1
    const storageKey = `${last.storageKey}-mapform`
    await s.r2.put(storageKey, bytes)
    await s.db.insert(versions).values({
      ...last,
      versionNo,
      storageKey,
      contentHash: await sha256HexOfBytes(bytes),
      contentFormat: snapshotContentFormat(BOARD_RULES.elements),
    })
    await s.db.update(artifacts).set({ currentVersion: versionNo }).where(eq(artifacts.id, artifactId))
    return versionNo
  }

  test('unit: public link, fresh copy and restore read it as empty', () => {
    const bytes = mapFormBytes()
    expect(publicBoard(bytes)).toEqual([])
    expect(boardFreshStartUpdate(bytes)).toBeNull()
    const current = new Y.Doc()
    boardKv(current).set('now', el('now', { index: 'a1' }))
    // 今の要素は、版（空として読む）に無いので、消した印になる（キーは消さない）。
    const update = boardRestoreUpdate(current, bytes, NOW)
    expect(update).not.toBeNull()
    Y.applyUpdate(current, update as Uint8Array)
    expect(readElements(current)).toEqual([])
    expect(readElements(current, { includeDeleted: true }).map((e) => e.id)).toEqual(['now'])
    current.destroy()
  })

  test('room: restoring to a version 2 copy works and leaves an empty board (tombstones, no failure)', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    map(a).set('kept', el('kept', { index: 'a1' }))
    await s.harness.settle()
    const n = await makeMapFormVersion(s, s.id)
    const result = await ask(s.harness, s.id, restoreTo(s.owner, n))
    expect(result).toMatchObject({ ok: true })
    expect(readElements(s.harness.room.document)).toEqual([])
    expect(readElements(a.doc)).toEqual([])
    expect(a.rejections()).toEqual([])
    // 戻した後も書ける。
    map(a).set('next', el('next', { index: 'a2' }))
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(ids(readElements(s.harness.room.document))).toEqual(['next'])
  })

  test('room: a room whose storage is gone starts from a version 2 copy as an empty board, opens and takes writes (read path empty)', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    map(a).set('kept', el('kept', { index: 'a1' }))
    await s.harness.settle()
    await makeMapFormVersion(s, s.id)
    // 同じ ID の、保存が空の部屋（前に開いた部屋の保存が消えた）。最新の版（版 2 の形）から始める。
    const again = s.open(s.id)
    const b = await again.connect(s.owner, { kind: 'board' })
    expect(b.hello()).toMatchObject({ kind: 'board', canEdit: true, rulesOk: true })
    expect(readElements(b.doc)).toEqual([])
    const res = await again.room.fetch(
      new Request(`http://room${ROOM_PATH.read}`, {
        method: 'GET',
        headers: { [ROOM_HEADER.name]: s.id, [ROOM_HEADER.user]: s.owner, [ROOM_HEADER.kind]: 'board' },
      }),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { elements: unknown[] }).elements).toEqual([])
    map(b).set('fresh', el('fresh', { index: 'a1' }))
    await again.settle()
    expect(b.rejections()).toEqual([])
    expect(ids(readElements(again.room.document))).toEqual(['fresh'])
  })

  test('room: a duplicate made from a version 2 copy starts empty and takes writes', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'board' })
    map(a).set('kept', el('kept', { index: 'a1' }))
    await s.harness.settle()
    const n = await makeMapFormVersion(s, s.id)
    const [source] = (await rowsOf(s.db, s.id)).filter((r) => r.versionNo === n)
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'board' })
    await s.db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { kind: 'board' })
    expect(c.hello()).toMatchObject({ kind: 'board', canEdit: true })
    expect(readElements(c.doc)).toEqual([])
    map(c).set('more', el('more'))
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(ids(readElements(copy.room.document))).toEqual(['more'])
  })
})
