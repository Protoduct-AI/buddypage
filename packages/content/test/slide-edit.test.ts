// TG-6: 枠の中の文字の直し（edit.ts）の、DOM の要らない所。枠の中の動きは e2e/slide-edit.spec.ts。
import { describe, expect, test } from 'bun:test'
import { ALLOWED_INPUT, textToSend } from '../src/slide/edit'

describe('textToSend: エンジンが入れたノーブレークスペース', () => {
  test('打って変わった所の NBSP は空白にする', () => {
    expect(textToSend('Hello', 'Hello ')).toBe('Hello ')
    expect(textToSend('Hello', 'Hello world')).toBe('Hello world')
  })
  test('前に送った空白が、DOM で NBSP になっただけなら変わらない', () => {
    expect(textToSend('Hello ', 'Hello ')).toBe('Hello ')
    expect(textToSend('a b', 'a b!')).toBe('a b!')
  })
  test('前からある NBSP（ソースの &nbsp;）は、そのまま', () => {
    expect(textToSend('a b', 'a bc')).toBe('a bc')
    expect(textToSend('a b', 'Xa b')).toBe('Xa b')
  })
  test('ふつうの直し', () => {
    expect(textToSend('Hello', '')).toBe('')
    expect(textToSend('', 'Hi')).toBe('Hi')
    expect(textToSend('はい', 'はいはい')).toBe('はいはい')
  })
})

describe('通す入力の種類（4.3 の 4）', () => {
  test('文字の出し入れと変換だけ。改行・書式・取り消し・落とすは通さない', () => {
    for (const t of ['insertText', 'deleteCompositionText', 'insertFromComposition', 'insertFromPaste', 'deleteByCut'])
      expect(ALLOWED_INPUT.has(t)).toBe(true)
    for (const t of ['insertParagraph', 'insertLineBreak', 'formatBold', 'historyUndo', 'historyRedo', 'insertFromDrop'])
      expect(ALLOWED_INPUT.has(t)).toBe(false)
  })
})
