// TE-1（SPEC_doc_rich_v01 5.1・5.2、S2・S7・S8）: 囲み・画像のキャプション・画像の横並び・表のセルの中の画像の、
// 決まりと Markdown の行き来。
// FUZZ_N=10000 bun test test/doc-rich.test.ts — でたらめな文書を増やす（既定 600）
import { describe, expect, test } from 'bun:test'
import { checkAttribute } from '../src/check'
import {
  type ReadNote,
  type ReadNoteCounts,
  lastRelexedChars,
  markdownLosses,
  normalizeForMarkdown,
  parseMarkdown,
  serializeMarkdown,
} from '../src/markdown'
import { canonical, stripIds } from '../src/model'
import { readMarkdown } from '../src/read'
import { CALLOUT_KINDS, MAX_CAPTION, MAX_GALLERY_IMAGES, SCHEMA_VERSION, cleanNodeAttrs } from '../src/rules'
import type { DocNode } from '../src/types'
import { validateNodes } from '../src/validate'
import { dropKnownLosses, randomBlock, rng } from './helpers/random-doc'

const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const ids = Array.from({ length: 30 }, (_, i) => `${i.toString(16).padStart(2, '0')}${'0'.repeat(30)}`)
const t = (text: string): DocNode => ({ type: 'text', text })
const para = (...content: DocNode[]): DocNode =>
  content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
const img = (attachment: string, alt: string | null = null, caption?: string): DocNode => ({
  type: 'image',
  attrs: caption === undefined ? { attachment, alt } : { attachment, alt, caption },
})

function read(md: string) {
  const counts: ReadNoteCounts = {}
  const notes: ReadNote[] = []
  const nodes = parseMarkdown(md, notes, counts)
  return { nodes, counts }
}

/** 書いて読み戻すと、Markdown から戻る形と同じになり、2回めからは一字も変わらない。 */
function roundTrips(nodes: DocNode[]) {
  const doc = canonical(nodes)
  const md = serializeMarkdown(doc)
  const back = read(md)
  expect(back.counts).toEqual({})
  expect(back.nodes).toEqual(normalizeForMarkdown(doc))
  expect(serializeMarkdown(back.nodes)).toBe(serializeMarkdown(parseMarkdown(serializeMarkdown(back.nodes))))
  for (const b of doc) expect(markdownLosses(b)).toEqual([])
  return md
}

test('the rules version is 4 (3 = these parts, TE-1; 4 = file blocks, TD-2)', () => {
  expect(SCHEMA_VERSION).toBe(4)
})

