// 段1の素の文字 → エディターの形の変換（SPEC v05 3章「形を変える決まり」の 3）。
import { describe, expect, test } from 'bun:test'
import { canonical, isBlockId, stripIds, validateNodes } from '@app/editor'
import * as Y from 'yjs'
import { readDocContent } from '../read/tabs'
import { editorStartUpdate, replaceContentUpdate } from './build'
import { cleanPlainText, nodesToPlainText, plainTextToNodes } from './plain'

const para = (text: string) =>
  text === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text }] }

describe('plain text to paragraphs', () => {
  test('one paragraph per line; an empty line is an empty paragraph; every paragraph has its own id', () => {
    const nodes = plainTextToNodes('一行目\n\n三行目\n')
    expect(stripIds(nodes)).toEqual([para('一行目'), para(''), para('三行目'), para('')])
    const ids = nodes.map((n) => n.attrs?.id)
    expect(ids.every(isBlockId)).toBe(true)
    expect(new Set(ids).size).toBe(4)
    expect(validateNodes(nodes)).toEqual([])
  })

  test('an empty document is one empty paragraph', () => {
    expect(stripIds(plainTextToNodes(''))).toEqual([para('')])
  })

  test('CRLF counts as LF; control characters other than LF and tab are dropped (a lone CR too)', () => {
    expect(cleanPlainText('a\r\nb\rc\u0000d\u0007e\u001bf\u007fg\u0085h\ti')).toBe('a\nbcdefgh\ti')
    expect(stripIds(plainTextToNodes('a\r\nb\u0001'))).toEqual([para('a'), para('b')])
    // 捨てた後に空になった行は、空の段落
    expect(stripIds(plainTextToNodes('\u0002\n x'))).toEqual([para(''), para(' x')])
  })

  test('tabs, emoji, combining marks, variation selectors and U+2028 stay as they are', () => {
    const text = '\tタブ 👩‍👩‍👧 が゙ 葛\u{E0100} 行 区切り'
    expect(nodesToPlainText(plainTextToNodes(text))).toBe(text)
  })

  test('random texts come back the same (after cleaning) through paragraphs, and the nodes are always valid', () => {
    const alphabet = ['a', 'あ', '\n', '\r\n', '\r', '\t', ' ', '\u0000', '\u0085', '😀', ' ', '\n\n']
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let i = 0; i < 500; i++) {
      let text = ''
      const len = rnd(40)
      for (let j = 0; j < len; j++) text += alphabet[rnd(alphabet.length)]
      const nodes = plainTextToNodes(text)
      expect(nodesToPlainText(nodes)).toBe(cleanPlainText(text))
      expect(validateNodes(nodes)).toEqual([])
      expect(() => canonical(nodes)).not.toThrow()
    }
  })
})

describe('building the editor form in Yjs', () => {
  test('a stage 1 document: the plain text is deleted, one tab is made, the paragraphs go in; reading gives the same text', () => {
    const doc = new Y.Doc()
    doc.getText('body').insert(0, 'こんにちは\n世界')
    const built = editorStartUpdate(doc, plainTextToNodes(doc.getText('body').toString()))
    Y.applyUpdate(doc, built.update)
    expect(doc.getText('body').toString()).toBe('')
    const content = readDocContent(doc)
    expect(content.form).toBe('editor')
    expect(content.tabs).toHaveLength(1)
    expect(nodesToPlainText(content.tabs[0]!.nodes)).toBe('こんにちは\n世界')
    expect(built.structs).toBeGreaterThan(0)
    expect(built.storedBytes).toBe(Y.encodeStateAsUpdate(doc).byteLength)
    // もう変えた文書には使えない（二重に変えない）
    expect(() => editorStartUpdate(doc, plainTextToNodes('x'))).toThrow()
  })

  test('replacing the content of the first tab keeps the tab and leaves exactly the new paragraphs', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, editorStartUpdate(doc, plainTextToNodes('前の中身\n二行目')).update)
    const before = readDocContent(doc).tabs[0]!.id
    Y.applyUpdate(doc, replaceContentUpdate(doc, plainTextToNodes('戻した中身')).update)
    const content = readDocContent(doc)
    expect(content.tabs.map((t) => t.id)).toEqual([before])
    expect(nodesToPlainText(content.tabs[0]!.nodes)).toBe('戻した中身')
  })
})

describe('captions are visible text (TE-2)', () => {
  test('an image gives its caption; a row gives the captions it has; no caption is an empty line as before', () => {
    const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(
      nodesToPlainText([
        { type: 'image', attrs: { attachment: A, caption: '説明' } },
        { type: 'image', attrs: { attachment: A } },
        {
          type: 'gallery',
          attrs: { columns: null },
          content: [
            { type: 'image', attrs: { attachment: A, caption: '一' } },
            { type: 'image', attrs: { attachment: A } },
            { type: 'image', attrs: { attachment: A, caption: '三' } },
          ],
        },
        { type: 'callout', attrs: { kind: 'note' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '囲み' }] }] },
      ]),
    ).toBe('説明\n\n一\n三\n囲み')
  })
})
