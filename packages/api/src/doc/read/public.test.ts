// 公開リンクの無害な木（public.ts）と、版の読み分け（form.ts・tabs.ts）。
import { describe, expect, test } from 'bun:test'
import { type DocNode, LINK_REL, assignIds, parseMarkdown } from '@app/editor'
import * as Y from 'yjs'
import { readableContent } from '../../routes/public'
import { editorStartUpdate } from '../convert/build'
import { plainTextToNodes } from '../convert/plain'
import { docForm } from './form'
import { publicTree } from './public'
import { readDocContent } from './tabs'

describe('the public tree keeps only known elements and safe values', () => {
  test('block ids are not shown; links are drawn by linkRenderAttrs; unsafe links lose the link but keep the text', () => {
    const nodes = assignIds(parseMarkdown('# 題\n\n[外](https://example.com/a) と [内](#h)'))
    const tree = publicTree(nodes)
    expect(JSON.stringify(tree)).not.toContain('"id"')
    expect(tree[0]).toEqual({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '題' }] })
    const marks = tree[1]!.content!.map((c) => c.marks)
    expect(marks[0]).toEqual([
      { type: 'link', attrs: { href: 'https://example.com/a', target: '_blank', rel: LINK_REL } },
    ])
    expect(marks[2]).toEqual([{ type: 'link', attrs: { href: '#h' } }])
    const bad: DocNode[] = [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'x',
            marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)', class: 'evil', onclick: 'y' } }],
          },
        ],
      },
    ]
    expect(publicTree(bad)).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }])
  })

  test('unknown elements are dropped with their children; unknown attributes and marks are dropped; too deep is cut', () => {
    const nodes: DocNode[] = [
      { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
      {
        type: 'paragraph',
        attrs: { id: 'x', style: 'color:red', onclick: 'x' },
        content: [{ type: 'text', text: 'a', marks: [{ type: 'underline' }, { type: 'bold' }] }],
      },
      { type: 'heading', attrs: { level: 99 }, content: [{ type: 'text', text: 'h' }] },
      { type: 'image', attrs: { src: 'https://tracker.example/x.png' } },
      { type: 'codeBlock', attrs: { language: 'js"><script>' }, content: [{ type: 'text', text: 'c' }] },
    ]
    expect(publicTree(nodes)).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }] },
      { type: 'heading', attrs: { level: 6 }, content: [{ type: 'text', text: 'h' }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'c' }] },
    ])
    let deep: DocNode = { type: 'paragraph', content: [{ type: 'text', text: 'bottom' }] }
    for (let i = 0; i < 40; i++) deep = { type: 'blockquote', content: [deep] }
    expect(JSON.stringify(publicTree([deep]))).not.toContain('bottom')
  })

  test('TD-2: a file keeps only its attachment ID and name; a file without an attachment, and extra attributes, are dropped', () => {
    const a = '0123456789abcdef0123456789abcdef'
    const nodes: DocNode[] = [
      ...assignIds(parseMarkdown(`[報告書.pdf](attachment:${a})\n\n[](attachment:${a})`)),
      { type: 'file', attrs: { attachment: a, name: 'x', mediaType: 'text/html', sizeBytes: 1, src: 'https://e.com' } },
      { type: 'file', attrs: { attachment: 'https://tracker.example/x.pdf', name: 'y' } },
      { type: 'file', attrs: { attachment: a, name: 'bad\u202Efdp.exe' } },
    ]
    expect(publicTree(nodes)).toEqual([
      { type: 'file', attrs: { attachment: a, name: '報告書.pdf' } },
      { type: 'file', attrs: { attachment: a, name: null } },
      { type: 'file', attrs: { attachment: a, name: 'x' } },
      { type: 'file', attrs: { attachment: a } },
    ])
  })
})

