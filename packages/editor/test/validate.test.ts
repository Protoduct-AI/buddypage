// 文書の決まり: 部屋が断るもの。試作B は URL だけを見ていた。T2a-1 で、ほかの決まりを足した。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { MAX_DEPTH, validateBody, validateNodes } from '../src/validate'
import { docModel } from '../src/yjs'
import { SAMPLE } from './helpers/sample'

const t = (text: string, marks?: DocNode['marks']): DocNode =>
  marks ? { type: 'text', text, marks } : { type: 'text', text }
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })
const reasons = (nodes: DocNode[]) => validateNodes(nodes).map((p) => p.reason)

describe('validateNodes', () => {
  test('content read from Markdown, with IDs, passes', () => {
    expect(validateNodes(assignIds(parseMarkdown(SAMPLE)))).toEqual([])
  })

  test('node and mark types outside the rules are refused (underline, raw HTML, unknown)', () => {
    expect(reasons([para(t('x', [{ type: 'underline' }]))])).toEqual(['schema'])
    expect(reasons([{ type: 'rawHtml', attrs: { html: '<script>' } }])).toEqual(['schema'])
    expect(reasons([para({ type: 'emoji', attrs: { id: 'u1' } })])).toContain('schema')
    // チップ（T2b-7）は決まりにあるが、知らない属性は断る。
    expect(reasons([para({ type: 'mention', attrs: { id: 'u1' } })])).toContain('bad_attribute')
    // 入れ子の誤り: リストの外の項目、セルの中の表、いちばん上の文字。
    expect(reasons([{ type: 'listItem', content: [para(t('x'))] }])).toEqual(['schema'])
    expect(reasons([t('top-level text')])).toEqual(['schema'])
    // その種類に無い属性。
    expect(reasons([{ type: 'paragraph', attrs: { style: 'position:fixed' }, content: [t('x')] }])).toEqual([
      'bad_attribute',
    ])
  })

  test('links: only safe URLs; no class; target only _blank; short titles', () => {
    const link = (attrs: Record<string, unknown>) => [para(t('x', [{ type: 'link', attrs }]))]
    expect(reasons(link({ href: 'https://example.com' }))).toEqual([])
    expect(reasons(link({ href: '#見出し', title: '題' }))).toEqual([])
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'tel:1', '/rel', null]) {
      expect([href, reasons(link({ href }))]).toEqual([href, ['unsafe_url']])
    }
    expect(reasons(link({ href: 'https://e.com', class: 'fixed inset-0' }))).toEqual(['bad_attribute'])
    expect(reasons(link({ href: 'https://e.com', target: '_top' }))).toEqual(['bad_attribute'])
    expect(reasons(link({ href: 'https://e.com', title: 'x'.repeat(501) }))).toEqual(['bad_attribute'])
    expect(reasons(link({ href: 'https://e.com', rel: '"><script>' }))).toEqual(['bad_attribute'])
    expect(reasons([para(t('x', [{ type: 'bold', attrs: { style: 'x' } }]))])).toContain('bad_attribute')
  })

  test('attribute values: heading level, list start and style, checked, code language, cell spans and alignment, IDs', () => {
    expect(reasons([{ type: 'heading', attrs: { level: 7 }, content: [t('x')] }])).toEqual(['bad_attribute'])
    expect(reasons([{ type: 'heading', attrs: { level: '2' }, content: [t('x')] }])).toEqual(['bad_attribute'])
    const ol = (attrs: Record<string, unknown>) => [
      { type: 'orderedList', attrs, content: [{ type: 'listItem', content: [para(t('x'))] }] },
    ]
    expect(reasons(ol({ start: 0 }))).toEqual([])
    expect(reasons(ol({ start: -1 }))).toEqual(['bad_attribute'])
    expect(reasons(ol({ start: 1, type: 'disc"' }))).toEqual(['bad_attribute'])
    expect(
      reasons([
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: 'yes' }, content: [para(t('x'))] }] },
      ]),
    ).toEqual(['bad_attribute'])
    expect(reasons([{ type: 'codeBlock', attrs: { language: 'js" onload="x' }, content: [t('x')] }])).toEqual([
      'bad_attribute',
    ])
    const cell = (attrs: Record<string, unknown>) => [
      {
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs, content: [para(t('x'))] }] }],
      },
    ]
    expect(reasons(cell({ colspan: 2, rowspan: 1, align: 'center' }))).toEqual([])
    expect(reasons(cell({ colspan: 0 }))).toEqual(['bad_attribute'])
    expect(reasons(cell({ rowspan: 101 }))).toEqual(['bad_attribute'])
    expect(reasons(cell({ colwidth: ['100px'] }))).toEqual(['bad_attribute'])
    expect(reasons(cell({ align: 'justify' }))).toEqual(['bad_attribute'])
    expect(reasons([{ type: 'paragraph', attrs: { id: '<script>' }, content: [t('x')] }])).toEqual(['bad_id'])
    expect(reasons([{ type: 'paragraph', attrs: { id: 'a'.repeat(65) }, content: [t('x')] }])).toEqual(['bad_id'])
  })

  test('images point at an attachment of the document only: an outside URL is never an image (SPEC v05 6章)', () => {
    const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(reasons([{ type: 'image', attrs: { attachment: ID, alt: '構成図' } }])).toEqual([])
    expect(reasons([{ type: 'image', attrs: { attachment: '0f8fad5bd9cb469fa16570867728950e' } }])).toEqual([])
    // An outside URL: as src (an attribute the rules do not have), or put where the attachment ID goes.
    for (const attrs of [
      { src: 'https://tracker.example.com/pixel.png' },
      { attachment: 'https://tracker.example.com/pixel.png' },
      { attachment: `//tracker.example.com/${ID}` },
      { attachment: `${ID}?x=1` },
      { attachment: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { attachment: null },
      { attachment: ID.toUpperCase() },
    ]) {
      const got = reasons([{ type: 'image', attrs }])
      expect([attrs, got.length > 0 && got.every((r) => r === 'bad_attribute')]).toEqual([attrs, true])
    }
    expect(reasons([{ type: 'image', attrs: { attachment: ID, alt: 'x'.repeat(1001) } }])).toEqual(['bad_attribute'])
    // An image is a block: not inside a paragraph, not inside a table cell.
    expect(reasons([para({ type: 'image', attrs: { attachment: ID } })])).toEqual(['schema'])
  })

  test('a table cell holds paragraphs only, and a row has at least one cell', () => {
    const inCell = (content: DocNode[]) => [
      { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content }] }] },
    ]
    expect(reasons(inCell([para(t('a')), para(t('b'))]))).toEqual([])
    expect(reasons(inCell([{ type: 'codeBlock', content: [t('x')] }]))).toEqual(['schema'])
    expect(reasons(inCell([{ type: 'blockquote', content: [para(t('x'))] }]))).toEqual(['schema'])
    expect(reasons([{ type: 'table', content: [{ type: 'tableRow', content: [] }] }])).toEqual(['schema'])
  })

  test(`nesting deeper than ${MAX_DEPTH} is refused before anything walks it`, () => {
    let deep: DocNode = para(t('x'))
    for (let i = 0; i < 5000; i++) deep = { type: 'blockquote', content: [deep] }
    expect(reasons([deep])).toEqual(['too_deep'])
    let ok: DocNode = para(t('x'))
    for (let i = 0; i < MAX_DEPTH - 2; i++) ok = { type: 'blockquote', content: [ok] }
    expect(reasons([ok])).toEqual([])
  })
})

