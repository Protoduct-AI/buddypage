// TP-2: ページの部屋（検査、断られた接続だけが止まる、上限、改訂番号、読む口）。SPEC v07 4.3・4.7 の TP-2 の行。
// 版・復元・写しの部屋は page-versions.test.ts。検査の関数そのものは check.test.ts。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { PAGE_FORMAT_FIELD, PAGE_LIMITS, PAGE_META_KEY, PAGE_RULES_TARGET, PAGE_SOURCE_KEY } from '@app/shared'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { makeDb } from '../test/harness'
import { readPage } from './content'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []
const scratch: Y.Doc[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
  for (const d of scratch.splice(0)) d.destroy()
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string, opts: { rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'page', ...opts })
  return { ...cast, db, id, harness, connect }
}

const src = (doc: Y.Doc) => doc.getText(PAGE_SOURCE_KEY)
const meta = (doc: Y.Doc) => doc.getMap(PAGE_META_KEY)
const roomDoc = (h: RoomHarness) => h.room.document
const refused = (c: FakeClient) => c.rejections().map((r) => r.reason)
const details = (c: FakeClient) => c.rejections().map((r) => r.detail)

async function read(h: RoomHarness, id: string, userId: string) {
  const res = await h.state.event(
    () =>
      h.room.fetch(
        new Request(`http://room${ROOM_PATH.read}`, {
          method: 'GET',
          headers: { [ROOM_HEADER.name]: id, [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: 'page' },
        }),
      ),
    { reply: true },
  )
  await h.settle()
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** 2人がつながり、1人が HTML のページを書いた所。 */
async function twoPeople(tuning: Partial<RoomTuning> = {}) {
  const s = await setup(tuning)
  const a = await s.connect(s.owner)
  const b = await s.connect(s.editor)
  a.doc.transact(() => {
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'html')
    src(a.doc).insert(0, '<h1>Hello</h1>')
  })
  await s.harness.settle()
  return { ...s, a, b }
}

/**
 * 部屋と同じ中身を持つ、行儀の悪い画面の手元（根の型を自由に決められる）。`build` で書いた分だけを更新にして返す。
 * 部屋の項目の続き（親を名指ししない項目）を作れる。
 */
function crafted(h: RoomHarness, build: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc()
  scratch.push(doc)
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(roomDoc(h)))
  const before = Y.encodeStateVector(doc)
  build(doc)
  return Y.encodeStateAsUpdate(doc, before)
}

/** 何も無い手元で作った更新。 */
function fresh(build: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc()
  scratch.push(doc)
  build(doc)
  return Y.encodeStateAsUpdate(doc)
}

describe('writing a page', () => {
  test('an editor writes the source and the format; the other person sees it; the rules version is the page one', async () => {
    const { harness, a, b } = await twoPeople()
    expect(a.hello()).toMatchObject({ kind: 'page', canEdit: true, rulesVersion: PAGE_RULES_TARGET, rulesOk: true })
    expect(readPage(roomDoc(harness))).toEqual({ format: 'html', source: '<h1>Hello</h1>' })
    expect(readPage(b.doc)).toEqual(readPage(roomDoc(harness)))
    // ふつうの編集: 2人が同時に打つ、消す、形を替える（4つとも）。どれも断られない。
    src(a.doc).insert(4, ' id="x"')
    src(b.doc).insert(src(b.doc).length, '\n<p>日本語 😀</p>')
    src(a.doc).delete(0, 1)
    for (const f of ['react', 'svg', 'mermaid', 'html'] as const) meta(b.doc).set(PAGE_FORMAT_FIELD, f)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(refused(b)).toEqual([])
    expect(readPage(a.doc)).toEqual(readPage(roomDoc(harness)))
    expect(readPage(b.doc)).toEqual(readPage(roomDoc(harness)))
    expect(readPage(roomDoc(harness)).source).toContain('日本語 😀')
  })

  test('a viewer connects read-only; an old screen with the wrong rules version may not write', async () => {
    const { harness, connect, viewer, editor } = await twoPeople()
    const v = await connect(viewer)
    expect(v.hello()).toMatchObject({ kind: 'page', canEdit: false })
    src(v.doc).insert(0, 'x')
    const old = await connect(editor, { rules: 1 })
    expect(old.hello()).toMatchObject({ canEdit: false, rulesOk: false })
    src(old.doc).insert(0, 'y')
    await harness.settle()
    expect(refused(v)).toEqual(['read-only'])
    expect(refused(old)).toEqual(['rules-mismatch'])
    expect(readPage(roomDoc(harness)).source).toBe('<h1>Hello</h1>')
  })

  test('a page without a format reads as html', async () => {
    const s = await setup()
    const a = await s.connect(s.owner)
    src(a.doc).insert(0, 'plain')
    await s.harness.settle()
    expect(refused(a)).toEqual([])
    expect(readPage(roomDoc(s.harness))).toEqual({ format: 'html', source: 'plain' })
  })

  test('a person may remove the format (it reads as html again)', async () => {
    const { harness, a } = await twoPeople()
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'svg')
    await harness.settle()
    meta(a.doc).delete(PAGE_FORMAT_FIELD)
    await harness.settle()
    expect(refused(a)).toEqual([])
    expect(readPage(roomDoc(harness)).format).toBe('html')
  })
})

