// TE-0: 決まりの版の門（SPEC_doc_rich_v01 6.1、8.2）。部屋は偽の実行環境（testing.ts）、D1 は bun:sqlite。
// 部屋のエディターの決まりの版（`docEditorRules`）を 3 にして、版 2 を名乗る画面（前の束を開いたままのタブ）が、
// 文書の中身を受け取らず、何も書き換えずに、「読み直してください」の hello だけを受けて閉じられることを確かめる。
// 古い画面が知らない部品を消すこと自体は packages/editor/test/schema-gate.test.ts が確かめる。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { SCHEMA_VERSION, assignIds, docModel, listTabs, parseMarkdown, tabBody } from '@app/editor'
import { DOC_EDITOR_RULES, DOC_RULES } from '@app/shared'
import type * as Y from 'yjs'
import { seedArtifact, seedCast } from '../db/seed'
import { nodesToPlainText } from '../doc/convert/plain'
import { readDocContent } from '../doc/read/tabs'
import { makeDb } from '../test/harness'
import type { RoomTuning } from './room'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const done of cleanups.splice(0)) done()
})

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const t: Partial<RoomTuning> = { docRulesTarget: DOC_RULES.editor, ...tuning }
  const h = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: t })
  h.control.now = NOW
  cleanups.push(() => {
    for (const client of h.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  })
  return { ...cast, db, tuning: t, harness: h }
}

const roomText = (h: RoomHarness) => nodesToPlainText(readDocContent(h.room.document).tabs[0]?.nodes ?? [])
const textOf = (doc: Y.Doc) => nodesToPlainText(readDocContent(doc).tabs[0]?.nodes ?? [])

/** 今の版の画面で、文書に中身を書いておく。 */
async function written(s: Awaited<ReturnType<typeof setup>>, markdown: string) {
  const a = await s.harness.connect(s.owner)
  const tab = listTabs(a.doc)[0]!.id
  const body = tabBody(a.doc, tab)
  a.doc.transact(() => body.delete(0, body.length))
  docModel.insert(body, 0, assignIds(parseMarkdown(markdown)))
  await s.harness.settle()
  await s.harness.close(a)
  return roomText(s.harness)
}

test('the editor rules version the screens claim is the editor schema version', () => {
  expect(DOC_EDITOR_RULES).toBe(SCHEMA_VERSION)
})

describe('a screen on older editor rules than the room', () => {
  test('gets only a hello that asks it to reload, is closed, and never receives the content', async () => {
    const s = await setup({ docEditorRules: DOC_EDITOR_RULES + 1 })
    const before = await written(s, '最初の段落。\n\n二つめ。\n')
    expect(before).toContain('二つめ')
    const old = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    expect(old.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES + 1, rulesOk: false, canEdit: false })
    expect(old.closeCode).not.toBeNull()
    // 中身は1つも届いていない（タブも無い）。
    expect(listTabs(old.doc)).toEqual([])
    expect(textOf(old.doc)).toBe('')
    expect(roomText(s.harness)).toBe(before)
  })

  test('a screen that does not say its version is taken as version 2 (the bundles before the gate)', async () => {
    const s = await setup({ docEditorRules: DOC_EDITOR_RULES + 1 })
    await written(s, '段落。\n')
    const old = await s.harness.connect(s.editor, { rules: null })
    expect(old.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    expect(old.closeCode).not.toBeNull()
    expect(listTabs(old.doc)).toEqual([])
  })

  test('a viewer on older rules is closed too (its screen would show the document without the new parts)', async () => {
    const s = await setup({ docEditorRules: DOC_EDITOR_RULES + 1 })
    await written(s, '段落。\n')
    const old = await s.harness.connect(s.viewer, { rules: DOC_EDITOR_RULES })
    expect(old.hello()).toMatchObject({ role: 'viewer', rulesOk: false })
    expect(old.closeCode).not.toBeNull()
    expect(listTabs(old.doc)).toEqual([])
  })

  test('a screen on the room version edits as before; so does one on the same version after the rules move', async () => {
    const s = await setup({ docEditorRules: DOC_EDITOR_RULES + 1 })
    await written(s, '段落。\n')
    const now = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES + 1 })
    expect(now.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES + 1, rulesOk: true, canEdit: true })
    expect(now.closeCode).toBeNull()
    expect(textOf(now.doc)).toBe('段落。')
  })
})

describe('a connection that outlives a rules bump (a deploy that left the socket open)', () => {
  test('its next message closes it; its edit (here, removing a block) is not applied', async () => {
    const s = await setup()
    const before = await written(s, '一つめ。\n\n二つめ。\n')
    const a = await s.harness.connect(s.editor)
    expect(a.hello()).toMatchObject({ rulesOk: true, canEdit: true })
    s.tuning.docEditorRules = DOC_EDITOR_RULES + 1
    const body = tabBody(a.doc, listTabs(a.doc)[0]!.id)
    a.doc.transact(() => body.delete(0, 1))
    await s.harness.settle()
    expect(a.closeCode).not.toBeNull()
    expect(roomText(s.harness)).toBe(before)
  })
})

describe('without a newer room version nothing changes', () => {
  test('a screen on the current version connects and edits', async () => {
    const s = await setup()
    await written(s, '段落。\n')
    const a = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    expect(a.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: true, canEdit: true })
    expect(a.closeCode).toBeNull()
    expect(textOf(a.doc)).toBe('段落。')
  })

  test('a newer screen than the room (during a deploy) connects read-only and is not closed', async () => {
    const s = await setup()
    await written(s, '段落。\n')
    const ahead = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES + 1 })
    expect(ahead.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: false, canEdit: false })
    expect(ahead.closeCode).toBeNull()
    expect(textOf(ahead.doc)).toBe('段落。')
  })

  test('boards are not gated by the editor version', async () => {
    const s = await setup({ docEditorRules: DOC_EDITOR_RULES + 1 })
    const board = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'board' })
    const h = makeRoomHarness(Room, { artifactId: board, db: s.db, tuning: s.tuning })
    h.control.now = NOW
    const c = await h.connect(s.owner, { kind: 'board' })
    expect(c.hello()).toMatchObject({ kind: 'board', rulesOk: true })
    expect(c.closeCode).toBeNull()
    c.awareness.destroy()
    c.doc.destroy()
  })
})
