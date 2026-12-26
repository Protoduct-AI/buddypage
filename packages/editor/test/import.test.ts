// 取り込み（T2b-11）のための口: 動かない文書の HTML を、貼り付けと同じ読み方と検査で読む（readHtml）。
// Markdown の画像の読み替え（imageAttachment。取り込みだけが渡す。渡さなければ、今までと同じ）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readHtml } from '../src/import'
import { parseMarkdown } from '../src/markdown'
import { readMarkdown } from '../src/read'
import type { DocNode } from '../src/types'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const body = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body
const UUID = '00000000-0000-4000-8000-000000000001'

const links = (nodes: readonly DocNode[]): string[] =>
  nodes.flatMap((n) => [
    ...(n.marks ?? []).filter((m) => m.type === 'link').map((m) => String(m.attrs?.href)),
    ...(n.content ? links(n.content) : []),
  ])

describe('readHtml', () => {
  test('見出し・段落・書式・リスト・表・引用・コードを読む。知らない属性は持ち込まない', () => {
    const { nodes, droppedBlocks } = readHtml(
      body(
        '<h1 onclick="x">題</h1><p style="color:red"><strong>太</strong><em>斜</em><s>消</s><code>c</code><u>下線</u></p><ul><li>a</li></ul><ol start="3"><li>b</li></ol><table><tr><td>セル</td></tr></table><blockquote><p>引用</p></blockquote><pre><code>x = 1</code></pre>',
      ),
    )
    expect(droppedBlocks).toBe(0)
    expect(nodes.map((n) => n.type)).toEqual([
      'heading',
      'paragraph',
      'bulletList',
      'orderedList',
      'table',
      'blockquote',
      'codeBlock',
    ])
    expect(JSON.stringify(nodes)).not.toContain('onclick')
    expect(JSON.stringify(nodes)).not.toContain('color')
    // 下線は文書に無い（文字だけ残る）。
    expect(JSON.stringify(nodes)).toContain('下線')
  })

  test('危ないリンクはリンクにしない（文字は残る）。良いリンクは残る', () => {
    const { nodes } = readHtml(
      body(
        '<p><a href="javascript:alert(1)">悪い</a> <a href="https://example.com/">良い</a> <a href="/rel">相対</a></p>',
      ),
    )
    expect(links(nodes)).toEqual(['https://example.com/'])
    expect(JSON.stringify(nodes)).toContain('悪い')
  })

  test('画像は data-attachment（添付の形の ID）のものだけ。src の画像は読まない', () => {
    const { nodes } = readHtml(body(`<img src="https://x/y.png" alt="外"><img data-attachment="${UUID}" alt="中">`))
    expect(nodes).toEqual([{ type: 'image', attrs: { id: null, attachment: UUID, alt: '中', caption: null } }])
  })

  test('チップの形の合わないものは入れない（貼り付けと同じ）', () => {
    const { nodes } = readHtml(body('<p>a<span data-type="mention" data-person="bad id">x</span></p>'))
    expect(JSON.stringify(nodes)).not.toContain('mention')
  })

  test('入れ子の深すぎるリストは、その塊を落として数える（ほかは残る）', () => {
    let html = ''
    for (let i = 0; i < 40; i++) html += '<ul><li>x'
    for (let i = 0; i < 40; i++) html += '</li></ul>'
    const { nodes, droppedBlocks } = readHtml(body(`<p>前</p>${html}<p>後</p>`))
    expect(droppedBlocks).toBe(1)
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'paragraph'])
  })
})

describe('Markdown の画像の読み替え（imageAttachment）', () => {
  test('渡さなければ、今までと同じ（外の URL の画像はリンク）', () => {
    expect(parseMarkdown('![a](./x.png)')).toEqual(parseMarkdown('![a](./x.png)', undefined, undefined, {}))
    const nodes = readMarkdown('![a](./x.png)').nodes
    expect(nodes[0]?.type).toBe('paragraph')
  })

  test('読み替えた画像は、画像のブロックになる。文の中のものは代替の文字', () => {
    const map = (href: string) => (href === './x.png' ? UUID : null)
    const block = readMarkdown('![絵](./x.png)', { imageAttachment: map }).nodes
    expect(block[0]).toMatchObject({ type: 'image', attrs: { attachment: UUID, alt: '絵' } })
    const inline = readMarkdown('前 ![絵](./x.png) 後', { imageAttachment: map })
    expect(JSON.stringify(inline.nodes)).toContain('前 絵 後')
    expect(inline.losses.map((l) => l.kind)).toContain('inline_attachment_image_as_text')
    // 読み替えの無い URL は、今までどおりリンク。
    const other = readMarkdown('![外](https://e.com/a.png)', { imageAttachment: map })
    expect(links(other.nodes)).toEqual(['https://e.com/a.png'])
  })
})
