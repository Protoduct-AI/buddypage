import { describe, expect, test } from 'bun:test'
import { type BoardElement, putElements } from '@app/board'
import { type DocNode, addTab, docModel, parseMarkdown, tabBody } from '@app/editor'
import { DOC_TEXT_FIELD, PAGE_FORMAT_FIELD, PAGE_META_KEY, PAGE_SOURCE_KEY } from '@app/shared'
import {
  PREVIEW_LIMITS,
  PREVIEW_MAX_BYTES,
  type Preview,
  checkPreview,
  previewBytes,
  previewText,
} from '@app/shared/preview'
import { addSheet, readBookView, setCells, storeFormula } from '@app/sheet'
import { createDeck } from '@app/slides'
import * as Y from 'yjs'
import { el } from '../../test/board'
import { buildPreview, tryBuildPreview } from './index'
import { boardPreview } from './board'
import { htmlText } from './page'

const p = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const h = (level: number, text: string): DocNode => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
})

function docWith(nodes: DocNode[], extraTabs = 0): Y.Doc {
  const doc = new Y.Doc()
  const id = addTab(doc, 'One')
  docModel.insert(tabBody(doc, id), 0, nodes)
  for (let i = 0; i < extraTabs; i++) {
    const t = addTab(doc, `T${i}`)
    docModel.insert(tabBody(doc, t), 0, [p('別のタブ')])
  }
  return doc
}

function pageWith(source: string, format?: string): Y.Doc {
  const doc = new Y.Doc()
  doc.getText(PAGE_SOURCE_KEY).insert(0, source)
  if (format) doc.getMap(PAGE_META_KEY).set(PAGE_FORMAT_FIELD, format)
  return doc
}

/** 作った要約が、描く側の確かめを通り、4096 バイトに収まる。 */
function valid(preview: Preview | null): Preview {
  if (!preview) throw new Error('no preview')
  expect(checkPreview(preview)).toEqual(preview)
  expect(previewBytes(preview)).toBeLessThanOrEqual(PREVIEW_MAX_BYTES)
  return preview
}

