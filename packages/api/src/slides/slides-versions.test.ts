// TL-2: スライドの版（写す、戻す、写しの部屋を版から始める）。SPEC v07 3章「版・復元」、5章 TL-2「版に戻すと全部戻る」。
// 部屋は偽の実行環境（room/testing.ts）、D1 は bun:sqlite、R2 は偽物（board-versions.test.ts と同じ）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type DocNode, docModel } from '@app/editor'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import type { RoomTuning } from '../room/room'
import { HTML_TUNING } from '../test/html-gate'
import {
  addSlide,
  createDeck,
  deleteSlide,
  filledSlots,
  moveSlide,
  readAllSlides,
  readSlides,
  readSlideHtml,
  readTheme,
  readSlotNodes,
  setChapter,
  setLayout,
  setSlideHtml,
  setSlotNodes,
  slideKey,
  slidesKv,
  slotRoot,
  slotRootName,
  writeTheme,
  DEFAULT_THEME,
} from '@app/slides'
import { asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, type SnapshotResult, snapshotContentFormat, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb, makeR2 } from '../test/harness'
import { slideImageRefs, slidesFreshStartUpdate, slidesRestoreUpdate } from './content'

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

const para = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const track = (h: RoomHarness) =>
    cleanups.push(() => {
      for (const c of h.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    })
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, { artifactId, db, tuning })
    h.control.now = NOW
    track(h)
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

/** デッキの見える形（並び、型、全部の欄の中身。隠れた欄も）。 */
function picture(doc: Y.Doc) {
  return readSlides(doc).map((s) => ({
    id: s.id,
    layout: s.layout,
    slots: Object.fromEntries(
      filledSlots(doc, s.id).map((slot) => [slot, JSON.stringify(readSlotNodes(doc, s.id, slot))]),
    ),
    notes: JSON.stringify(readSlotNodes(doc, s.id, 'notes')),
    chapter: s.chapter ?? null,
  }))
}

