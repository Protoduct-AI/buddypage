// 画面のエディター（createDocEditor）を happy-dom のページに置き、本物の画面と同じく Yjs でつなぐ。
// 試作B から: test/helpers/suite.ts の「合格条件3」（人の編集）、「画面のリンクの機能も、部屋と同じ決まり」、
// test/tiptap.test.ts の「人が画面で項目を足す（Enter）」「TrailingNode」、T2a-0 の貼り付けの確かめ（貼った後の ID）。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { type CaretPeer, createDocEditor } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds, linkUrls } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { isSafeUrl } from '../src/url'
import { MAX_DEPTH, validateBody, validateNodes } from '../src/validate'
import { docModel, scanIds } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const START =
  '# 題\n\n最初の段落です。ここは人が直します。\n\n二つめの段落です。\n\n三つめの段落です。\n\n四つめの段落です。\n'
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

/** The room's document and the tabs in it. */
function makeRoom(markdown = START, more: string[] = []) {
  const room = new Y.Doc()
  const tabs = [markdown, ...more].map((md, i) => {
    const id = addTab(room, `タブ${i + 1}`)
    docModel.insert(tabBody(room, id), 0, assignIds(parseMarkdown(md)))
    return id
  })
  return { room, tabs }
}

/** A person's page: its own Y.Doc, kept in sync with the room (like the WebSocket would). */
function join(
  room: Y.Doc,
  tabId: string,
  name: string,
  opts: { editable?: boolean; labels?: Parameters<typeof createDocEditor>[0]['labels'] } = {},
) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
  const toRoom = (u: Uint8Array, origin: unknown) => {
    if (origin !== room) Y.applyUpdate(room, u, doc)
  }
  const fromRoom = (u: Uint8Array, origin: unknown) => {
    if (origin !== doc) Y.applyUpdate(doc, u, room)
  }
  doc.on('update', toRoom)
  room.on('update', fromRoom)
  const awareness = new Awareness(doc)
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({
    element,
    doc,
    tabId,
    awareness,
    user: { name, color: '#111111' },
    label: '本文',
    ...opts,
  })
  const pm = editorOf.get(ed)!
  cleanup.push(() => {
    ed.destroy()
    room.off('update', fromRoom)
    awareness.destroy()
    element.remove()
  })
  return { ed, pm, doc, element, ...human(pm) }
}

type PM = NonNullable<ReturnType<typeof editorOf.get>>

/** Edits the way keys do (ProseMirror transactions), by block ID. Ported from spike B test/helpers/humans.ts. */
function human(pm: PM) {
  const find = (id: string) => {
    let hit: { node: { nodeSize: number; textContent: string; attrs: Record<string, unknown> }; pos: number } | null =
      null
    pm.state.doc.forEach((node, pos) => {
      if (!hit && node.attrs.id === id) hit = { node, pos }
    })
    if (!hit) throw new Error(`block not found: ${id}`)
    return hit as { node: { nodeSize: number; textContent: string; attrs: Record<string, unknown> }; pos: number }
  }
  const select = (from: number, to = from) => pm.commands.setTextSelection({ from, to })
  const at = (text: string) => {
    let pos = -1
    pm.state.doc.descendants((node, p) => {
      if (pos < 0 && node.isText && node.text!.includes(text)) pos = p + node.text!.indexOf(text)
    })
    return pos
  }
  return {
    ids: () => {
      const out: (string | null)[] = []
      pm.state.doc.forEach((n) => {
        out.push((n.attrs.id as string) ?? null)
      })
      return out
    },
    text: (id: string) => find(id).node.textContent,
    type(id: string, text: string, where: 'end' | 'start' | number = 'end') {
      const { node, pos } = find(id)
      let p = where === 'end' ? pos + node.nodeSize - 1 : where === 'start' ? pos + 1 : pos + 1 + where
      for (const ch of text) {
        pm.view.dispatch(pm.state.tr.insertText(ch, p))
        p += ch.length
      }
    },
    insertParagraphAfter(id: string, text: string) {
      const { node, pos } = find(id)
      pm.commands.insertContentAt(pos + node.nodeSize, { type: 'paragraph', content: [{ type: 'text', text }] })
    },
    remove(id: string) {
      const { node, pos } = find(id)
      pm.commands.deleteRange({ from: pos, to: pos + node.nodeSize })
    },
    move(id: string, toIndex: number) {
      const { node, pos } = find(id)
      const tr = pm.state.tr.delete(pos, pos + node.nodeSize)
      let insertAt = tr.doc.content.size
      tr.doc.forEach((_n, offset, index) => {
        if (index === toIndex) insertAt = offset
      })
      tr.insert(insertAt, node as never)
      pm.view.dispatch(tr)
    },
    split(id: string, offset: number) {
      select(find(id).pos + 1 + offset)
      pm.commands.enter()
    },
    joinBackward(id: string) {
      select(find(id).pos + 1)
      pm.commands.joinBackward()
    },
    selectBlockStart(id: string) {
      select(find(id).pos + 1)
    },
    selectText(text: string) {
      const p = at(text)
      if (p < 0) throw new Error(`text not found: ${text}`)
      select(p, p + text.length)
    },
    caretAfter(text: string) {
      select(at(text) + text.length)
    },
    /** Pastes HTML the way the browser does (a paste event with clipboard data). */
    paste(html: string, text = '') {
      const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
      Object.defineProperty(event, 'clipboardData', {
        value: {
          getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
          types: ['text/html', 'text/plain'],
        },
      })
      pm.view.dom.dispatchEvent(event)
    },
    /** The HTML a copy of the whole tab would put on the clipboard (with the block IDs in it). */
    copyAllHtml() {
      return pm.getHTML()
    },
  }
}

