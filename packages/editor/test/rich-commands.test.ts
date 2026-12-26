// TE-3（SPEC_doc_rich_v01 4.1〜4.4）: 画面から囲み・キャプション・並び・セルの画像を入れる・直す操作。
// どの操作の後も、部屋の検査（validateBody）に合うことを確かめる（合わない形を作ると、部屋が更新を断り、書いた分を失う）。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import * as Y from 'yjs'
import { createDocEditor, type DocEditorOptions } from '../src/browser'
import { editorOf } from '../src/internal'
import { assignIds } from '../src/model'
import { MAX_GALLERY_IMAGES } from '../src/rules'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { validateBody } from '../src/validate'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const A = '0123456789abcdef0123456789abcdef'
const B = 'abcdef0123456789abcdef0123456789'
const C = 'fedcba9876543210fedcba9876543210'
const images = { src: (id: string) => `/a/${id}`, brokenLabel: 'broken' }

const p = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
const img = (attachment: string): DocNode => ({ type: 'image', attrs: { attachment, alt: null } })
const quote = (...content: DocNode[]): DocNode => ({ type: 'blockquote', content })
const cell = (...content: DocNode[]): DocNode => ({ type: 'tableCell', content })
const table = (...cells: DocNode[]): DocNode => ({
  type: 'table',
  content: [{ type: 'tableRow', content: cells }],
})

function open(nodes: DocNode[], opts: Partial<DocEditorOptions> = {}) {
  const doc = new Y.Doc()
  const tabId = addTab(doc, 'one')
  docModel.insert(tabBody(doc, tabId), 0, assignIds(nodes))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, label: '本文', images, ...opts })
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  const pm = editorOf.get(ed)!
  // happy-dom で焦点を入れ直すと、画像を選んだ形（NodeSelection）が DOM の選択から字の選択に読み替わる（ブラウザーでは
  // 起きない）。操作の後の焦点の入れ直しをさせない。
  pm.view.focus = () => {}
  const valid = () => expect(validateBody(tabBody(doc, tabId))).toEqual([])
  const types = () => ed.content().map((n) => n.type)
  /** `text` の字の直後にカーソルを置く。 */
  const caretAfter = (text: string) => {
    let at = -1
    pm.state.doc.descendants((n, pos) => {
      if (at < 0 && n.isText && n.text?.includes(text)) at = pos + n.text.indexOf(text) + text.length
    })
    pm.view.dispatch(pm.state.tr.setSelection(TextSelection.create(pm.state.doc, at)))
  }
  /** n 番めの画像（文書の順）を選ぶ。 */
  const selectImage = (n: number) => {
    const found: number[] = []
    pm.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') found.push(pos)
    })
    pm.view.dispatch(pm.state.tr.setSelection(NodeSelection.create(pm.state.doc, found[n]!)))
  }
  const attachments = (node: DocNode | undefined) => (node?.content ?? []).map((c) => c.attrs?.attachment)
  return { ed, pm, doc, tabId, element, valid, types, caretAfter, selectImage, attachments }
}

