// 欄を狭める口（DocEditorOptions.narrow。TL-4）。決まりはテストの中で書く（スライドの欄と同じ形。`@app/slides` は
// このパッケージを読み込むので、ここからは読み込まない）。口を渡さないときの動きは editor.test.ts が見る。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createDocEditor, type DocEditor, type EditorNarrow } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const LISTS = new Set(['bulletList', 'orderedList'])
const CHILDREN: Record<'line' | 'text', Record<string, string[]>> = {
  line: { '': ['paragraph'], paragraph: ['text'] },
  text: {
    '': ['paragraph', 'bulletList', 'orderedList'],
    paragraph: ['text', 'hardBreak'],
    bulletList: ['listItem'],
    orderedList: ['listItem'],
    listItem: ['paragraph', 'bulletList', 'orderedList'],
  },
}
const narrowFor = (kind: 'line' | 'text', extra: Partial<EditorNarrow> = {}): EditorNarrow => ({
  allowsChild: (ancestors, child) => {
    const parent = ancestors.at(-1) ?? ''
    if (!(CHILDREN[kind][parent] ?? []).includes(child)) return false
    if (LISTS.has(child) && ancestors.filter((a) => LISTS.has(a)).length >= 2) return false
    return true
  },
  allowsMark: (mark) => kind === 'text' && ['bold', 'italic', 'code', 'link'].includes(mark),
  ...(kind === 'line' ? { maxBlocks: 1 } : {}),
  ...extra,
})

function open(markdown: string, narrow?: EditorNarrow) {
  const doc = new Y.Doc()
  const tabId = addTab(doc, '欄')
  if (markdown) docModel.insert(tabBody(doc, tabId), 0, assignIds(parseMarkdown(markdown)))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, ...(narrow ? { narrow } : {}) })
  const events: string[] = []
  for (const e of ['narrowed', 'notAllowed', 'tooLong'] as const) ed.on(e, () => events.push(e))
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  const pm = editorOf.get(ed)!
  const stored = () => docModel.blocks(tabBody(doc, tabId)).map((b) => docModel.toNode(b))
  return { ed, pm, doc, tabId, events, stored }
}

const types = (nodes: DocNode[]): string[] => {
  const out: string[] = []
  const walk = (n: DocNode) => {
    out.push(n.type)
    for (const m of n.marks ?? []) out.push(`mark:${m.type}`)
    for (const c of n.content ?? []) walk(c)
  }
  for (const n of nodes) walk(n)
  return out
}
const flush = () => new Promise((r) => setTimeout(r, 0))

function endOf(ed: DocEditor) {
  const pm = editorOf.get(ed)!
  pm.commands.setTextSelection(pm.state.doc.content.size - 1)
}

describe('without narrow (the document screen)', () => {
  test('headings and tables still go in', () => {
    const { ed, stored } = open('本文')
    endOf(ed)
    expect(ed.run({ type: 'heading', level: 2 })).toBe(true)
    expect(types(stored())).toContain('heading')
  })
})