describe('文書', () => {
  test('最初のタブの先頭。見出し・段落・リスト・チェック・引用・コード・表・画像・線', () => {
    const doc = docWith(
      [
        h(1, '大見出し'),
        h(2, '中'),
        h(4, '小'),
        p('段落'),
        { type: 'paragraph' },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p('点1')] },
            { type: 'listItem', content: [p('点2')] },
          ],
        },
        { type: 'orderedList', content: [{ type: 'listItem', content: [p('番号')] }] },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [p('済み')] },
            { type: 'taskItem', attrs: { checked: false }, content: [p('まだ')] },
          ],
        },
        { type: 'blockquote', content: [p('引用')] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'const a = 1' }] },
        {
          type: 'table',
          content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('秘密のセル')] }] }],
        },
        { type: 'horizontalRule' },
      ],
      1,
    )
    const pv = valid(buildPreview('doc', doc))
    expect(pv).toEqual({
      v: 1,
      kind: 'doc',
      blocks: [
        { t: 'h1', s: '大見出し' },
        { t: 'h2', s: '中' },
        { t: 'h3', s: '小' },
        { t: 'p', s: '段落' },
        { t: 'li', s: '点1' },
        { t: 'li', s: '点2' },
        { t: 'ol', s: '番号' },
        { t: 'todo', s: '済み', done: true },
        { t: 'todo', s: 'まだ' },
        { t: 'quote', s: '引用' },
        { t: 'code', s: 'const a = 1' },
        { t: 'table' },
        { t: 'rule' },
      ],
    })
    // 別のタブの文字は入らない。
    expect(JSON.stringify(pv)).not.toContain('別のタブ')
  })

  test('14 個で止める', () => {
    const doc = docWith(Array.from({ length: 50 }, (_, i) => p(`段落${i}`)))
    const pv = valid(buildPreview('doc', doc))
    expect(pv.kind === 'doc' && pv.blocks.length).toBe(14)
  })

  test('メンションは「＠」だけ（ID も名前も出さない）。リンクは文字だけ', () => {
    const doc = docWith([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'こんにちは ' },
          { type: 'mention', attrs: { person: 'user_secret_id' } },
          { type: 'text', text: ' さん ' },
          { type: 'text', text: 'リンク', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
        ],
      },
    ])
    const pv = valid(buildPreview('doc', doc))
    expect(pv).toEqual({ v: 1, kind: 'doc', blocks: [{ t: 'p', s: 'こんにちは ＠ さん リンク' }] })
    expect(JSON.stringify(pv)).not.toContain('user_secret_id')
    expect(JSON.stringify(pv)).not.toContain('javascript')
  })

  test('空の文書は null（飾り）', () => {
    expect(buildPreview('doc', new Y.Doc())).toBeNull()
    expect(buildPreview('doc', docWith([{ type: 'paragraph' }]))).toBeNull()
  })

  test('段1の素の文字', () => {
    const doc = new Y.Doc()
    doc.getText(DOC_TEXT_FIELD).insert(0, '一行目\n\n二行目‮')
    expect(valid(buildPreview('doc', doc))).toEqual({
      v: 1,
      kind: 'doc',
      blocks: [
        { t: 'p', s: '一行目' },
        { t: 'p', s: '二行目' },
      ],
    })
  })

  test('知らない部品は other、名前で当たるものは callout・image・file（TE・TD の前でも後でも落ちない）', () => {
    const doc = new Y.Doc()
    const id = addTab(doc, 'One')
    const frag = tabBody(doc, id)
    // 決まりの外の部品を、Yjs に直に入れる（部屋の検査が入れない形でも、読む側は落ちない）。
    const mk = (name: string, text?: string) => {
      const e = new Y.XmlElement(name)
      if (text) {
        const t = new Y.XmlText()
        t.insert(0, text)
        e.insert(0, [t])
      }
      return e
    }
    frag.insert(0, [mk('callout', '囲み'), mk('figure'), mk('fileBlock'), mk('sparkles', 'x')])
    docModel.insert(frag, 4, [p('後ろ')])
    expect(valid(buildPreview('doc', doc))).toEqual({
      v: 1,
      kind: 'doc',
      blocks: [{ t: 'callout' }, { t: 'image' }, { t: 'file' }, { t: 'other' }, { t: 'p', s: '後ろ' }],
    })
  })

  test('TE の部品（決まりの版 3）: 囲み→callout、並び（2枚・1枚＋キャプション）→image、セルに画像の表→table、キャプション付きの画像→image（SPEC_thumbs_v01 の 372 行）', () => {
    const A = '0123456789abcdef0123456789abcdef'
    const B = 'fedcba9876543210fedcba9876543210'
    const fromMd = parseMarkdown(
      [
        '> [!NOTE]',
        '> 囲みの中',
        '',
        `![一](attachment:${A}) ![二](attachment:${B})`,
        '',
        `| ![表の絵](attachment:${A}) | 字 |`,
        '| - | - |',
        '| 下 | 段 |',
        '',
        `![説明つき](attachment:${B} "キャプション")`,
        '',
      ].join('\n'),
    )
    expect(fromMd.map((n) => n.type)).toEqual(['callout', 'gallery', 'table', 'image'])
    const oneInRow: DocNode = {
      type: 'gallery',
      attrs: { columns: null },
      content: [{ type: 'image', attrs: { attachment: A, alt: null, caption: '1枚の並び' } }],
    }
    const doc = docWith([fromMd[0]!, fromMd[1]!, oneInRow, fromMd[2]!, fromMd[3]!, p('後ろ')])
    const blocks = valid(buildPreview('doc', doc)).blocks as { t: string; s?: string }[]
    expect(blocks.map((b) => b.t)).toEqual(['callout', 'image', 'image', 'table', 'image', 'p'])
    expect(blocks.at(-1)).toEqual({ t: 'p', s: '後ろ' })
  })

  test('空の並び（中身の無い gallery）は飛ばす（TE: 読む側は空を飛ばす）', () => {
    const doc = docWith([p('前'), { type: 'gallery', attrs: { columns: null }, content: [] }, p('後ろ')])
    expect(valid(buildPreview('doc', doc)).blocks).toEqual([
      { t: 'p', s: '前' },
      { t: 'p', s: '後ろ' },
    ])
  })

  test('大きい文書でも 4096 バイトに収まる', () => {
    const doc = docWith(Array.from({ length: 30 }, () => p('漢'.repeat(500))))
    valid(buildPreview('doc', doc))
  })
})