describe('callouts from the screen (TE-3, SPEC 4.1)', () => {
  test('wrap a paragraph, change its kind, make it a quote, take the callout away', () => {
    const t = open([p('前'), p('本文'), p('後')])
    t.caretAfter('本文')
    expect(t.ed.can({ type: 'setCallout', kind: 'note' })).toBe(true)
    expect(t.ed.run({ type: 'setCallout', kind: 'warning' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'callout', 'paragraph'])
    expect(t.ed.content()[1]?.attrs?.kind).toBe('warning')
    expect(t.ed.calloutKind()).toBe('warning')
    expect(t.ed.isActive({ type: 'callout' })).toBe(true)
    t.valid()
    expect(t.ed.run({ type: 'setCallout', kind: 'tip' })).toBe(true)
    expect(t.ed.content()[1]?.attrs?.kind).toBe('tip')
    expect(t.types()).toEqual(['paragraph', 'callout', 'paragraph'])
    expect(t.ed.run({ type: 'calloutToQuote' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'blockquote', 'paragraph'])
    expect(t.ed.calloutKind()).toBeNull()
    t.valid()
    // 引用の中で種類を選ぶと、その引用が囲みになる（入れ子にしない）。
    expect(t.ed.run({ type: 'setCallout', kind: 'caution' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'callout', 'paragraph'])
    expect(t.ed.run({ type: 'unsetCallout' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'paragraph', 'paragraph'])
    expect(t.ed.content()[1]?.content?.[0]?.text).toBe('本文')
    t.valid()
  })

  test('unknown kinds and table cells are refused (a callout cannot sit in a cell)', () => {
    const t = open([table(cell(p('セル')), cell(p('右')))])
    t.caretAfter('セル')
    expect(t.ed.run({ type: 'setCallout', kind: 'bogus' })).toBe(false)
    expect(t.ed.can({ type: 'setCallout', kind: 'note' })).toBe(false)
    expect(t.ed.run({ type: 'setCallout', kind: 'note' })).toBe(false)
    expect(t.types()).toEqual(['table'])
    expect(t.ed.run({ type: 'unsetCallout' })).toBe(false)
  })

  test('a quote that starts with [!WARNING] loses the marker when it becomes a callout', () => {
    const t = open([quote(p('[!WARNING] 気をつける'), p('続き'))])
    t.caretAfter('続き')
    expect(t.ed.run({ type: 'setCallout', kind: 'warning' })).toBe(true)
    const callout = t.ed.content()[0]
    expect(callout?.type).toBe('callout')
    expect(callout?.content?.map((n) => n.content?.[0]?.text)).toEqual(['気をつける', '続き'])
    t.valid()
  })

  test('[!TIP] then Enter as the first line of a quote turns the quote into a tip callout', () => {
    const t = open([quote(p('[!tip]'))])
    t.caretAfter('[!tip]')
    expect(t.pm.commands.keyboardShortcut('Enter')).toBe(true)
    const callout = t.ed.content()[0]
    expect(callout?.type).toBe('callout')
    expect(callout?.attrs?.kind).toBe('tip')
    expect(callout?.content).toHaveLength(1)
    expect(callout?.content?.[0]?.content ?? []).toEqual([])
    t.ed.run({ type: 'insertText', text: 'ヒントの中身' })
    expect(t.ed.content()[0]?.content?.[0]?.content?.[0]?.text).toBe('ヒントの中身')
    t.valid()
    // ふつうの引用の Enter は、今までどおり（段落が分かれる）。
    const u = open([quote(p('ただの引用'))])
    u.caretAfter('ただの引用')
    u.pm.commands.keyboardShortcut('Enter')
    expect(u.ed.content()[0]?.type).toBe('blockquote')
    expect(u.ed.content()[0]?.content).toHaveLength(2)
  })

  test('the "make it a callout" button sits on old [!NOTE] quotes and converts them; the undo brings the quote back', () => {
    const t = open([p('前'), quote(p('[!NOTE]'), p('中身'))], {
      labels: { convertQuote: (kind) => `${kind} にする` },
    })
    const button = t.element.querySelector<HTMLButtonElement>('.doc-convert-quote-button')
    expect(button?.textContent).toBe('note にする')
    // ふつうの引用には出ない。
    const plain = open([quote(p('ただの引用'))])
    expect(plain.element.querySelector('.doc-convert-quote-button')).toBeNull()
    button!.click()
    const callout = t.ed.content()[1]
    expect(callout?.type).toBe('callout')
    expect(callout?.attrs?.kind).toBe('note')
    // 印だけの段落は消える（ほかに中身があるので）。
    expect(callout?.content?.map((n) => n.content?.[0]?.text)).toEqual(['中身'])
    expect(t.element.querySelector('.doc-convert-quote-button')).toBeNull()
    t.valid()
    // 取り消すと、印の段落ごと引用に戻る。やり直すと、また囲み。
    expect(t.ed.run({ type: 'undo' })).toBe(true)
    const back = t.ed.content()[1]
    expect(back?.type).toBe('blockquote')
    expect(back?.content?.map((n) => n.content?.[0]?.text)).toEqual(['[!NOTE]', '中身'])
    expect(t.element.querySelector('.doc-convert-quote-button')).not.toBeNull()
    t.valid()
    expect(t.ed.run({ type: 'redo' })).toBe(true)
    expect(t.ed.content()[1]?.type).toBe('callout')
    t.valid()
  })

  test('[!TIP] then Enter in a later paragraph of a quote is a plain Enter (the first paragraph is not touched)', () => {
    const t = open([quote(p('[!NOTE] hi'), p('[!TIP]'))])
    t.caretAfter('[!TIP]')
    t.pm.commands.keyboardShortcut('Enter')
    const q = t.ed.content()[0]
    expect(q?.type).toBe('blockquote')
    expect(q?.content?.map((n) => n.content?.[0]?.text ?? '')).toEqual(['[!NOTE] hi', '[!TIP]', ''])
    t.valid()
  })

  test('pressing the callout head moves the caret into it and asks the screen for the kind menu', () => {
    const t = open([p('前'), { type: 'callout', attrs: { kind: 'important' }, content: [p('大事')] }])
    let asked = 0
    t.ed.on('calloutMenu', () => asked++)
    const head = t.element.querySelector('.doc-callout-head')!
    head.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    expect(asked).toBe(1)
    expect(t.ed.calloutKind()).toBe('important')
    // 読むだけの画面では何もしない。
    t.ed.setEditable(false)
    head.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    expect(asked).toBe(1)
  })
})

describe('captions (TE-3, SPEC 4.2)', () => {
  test('set, tidy to one line, and remove with an empty field; works in a gallery and a cell', () => {
    const t = open([
      p('前'),
      img(A),
      { type: 'gallery', attrs: { columns: null }, content: [img(B), img(C)] },
      table(cell(img(A))),
    ])
    t.selectImage(0)
    expect(t.ed.run({ type: 'setImageCaption', caption: '  売上の\n 推移  ' })).toBe(true)
    expect(t.ed.selectedImage()?.caption).toBe('売上の 推移')
    expect(t.ed.content()[1]?.attrs?.caption).toBe('売上の 推移')
    expect(t.ed.run({ type: 'setImageCaption', caption: '   ' })).toBe(true)
    expect(t.ed.content()[1]?.attrs?.caption ?? null).toBeNull()
    t.selectImage(2)
    expect(t.ed.run({ type: 'setImageCaption', caption: '並びの2枚め' })).toBe(true)
    t.selectImage(3)
    expect(t.ed.run({ type: 'setImageCaption', caption: 'セルの画像' })).toBe(true)
    t.valid()
    t.caretAfter('前')
    expect(t.ed.run({ type: 'setImageCaption', caption: 'x' })).toBe(false)
  })
})

describe('image rows (TE-3, SPEC 4.3)', () => {
  test('join with the next image, reorder by keyboard commands, set columns, then unwrap', () => {
    const t = open([p('前'), img(A), img(B), img(C), p('後')])
    t.selectImage(0)
    expect(t.ed.selectedImage()?.gallery).toBeNull()
    expect(t.ed.run({ type: 'joinGallery' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'gallery', 'image', 'paragraph'])
    expect(t.ed.selectedImage()?.gallery).toEqual({ index: 0, count: 2, columns: null })
    t.valid()
    // 並びの後ろの画像を、並びの頭に入れる（並びのすぐ前の画像から）。ここでは C を並びの後ろに足すため、並びの最後を選ぶ。
    expect(t.ed.run({ type: 'joinGallery' })).toBe(false)
    expect(t.ed.run({ type: 'moveInGallery', dir: 1 })).toBe(true)
    expect(t.attachments(t.ed.content()[1])).toEqual([B, A])
    expect(t.ed.selectedImage()).toMatchObject({ attachment: A, gallery: { index: 1, count: 2 } })
    expect(t.ed.run({ type: 'moveInGallery', dir: 1 })).toBe(false)
    expect(t.ed.run({ type: 'moveInGallery', dir: -1 })).toBe(true)
    expect(t.attachments(t.ed.content()[1])).toEqual([A, B])
    expect(t.ed.run({ type: 'galleryColumns', columns: 3 })).toBe(true)
    expect(t.ed.content()[1]?.attrs?.columns).toBe(3)
    expect(t.ed.run({ type: 'galleryColumns', columns: 7 })).toBe(false)
    expect(t.ed.run({ type: 'galleryColumns', columns: null })).toBe(true)
    expect(t.ed.content()[1]?.attrs?.columns ?? null).toBeNull()
    t.valid()
    expect(t.ed.run({ type: 'unwrapGallery' })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'image', 'image', 'image', 'paragraph'])
    expect(t.ed.selectedImage()).toMatchObject({ attachment: A, gallery: null })
    t.valid()
  })

  test('an image just before a row goes to the front of that row', () => {
    const t = open([img(C), { type: 'gallery', attrs: { columns: 2 }, content: [img(A), img(B)] }, p('後')])
    t.selectImage(0)
    expect(t.ed.run({ type: 'joinGallery' })).toBe(true)
    expect(t.types()).toEqual(['gallery', 'paragraph'])
    expect(t.attachments(t.ed.content()[0])).toEqual([C, A, B])
    expect(t.ed.selectedImage()).toMatchObject({ attachment: C, gallery: { index: 0, count: 3, columns: 2 } })
    t.valid()
  })

  test('a full row (24) does not take the image just before it', () => {
    const full = Array.from({ length: MAX_GALLERY_IMAGES }, () => img(A))
    const t = open([img(C), { type: 'gallery', attrs: { columns: null }, content: full }, p('後')])
    t.selectImage(0)
    expect(t.ed.can({ type: 'joinGallery' })).toBe(false)
    expect(t.ed.run({ type: 'joinGallery' })).toBe(false)
    expect(t.types()).toEqual(['image', 'gallery', 'paragraph'])
    expect(t.ed.content()[1]?.content).toHaveLength(MAX_GALLERY_IMAGES)
    // 23 枚なら入る（24 枚になる）。
    const u = open([img(C), { type: 'gallery', attrs: { columns: null }, content: full.slice(1) }, p('後')])
    u.selectImage(0)
    expect(u.ed.run({ type: 'joinGallery' })).toBe(true)
    expect(u.ed.content()[0]?.content).toHaveLength(MAX_GALLERY_IMAGES)
    u.valid()
  })

  test('add an image to a row: it goes right after the chosen image; a full row (24) takes it after the row', () => {
    const t = open([p('前'), { type: 'gallery', attrs: { columns: null }, content: [img(A), img(B)] }, p('後')])
    t.selectImage(0)
    expect(t.ed.run({ type: 'insertImage', attachment: C })).toBe(true)
    expect(t.attachments(t.ed.content()[1])).toEqual([A, C, B])
    t.valid()
    const full = Array.from({ length: MAX_GALLERY_IMAGES }, () => img(A))
    const u = open([{ type: 'gallery', attrs: { columns: null }, content: full }, p('後')])
    u.selectImage(3)
    expect(u.ed.run({ type: 'insertImage', attachment: C })).toBe(true)
    expect(u.ed.content()[0]?.content).toHaveLength(MAX_GALLERY_IMAGES)
    expect(u.types()).toEqual(['gallery', 'image', 'paragraph'])
    u.valid()
  })

  test('a full row (24) inside a callout: the upload path (imageSpot / insertImageAt) keeps the new image in the callout', () => {
    const full = Array.from({ length: MAX_GALLERY_IMAGES }, () => img(A))
    const t = open([
      {
        type: 'callout',
        attrs: { kind: 'note' },
        content: [{ type: 'gallery', attrs: { columns: null }, content: full }],
      },
      p('後'),
    ])
    t.selectImage(3)
    const spot = t.ed.imageSpot()
    expect(spot === null).toBe(false)
    expect(t.ed.insertImageAt(spot, C, '絵') === null).toBe(false)
    expect(t.types()).toEqual(['callout', 'paragraph'])
    const callout = t.ed.content()[0]
    // 画像の後ろに、カーソルを置く空の段落（囲みの中）。
    expect(callout?.content?.map((n) => n.type)).toEqual(['gallery', 'image', 'paragraph'])
    expect(callout?.content?.[0]?.content).toHaveLength(MAX_GALLERY_IMAGES)
    expect(callout?.content?.[1]?.attrs?.attachment).toBe(C)
    t.valid()
  })

  test('several images chosen with "image row" are wrapped into one row (in order, 24 per row)', () => {
    const t = open([p('前'), p('')])
    t.pm.view.dispatch(
      t.pm.state.tr.setSelection(TextSelection.create(t.pm.state.doc, t.pm.state.doc.content.size - 1)),
    )
    let spot = t.ed.imageSpot()
    const ids: string[] = []
    for (const a of [A, B, C]) {
      spot = t.ed.insertImageAt(spot, a)
      ids.push(spot!.block)
    }
    expect(t.ed.run({ type: 'wrapGallery', blocks: ids })).toBe(true)
    expect(t.types()).toEqual(['paragraph', 'gallery', 'paragraph'])
    expect(t.attachments(t.ed.content()[1])).toEqual([A, B, C])
    t.valid()
    expect(t.ed.run({ type: 'wrapGallery', blocks: [ids[0]!] })).toBe(false)
  })

  test('30 images chosen with "image row" become a row of 24 and a row of 6, in order', () => {
    const t = open([p('前'), p('')])
    t.pm.view.dispatch(
      t.pm.state.tr.setSelection(TextSelection.create(t.pm.state.doc, t.pm.state.doc.content.size - 1)),
    )
    let spot = t.ed.imageSpot()
    const ids: string[] = []
    const order: string[] = []
    for (let i = 0; i < 30; i++) {
      const a = [A, B, C][i % 3]!
      spot = t.ed.insertImageAt(spot, a)
      ids.push(spot!.block)
      order.push(a)
    }
    expect(t.ed.run({ type: 'wrapGallery', blocks: ids })).toBe(true)
    const rows = t.ed.content().filter((n) => n.type === 'gallery')
    expect(rows.map((r) => r.content?.length)).toEqual([MAX_GALLERY_IMAGES, 30 - MAX_GALLERY_IMAGES])
    expect(rows.flatMap((r) => t.attachments(r))).toEqual(order)
    t.valid()
  })
})

describe('images in table cells (TE-3, SPEC 4.4)', () => {
  test('the image button puts the image in the cell where the caret is (not after the table)', () => {
    const t = open([table(cell(p('セル')), cell(p('')))])
    t.caretAfter('セル')
    expect(t.ed.run({ type: 'insertImage', attachment: A })).toBe(true)
    const row = t.ed.content()[0]?.content?.[0]
    expect(row?.content?.[0]?.content?.map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
    expect(t.types()).toEqual(['table'])
    t.valid()
    // 空のセルでは、その段落が画像になる（セルの中身は段落か画像。画像の後ろに打つための段落が足される）。
    let empty = -1
    t.pm.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell' && n.textContent === '' && n.childCount === 1) empty = pos + 2
    })
    t.pm.view.dispatch(t.pm.state.tr.setSelection(TextSelection.create(t.pm.state.doc, empty)))
    expect(t.ed.run({ type: 'insertImage', attachment: B })).toBe(true)
    expect(t.ed.content()[0]?.content?.[0]?.content?.[1]?.content?.map((n) => n.type)).toEqual(['image', 'paragraph'])
    t.valid()
  })
})
