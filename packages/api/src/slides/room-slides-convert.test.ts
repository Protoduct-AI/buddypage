// TJ-10: 型のスライドを HTML のスライドへ移し替える（SPEC_slides_ext_v03 5.5、10.2 の TJ-10）。決まりの版 5（html_only）の
// 部屋が、開くときに1度だけ移す。本番の行き先は 4 のまま（M4 で 5 にする）なので、ここでは tuning で 5 にして確かめる。
//   (1) 版 4 では何も変わらない (2) 版 5 で開くと全部 HTML。ID・並び・章・ノートは同じ (3) 変える前の版が1つ。2度開いても1つ
//   (4) 上限越え・文字の不一致・書き込み止めでは変えない。読むだけで開き、知らせは1度 (5) 変える前の版に戻すと HTML で入る
//   (6) 複製の写しも移す (7) 公開リンク・版の中身・下見は型の版も HTML で返す (8) 型の書き込みは断る
import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { DocNode } from '@app/editor'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import {
  addSlide,
  createDeck,
  deleteSlide,
  LAYOUT_CSS_MARKER,
  readAllSlides,
  readDeckCss,
  readSlideHtml,
  readSlotNodes,
  setChapter,
  setLayout,
  setSlotNodes,
  slideKey,
  slidesKv,
  slotRootName,
  TAB_SLOTS,
} from '@app/slides'
import { and, asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, auditLog, notifications, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { SLIDES_CONVERTED_ACTION } from '../doc/convert/report'
import { buildPreview } from '../lib/preview'
import type { RoomTuning } from '../room/room'
import { type SnapshotBucket, type SnapshotResult, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { readableContent, visibleSlideImageRefs } from '../routes/public'
import { readVersionContent, VERSION_READERS } from '../routes/version-content'
import { closeHtmlGate, htmlOnlyGate } from '../test/html-gate'
import { makeDb, makeR2 } from '../test/harness'
import {
  CONVERT_HTML_LIMITS,
  convertIo,
  convertLayoutSlides,
  hasLayoutSlides,
  SlidesReadConvertError,
  slidesHtmlUpdate,
} from './convert'
import { slidesRestoreUpdate } from './content'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const realCompare = convertIo.compare
const cleanups: (() => void)[] = []
const HTML_ONLY = SLIDES_RULES.html_only

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  convertIo.compare = realCompare
  closeHtmlGate()
  for (const done of cleanups.splice(0)) done()
})

const para = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const manual = (userId: string) => ({ trigger: 'manual', actor: actorOf(session(userId)) })
const restoreTo = (userId: string, n: number) => ({
  trigger: 'restore',
  actor: actorOf(session(userId)),
  restoredFrom: n,
})

async function setup(env: Record<string, string> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  /** 部屋の tuning（テストの途中で版を替える。部屋は読み込みの時に読む）。 */
  const tuning: Partial<RoomTuning> & Record<string, unknown> = {}
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, { artifactId, db, tuning, env })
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
  return { ...cast, db, id, r2, harness, open, tuning, env }
}
type Setup = Awaited<ReturnType<typeof setup>>

/** 版 4 の画面で、型のデッキを作る（章・ノート・隠れた欄・消したスライドつき）。 */
async function layoutDeck(s: Setup) {
  const a = await s.harness.connect(s.owner, { kind: 'slides', rules: SLIDES_RULES_TARGET })
  const ids = createDeck(a.doc, [
    { layout: 'title', slots: { title: [para('Deck')], subtitle: [para('Sub')] } },
    { layout: 'two_column', slots: { title: [para('Two')], body: [para('Left')], body2: [para('Right')] } },
    { layout: 'content', slots: { title: [para('Three')], body: [para('x')] } },
    { layout: 'section', slots: { title: [para('Gone')] } },
  ])
  setSlotNodes(a.doc, ids[1]!, 'notes', [para('speaker notes')])
  setChapter(a.doc, ids[1]!, 'Part 1')
  // 隠れた欄（型を替えて見えなくなった欄）。
  setLayout(a.doc, ids[2]!, 'section')
  deleteSlide(a.doc, ids[3]!)
  await s.harness.settle()
  expect(a.rejections()).toEqual([])
  await s.harness.close(a)
  return { ids }
}