const roomIds = (room: Y.Doc, tab: string) => docModel.blocks(tabBody(room, tab)).map((b) => docModel.blockId(b))

describe('IDs while a person edits', () => {
  test('typing, adding, removing, moving, heading, splitting and joining: room and two pages agree on IDs', () => {
    const { room, tabs } = makeRoom()
    const tab = tabs[0]!
    const p1 = join(room, tab, '人')
    const p2 = join(room, tab, '見ている人')
    const same = () => {
      expect(p1.ids()).toEqual(roomIds(room, tab))
      expect(p2.ids()).toEqual(roomIds(room, tab))
    }
    const start = roomIds(room, tab) as string[]
    const [h, a, b, c, d] = start
    same()

    p1.type(a!, '末尾に。')
    p1.type(a!, '先頭に。', 'start')
    p1.type(a!, '途中に。', 6)
    same()
    expect(roomIds(room, tab)).toEqual(start)

    p1.insertParagraphAfter(a!, '足した段落')
    same()
    const afterInsert = roomIds(room, tab) as string[]
    expect(afterInsert).toHaveLength(6)
    const added = afterInsert.find((x) => !start.includes(x))!
    expect(afterInsert.filter((x) => x !== added)).toEqual(start)

    p1.remove(c!)
    same()
    expect(roomIds(room, tab)).toEqual([h, a, added, b, d])

    p1.move(d!, 1)
    same()
    expect(roomIds(room, tab)).toEqual([h, d, a, added, b])
    p1.move(h!, 3)
    same()
    expect(roomIds(room, tab)).toEqual([d, a, added, h, b])

    p1.selectBlockStart(b!)
    expect(p1.ed.run({ type: 'heading', level: 2 })).toBe(true)
    same()
    expect(roomIds(room, tab)).toEqual([d, a, added, h, b])
    expect(docModel.blocks(tabBody(room, tab))[4]!.nodeName).toBe('heading')

    // 途中で分ける: 前の半分が元の ID、後ろの半分に新しい ID。
    const textD = p1.text(d!)
    p1.split(d!, 4)
    same()
    const afterSplit = roomIds(room, tab) as string[]
    expect(afterSplit[0]).toBe(d)
    const tail = afterSplit[1]!
    expect([d, a, added, h, b]).not.toContain(tail)
    expect(p1.text(d!)).toBe(textD.slice(0, 4))
    expect(p1.text(tail)).toBe(textD.slice(4))

    // つなげる: つながった先のブロックの ID が残る。
    p1.joinBackward(tail)
    same()
    expect(roomIds(room, tab)).toEqual([d, a, added, h, b])
    expect(p1.text(d!)).toBe(textD)

    // 先頭で分ける: 中身のある半分が元の ID を持つ。
    p1.split(a!, 0)
    same()
    const afterSplit0 = roomIds(room, tab) as string[]
    expect(afterSplit0.indexOf(a!)).toBe(2)
    expect(p1.text(a!).length).toBeGreaterThan(0)
    expect(p1.text(afterSplit0[1]!)).toBe('')
    expect(scanIds(room).duplicates).toEqual([])
    expect(scanIds(room).missing).toEqual([])
    expect(validateBody(tabBody(room, tab))).toEqual([])
  })

  test('Enter in a list item makes a new item with its own ID', () => {
    const { room, tabs } = makeRoom('- りんご\n- みかん\n')
    const p = join(room, tabs[0]!, '人')
    p.caretAfter('りんご')
    p.pm.commands.enter()
    const units = docModel.units(docModel.blocks(tabBody(room, tabs[0]!))[0]!)
    expect(units).toHaveLength(3)
    const ids = units.map((u) => u.id)
    expect(ids.every((id) => typeof id === 'string')).toBe(true)
    expect(new Set(ids).size).toBe(3)
    expect(scanIds(room).missingNested).toBe(0)
  })

  test('pasting a copy of the whole tab gives every pasted block and item a new ID (no duplicates)', () => {
    const { room, tabs } = makeRoom('# 題\n\n段落\n\n- 項目\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n')
    const p = join(room, tabs[0]!, '人')
    const html = p.copyAllHtml()
    expect(html).toContain('data-id=')
    p.pm.commands.setTextSelection(p.pm.state.doc.content.size - 1)
    p.paste(html)
    const scan = scanIds(room)
    expect(docModel.blocks(tabBody(room, tabs[0]!)).length).toBeGreaterThan(4)
    expect(scan.duplicates).toEqual([])
    expect(scan.missing).toEqual([])
    expect(scan.missingNested).toBe(0)
  })

  test('pasting content copied from another tab does not bring its IDs along (IDs stay unique across tabs)', () => {
    const { room, tabs } = makeRoom('# 一\n\n一の段落\n', ['# 二\n\n二の段落\n'])
    const p1 = join(room, tabs[0]!, '人')
    const p2 = join(room, tabs[1]!, '人')
    p2.pm.commands.setTextSelection(p2.pm.state.doc.content.size - 1)
    p2.paste(p1.copyAllHtml())
    const text = docModel
      .blocks(tabBody(room, tabs[1]!))
      .map((b) =>
        docModel
          .texts(b)
          .map((t) => t.toJSON())
          .join(''),
      )
      .join('|')
    expect(text).toContain('一の段落')
    expect(scanIds(room).duplicates).toEqual([])
    expect(scanIds(room).missing).toEqual([])
  })

  test('pasted HTML keeps only what the rules allow: unsafe links, images, scripts and styles do not get in', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    p.caretAfter('段落')
    p.paste(
      '<p><a href="javascript:alert(1)">悪い</a> <a href="tel:123">電話</a> <a href="https://example.com/ok" class="fixed inset-0" target="_top">良い</a></p>' +
        '<img src="https://example.com/a.png" onerror="alert(1)"><script>alert(2)</script>' +
        '<p style="position:fixed"><u>下線</u><span style="color:red">色</span></p><hr><ul><li><p>項目</p></li></ul>',
    )
    const root = tabBody(room, tabs[0]!)
    const nodes = docModel.blocks(root).map((b) => docModel.toNode(b))
    expect(JSON.stringify(nodes)).not.toMatch(/javascript|tel:|onerror|script|"image"|underline|style|inset/)
    expect(linkUrls(nodes)).toEqual(['https://example.com/ok'])
    const link = nodes[0]!.content!.find((n) => n.marks?.length)!.marks![0]!
    expect(link.attrs).toEqual({
      href: 'https://example.com/ok',
      target: '_blank',
      rel: 'noopener noreferrer nofollow ugc',
      class: null,
      title: null,
    })
    expect(linkUrls(nodes).every(isSafeUrl)).toBe(true)
    expect(validateBody(root)).toEqual([])
  })

  test('pasted attribute values are brought to allowed values (list start, cell spans and alignment, code language)', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    p.caretAfter('段落')
    p.paste(
      '<p>前</p><ol start="-5" type="disc"><li><p>番号</p></li></ol>' +
        '<pre><code class="language-js&quot;onload">x</code></pre>' +
        '<table><tr><th colspan="1000" style="text-align: justify">見出し</th></tr><tr><td rowspan="0">セル</td></tr></table>' +
        '<p data-id="&lt;script&gt;">ID の形が悪い</p>',
    )
    const root = tabBody(room, tabs[0]!)
    expect(validateBody(root)).toEqual([])
    const nodes = docModel.blocks(root).map((b) => docModel.toNode(b))
    const ol = nodes.find((n) => n.type === 'orderedList')
    expect(ol?.attrs?.start).toBe(0)
    const code = nodes.find((n) => n.type === 'codeBlock')
    expect(code?.attrs?.language ?? null).toBeNull()
    const th = nodes.find((n) => n.type === 'table')!.content![0]!.content![0]!
    expect(th.attrs?.colspan).toBe(100)
    expect(th.attrs?.align ?? null).toBeNull()
    expect(scanIds(room).missing).toEqual([])
    expect(scanIds(room).duplicates).toEqual([])
  })

  test('pasted images: only <img data-attachment> with an attachment ID becomes an image; <img src> from outside never does', () => {
    const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    p.caretAfter('段落')
    p.paste(
      `<p>前</p><img src="https://tracker.example.com/p.png" alt="追跡"><img data-attachment="${ID}" src="https://tracker.example.com/q.png" alt="図">` +
        '<img data-attachment="https://tracker.example.com/r.png" alt="偽"><p>後</p>',
    )
    const root = tabBody(room, tabs[0]!)
    const images = docModel.blocks(root).filter((b) => b.nodeName === 'image')
    expect(images.map((b) => b.getAttributes())).toEqual([
      { id: images[0]!.getAttribute('id'), attachment: ID, alt: '図' },
    ])
    expect(JSON.stringify(docModel.blocks(root).map((b) => docModel.toNode(b)))).not.toContain('tracker')
    expect(validateBody(root)).toEqual([])
    // Drawn without any outside URL.
    expect(p.pm.getHTML()).toMatch(new RegExp(`<img data-id="[a-z2-9]{10}" data-attachment="${ID}" alt="図">`))
    expect(p.pm.getHTML()).not.toContain('src=')
  })

  test('links are drawn with rel="noopener noreferrer …" whatever the document holds; anchors open in place', () => {
    const { room, tabs } = makeRoom('外へ と 中へ\n')
    const p = join(room, tabs[0]!, '人')
    p.selectText('外へ')
    p.ed.run({ type: 'setLink', href: 'https://example.com/a' })
    p.selectText('中へ')
    p.ed.run({ type: 'setLink', href: '#題' })
    let html = p.pm.getHTML()
    expect(html).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow ugc">外へ</a>',
    )
    expect(html).toContain('<a href="#題">中へ</a>')
    // Someone writes rel, target and class straight into Yjs: the drawing still uses the fixed values.
    room.transact(() => {
      const text = docModel.texts(docModel.blocks(tabBody(room, tabs[0]!))[0]!)[0]!
      text.format(0, 2, {
        link: { href: 'https://example.com/a', rel: '', target: '_top', class: 'fixed inset-0', title: null },
      })
    })
    html = p.pm.getHTML()
    expect(html).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow ugc">外へ</a>',
    )
    expect(html).not.toContain('inset-0')
    expect(html).not.toContain('_top')
  })

  test('links from the page follow the room rule: https, mailto and # are set; tel, javascript, ftp, relative are refused', () => {
    const { room, tabs } = makeRoom()
    const p = join(room, tabs[0]!, '人')
    for (const ok of ['https://example.com/a', 'mailto:a@example.com', '#題']) {
      p.selectText('ここは')
      expect([ok, p.ed.run({ type: 'setLink', href: ok })]).toEqual([ok, true])
      expect(p.ed.linkHref()).toBe(ok)
    }
    p.selectText('最初')
    for (const bad of [
      'tel:+81-3-1234-5678',
      'javascript:alert(1)',
      'ftp://example.com/x',
      '/api/secret',
      'data:text/html,x',
    ]) {
      expect([bad, p.ed.can({ type: 'setLink', href: bad })]).toEqual([bad, false])
      expect([bad, p.ed.run({ type: 'setLink', href: bad })]).toEqual([bad, false])
      // Tiptap の操作を直に使っても、リンクの拡張が断る。
      expect(p.pm.commands.setLink({ href: bad })).toBe(false)
    }
    const urls = linkUrls(docModel.blocks(tabBody(room, tabs[0]!)).map((b) => docModel.toNode(b)))
    expect(urls).toEqual(['#題'])
    expect(validateBody(tabBody(room, tabs[0]!))).toEqual([])
  })

  test('changes from others are not given IDs by the page (the room repairs IDs); no extra trailing paragraph appears', () => {
    const { room, tabs } = makeRoom('# 題\n\n段落\n')
    const p = join(room, tabs[0]!, '人')
    // ほかの人（か行儀の悪い画面）が、ID の無いブロックと、末尾の表を足す。
    room.transact(() => {
      docModel.insert(tabBody(room, tabs[0]!), 2, [{ type: 'paragraph', content: [{ type: 'text', text: 'ID なし' }] }])
      docModel.insert(tabBody(room, tabs[0]!), 3, assignIds(parseMarkdown('| a |\n| --- |\n| 1 |')))
    })
    expect(p.ids()).toHaveLength(4)
    expect(p.ids()[2]).toBeNull()
    expect(roomIds(room, tabs[0]!)[2]).toBeNull()
    // 表の後ろに空の段落は足されない（TrailingNode は切ってある）。画面にも部屋にも。
    expect(p.pm.state.doc.lastChild!.type.name).toBe('table')
    expect(docModel.blocks(tabBody(room, tabs[0]!))).toHaveLength(4)
  })
})

