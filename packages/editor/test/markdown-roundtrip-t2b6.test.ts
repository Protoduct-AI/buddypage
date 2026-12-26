// T2b-6（SPEC v08 3章、v07 5.5 の L7、2d 章の B7）: 文書の Markdown の往復と、使えない書き方の知らせ。
// 判定: でたらめな本文 3,000 通りで、読んで書き戻しても `\` と空の段落が出ない。2回めからは一字も変わらない。
// FUZZ_N=10000 bun test test/markdown-roundtrip-t2b6.test.ts — でたらめな文書を増やす（既定 3,000）
import { describe, expect, test } from 'bun:test'
import {
  READ_NOTES,
  markdownLosses,
  normalizeForMarkdown,
  parseMarkdown,
  type ReadNote,
  type ReadNoteCounts,
  serializeMarkdown,
} from '../src/markdown'
import { canonical, stripIds } from '../src/model'
import { markdownReadLosses, readMarkdown } from '../src/read'
import type { DocNode } from '../src/types'
import { dropKnownLosses, randomBlock, rng } from './helpers/random-doc'

const t = (text: string): DocNode => ({ type: 'text', text })
const br: DocNode = { type: 'hardBreak' }
const para = (...content: DocNode[]): DocNode =>
  content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
const item = (...content: DocNode[]): DocNode => ({ type: 'listItem', content })
const bullets = (...items: DocNode[]): DocNode => ({ type: 'bulletList', content: items })
const quote = (...content: DocNode[]): DocNode => ({ type: 'blockquote', content })

function read(md: string): { nodes: DocNode[]; counts: ReadNoteCounts } {
  const counts: ReadNoteCounts = {}
  const notes: ReadNote[] = []
  return { nodes: parseMarkdown(md, notes, counts), counts }
}

/** 段落の数（空の段落が増えていないかを見る）。 */
function paragraphs(nodes: DocNode[]): number {
  let n = 0
  const walk = (x: DocNode) => {
    if (x.type === 'paragraph') n++
    for (const c of x.content ?? []) walk(c)
  }
  for (const x of nodes) walk(x)
  return n
}

/** 文字の中の `\`（元の文書に無いのに増えたもの）。 */
function backslashes(nodes: DocNode[]): number {
  let n = 0
  const walk = (x: DocNode) => {
    if (typeof x.text === 'string') n += (x.text.match(/\\/g) ?? []).length
    for (const c of x.content ?? []) walk(c)
  }
  for (const x of nodes) walk(x)
  return n
}

describe('段落の終わりの改行（L7）', () => {
  const cases: [string, DocNode[], string][] = [
    ['上の階、改行2つ', [para(t('文'), br, br)], '文<br><br>'],
    ['上の階、改行1つ', [para(t('文'), br)], '文<br>'],
    ['リストの中、改行2つ', [bullets(item(para(t('文'), br, br)))], '- 文<br><br>'],
    ['リストの中、改行3つ', [bullets(item(para(t('文'), br, br, br)))], '- 文<br><br><br>'],
    ['引用の中、改行2つ', [quote(para(t('文'), br, br))], '> 文<br><br>'],
    [
      '入れ子のリストの中',
      [bullets(item(para(t('外')), bullets(item(para(t('中'), br, br)))))],
      '- 外\n  - 中<br><br>',
    ],
    ['リストの中、続いた改行の後に文字', [bullets(item(para(t('a'), br, br, t('b'))))], '- a\\\n  <br>b'],
    ['リストの中、改行2つ、2つめの段落', [bullets(item(para(t('a'), br, br), para(t('b'))))], '- a<br><br>\n\n  b'],
  ]
  for (const [name, doc, md] of cases) {
    test(`${name}: ${JSON.stringify(md)} と書き、そのまま戻る（\`\\\` も空の段落も出ない）`, () => {
      const written = serializeMarkdown(doc)
      expect(written).toBe(md)
      const back = read(written)
      expect(back.nodes).toEqual(normalizeForMarkdown(doc))
      expect(back.counts).toEqual({})
      expect(serializeMarkdown(back.nodes)).toBe(md)
      for (const b of doc) expect(markdownLosses(b)).toEqual([])
    })
  }

  test('改行として受けるのは、属性の無い `<br>`・`<br/>`（大文字も）だけ。属性つきやほかのタグは文字のまま（仕様設計の条件）', () => {
    for (const md of ['a<br>b', 'a<BR/>b', 'a<br />b', '- a<Br><br>']) {
      const back = read(md)
      expect([md, back.counts]).toEqual([md, {}])
      expect(JSON.stringify(back.nodes)).toContain('hardBreak')
    }
    for (const md of ['a<br onload="x()">b', 'a<br class=x>', '<br onload=x>', '- a<br data-x="1"><br>', 'a<brx>b']) {
      const back = read(md)
      expect([md, back.counts.html_as_text ?? 0]).toEqual([md, 1])
      const text = JSON.stringify(back.nodes)
      expect(text).toContain(md.includes('brx') ? '<brx>' : '<br ')
    }
  })

  test('前の書き方（`文\\` の次の行が `<br>` だけ）で書かれた Markdown も、2回めの書き出しで新しい形になり、その後は変わらない', () => {
    // 前の版が書いた物を、エージェントが持っていて送り直すことがある。読み手の振る舞い（`\` が残る）は CommonMark の
    // 読み手の違いなので変えないが、書き出しは1回で落ち着く。
    const old = '- 文\\\n  <br>'
    const once = serializeMarkdown(parseMarkdown(old))
    expect(serializeMarkdown(parseMarkdown(once))).toBe(once)
  })
})