describe('callouts', () => {
  test('the five kinds are read from `> [!KIND]` (any case) and written back the GitHub way', () => {
    for (const kind of CALLOUT_KINDS) {
      const md = `> [!${kind.toUpperCase()}]\n> 本番の前に、**控え**を取ってください。`
      const { nodes, counts } = read(md)
      expect(counts).toEqual({})
      expect(nodes).toEqual(
        canonical([
          {
            type: 'callout',
            attrs: { kind },
            content: [
              para(
                t('本番の前に、'),
                { type: 'text', text: '控え', marks: [{ type: 'bold' }] },
                t('を取ってください。'),
              ),
            ],
          },
        ]),
      )
      expect(serializeMarkdown(nodes)).toBe(md)
    }
    expect(read('> [!warning]\n> 小文字').nodes[0]).toMatchObject({ type: 'callout', attrs: { kind: 'warning' } })
  })

  test('text on the marker line becomes the first paragraph; an empty callout holds one empty paragraph', () => {
    expect(read('> [!TIP] すぐ使える\n>\n> 次の段落').nodes).toEqual(
      canonical([{ type: 'callout', attrs: { kind: 'tip' }, content: [para(t('すぐ使える')), para(t('次の段落'))] }]),
    )
    const empty = read('> [!NOTE]').nodes
    expect(empty).toEqual(canonical([{ type: 'callout', attrs: { kind: 'note' }, content: [para()] }]))
    roundTrips(empty)
  })

  test('other markers stay quotes and are reported; a plain quote starting with [!NOTE] stays a quote', () => {
    const other = read('> [!ABSTRACT]\n> 要約')
    expect(other.nodes[0]!.type).toBe('blockquote')
    expect(other.counts).toEqual({ callout_as_quote: 1 })
    const quote: DocNode = { type: 'blockquote', content: [para(t('[!NOTE] これはただの引用'))] }
    const md = roundTrips([quote])
    expect(md).toBe('> \\[!NOTE\\] これはただの引用')
  })

  test('callouts hold any block, nest in lists and quotes, and links defined outside still resolve inside', () => {
    const md =
      '- 項目\n\n  > [!CAUTION]\n  > - 中のリスト\n  >\n  > ```ts\n  > x\n  > ```\n\n> [!NOTE]\n> [参照][r]\n\n[r]: https://example.com/'
    const { nodes, counts } = read(md)
    expect(counts).toEqual({})
    const inner = nodes[0]!.content![0]!.content![1]!
    expect(inner).toMatchObject({ type: 'callout', attrs: { kind: 'caution' } })
    expect(inner.content!.map((n) => n.type)).toEqual(['bulletList', 'codeBlock'])
    expect(JSON.stringify(nodes[1])).toContain('https://example.com/')
    roundTrips(nodes)
  })

  test('a callout inside a callout round-trips', () => {
    roundTrips([
      {
        type: 'callout',
        attrs: { kind: 'important' },
        content: [para(t('外')), { type: 'callout', attrs: { kind: 'tip' }, content: [para(t('中'))] }],
      },
    ])
  })

  test('a link whose text is !NOTE stays a link in a plain quote (review TE-1 ④)', () => {
    for (const md of [
      '> [!NOTE](https://example.com) を見る\n',
      '> [!TIP][ref] を見る\n\n[ref]: https://example.com\n',
    ]) {
      const { nodes, counts } = read(md)
      expect(nodes[0]?.type).toBe('blockquote')
      // ほかの印（callout_as_quote）とも数えない（リンクなので）。
      expect(counts.callout_as_quote).toBeUndefined()
      const link = nodes[0]?.content?.[0]?.content?.[0]
      expect(link?.marks?.[0]?.type).toBe('link')
    }
    // 印の後が `:` も、囲みにしない（字はそのまま）。
    const colon = read('> [!WARNING]: 注意\n').nodes[0]
    expect(colon?.type).toBe('blockquote')
  })

  test('re-reading callout contents stops at the budget (review te-all optional 2: 31 levels x 190k lazy lines)', () => {
    // 囲み 31 段の後に、行頭の印の無い続きの行を約 19 万字。上限が無いと段ごとに全部を読み直す（31 × 19 万字）。
    const lines: string[] = []
    for (let i = 1; i <= 31; i++) lines.push(`${'> '.repeat(i)}[!NOTE]`)
    for (let i = 0; i < 19_000; i++) lines.push('lazy line')
    const source = lines.join('\n')
    const { nodes } = read(source)
    expect(nodes[0]?.type).toBe('callout')
    // 読み直しは、入力の字数＋2万字を越えない。
    expect(lastRelexedChars()).toBeLessThanOrEqual(source.length + 20_000)
    expect(lastRelexedChars()).toBeGreaterThan(0)
  })

  test('deeply nested callouts read in linear time (review TE-1 ③: depth 400 took 134 s)', () => {
    // 行 i に '> ' を i 個並べて印を置き、最後の行に '> '×深さ と x（コードレビューの入力の形）。
    const nest = (depth: number) => {
      const lines: string[] = []
      for (let i = 1; i <= depth; i++) lines.push(`${'> '.repeat(i)}[!NOTE]`)
      lines.push(`${'> '.repeat(depth)}x`)
      return lines.join('\n')
    }
    const time = (depth: number) => {
      const t0 = performance.now()
      readMarkdown(nest(depth))
      return performance.now() - t0
    }
    time(50)
    // 400 段は決まり（深さの上限）で断られるが、断るまでに時間をかけない。前は 134 秒（深さの3乗）。
    expect(time(400)).toBeLessThan(5_000)
    // 読む中身は前と同じ（3段）。
    const { nodes } = read(nest(3))
    let depth = 0
    let n: DocNode | undefined = nodes[0]
    while (n?.type === 'callout') {
      depth++
      n = n.content?.[0]
    }
    expect(depth).toBe(3)
    expect(n).toMatchObject({ type: 'paragraph', content: [t('x')] })
  })
})

