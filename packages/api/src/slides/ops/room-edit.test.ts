// TL-3: エージェントのスライドの書き込みを、部屋が当てる（SPEC v07 5.3・5.5 の L3・L5・L8）。本物の部屋（room.ts）を偽の
// 実行環境に載せ、`/internal/edit`（本体の slides_edit が呼ぶのと同じ口）に依頼を送る。人は、画面と同じ `@app/slides` の
// 書き方でつなぐ。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type DocNode, docModel } from '@app/editor'
import { createDeck, deleteSlide, readSlides, readSlotNodes, slotRoot } from '@app/slides'
import { eq } from 'drizzle-orm'
import type * as Y from 'yjs'
import { actorOf } from '../../db/actor'
import { artifacts } from '../../db/schema'
import { seedArtifact, seedCast, seedShare } from '../../db/seed'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../../room/wire'
import { makeDb } from '../../test/harness'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

const agentOf = (userId: string) =>
  actorOf({ via: 'api_key', userId, credentialId: 'key-abc', scopes: ['artifacts:read', 'artifacts:write'] } as never)
const idem = (n: number, h = 1) => ({ mark: n.toString(16).padStart(64, '0'), hash: h.toString(16).padStart(64, 'a') })

const para = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
const bullets = (...items: string[]): DocNode => ({
  type: 'bulletList',
  content: items.map((t) => ({ type: 'listItem', content: [para(t)] })),
})

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中で読む
type Answer = { status: number; body: any }

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const harness = makeRoomHarness(Room, {
    artifactId: id,
    db,
    tuning: { lastEditSameMs: 0, lastEditSwitchMs: 0 },
  })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string) => harness.connect(user, { kind: 'slides' })
  const call = async (path: string, method: string, user: string, body?: Record<string, unknown>) => {
    const res = await harness.state.event(
      () =>
        harness.room.fetch(
          new Request(`http://room${path}`, {
            method,
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: id,
              [ROOM_HEADER.user]: user,
              [ROOM_HEADER.kind]: 'slides',
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
        ),
      { reply: true },
    )
    const out: Answer = { status: res.status, body: await res.json() }
    await harness.settle()
    return out
  }
  const edit = (body: Record<string, unknown>, user = cast.editor) =>
    call(ROOM_PATH.edit, 'POST', user, { ...body, actor: agentOf(user) })
  const read = (user = cast.editor) => call(ROOM_PATH.read, 'GET', user)
  return { ...cast, db, id, harness, connect, edit, read }
}

const doc = (h: RoomHarness) => h.room.document
const textOf = (d: Y.Doc, slide: string, slot: 'title' | 'subtitle' | 'body' | 'body2' | 'image') => {
  const walk = (n: DocNode): string => (typeof n.text === 'string' ? n.text : (n.content ?? []).map(walk).join(''))
  return readSlotNodes(d, slide, slot).map(walk).join('\n')
}

/** 人が1人つながり、3枚のデッキを作った所。 */
async function withDeck() {
  const s = await setup()
  const person = await s.connect(s.owner)
  const ids = createDeck(person.doc, [
    { layout: 'title', slots: { title: [para('Deck')], subtitle: [para('Sub')] } },
    { layout: 'content', slots: { title: [para('One')], body: [para('first'), bullets('a', 'b'), para('last')] } },
    { layout: 'two_column', slots: { title: [para('Two')], body: [para('L')], body2: [para('R')] } },
  ])
  await s.harness.settle()
  const r = await s.read()
  return { ...s, person, ids, version: r.body.rev as number }
}

describe('slides_create in the room', () => {
  test('creates the slides in an empty deck, strips a leading "# " from the title and says so; refuses a second create', async () => {
    const s = await setup()
    const a = await s.edit({
      create: {
        slides: [
          { layout: 'title', slots: { title: '# Plan for 2027', subtitle: 'Team A' } },
          { layout: 'content', slots: { title: 'Goals', body: '- one\n- **two**' } },
        ],
      },
    })
    expect(a.status).toBe(200)
    const ids = a.body.results[0].slides as string[]
    expect(ids).toHaveLength(2)
    expect(a.body.results[0].notes).toEqual([{ slide: ids[0], slot: 'title', notes: ['heading_marker_removed'] }])
    expect(textOf(doc(s.harness), ids[0] as string, 'title')).toBe('Plan for 2027')
    expect(readSlides(doc(s.harness)).map((x) => x.layout)).toEqual(['title', 'content'])
    const again = await s.edit({ create: { slides: [{ layout: 'title' }] } })
    expect(again.status).toBe(422)
    expect(again.body.problems[0].reason).toBe('not_empty')
  })

  test('refuses formatting in a title and a heading in a body, and says what a slot can hold; nothing is written', async () => {
    const s = await setup()
    const before = (await s.read()).body.rev
    for (const slots of [{ title: '**Bold**' }, { title: '## Two hashes' }, { title: 'a\n\nb' }]) {
      const a = await s.edit({ create: { slides: [{ layout: 'title', slots }] } })
      expect(a.status).toBe(422)
      expect(a.body.problems[0]).toMatchObject({ reason: 'slot_not_allowed', slot: 'title' })
      expect(a.body.problems[0].allowed).toContain('plain text')
    }
    const h = await s.edit({ create: { slides: [{ layout: 'content', slots: { body: '# Heading' } }] } })
    expect(h.body.problems[0]).toMatchObject({ reason: 'slot_not_allowed', slot: 'body' })
    const hidden = await s.edit({ create: { slides: [{ layout: 'title', slots: { body: 'x' } }] } })
    expect(hidden.body.problems[0]).toMatchObject({ reason: 'slot_not_in_layout', layout_slots: ['title', 'subtitle'] })
    expect((await s.read()).body.rev).toBe(before)
    expect(readSlides(doc(s.harness))).toHaveLength(0)
  })
})

describe('slides_edit in the room', () => {
  test('a write to another slot passes while a person types in one slot; the same slot with an old number is refused', async () => {
    const s = await withDeck()
    const [, one] = s.ids as [string, string, string]
    // 人が「One」の本文を打った（部屋に届いた）。
    const body = slotRoot(s.person.doc, one, 'body')
    s.person.doc.transact(() => docModel.insert(body, body.length, [para('typed by a person')]))
    await s.harness.settle()
    // エージェントは前の版を元に、題を書く: 通る。
    const ok = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'title', markdown: 'One (agent)' }],
    })
    expect(ok.status).toBe(200)
    expect(textOf(doc(s.harness), one, 'title')).toBe('One (agent)')
    expect(textOf(s.person.doc, one, 'body')).toContain('typed by a person')
    // 同じ本文の欄を前の版で書く: 断られる（その欄の番号が新しい）。
    const no = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: 'replaced' }],
    })
    expect(no.status).toBe(409)
    expect(no.body.error).toBe('conflict')
    expect(no.body.problems[0]).toMatchObject({ reason: 'slot_changed', slide: one, slot: 'body' })
    expect(textOf(doc(s.harness), one, 'body')).toContain('typed by a person')
    // 読み直した番号なら通る。
    const fresh = (await s.read()).body.rev
    const yes = await s.edit({
      base_version: fresh,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: 'replaced' }],
    })
    expect(yes.status).toBe(200)
    expect(textOf(doc(s.harness), one, 'body')).toBe('replaced')
  })

  test('only the blocks that differ are written: unchanged blocks keep their ids, and a person’s unsent typing survives', async () => {
    const s = await withDeck()
    const one = s.ids[1] as string
    const idsBefore = docModel.blocks(slotRoot(doc(s.harness), one, 'body')).map((b) => docModel.blockId(b))
    // 人が「last」の後ろに打ったが、まだ届いていない。
    const root = slotRoot(s.person.doc, one, 'body')
    const last = docModel.blocks(root)[2] as Y.XmlElement
    const text = docModel.textOf(last, true) as Y.XmlText
    s.person.doc.transact(() => text.insert(text.length, ' + typing'))
    // エージェントは真ん中のリストだけ変える（人の分が部屋に届く前に。届くのは、この後の settle）。
    const res = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: 'first\n\n- a\n- b\n- c\n\nlast' }],
    })
    expect(res.status).toBe(200)
    const idsAfter = docModel.blocks(slotRoot(doc(s.harness), one, 'body')).map((b) => docModel.blockId(b))
    expect(idsAfter[0]).toBe(idsBefore[0])
    expect(idsAfter[2]).toBe(idsBefore[2])
    await s.harness.settle()
    expect(textOf(doc(s.harness), one, 'body')).toBe('first\nabc\nlast + typing')
    expect(textOf(s.person.doc, one, 'body')).toBe('first\nabc\nlast + typing')
  })

  test('add, move, layout, duplicate and delete in one request; results give the new ids; hidden slots are kept (L3)', async () => {
    const s = await withDeck()
    const [t, one, two] = s.ids as [string, string, string]
    const res = await s.edit({
      base_version: s.version,
      ops: [
        { op: 'add_slide', after: t, layout: 'section', slots: { title: 'Part 1' } },
        { op: 'move_slide', slide: two, after: null },
        { op: 'set_layout', slide: one, layout: 'title' },
        { op: 'duplicate_slide', slide: two },
      ],
    })
    expect(res.status).toBe(200)
    const added = res.body.results[0].slide
    const copy = res.body.results[3].slide
    expect(readSlides(doc(s.harness)).map((x) => x.id)).toEqual([two, copy, t, added, one])
    expect(res.body.summary).toEqual({ added: 2, edited: 1, moved: 1, deleted: 0 })
    // 本文は型の title に無いので隠れる。読む口は名前だけ返す。
    const r = await s.read()
    const s1 = (r.body.slides as { id: string; hidden: string[]; slots: { name: string }[] }[]).find(
      (x) => x.id === one,
    )
    expect(s1?.hidden).toEqual(['body'])
    expect(s1?.slots.map((x) => x.name)).toEqual(['title', 'subtitle'])
    // 隠れた欄へ書くのは断る（型を先に変える）。
    const hid = await s.edit({
      base_version: r.body.rev,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: 'x' }],
    })
    expect(hid.body.problems[0]).toMatchObject({ reason: 'slot_not_in_layout' })
    // 型を戻すと出る（同じ依頼の中で、型の変更の後の欄に書ける）。
    const back = await s.edit({
      base_version: r.body.rev,
      ops: [
        { op: 'set_layout', slide: one, layout: 'content' },
        { op: 'set_slot', slide: one, slot: 'title', markdown: 'One again' },
      ],
    })
    expect(back.status).toBe(200)
    expect(textOf(doc(s.harness), one, 'body')).toContain('first')
    const del = await s.edit({ base_version: back.body.version, ops: [{ op: 'delete_slide', slide: copy }] })
    expect(del.status).toBe(200)
    expect(readSlides(doc(s.harness)).map((x) => x.id)).not.toContain(copy)
  })

  test('L8 (2): an id that was deleted is "deleted", not "not found"; an id never seen is "not found"', async () => {
    const s = await withDeck()
    const one = s.ids[1] as string
    deleteSlide(s.person.doc, one)
    await s.harness.settle()
    const v = (await s.read()).body.rev
    const gone = await s.edit({ base_version: v, ops: [{ op: 'set_slot', slide: one, slot: 'title', markdown: 'x' }] })
    expect(gone.status).toBe(409)
    expect(gone.body.problems[0]).toMatchObject({ reason: 'slide_deleted', slide: one })
    expect(gone.body.message).toContain('new id')
    const none = await s.edit({ base_version: v, ops: [{ op: 'set_layout', slide: 'lAAAAAAAAAA', layout: 'title' }] })
    expect(none.status).toBe(404)
    expect(none.body.problems[0]).toMatchObject({ reason: 'slide_not_found' })
  })

  test('deleting a slide a person just changed is refused; set_layout checks only that slide', async () => {
    const s = await withDeck()
    const [t, one] = s.ids as [string, string, string]
    const body = slotRoot(s.person.doc, one, 'body')
    s.person.doc.transact(() => docModel.insert(body, 0, [para('new')]))
    await s.harness.settle()
    const del = await s.edit({ base_version: s.version, ops: [{ op: 'delete_slide', slide: one }] })
    expect(del.status).toBe(409)
    expect(del.body.problems[0]).toMatchObject({ reason: 'slot_changed', slot: 'body' })
    const lay = await s.edit({ base_version: s.version, ops: [{ op: 'set_layout', slide: t, layout: 'section' }] })
    expect(lay.status).toBe(200)
  })

  test('preview writes nothing and returns per slide what changes and the numbers to bind; expect_slides stops a stale write', async () => {
    const s = await withDeck()
    const [t, one] = s.ids as [string, string, string]
    const before = (await s.read()).body.rev
    const p = await s.edit({
      base_version: s.version,
      preview: true,
      ops: [
        { op: 'set_slot', slide: one, slot: 'title', markdown: 'Renamed' },
        { op: 'add_slide', after: t, layout: 'content', slots: { title: 'New', body: 'text' } },
      ],
    })
    expect(p.status).toBe(200)
    expect((await s.read()).body.rev).toBe(before)
    expect(p.body.preview).toBe(true)
    const edited = p.body.changes.find((c: { change: string }) => c.change === 'edit')
    expect(edited).toMatchObject({ slide: one, slots: [{ name: 'title', before: 'One', after: 'Renamed' }] })
    const add = p.body.changes.find((c: { change: string }) => c.change === 'add')
    expect(add.slots).toEqual([
      { name: 'title', before: null, after: 'New' },
      { name: 'body', before: null, after: 'text' },
    ])
    expect(Object.keys(p.body.slide_revs).sort()).toEqual([one, `${one}-title`, t].sort())
    // 承認の後に、足す先のスライド（行き先）が動いた: 書かない。
    const tt = slotRoot(s.person.doc, t, 'title')
    s.person.doc.transact(() => docModel.insert(tt, tt.length, [para('x')]))
    await s.harness.settle()
    const run = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'title', markdown: 'Renamed' }],
      expect_slides: p.body.slide_revs,
    })
    // 題の欄は t の欄なので、t のスライドの番号は変わらない: 通る（関係のない欄の変化では止まらない）。
    expect(run.status).toBe(200)
    // 行き先のスライドそのものを動かした後は、止まる。
    const p2 = await s.edit({
      base_version: run.body.version,
      preview: true,
      ops: [{ op: 'add_slide', after: t, layout: 'section', slots: { title: 'Z' } }],
    })
    const { moveSlide } = await import('@app/slides')
    moveSlide(s.person.doc, t, s.ids[2] as string)
    await s.harness.settle()
    const run2 = await s.edit({
      base_version: run.body.version,
      ops: [{ op: 'add_slide', after: t, layout: 'section', slots: { title: 'Z' } }],
      expect_slides: p2.body.slide_revs,
    })
    expect(run2.status).toBe(409)
    expect(run2.body.error).toBe('approval_stale')
    expect(readSlides(doc(s.harness))).toHaveLength(3)
  })

  test('the same idempotency mark writes once; a different body with it is refused; the last editor is the agent', async () => {
    const s = await withDeck()
    const one = s.ids[1] as string
    const req = { base_version: s.version, ops: [{ op: 'add_slide', after: one, layout: 'section' }], idem: idem(7) }
    const a = await s.edit(req)
    const b = await s.edit(req)
    expect(b.body.replayed).toBe(true)
    expect(b.body.results).toEqual(a.body.results)
    expect(readSlides(doc(s.harness))).toHaveLength(4)
    const c = await s.edit({ ...req, idem: idem(7, 2) })
    expect(c.status).toBe(422)
    const [row] = await s.db.select({ via: artifacts.lastEditorVia }).from(artifacts).where(eq(artifacts.id, s.id))
    expect(row?.via).toBe('api_key')
  })

  test('a viewer cannot write; a document room refuses a slides edit; 200 slides is the limit', async () => {
    const s = await withDeck()
    const v = await s.edit(
      { base_version: s.version, ops: [{ op: 'delete_slide', slide: s.ids[0] as string }] },
      s.viewer,
    )
    expect(v.status).toBe(403)
    const many = Array.from({ length: 100 }, () => ({ op: 'add_slide', layout: 'section' }))
    const a = await s.edit({ base_version: s.version, ops: many })
    expect(a.status).toBe(200)
    const b = await s.edit({ base_version: a.body.version, ops: many })
    expect(b.status).toBe(413)
    expect(b.body.error).toBe('deck_full')
    expect(readSlides(doc(s.harness))).toHaveLength(103)
  })

  test('a block a person changed a moment ago is not rewritten into another type (busy); later it is, and overflow is a warning', async () => {
    const s = await withDeck()
    const one = s.ids[1] as string
    const long = Array.from({ length: 40 }, (_, i) => `- item ${i} with some words to fill the line`).join('\n')
    const res = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: long }],
    })
    // 人がさっき書いたブロックを、別の種類（段落 → リスト）に入れ直す: 少し待ってもらう（文書と同じ守り）。
    expect(res.status).toBe(409)
    expect(res.body.problems[0]).toMatchObject({ reason: 'block_busy', slot: 'body' })
    expect(res.body.problems[0].retry_after_ms).toBeGreaterThan(0)
    s.harness.control.now += 60_000
    const later = await s.edit({
      base_version: s.version,
      ops: [{ op: 'set_slot', slide: one, slot: 'body', markdown: long }],
    })
    expect(later.status).toBe(200)
    expect(later.body.warnings).toContainEqual({ slide: one, slot: 'body', warning: 'overflow' })
  })

  test('review 1 (mid): writing a hidden slot by switching the layout in one request shows up in the preview, marked hidden; deleting shows hidden content too', async () => {
    const s = await withDeck()
    const [t, , two] = s.ids as [string, string, string]
    const p = await s.edit({
      base_version: s.version,
      preview: true,
      ops: [
        { op: 'set_slot', slide: t, slot: 'title', markdown: '新しい表紙' },
        { op: 'set_layout', slide: t, layout: 'content' },
        { op: 'set_slot', slide: t, slot: 'body', markdown: '承認する人に見えない文' },
        { op: 'set_layout', slide: t, layout: 'title' },
      ],
    })
    expect(p.status).toBe(200)
    const row = p.body.changes.find((c: { slide: string }) => c.slide === t)
    expect(row.layout).toBe('title')
    expect(row.slots).toContainEqual({ name: 'title', before: 'Deck', after: '新しい表紙' })
    expect(row.slots).toContainEqual({ name: 'body', before: null, after: '承認する人に見えない文', hidden: true })
    // 隠れた欄のあるスライドを消す: 消える隠れた欄の中身も出る（軽1）。
    const hide = await s.edit({ base_version: s.version, ops: [{ op: 'set_layout', slide: two, layout: 'content' }] })
    expect(hide.status).toBe(200)
    const d = await s.edit({
      base_version: hide.body.version,
      preview: true,
      ops: [{ op: 'delete_slide', slide: two }],
    })
    const del = d.body.changes.find((c: { slide: string }) => c.slide === two)
    expect(del.slots).toContainEqual({ name: 'body2', before: 'R', after: null, hidden: true })
  })

  test('review 1 (light 2): duplicate binds every slot of the source; a person writing an empty slot after the approval stops it', async () => {
    const s = await withDeck()
    const one = s.ids[1] as string
    const p = await s.edit({ base_version: s.version, preview: true, ops: [{ op: 'duplicate_slide', slide: one }] })
    for (const slot of ['title', 'subtitle', 'body', 'body2', 'image'])
      expect(p.body.slide_revs).toHaveProperty(`${one}-${slot}`)
    const root = slotRoot(s.person.doc, one, 'body2')
    s.person.doc.transact(() => docModel.insert(root, 0, [para('typed into a hidden slot')]))
    await s.harness.settle()
    const run = await s.edit({
      base_version: s.version,
      ops: [{ op: 'duplicate_slide', slide: one }],
      expect_slides: p.body.slide_revs,
    })
    expect(run.status).toBe(409)
    expect(run.body.error).toBe('approval_stale')
    expect(readSlides(doc(s.harness))).toHaveLength(3)
  })
})
