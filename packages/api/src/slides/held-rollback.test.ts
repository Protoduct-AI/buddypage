// TF-1（SPEC v06 R17）: スライドの部屋の保留の打ち消しが、共通の形（room/held-rollback.ts）で、範囲の中の番号だけを消す。
// TL-2 の直し（`79d5460`）を共通の置き場に移した後も、同じく働くか。欄の字数の上限での打ち消しと、乱数の試験。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type DocNode, docModel } from '@app/editor'
import { addSlide, createDeck, readSlides, readSlotNodes, slideKey, slidesKv, slotRoot } from '@app/slides'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { liveStringClocks, seededRandom, textFuzzRound } from '../test/held-fuzz'
import { makeDb } from '../test/harness'
import { SLIDES_LIMITS } from './check'
import { slidesRules } from './rules'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const h of rooms.splice(0)) {
    for (const c of h.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  }
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides' })
  await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string) => harness.connect(user, { kind: 'slides' })
  const a = await connect(cast.owner)
  const b = await connect(cast.editor)
  const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  const ids = createDeck(a.doc, [{ layout: 'title', slots: { title: [para('Deck')] } }])
  await harness.settle()
  return { harness, a, b, slide: ids[0]! }
}

/** 表紙の題の欄の、最初の段落の文字。 */
const titleText = (slide: string) => (doc: Y.Doc) =>
  docModel.blocks(slotRoot(doc, slide, 'title'))[0]!.get(0) as Y.XmlText
const titleOf = (doc: Y.Doc, slide: string) =>
  readSlotNodes(doc, slide, 'title')
    .map((n) => (n.content ?? []).map((t) => t.text ?? '').join(''))
    .join('\n')

describe('TF-1 (slides): the slot limit takes back only the held clocks', () => {
  // 部屋を通すと、受ける更新を当てた後の写しに、待っていた保留の分も当たるので、上限は当てる前に断られる（TL-2 の L6）。
  // 打ち消しの道（afterApply）は、ほかの順で当たる場合の守り。ここでは、決まりの afterApply を直接呼んで確かめる。
  test('accepted text, then held text merged with it that goes over the slot limit: the accepted text stays, only the held clocks go', async () => {
    const { harness, slide } = await setup()
    const text = titleText(slide)
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(harness.room.document))
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    text(offline).insert(4, 'abc') // 1つめ: 7字
    text(offline).insert(7, 'defghijk') // 2つめ: 15字になる
    const rules = slidesRules({ ...SLIDES_LIMITS, slotChars: 12 })
    const held = rules.check({ update: updates[1]!, decoded: Y.decodeUpdate(updates[1]!), doc: room, source: 'person' })
    expect(held).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(room, updates[1]!)
    Y.applyUpdate(room, updates[0]!)
    // 1つめと2つめは1つの項目にまとまっている。
    expect(liveStringClocks(room, offline.clientID)).toEqual(new Set(Array.from({ length: 11 }, (_, i) => i)))
    const after = rules.afterApply?.({
      update: updates[0]!,
      doc: room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: (held as { rule: string }).rule, rev: 2 }],
    })
    expect(after?.resolved).toEqual([2])
    expect(after?.updates).toHaveLength(1)
    Y.applyUpdate(room, after!.updates[0]!)
    expect(liveStringClocks(room, offline.clientID)).toEqual(new Set([0, 1, 2]))
    expect(titleOf(room, slide)).toBe('Deckabc')
    room.destroy()
    offline.destroy()
  })
})

describe('TF-1 (slides): map values are taken back one by one', () => {
  test('accepted slide A, then held slide B (good) and slide C (bad layout) merged with it: A and B stay; C goes whole (no half slide)', async () => {
    const { harness } = await setup()
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(harness.room.document))
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(room))
    const updates: Uint8Array[] = []
    offline.on('update', (u: Uint8Array) => updates.push(u))
    const A = addSlide(offline, { layout: 'content' })
    const C = 'lCCCCCCCCC1'
    let B = ''
    offline.transact(() => {
      B = addSlide(offline, { layout: 'content' })
      slidesKv(offline).set(slideKey(C, 'o'), 'a9')
      slidesKv(offline).set(slideKey(C, 'l'), { layout: 'no-such-layout' })
    })
    expect(updates).toHaveLength(2)
    const rules = slidesRules()
    const held = rules.check({ update: updates[1]!, decoded: Y.decodeUpdate(updates[1]!), doc: room, source: 'person' })
    expect(held).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(room, updates[1]!)
    Y.applyUpdate(room, updates[0]!)
    // A・B・C のマップの値が、1つの項目にまとまっている。
    const items = (room.store.clients.get(offline.clientID) ?? []).filter((s) => s instanceof Y.Item && !s.deleted)
    expect(items.some((s) => s.length >= 4)).toBe(true)
    const after = rules.afterApply?.({
      update: updates[0]!,
      doc: room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: (held as { rule: string }).rule, rev: 2 }],
    })
    expect(after?.resolved).toEqual([2])
    for (const u of after?.updates ?? []) Y.applyUpdate(room, u)
    const ids = readSlides(room).map((x) => x.id)
    expect(ids).toContain(A)
    expect(ids).toContain(B)
    expect(slidesKv(room).has(slideKey(C, 'o'))).toBe(false)
    expect(slidesKv(room).has(slideKey(C, 'l'))).toBe(false)
    room.destroy()
    offline.destroy()
  })
})

describe('TF-1 random (slides): accept, hold and take-back mixed at random never remove text nobody deleted', () => {
  const SEEDS = 40
  test(`${SEEDS} seeds (half of them with a small slot limit)`, async () => {
    let merged = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const tuning = seed % 2 === 0 ? { maxSlotChars: 30 } : {}
      const { harness, a, b, slide } = await setup(tuning)
      const r = await textFuzzRound({
        harness,
        sender: b,
        watcher: a,
        text: titleText(slide),
        rand: seededRandom(seed),
        ops: 12,
      })
      if (r.merged) merged++
      if (seed % 2 === 0) expect(titleOf(harness.room.document, slide).length).toBeLessThanOrEqual(30)
    }
    expect(merged).toBeGreaterThanOrEqual(SEEDS / 10)
  }, 120_000)
})