describe('スライド', () => {
  test('最初の1枚の欄と枚数。画像の欄は印だけ', () => {
    const doc = new Y.Doc()
    createDeck(doc, [
      {
        layout: 'content',
        slots: {
          title: [p('売上の報告')],
          body: [
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [p('上期'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('東京')] }] }],
                },
                { type: 'listItem', content: [p('下期')] },
              ],
            },
          ],
        },
      },
      { layout: 'title', slots: { title: [p('2枚目')] } },
    ] as never)
    const pv = valid(buildPreview('slides', doc))
    expect(pv).toEqual({
      v: 1,
      kind: 'slides',
      layout: 'content',
      count: 2,
      slots: [
        { slot: 'title', lines: [{ s: '売上の報告', level: 0 }] },
        {
          slot: 'body',
          lines: [
            { s: '上期', level: 0 },
            { s: '東京', level: 1 },
            { s: '下期', level: 0 },
          ],
        },
      ],
    })
  })

  test('画像の欄は印だけ（添付の ID を出さない）', () => {
    const doc = new Y.Doc()
    createDeck(doc, [
      {
        layout: 'image_left',
        slots: { title: [p('写真')], image: [{ type: 'image', attrs: { attachment: 'att_secret', alt: 'alt' } }] },
      },
    ] as never)
    const pv = valid(buildPreview('slides', doc))
    expect(pv).toEqual({
      v: 1,
      kind: 'slides',
      layout: 'image_left',
      count: 1,
      slots: [
        { slot: 'title', lines: [{ s: '写真', level: 0 }] },
        { slot: 'image', image: true },
      ],
    })
  })

  test('0 枚は null', () => {
    expect(buildPreview('slides', new Y.Doc())).toBeNull()
  })
})

describe('ボード', () => {
  test('囲む四角を 0〜1000 に縮める。消した要素は入れない。色は #rrggbb だけ', () => {
    const doc = new Y.Doc()
    putElements(doc, [
      el('a', { x: 100, y: 100, width: 200, height: 100, strokeColor: '#1E1E1E', backgroundColor: 'transparent' }),
      el('b', { x: 500, y: 300, width: 100, height: 100, type: 'ellipse', backgroundColor: '#ffc9c9' }),
      el('c', { x: 9000, y: 9000, width: 10, height: 10, isDeleted: true }),
      el('t', {
        x: 100,
        y: 300,
        width: 80,
        height: 20,
        type: 'text',
        text: 'メモ‮です',
        originalText: 'メモです',
      } as Partial<BoardElement>),
    ])
    const pv = valid(buildPreview('board', doc))
    if (pv.kind !== 'board') throw new Error('board')
    expect(pv.more).toBe(false)
    expect(pv.items).toContainEqual({ t: 'rect', x: 0, y: 0, w: 400, h: 200, c: '#1e1e1e' })
    expect(pv.items).toContainEqual({ t: 'ellipse', x: 800, y: 400, w: 200, h: 200, c: '#1e1e1e', f: '#ffc9c9' })
    expect(pv.items.find((i) => i.t === 'text')?.s).toBe('メモです')
    expect(pv.items.length).toBe(3)
  })

  test('60 個まで（大きい順）。more を立てる', () => {
    const doc = new Y.Doc()
    putElements(
      doc,
      Array.from({ length: 80 }, (_, i) => el(`e${i}`, { x: i * 20, y: 0, width: 10 + i, height: 10 })),
    )
    const pv = valid(buildPreview('board', doc))
    if (pv.kind !== 'board') throw new Error('board')
    expect(pv.items.length).toBe(60)
    expect(pv.more).toBe(true)
  })

  test('箱に結びついた文字は箱の文字にする。壊れた値は飛ばす', () => {
    const doc = new Y.Doc()
    putElements(doc, [
      el('box', { x: 0, y: 0, width: 100, height: 100, boundElements: [{ id: 'lbl', type: 'text' }] }),
      el('lbl', {
        type: 'text',
        x: 10,
        y: 40,
        width: 80,
        height: 20,
        text: '箱の名前',
        containerId: 'box',
      } as Partial<BoardElement>),
      el('bad', { x: Number.NaN, y: 0 } as Partial<BoardElement>),
      el('huge', { x: 1e300, y: 0 } as Partial<BoardElement>),
      el('unk', { type: 'embeddable' } as Partial<BoardElement>),
    ])
    const pv = valid(buildPreview('board', doc))
    expect(pv).toEqual({
      v: 1,
      kind: 'board',
      more: false,
      items: [{ t: 'rect', x: 0, y: 0, w: 1000, h: 1000, c: '#1e1e1e', s: '箱の名前' }],
    })
  })

  test('constructor・toString などの種類の名前は、知らない種類として飛ばす（60 個の枠を食わない）', () => {
    const doc = new Y.Doc()
    putElements(doc, [
      el('box', { x: 0, y: 0, width: 100, height: 100 }),
      ...['constructor', 'toString', '__proto__', 'hasOwnProperty'].map((type, i) =>
        el(`p${i}`, { type, x: 0, y: 0, width: 5000, height: 5000 } as unknown as Partial<BoardElement>),
      ),
    ])
    const pv = valid(buildPreview('board', doc))
    if (pv.kind !== 'board') throw new Error('board')
    expect(pv.items).toEqual([{ t: 'rect', x: 0, y: 0, w: 1000, h: 1000, c: '#1e1e1e' }])
  })

  test('長い文字の要素が多くても、文字を洗うのは選んだ 60 個の分だけ（速い）', () => {
    const doc = new Y.Doc()
    const long = 'あ'.repeat(2000)
    putElements(
      doc,
      Array.from({ length: 5000 }, (_, i) =>
        el(`t${i}`, { type: 'text', x: i, y: 0, width: 10, height: 10, text: long } as Partial<BoardElement>),
      ),
    )
    const started = performance.now()
    const pv = valid(buildPreview('board', doc))
    const ms = performance.now() - started
    if (pv.kind !== 'board') throw new Error('board')
    // 60 個を選び、4096 バイトに収まるまで小さい順に外す（文字が長いので 60 より少なくなる）。
    expect(pv.items.length).toBeGreaterThan(0)
    expect(pv.more).toBe(true)
    expect(pv.items[0]?.s?.length).toBeLessThanOrEqual(PREVIEW_LIMITS.boardChars)
    // 前は 5000 × 2000 字を全部洗って 2.6 秒かかった。重い Mac でも余裕のある上限にする。
    expect(ms).toBeLessThan(800)
  })

  test('文字を洗う回数は、選んだ 60 個以下（要素が 500 個でも）', () => {
    const doc = new Y.Doc()
    putElements(
      doc,
      Array.from({ length: 500 }, (_, i) =>
        el(`t${i}`, { type: 'text', x: i * 3, y: 0, width: 10, height: 10, text: `文字${i}` } as Partial<BoardElement>),
      ),
    )
    let calls = 0
    const pv = boardPreview(doc, (...a) => {
      calls++
      return previewText(...a)
    })
    if (pv?.kind !== 'board') throw new Error('board')
    expect(pv.items.length).toBe(60)
    expect(calls).toBe(60)
  })

  test('要素が 0 個なら null', () => {
    expect(buildPreview('board', new Y.Doc())).toBeNull()
  })
})

