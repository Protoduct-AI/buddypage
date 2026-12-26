// Markdown で書けない書式と、その扱い（T2a-1）。決まりごとに1つのテスト、最後に種つきのでたらめな往復。
// FUZZ_N=2000 bun test test/markdown-policy.test.ts   — でたらめな文書を増やす（既定 300）
// FUZZ_SEED=17 bun test test/markdown-policy.test.ts  — 1つの種だけを回して、中身を出す
import { describe, expect, test } from 'bun:test'
import { markdownLosses, normalizeForMarkdown, parseMarkdown, serializeMarkdown } from '../src/markdown'
import { canonical, stripIds } from '../src/model'
import type { DocMark, DocNode } from '../src/types'
import { validateNodes } from '../src/validate'
import { dropKnownLosses, randomBlock, rng } from './helpers/random-doc'

const t = (text: string, ...marks: DocMark[]): DocNode =>
  marks.length ? { type: 'text', text, marks } : { type: 'text', text }
const br: DocNode = { type: 'hardBreak' }
const para = (...content: DocNode[]): DocNode =>
  content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
const B: DocMark = { type: 'bold' }
const I: DocMark = { type: 'italic' }
const S: DocMark = { type: 'strike' }
const C: DocMark = { type: 'code' }
const L = (href: string, title?: string): DocMark => ({ type: 'link', attrs: { href, ...(title ? { title } : {}) } })
const cell = (type: 'tableCell' | 'tableHeader', ...content: DocNode[]): DocNode => ({
  type,
  content: content.length ? content : [para()],
})
const table = (...rows: DocNode[][]): DocNode => ({
  type: 'table',
  content: rows.map((r) => ({ type: 'tableRow', content: r })),
})
const item = (...content: DocNode[]): DocNode => ({ type: 'listItem', content })

/** Writes and reads back; returns the Markdown and whether it came back as Markdown can best give it. */
function roundTrip(nodes: DocNode[]): { md: string; same: boolean; back: DocNode[]; want: DocNode[] } {
  const want = normalizeForMarkdown(nodes)
  const md = serializeMarkdown(canonical(stripIds(nodes)))
  const back = parseMarkdown(md)
  return { md, same: JSON.stringify(back) === JSON.stringify(want), back, want }
}