describe('commands', () => {
  test('every toolbar command runs on a paragraph and shows as active; the result follows the rules', () => {
    const { room, tabs } = makeRoom('文字の段落\n')
    const p = join(room, tabs[0]!, '人')
    const marks = ['bold', 'italic', 'strike', 'code'] as const
    for (const m of marks) {
      p.selectText('文字')
      expect([m, p.ed.run({ type: m })]).toEqual([m, true])
      expect([m, p.ed.isActive({ type: m })]).toEqual([m, true])
      expect(p.ed.run({ type: m })).toBe(true)
      expect([m, p.ed.isActive({ type: m })]).toEqual([m, false])
    }
    for (const level of [1, 2, 3] as const) {
      expect(p.ed.run({ type: 'heading', level })).toBe(true)
      expect(p.ed.isActive({ type: 'heading', level })).toBe(true)
    }
    expect(p.ed.run({ type: 'paragraph' })).toBe(true)
    for (const block of ['bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'] as const) {
      expect([block, p.ed.run({ type: block })]).toEqual([block, true])
      expect([block, p.ed.isActive({ type: block })]).toEqual([block, true])
      expect(p.ed.run({ type: block })).toBe(true)
      expect([block, p.ed.isActive({ type: block })]).toEqual([block, false])
    }
    p.caretAfter('段落')
    expect(p.ed.run({ type: 'hardBreak' })).toBe(true)
    expect(p.ed.run({ type: 'horizontalRule' })).toBe(true)
    expect(p.ed.run({ type: 'heading', level: 9 as never })).toBe(false)
    const content: DocNode[] = p.ed.content()
    expect(validateNodes(content)).toEqual([])
    expect(validateBody(tabBody(room, tabs[0]!))).toEqual([])
  })

  test('tables: insert (with a header row), add and remove rows and columns; new cells get IDs; no lists inside a cell', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    p.caretAfter('段落')
    expect(p.ed.run({ type: 'insertTable', rows: 2, cols: 2 })).toBe(true)
    expect(p.ed.isActive({ type: 'table' })).toBe(true)
    const fresh = docModel.blocks(tabBody(room, tabs[0]!)).find((b) => b.nodeName === 'table')!
    expect(docModel.units(fresh).map((u) => u.kind)).toEqual([
      'table_header',
      'table_header',
      'table_cell',
      'table_cell',
    ])
    for (const c of ['addRowAfter', 'addColumnAfter', 'addRowBefore', 'addColumnBefore'] as const)
      expect([c, p.ed.run({ type: c })]).toEqual([c, true])
    const root = tabBody(room, tabs[0]!)
    const table = docModel.blocks(root).find((b) => b.nodeName === 'table')!
    const units = docModel.units(table)
    expect(units).toHaveLength(16)
    expect(scanIds(room).duplicates).toEqual([])
    expect(scanIds(room).missing).toEqual([])
    // セルの中にはリストを入れられない（セルは段落だけ）。
    p.ed.run({ type: 'bulletList' })
    expect(JSON.stringify(docModel.toNode(table))).not.toContain('bulletList')
    expect(validateBody(root)).toEqual([])
    for (const c of ['deleteRow', 'deleteColumn'] as const) expect([c, p.ed.run({ type: c })]).toEqual([c, true])
    expect(docModel.units(table)).toHaveLength(9)
    expect(p.ed.run({ type: 'deleteTable' })).toBe(true)
    expect(docModel.blocks(root).some((b) => b.nodeName === 'table')).toBe(false)
    // 大きさは上限で切る。
    expect(p.ed.run({ type: 'insertTable', rows: 1e6, cols: 0 })).toBe(true)
    const big = docModel.blocks(root).find((b) => b.nodeName === 'table')!
    expect(big.length).toBe(50)
    expect(docModel.units(big)).toHaveLength(50)
  })

  test('leaveTable moves the caret out of the table without changing the document', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    expect(p.ed.run({ type: 'leaveTable' })).toBe(false)
    p.caretAfter('段落')
    expect(p.ed.run({ type: 'insertTable', rows: 2, cols: 2 })).toBe(true)
    expect(p.ed.isActive({ type: 'table' })).toBe(true)
    const before = Y.encodeStateVector(room)
    expect(p.ed.run({ type: 'leaveTable' })).toBe(true)
    expect(p.ed.isActive({ type: 'table' })).toBe(false)
    expect(Y.encodeStateVector(room)).toEqual(before)
    // 表がいちばん後ろでも出られる（表の後ろの隙間のカーソル）。
    const root = tabBody(room, tabs[0]!)
    while (docModel.blocks(root).at(-1)?.nodeName !== 'table') root.delete(root.length - 1, 1)
    p.pm.commands.focus('end')
    expect(p.ed.isActive({ type: 'table' })).toBe(true)
    expect(p.ed.run({ type: 'leaveTable' })).toBe(true)
    expect(p.ed.isActive({ type: 'table' })).toBe(false)
  })

  test('undo removes only my own typing; what others wrote stays', () => {
    const { room, tabs } = makeRoom('# 題\n\n段落\n')
    const p = join(room, tabs[0]!, '人')
    const [h, a] = p.ids() as string[]
    p.type(a!, 'を直した')
    room.transact(() => {
      const text = docModel.textOf(docModel.blocks(tabBody(room, tabs[0]!))[0]!, false)!
      text.insert(text.length, '（エージェント）')
    })
    expect(p.text(h!)).toBe('題（エージェント）')
    expect(p.ed.run({ type: 'undo' })).toBe(true)
    expect(p.text(a!)).toBe('段落')
    expect(p.text(h!)).toBe('題（エージェント）')
    expect(p.ed.run({ type: 'redo' })).toBe(true)
    expect(p.text(a!)).toBe('段落を直した')
  })

  test('read-only (viewers, commenters): no command changes the document', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人', { editable: false })
    const before = Y.encodeStateVector(room)
    p.selectText('段落')
    expect(p.ed.isEditable()).toBe(false)
    expect(p.ed.can({ type: 'bold' })).toBe(false)
    expect(p.ed.run({ type: 'bold' })).toBe(false)
    expect(p.ed.run({ type: 'setLink', href: 'https://example.com' })).toBe(false)
    expect(p.ed.run({ type: 'insertTable', rows: 2, cols: 2 })).toBe(false)
    expect(Y.encodeStateVector(room)).toEqual(before)
    p.ed.setEditable(true)
    expect(p.ed.run({ type: 'bold' })).toBe(true)
  })

  test('composition: the page can tell when an input method is composing, and hears when it ends', async () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    const heard: string[] = []
    const stop = p.ed.on('compositionstart', () => heard.push('start'))
    p.ed.on('compositionend', () => heard.push('end'))
    expect(p.ed.isComposing()).toBe(false)
    p.pm.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    expect(p.ed.isComposing()).toBe(true)
    p.pm.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 0))
    expect(heard).toEqual(['start', 'end'])
    stop()
    p.pm.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    expect(heard).toEqual(['start', 'end'])
  })

  test('the editing area has a role and a name for screen readers', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    const dom = p.pm.view.dom
    expect(dom.getAttribute('role')).toBe('textbox')
    expect(dom.getAttribute('aria-multiline')).toBe('true')
    expect(dom.getAttribute('aria-label')).toBe('本文')
    expect(dom.getAttribute('aria-readonly')).toBe('false')
    p.ed.setEditable(false)
    expect(dom.getAttribute('aria-readonly')).toBe('true')
    expect(dom.getAttribute('contenteditable')).toBe('false')
  })
})

