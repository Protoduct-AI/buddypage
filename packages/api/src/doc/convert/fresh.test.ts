// T2b-17（SPEC v08 2f 章 F14）: 複製したばかりの文書を、今の中身だけから始める更新。
import { describe, expect, test } from 'bun:test'
import { addTab, assignIds, docModel, listTabs, parseMarkdown, tabBody, tabsArray } from '@app/editor'
import { DOC_TEXT_FIELD } from '@app/shared'
import * as Y from 'yjs'
import { countStructs } from '../../room/structs'
import { readDocContent } from '../read/tabs'
import { docFreshStartUpdate } from './fresh'

const firstText = (doc: Y.Doc, tabId: string) => (tabBody(doc, tabId).get(0) as Y.XmlElement).get(0) as Y.XmlText

/** 書式の付け外しと途中の1字直しで、構造を増やした文書（TC-2 の測りで増える場面）。消したタブも1つ。 */
function churned(): { doc: Y.Doc; keep: string[] } {
  const doc = new Y.Doc()
  doc.clientID = 101
  let first = ''
  let gone = ''
  let second = ''
  doc.transact(() => {
    first = addTab(doc, '一つ目')
    gone = addTab(doc, '消すタブ')
    second = addTab(doc, '二つ目')
    docModel.insert(tabBody(doc, first), 0, assignIds(parseMarkdown('# 見出し\n\n本文の **太い** 段落\n\n- 項目')))
    docModel.insert(tabBody(doc, gone), 0, assignIds(parseMarkdown('消える中身')))
    docModel.insert(tabBody(doc, second), 0, assignIds(parseMarkdown('二つ目の本文')))
  })
  const text = firstText(doc, first)
  for (let i = 0; i < 300; i++) {
    doc.transact(() => text.format(1, 1, { italic: {} }))
    doc.transact(() => text.format(1, 1, { italic: null }))
    doc.transact(() => {
      text.insert(2, 'x')
      text.delete(2, 1)
    })
  }
  doc.transact(() => {
    const tabs = tabsArray(doc)
    const at = tabs.toArray().findIndex((m) => m.get('id') === gone)
    tabs.delete(at, 1)
  })
  return { doc, keep: [first, second] }
}

describe('docFreshStartUpdate', () => {
  test('the copy has the same tabs and content, without the history: far fewer structs', () => {
    const { doc, keep } = churned()
    const bytes = Y.encodeStateAsUpdate(doc)
    // 版の写しをそのまま当てた写し（今の複製の形）は、構造の数を引き継ぐ。
    const asIs = new Y.Doc()
    Y.applyUpdate(asIs, bytes)
    const before = countStructs(asIs)
    expect(before).toBeGreaterThan(500)

    const update = docFreshStartUpdate(bytes)
    expect(update).not.toBeNull()
    const copy = new Y.Doc()
    Y.applyUpdate(copy, update as Uint8Array)
    const after = countStructs(copy)
    expect(after).toBeLessThan(60)
    expect(after * 10).toBeLessThan(before)
    // 中身は同じ（タブの順・ID・題、節・書式・ブロックの ID）。消したタブは写らない。
    expect(listTabs(copy).map((t) => t.id)).toEqual(keep)
    expect(readDocContent(copy)).toEqual(readDocContent(asIs))
    expect(copy.share.has(DOC_TEXT_FIELD)).toBe(false)
    for (const d of [doc, asIs, copy]) d.destroy()
  })

  test('an old-form (plain text) version, a version without tabs, and unreadable bytes give null', () => {
    const plain = new Y.Doc()
    plain.getText(DOC_TEXT_FIELD).insert(0, '素の文字')
    expect(docFreshStartUpdate(Y.encodeStateAsUpdate(plain))).toBeNull()
    expect(docFreshStartUpdate(Y.encodeStateAsUpdate(new Y.Doc()))).toBeNull()
    expect(docFreshStartUpdate(new Uint8Array([1, 2, 3, 250]))).toBeNull()
    plain.destroy()
  })

  test('an empty tab stays in the copy (empty body)', () => {
    const doc = new Y.Doc()
    const id = addTab(doc, '')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, docFreshStartUpdate(Y.encodeStateAsUpdate(doc)) as Uint8Array)
    expect(listTabs(copy)).toEqual([{ id, title: '' }])
    expect(tabBody(copy, id).length).toBe(0)
    doc.destroy()
    copy.destroy()
  })
})