describe('rules for what Markdown cannot say', () => {
  test('hard break: `\\` + newline inside a paragraph; `<br>` at the end of a block and in headings', () => {
    const doc = [
      para(t('一行目'), br, t('二行目')),
      para(t('末尾で改行'), br),
      { type: 'heading', attrs: { level: 2 }, content: [t('見出し'), br, t('二行目')] },
    ]
    const r = roundTrip(doc)
    expect(r.md).toBe('一行目\\\n二行目\n\n末尾で改行<br>\n\n## 見出し<br>二行目')
    expect(r.same).toBe(true)
  })

  test('empty paragraph, heading and list item: `<br>` as their only content', () => {
    const doc = [
      para(t('前')),
      para(),
      { type: 'heading', attrs: { level: 3 } },
      { type: 'bulletList', content: [item(para()), item(para(t('次')))] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [para()] }] },
    ]
    const r = roundTrip(doc)
    expect(r.md).toBe('前\n\n<br>\n\n### <br>\n\n- <br>\n- 次\n\n<!-- -->\n\n- [ ] <br>')
    expect(r.same).toBe(true)
  })

  test('table cell with several paragraphs and line breaks: `<br><br>` between paragraphs, `<br/>` for a break', () => {
    const doc = [
      table(
        [cell('tableHeader', para(t('項目'))), cell('tableHeader', para(t('メモ')))],
        [
          cell('tableCell', para(t('交通費'))),
          cell('tableCell', para(t('一つめ')), para(t('二つめ'), br, t('改行')), para()),
        ],
      ),
    ]
    const r = roundTrip(doc)
    expect(r.md).toBe('| 項目 | メモ |\n| --- | --- |\n| 交通費 | 一つめ<br><br>二つめ<br/>改行<br><br> |')
    expect(r.same).toBe(true)
    // 改行で終わる段落と、続いた改行は、段落の区切りと混ざらない。
    const breaks = [table([cell('tableHeader', para(t('a'), br), para(t('b'), br, br, t('c')))])]
    expect(serializeMarkdown(canonical(breaks))).toBe('| a<br/><br><br>b<br/><br/>c |\n| --- |')
    expect(roundTrip(breaks).same).toBe(true)
    // エージェントがセルに書いた `<br>` 1つは改行、`<br><br>` は段落の区切り。
    expect(
      parseMarkdown('| a<br>b<br><br>c |\n| --- |')[0]!.content![0]!.content![0]!.content!.map(
        (p) => p.content?.length,
      ),
    ).toEqual([3, 1])
  })

  test('a cell holds paragraphs only (lists, code, quotes cannot go in a cell; the rules refuse them)', () => {
    const bad = table([cell('tableHeader', { type: 'bulletList', content: [item(para(t('x')))] })])
    expect(validateNodes([bad]).map((p) => p.reason)).toEqual(['schema'])
    // Markdown では、セルの中のリストに見える文字は、ただの文字。
    const read = parseMarkdown('| a |\n| --- |\n| - x |')
    expect(read[0]!.content![1]!.content![0]!.content).toEqual(
      [para(t('- x'))].map((p) => ({ ...p, attrs: { id: null } })),
    )
  })

  test('bold / italic / strike that delimiters cannot express exactly are written as <strong> / <em> / <del>', () => {
    // 太字が「ab」、斜体が「bc」: `**a*b***c*` は違う読まれ方をする。
    const doc = [para(t('a', B), t('b', B, I), t('c', I)), para(t('x', S), t('y', S, B), t('z'))]
    const r = roundTrip(doc)
    expect(r.md.split('\n\n')[0]).toBe('<strong>a<em>b</em></strong><em>c</em>')
    expect(r.same).toBe(true)
    // 記号で表せるときは、記号を使う。
    expect(serializeMarkdown(canonical([para(t('太字', B), t('と'), t('斜体', I))]))).toBe('**太字**と*斜体*')
    // タグを書式として読むのは、この名前だけ。ほかのタグは文字のまま。
    expect(parseMarkdown('<b>b</b><i>i</i><s>s</s><u>u</u>')[0]!.content).toEqual([
      t('b', B),
      t('i', I),
      t('s', S),
      t('<u>u</u>'),
    ])
  })

  test('bold on spaces at the edge of a run moves outside (Markdown cannot open on a space); nothing else changes', () => {
    const r = roundTrip([para(t('a'), t(' 太字 ', B), t('b'))])
    expect(r.md).toBe('a **太字** b')
    expect(r.back[0]!.content).toEqual([t('a '), t('太字', B), t(' b')])
    expect(r.same).toBe(true)
    expect(markdownLosses({ type: 'paragraph', content: [t('a'), t(' 太字 ', B)] })).toEqual([])
  })

  test('text that looks like Markdown comes back as the same text', () => {
    const tricky = [
      '1. 番号ではない',
      '2) これも',
      '# 見出しではない',
      '- 箇条書きではない',
      '+ これも',
      '> 引用ではない',
      '=== 下線ではない',
      '---',
      '    字下げ（コードではない）',
      '*星* _下線_ `逆引用` [角](括弧) <b>タグ</b> ~消し~ | 縦棒 \\ 逆斜線 &amp; 文字参照',
      'https://example.com と www.example.com と a@example.com は、ただの文字',
      '末尾の空白   ',
      '\tタブで始まる',
      '<!-- b:aaaaaaaaaa -->',
      '![画像ではない](https://example.com/x.png)',
    ]
    for (const text of tricky) {
      const r = roundTrip([para(t(text))])
      expect({ text, md: r.md, back: r.back[0]?.content }).toEqual({ text, md: r.md, back: [t(text)] })
    }
    // 見出しとセルでも。
    for (const text of ['# 中', '見出し #', '  前後の空白  ', 'a | b']) {
      expect(roundTrip([{ type: 'heading', attrs: { level: 2 }, content: [t(text)] }]).same).toBe(true)
      expect(roundTrip([table([cell('tableHeader', para(t(text)))])]).same).toBe(true)
    }
  })

  test('links: URLs with spaces or brackets, titles, links in cells; code with backticks; code blocks with fences inside', () => {
    const doc = [
      para(t('空白', L('https://example.com/a b(c)')), t(' と '), t('題つき', L('https://example.com', '題 "引用"'))),
      para(t('a`b', C), t(' '), t('`', C), t(' '), t(' 前後 ', C)),
      table([cell('tableHeader', para(t('a|b', C))), cell('tableHeader', para(t('縦', L('https://e.com/a|b'))))]),
      { type: 'codeBlock', attrs: { language: 'md' }, content: [t('```\nフェンス\n```\n~~~')] },
      { type: 'codeBlock', attrs: { language: null } },
    ]
    const r = roundTrip(doc)
    expect(r.same).toBe(true)
    expect(r.md).toContain('[空白](<https://example.com/a b(c)>)')
    expect(r.md).toContain('````md\n```\nフェンス\n```\n~~~\n````')
  })

  test('two lists in a row stay two lists (an empty HTML comment between them)', () => {
    const doc = [
      { type: 'bulletList', content: [item(para(t('a')))] },
      { type: 'bulletList', content: [item(para(t('b')))] },
      { type: 'orderedList', attrs: { start: 3 }, content: [item(para(t('c')))] },
    ]
    const r = roundTrip(doc)
    expect(r.md).toBe('- a\n\n<!-- -->\n\n- b\n\n<!-- -->\n\n3. c')
    expect(r.same).toBe(true)
  })

  test('lossy, and reported by markdownLosses: header layout, merged cells, widths, mixed alignment', () => {
    const noHeader = table([cell('tableCell', para(t('a')))], [cell('tableCell', para(t('b')))])
    expect(markdownLosses(noHeader)).toEqual(['table_header_layout'])
    // 1行目が見出しの行になる。
    expect(roundTrip([noHeader]).back[0]!.content![0]!.content![0]!.type).toBe('tableHeader')
    const merged = table(
      [{ type: 'tableHeader', attrs: { colspan: 2 }, content: [para(t('結合'))] }],
      [cell('tableCell', para(t('a'))), cell('tableCell', para(t('b')))],
    )
    expect(markdownLosses(merged)).toEqual(['table_merged_cells'])
    expect(serializeMarkdown([merged])).toBe('| 結合 |  |\n| --- | --- |\n| a | b |')
    const widths = table([{ type: 'tableHeader', attrs: { colwidth: [120] }, content: [para(t('幅'))] }])
    expect(markdownLosses(widths)).toEqual(['table_column_width'])
    const aligns = table(
      [{ type: 'tableHeader', attrs: { align: 'right' }, content: [para(t('h'))] }],
      [{ type: 'tableCell', attrs: { align: 'left' }, content: [para(t('c'))] }],
    )
    expect(markdownLosses(aligns)).toEqual(['table_cell_align'])
    // 列ごとの寄せ方は1つ残る。
    const sameAlign = table(
      [{ type: 'tableHeader', attrs: { align: 'center' }, content: [para(t('h'))] }],
      [{ type: 'tableCell', attrs: { align: 'center' }, content: [para(t('c'))] }],
    )
    expect(markdownLosses(sameAlign)).toEqual([])
    expect(serializeMarkdown([sameAlign])).toBe('| h |\n| :---: |\n| c |')
  })

  test('lossy, and reported: code language with odd characters, breaks in inline code or in text, lone hard break, tabs in nested code blocks', () => {
    expect(markdownLosses({ type: 'codeBlock', attrs: { language: 'js onload=x' }, content: [t('x')] })).toEqual([
      'code_language',
    ])
    expect(markdownLosses(para(t('a\nb', C)))).toEqual(['line_break_in_inline_code'])
    expect(markdownLosses(para(t('a\nb')))).toEqual(['line_break_in_text'])
    expect(markdownLosses(para(br))).toEqual(['lone_hard_break'])
    const nestedCode = { type: 'bulletList', content: [item(para(t('a')), { type: 'codeBlock', content: [t('\tx')] })] }
    expect(markdownLosses(nestedCode)).toEqual(['tab_in_nested_code'])
    expect(markdownLosses({ type: 'codeBlock', content: [t('\tx')] })).toEqual([])
    expect(
      markdownLosses(
        table([cell('tableHeader', para(t('a')))], [cell('tableCell', para(t('b'))), cell('tableCell', para(t('c')))]),
      ),
    ).toEqual(['table_shape'])
    // 文字とインラインのコードのタブは残る（文字参照、<code>）。
    expect(roundTrip([{ type: 'bulletList', content: [item(para(t('\ta\t'), t('\tb', C)))] }]).same).toBe(true)
    // 文字の中の "\n" は改行として書く。
    expect(roundTrip([para(t('a\nb'))]).back[0]!.content).toEqual([t('a'), br, t('b')])
  })

  test('images: an attachment image is `![alt](attachment:ID)` and round-trips; outside URLs never become images', () => {
    const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const img = { type: 'image', attrs: { attachment: ID, alt: '構成図 [v2]' } }
    const r = roundTrip([para(t('前')), img, { type: 'bulletList', content: [item(para(t('項目')), img)] }])
    expect(r.md).toBe(`前\n\n![構成図 \\[v2\\]](attachment:${ID})\n\n- 項目\n\n  ![構成図 \\[v2\\]](attachment:${ID})`)
    expect(r.same).toBe(true)
    expect(roundTrip([{ type: 'image', attrs: { attachment: ID } }]).md).toBe(`![](attachment:${ID})`)
    // An outside URL image is a link on its alt text, not an image.
    expect(parseMarkdown('![追跡](https://tracker.example.com/p.png)')[0]!.content).toEqual(
      [t('追跡', L('https://tracker.example.com/p.png'))].map(withLinkDefaults),
    )
    // attachment: with a bad ID, or an attachment image inside a sentence: only the alt text stays.
    expect(parseMarkdown('![x](attachment:../../etc)')[0]!.type).toBe('paragraph')
    expect(parseMarkdown(`文の中の ![図](attachment:${ID}) です`)[0]!.content).toEqual([t('文の中の 図 です')])
    expect(markdownLosses(img)).toEqual([])
    // An upper-case ID is the same attachment (IDs are made in lower case).
    expect(parseMarkdown(`![図](attachment:${ID.toUpperCase()})`)[0]).toEqual({
      type: 'image',
      attrs: { id: null, attachment: ID, alt: '図', caption: null },
    })
  })

  test('reading only: images become links on their alt text; soft line breaks become hard breaks; comments vanish', () => {
    expect(parseMarkdown('![図の説明](https://example.com/a.png)')[0]!.content).toEqual(
      [t('図の説明', L('https://example.com/a.png'))].map(withLinkDefaults),
    )
    expect(parseMarkdown('![](https://example.com/a.png)')[0]!.content).toEqual(
      [t('https://example.com/a.png', L('https://example.com/a.png'))].map(withLinkDefaults),
    )
    expect(parseMarkdown('一行目\n二行目')[0]!.content).toEqual([t('一行目'), br, t('二行目')])
    expect(parseMarkdown('前 <!-- 注 --> 後\n\n<!-- 段落ごと -->')).toEqual([
      { type: 'paragraph', attrs: { id: null }, content: [t('前  後')] },
    ])
    // 6より深い見出しは文字。下線の形（setext）の見出しは見出し。
    expect(parseMarkdown('####### 七')[0]!.type).toBe('paragraph')
    expect(parseMarkdown('題\n===')[0]!.type).toBe('heading')
  })
})