describe('image captions', () => {
  test('the title of an attachment image is its caption; quotes and backslashes are escaped', () => {
    const { nodes, counts } = read(`![ホーム](attachment:${A} "ホームの画面")`)
    expect(counts).toEqual({})
    expect(nodes).toEqual(canonical([img(A, 'ホーム', 'ホームの画面')]))
    const md = roundTrips([img(A, 'x', 'a "quoted" \\ caption')])
    expect(md).toBe(`![x](attachment:${A} "a \\"quoted\\" \\\\ caption")`)
  })

  test('a caption is one line: spaces are folded, the ends trimmed, and it is cut at 500 characters (reported)', () => {
    expect(read(`![](attachment:${A} "  二  行\n目  ")`).nodes).toEqual(canonical([img(A, null, '二 行 目')]))
    const long = read(`![](attachment:${A} "${'字'.repeat(MAX_CAPTION + 5)}")`)
    expect([...String(long.nodes[0]!.attrs!.caption)].length).toBe(MAX_CAPTION)
    expect(long.counts).toEqual({ image_caption_truncated: 1 })
    expect(read(`![](attachment:${A} "   ")`).nodes).toEqual(canonical([img(A, null)]))
  })

  test('the rules: one line, up to 500 characters, or null', () => {
    expect(checkAttribute('image', 'caption', null)).toBeNull()
    expect(checkAttribute('image', 'caption', '説明')).toBeNull()
    expect(checkAttribute('image', 'caption', 'a\nb')?.reason).toBe('bad_attribute')
    expect(checkAttribute('image', 'caption', '')?.reason).toBe('bad_attribute')
    expect(checkAttribute('image', 'caption', ' x')?.reason).toBe('bad_attribute')
    expect(checkAttribute('image', 'caption', '字'.repeat(MAX_CAPTION + 1))?.reason).toBe('bad_attribute')
    expect(checkAttribute('image', 'caption', 3)?.reason).toBe('bad_attribute')
    expect(cleanNodeAttrs('image', { attachment: A, caption: '  a\n b ' }).caption).toBe('a b')
  })
})

