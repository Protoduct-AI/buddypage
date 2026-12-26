// TE-0（SPEC_doc_rich_v01 8.2）: 画面のエディターが、自分の決まりに無い部品を、共有の文書から消すことを確かめる。
// これが「決まりの版の門」が要る理由。古い束の画面（版 2 の決まり）が、新しい決まりの部品（版 3 の囲みなど）の入った
// 文書につながると、同時編集の部品（@tiptap/y-tiptap 3.3.1）が、描けない節を共有の文書から削り、知らない属性を
// 書き戻すときに外す。部屋は、版の違う画面の更新を受けない（packages/api の部屋のテストが確かめる）。
import { afterEach, beforeAll, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createDocEditor } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

/** 今の決まりに無い節（囲み）と、知らない属性（画像のキャプションに当たるもの）を、部屋の文書に直に書く。 */
function roomWithFuturePart() {
  const room = new Y.Doc()
  const tab = addTab(room, 'タブ')
  const body = tabBody(room, tab)
  docModel.insert(body, 0, assignIds(parseMarkdown('最初の段落。\n\n最後の段落。\n')))
  room.transact(() => {
    const callout = new Y.XmlElement('futureCallout')
    callout.setAttribute('id', 'b_future_0001')
    callout.setAttribute('kind', 'note')
    const p = new Y.XmlElement('paragraph')
    p.setAttribute('id', 'b_future_0002')
    p.insert(0, [new Y.XmlText('中の段落')])
    callout.insert(0, [p])
    body.insert(1, [callout])
  })
  return { room, tab, body }
}

const names = (body: Y.XmlFragment) => body.toArray().map((n) => (n instanceof Y.XmlElement ? n.nodeName : '#text'))

test('an editor on the current rules removes a part it does not know from the shared document (why TE-0 is needed)', () => {
  const { room, tab, body } = roomWithFuturePart()
  expect(names(body)).toEqual(['paragraph', 'futureCallout', 'paragraph'])

  // 人の画面: 自分の Y.Doc を、部屋と行き来させる（WebSocket の代わり）。
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
  const toRoom = (u: Uint8Array, origin: unknown) => {
    if (origin !== room) Y.applyUpdate(room, u, doc)
  }
  doc.on('update', toRoom)
  const awareness = new Awareness(doc)
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({
    element,
    doc,
    tabId: tab,
    awareness,
    user: { name: 'a', color: '#111111' },
    label: '本文',
  })
  cleanup.push(() => {
    ed.destroy()
    awareness.destroy()
    element.remove()
  })
  // 画面は、描けない節を手元の文書から消し、その削除が部屋へ流れる。
  expect(editorOf.get(ed)!.state.doc.childCount).toBe(2)
  expect(names(body)).toEqual(['paragraph', 'paragraph'])
})

test('an editor on the current rules drops an attribute it does not know when the person edits that block', () => {
  const room = new Y.Doc()
  const tab = addTab(room, 'タブ')
  const body = tabBody(room, tab)
  docModel.insert(body, 0, assignIds(parseMarkdown('段落。\n')))
  const p = body.get(0) as Y.XmlElement
  p.setAttribute('futureCaption', '説明')
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== room) Y.applyUpdate(room, u, doc)
  })
  const awareness = new Awareness(doc)
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({
    element,
    doc,
    tabId: tab,
    awareness,
    user: { name: 'a', color: '#111111' },
    label: '本文',
  })
  cleanup.push(() => {
    ed.destroy()
    awareness.destroy()
    element.remove()
  })
  const pm = editorOf.get(ed)!
  pm.commands.setTextSelection(2)
  pm.commands.insertContent('あ')
  expect((body.get(0) as Y.XmlElement).toString()).toContain('あ')
  expect((body.get(0) as Y.XmlElement).getAttribute('futureCaption')).toBeUndefined()
})
