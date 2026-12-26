// TG-1: スライドの部屋の決まりの版の門（SPEC_slides_ext_v01 5.5・S8）。文書の門（TE-0。room-gate.test.ts）と同じ穴が
// スライドの部屋に無いかを確かめる。部屋のスライドの決まりの版（tuning の `slidesRules`）を今より 1 進め、前の版を名乗る画面
// （前の束を開いたままのタブ）が、デッキの中身を受け取らず、何も書き換えずに、「読み直してください」の hello だけで閉じられること。
// デプロイをまたいで残った接続（つないだ後に部屋の版が上がった）も、次のメッセージで閉じ、その書き込みを当てないこと。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { SLIDES_RULES_TARGET } from '@app/shared'
import { createDeck, readSlides, slidesKv } from '@app/slides'
import type * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb } from '../test/harness'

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

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const t: Partial<RoomTuning> = { ...tuning }
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning: t })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string, opts: { rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'slides', ...opts })
  return { ...cast, db, id, harness, connect, tuning: t }
}

const titles = (doc: Y.Doc) => readSlides(doc).map((s) => s.layout)

/** 今の版の画面で、2枚のデッキを作っておく。 */
async function written(s: Awaited<ReturnType<typeof setup>>, rules: number) {
  const a = await s.connect(s.owner, { rules })
  createDeck(a.doc, [{ layout: 'title' }, { layout: 'content' }])
  await s.harness.settle()
  await s.harness.close(a)
  return titles(s.harness.room.document)
}

/**
 * 今の版の画面で型のデッキを作ってから、部屋の版を 1 進める（TJ-10: 版 5 は型の書き込みを断るので、進めた後には型のデッキを
 * 作れない。開いたままの部屋は移し替えない＝読み込みの時だけ）。
 */
async function newerRoom(s: Awaited<ReturnType<typeof setup>>) {
  const before = await written(s, SLIDES_RULES_TARGET)
  ;(s.tuning as Record<string, unknown>).slidesRules = SLIDES_RULES_TARGET + 1
  return before
}

describe('a slides screen on older rules than the room', () => {
  test('gets only a hello that asks it to reload, is closed, and never receives the deck', async () => {
    const s = await setup()
    const before = await newerRoom(s)
    expect(before).toEqual(['title', 'content'])
    const old = await s.connect(s.editor, { rules: SLIDES_RULES_TARGET })
    expect(old.hello()).toMatchObject({ rulesVersion: SLIDES_RULES_TARGET + 1, rulesOk: false, canEdit: false })
    expect(old.closeCode).not.toBeNull()
    expect(titles(old.doc)).toEqual([])
    expect(slidesKv(old.doc).size).toBe(0)
  })

  test('a viewer on older rules is closed too', async () => {
    const s = await setup()
    await newerRoom(s)
    const old = await s.connect(s.viewer, { rules: SLIDES_RULES_TARGET })
    expect(old.hello()).toMatchObject({ role: 'viewer', rulesOk: false })
    expect(old.closeCode).not.toBeNull()
    expect(titles(old.doc)).toEqual([])
  })

  test('a screen that does not say its version is taken as the deck version 2', async () => {
    const s = await setup()
    await newerRoom(s)
    const old = await s.connect(s.editor, { rules: null })
    expect(old.hello()).toMatchObject({ rulesOk: false })
    expect(old.closeCode).not.toBeNull()
    expect(titles(old.doc)).toEqual([])
  })
})

describe('a slides connection that outlives a rules bump (a deploy that left the socket open)', () => {
  test('its next message closes it; its edit (here, adding a slide) is not applied', async () => {
    const s = await setup()
    const before = await written(s, SLIDES_RULES_TARGET)
    const a = await s.connect(s.editor)
    expect(a.hello()).toMatchObject({ rulesOk: true, canEdit: true })
    ;(s.tuning as Record<string, unknown>).slidesRules = SLIDES_RULES_TARGET + 1
    createDeck(a.doc, [{ layout: 'section' }])
    await s.harness.settle()
    expect(a.closeCode).not.toBeNull()
    expect(titles(s.harness.room.document)).toEqual(before)
  })
})

describe('without a newer room version nothing changes', () => {
  test('a slides screen on the current version connects and edits', async () => {
    const s = await setup()
    await written(s, SLIDES_RULES_TARGET)
    const a = await s.connect(s.editor)
    expect(a.hello()).toMatchObject({ rulesVersion: SLIDES_RULES_TARGET, rulesOk: true, canEdit: true })
    expect(a.closeCode).toBeNull()
    expect(titles(a.doc)).toEqual(['title', 'content'])
  })

  test('a newer slides screen than the room (during a deploy) connects read-only and is not closed', async () => {
    const s = await setup()
    await written(s, SLIDES_RULES_TARGET)
    const ahead = await s.connect(s.editor, { rules: SLIDES_RULES_TARGET + 1 })
    expect(ahead.hello()).toMatchObject({ rulesVersion: SLIDES_RULES_TARGET, rulesOk: false, canEdit: false })
    expect(ahead.closeCode).toBeNull()
    expect(titles(ahead.doc)).toEqual(['title', 'content'])
  })
})
