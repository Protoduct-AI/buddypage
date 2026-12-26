// TE-1（SPEC_doc_rich_v01 5.1）: 囲み・画像の横並び・キャプション・セルの中の画像が、Yjs と画面のエディターを通っても
// 消えず、形が変わらないこと。画面の最低限の見え方（道具なし）と、貼り付けの読み。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createDocEditor } from '../src/browser'
import { editorOf } from '../src/internal'
import { markdownLosses, parseMarkdown, serializeMarkdown } from '../src/markdown'
import { assignIds, canonical, stripIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { validateBody } from '../src/validate'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const C = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

const RICH = [
  '> [!WARNING]',
  '> 本番の前に、控えを取ってください。',
  '',
  `![ホーム](attachment:${A} "ホームの画面") ![一覧](attachment:${B}) ![設定](attachment:${C})`,
  '',
  '| 画面 | 説明 |',
  '|---|---|',
  `| ![ホーム](attachment:${A} "小さい") | 最初に開く画面 |`,
  '',
].join('\n')

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function makeRoom(markdown: string) {
  const room = new Y.Doc()
  const tab = addTab(room, 'タブ')
  docModel.insert(tabBody(room, tab), 0, assignIds(parseMarkdown(markdown)))
  return { room, tab }
}

const roomNodes = (room: Y.Doc, tab: string): DocNode[] =>
  docModel.blocks(tabBody(room, tab)).map((b) => docModel.toNode(b))

function join(room: Y.Doc, tabId: string) {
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
    user: { name: '人', color: '#111111' },
    label: '本文',
    images: { src: (id) => `/img/${id}`, brokenLabel: '読めない画像' },
    labels: { callout: (kind) => `種類:${kind}` },
  })
  const pm = editorOf.get(ed)!
  cleanup.push(() => {
    ed.destroy()
    room.off('update', fromRoom)
    awareness.destroy()
    element.remove()
  })
  return { ed, pm, element }
}

describe('Yjs', () => {
  test('the four parts go into the room and come back the same (ids on the callout, gallery and images inside)', () => {
    const { room, tab } = makeRoom(RICH)
    const nodes = roomNodes(room, tab)
    expect(nodes.map((n) => n.type)).toEqual(['callout', 'gallery', 'table'])
    expect(canonical(stripIds(nodes))).toEqual(canonical(parseMarkdown(RICH)))
    const gallery = nodes[1]!
    expect(typeof gallery.attrs?.id).toBe('string')
    for (const img of gallery.content ?? []) expect(typeof img.attrs?.id).toBe('string')
    expect(typeof nodes[0]!.content?.[0]?.attrs?.id).toBe('string')
    expect(validateBody(tabBody(room, tab))).toEqual([])
    expect(serializeMarkdown(stripIds(nodes))).toBe(serializeMarkdown(parseMarkdown(RICH)))
  })

  test('a tab inside code in a callout survives Markdown (the callout body is read again from its own text)', () => {
    const callout: DocNode = {
      type: 'callout',
      attrs: { kind: 'note' },
      content: [{ type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'a\tb' }] }],
    }
    expect(markdownLosses(callout)).toEqual([])
    expect(stripIds(parseMarkdown(serializeMarkdown([callout])))[0]!.content?.[0]?.content?.[0]?.text).toBe('a\tb')
  })
})