describe('galleries', () => {
  test('images alone in one paragraph: the first line sets the columns (the spec example, 6 icons in 2 rows of 3)', () => {
    const line = (from: number) =>
      ids
        .slice(from, from + 3)
        .map((id, i) => `![i${from + i}](attachment:${id})`)
        .join(' ')
    const md = `${line(0)}\n${line(3)}`
    const { nodes, counts } = read(md)
    expect(counts).toEqual({})
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ type: 'gallery', attrs: { columns: 3 } })
    expect(nodes[0]!.content).toHaveLength(6)
    expect(serializeMarkdown(nodes)).toBe(md)
  })

  test('one image per line stays separate images; an image next to text stays text (reported)', () => {
    expect(read(`![a](attachment:${A})\n![b](attachment:${B})`).nodes).toEqual(canonical([img(A, 'a'), img(B, 'b')]))
    const mixed = read(`文 ![a](attachment:${A}) ![b](attachment:${B})`)
    expect(mixed.nodes[0]!.type).toBe('paragraph')
    expect(mixed.counts).toEqual({ inline_attachment_image_as_text: 2 })
  })

  test('more than 6 on the first line becomes 6 columns; more than 24 images are split into galleries of 24 (reported)', () => {
    const seven = read(
      ids
        .slice(0, 7)
        .map((id) => `![](attachment:${id})`)
        .join(' '),
    )
    expect(seven.nodes[0]).toMatchObject({ type: 'gallery', attrs: { columns: 6 } })
    expect(seven.counts).toEqual({ gallery_reflowed: 1 })
    const many = read(
      ids
        .slice(0, 26)
        .map((id) => `![](attachment:${id})`)
        .join(' '),
    )
    expect(many.nodes.map((n) => n.type)).toEqual(['gallery', 'gallery'])
    expect(many.nodes[0]!.content).toHaveLength(MAX_GALLERY_IMAGES)
    expect(many.counts).toEqual({ gallery_reflowed: 1 })
    // 25 枚なら、後ろの1枚はふつうの画像。
    const twentyFive = read(
      ids
        .slice(0, 25)
        .map((id) => `![](attachment:${id})`)
        .join(' '),
    )
    expect(twentyFive.nodes.map((n) => n.type)).toEqual(['gallery', 'image'])
  })

  test('auto columns: 2 to 6 images in one row, 7 or more in rows of 4; reading back gives the number', () => {
    const auto = (n: number): DocNode => ({
      type: 'gallery',
      attrs: { columns: null },
      content: ids.slice(0, n).map((id) => img(id)),
    })
    expect(serializeMarkdown([auto(5)]).split('\n')).toHaveLength(1)
    expect(
      serializeMarkdown([auto(9)])
        .split('\n')
        .map((l) => l.split('![').length - 1),
    ).toEqual([4, 4, 1])
    roundTrips([auto(9)])
    roundTrips([{ type: 'gallery', attrs: { columns: 5 }, content: ids.slice(0, 3).map((id) => img(id)) }])
  })

  test('empty and one-image galleries are valid (two people deleting at once); written as nothing and as one image', () => {
    const empty: DocNode = { type: 'gallery', attrs: { columns: null } }
    const one: DocNode = { type: 'gallery', attrs: { columns: 3 }, content: [img(A, 'a')] }
    expect(validateNodes([empty, one])).toEqual([])
    expect(read(serializeMarkdown([para(t('前')), empty, one])).nodes).toEqual(canonical([para(t('前')), img(A, 'a')]))
    expect(normalizeForMarkdown([empty, one])).toEqual(canonical([img(A, 'a')]))
  })

  test('the rules: columns 2 to 6 or null; only images inside; up to 24 images in a whole-content check', () => {
    expect(checkAttribute('gallery', 'columns', null)).toBeNull()
    expect(checkAttribute('gallery', 'columns', 4)).toBeNull()
    for (const bad of [1, 7, 2.5, '3']) expect(checkAttribute('gallery', 'columns', bad)?.reason).toBe('bad_attribute')
    expect(validateNodes([{ type: 'gallery', attrs: { columns: null }, content: [para(t('x'))] }])[0]?.reason).toBe(
      'schema',
    )
    const tooMany: DocNode = { type: 'gallery', attrs: { columns: 4 }, content: ids.slice(0, 25).map((id) => img(id)) }
    expect(validateNodes([tooMany])[0]?.reason).toBe('bad_attribute')
    expect(cleanNodeAttrs('gallery', { columns: 9 }).columns).toBeNull()
    expect(cleanNodeAttrs('gallery', { columns: '3' }).columns).toBe(3)
  })

  test('a caption on an image inside a gallery round-trips', () => {
    roundTrips([{ type: 'gallery', attrs: { columns: 2 }, content: [img(A, 'a', '左'), img(B, 'b', '右 "引用"')] }])
  })
})