/** 部屋を起こし直して（休眠から起きたまね）、版 `rules` で開く。 */
async function reopen(s: Setup, rules: number, harness: RoomHarness = s.harness) {
  s.tuning.slidesRules = rules
  harness.wake()
  return harness.connect(s.owner, { kind: 'slides', rules })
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

const rowsOf = (s: Setup, id = s.id) =>
  s.db.select().from(versions).where(eq(versions.artifactId, id)).orderBy(asc(versions.versionNo))

async function bytesOf(s: Setup, key: string): Promise<Uint8Array> {
  const object = await s.r2.get(key)
  if (!object || !('arrayBuffer' in object)) throw new Error(`missing ${key}`)
  return new Uint8Array(await object.arrayBuffer())
}

function docFrom(bytes: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  cleanups.push(() => doc.destroy())
  return doc
}

const kvOf = (h: RoomHarness) => (h.room as unknown as { store: { kvGet(k: string): string | null } }).store

/** 並び・型・章・ノート（ID ごと）。 */
const shape = (doc: Y.Doc) =>
  readAllSlides(doc).map((s) => ({
    id: s.id,
    chapter: s.chapter ?? null,
    notes: JSON.stringify(readSlotNodes(doc, s.id, 'notes')),
  }))
const layouts = (doc: Y.Doc) => readAllSlides(doc).map((s) => s.layout)
const rejected = (c: { rejections(): { reason: string }[] }) =>
  c.rejections().map((r) => (r.reason === 'content' ? (r as { detail?: string }).detail : r.reason))

async function audits(s: Setup) {
  return s.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.targetId, s.id), eq(auditLog.action, 'room.damaged')))
}

describe('(1) at rules version 4 nothing changes', () => {
  test('the layout deck stays as it is; no version, no record', async () => {
    const s = await setup()
    await layoutDeck(s)
    const before = layouts(s.harness.room.document)
    const c = await reopen(s, SLIDES_RULES.html)
    expect(c.hello()).toMatchObject({ canEdit: true, frozen: false })
    expect(layouts(s.harness.room.document)).toEqual(before)
    expect(before).toEqual(['title', 'two_column', 'section'])
    expect(await rowsOf(s)).toHaveLength(0)
    expect(kvOf(s.harness).kvGet('slides:converted-from')).toBeNull()
    // 型の書き込みも、今までどおり通る。
    addSlide(c.doc, { layout: 'content', slots: { title: [para('v4 add')] } })
    await s.harness.settle()
    expect(c.rejections()).toEqual([])
  })
})