describe(`でたらめな文書 ${Number(process.env.FUZZ_N ?? 3000)} 通り（段落の頭と終わりの改行を含む）`, () => {
  const n = Number(process.env.FUZZ_N ?? 3000)
  test('書いて読むと同じに戻る。`\\` と空の段落が増えない。2回めからは一字も変わらない。自分の書いた物に知らせが出ない', () => {
    const failed: { seed: number; why: string; md: string }[] = []
    let withEdgeBreaks = 0
    let respelled = 0
    for (let seed = 1; seed <= n; seed++) {
      const r = rng(seed * 2246822519)
      const doc = canonical(
        Array.from({ length: 1 + Math.floor(r() * 6) }, () => dropKnownLosses(randomBlock(r, 0, { edgeBreaks: true }))),
      )
      const md = serializeMarkdown(canonical(stripIds(doc)))
      if (/<br>(?:\n|$)/.test(md)) withEdgeBreaks++
      const back = read(md)
      const want = normalizeForMarkdown(doc)
      const fail = (why: string) => failed.push({ seed, why, md: md.slice(0, 240) })
      if (JSON.stringify(back.nodes) !== JSON.stringify(want)) fail('not the same')
      if (paragraphs(back.nodes) !== paragraphs(want)) fail('paragraph count')
      if (backslashes(back.nodes) !== backslashes(want)) fail('backslash')
      if (Object.keys(back.counts).length) fail(`notes ${JSON.stringify(back.counts)}`)
      for (const b of doc) if (markdownLosses(b).length) fail(`losses ${markdownLosses(b)}`)
      // 1回めの書き出しは、元の節から（斜体の端の空白などは、書くときに外へ出す）。2回めからは一字も変わらない。
      const md2 = serializeMarkdown(back.nodes)
      if (md2 !== md) respelled++
      const md3 = serializeMarkdown(parseMarkdown(md2))
      if (md3 !== md2) fail('third write differs')
      if (serializeMarkdown(parseMarkdown(md3)) !== md3) fail('fourth write differs')
    }
    const why: Record<string, number> = {}
    for (const f of failed) why[f.why] = (why[f.why] ?? 0) + 1
    console.log(
      `T2b-6 でたらめ ${n} 通り: 失敗 ${failed.length}（${JSON.stringify(why)}）、改行が終わりにある ${withEdgeBreaks}、1回めと2回めで字の書き方だけ違う ${respelled}`,
    )
    expect(failed.slice(0, 5)).toEqual([])
    // 段落の終わりの改行が、十分に入っている（でたらめが、この形を作っている）。
    expect(withEdgeBreaks).toBeGreaterThan(n * 0.3)
  }, 120_000)
})

