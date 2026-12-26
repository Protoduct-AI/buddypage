// T2a-12: 部屋の障害への守りを、本体の既定（エディターの形）で。
// room.test.ts・room-faults.test.ts は、形に依らない部屋の芯として、段1の素の文字で細かく見ている（そのファイルの
// CORE_FORM の説明）。エディターの形では、人の更新と同じ取引に、ブロックごとの番号（block_ver）と文字を救う表
// （rescue_*）の書き込みが入る。保存や当てるのに失敗したとき、それらも一緒に戻ること、手元の編集がつなぎ直しで
// 入ることを、ここで見る（前は、エディターの形での失敗の試しが無かった）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { listTabs, tabBody } from '@app/editor'
import { CLOSE_CODES, DOC_EDITOR_RULES } from '@app/shared'
import * as Y from 'yjs'
import { seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import type { RoomTuning } from './room'
import { countStructs } from './structs'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
/** 新しい文書の部屋が最初に入れる、空の段落の改訂番号（T2a-2）。 */
const SEED = 1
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
  // 行き先の形は、本体の既定のまま（testing.ts は、既定を本体と同じにしている）。
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, harness }
}

const one = <T>(h: RoomHarness, sql: string) => h.state.storage.sql.exec(sql).one() as T
/** 部屋の SQLite の、ブロックごとの番号のいちばん新しい値（無ければ 0）。 */
const blockRev = (h: RoomHarness) => one<{ r: number | null }>(h, 'SELECT MAX(rev) AS r FROM block_ver').r ?? 0
const logRows = (h: RoomHarness) => one<{ n: number }>(h, 'SELECT COUNT(*) AS n FROM y_log').n

describe('room faults in the editor form (the production default)', () => {
  test('the harness runs this file in the editor form', async () => {
    const { harness, owner } = await setup()
    const a = await harness.connect(owner)
    expect(a.form).toBe('editor')
    expect(a.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, canEdit: true })
    expect((await harness.room.look()).store.rev).toBe(SEED)
  })

  test('a failed transaction applies, publishes and records nothing (not even block revisions); reconnecting with the same document lands it once', async () => {
    const { harness, editor, owner } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    const before = { rev: (await harness.room.look()).store.rev, block: blockRev(harness), rows: logRows(harness) }
    expect(before.rev).toBe(SEED + 1)
    expect(before.block).toBe(SEED + 1) // 人の更新でも、触ったブロックの番号が進む（同じ取引）
    harness.state.storage.sql.failNext(/INSERT INTO y_meta/)
    a.text.insert(4, ' retry me')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(b.text.toString()).toBe('base')
    expect((await harness.room.look()).store.rev).toBe(before.rev)
    expect(blockRev(harness)).toBe(before.block)
    expect(logRows(harness)).toBe(before.rows)
    // 画面は、手元の編集を捨てずに、つなぎ直す（4500）。
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.toString()).toBe('base retry me')
    expect(harness.room.text()).toBe('base retry me')
    expect((await harness.room.look()).store.rev).toBe(before.rev + 1)
    harness.wake()
    expect(await harness.readText(owner)).toBe('base retry me')
  })

  test('a failed log append closes only the sender with 4500; the same edit lands after reconnect', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    const block = blockRev(harness)
    harness.state.storage.sql.failNext(/INSERT INTO y_log/)
    a.text.insert(4, ' unsaved')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(b.open).toBe(true)
    expect(b.text.toString()).toBe('base')
    expect((await harness.room.look()).probing).toBe(false)
    expect(blockRev(harness)).toBe(block)
    await harness.connect(owner, { doc: a.doc })
    expect(b.text.toString()).toBe('base unsaved')
    harness.wake()
    expect(await harness.readText(owner)).toBe('base unsaved')
  })

  test('an update that fails during application is rolled back before the room reopens', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'good')
    await harness.settle()
    const block = blockRev(harness)
    harness.control.failApply = 1
    a.text.insert(4, 'bad')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    expect(b.text.toString()).toBe('good')
    expect((await harness.connectRaw(owner)).res.status).toBe(503)
    await harness.alarm()
    expect(harness.state.aborted).toContain('transaction could not be applied')
    harness.wake()
    expect(await harness.readText(owner)).toBe('good')
    expect((await harness.room.look()).store.rev).toBe(SEED + 1)
    expect(blockRev(harness)).toBe(block)
  })

  test('a partially applied update cannot escape before the transaction commits', async () => {
    const { harness, owner, viewer } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(viewer)
    a.text.insert(0, 'prior')
    await harness.settle()
    const frames = b.docMessages
    const rows = logRows(harness)
    harness.control.failAfterApply = 1
    a.text.insert(5, ' uncommitted')
    await harness.settle()
    expect(b.docMessages).toBe(frames)
    expect(b.text.toString()).toBe('prior')
    expect(logRows(harness)).toBe(rows)
    harness.wake()
    expect(await harness.readText(owner)).toBe('prior')
  })

  test('a failed storage sync during a restart still restarts; the unconfirmed edit is kept by the other screen and lands after reconnect', async () => {
    const { harness, owner, editor } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'ok')
    await harness.settle()
    harness.state.storage.failSync = true
    harness.control.failAfterApply = 1
    a.text.insert(2, '-lost')
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    await harness.alarm()
    expect(harness.state.aborted).toContain('transaction could not be applied')
    expect(b.closeCode).toBe(1006)
    harness.wake()
    expect(await harness.readText(owner)).toBe('ok')
    // b は、保存を確かめられていない編集を持ったまま、つなぎ直す（b の手元の段落の文字に足す）。
    b.text.insert(2, '+kept')
    await harness.connect(editor, { doc: b.doc })
    expect(await harness.readText(owner)).toBe('ok+kept')
  })
})