describe('(2)(3) at rules version 5 a layout deck is moved to HTML once, when the room opens', () => {
  test('every live slide becomes HTML with the same id, order, chapter and notes; the slots are emptied', async () => {
    const s = await setup()
    const { ids } = await layoutDeck(s)
    const before = shape(s.harness.room.document)
    const c = await reopen(s, HTML_ONLY)
    expect(c.hello()).toMatchObject({ canEdit: true, frozen: false, rulesOk: true })
    const doc = s.harness.room.document
    expect(layouts(doc)).toEqual(['html', 'html', 'html'])
    expect(shape(doc)).toEqual(before)
    expect(shape(c.doc)).toEqual(before)
    expect(hasLayoutSlides(doc)).toBe(false)
    // 文字は HTML に入った（隠れた欄は入らない）。
    expect(readSlideHtml(doc, ids[0]!)).toContain('Deck')
    expect(readSlideHtml(doc, ids[1]!)).toContain('Right')
    expect(readSlideHtml(doc, ids[2]!)).toContain('Three')
    expect(readSlideHtml(doc, ids[2]!)).not.toContain('x</')
    // 消したスライドに型の `:l` は残らない。ノート以外の欄は空。
    expect([undefined, { layout: 'html' }]).toContainEqual(slidesKv(doc).get(slideKey(ids[3]!, 'l')))
    for (const id of ids)
      for (const slot of TAB_SLOTS)
        if (slot !== 'notes' && doc.share.has(slotRootName(id, slot))) expect(readSlotNodes(doc, id, slot)).toEqual([])
    expect(readDeckCss(doc)).toContain(LAYOUT_CSS_MARKER)
    expect(JSON.parse(kvOf(s.harness).kvGet('slides:converted-from') ?? 'null')).toMatchObject({
      converted: 3,
    })
  })

  test('the version before moving keeps the layout deck; opening twice more writes no second version', async () => {
    const s = await setup()
    await layoutDeck(s)
    await reopen(s, HTML_ONLY)
    const rows = await rowsOf(s)
    expect(rows).toHaveLength(1)
    // 閉じた時の自動の写しがもうあれば、それが変える前の版（`onlyIfChanged`。2つ目を作らない）。
    expect(rows[0]).toMatchObject({ versionNo: 1 })
    expect(layouts(docFrom(await bytesOf(s, rows[0]!.storageKey)))).toEqual(['title', 'two_column', 'section'])
    const converted = kvOf(s.harness).kvGet('slides:converted-from')
    for (let i = 0; i < 2; i++) {
      const c = await reopen(s, HTML_ONLY)
      expect(c.hello()).toMatchObject({ canEdit: true })
    }
    expect(await rowsOf(s)).toHaveLength(1)
    expect(kvOf(s.harness).kvGet('slides:converted-from')).toBe(converted)
  })

  test('the move is kept in the audit log with the number of the version before it (5.5-5); no content', async () => {
    const s = await setup()
    await layoutDeck(s)
    await reopen(s, HTML_ONLY)
    await Promise.all(s.harness.state.waited.splice(0))
    const [before] = await rowsOf(s)
    const found = await s.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.targetId, s.id), eq(auditLog.action, SLIDES_CONVERTED_ACTION)))
    expect(found).toHaveLength(1)
    expect(found[0]!.detail).toMatchObject({ versionNo: before!.versionNo, converted: 3 })
    expect(JSON.stringify(found[0]!.detail)).not.toContain('Deck')
    expect(JSON.parse(kvOf(s.harness).kvGet('slides:converted-from') ?? 'null')).toMatchObject({
      versionNo: before!.versionNo,
    })
    expect(kvOf(s.harness).kvGet('slides:converted-from:pending')).toBeNull()
    // 開き直しても、2行目は書かない。
    await reopen(s, HTML_ONLY)
    await Promise.all(s.harness.state.waited.splice(0))
    expect(
      await s.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.targetId, s.id), eq(auditLog.action, SLIDES_CONVERTED_ACTION))),
    ).toHaveLength(1)
  })

  test('a new empty deck and an HTML-only deck open without a version or a record', async () => {
    const s = await setup()
    const c = await reopen(s, HTML_ONLY)
    expect(c.hello()).toMatchObject({ canEdit: true })
    expect(await rowsOf(s)).toHaveLength(0)
    expect(kvOf(s.harness).kvGet('slides:converted-from')).toBeNull()
  })
})