describe('text slot', () => {
  test('a heading, a quote, a code block or a checklist from the toolbar or a shortcut is refused', async () => {
    const { ed, stored, events } = open('本文の段落', narrowFor('text'))
    endOf(ed)
    for (const type of ['blockquote', 'codeBlock', 'taskList'] as const) expect(ed.run({ type })).toBe(false)
    expect(ed.run({ type: 'heading', level: 1 })).toBe(false)
    expect(ed.run({ type: 'strike' })).toBe(false)
    expect(ed.run({ type: 'horizontalRule' })).toBe(false)
    expect(types(stored())).toEqual(['paragraph', 'text'])
    await flush()
    expect(events).toContain('notAllowed')
  })

  test('bold, lists and line breaks still work', () => {
    const { ed, pm, stored } = open('本文の段落', narrowFor('text'))
    pm.commands.setTextSelection({ from: 1, to: 3 })
    expect(ed.run({ type: 'bold' })).toBe(true)
    expect(ed.run({ type: 'bulletList' })).toBe(true)
    expect(types(stored())).toEqual(['bulletList', 'listItem', 'paragraph', 'text', 'mark:bold', 'text'])
  })

  test('lists nest at most two levels', () => {
    const { pm, stored } = open('- 一\n  - 二\n  - 三\n', narrowFor('text'))
    let at = -1
    pm.state.doc.descendants((n, p) => {
      if (at < 0 && n.isText && n.text === '三') at = p
    })
    // 「三」を「二」の下へ下げると三段になるので、通さない。
    pm.commands.setTextSelection(at + 1)
    pm.commands.sinkListItem('listItem')
    const depth = (nodes: DocNode[], d = 0): number =>
      Math.max(d, ...nodes.map((n) => depth(n.content ?? [], LISTS.has(n.type) ? d + 1 : d)))
    expect(depth(stored())).toBe(2)
    expect(JSON.stringify(stored())).toContain('三')
  })

  test('the "# " input rule is off, so the typed characters stay as text', () => {
    const { pm, stored } = open('', narrowFor('text'))
    pm.commands.setTextSelection(1)
    for (const ch of '# 見出し') {
      const { from, to } = pm.state.selection
      const handled = pm.view.someProp('handleTextInput', (f) => f(pm.view, from, to, ch, () => pm.state.tr))
      if (!handled) pm.view.dispatch(pm.state.tr.insertText(ch, from, to))
    }
    expect(types(stored())).toEqual(['paragraph', 'text'])
    expect(JSON.stringify(stored())).toContain('# 見出し')
  })

  test('pasting a heading, a quote, a table and a divider keeps the words as paragraphs', async () => {
    const { ed, pm, stored, events } = open('', narrowFor('text'))
    pm.commands.setTextSelection(1)
    pm.view.pasteHTML(
      '<h2>見出し</h2><blockquote><p>引用の文</p></blockquote><table><tr><td>セル</td></tr></table><hr><ul><li><p><s>線</s><strong>太</strong></p></li></ul><pre><code>x = 1</code></pre>',
    )
    const got = stored()
    const all = types(got)
    for (const bad of ['heading', 'blockquote', 'table', 'tableRow', 'tableCell', 'horizontalRule', 'codeBlock'])
      expect(all).not.toContain(bad)
    expect(all).not.toContain('mark:strike')
    expect(all).toContain('mark:bold')
    const text = JSON.stringify(got)
    for (const word of ['見出し', '引用の文', 'セル', '線', '太', 'x = 1']) expect(text).toContain(word)
    await flush()
    expect(events).toContain('narrowed')
    void ed
  })

  test('pasting allowed parts goes in unchanged and says nothing', async () => {
    const { pm, stored, events } = open('', narrowFor('text'))
    pm.commands.setTextSelection(1)
    pm.view.pasteHTML('<p>一つ <strong>太</strong></p><ul><li><p>項目</p></li></ul>')
    expect(types(stored())).toEqual([
      'paragraph',
      'text',
      'text',
      'mark:bold',
      'bulletList',
      'listItem',
      'paragraph',
      'text',
    ])
    await flush()
    expect(events).toEqual([])
  })

  test('the character limit refuses growing past it, but deleting still works', async () => {
    const { ed, pm, stored, events } = open('12345', narrowFor('text', { maxChars: 6 }))
    endOf(ed)
    expect(ed.run({ type: 'insertText', text: '6' })).toBe(true)
    expect(ed.run({ type: 'insertText', text: '7' })).toBe(false)
    expect(JSON.stringify(stored())).toContain('123456')
    await flush()
    expect(events).toContain('tooLong')
    pm.commands.setTextSelection({ from: 1, to: 3 })
    pm.commands.deleteSelection()
    expect(JSON.stringify(stored())).toContain('3456')
  })
})