describe('images in table cells', () => {
  test('an attachment image in a cell is an image; text around it becomes paragraphs; no note', () => {
    const md = `| 画面 | 説明 |\n| --- | --- |\n| ![ホーム](attachment:${A}) | 最初に開く画面 |\n| 前 ![a](attachment:${B} "図 \\| 1") 後 | x |`
    const { nodes, counts } = read(md)
    expect(counts).toEqual({})
    const rows = nodes[0]!.content!
    expect(stripIds(rows[1]!.content![0]!.content!)).toEqual(stripIds(canonical([img(A, 'ホーム')])))
    expect(stripIds(rows[2]!.content![0]!.content!)).toEqual(
      stripIds(canonical([para(t('前 ')), img(B, 'a', '図 | 1'), para(t(' 後'))])),
    )
  })

  test('paragraphs and images in a cell round-trip (joined by <br><br>)', () => {
    const cell = (type: string, ...content: DocNode[]): DocNode => ({ type, content })
    const table: DocNode = {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', para(t('画像'))), cell('tableHeader', img(A, 'h', 'c|d'))] },
        {
          type: 'tableRow',
          content: [cell('tableCell', img(A, 'a'), img(B, 'b')), cell('tableCell', para(t('上')), img(B), para())],
        },
      ],
    }
    expect(validateNodes([table])).toEqual([])
    const md = roundTrips([table])
    expect(md).toContain(`![a](attachment:${A})<br><br>![b](attachment:${B})`)
  })

  test('a cell still refuses lists and quotes', () => {
    const bad: DocNode = {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'bulletList', content: [] }] }] }],
    }
    expect(validateNodes([bad]).length).toBeGreaterThan(0)
  })
})

describe('documents from versions 1 and 2 fit version 3 unchanged (S7)', () => {
  test('quotes, images, tables and chips read the same', () => {
    const old = [
      { type: 'blockquote', content: [para(t('引用'))] },
      img(A, '図'),
      {
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(t('a'))] }] }],
      },
      para(t('a '), { type: 'mention', attrs: { person: 'u_1' } }, { type: 'date', attrs: { date: '2026-11-27' } }),
    ]
    expect(validateNodes(old)).toEqual([])
    expect(canonical(old).map((n) => n.type)).toEqual(['blockquote', 'image', 'table', 'paragraph'])
  })
})

describe('the request that started this (S3): one Markdown with all four parts makes the parts with no notes', () => {
  test('callout, 6 icons in a row, a table with an image, captions', () => {
    const icons = ids
      .slice(0, 6)
      .map((id, i) => `![icon${i}](attachment:${id} "アイコン${i}")`)
      .join(' ')
    const md = `> [!NOTE]\n> 画面の一覧です。\n\n${icons}\n\n| 画面 | 説明 |\n|---|---|\n| ![ホーム](attachment:${A}) | 最初に開く画面 |`
    const r = readMarkdown(md)
    expect(r.problems).toEqual([])
    expect(r.losses).toEqual([])
    expect(r.nodes.map((n) => n.type)).toEqual(['callout', 'gallery', 'table'])
    expect(r.nodes[1]!.attrs?.columns).toBe(6)
  })
})

describe(`random documents with the new parts ${Number(process.env.FUZZ_N ?? 600)} times`, () => {
  test('write, read back: the same; no notes on our own writing; the second write is stable', {
    timeout: 120_000,
  }, () => {
    const n = Number(process.env.FUZZ_N ?? 600)
    const failed: { seed: number; why: string; md: string }[] = []
    for (let seed = 1; seed <= n; seed++) {
      const r = rng(seed * 2654435761)
      const doc = canonical(
        Array.from({ length: 1 + Math.floor(r() * 5) }, () =>
          dropKnownLosses(randomBlock(r, 0, { edgeBreaks: true, rich: true })),
        ),
      )
      const fail = (why: string, md: string) => failed.push({ seed, why, md: md.slice(0, 300) })
      if (validateNodes(doc).length) {
        fail(`invalid ${JSON.stringify(validateNodes(doc)[0])}`, '')
        continue
      }
      const md = serializeMarkdown(canonical(stripIds(doc)))
      const back = read(md)
      if (JSON.stringify(back.nodes) !== JSON.stringify(normalizeForMarkdown(doc))) fail('not the same', md)
      if (Object.keys(back.counts).length) fail(`notes ${JSON.stringify(back.counts)}`, md)
      for (const b of doc) if (markdownLosses(b).length) fail(`losses ${markdownLosses(b)}`, md)
      const md2 = serializeMarkdown(back.nodes)
      if (serializeMarkdown(parseMarkdown(md2)) !== md2) fail('third write differs', md2)
    }
    expect(failed.slice(0, 3)).toEqual([])
  })
})

