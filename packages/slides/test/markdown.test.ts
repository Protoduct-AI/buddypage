// Markdown と欄の行き来（TL-1 の判定: Markdown → 欄 → Markdown が同じに戻る。使えない部品を断り、何が使えるかを返す）。
import { describe, expect, test } from 'bun:test'
import { markdownLosses, normalizeForMarkdown } from '@app/editor'
import * as Y from 'yjs'
import { ALLOWED_PARTS } from '../src/slot'
import type { SlotKind } from '../src/layouts'
import { readSlotMarkdown, writeSlotMarkdown } from '../src/markdown'
import { addSlide, readSlotNodes, setSlotNodes } from '../src/yjs'
import { randomSlot, rng } from './helpers/nodes'

const SAME: Record<SlotKind, string[]> = {
  line: [
    '',
    'Q3 の振り返り',
    '2026年11月 定例',
    'Revenue grew 24% YoY',
    '1\\. はじめに',
    '\\# 見出しに見える題',
    '\\*強調ではない\\*',
  ],
  text: [
    '',
    '今期の要点は3つ。',
    '- 売上は **24%** 増えた\n- 新しい *導入の流れ* を出した\n- 解約は `0.8%`',
    '1. 調べる\n2. 決める\n   - 案A\n   - 案B\n3. 作る',
    '段落の1つめ。\n\n段落の2つめ、[資料](https://example.com/report) つき。',
    '行の中の改行\\\nここから2行め',
    '- 外の項目\n  - 中の項目\n  - 中の項目2\n- 外の項目2',
    '- 箇条書き\n\n<!-- -->\n\n1. 番号つき',
    'English and 日本語 mixed, with **bold *and italic***.',
    // 表とグラフ（TQ-10）。
    '| 項目 | 前期 | 今期 |\n| --- | --- | --- |\n| 売上 | 100 | 124 |\n| 解約 | 1.2% | 0.8% |',
    '```chart\ntype: bar\nmonth,Web\nJan,120\nFeb,90\n```',
    '要点\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```chart\ntype: pie\nx,v\nA,1\n```',
  ],
  image: [
    '',
    '![グラフ](attachment:0123456789abcdef0123456789abcdef)',
    '![](attachment:0123456789abcdef0123456789abcdef)',
  ],
  notes: [
    '',
    'ここで数字を見せてから、理由を話す。',
    '- **最初**に結論\n- *次に*理由\n  - 1つめ\n- [資料](https://example.com/report)',
    '1. あいさつ\n2. 質問を受ける',
  ],
}

/** Yjs の欄（文書のタブ）を通して書いて読む。 */
function throughTab(kind: SlotKind, nodes: ReturnType<typeof readSlotMarkdown>['nodes']) {
  const doc = new Y.Doc()
  const slot = kind === 'line' ? 'title' : kind === 'image' ? 'image' : kind === 'notes' ? 'notes' : 'body'
  const id = addSlide(doc, { layout: kind === 'image' ? 'image_left' : 'content' })
  setSlotNodes(doc, id, slot, nodes)
  return readSlotNodes(doc, id, slot)
}