describe('validateBody (a tab body in Yjs)', () => {
  test('finds an unsafe link written straight into Yjs, and an element type outside the rules', () => {
    const doc = new Y.Doc()
    const tab = addTab(doc, '本文')
    const root = tabBody(doc, tab)
    docModel.insert(root, 0, assignIds(parseMarkdown('# 題\n\n[ok](https://example.com)')))
    expect(validateBody(root)).toEqual([])
    const text = docModel.texts(docModel.blocks(root)[1]!)[0]!
    text.format(0, 2, { link: { href: 'javascript:alert(1)' } })
    expect(validateBody(root).map((p) => p.reason)).toEqual(['unsafe_url'])
    text.format(0, 2, { link: { href: 'https://example.com/' } })
    expect(validateBody(root)).toEqual([])
    const img = new Y.XmlElement('image')
    img.setAttribute('src', 'https://tracker.example.com/a.png')
    root.insert(0, [img])
    expect(validateBody(root).map((p) => p.reason)).toEqual(['bad_attribute', 'bad_attribute'])
    const video = new Y.XmlElement('video')
    root.insert(0, [video])
    expect(validateBody(root).map((p) => p.reason)).toContain('schema')
  })

  test('text straight in the body is refused', () => {
    const doc = new Y.Doc()
    const root = tabBody(doc, 't1')
    root.insert(0, [new Y.XmlText('x')])
    expect(validateBody(root).map((p) => p.reason)).toEqual(['schema'])
  })
})
