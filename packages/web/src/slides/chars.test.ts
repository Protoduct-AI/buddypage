// SPEC v07 L9 (5): 欄の字数は、画面（欄のエディター）と部屋で同じ数え方。でたらめな中身で、エディターが持つ中身の数と、
// 部屋の文書（Y.Doc）から読んだ中身の数が同じことを見る。
import { afterEach, describe, expect, test } from 'bun:test'
import { createDocEditor } from '@app/editor/browser'
import { parseMarkdown } from '@app/editor'
import { createDeck, readSlotNodes, setSlotNodes, slotChars, slotTabId } from '@app/slides'
import * as Y from 'yjs'
import { narrowOf } from './slot-editor'

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const PIECES = [
  'あ',
  '漢字',
  'a',
  ' ',
  '😀',
  '👨‍👩‍👧',
  'é',
  '́',
  '**太**',
  '*斜*',
  '`c`',
  '[l](https://e.example)',
  '  \n',
]
function randomMarkdown(seed: number): string {
  let x = seed
  const rnd = () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    return x / 0x7fffffff
  }
  const paras: string[] = []
  const n = 1 + Math.floor(rnd() * 4)
  for (let i = 0; i < n; i++) {
    let p = rnd() < 0.3 ? '- ' : ''
    const len = 1 + Math.floor(rnd() * 12)
    for (let k = 0; k < len; k++) p += PIECES[Math.floor(rnd() * PIECES.length)]
    paras.push(p.trim() || 'x')
  }
  return paras.join('\n\n')
}

describe('the field and the room count characters the same way', () => {
  test('200 random contents', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const doc = new Y.Doc()
      const [id] = createDeck(doc, [{ layout: 'content' }])
      setSlotNodes(doc, id!, 'body', parseMarkdown(randomMarkdown(seed)))
      const element = document.createElement('div')
      document.body.appendChild(element)
      const ed = createDocEditor({ element, doc, tabId: slotTabId(id!, 'body'), narrow: narrowOf('text') })
      cleanup.push(() => {
        ed.destroy()
        element.remove()
      })
      const room = slotChars(readSlotNodes(doc, id!, 'body'))
      const screen = slotChars(ed.content())
      expect(screen).toBe(room)
      ed.destroy()
      cleanup.pop()
      element.remove()
    }
  })
})