describe('Markdown → 欄 → Markdown', () => {
  for (const kind of ['line', 'text', 'image', 'notes'] as const) {
    test(`${kind}: 手で書いた Markdown が、欄（Yjs のタブ）を通っても同じ Markdown に戻る`, () => {
      for (const md of SAME[kind]) {
        const read = readSlotMarkdown(kind, md, 'stored')
        expect([md, read.problems]).toEqual([md, []])
        expect([md, writeSlotMarkdown(read.nodes)]).toEqual([md, md])
        expect([md, writeSlotMarkdown(throughTab(kind, read.nodes))]).toEqual([md, md])
      }
    })
  }

  const n = Number(process.env.FUZZ_N ?? 600)
  for (const kind of ['line', 'text', 'image', 'notes'] as const) {
    test(`${kind}: でたらめな欄の中身 ${n} 通り: 欄 → Markdown → 欄で中身が同じに戻り、Markdown は1回読んだ後は（Yjs のタブを通しても）同じに戻る（文書が「失う」と言うものを除く）`, () => {
      const r = rng(kind.length * 7919 + 1)
      let lossy = 0
      let respelled = 0
      for (let i = 0; i < n; i++) {
        const nodes = randomSlot(r, kind)
        const md = writeSlotMarkdown(nodes)
        const read = readSlotMarkdown(kind, md, 'stored')
        expect([i, md, read.problems]).toEqual([i, md, []])
        const md2 = writeSlotMarkdown(read.nodes)
        // 1回読んだ Markdown は、読んで書くと同じ（失うものがあっても）。
        const again = readSlotMarkdown(kind, md2, 'stored')
        expect([i, again.problems]).toEqual([i, []])
        expect([i, writeSlotMarkdown(again.nodes)]).toEqual([i, md2])
        expect([i, writeSlotMarkdown(throughTab(kind, again.nodes))]).toEqual([i, md2])
        if (nodes.some((b) => markdownLosses(b).length)) {
          // 文書の Markdown が「失う」と知らせる形（T2b-6 の後は、欄の部品の中には無い）。
          lossy++
          continue
        }
        expect([i, md, normalizeForMarkdown(read.nodes)]).toEqual([i, md, normalizeForMarkdown(nodes)])
        // 中身は同じでも、最初の Markdown と字が違うことがある（斜体の端の空白を外へ出したとき、など。報告の4章）。
        if (md2 !== md) respelled++
      }
      if (lossy || respelled)
        console.log(
          `${kind}: 失うと知らせた中身 ${lossy} / ${n}、中身は同じで最初の Markdown の字が違った ${respelled} / ${n}`,
        )
      // 段落の終わりの改行2つ（TL-1 の報告の4章）は、T2b-6 で失わなくなった。欄の部品の中では、失うものは無い。
      expect(lossy).toBe(0)
      expect(respelled).toBeLessThanOrEqual(Math.ceil(n * 0.02))
    })
  }
})

