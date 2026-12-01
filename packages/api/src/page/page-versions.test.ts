// TP-2: ページの版（写す、戻す、写しの部屋を版から始める）。SPEC v07 3章「版・復元」、4.7 の TP-2「版に戻すと、ソースと形が戻る」。
// 部屋は偽の実行環境（room/testing.ts）、D1 は bun:sqlite、R2 は偽物（slides-versions.test.ts と同じ）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { PAGE_FORMAT_FIELD, PAGE_META_KEY, PAGE_RULES, PAGE_SOURCE_KEY } from '@app/shared'
import { asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, type SnapshotResult, snapshotContentFormat, snapshotIo } from '../room/snapshot'
import { countStructs } from '../room/structs'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb, makeR2 } from '../test/harness'
import { pageFreshStartUpdate, pageRestoreUpdate, readPage } from './content'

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

const src = (doc: Y.Doc) => doc.getText(PAGE_SOURCE_KEY)
const meta = (doc: Y.Doc) => doc.getMap(PAGE_META_KEY)

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, { artifactId, db })
    h.control.now = NOW
    cleanups.push(() => {
      for (const c of h.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    })
    return h
  }
  const harness = open(id)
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

async function docOf(r2: ReturnType<typeof makeR2>, key: string): Promise<Y.Doc> {
  const object = await r2.get(key)
  if (!object || !('arrayBuffer' in object)) throw new Error(`missing ${key}`)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, new Uint8Array(await object.arrayBuffer()))
  cleanups.push(() => doc.destroy())
  return doc
}

describe('page versions', () => {
  async function history() {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'page' })
    const b = await s.harness.connect(s.editor, { kind: 'page' })
    a.doc.transact(() => {
      meta(a.doc).set(PAGE_FORMAT_FIELD, 'svg')
      src(a.doc).insert(0, '<svg><circle r="4"/></svg>')
    })
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const v1 = readPage(s.harness.room.document)
    // 版1の後: 2人がソースを書き換え、形を何度も替える（同時の書き込みも）。
    src(b.doc).delete(0, src(b.doc).length)
    src(b.doc).insert(0, 'export default function App() { return <p>hi</p> }')
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'mermaid')
    meta(b.doc).set(PAGE_FORMAT_FIELD, 'react')
    src(a.doc).insert(0, '// top\n')
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    expect(readPage(s.harness.room.document)).not.toEqual(v1)
    return { ...s, a, b, v1 }
  }

  test('a version stores the source and the format, with the page rules version in its format', async () => {
    const { db, id, r2, v1 } = await history()
    const [row] = await rowsOf(db, id)
    expect(row).toMatchObject({ versionNo: 1, contentFormat: snapshotContentFormat(PAGE_RULES.source) })
    expect(readPage(await docOf(r2, row!.storageKey))).toEqual(v1)
  })

  test('restoring brings the source and the format back on every screen; the room keeps taking edits', async () => {
    const { harness, db, id, editor, a, b, r2, v1 } = await history()
    // 同時に替えた形は、どちらが勝つかが Yjs の番号で決まる。戻す前の部屋の中身を覚えておく。
    const beforeRestore = readPage(harness.room.document)
    const result = await ask(harness, id, restoreTo(editor, 1))
    expect(result).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    for (const doc of [harness.room.document, a.doc, b.doc]) expect(readPage(doc)).toEqual(v1)
    const rows = await rowsOf(db, id)
    // 戻す前に、版になっていない変更を写した（版2。写しのきっかけは auto）。
    expect(rows.map((r) => [r.versionNo, r.trigger])).toEqual([
      [1, 'manual'],
      [2, 'auto'],
      [3, 'restore'],
    ])
    expect(readPage(await docOf(r2, rows[1]!.storageKey))).toEqual(beforeRestore)
    expect(readPage(await docOf(r2, rows[2]!.storageKey))).toEqual(v1)
    // 戻した後も、ソースも形も書ける。
    src(b.doc).insert(0, '<!-- after -->')
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'html')
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    expect(readPage(harness.room.document)).toEqual({ format: 'html', source: `<!-- after -->${v1.source}` })
    // 版2（戻す前の写し）に戻すと、戻す前の形とソースに戻る（行き来できる）。
    const v2 = readPage(await docOf(r2, rows[1]!.storageKey))
    expect(await ask(harness, id, restoreTo(editor, 2))).toMatchObject({ ok: true })
    for (const doc of [harness.room.document, a.doc, b.doc]) expect(readPage(doc)).toEqual(v2)
  })

  test('restoring a version written before the format was set brings back html', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'page' })
    src(a.doc).insert(0, '<p>v1</p>')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'react')
    src(a.doc).insert(0, 'x')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, restoreTo(s.owner, 1))).toMatchObject({ ok: true })
    expect(readPage(s.harness.room.document)).toEqual({ format: 'html', source: '<p>v1</p>' })
    expect(readPage(a.doc)).toEqual({ format: 'html', source: '<p>v1</p>' })
    expect(a.rejections()).toEqual([])
  })

  test('restoring the latest content again changes nothing', async () => {
    const { harness, id, owner } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const rev = (await harness.room.look()).store.rev
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 3, rev })
    expect((await harness.room.look()).store.rev).toBe(rev)
  })

  test('a screen typing during the restore is not refused', async () => {
    const { harness, id, editor, b, v1 } = await history()
    expect(await ask(harness, id, restoreTo(editor, 1))).toMatchObject({ ok: true })
    src(b.doc).insert(0, 'late ')
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(readPage(harness.room.document)).toEqual({ ...v1, source: `late ${v1.source}` })
  })

  test('a copy whose room is empty starts from the source and the format only (no deleted text carried over)', async () => {
    const { harness, db, id, owner, orgId, open } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const [, source] = await rowsOf(db, id)
    const target = await seedArtifact(db, { orgId, ownerId: owner, kind: 'page' })
    await db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = open(target)
    const c = await copy.connect(owner, { kind: 'page' })
    expect(c.hello()).toMatchObject({ kind: 'page', canEdit: true })
    expect(readPage(c.doc)).toEqual(readPage(harness.room.document))
    expect(countStructs(copy.room.document)).toBeLessThan(countStructs(harness.room.document))
    src(c.doc).insert(0, 'copy ')
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(readPage(harness.room.document).source.startsWith('copy ')).toBe(false)
  })
})