describe('the page editor', () => {
  test('opening the document on a page changes nothing in the room (the old-screen problem does not happen on v3)', () => {
    const { room, tab } = makeRoom(RICH)
    const before = roomNodes(room, tab)
    join(room, tab)
    expect(roomNodes(room, tab)).toEqual(before)
  })

  test('draws the callout name, the gallery columns and captions as text', () => {
    const { room, tab } = makeRoom(
      `> [!TIP]\n> 中身\n\n![a](attachment:${A} "<b>説明</b> & 1") ![b](attachment:${B}) ![c](attachment:${C})\n`,
    )
    const { element } = join(room, tab)
    const callout = element.querySelector('.doc-callout')!
    expect(callout.getAttribute('data-callout')).toBe('tip')
    expect(callout.getAttribute('role')).toBe('note')
    expect(callout.querySelector('.doc-callout-name')!.textContent).toBe('種類:tip')
    expect(callout.querySelector('.doc-callout-icon')!.getAttribute('aria-hidden')).toBe('true')
    expect(callout.querySelector('.doc-callout-body')!.textContent).toBe('中身')
    const gallery = element.querySelector('.doc-gallery')!
    expect(gallery.getAttribute('data-cols')).toBe('3')
    const caption = gallery.querySelector('figcaption.doc-image-caption')!
    expect(caption.textContent).toBe('<b>説明</b> & 1')
    expect(caption.querySelector('b')).toBeNull()
    expect(gallery.querySelectorAll('figcaption.doc-image-caption')).toHaveLength(1)
  })

  test('typing inside a callout reaches the room; the callout and its id stay', () => {
    const { room, tab } = makeRoom('> [!NOTE]\n> 前\n')
    const { pm } = join(room, tab)
    const id = roomNodes(room, tab)[0]!.attrs?.id
    let pos = -1
    pm.state.doc.descendants((n, p) => {
      if (pos < 0 && n.isText && n.text === '前') pos = p + 1
    })
    pm.view.dispatch(pm.state.tr.insertText('後', pos))
    const [callout] = roomNodes(room, tab)
    expect(callout!.type).toBe('callout')
    expect(callout!.attrs?.id).toBe(id)
    expect(serializeMarkdown(stripIds([callout!]))).toBe('> [!NOTE]\n> 前後')
    expect(validateBody(tabBody(room, tab))).toEqual([])
  })

  test('deleting images in a gallery on my page: one left becomes a plain image, none left removes it', () => {
    const { room, tab } = makeRoom(`前\n\n![a](attachment:${A}) ![b](attachment:${B}) ![c](attachment:${C})\n`)
    const { pm } = join(room, tab)
    const removeFirstImageInGallery = () => {
      let hit: { pos: number; size: number } | null = null
      pm.state.doc.descendants((n, pos, parent) => {
        if (!hit && n.type.name === 'image' && parent?.type.name === 'gallery') hit = { pos, size: n.nodeSize }
        return true
      })
      const h = hit as { pos: number; size: number } | null
      if (h) pm.view.dispatch(pm.state.tr.delete(h.pos, h.pos + h.size))
    }
    removeFirstImageInGallery()
    expect(roomNodes(room, tab).map((n) => n.type)).toEqual(['paragraph', 'gallery'])
    removeFirstImageInGallery()
    expect(roomNodes(room, tab).map((n) => n.type)).toEqual(['paragraph', 'image'])
    expect(pm.state.doc.child(1).type.name).toBe('image')
    expect(roomNodes(room, tab)[1]!.attrs?.attachment).toBe(C)
    expect(validateBody(tabBody(room, tab))).toEqual([])
  })

  test('a one-image gallery I put in myself (paste or insert) becomes a plain image; an empty one I put in goes away', () => {
    const { room, tab } = makeRoom('前\n\n後\n')
    const { pm } = join(room, tab)
    const schema = pm.state.schema
    const image = schema.nodes.image!.create({ attachment: A.replace(/-/g, ''), alt: null })
    const one = schema.nodes.gallery!.create({ columns: null }, [image])
    const empty = schema.nodes.gallery!.create({ columns: 3 }, [])
    // 段落の間（前の段落の後ろ）に、自分で入れる（範囲の中に並びがある形。包む並びの側ではない）。
    const between = pm.state.doc.child(0).nodeSize
    pm.view.dispatch(pm.state.tr.insert(between, [one, empty]))
    const types: string[] = []
    pm.state.doc.forEach((n) => {
      types.push(n.type.name)
    })
    expect(types).toEqual(['paragraph', 'image', 'paragraph'])
    expect(roomNodes(room, tab).map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
    expect(validateBody(tabBody(room, tab))).toEqual([])
  })

  test('a one-image gallery made by someone else stays when I type in another block (no double unwrap)', () => {
    const { room, tab } = makeRoom('前\n\n後\n')
    const { pm } = join(room, tab)
    docModel.insert(
      tabBody(room, tab),
      1,
      assignIds([{ type: 'gallery', attrs: { columns: null }, content: [{ type: 'image', attrs: { attachment: A, alt: null } }] }]),
    )
    const pageTypes = () => {
      const out: string[] = []
      pm.state.doc.forEach((n) => {
        out.push(n.type.name)
      })
      return out
    }
    expect(pageTypes()).toEqual(['paragraph', 'gallery', 'paragraph'])
    // 並びの後ろの段落の頭と、前の段落の終わりに、1字ずつ打つ（並びには触れない）。
    let after = -1
    let before = -1
    pm.state.doc.descendants((n, p) => {
      if (n.isText && n.text === '後') after = p
      if (n.isText && n.text === '前') before = p + 1
    })
    pm.view.dispatch(pm.state.tr.insertText('x', after))
    pm.view.dispatch(pm.state.tr.insertText('y', before))
    expect(pageTypes()).toEqual(['paragraph', 'gallery', 'paragraph'])
    expect(roomNodes(room, tab).map((n) => n.type)).toEqual(['paragraph', 'gallery', 'paragraph'])
  })

  test('a pasted GitHub alert becomes a callout (its title line is dropped); other classes stay a plain block', () => {
    const { room, tab } = makeRoom('前\n')
    const { pm } = join(room, tab)
    pm.commands.setTextSelection(pm.state.doc.content.size - 1)
    const paste = (html: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: (type: string) => (type === 'text/html' ? html : ''), types: ['text/html'] },
      })
      pm.view.dom.dispatchEvent(event)
    }
    paste(
      '<p>上</p><div class="markdown-alert markdown-alert-caution"><p class="markdown-alert-title">Caution</p><p>気をつけて</p></div><p>下</p>',
    )
    const types = roomNodes(room, tab).map((n) => n.type)
    expect(types).toContain('callout')
    const callout = roomNodes(room, tab).find((n) => n.type === 'callout')!
    expect(callout.attrs?.kind).toBe('caution')
    expect(serializeMarkdown(stripIds([callout]))).toBe('> [!CAUTION]\n> 気をつけて')
    paste('<p>上</p><div class="markdown-alert markdown-alert-evil" data-callout="evil"><p>偽物</p></div><p>下</p>')
    const kinds = roomNodes(room, tab)
      .filter((n) => n.type === 'callout')
      .map((n) => n.attrs?.kind)
    expect(kinds.every((k) => ['note', 'tip', 'important', 'warning', 'caution'].includes(k as string))).toBe(true)
    expect(validateBody(tabBody(room, tab))).toEqual([])
  })
})