// 既知の不具合（TE-1 の Markdown。main dc56f9cd でも、ファイル無しで出る）。乗数 2654435761・rich のファズの seed 679・519。
// 直すまで skip で形を残す（別のチケット。679 は文字が消えるので先に）。直したら skip を外す。
describe('known Markdown issues (TE-1, separate ticket)', () => {
  test.skip('seed 679: a task item whose line ends with a hard break and continues with `:-` keeps its text (now read as a table; the text is lost)', () => {
    const md = '- [ ] <em>。</em>`"<😀`\\\n  :-'
    const back = parseMarkdown(md)
    expect(JSON.stringify(back)).not.toContain('"table"')
    expect(JSON.stringify(back)).toContain('。')
  })

  test.skip('seed 519: a table cell inside a callout writes spaces the same way on every write (`&#x20;` and plain spaces drift)', () => {
    const md =
      '<br>\n\n> [!TIP]\n> | [<em>-->a\\@b.co</em>](mailto:a@b.co)<br><br>&#x20;<strong>  <del>\\<br><br/><br/></del></strong>`-<b>`>a | 「重要」日本語\\\\<br/>日本語🇯🇵&[\\*&#9;😀~~いう🇯🇵a\\@b.co~~](#見出し)<br><br>***b:***`😀、`)。a\\@b.co"\\~[&#x20;&#x20;](https://example.com/a) |\n> | --- | --- |\n> | 2)!\\`\\`<br><br>![\\`](attachment:7c9e6679-7425-40de-944b-e07fc1f90ae7)<br><br>![\\</b>](attachment:7c9e6679-7425-40de-944b-e07fc1f90ae7 "表 \\| 縦線") | ![](attachment:0123456789abcdef0123456789abcdef "&amp;amp; と &amp;#x20;")<br><br>2)`` >*2)"` ``a\\@b.co&!\\] |\n> | **www\\.e.com（括弧）<br/>\\<br>\\<!--**>😀\\*\\*<br><br>![日本語](attachment:7c9e6679-7425-40de-944b-e07fc1f90ae7) | ![、](attachment:7c9e6679-7425-40de-944b-e07fc1f90ae7)<br><br>**🇯🇵😀<br/>**[~~>a!~~](https://example.com/a)&#9;**「重要」**<br><br>![](attachment:0f8fad5b-d9cb-469f-a165-70867728950e) |\n>\n> ```\n> -->\n> 、\n> \'\n> ```\n\n| \\[*\\*\\\\*[**👍🏽**](http://e.com/a\\|b)<br><br>*b:\\<!--（括弧）*;b:\\|b:\\<2)日本語😀)(**-->-->日本語** |\n| --- |\n| [**🇯🇵**](<https://e.com/(p)>)**https\\://e.com**\\\\👍🏽<br/>`いう_*`<br><br>~~\\`\\`  www\\.e.com~~ |\n\n![](attachment:0f8fad5b-d9cb-469f-a165-70867728950e)'
    const md2 = serializeMarkdown(parseMarkdown(md))
    expect(serializeMarkdown(parseMarkdown(md2))).toBe(md2)
  })
})