describe('使えない書き方は、断らずに種類と数を知らせる（B7）', () => {
  const cases: [string, string, Partial<Record<ReadNote, number>>][] = [
    ['脚注（参照と説明）', '本文[^1]と[^note]。\n\n[^1]: 出典の説明\n[^note]: もう1つ', { footnote_as_text: 4 }],
    ['リストと表の中の脚注', '- 項目[^1]\n\n| a[^2] |\n| --- |\n| b |', { footnote_as_text: 2 }],
    ['逃がした脚注とコードの中は数えない', '\\[^1\\] と `[^2]`', {}],
    [
      '折りたたみ',
      '<details>\n<summary>開く</summary>\n\n中身\n\n</details>\n\n<details><summary>2</summary>x</details>',
      { details_as_text: 2 },
    ],
    ['ほかの HTML', 'a <u>下線</u> と <sup>2</sup>', { html_as_text: 4 }],
    ['書式として読むタグは知らせない', 'a <b>太</b> <em>斜</em> <code>x</code><br>b', {}],
    // TE-1 から、5種の印は囲みになる（知らせなし）。5種のほかの印だけ、ふつうの引用として知らせる。
    ['コールアウト（5種は囲み）', '> [!NOTE]\n> 注意\n\n> [!warning]\n> 警告', {}],
    ['コールアウト（5種のほか）', '> [!FOO]\n> 何か\n\n> [!Abstract]\n> 要約', { callout_as_quote: 2 }],
    ['前付け', '---\ntitle: 計画\ntags: [a]\n---\n\n本文', { front_matter_as_text: 1 }],
    ['区切り線で始まる文書は前付けではない', '---\n\n## 見出し\n\n---', {}],
    ['数式の塊', '$$\nx^2\n$$', { math_as_text: 1 }],
    ['目次の印', '[TOC]\n\n[[_TOC_]]', { table_of_contents_as_text: 2 }],
    ['HTML のコメント', '<!-- メモ -->\n\na <!-- 中 --> b', { html_comment_removed: 2 }],
    ['ID の印と空のコメントは数えない', '<!-- b:abc_1 -->\n- a\n\n<!-- -->\n\n- b', {}],
    [
      '使われていないリンクの定義',
      '[a]: https://a.example\n[b]: https://b.example\n\n[x][a] と [A]',
      { link_definition_removed: 1 },
    ],
    [
      '決まりに合わない言語の名前',
      '```{r}\nx\n```\n\n```js title=a\ny\n```\n\n```ts\nz\n```',
      { code_language_removed: 2 },
    ],
    [
      '外の画像と、文の中の添付の画像',
      '![図](https://e.com/a.png) と ![b](attachment:0f8fad5b-d9cb-469f-a165-70867728950e) の文',
      { outside_image_as_link: 1, inline_attachment_image_as_text: 1 },
    ],
    [
      // TE-1 から、添付の画像の題はキャプションになる（知らせなし）。500 字を越える分は切って知らせる。
      '添付の画像の題はキャプション',
      '![図](attachment:0f8fad5b-d9cb-469f-a165-70867728950e "題")',
      {},
    ],
    [
      '長すぎるキャプション',
      `![図](attachment:0f8fad5b-d9cb-469f-a165-70867728950e "${'字'.repeat(501)}")`,
      { image_caption_truncated: 1 },
    ],
  ]
  for (const [name, md, want] of cases) {
    test(`${name}`, () => {
      expect(read(md).counts).toEqual(want)
      const ordered = READ_NOTES.filter((k) => want[k]).map((kind) => ({ kind, count: want[kind] ?? 0 }))
      expect(markdownReadLosses(md)).toEqual(ordered)
      // 断らない（決まりの中身は変えない）。
      expect(readMarkdown(md).problems).toEqual([])
    })
  }

  test('脚注の説明は、リンクの定義として読まない（前は、本文の `[^1]` が説明の文を URL とするリンクになって断られた）', () => {
    const r = readMarkdown('本文[^1]です。\n\n[^1]: 出典の説明')
    expect(r.problems).toEqual([])
    expect(serializeMarkdown(r.nodes.map((n) => stripIds([n])[0]!))).toBe('本文\\[^1\\]です。\n\n\\[^1\\]: 出典の説明')
    expect(r.losses).toEqual([{ kind: 'footnote_as_text', count: 2 }])
  })

  test('知らせた中身を、読んで書いて読んでも、もう知らせは出ない（文字として残った物は、逃がして書く）', () => {
    for (const [, md] of cases) {
      const again = serializeMarkdown(parseMarkdown(md))
      expect([md, read(again).counts]).toEqual([md, {}])
    }
  })

  test('段落の頭の `$$` を、自分で書くときは逃がす（自分の書いた物で math_as_text を出さない）', () => {
    const md = serializeMarkdown([para(t('$$ 100'))])
    expect(md).toBe('\\$$ 100')
    const back = read(md)
    expect(back.counts).toEqual({})
    expect(back.nodes).toEqual(normalizeForMarkdown([para(t('$$ 100'))]))
  })
})