describe('T2a-5 additions', () => {
  test('nesting stops at MAX_DEPTH (the room refuses deeper updates); what the page makes always passes the rules', () => {
    const { room, tabs } = makeRoom('- a\n- b\n')
    const p = join(room, tabs[0]!, '人')
    const pm = p.pm
    // 項目を作っては1段下げる、を限りまで続ける。
    for (let i = 0; i < 40; i++) {
      pm.commands.focus('end')
      pm.commands.splitListItem('listItem')
      pm.commands.insertContent(`x${i}`)
      pm.commands.sinkListItem('listItem')
    }
    let max = 0
    pm.state.doc.descendants((node, pos) => {
      if (!node.isText) max = Math.max(max, pm.state.doc.resolve(pos).depth + 1)
    })
    expect(max).toBeLessThanOrEqual(MAX_DEPTH)
    expect(max).toBeGreaterThanOrEqual(MAX_DEPTH - 2)
    expect(validateBody(tabBody(room, tabs[0]!)).filter((x) => x.reason === 'too_deep')).toEqual([])
  })

  test('changes from others are never stopped by the depth limit (the page must stay equal to the room)', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    // 部屋から、深い入れ子（決まりの外）が届いたとしても、画面はそのまま写す（断るのは部屋）。
    let node: DocNode = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }
    for (let i = 0; i < 20; i++) node = { type: 'blockquote', content: [node] }
    docModel.insert(tabBody(room, tabs[0]!), 1, assignIds([node]))
    expect(p.pm.state.doc.textContent).toContain('deep')
  })

  test('carets of others are drawn by the page with the room-given name, id and kind only', async () => {
    const { room, tabs } = makeRoom('段落です\n')
    const seen: CaretPeer[] = []
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
    const awareness = new Awareness(doc)
    const element = document.createElement('div')
    document.body.appendChild(element)
    const ed = createDocEditor({
      element,
      doc,
      tabId: tabs[0]!,
      awareness,
      caret: {
        render: (peer) => {
          seen.push(peer)
          const el = document.createElement('span')
          el.className = 'test-caret'
          el.textContent = peer.name ?? ''
          return el
        },
        selection: () => ({ class: 'test-selection' }),
      },
    })
    cleanup.push(() => {
      ed.destroy()
      awareness.destroy()
      element.remove()
    })
    const otherDoc = new Y.Doc()
    otherDoc.clientID = 4242
    const other = new Awareness(otherDoc)
    const fragment = tabBody(doc, tabs[0]!)
    const para = fragment.get(0) as Y.XmlElement
    const textNode = para.get(0) as Y.XmlText
    other.setLocalState({
      user: { id: 'u-1', name: 'エージェント', kind: 'agent', color: '#ff0000', extra: '<b>x</b>' },
      cursor: {
        anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(textNode, 0)),
        head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(textNode, 2)),
      },
    })
    await new Promise((r) => setTimeout(r, 10))
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [4242]), 'remote')
    // カーソルの飾りは、次の時間の区切りで描き直される（y-tiptap の setMeta）。
    await new Promise((r) => setTimeout(r, 10))
    const caretEl = element.querySelector('.test-caret')
    expect(caretEl?.textContent).toBe('エージェント')
    expect(element.querySelector('.test-selection')).not.toBeNull()
    expect(seen.at(-1)).toEqual({ clientId: 4242, id: 'u-1', name: 'エージェント', kind: 'agent' })
  })

  test('flushInput reads what the browser changed in the editing area right away', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    expect(() => p.ed.flushInput()).not.toThrow()
  })
})