describe('シート', () => {
  test('最初のシートの左上。文字は左、数は右、数式は値を入れない', () => {
    const doc = new Y.Doc()
    const s = addSheet(doc, 'Sheet1')
    const formula = storeFormula(readBookView(doc), s, '=1+2')
    if (!formula.ok) throw new Error('formula')
    setCells(doc, s, [
      { row: 0, col: 0, cell: { v: '品目' } },
      { row: 0, col: 1, cell: { v: '数' } },
      { row: 1, col: 0, cell: { v: 'りんご' } },
      { row: 1, col: 1, cell: { v: 3 } },
      { row: 2, col: 1, cell: formula.cell },
      { row: 20, col: 20, cell: { v: '遠いセル' } },
    ])
    const other = addSheet(doc, 'Sheet2')
    setCells(doc, other, [{ row: 0, col: 0, cell: { v: '別のシート' } }])
    const pv = valid(buildPreview('sheet', doc))
    expect(pv).toEqual({
      v: 1,
      kind: 'sheet',
      rows: [
        [{ s: '品目' }, { s: '数' }],
        [{ s: 'りんご' }, { s: '3', n: true }],
        [{}, { f: true }],
      ],
    })
  })

  test('全部空なら null', () => {
    const doc = new Y.Doc()
    addSheet(doc, 'Sheet1')
    expect(buildPreview('sheet', doc)).toBeNull()
    expect(buildPreview('sheet', new Y.Doc())).toBeNull()
  })
})