describe('refused updates (only the sender stops; the room and the other person are unchanged)', () => {
  /** 断られる更新の作り方と、断る決まり。 */
  const cases: [string, (h: RoomHarness) => Uint8Array, string][] = [
    [
      'a format that is not one of the four',
      () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, 'python')),
      'page.bad-format',
    ],
    ['a format in capitals', () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, 'HTML')), 'page.bad-format'],
    ['a format that is a number', () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, 3)), 'page.bad-format'],
    [
      'a format that is an object',
      () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, { f: 'html' })),
      'page.bad-format',
    ],
    ['a format that is null', () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, null)), 'page.bad-format'],
    [
      'a format that is a nested map',
      () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, new Y.Map())),
      'page.content-type',
    ],
    [
      'a format that is bytes',
      () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, new Uint8Array([1]))),
      'page.content-type',
    ],
    ['another key in the page map', () => fresh((d) => meta(d).set('title', 'html')), 'page.unknown-key'],
    ['a list in the page root', () => fresh((d) => d.getArray(PAGE_META_KEY).push(['html'])), 'page.list-entry'],
    ['text in the page root', () => fresh((d) => d.getText(PAGE_META_KEY).insert(0, 'html')), 'page.list-entry'],
    ['another root', () => fresh((d) => d.getText('body').insert(0, 'x')), 'page.unknown-root'],
    ['the source as a map', () => fresh((d) => d.getMap(PAGE_SOURCE_KEY).set('x', 'y')), 'page.unknown-key'],
    [
      'the source as a map with the format key',
      () => fresh((d) => d.getMap(PAGE_SOURCE_KEY).set(PAGE_FORMAT_FIELD, 'html')),
      'page.map-entry',
    ],
    [
      'the source as a list of values',
      () => fresh((d) => d.getArray(PAGE_SOURCE_KEY).push(['html'])),
      'page.content-type',
    ],
    [
      'the source as an XML fragment',
      () => fresh((d) => d.getXmlFragment(PAGE_SOURCE_KEY).insert(0, [new Y.XmlText('x')])),
      'page.content-type',
    ],
    ['formatted text in the source', () => fresh((d) => src(d).insert(0, 'bold', { bold: true })), 'page.content-type'],
    ['an embed in the source', () => fresh((d) => src(d).insertEmbed(0, { image: 'x' })), 'page.content-type'],
    ['a nested type in the source', () => fresh((d) => src(d).insertEmbed(0, new Y.Map())), 'page.content-type'],
    ['a sub document', () => fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, new Y.Doc())), 'page.content-type'],
    [
      // 親を名指ししない続きの項目（部屋の文字の後ろに続く値）。当てる前には親が分からず、写しで断る。
      'a value continuing the source text (the source taken as a list)',
      (h) => crafted(h, (d) => d.getArray(PAGE_SOURCE_KEY).insert(1, ['html'])),
      'page.content-type',
    ],
  ]

  test.each(cases)('%s', async (_name, make, rule) => {
    const { harness, a, b } = await twoPeople()
    const before = readPage(roomDoc(harness))
    const rev = (await harness.room.look()).store.rev
    a.sendUpdate(make(harness))
    await harness.settle()
    expect(refused(a)).toEqual(['content'])
    expect(details(a)).toEqual([rule])
    expect(readPage(roomDoc(harness))).toEqual(before)
    expect((await harness.room.look()).store.rev).toBe(rev)
    // 断られていない人は、続けて書ける。
    src(b.doc).insert(0, '<!-- ok -->')
    await harness.settle()
    expect(refused(b)).toEqual([])
    expect(readPage(roomDoc(harness)).source).toBe(`<!-- ok -->${before.source}`)
  })

  test('the same updates are refused when the room writes them (agent edits, restore and copy use this path)', async () => {
    const { harness } = await twoPeople()
    for (const [, make, rule] of cases) {
      const r = harness.room.roomUpdate(make(harness))
      expect(r).toMatchObject({ ok: false, reason: 'content', detail: rule })
    }
    expect(readPage(roomDoc(harness)).source).toBe('<h1>Hello</h1>')
  })

  test('an item hanging on an item the room has not seen is refused (nothing waits in the room)', async () => {
    const { harness, a } = await twoPeople()
    const doc = new Y.Doc()
    scratch.push(doc)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(roomDoc(harness)))
    src(doc).insert(0, 'first ')
    const middle = Y.encodeStateVector(doc)
    src(doc).insert(3, 'second ')
    // 2つ目だけを送る（1つ目を隣にしている）。
    a.sendUpdate(Y.encodeStateAsUpdate(doc, middle))
    await harness.settle()
    expect(details(a)).toEqual(['page.unresolved'])
    expect(readPage(roomDoc(harness)).source).toBe('<h1>Hello</h1>')
    expect(roomDoc(harness).store.pendingStructs).toBeNull()
  })

  test('deleting items the room has not seen is refused', async () => {
    const { harness, a } = await twoPeople()
    const other = new Y.Doc()
    scratch.push(other)
    src(other).insert(0, 'abc')
    const ds = Y.encodeStateAsUpdate(other)
    const only = new Y.Doc()
    scratch.push(only)
    Y.applyUpdate(only, ds)
    const sv = Y.encodeStateVector(only)
    src(only).delete(0, 3)
    // 消した印だけ（項目は送らない）。
    const update = Y.encodeStateAsUpdate(only, sv)
    a.sendUpdate(update)
    await harness.settle()
    // TC-9 の後は、種類の検査より前に、部屋の検査（ほかの人のまだ無い番号を消す印）が断る。
    expect(details(a)).toEqual(['room.future-delete'])
    expect(roomDoc(harness).store.pendingDs).toBeNull()
  })

  test('the room path (agent edits, restore, copy) refuses a delete mark for items the room has not seen, with the page check itself', async () => {
    const { harness } = await twoPeople()
    const other = new Y.Doc()
    scratch.push(other)
    src(other).insert(0, 'abc')
    const only = new Y.Doc()
    scratch.push(only)
    Y.applyUpdate(only, Y.encodeStateAsUpdate(other))
    const sv = Y.encodeStateVector(only)
    src(only).delete(0, 3)
    // 部屋の更新は人の番号の検査を通らないので、ページの検査（pendingDs）が断る。
    const r = harness.room.roomUpdate(Y.encodeStateAsUpdate(only, sv))
    expect(r).toMatchObject({ ok: false, reason: 'content', detail: 'page.unresolved' })
    expect(roomDoc(harness).store.pendingDs).toBeNull()
    expect(readPage(roomDoc(harness)).source).toBe('<h1>Hello</h1>')
  })
})