describe('line slot (a title)', () => {
  test('Enter, line breaks and bold are refused; typing goes in', () => {
    const { ed, pm, stored } = open('題', narrowFor('line'))
    endOf(ed)
    expect(ed.run({ type: 'insertText', text: 'の続き' })).toBe(true)
    expect(pm.commands.splitBlock()).toBe(true) // Tiptap は成功と言うが、見張りが通さない
    expect(ed.run({ type: 'hardBreak' })).toBe(false)
    pm.commands.setTextSelection({ from: 1, to: 2 })
    expect(ed.run({ type: 'bold' })).toBe(false)
    expect(stored()).toHaveLength(1)
    expect(types(stored())).toEqual(['paragraph', 'text'])
    expect(JSON.stringify(stored())).toContain('題の続き')
  })

  test('pasting several paragraphs makes one line joined by spaces', () => {
    const { pm, stored } = open('', narrowFor('line'))
    pm.commands.setTextSelection(1)
    pm.view.pasteHTML('<h1>一行め</h1><p>二行め<br>三行め</p><ul><li><p>四</p></li></ul>')
    const got = stored()
    expect(got).toHaveLength(1)
    expect(types(got)).not.toContain('hardBreak')
    const text = (got[0]!.content ?? []).map((c) => c.text).join('')
    expect(text).toBe('一行め 二行め 三行め 四')
  })

  test('content from the room that breaks the count (two paragraphs from two people) still shows and can be fixed', () => {
    const { pm, stored } = open('一つめ\n\n二つめ', narrowFor('line'))
    expect(pm.state.doc.childCount).toBe(2)
    // 2つめを消す（数が減る編集は通る）。
    const second = pm.state.doc.child(0).nodeSize
    pm.commands.deleteRange({ from: second, to: pm.state.doc.content.size })
    expect(stored()).toHaveLength(1)
  })

  test('changes from other people are never stopped', () => {
    const { doc, tabId, pm } = open('題', narrowFor('line'))
    doc.transact(() => {
      docModel.insert(tabBody(doc, tabId), 1, assignIds(parseMarkdown('## 相手の見出し')))
    }, 'remote')
    expect(pm.state.doc.childCount).toBe(2)
  })
})

describe('narrow: only growth is stopped, and Japanese input is never cut in the middle (SPEC v07 L9)', () => {
  test('editing next to an existing heading from the room still works (the count does not grow)', () => {
    const { pm, doc, tabId, stored } = open('本文', narrowFor('text'))
    doc.transact(() => {
      docModel.insert(tabBody(doc, tabId), 0, assignIds(parseMarkdown('## 相手の見出し')))
    }, 'remote')
    expect(pm.state.doc.firstChild?.type.name).toBe('heading')
    // 見出しの文字を直す・見出しの属性を変える（ID を付ける仕組みと同じ形の取引）。
    pm.commands.setTextSelection(3)
    pm.commands.insertContent('X')
    const head = pm.state.doc.firstChild!
    pm.view.dispatch(pm.state.tr.setNodeMarkup(0, undefined, { ...head.attrs, level: 3 }))
    expect(JSON.stringify(stored())).toContain('相手Xの見出し')
    expect(stored()[0]?.attrs?.level).toBe(3)
  })

  test('the character count uses the function the caller passes', () => {
    const seen: number[] = []
    const { ed } = open(
      '一二三',
      narrowFor('text', {
        maxChars: 4,
        // 字を2つに数える数え方（呼ぶ側の関数が使われていることを見るため）。
        chars: (nodes) => {
          const n =
            2 * [...JSON.stringify(nodes).matchAll(/"text":"([^"]*)"/g)].reduce((k, m) => k + [...m[1]!].length, 0)
          seen.push(n)
          return n
        },
      }),
    )
    endOf(ed)
    // 一二三（6）→ 一二三四（8）: 上限 4 を越えて増えるので止まる。
    expect(ed.run({ type: 'insertText', text: '四' })).toBe(false)
    expect(seen).toContain(8)
  })

  test('during composition, a part that is not allowed is not stopped; after it ends, only that change is taken back', async () => {
    const { ed, pm, stored, events } = open('題', narrowFor('line'))
    endOf(ed)
    const dom = pm.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
    // 変換中に、題の欄に2つめの段落ができる取引（見張りは、変換中は止めない）。
    pm.view.dispatch(pm.state.tr.split(pm.state.selection.from))
    expect(stored()).toHaveLength(2)
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(stored()).toHaveLength(1)
    expect(JSON.stringify(stored())).toContain('題')
    expect(events).toContain('notAllowed')
  })

  test('during composition, only a change past the character limit is stopped (the room would refuse it)', async () => {
    const { ed, pm, stored, events } = open('12345', narrowFor('text', { maxChars: 6 }))
    endOf(ed)
    const dom = pm.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
    pm.view.dispatch(pm.state.tr.insertText('に', pm.state.selection.from))
    pm.view.dispatch(pm.state.tr.insertText('ほ', pm.state.selection.from))
    expect(JSON.stringify(stored())).toContain('12345に')
    expect(JSON.stringify(stored())).not.toContain('ほ')
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'に', bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(JSON.stringify(stored())).toContain('12345に')
    expect(events).toContain('tooLong')
  })

  test('a composition that stays within the limit is kept', async () => {
    const { ed, pm, stored, events } = open('12', narrowFor('text', { maxChars: 6 }))
    endOf(ed)
    const dom = pm.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
    pm.view.dispatch(pm.state.tr.insertText('日本', pm.state.selection.from))
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '日本', bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(JSON.stringify(stored())).toContain('12日本')
    expect(events).toEqual([])
  })
})