describe('versions of both forms are read the same way', () => {
  test('a stage 1 version and an editor version of the same text give the same public content', () => {
    const plain = new Y.Doc()
    plain.getText('body').insert(0, '一行目\r\n二行目\u0007')
    const plainBytes = Y.encodeStateAsUpdate(plain)
    expect(docForm(plain)).toBe('plain')
    const editor = new Y.Doc()
    Y.applyUpdate(editor, plainBytes)
    Y.applyUpdate(editor, editorStartUpdate(editor, plainTextToNodes('一行目\n二行目')).update)
    expect(docForm(editor)).toBe('editor')
    const a = readableContent('doc', 'yjs-update-v1;rules=1', plainBytes)
    const b = readableContent('doc', 'yjs-update-v1;rules=2', Y.encodeStateAsUpdate(editor))
    expect(a).toEqual(b)
    expect(a).toMatchObject({ type: 'text', text: '一行目\n二行目' })
  })

  test('reading does not create roots in the document', () => {
    const doc = new Y.Doc()
    expect(docForm(doc)).toBe('plain')
    readDocContent(doc)
    expect([...doc.share.keys()]).toEqual([])
  })
})

describe('タブ（T2b-9）', () => {
  test('タブが1つなら今までと同じ形。2つ以上なら tabs に全部（名前つき）、blocks は最初のタブ', async () => {
    const { docModel, insertTab, tabBody } = await import('@app/editor')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, editorStartUpdate(doc, assignIds(parseMarkdown('一つめ'))).update)
    const one = readableContent('doc', 'yjs-update-v1;rules=2', Y.encodeStateAsUpdate(doc))
    expect(one).toMatchObject({ type: 'text', text: '一つめ' })
    expect('tabs' in one).toBe(false)
    doc.transact(() => {
      insertTab(doc, '付録', undefined, 'tappendix')
      docModel.insert(tabBody(doc, 'tappendix'), 0, assignIds(parseMarkdown('付録の文')))
    })
    const two = readableContent('doc', 'yjs-update-v1;rules=2', Y.encodeStateAsUpdate(doc)) as {
      text: string
      blocks: unknown[]
      tabs: { title: string; blocks: unknown[] }[]
    }
    expect(two.tabs.map((x) => x.title)).toEqual(['', '付録'])
    expect(two.blocks).toEqual(two.tabs[0]?.blocks as unknown[])
    expect(two.text).toBe('一つめ\n\n付録の文')
  })
})

describe('callouts, captions, image rows and images in cells (TE-2, SPEC_doc_rich_v01 6.2)', () => {
  const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
  const strip = (nodes: DocNode[]) => publicTree(assignIds(nodes))

  test('kind, columns and caption pass; ids do not; a caption is plain text', () => {
    const tree = publicTree(
      assignIds(
        parseMarkdown(
          `> [!CAUTION]\n> 中身\n\n![a](attachment:${A} "<script>x</script>") ![b](attachment:${B})\n\n| 絵 |\n|---|\n| ![c](attachment:${A}) |`,
        ),
      ),
    )
    expect(JSON.stringify(tree)).not.toContain('"id"')
    expect(tree[0]).toEqual({
      type: 'callout',
      attrs: { kind: 'caution' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '中身' }] }],
    })
    expect(tree[1]).toEqual({
      type: 'gallery',
      attrs: { columns: 2 },
      content: [
        { type: 'image', attrs: { attachment: A, alt: 'a', caption: '<script>x</script>' } },
        { type: 'image', attrs: { attachment: B, alt: 'b' } },
      ],
    })
    const cell = tree[2]!.content![1]!.content![0]!
    expect(cell.content).toEqual([{ type: 'image', attrs: { attachment: A, alt: 'c' } }])
  })

  test('a bad kind becomes a note; bad columns and captions are dropped; empty rows vanish; one image is a plain image', () => {
    const tree = strip([
      { type: 'callout', attrs: { kind: 'evil' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] },
      { type: 'gallery', attrs: { columns: 99 }, content: [] },
      { type: 'gallery', attrs: { columns: 3 }, content: [{ type: 'image', attrs: { attachment: A, caption: 'a\nb' } }] },
      {
        type: 'gallery',
        attrs: { columns: 'x' },
        content: [
          { type: 'image', attrs: { attachment: A } },
          { type: 'image', attrs: { attachment: B } },
        ],
      },
    ])
    expect(tree.map((n) => n.type)).toEqual(['callout', 'image', 'gallery'])
    expect(tree[0]!.attrs).toEqual({ kind: 'note' })
    expect(tree[1]!.attrs).toEqual({ attachment: A })
    expect(tree[2]!.attrs).toBeUndefined()
  })
})