test('insertText puts plain text at the selection (never HTML); read-only refuses it', () => {
  const { room, tabs } = makeRoom('段落\n')
  const p = join(room, tabs[0]!, '人')
  p.pm.commands.focus('end')
  expect(p.ed.run({ type: 'insertText', text: '<b>太</b>' })).toBe(true)
  expect(p.pm.state.doc.textContent).toBe('段落<b>太</b>')
  expect(JSON.stringify(p.ed.content())).not.toContain('"bold"')
  p.ed.setEditable(false)
  expect(p.ed.run({ type: 'insertText', text: 'x' })).toBe(false)
  expect(p.pm.state.doc.textContent).toBe('段落<b>太</b>')
})

test('maxChangeBytes: a change that inserts more is refused before it reaches Yjs, and tooLarge is heard', async () => {
  const { room, tabs } = makeRoom('段落\n')
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId: tabs[0]!, maxChangeBytes: 30 })
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  let heard = 0
  ed.on('tooLarge', () => heard++)
  const before = Y.encodeStateVector(doc)
  editorOf.get(ed)!.commands.focus('end')
  expect(ed.run({ type: 'insertText', text: 'あ'.repeat(11) })).toBe(true) // 33 バイト: 通さない
  await new Promise((r) => setTimeout(r, 0))
  expect(heard).toBe(1)
  expect(Y.encodeStateVector(doc)).toEqual(before)
  ed.run({ type: 'insertText', text: 'あ'.repeat(10) }) // 30 バイト: 通す
  expect(
    ed
      .content()
      .map((n) => JSON.stringify(n))
      .join(''),
  ).toContain('あ'.repeat(10))
})