// コードレビュー TL-4 の1往復め（中）: 欄の取り消し・やり直しは、Y.UndoManager が Yjs を直に戻すので、取引の見張りを通らない。
// 行う前に戻る中身を数え、上限を越えて増えるなら行わない（部屋に断られて、手元の文を失わないように）。
describe('undo and redo respect the limits before they run', () => {
  const textOfDoc = (pm: ReturnType<typeof open>['pm']) => pm.state.doc.textContent

  function setupFull() {
    const opened = open('a'.repeat(4990), narrowFor('text', { maxChars: 5000 }))
    const { pm, doc, tabId } = opened
    // a が 100 字を消す（画面の操作。取り消しの記録に入る）。
    pm.view.dispatch(pm.state.tr.delete(1, 101))
    expect(textOfDoc(pm).length).toBe(4890)
    // b が 100 字を足す（部屋から届く）。
    doc.transact(() => {
      const p = tabBody(doc, tabId).get(0) as Y.XmlElement
      ;(p.get(0) as Y.XmlText).insert(0, 'b'.repeat(100))
    }, 'remote')
    expect(textOfDoc(pm).length).toBe(4990)
    return opened
  }

  test('the undo command refuses when bringing the deleted text back would pass the limit', async () => {
    const { ed, pm, events } = setupFull()
    expect(ed.run({ type: 'undo' })).toBe(false)
    expect(textOfDoc(pm).length).toBe(4990)
    await flush()
    expect(events).toContain('tooLong')
  })

  // キー（Ctrl/⌘+Z）は、happy-dom では文書のエディターでも取り消しが動かないので、e2e（slides-edit.spec.ts）で見る。

  test('an undo that stays within the limit runs, and so does its redo', () => {
    const { ed, pm } = open('a'.repeat(100), narrowFor('text', { maxChars: 5000 }))
    pm.view.dispatch(pm.state.tr.delete(1, 51))
    expect(textOfDoc(pm).length).toBe(50)
    expect(ed.run({ type: 'undo' })).toBe(true)
    expect(textOfDoc(pm).length).toBe(100)
    expect(ed.run({ type: 'redo' })).toBe(true)
    expect(textOfDoc(pm).length).toBe(50)
  })

  test('without narrow, undo is unchanged (the document editor)', () => {
    const { ed, pm } = open('a'.repeat(100))
    pm.view.dispatch(pm.state.tr.delete(1, 51))
    expect(ed.run({ type: 'undo' })).toBe(true)
    expect(textOfDoc(pm).length).toBe(100)
  })
})