describe('the source size limit (UTF-8 bytes)', () => {
  test('a small limit: exactly at the limit passes, one byte over is refused; multi-byte letters count as their bytes', async () => {
    const s = await setup({ maxPageSourceBytes: 100 })
    const a = await s.connect(s.owner)
    src(a.doc).insert(0, 'x'.repeat(100))
    await s.harness.settle()
    expect(refused(a)).toEqual([])
    const b = await s.connect(s.editor)
    src(b.doc).insert(0, 'y')
    await s.harness.settle()
    expect(details(b)).toEqual(['page.too-large'])
    expect(readPage(s.harness.room.document).source).toBe('x'.repeat(100))
    // 消してから、日本語（1字 3 バイト）で 33 字 = 99 バイトは通り、34 字 = 102 バイトは断る。
    const c = await s.connect(s.owner)
    c.doc.transact(() => {
      src(c.doc).delete(0, 100)
      src(c.doc).insert(0, '日'.repeat(33))
    })
    await s.harness.settle()
    expect(refused(c)).toEqual([])
    const d = await s.connect(s.editor)
    src(d.doc).insert(0, '日')
    await s.harness.settle()
    expect(details(d)).toEqual(['page.too-large'])
    // 絵文字（UTF-16 で2字、UTF-8 で 4 バイト）: 99 + 4 > 100。
    const e = await s.connect(s.editor)
    src(e.doc).insert(0, '😀')
    await s.harness.settle()
    expect(details(e)).toEqual(['page.too-large'])
  })

  test('the default limit is 1 MiB of source: two writes of 600 KB, the second is refused', async () => {
    expect(PAGE_LIMITS.sourceBytes).toBe(1024 * 1024)
    const s = await setup()
    const a = await s.connect(s.owner)
    src(a.doc).insert(0, 'a'.repeat(600 * 1024))
    await s.harness.settle()
    expect(refused(a)).toEqual([])
    const b = await s.connect(s.editor)
    src(b.doc).insert(0, 'b'.repeat(600 * 1024))
    await s.harness.settle()
    expect(details(b)).toEqual(['page.too-large'])
    expect(readPage(s.harness.room.document).source.length).toBe(600 * 1024)
    // 消した文字は数えない: 消してから書き直せる。
    const c = await s.connect(s.owner)
    c.doc.transact(() => {
      src(c.doc).delete(0, 600 * 1024)
      src(c.doc).insert(0, 'c'.repeat(1024 * 1024))
    })
    // 1通 1 MiB の上限があるので、この更新は送れない形になる（どちらで断っても、部屋は変わらない）。
    await s.harness.settle()
    expect(readPage(s.harness.room.document).source.length).toBeLessThanOrEqual(1024 * 1024)
  })
})