function withLinkDefaults(n: DocNode): DocNode {
  return {
    ...n,
    marks: (n.marks ?? []).map((m) =>
      m.type === 'link'
        ? {
            type: 'link',
            attrs: {
              href: m.attrs!.href,
              target: '_blank',
              rel: 'noopener noreferrer nofollow ugc',
              class: null,
              title: null,
            },
          }
        : m,
    ),
  }
}

// ---- でたらめな往復 ----------------------------------------------------------------------------------------------

describe('random round trip', () => {
  const only = process.env.FUZZ_SEED ? [Number(process.env.FUZZ_SEED)] : null
  const n = Number(process.env.FUZZ_N ?? 300)
  test(`${only ? `seed ${only[0]}` : `${n} random documents`}: written and read back, they come back the same`, () => {
    const seeds = only ?? Array.from({ length: n }, (_, i) => i + 1)
    const failed: { seed: number; md: string }[] = []
    let blocks = 0
    for (const seed of seeds) {
      const r = rng(seed * 2654435761)
      const doc = canonical(Array.from({ length: 1 + Math.floor(r() * 6) }, () => dropKnownLosses(randomBlock(r, 0))))
      blocks += doc.length
      const res = roundTrip(doc)
      if (only) console.log(res.md, '\n', JSON.stringify(res.want), '\n', JSON.stringify(res.back))
      if (!res.same) failed.push({ seed, md: res.md.slice(0, 300) })
      // ブロックごとにも、失うものが無いと答える。
      for (const b of doc)
        if (markdownLosses(b).length)
          failed.push({ seed, md: `losses ${markdownLosses(b)}: ${serializeMarkdown([b]).slice(0, 200)}` })
    }
    expect(failed.slice(0, 5)).toEqual([])
    expect(blocks).toBeGreaterThan(seeds.length)
  })
})