// TQ-12: 中身まるごとの形（表の大きさ・グラフの数）。決まりはテストの中で書く（`@app/slides` の slotShapeOver と同じ形）。
describe('shape: tables and charts in a text slot (TQ-12)', () => {
  const TABLE_CHILDREN: Record<string, string[]> = {
    '': ['paragraph', 'bulletList', 'orderedList', 'table', 'codeBlock'],
    table: ['tableRow'],
    tableRow: ['tableHeader', 'tableCell'],
    tableHeader: ['paragraph'],
    tableCell: ['paragraph'],
    codeBlock: ['text'],
  }
  const shape = (nodes: DocNode[]): number => {
    let over = 0
    let charts = 0
    for (const n of nodes) {
      if (n.type === 'table') {
        const rows = n.content ?? []
        if (rows.length > 3) over++
        if (rows.some((r) => (r.content ?? []).length > 3)) over++
      }
      if (n.type === 'codeBlock') {
        if (n.attrs?.language === 'chart') charts++
        else over++
      }
    }
    return over + Math.max(0, charts - 1)
  }
  const slotNarrow = (): EditorNarrow =>
    narrowFor('text', {
      allowsChild: (ancestors, child) => {
        const parent = ancestors.at(-1) ?? ''
        return (TABLE_CHILDREN[parent] ?? CHILDREN.text[parent] ?? []).includes(child)
      },
      shape,
      shapeNodes: ['table', 'codeBlock'],
    })

  test('insertCodeBlock puts a chart in one step, replaces an empty paragraph, and leaves a paragraph after it', () => {
    const { ed, stored } = open('', slotNarrow())
    expect(ed.run({ type: 'insertCodeBlock', language: 'chart', source: 'x,v\nA,1' })).toBe(true)
    const nodes = stored()
    expect(nodes.map((n) => n.type)).toEqual(['codeBlock', 'paragraph'])
    expect(nodes[0]!.attrs?.language).toBe('chart')
    expect(nodes[0]!.content?.[0]?.text).toBe('x,v\nA,1')
  })

  test('insertCodeBlock goes after the current block and refuses a bad language or empty source', () => {
    const { ed, stored, pm } = open('前の段落\n\n後の段落', slotNarrow())
    pm.commands.setTextSelection(2)
    expect(ed.run({ type: 'insertCodeBlock', language: 'Chart!', source: 'x' })).toBe(false)
    expect(ed.run({ type: 'insertCodeBlock', language: 'chart', source: '' })).toBe(false)
    expect(ed.run({ type: 'insertCodeBlock', language: 'chart', source: 'x,v\nA,1' })).toBe(true)
    expect(stored().map((n) => n.type)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
  })

  test('can() is false when the command would break the shape (a second chart, a 4th column); without narrow it is true', () => {
    const { ed, pm, stored } = open('', slotNarrow())
    const chart = { type: 'insertCodeBlock', language: 'chart', source: 'x,v\nA,1' } as const
    const before = JSON.stringify(stored())
    expect(ed.can(chart)).toBe(true)
    // can() は試すだけで、文書を変えない。
    expect(JSON.stringify(stored())).toBe(before)
    ed.run(chart)
    expect(ed.can(chart)).toBe(false)
    expect(ed.run(chart)).toBe(false)
    expect(ed.run({ type: 'insertTable', rows: 3, cols: 3 })).toBe(true)
    // カーソルは表の中。4列めは決まりの外。
    pm.commands.setTextSelection(pm.state.doc.content.size - 6)
    expect(ed.isActive({ type: 'table' })).toBe(true)
    const withTable = JSON.stringify(stored())
    expect(ed.can({ type: 'addColumnAfter' })).toBe(false)
    expect(ed.can({ type: 'deleteColumn' })).toBe(true)
    expect(JSON.stringify(stored())).toBe(withTable)

    const free = open('')
    free.ed.run(chart)
    expect(free.ed.can(chart)).toBe(true)
  })

  test('a shape-growing change from this screen is stopped; one that does not grow it goes in', async () => {
    const { pm, events, stored } = open('', slotNarrow())
    const schema = pm.state.schema
    const code = (lang: string) => schema.nodes.codeBlock!.create({ language: lang }, schema.text('x'))
    pm.view.dispatch(pm.state.tr.insert(0, code('js')))
    expect(stored().some((n) => n.type === 'codeBlock')).toBe(false)
    await flush()
    expect(events).toContain('notAllowed')
    pm.view.dispatch(pm.state.tr.insert(0, code('chart')))
    expect(stored().filter((n) => n.type === 'codeBlock')).toHaveLength(1)
  })
})
