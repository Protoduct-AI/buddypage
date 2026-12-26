// TF-1（SPEC v06 R17）: 文書の部屋で、保留の打ち消しが、Yjs がまとめた項目の、先に受けた分まで消さないか。
// Yjs は、同じ利用者の続いた項目（隣どうしの文字など）を1つにまとめる。保留の範囲の項目が、先に受けた文字とまとまった後で、
// 打ち消しが項目を丸ごと消すと、先の文字が全員から消える。ここで、その場面を作って確かめる。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { assignIds, docModel, listTabs, parseMarkdown, tabBody } from '@app/editor'
import { DOC_RULES, DOC_EDITOR_RULES } from '@app/shared'
import * as Y from 'yjs'
import { seedCast } from '../../db/seed'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../../room/testing'
import { snapshotIo, type SnapshotBucket } from '../../room/snapshot'
import { seededRandom, textFuzzRound } from '../../test/held-fuzz'
import { makeDb, makeR2 } from '../../test/harness'
import { nodesToPlainText } from '../convert/plain'
import { readDocContent } from '../read/tabs'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const EDITOR = DOC_RULES.editor
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  snapshotIo.db = () => db
  snapshotIo.bucket = () => makeR2() as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: { docRulesTarget: EDITOR } })
  harness.control.now = NOW
  cleanups.push(() => {
    for (const c of harness.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  })
  return { ...cast, harness }
}

const tabOf = (doc: Y.Doc) => listTabs(doc)[0]!.id
const root = (c: FakeClient) => tabBody(c.doc, tabOf(c.doc))
const textOf = (doc: Y.Doc) => nodesToPlainText(readDocContent(doc).tabs[0]?.nodes ?? [])
/** 最初の段落の文字の欄。 */
const firstText = (doc: Y.Doc) => docModel.blocks(tabBody(doc, tabOf(doc)))[0]!.get(0) as Y.XmlText
/** 文字の欄の、書式の印のうち `link` を持つもの（見える文字の書式）。 */
const links = (doc: Y.Doc) =>
  firstText(doc)
    .toDelta()
    .filter((d: { attributes?: Record<string, unknown> }) => d.attributes?.link !== undefined)

/** 部屋の文書で、その利用者の項目のうち、消していない文字の項目の数と、その中の最長の長さ。 */
function liveStrings(doc: Y.Doc, client: number): { items: number; longest: number } {
  let items = 0
  let longest = 0
  for (const s of doc.store.clients.get(client) ?? []) {
    if (s instanceof Y.Item && !s.deleted && s.content instanceof Y.ContentString) {
      items++
      longest = Math.max(longest, s.length)
    }
  }
  return { items, longest }
}

/** 部屋と同じ中身を持つ、切れていた画面。書くたびの更新を集める。 */
function offlineFrom(h: RoomHarness) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(h.room.document))
  const updates: Uint8Array[] = []
  doc.on('update', (u: Uint8Array) => updates.push(u))
  cleanups.push(() => doc.destroy())
  return { doc, updates }
}

describe('TF-1 (1): does the document room lose accepted text when a held bad item lands next to it?', () => {
  test('accepted "def" then held "ghi" with an unsafe link (sent first): "def" and "ghi" stay for everyone; only the link goes', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('abc')))
    await harness.settle()
    const off = offlineFrom(harness)
    firstText(off.doc).insert(3, 'def') // 1つめ: ふつうの文字
    firstText(off.doc).insert(6, 'ghi', { link: { href: 'javascript:alert(1)' } }) // 2つめ: 危ないリンクの文字
    firstText(off.doc).insert(9, 'jkl') // 3つめ: ふつうの文字（2つめの後ろ）
    expect(off.updates).toHaveLength(3)
    const b = await harness.connect(editor, { rules: DOC_EDITOR_RULES })
    // 2つめを先に送る: 左の隣（1つめの文字）が部屋に無いので保留。
    b.sendUpdate(off.updates[1]!)
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toHaveLength(1)
    // 1つめ（受ける）を送る。保留の分が当たり、確かめられ、危ないリンクが打ち消される。
    b.sendUpdate(off.updates[0]!)
    await harness.settle()
    b.sendUpdate(off.updates[2]!)
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toEqual([])
    // 書式の印は文字とまとまらない（Yjs の ContentFormat はまとめない）。文字は "def"・"ghi"・"jkl" の別々の項目。
    expect(liveStrings(harness.room.document, off.doc.clientID).items).toBe(3)
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(textOf(doc).trim()).toBe('abcdefghijkl')
      expect(links(doc)).toEqual([])
    }
  })

  test('held plain text that merges with accepted text, plus an unsafe image source in the same held update: the text stays; only the source goes', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('abc\n\n![絵](attachment:0123456789abcdef0123456789abcdef)')))
    await harness.settle()
    const off = offlineFrom(harness)
    const image = () => docModel.blocks(tabBody(off.doc, tabOf(off.doc)))[1]!
    off.doc.transact(() => {
      image().setAttribute('attachment', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') // 正しい値（2つめの値の左の隣）と、
      firstText(off.doc).insert(3, 'def') // ふつうの文字（番号の最後）
    })
    off.doc.transact(() => {
      firstText(off.doc).insert(6, 'ghi') // 2つめ: 1つめの続きの文字（まとまる）
      image().setAttribute('attachment', 'https://tracker.example/pixel.png') // と、決まりに合わない値
    })
    expect(off.updates).toHaveLength(2)
    const b = await harness.connect(editor, { rules: DOC_EDITOR_RULES })
    b.sendUpdate(off.updates[1]!)
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toHaveLength(1)
    b.sendUpdate(off.updates[0]!)
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await harness.room.look()).holds).toEqual([])
    // まとめの場面ができている（受けた "def" と保留の "ghi" が1つの項目）。
    expect(liveStrings(harness.room.document, off.doc.clientID)).toEqual({ items: 1, longest: 6 })
    for (const doc of [harness.room.document, a.doc, b.doc]) {
      expect(textOf(doc)).toContain('abcdefghi')
      expect(docModel.blocks(tabBody(doc, tabOf(doc)))[1]!.getAttribute('attachment')).toBeUndefined()
    }
  })
})

describe('TF-1 random (document): accept, hold and take-back mixed at random never remove text nobody deleted', () => {
  const SEEDS = 40
  test(`${SEEDS} seeds`, async () => {
    let merged = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { harness, owner, editor } = await setup()
      const a = await harness.connect(owner, { rules: DOC_EDITOR_RULES })
      docModel.insert(root(a), 0, assignIds(parseMarkdown('start')))
      await harness.settle()
      const b = await harness.connect(editor, { rules: DOC_EDITOR_RULES })
      const r = await textFuzzRound({
        harness,
        sender: b,
        watcher: a,
        text: firstText,
        rand: seededRandom(seed),
        ops: 12,
      })
      if (r.merged) merged++
      for (const c of harness.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    }
    // まとめの場面が実際に起きている（試験が空回りしていない）。
    expect(merged).toBeGreaterThan(SEEDS / 4)
  }, 120_000)
})