describe('ページ', () => {
  test('題と文字。<script>・<style>・コメントの中身は入らない', () => {
    const src = `<!doctype html><html><head><title>売上 &amp; 予算</title><style>body{color:red}</style>
      <script>const secret = "TOKEN"; document.write("<h1>偽</h1>")</script></head>
      <body><h1>見出し</h1><!-- 隠し --><p>本文 &lt;b&gt; &#x41;&#66;</p>
      <script type="module">alert(1)</script><template><p>型の中</p></template>
      <ul><li>項目1</li><li>項目2</li></ul><noscript>NS</noscript></body></html>`
    const pv = valid(buildPreview('page', pageWith(src)))
    expect(pv).toEqual({
      v: 1,
      kind: 'page',
      format: 'html',
      title: '売上 & 予算',
      lines: [
        { t: 'h', s: '見出し' },
        { t: 'p', s: '本文 <b> AB' },
        { t: 'p', s: '項目1' },
        { t: 'p', s: '項目2' },
      ],
    })
    const json = JSON.stringify(pv)
    for (const bad of ['TOKEN', 'alert', 'color:red', '隠し', '型の中', 'NS', '偽']) expect(json).not.toContain(bad)
  })

  test('閉じない <script> は後ろを全部捨てる', () => {
    const pv = valid(buildPreview('page', pageWith('<p>前</p><script>var x = "<p>後</p>"')))
    expect(pv).toEqual({ v: 1, kind: 'page', format: 'html', lines: [{ t: 'p', s: '前' }] })
  })

  test('題が無ければ、最初の見出しを題に', () => {
    const pv = valid(buildPreview('page', pageWith('<h2>題になる</h2><p>本文</p>')))
    expect(pv).toEqual({ v: 1, kind: 'page', format: 'html', title: '題になる', lines: [{ t: 'p', s: '本文' }] })
  })

  test('react・svg・mermaid は文字を取らない', () => {
    for (const format of ['react', 'svg', 'mermaid'])
      expect(buildPreview('page', pageWith('export default () => <p>secret</p>', format))).toEqual({
        v: 1,
        kind: 'page',
        format: format as 'react',
        lines: [],
      })
  })

  test('読むのは先頭 64 KiB まで', () => {
    const src = `<p>先頭</p>${' '.repeat(70 * 1024)}<p>後ろ</p>`
    expect(JSON.stringify(htmlText(src).pieces)).not.toContain('後ろ')
  })

  test('捨てる要素・コメントの中の <title> は題にしない。題の中のタグは文字として出さない', () => {
    for (const src of [
      '<script>var t="<title>S14</title>"</script><p>本文</p>',
      '<!-- <title>S15</title> --><p>本文</p>',
      '<textarea><title>S16</title></textarea><p>本文</p>',
      '<template><title>S17</title></template><p>本文</p>',
      '<title><script>S25</script></title><p>本文</p>',
    ]) {
      const json = JSON.stringify(buildPreview('page', pageWith(src)))
      expect(json).not.toMatch(/S1[4-7]|S25/)
      expect(json).toContain('本文')
    }
  })

  test('中に > を含むコメントも中身ごと捨てる', () => {
    const pv = valid(buildPreview('page', pageWith('<p>前</p><!-- a > <b>X</b> --><p>後</p>')))
    expect(JSON.stringify(pv)).not.toContain('X')
    expect(pv).toMatchObject({
      lines: [
        { t: 'p', s: '前' },
        { t: 'p', s: '後' },
      ],
    })
  })

  test('</head> を省いた HTML でも本文は残る（head は <body まで）', () => {
    const pv = valid(buildPreview('page', pageWith('<head><title>T</title><body><p>本文</p>')))
    expect(pv).toEqual({ v: 1, kind: 'page', format: 'html', title: 'T', lines: [{ t: 'p', s: '本文' }] })
  })

  test('閉じの無いタグを大量に並べても、時間は長さに比例するだけ', () => {
    for (const src of [
      '<title>'.repeat(9362),
      '<title a'.repeat(8192),
      '<script'.repeat(9000),
      '<a'.repeat(30000),
      '<!--'.repeat(16000),
      '<p'.repeat(30000),
      '<head><body'.repeat(6000),
      // 捨てる要素が多く、ほかの種類（ページに無い・名前の後ろだけ違う）を毎回探し直すと二乗になる形（2往復目の指摘）。
      '<svg></svg>'.repeat(3000) + '<mathx'.repeat(5500),
      '<svg></svg>'.repeat(6000),
      '<script></script>'.repeat(3900),
      '<script>'.repeat(3) + '</scripty>'.repeat(6500),
    ]) {
      const t0 = performance.now()
      htmlText(src)
      // ふつうのページで 1 ms 未満。重い Mac でも 200 ms を超えれば、読み直しが起きている。
      expect(performance.now() - t0).toBeLessThan(200)
    }
  })

  test('İ などの、小文字にすると長さが変わる字があっても、行と題は取れる', () => {
    expect(htmlText('<title>İ題</title><p>İstanbul</p><p>本文</p>')).toEqual({
      title: 'İ題',
      // head の無いページでは、題の文字も行に出る（下見を作るときに、題と同じ最初の行は外す）。
      pieces: [
        { heading: false, text: 'İ題' },
        { heading: false, text: 'İstanbul' },
        { heading: false, text: '本文' },
      ],
    })
  })

  test('閉じタグは名前の後まで見る（</scripty> は script の閉じではない。</header> は head の閉じではない）', () => {
    const { pieces } = htmlText('<script>a="</scripty>"; SECRET()</script><p>見える</p>')
    expect(pieces).toEqual([{ heading: false, text: '見える' }])
    expect(htmlText('<head><title>T</title><header>上</header></head><p>本文</p>').pieces).toEqual([
      { heading: false, text: '本文' },
    ])
  })

  test('</head> も <body も無い省略形でも、head に置けない要素から本文になる', () => {
    expect(htmlText('<head><title>T</title><meta charset="utf-8"><p>本文</p>')).toEqual({
      title: 'T',
      pieces: [{ heading: false, text: '本文' }],
    })
  })

  test('名前の無い < は文字のまま。後ろのタグはタグとして読む。題と行は同じ決まりで揃う', () => {
    expect(htmlText('<p>a < b</p><p>次</p>').pieces).toEqual([
      { heading: false, text: 'a < b' },
      { heading: false, text: '次' },
    ])
    const r = htmlText('<title>a<b>bold</b>c</title><p>a<b>bold</b>c</p>')
    expect(r.title).toBe('aboldc')
    // 題と最初の行が同じ文字になるので、下見を作るときに外れる。
    expect(r.pieces).toEqual([
      { heading: false, text: 'aboldc' },
      { heading: false, text: 'aboldc' },
    ])
  })

  test('捨てる要素の中に別の捨てる要素があっても、中身は漏れない', () => {
    for (const src of [
      '<svg><script>A</script>SECRET1</svg><p>後</p>',
      '<template><style>x</style>SECRET2</template><p>後</p>',
      '<noscript><iframe></iframe>SECRET3</noscript><p>後</p>',
    ])
      expect(htmlText(src).pieces).toEqual([{ heading: false, text: '後' }])
  })

  test('閉じタグの変種（空白・大文字・/・属性）も閉じと読む。HTML の空白でない字では閉じない', () => {
    for (const close of [
      '</script >',
      '</SCRIPT>',
      '</script\t>',
      '</script\n>',
      '</script\f>',
      '</script\r>',
      '</script/>',
      '</script foo>',
    ])
      expect(htmlText(`<script>S</script${close.slice(8)}<p>後</p>`).pieces).toEqual([{ heading: false, text: '後' }])
    for (const ws of ['\v', ' ', '　', '﻿'])
      expect(JSON.stringify(htmlText(`<script>a</script${ws}>SECRET</script><p>後</p>`).pieces)).not.toContain('SECRET')
  })

  test('開きタグも名前の後まで見る（<scripts>・<header> は捨てる要素・head ではない）', () => {
    expect(htmlText('<scripts>x</scripts><p>後</p>').pieces).toEqual([
      { heading: false, text: 'x' },
      { heading: false, text: '後' },
    ])
    expect(htmlText('<header>上</header>').pieces).toEqual([{ heading: false, text: '上' }])
  })

  test('空のページも窓だけは出せる', () => {
    expect(buildPreview('page', new Y.Doc())).toEqual({ v: 1, kind: 'page', format: 'html', lines: [] })
  })
})

describe('作れないとき', () => {
  test('例外は { ok: false }（記録に中身を書かない）', () => {
    const doc = new Y.Doc()
    // 型の違う根（部屋の検査が入れない形）。
    doc.getText('tabs').insert(0, 'x')
    const errors: unknown[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => errors.push(a)
    try {
      const r = tryBuildPreview('doc', doc)
      expect(r.ok === false || r.preview === null).toBe(true)
    } finally {
      console.error = orig
    }
    expect(JSON.stringify(errors)).not.toContain('"x"')
  })
})