test('two people typing in the same paragraph: my next keys stay right after what I typed (y-tiptap 3.3.1 caret fix)', () => {
  const { room, tabs } = makeRoom('在庫を数えました。\n')
  const a = join(room, tabs[0]!, 'A')
  const b = join(room, tabs[0]!, 'B')
  a.pm.commands.focus('start')
  b.pm.commands.focus('end')
  const typeA = (ch: string) => a.ed.run({ type: 'insertText', text: ch })
  const typeB = (ch: string) => b.ed.run({ type: 'insertText', text: ch })
  // 交互に1字ずつ: A は段落の頭に、B は段落の末尾に。
  const left = Array.from('【報告】')
  const right = Array.from('以上です。')
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i]) typeA(left[i])
    if (right[i]) typeB(right[i])
  }
  const expected = '【報告】在庫を数えました。以上です。'
  expect(a.pm.state.doc.textContent).toBe(expected)
  expect(b.pm.state.doc.textContent).toBe(expected)
  // 相手が、自分のカーソルの後ろに打っても、自分のカーソルは動かない。
  b.pm.commands.setTextSelection(3) // 「【報」の後ろ
  a.pm.commands.focus('end')
  typeA('！')
  typeB('★')
  expect(b.pm.state.doc.textContent).toBe('【報★告】在庫を数えました。以上です。！')
})