describe('the restore and fresh start updates themselves', () => {
  test('pageRestoreUpdate returns null when nothing changed, and an update that passes the page rules otherwise', () => {
    const doc = new Y.Doc()
    meta(doc).set(PAGE_FORMAT_FIELD, 'mermaid')
    src(doc).insert(0, 'graph TD; A-->B')
    const old = Y.encodeStateAsUpdate(doc)
    expect(pageRestoreUpdate(doc, old)).toBeNull()
    meta(doc).set(PAGE_FORMAT_FIELD, 'svg')
    meta(doc).set(PAGE_FORMAT_FIELD, 'react')
    src(doc).insert(0, 'x')
    const update = pageRestoreUpdate(doc, old)
    expect(update).not.toBeNull()
    Y.applyUpdate(doc, update!)
    expect(readPage(doc)).toEqual({ format: 'mermaid', source: 'graph TD; A-->B' })
    doc.destroy()
  })

  test('pageFreshStartUpdate: null for an empty page; otherwise the source and the format only', () => {
    expect(pageFreshStartUpdate(Y.encodeStateAsUpdate(new Y.Doc()))).toBeNull()
    const doc = new Y.Doc()
    src(doc).insert(0, 'abcdef')
    src(doc).delete(1, 4)
    meta(doc).set(PAGE_FORMAT_FIELD, 'svg')
    const update = pageFreshStartUpdate(Y.encodeStateAsUpdate(doc))!
    const next = new Y.Doc()
    Y.applyUpdate(next, update)
    expect(readPage(next)).toEqual({ format: 'svg', source: 'af' })
    expect(Y.decodeUpdate(update).ds.clients.size).toBe(0)
    doc.destroy()
    next.destroy()
  })
})
