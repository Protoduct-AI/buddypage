// TC-9（エディターの形）: 文書のタブの一覧を、消す印なしに消す穴（T2b-9）と、エージェントの書き込みの番号。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { listTabs } from '@app/editor'
import { DOC_EDITOR_RULES } from '@app/shared'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { TABS_ROOT } from '../doc/read/form'
import { type DocScene, openDocScene } from '../test/doc-ops'
import { KV_CLIENT_OWNER, ROOM_CLIENT_OWNER } from './client-ids'
import { type FakeClient, editorParagraphText, loadRoomClass } from './testing'

const Room = await loadRoomClass(mock.module)
const scenes: DocScene[] = []
const docs: Y.Doc[] = []

afterEach(() => {
  for (const s of scenes.splice(0)) s.destroy()
  for (const d of docs.splice(0)) d.destroy()
})

async function open(): Promise<DocScene> {
  const s = await openDocScene(Room)
  scenes.push(s)
  await s.fill('本文')
  return s
}

const detail = (c: FakeClient) => c.rejections().map((r) => r.detail)

/** 最初のタブのマップと、そのキーの今の項目。 */
function tabEntry(doc: Y.Doc, key: 'id' | 'title') {
  const map = (doc.share.get(TABS_ROOT) as Y.AbstractType<unknown>)._start?.content as Y.ContentType
  const tab = map.type as Y.Map<unknown>
  const item = tab._map.get(key) as Y.Item
  return { mapId: tab._item!.id, item }
}

/** 消した印の中身の項目1つだけの更新（消す印なし）。`origin` か、親＋キーで場所を決める。 */
function deletedItem(client: number, clock: number, at: { origin: Y.ID } | { parent: Y.ID; key: string }): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, 1)
  encoding.writeVarUint(e, client)
  encoding.writeVarUint(e, clock)
  if ('origin' in at) {
    encoding.writeUint8(e, 0x80 | 1)
    encoding.writeVarUint(e, at.origin.client)
    encoding.writeVarUint(e, at.origin.clock)
  } else {
    encoding.writeUint8(e, 0x20 | 1)
    encoding.writeVarUint(e, 0) // 親は根でなく項目
    encoding.writeVarUint(e, at.parent.client)
    encoding.writeVarUint(e, at.parent.clock)
    encoding.writeVarString(e, at.key)
  }
  encoding.writeVarUint(e, 1) // 消した印の長さ
  encoding.writeVarUint(e, 0) // 消す印なし
  return encoding.toUint8Array(e)
}

describe('文書のタブの一覧（T2b-9 の穴。TC-9）', () => {
  for (const key of ['id', 'title'] as const) {
    test(`タブの ${key} を、消した印の中身の項目（隣を今の値に）で消せない`, async () => {
      const s = await open()
      const before = listTabs(s.doc)
      const attacker = await s.harness.connect(s.ids.editor, { rules: DOC_EDITOR_RULES })
      const { item } = tabEntry(s.doc, key)
      const lastId = Y.createID(item.id.client, item.id.clock + item.length - 1)
      attacker.sendUpdate(
        deletedItem(attacker.doc.clientID, Y.getState(attacker.doc.store, attacker.doc.clientID), { origin: lastId }),
      )
      await s.settle()
      expect(listTabs(s.doc)).toEqual(before)
      expect(s.text()).toBe('本文')
      expect(detail(attacker)).toEqual(['doc.tabs-room-only'])
    })
  }

  test('親とキーで置く形（隣なし）も断る', async () => {
    const s = await open()
    const before = listTabs(s.doc)
    const attacker = await s.harness.connect(s.ids.editor, { rules: DOC_EDITOR_RULES })
    // 番号が大きいほうが、同じ隣の項目の中で右（勝つ値）に来る。
    attacker.doc.clientID = 0x7fff_fff0
    const { mapId } = tabEntry(s.doc, 'id')
    attacker.sendUpdate(deletedItem(attacker.doc.clientID, 0, { parent: mapId, key: 'id' }))
    await s.settle()
    expect(listTabs(s.doc)).toEqual(before)
    expect(detail(attacker)).toEqual(['doc.tabs-room-only'])
  })

  test('ふつうの編集（打つ・消す・取り消し）は通る', async () => {
    const s = await open()
    const a = await s.harness.connect(s.ids.editor, { rules: DOC_EDITOR_RULES })
    const b = await s.harness.connect(s.ids.owner, { rules: DOC_EDITOR_RULES })
    const ta = editorParagraphText(a.doc)
    const undo = new Y.UndoManager(ta, { captureTimeout: 0 })
    ta.insert(ta.length, 'A')
    editorParagraphText(b.doc).insert(0, 'B')
    await s.settle()
    ta.delete(0, 1)
    await s.settle()
    undo.undo()
    undo.undo()
    await s.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    expect(s.text()).toBe('B本文')
    undo.destroy()
  })
})

describe('エージェントの書き込みの番号（TC-9）', () => {
  test('部屋が作る番号は1回きりで、持ち主の表に行を足さない。前からある番号を避ける。その後も人とエージェントが書ける', async () => {
    const s = await open()
    const store = (s.harness.room as unknown as { store: { kvList(p: string): { key: string; value: string }[] } })
      .store
    const before = new Set(s.doc.store.clients.keys())
    const rows = store.kvList(KV_CLIENT_OWNER).length
    for (let i = 0; i < 5; i++) {
      const res = await s.edit({
        base_version: await s.rev(),
        ops: [{ op: 'insert_after', after: null, markdown: `先頭${i}` }],
      })
      expect(res.status).toBe(200)
    }
    expect(store.kvList(KV_CLIENT_OWNER).filter((r) => r.value === ROOM_CLIENT_OWNER)).toEqual([])
    expect(store.kvList(KV_CLIENT_OWNER).length).toBe(rows)
    const added = [...s.doc.store.clients.keys()].filter((id) => !before.has(id))
    expect(added.length).toBe(5)
    expect(added.every((id) => id > 1)).toBe(true)
    const person = await s.harness.connect(s.ids.editor, { rules: DOC_EDITOR_RULES })
    editorParagraphText(person.doc).insert(0, '人')
    await s.settle()
    expect(person.rejections()).toEqual([])
    expect(s.text()).toContain('人')
  })
})