describe('(4) when moving cannot be done the deck is not changed; it opens read-only and the admins are told once', () => {
  async function expectBlocked(s: Setup, before: string[], cause: string) {
    const c = await reopen(s, HTML_ONLY)
    expect(c.hello()).toMatchObject({ frozen: true, canEdit: false })
    expect(layouts(s.harness.room.document)).toEqual(before)
    setSlotNodes(c.doc, readAllSlides(c.doc)[0]!.id, 'notes', [para('try')])
    await s.harness.settle()
    expect(rejected(c)).toEqual(['frozen'])
    await Promise.all(s.harness.state.waited.splice(0))
    const found = await audits(s)
    expect(found).toHaveLength(1)
    expect(found[0]!.detail).toMatchObject({ reason: 'slides_convert_failed', cause })
    // 組織の管理者と、デッキの持ち主（管理者でない）に1通ずつ（5.5-6）。
    const told = (await s.db.select().from(notifications).where(eq(notifications.artifactId, s.id))).map(
      (n) => n.recipientId,
    )
    expect(told).toContain(s.orgOwner)
    expect(told).toContain(s.owner)
    expect(new Set(told).size).toBe(told.length)
    // もう1度開いても、読むだけのまま。知らせは増えない。
    const again = await reopen(s, HTML_ONLY)
    expect(again.hello()).toMatchObject({ frozen: true })
    await Promise.all(s.harness.state.waited.splice(0))
    expect(await audits(s)).toHaveLength(1)
  }

  test('over the room limit (stored size)', async () => {
    const s = await setup()
    await layoutDeck(s)
    const before = layouts(s.harness.room.document)
    // 移した後の大きさ（共通の CSS と HTML のソースが増える）が上限を越える。今の中身は収まる。
    s.tuning.maxDocBytes = Y.encodeStateAsUpdate(s.harness.room.document).byteLength + 200
    await expectBlocked(s, before, 'too_large')
    // 上限を戻すと、次に開いたときに移る（読むだけの印も消える）。
    delete s.tuning.maxDocBytes
    const c = await reopen(s, HTML_ONLY)
    expect(c.hello()).toMatchObject({ frozen: false, canEdit: true })
    expect(layouts(s.harness.room.document)).toEqual(['html', 'html', 'html'])
    expect(kvOf(s.harness).kvGet('slides:convert-blocked')).toBeNull()
  })

  test('the text after moving does not match', async () => {
    const s = await setup()
    await layoutDeck(s)
    const before = layouts(s.harness.room.document)
    convertIo.compare = () => ({ ok: false, problems: ['text'], expected: [], actual: [] })
    await expectBlocked(s, before, 'text')
    expect(JSON.stringify((await audits(s))[0]!.detail)).not.toContain('Deck')
  })

  test('the version before moving cannot be saved', async () => {
    const s = await setup()
    await layoutDeck(s)
    const before = layouts(s.harness.room.document)
    snapshotIo.bucket = () => {
      throw new Error('R2 is down')
    }
    await expectBlocked(s, before, 'snapshot')
  })

  test('with the write freeze on, nothing is moved and nobody is told', async () => {
    const s = await setup()
    await layoutDeck(s)
    const before = layouts(s.harness.room.document)
    s.env.WRITE_FREEZE = '1'
    s.harness.env.WRITE_FREEZE = '1'
    const c = await reopen(s, HTML_ONLY)
    expect(c.hello()).toMatchObject({ frozen: true })
    expect(layouts(s.harness.room.document)).toEqual(before)
    await Promise.all(s.harness.state.waited.splice(0))
    expect(await audits(s)).toHaveLength(0)
    expect(await rowsOf(s)).toHaveLength(0)
  })

  test('going back to rules version 4 opens a blocked deck for editing again', async () => {
    const s = await setup()
    await layoutDeck(s)
    convertIo.compare = () => ({ ok: false, problems: ['text'], expected: [], actual: [] })
    expect((await reopen(s, HTML_ONLY)).hello()).toMatchObject({ frozen: true })
    const c = await reopen(s, SLIDES_RULES.html)
    expect(c.hello()).toMatchObject({ frozen: false, canEdit: true })
    expect(kvOf(s.harness).kvGet('slides:convert-blocked')).toBeNull()
  })
})