/** 画面の文書を写した、つないでいない間の文書（最初の段落の文字の欄に書く）。 */
function offlineCopy(from: Y.Doc) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
  const tab = listTabs(doc)[0]!
  const paragraph = tabBody(doc, tab.id).get(0) as Y.XmlElement
  const text = paragraph.toArray().find((n): n is Y.XmlText => n instanceof Y.XmlText)!
  return { doc, text }
}

// レビューの気づき 1: 上限は、段1の形（room.test.ts）でしか見ていなかった。エディターの形では、人の更新と同じ取引に
// 部屋の手当て（ブロックの番号、文字を救う表）が入るので、ここでも境目を見る。
describe('room limits in the editor form (the production default)', () => {
  test('an update that would push the document past the struct limit is refused before it is saved; only that connection stops', async () => {
    const { harness, owner, editor } = await setup({ maxStructs: 60 })
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'base')
    await harness.settle()
    const before = { rev: (await harness.room.look()).store.rev, structs: countStructs(harness.room.document) }
    const block = blockRev(harness)
    // 1文字ずつ、書き手を替えて足す（隣とまとまらずに構造が増える）更新を、つないでいない間に作って1度に送る。
    const offline = offlineCopy(b.doc)
    for (let i = 0; i < 80; i++) {
      offline.doc.clientID = 5000 + (i % 7)
      offline.text.insert(offline.text.length, String.fromCharCode(97 + (i % 26)))
    }
    const c = await harness.connect(editor, { doc: offline.doc })
    expect(c.rejections()[0]).toMatchObject({ reason: 'too-many-parts' })
    expect(countStructs(harness.room.document)).toBe(before.structs)
    expect((await harness.room.look()).store.rev).toBe(before.rev)
    expect(blockRev(harness)).toBe(block)
    // ほかの人は続けられる。
    a.text.insert(4, '!')
    await harness.settle()
    expect(b.text.toString()).toBe('base!')
    offline.doc.destroy()
  })

  test('an update that stays just under the struct limit is accepted', async () => {
    const { harness, owner } = await setup({ maxStructs: 60 })
    const a = await harness.connect(owner)
    for (let i = 0; i < 10; i++) {
      a.text.insert(0, String(i))
      await harness.settle()
    }
    expect(a.closeCode).toBeNull()
    expect(harness.room.text()).toBe('9876543210')
    expect(countStructs(harness.room.document)).toBeLessThanOrEqual(60)
  })

  test('a large offline change within the size limit is accepted; a further one over it is refused (too-large)', async () => {
    const { harness, owner, editor } = await setup({ maxDocBytes: 256 * 1024 })
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'x')
    await harness.settle()
    const big = offlineCopy(b.doc)
    big.text.insert(1, 'y'.repeat(150 * 1024))
    const c = await harness.connect(editor, { doc: big.doc })
    expect(c.rejections()).toEqual([])
    expect(harness.room.text().length).toBe(1 + 150 * 1024)
    const rev = (await harness.room.look()).store.rev
    const more = offlineCopy(c.doc)
    more.text.insert(0, 'q'.repeat(150 * 1024))
    const d = await harness.connect(editor, { doc: more.doc })
    expect(d.rejections()[0]).toMatchObject({ reason: 'too-large' })
    expect(harness.room.text().length).toBe(1 + 150 * 1024)
    expect((await harness.room.look()).store.rev).toBe(rev)
    big.doc.destroy()
    more.doc.destroy()
  })
})