describe('使えない部品を断り、何が使えるかを返す', () => {
  const refuse: [SlotKind, string, RegExp][] = [
    ['text', '# 見出し', /heading is not allowed/],
    ['text', '| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |', /at most 5 columns/],
    ['text', `| a |\n|---|\n${'| 1 |\n'.repeat(8)}`, /at most 8 rows/],
    ['text', '```js\nx()\n```', /must be a ```chart block/],
    ['text', '```\nx()\n```', /must be a ```chart block/],
    ['text', '```chart\nx,v\nA,1\n```\n\n```chart\nx,v\nB,2\n```', /at most 1 chart/],
    ['notes', '![図](attachment:0123456789abcdef0123456789abcdef)', /image is not allowed/],
    ['notes', '| a | b |\n|---|---|\n| 1 | 2 |', /table is not allowed/],
    ['notes', '```chart\nx,v\nA,1\n```', /code block is not allowed/],
    ['notes', '`コード`', /inline code is not allowed/],
    ['notes', '1行め\\\n2行め', /line break is not allowed/],
    ['notes', '# 見出し', /heading is not allowed/],
    ['notes', 'あ'.repeat(5001), /the limit is 5000/],
    ['text', '> 引用', /quote is not allowed/],
    ['text', '- [ ] やること', /checklist is not allowed/],
    ['text', '前\n\n---\n\n後', /divider is not allowed/],
    ['text', '~~消した~~', /strikethrough is not allowed/],
    ['text', '![図](attachment:0123456789abcdef0123456789abcdef)', /image is not allowed/],
    ['text', '- 1段\n  - 2段\n    - 3段', /nest at most 2 levels/],
    ['line', '**太字の題**', /bold is not allowed/],
    ['line', '[リンク](https://example.com)', /link is not allowed/],
    ['line', '1行め\n2行め', /line break is not allowed/],
    ['line', '1つめ\n\n2つめ', /one paragraph/],
    ['line', '# 題', /heading is not allowed/],
    ['line', '- 題', /bullet list is not allowed/],
    ['image', 'ただの文', /paragraph is not allowed/],
    [
      'image',
      '![a](attachment:0123456789abcdef0123456789abcdef)\n\n![b](attachment:0123456789abcdef0123456789abcdef)',
      /one image/,
    ],
  ]
  for (const [kind, md, why] of refuse) {
    test(`${kind}: ${JSON.stringify(md).slice(0, 40)} を断る`, () => {
      const read = readSlotMarkdown(kind, md, 'stored')
      expect(read.problems.length).toBeGreaterThan(0)
      expect(read.problems.map((p) => p.detail).join(' | ')).toMatch(why)
      expect(read.allowed).toBe(ALLOWED_PARTS[kind])
    })
  }

  test('危ないリンクは、文書と同じ決まりで断る（欄の狭めより先）', () => {
    const read = readSlotMarkdown('text', '[x](javascript:alert(1))', 'stored')
    expect(read.problems.some((p) => p.reason === 'unsafe_url')).toBe(true)
    expect(read.allowed).toBe(ALLOWED_PARTS.text)
  })

  test('エージェントの書き込み（既定の now）は、本文の表とグラフを TQ-11 まで断り、使える部品の説明にも出さない', () => {
    for (const md of ['| a | b |\n|---|---|\n| 1 | 2 |', '```chart\nQ1,10\n```']) {
      const read = readSlotMarkdown('text', md)
      expect(read.problems.map((p) => p.reason)).toContain('not_allowed')
      expect(read.allowed).not.toContain('table')
      expect(read.allowed).not.toContain('chart')
      expect(readSlotMarkdown('text', md, 'stored').problems).toEqual([])
    }
    // ノート・ほかの欄は、持ち方の決まりと同じ。
    expect(readSlotMarkdown('notes', '- a\n- b').problems).toEqual([])
    expect(readSlotMarkdown('notes', '- a').allowed).toBe(ALLOWED_PARTS.notes)
  })

  test('字数の上限（5,000）を越える欄を断る', () => {
    expect(readSlotMarkdown('text', 'あ'.repeat(5000)).problems).toEqual([])
    const over = readSlotMarkdown('text', 'あ'.repeat(5001))
    expect(over.problems.map((p) => p.reason)).toEqual(['too_long'])
  })

  test('使える部品の説明は、種類ごとに1文で、Markdown の書き方を含む', () => {
    expect(ALLOWED_PARTS.text).toContain('**bold**')
    expect(ALLOWED_PARTS.image).toContain('attachment:ID')
    expect(ALLOWED_PARTS.line).toContain('plain text')
  })
})

describe('image titles in slots (review TE-1 ⑤: as before version 3, the title is left out and reported)', () => {
  test('an attachment image with a title is written without a caption, with image_title_removed', () => {
    const id = 'ab'.repeat(16)
    for (const kind of ['image'] as SlotKind[]) {
      const read = readSlotMarkdown(kind, `![図](attachment:${id} "説明")`)
      expect(read.problems).toEqual([])
      expect(read.notes).toContain('image_title_removed')
      const image = JSON.stringify(read.nodes)
      expect(image).toContain(id)
      expect(image).not.toContain('caption')
    }
    // 長すぎる題も、切った知らせではなく、落とした知らせだけ。
    const long = readSlotMarkdown('image', `![図](attachment:${id} "${'あ'.repeat(600)}")`)
    expect(long.problems).toEqual([])
    expect(long.notes).toEqual(['image_title_removed'])
    // 題の無い画像には、知らせを出さない。
    expect(readSlotMarkdown('image', `![図](attachment:${id})`).notes).toEqual([])
  })
})