describe('(5) restoring the version before moving brings it back as HTML slides', () => {
  test('the restored deck is HTML, with the same ids, order, chapter and notes as that version', async () => {
    const s = await setup()
    const { ids } = await layoutDeck(s)
    const before = shape(s.harness.room.document)
    const c = await reopen(s, HTML_ONLY)
    // 移した後に直す（ノートと、1枚消す）。
    setSlotNodes(c.doc, ids[1]!, 'notes', [para('after')])
    deleteSlide(c.doc, ids[0]!)
    await s.harness.settle()
    expect(rejected(c)).toEqual([])
    expect(await ask(s.harness, s.id, restoreTo(s.owner, 1))).toMatchObject({ ok: true })
    for (const doc of [s.harness.room.document, c.doc]) {
      expect(layouts(doc)).toEqual(['html', 'html', 'html'])
      expect(shape(doc)).toEqual(before)
      expect(hasLayoutSlides(doc)).toBe(false)
    }
    expect(readSlideHtml(s.harness.room.document, ids[0]!)).toContain('Deck')
    // 戻した後も書ける（ノート）。
    setSlotNodes(c.doc, ids[1]!, 'notes', [para('again')])
    await s.harness.settle()
    expect(rejected(c)).toEqual([])
  })

  test('a version that cannot be moved is not restored (nothing changes)', async () => {
    const s = await setup()
    await layoutDeck(s)
    await reopen(s, HTML_ONLY)
    const now = shape(s.harness.room.document)
    convertIo.compare = () => ({ ok: false, problems: ['text'], expected: [], actual: [] })
    expect(await ask(s.harness, s.id, restoreTo(s.owner, 1))).toMatchObject({
      ok: false,
      detail: 'version_unreadable',
    })
    expect(shape(s.harness.room.document)).toEqual(now)
    expect(layouts(s.harness.room.document)).toEqual(['html', 'html', 'html'])
  })

  test('the restore update itself never writes a layout slide at version 5', async () => {
    const s = await setup()
    await layoutDeck(s)
    const layoutBytes = Y.encodeStateAsUpdate(s.harness.room.document)
    const current = new Y.Doc()
    cleanups.push(() => current.destroy())
    const update = slidesRestoreUpdate(current, layoutBytes, { htmlOnly: true })
    expect(update).not.toBeNull()
    Y.applyUpdate(current, update!)
    expect(layouts(current)).toEqual(['html', 'html', 'html'])
  })
})

describe('(6) a duplicated copy is moved too', () => {
  test('a copy of a layout version starts and is moved to HTML when it first opens', async () => {
    const s = await setup()
    await layoutDeck(s)
    expect(await ask(s.harness, s.id, manual(s.owner))).toMatchObject({ ok: true, versionNo: 1 })
    const [source] = await rowsOf(s)
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'slides' })
    await s.db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.id, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    s.tuning.slidesRules = HTML_ONLY
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { kind: 'slides', rules: HTML_ONLY })
    expect(c.hello()).toMatchObject({ canEdit: true, frozen: false })
    expect(layouts(copy.room.document)).toEqual(['html', 'html', 'html'])
    expect(layouts(c.doc)).toEqual(['html', 'html', 'html'])
    expect(shape(copy.room.document)).toEqual(shape(s.harness.room.document))
  })
})