describe('T2a-6 additions (toolbar)', () => {
  test('insertLink puts linked text at the caret (text stays text); unsafe URLs and read-only are refused', () => {
    const { room, tabs } = makeRoom('段落\n')
    const p = join(room, tabs[0]!, '人')
    p.pm.commands.focus('end')
    expect(p.ed.run({ type: 'insertLink', text: '<b>手引き</b>', href: 'javascript:alert(1)' })).toBe(false)
    expect(p.ed.can({ type: 'insertLink', text: 'x', href: 'javascript:alert(1)' })).toBe(false)
    expect(p.ed.can({ type: 'insertLink', text: 'x', href: 'https://example.com/' })).toBe(true)
    expect(p.ed.run({ type: 'insertLink', text: '<b>手引き</b>', href: 'https://example.com/' })).toBe(true)
    expect(p.pm.state.doc.textContent).toBe('段落<b>手引き</b>')
    expect(linkUrls(p.ed.content())).toEqual(['https://example.com/'])
    expect(JSON.stringify(p.ed.content())).not.toContain('"bold"')
    // 入れた後に打つ字は、リンクの外。
    p.ed.run({ type: 'insertText', text: '。' })
    const para = p.ed.content()[0]!
    const last = para.content?.at(-1)
    expect(last?.text).toBe('。')
    expect(last?.marks ?? []).toEqual([])
    expect(validateBody(tabBody(room, tabs[0]!))).toEqual([])
    p.ed.setEditable(false)
    expect(p.ed.run({ type: 'insertLink', text: 'x', href: 'https://example.com/' })).toBe(false)
  })

  test('selectionBox is null with a bare caret and a box when text is selected', () => {
    const { room, tabs } = makeRoom('段落です\n')
    const p = join(room, tabs[0]!, '人')
    p.pm.commands.setTextSelection(2)
    expect(p.ed.selectionBox()).toBeNull()
    p.pm.commands.setTextSelection({ from: 1, to: 3 })
    // happy-dom は配置を測らないので、位置の値は見ない（形だけ）。値はブラウザーのテスト（e2e/doc-toolbar）で見る。
    const box = p.ed.selectionBox()
    if (box) for (const k of ['top', 'bottom', 'left', 'right'] as const) expect(typeof box[k]).toBe('number')
  })

  test('a command refused by the depth limit answers false and tooDeep is heard', async () => {
    // 引用を30段重ねた段落（段落は31段目）。リストで包むと、段落は33段目になり、上限（32）を越える。
    const { room, tabs } = makeRoom(`${'> '.repeat(30)}深い段落\n`)
    const p = join(room, tabs[0]!, '人')
    let heard = 0
    p.ed.on('tooDeep', () => heard++)
    p.pm.commands.focus('end')
    expect(p.ed.can({ type: 'bulletList' })).toBe(true) // can は上限を見ない（試しの取引は作らないため）
    expect(p.ed.run({ type: 'bulletList' })).toBe(false)
    await new Promise((r) => setTimeout(r, 0))
    expect(heard).toBe(1)
    expect(p.pm.state.doc.textContent).toBe('深い段落')
    expect(validateBody(tabBody(room, tabs[0]!)).filter((x) => x.reason === 'too_deep')).toEqual([])
    // 上限に当たらない操作は、今までどおり true。
    expect(p.ed.run({ type: 'bold' })).toBe(true)
  })
})