describe('slide versions', () => {
  async function history() {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'slides' })
    const b = await s.harness.connect(s.editor, { kind: 'slides' })
    const ids = createDeck(a.doc, [
      { layout: 'title', slots: { title: [para('Deck')] } },
      { layout: 'two_column', slots: { title: [para('Two')], body: [para('L')], body2: [para('R')] } },
      { layout: 'content', slots: { title: [para('Three')], body: [para('x')] } },
    ])
    // TQ-10: ノートと章も版に入る。
    setSlotNodes(a.doc, ids[1]!, 'notes', [para('v1 notes')])
    setChapter(a.doc, ids[1]!, 'Part v1')
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const v1 = picture(s.harness.room.document)
    setSlotNodes(b.doc, ids[1]!, 'notes', [para('later notes')])
    setChapter(b.doc, ids[1]!, null)
    setChapter(b.doc, ids[0]!, 'Later')
    // 版1の後: 足す、消す、動かす、型を替える（隠れる）、欄を直す（隠れた欄も）。
    const added = addSlide(b.doc, { layout: 'section', slots: { title: [para('New')] } })
    deleteSlide(a.doc, ids[2]!)
    moveSlide(b.doc, ids[0]!, ids[1]!)
    setLayout(a.doc, ids[1]!, 'content')
    ;((slotRoot(b.doc, ids[1]!, 'body2').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'hidden ')
    setSlotNodes(a.doc, ids[0]!, 'title', [para('Renamed')])
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    return { ...s, a, b, ids, added, v1 }
  }

  test('a version stores the deck with the slides rules version in its format', async () => {
    const { db, id, r2, v1 } = await history()
    const [row] = await rowsOf(db, id)
    expect(row).toMatchObject({ versionNo: 1, contentFormat: snapshotContentFormat(SLIDES_RULES_TARGET) })
    expect(picture(await docOf(r2, row!.storageKey))).toEqual(v1)
  })

  test('restoring brings everything back on every screen: order, layouts, every slot (also hidden ones); a deleted slide comes back with its id; a slide added later is deleted with the mark', async () => {
    const { harness, db, id, editor, a, b, r2, ids, added, v1 } = await history()
    expect(picture(harness.room.document)).not.toEqual(v1)
    const result = await ask(harness, id, restoreTo(editor, 1))
    expect(result).toMatchObject({ ok: true, versionNo: 3, before: 2 })
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(picture(doc)).toEqual(v1)
      expect(slidesKv(doc).get(slideKey(added, 'x'))).toBe(true)
      expect(slidesKv(doc).has(slideKey(ids[2]!, 'x'))).toBe(false)
      expect(slidesKv(doc).duplicateKeys()).toEqual([])
    }
    const rows = await rowsOf(db, id)
    expect(rows[2]).toMatchObject({ versionNo: 3, trigger: 'restore', restoredFrom: 1 })
    expect(picture(await docOf(r2, rows[2]!.storageKey))).toEqual(v1)
    // 戻した後も書ける。
    docModel.insert(slotRoot(b.doc, ids[1]!, 'body'), 0, [para('after restore')])
    await harness.settle()
    expect(b.rejections()).toEqual([])
  })

  test('restoring the latest content again changes nothing', async () => {
    const { harness, id, owner } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const rev = (await harness.room.look()).store.rev
    expect(await ask(harness, id, restoreTo(owner, 2))).toMatchObject({ ok: true, versionNo: 3, rev, before: 2 })
    expect((await harness.room.look()).store.rev).toBe(rev)
  })

  test('a screen that was typing into a slide the restore removes is not refused (the slide is deleted, not unknown)', async () => {
    const { harness, id, editor, b, added } = await history()
    // b はまだ、版の後に足したスライドを開いている（打っている途中に、だれかが版に戻した）。
    const typing = (slotRoot(b.doc, added, 'title').get(0) as Y.XmlElement).get(0) as Y.XmlText
    expect(await ask(harness, id, restoreTo(editor, 1))).toMatchObject({ ok: true })
    typing.insert(0, 'late ')
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(readSlotNodes(harness.room.document, added, 'title')).toEqual([])
  })

  test('a copy whose room is empty starts from the live slides only (same ids, order, layouts and slots, also hidden ones)', async () => {
    const { harness, db, id, owner, orgId, open, ids } = await history()
    expect(await ask(harness, id, manual(owner))).toMatchObject({ ok: true, versionNo: 2 })
    const [, source] = await rowsOf(db, id)
    const target = await seedArtifact(db, { orgId, ownerId: owner, kind: 'slides' })
    await db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = open(target)
    const c = await copy.connect(owner, { kind: 'slides' })
    expect(c.hello()).toMatchObject({ kind: 'slides', canEdit: true })
    expect(picture(c.doc)).toEqual(picture(harness.room.document))
    // 消したスライドの印と欄の根は持ってこない。
    expect(slidesKv(copy.room.document).has(slideKey(ids[2]!, 'x'))).toBe(false)
    expect(copy.room.document.share.has(slotRootName(ids[2]!, 'body'))).toBe(false)
    // 写しの部屋でも書ける。元の部屋は変わらない。
    addSlide(c.doc, { layout: 'content' })
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(readSlides(copy.room.document).length).toBe(readSlides(harness.room.document).length + 1)
  })
})

describe('L8 (a): a slide deleted and cleaned after the version comes back whole', () => {
  test('restoring brings back the slide with its id and all its content, after the room cleaned what was typed into it while it was deleted', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { kind: 'slides' })
    const b = await s.harness.connect(s.editor, { kind: 'slides' })
    const ids = createDeck(a.doc, [
      { layout: 'title', slots: { title: [para('Keep')] } },
      { layout: 'two_column', slots: { title: [para('Gone')], body: [para('left')], body2: [para('right')] } },
    ])
    await s.harness.settle()
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const v1 = picture(s.harness.room.document)
    // 消すのと同時に、もう1人が打つ → 部屋が片づける。
    deleteSlide(a.doc, ids[1]!)
    docModel.insert(slotRoot(b.doc, ids[1]!, 'body'), 1, [para('typed while deleted')])
    await s.harness.settle()
    expect(readSlotNodes(s.harness.room.document, ids[1]!, 'body')).toEqual([])
    expect(readSlides(s.harness.room.document).map((x) => x.id)).toEqual([ids[0]])
    const result = await ask(s.harness, s.id, restoreTo(s.editor, 1))
    expect(result).toMatchObject({ ok: true })
    for (const doc of [s.harness.room.document, a.doc, b.doc]) {
      expect(picture(doc)).toEqual(v1)
      expect(readSlides(doc).map((x) => x.id)).toEqual(ids)
      expect(JSON.stringify(readSlotNodes(doc, ids[1]!, 'body'))).not.toContain('typed while deleted')
    }
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
  })
})