describe('revision numbers and the read port', () => {
  test('the read port returns format, source, bytes and the last numbers of the page, its source and its format', async () => {
    const { harness, id, a, b, viewer } = await twoPeople()
    const first = await read(harness, id, viewer)
    expect(first.status).toBe(200)
    const rev1 = (await harness.room.look()).store.rev
    expect(first.body).toMatchObject({
      ok: true,
      kind: 'page',
      rulesVersion: PAGE_RULES_TARGET,
      format: 'html',
      source: '<h1>Hello</h1>',
      sourceBytes: 14,
      pageRev: rev1,
      sourceRev: rev1,
      formatRev: rev1,
      capacity: expect.objectContaining({ level: 'ok' }),
    })
    // ソースだけ変える: ソースとページの番号が進み、形の番号は残る。
    src(b.doc).insert(0, '<!doctype html>')
    await harness.settle()
    const rev2 = (await harness.room.look()).store.rev
    expect(rev2).toBeGreaterThan(rev1)
    expect((await read(harness, id, viewer)).body).toMatchObject({ pageRev: rev2, sourceRev: rev2, formatRev: rev1 })
    // 形だけ変える。
    meta(a.doc).set(PAGE_FORMAT_FIELD, 'react')
    await harness.settle()
    const rev3 = (await harness.room.look()).store.rev
    expect((await read(harness, id, viewer)).body).toMatchObject({
      format: 'react',
      pageRev: rev3,
      sourceRev: rev2,
      formatRev: rev3,
    })
    // 断られた更新は、番号を進めない。
    a.sendUpdate(fresh((d) => meta(d).set(PAGE_FORMAT_FIELD, 'python')))
    await harness.settle()
    expect((await read(harness, id, viewer)).body).toMatchObject({ format: 'react', pageRev: rev3 })
  })

  test('the read port of an empty page', async () => {
    const s = await setup()
    const r = await read(s.harness, s.id, s.owner)
    expect(r.body).toMatchObject({ kind: 'page', format: 'html', source: '', sourceBytes: 0, pageRev: 0 })
  })

  test('the source is returned as text, not changed (the room does not clean it; the frame is the guard)', async () => {
    const s = await setup()
    const a = await s.connect(s.owner)
    const nasty = '<script>parent.location="https://evil.example"</script><img src=x onerror=alert(1)>'
    src(a.doc).insert(0, nasty)
    await s.harness.settle()
    expect(refused(a)).toEqual([])
    expect((await read(s.harness, s.id, s.owner)).body.source).toBe(nasty)
  })
})