describe('T2a-6 review 1', () => {
  test('a link cannot go where marks are not allowed (code block): run and can answer false, nothing is inserted', () => {
    const { room, tabs } = makeRoom('```\ncode\n```\n')
    const p = join(room, tabs[0]!, '人')
    p.pm.commands.setTextSelection(4)
    const before = p.pm.state.doc.textContent
    expect(p.ed.can({ type: 'insertLink', text: '見出し', href: 'https://example.com/' })).toBe(false)
    expect(p.ed.run({ type: 'insertLink', text: '見出し', href: 'https://example.com/' })).toBe(false)
    p.pm.commands.setTextSelection({ from: 2, to: 4 })
    expect(p.ed.can({ type: 'setLink', href: 'https://example.com/' })).toBe(false)
    expect(p.ed.run({ type: 'setLink', href: 'https://example.com/' })).toBe(false)
    expect(p.pm.state.doc.textContent).toBe(before)
    expect(linkUrls(p.ed.content())).toEqual([])
  })

  test('focus moves focus right away, also while read-only (the moment "編集する" is pressed)', () => {
    const { room, tabs } = makeRoom('段落です\n')
    const p = join(room, tabs[0]!, '人', { editable: false })
    expect(document.activeElement === p.pm.view.dom).toBe(false)
    p.ed.focus()
    expect(document.activeElement === p.pm.view.dom).toBe(true)
  })

  test('hasSelection follows the selection, not its measured position', () => {
    const { room, tabs } = makeRoom('段落です\n')
    const p = join(room, tabs[0]!, '人')
    p.pm.commands.setTextSelection(2)
    expect(p.ed.hasSelection()).toBe(false)
    p.pm.commands.setTextSelection({ from: 1, to: 3 })
    expect(p.ed.hasSelection()).toBe(true)
  })
})

describe('wave 2 small fixes', () => {
  const boxes = (element: HTMLElement) => Array.from(element.querySelectorAll('input[type="checkbox"]'))

  test('checkbox names come from the page (its language); they follow the text and the checked state', async () => {
    const { room, tabs } = makeRoom('- [ ] 牛乳を買う\n- [x] 卵\n')
    const p = join(room, tabs[0]!, '人', {
      labels: { checkbox: (text, checked) => `${checked ? '済み' : '未'}: ${text || '（空の項目）'}` },
    })
    expect(boxes(p.element).map((box) => box.getAttribute('aria-label'))).toEqual(['未: 牛乳を買う', '済み: 卵'])
    // 済みにすると、名前も変わる。
    let first = -1
    p.pm.state.doc.descendants((node, pos) => {
      if (first < 0 && node.type.name === 'taskItem') first = pos
    })
    p.pm.view.dispatch(p.pm.state.tr.setNodeAttribute(first, 'checked', true))
    expect(boxes(p.element)[0]!.getAttribute('aria-label')).toBe('済み: 牛乳を買う')
    // 文字を直すと、名前も変わる。
    p.pm.commands.insertContentAt(first + 2, 'と卵')
    expect(boxes(p.element)[0]!.getAttribute('aria-label')).toBe('済み: と卵牛乳を買う')
    // 文字の無い項目にも名前がある。
    let egg = -1
    p.pm.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '卵') egg = pos
    })
    p.pm.view.dispatch(p.pm.state.tr.delete(egg, egg + 1))
    expect(boxes(p.element)[1]!.getAttribute('aria-label')).toBe('済み: （空の項目）')
  })

  test('without labels the editor keeps the Tiptap default (the page must pass its words)', () => {
    const { room, tabs } = makeRoom('- [ ] milk\n')
    const p = join(room, tabs[0]!, '人')
    expect(boxes(p.element)[0]!.getAttribute('aria-label')).toBe('Task item checkbox for milk')
  })
})

describe('phone link tap (2026-12-11)', () => {
  test('selectElement selects the whole tapped link without focusing; the link form reads its href', () => {
    const { room, tabs } = makeRoom('前の字 [外へ行く](https://example.com/a) 後の字\n')
    const p = join(room, tabs[0]!, '人')
    const a = p.element.querySelector('a')!
    expect(a.textContent).toBe('外へ行く')
    expect(p.pm.view.hasFocus()).toBe(false)
    expect(p.ed.selectElement(a)).toBe(true)
    expect(p.ed.hasSelection()).toBe(true)
    const { from, to } = p.pm.state.selection
    expect(p.pm.state.doc.textBetween(from, to)).toBe('外へ行く')
    expect(p.ed.linkHref()).toBe('https://example.com/a')
    expect(p.pm.view.hasFocus()).toBe(false)
    // 直す: 選んだ範囲のリンク先だけが変わる。
    expect(p.ed.run({ type: 'setLink', href: 'https://example.com/b' })).toBe(true)
    expect(p.pm.getHTML()).toContain('href="https://example.com/b"')
    expect(p.pm.getHTML()).not.toContain('https://example.com/a')
  })

  test('selectElement refuses elements outside the editor and the editor root', () => {
    const { room, tabs } = makeRoom()
    const p = join(room, tabs[0]!, '人')
    const outside = document.createElement('a')
    document.body.appendChild(outside)
    cleanup.push(() => outside.remove())
    expect(p.ed.selectElement(outside)).toBe(false)
    expect(p.ed.selectElement(p.pm.view.dom)).toBe(false)
    expect(p.ed.hasSelection()).toBe(false)
  })
})