describe('(7) the public link, version content and preview read a layout version as HTML at version 5', () => {
  async function layoutBytes() {
    const s = await setup()
    await layoutDeck(s)
    return Y.encodeStateAsUpdate(s.harness.room.document)
  }

  test('public link and version content', async () => {
    const bytes = await layoutBytes()
    const format = 'yjs-update-v1;rules=4'
    // 版 4 の本体: 型のまま。
    const v4 = readableContent('slides', format, bytes) as { slides: { layout: string }[]; css: string }
    expect(v4.slides.map((x) => x.layout)).toEqual(['title', 'two_column', 'section'])
    htmlOnlyGate()
    const pub = readableContent('slides', format, bytes) as { slides: { layout: string; html?: string }[]; css: string }
    expect(pub.slides.map((x) => x.layout)).toEqual(['html', 'html', 'html'])
    expect(pub.slides[0]!.html).toContain('Deck')
    expect(pub.css).toContain(LAYOUT_CSS_MARKER)
    const content = VERSION_READERS.slides!(bytes) as unknown as { slides: { layout: string }[] }
    expect(content.slides.map((x) => x.layout)).toEqual(['html', 'html', 'html'])
  })

  test('a version that cannot be moved is not shown as layout slides: the read path fails as unreadable (5.5-7)', async () => {
    const bytes = await layoutBytes()
    htmlOnlyGate()
    convertIo.compare = () => ({ ok: false, problems: ['text'], expected: [], actual: [] })
    expect(() => readableContent('slides', 'yjs-update-v1;rules=4', bytes)).toThrow(SlidesReadConvertError)
    expect(readVersionContent('slides', 'yjs-update-v1;rules=4', bytes)).toEqual({ ok: false, reason: 'unreadable' })
    expect(() => visibleSlideImageRefs(bytes)).toThrow(SlidesReadConvertError)
    expect(buildPreview('slides', docFrom(bytes))).toBeNull()
  })

  test('the preview of an HTML slide has the title and the first text; a layout deck at version 5 too (the doc is not changed)', async () => {
    const bytes = await layoutBytes()
    const doc = docFrom(bytes)
    expect(buildPreview('slides', doc)).toMatchObject({ layout: 'title', count: 3 })
    htmlOnlyGate()
    const p = buildPreview('slides', doc)
    expect(p).toMatchObject({
      kind: 'slides',
      layout: 'html',
      count: 3,
      slots: [
        { slot: 'title', lines: [{ s: 'Deck' }] },
        { slot: 'body', lines: [{ s: 'Sub' }] },
      ],
    })
    expect(layouts(doc)).toEqual(['title', 'two_column', 'section'])
    // HTML のスライドの下見（版 4 でも）。
    closeHtmlGate()
    const html = docFrom(bytes)
    expect(convertLayoutSlides(html).ok).toBe(true)
    expect(buildPreview('slides', html)).toMatchObject({ layout: 'html', count: 3 })
  })
})

describe('(8) at version 5 layout writes are refused', () => {
  test('adding a layout slide, setting a layout, and writing a slot are refused; notes and HTML pass', async () => {
    const s = await setup()
    const { ids } = await layoutDeck(s)
    const c = await reopen(s, HTML_ONLY)
    addSlide(c.doc, { layout: 'content', slots: { title: [para('new')] } })
    await s.harness.settle()
    expect(rejected(c)).toContain('slides.layout-retired')
    const d = await s.harness.connect(s.editor, { kind: 'slides', rules: HTML_ONLY })
    // 型の名前の `:l` を直に書く（画面の関数は HTML のスライドの型を替えさせない）。
    slidesKv(d.doc).set(slideKey(ids[0]!, 'l'), { layout: 'content' })
    await s.harness.settle()
    expect(rejected(d)).toEqual(['slides.layout-retired'])
    const e = await s.harness.connect(s.editor, { kind: 'slides', rules: HTML_ONLY })
    // 消したスライドの欄（版 4 までなら受けて片づけた）も、版 5 では断る。
    setSlotNodes(e.doc, ids[3]!, 'title', [para('ghost')])
    await s.harness.settle()
    expect(rejected(e)).toEqual(['slides.layout-retired'])
    const f = await s.harness.connect(s.editor, { kind: 'slides', rules: HTML_ONLY })
    setSlotNodes(f.doc, ids[1]!, 'notes', [para('notes pass')])
    addSlide(f.doc, { layout: 'html', html: '<h1>New</h1>' })
    await s.harness.settle()
    expect(rejected(f)).toEqual([])
    expect(layouts(s.harness.room.document)).toEqual(['html', 'html', 'html', 'html'])
  })

  test('the conversion builder leaves the doc untouched when a limit is over', () => {
    const doc = new Y.Doc()
    cleanups.push(() => doc.destroy())
    createDeck(doc, [{ layout: 'title', slots: { title: [para('A')] } }])
    const before = Y.encodeStateAsUpdate(doc)
    expect(convertLayoutSlides(doc, { ...CONVERT_HTML_LIMITS, html: 10 })).toMatchObject({
      ok: false,
      cause: 'html_too_long',
      slides: [1],
    })
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    expect(slidesHtmlUpdate(doc, { ...CONVERT_HTML_LIMITS, structs: 1 })).toMatchObject({
      ok: false,
      cause: 'too_large',
    })
    expect(layouts(doc)).toEqual(['title'])
  })
})