describe('units', () => {
  test('restore: nothing to restore returns null', () => {
    const doc = new Y.Doc()
    createDeck(doc, [{ layout: 'content', slots: { title: [para('A')] } }])
    expect(slidesRestoreUpdate(doc, Y.encodeStateAsUpdate(doc))).toBeNull()
  })

  test('a fresh copy of a deck with no live slides starts empty', () => {
    const doc = new Y.Doc()
    const [id] = createDeck(doc, [{ layout: 'content' }])
    deleteSlide(doc, id!)
    expect(slidesFreshStartUpdate(Y.encodeStateAsUpdate(doc))).toBeNull()
  })

  test('image references are read from every filled slot of live slides (hidden ones too), not from deleted slides', () => {
    const doc = new Y.Doc()
    const img = (h: string): DocNode => ({ type: 'image', attrs: { attachment: h, alt: '' } })
    const [s1, s2, s3] = createDeck(doc, [
      { layout: 'image_left' },
      { layout: 'image_right' },
      { layout: 'image_left' },
    ])
    setSlotNodes(doc, s1!, 'image', [img('a'.repeat(32))])
    setSlotNodes(doc, s2!, 'image', [img('b'.repeat(32))])
    setSlotNodes(doc, s3!, 'image', [img('c'.repeat(32))])
    setLayout(doc, s2!, 'content') // 隠れる
    deleteSlide(doc, s3!)
    expect(slideImageRefs(doc).sort()).toEqual(['a'.repeat(32), 'b'.repeat(32)])
  })
})

// C3（v02 0b）: 版・戻す・複製を確かめる。上の「slide versions」は本番の設定（M3 から版 4）の型のデッキ。下は HTML のスライドも
// 入れた版 4 の部屋。
/** HTML のスライドも入れた見える形（`readSlides` は型のスライドだけ）。 */
function picture4(doc: Y.Doc) {
  return readAllSlides(doc).map((s) => ({
    id: s.id,
    layout: s.layout,
    html: s.layout === 'html' ? readSlideHtml(doc, s.id) : null,
    notes: JSON.stringify(readSlotNodes(doc, s.id, 'notes')),
    chapter: s.chapter ?? null,
  }))
}

describe('C3: versions, restore and duplicate at rules version 4 (HTML slides with notes and chapters)', () => {
  test('a version-4 room stores its format; restoring brings back the source, notes, chapter and theme; a copy starts from them', async () => {
    const s = await setup(HTML_TUNING)
    const a = await s.harness.connect(s.owner, { kind: 'slides' })
    const ids = createDeck(a.doc, [
      { layout: 'content', slots: { title: [para('One')] } },
      { layout: 'html', html: '<h1>v1</h1>', notes: [para('v1 notes')], chapter: 'Part v1' },
    ])
    writeTheme(a.doc, { ...DEFAULT_THEME, space: 'roomy' }, ['space'])
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const [row] = await rowsOf(s.db, s.id)
    expect(row).toMatchObject({ contentFormat: snapshotContentFormat(SLIDES_RULES.html) })
    const v1 = picture4(s.harness.room.document)
    expect(v1[1]).toMatchObject({ layout: 'html', chapter: 'Part v1' })
    setSlideHtml(a.doc, ids[1]!, '<h1>v2</h1>')
    setSlotNodes(a.doc, ids[1]!, 'notes', [para('v2 notes')])
    setChapter(a.doc, ids[1]!, null)
    writeTheme(a.doc, DEFAULT_THEME, ['space'])
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(await ask(s.harness, s.id, restoreTo(s.owner, 1))).toMatchObject({ ok: true })
    for (const doc of [s.harness.room.document, a.doc]) {
      expect(picture4(doc)).toEqual(v1)
      expect(readSlideHtml(doc, ids[1]!)).toBe('<h1>v1</h1>')
      expect(readTheme(doc).space).toBe('roomy')
    }
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, slidesFreshStartUpdate(Y.encodeStateAsUpdate(s.harness.room.document))!)
    expect(picture4(fresh)).toEqual(v1)
    expect(readSlideHtml(fresh, ids[1]!)).toBe('<h1>v1</h1>')
  })
})
