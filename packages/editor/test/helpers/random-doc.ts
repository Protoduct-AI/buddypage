// Markdown の往復の試しに使う、でたらめな文書（種つき。同じ種なら同じ文書）。
import { normalizeForMarkdown, parseMarkdown, serializeMarkdown } from '../../src/markdown'
import { canonical, stripIds } from '../../src/model'
import type { DocMark, DocNode } from '../../src/types'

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

/** Writes and reads back; whether it came back as Markdown can best give it. */
export function roundTrip(nodes: DocNode[]): { md: string; same: boolean; back: DocNode[]; want: DocNode[] } {
  const want = normalizeForMarkdown(nodes)
  const md = serializeMarkdown(canonical(stripIds(nodes)))
  const back = parseMarkdown(md)
  return { md, same: JSON.stringify(back) === JSON.stringify(want), back, want }
}

export function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

const PIECES = [
  'あ',
  'いう',
  '日本語',
  '「重要」',
  '（括弧）',
  '。',
  '、',
  'a',
  'B',
  'word',
  ' ',
  '  ',
  '\t',
  '1.',
  '2)',
  '#',
  '-',
  '+',
  '=',
  '>',
  '<',
  '*',
  '**',
  '_',
  '`',
  '``',
  '~',
  '~~',
  '[',
  ']',
  '(',
  ')',
  '|',
  '\\',
  '&',
  '&amp;',
  '&#65;',
  ';',
  ':',
  '//',
  'https://e.com',
  'www.e.com',
  'a@b.co',
  '!',
  '<b>',
  '</b>',
  '<br>',
  '<!--',
  '-->',
  'b:',
  '😀',
  '👍🏽',
  '🇯🇵',
  ' ',
  '"',
  "'",
]
const LINKS = [
  'https://example.com/a',
  'https://e.com/x y',
  'mailto:a@b.co',
  '#見出し',
  'https://e.com/(p)',
  'http://e.com/a|b',
]

/** でたらめの選び方。edgeBreaks: 段落の頭と終わりにも、改行を1〜3個続けて置く（T2b-6。v07 の L7 の形）。 */
export interface RandomOptions {
  edgeBreaks?: boolean
  /** チップ（T2b-7）も混ぜる（メンションと日付。前後の文字に `@` も置く）。 */
  chips?: boolean
  /** ファイルのブロック（TD-2）も混ぜる（名前は Markdown に見える字を含むもの、名前なしも）。 */
  files?: boolean
  /** 文書の表現（TE-1）も混ぜる: 囲み、画像の横並び、キャプション、表のセルの中の画像。既定は混ぜない（前の種を変えない）。 */
  rich?: boolean
}

const IMAGE_IDS = [
  '0f8fad5b-d9cb-469f-a165-70867728950e',
  '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  '0123456789abcdef0123456789abcdef',
]
const CAPTIONS = [
  'ホームの画面',
  'a "quoted" \\ caption',
  '表 | 縦線',
  '[!NOTE] 題',
  '*星* と _下線_',
  '&amp; と &#x20;',
]
const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution']

function randomImage(r: () => number): DocNode {
  const caption = r() < 0.5 ? null : CAPTIONS[Math.floor(r() * CAPTIONS.length)]!
  return {
    type: 'image',
    attrs: {
      attachment: IMAGE_IDS[Math.floor(r() * IMAGE_IDS.length)]!,
      alt: r() < 0.3 ? null : PIECES[Math.floor(r() * PIECES.length)]!,
      ...(caption === null ? {} : { caption }),
    },
  }
}

/** 文書の表現（TE-1）の部品を1つ。 */
function randomRich(r: () => number, depth: number, opts: RandomOptions): DocNode {
  const k = Math.floor(r() * 4)
  if (k === 0)
    return {
      type: 'callout',
      attrs: { kind: CALLOUT_KINDS[Math.floor(r() * CALLOUT_KINDS.length)]! },
      content: Array.from({ length: 1 + Math.floor(r() * 2) }, () => randomBlock(r, depth + 1, opts)),
    }
  if (k === 1) {
    const n = 2 + Math.floor(r() * 9)
    const columns = r() < 0.4 ? null : 2 + Math.floor(r() * 5)
    return { type: 'gallery', attrs: { columns }, content: Array.from({ length: n }, () => randomImage(r)) }
  }
  if (k === 2) return randomImage(r)
  const cols = 1 + Math.floor(r() * 3)
  return table(
    ...Array.from({ length: 1 + Math.floor(r() * 3) }, (_, ri) =>
      Array.from({ length: cols }, () => {
        const parts = Array.from({ length: 1 + Math.floor(r() * 3) }, () =>
          r() < 0.4 ? randomImage(r) : para(...randomInline(r, true, opts)),
        )
        return cell(ri === 0 ? 'tableHeader' : 'tableCell', ...parts)
      }),
    ),
  )
}

/** ファイルの表示名の見本（TD-2）。Markdown の記号・括弧・文字参照に見える字・長い名前・名前なし。 */
export const FILE_NAMES: (string | null)[] = [
  '報告書.pdf',
  null,
  'a [b] (c) *d* _e_ `f` ~g~ <h> | \\ !',
  '&amp; &#9; https://e.com/x www.e.com a@b.co',
  '# 見出し？',
  '1. 番号',
  '@[人](person:u_1)',
  'x'.repeat(200),
  '動画 2026-12-06.mp4',
]

const CHIPS: DocNode[] = [
  { type: 'mention', attrs: { person: 'u_1' } },
  { type: 'mention', attrs: { person: '0f8c2a6e-2b1e-4f4a-9d0e-3c2b1a0f9e8d' } },
  { type: 'date', attrs: { date: '2026-11-27' } },
  { type: 'date', attrs: { date: '2024-02-29' } },
]
const CHIP_NEIGHBOURS = ['@', '@@', 'a@', ' @', '[', '!', '\\', '(x)', ']']

function breaks(r: () => number): DocNode[] {
  return Array.from({ length: 1 + Math.floor(r() * 3) }, () => br)
}

function randomInline(r: () => number, allowBreak: boolean, opts: RandomOptions = {}): DocNode[] {
  const out: DocNode[] = []
  if (allowBreak && opts.edgeBreaks && r() < 0.15) out.push(...breaks(r))
  middle(r, allowBreak, out, opts)
  if (allowBreak && opts.edgeBreaks && r() < 0.35) out.push(...breaks(r))
  if (allowBreak && opts.edgeBreaks && r() < 0.1) {
    // 改行が続いた後に、また文字（`文\` の後の `<br>` で始まる行の形）。
    out.push(...breaks(r), br)
    middle(r, allowBreak, out, opts)
  }
  return out
}

function middle(r: () => number, allowBreak: boolean, out: DocNode[], opts: RandomOptions = {}): void {
  const n = 1 + Math.floor(r() * 6)
  for (let i = 0; i < n; i++) {
    if (allowBreak && i > 0 && i < n - 1 && r() < 0.12) {
      out.push(br)
      continue
    }
    if (opts.chips && r() < 0.2) {
      out.push(CHIPS[Math.floor(r() * CHIPS.length)]!)
      if (r() < 0.4) out.push(t(CHIP_NEIGHBOURS[Math.floor(r() * CHIP_NEIGHBOURS.length)]!))
      continue
    }
    let text = ''
    const len = 1 + Math.floor(r() * 4)
    for (let j = 0; j < len; j++) text += PIECES[Math.floor(r() * PIECES.length)]
    const marks: DocMark[] = []
    if (r() < 0.12) marks.push(C)
    else {
      if (r() < 0.3) marks.push(B)
      if (r() < 0.25) marks.push(I)
      if (r() < 0.15) marks.push(S)
      if (r() < 0.15) marks.push(L(LINKS[Math.floor(r() * LINKS.length)]!, r() < 0.2 ? 'タイトル' : undefined))
    }
    out.push(t(text, ...marks))
  }
}

export function randomBlock(r: () => number, depth: number, opts: RandomOptions = {}): DocNode {
  if (opts.rich && r() < 0.35) return randomRich(r, depth, opts)
  const k = Math.floor(r() * (depth > 2 ? 4 : 10))
  switch (k) {
    case 0:
    case 1:
      return para(...randomInline(r, true, opts))
    case 2:
      return { type: 'heading', attrs: { level: 1 + Math.floor(r() * 6) }, content: randomInline(r, true, opts) }
    case 3:
      return {
        type: 'codeBlock',
        attrs: { language: r() < 0.5 ? null : ['ts', 'c++', 'f#', 'shell'][Math.floor(r() * 4)] },
        content: [
          t(
            Array.from({ length: 1 + Math.floor(r() * 3) }, () => PIECES[Math.floor(r() * PIECES.length)]).join(
              r() < 0.5 ? '\n' : '',
            ),
          ),
        ],
      }
    case 4:
    case 5: {
      const type = ['bulletList', 'orderedList', 'taskList'][Math.floor(r() * 3)]!
      const items = Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
        const content: DocNode[] = [para(...randomInline(r, true, opts))]
        if (r() < 0.3) content.push(randomBlock(r, depth + 1, opts))
        return type === 'taskItem' || type === 'taskList'
          ? { type: 'taskItem', attrs: { checked: r() < 0.5 }, content }
          : item(...content)
      })
      return { type, ...(type === 'orderedList' ? { attrs: { start: Math.floor(r() * 12) } } : {}), content: items }
    }
    case 6:
      return {
        type: 'blockquote',
        content: Array.from({ length: 1 + Math.floor(r() * 2) }, () => randomBlock(r, depth + 1, opts)),
      }
    case 7: {
      const cols = 1 + Math.floor(r() * 3)
      const rows = 1 + Math.floor(r() * 3)
      return table(
        ...Array.from({ length: rows }, (_, ri) =>
          Array.from({ length: cols }, () => {
            const paras = Array.from({ length: 1 + Math.floor(r() * 2) }, () => para(...randomInline(r, true, opts)))
            return cell(ri === 0 ? 'tableHeader' : 'tableCell', ...paras)
          }),
        ),
      )
    }
    case 8:
      if (opts.files && r() < 0.5)
        return {
          type: 'file',
          attrs: {
            attachment: r() < 0.5 ? '0123456789abcdef0123456789abcdef' : '0f8fad5b-d9cb-469f-a165-70867728950e',
            name: FILE_NAMES[Math.floor(r() * FILE_NAMES.length)]!,
          },
        }
      return r() < 0.5
        ? { type: 'horizontalRule' }
        : {
            type: 'image',
            attrs: {
              attachment: '0f8fad5b-d9cb-469f-a165-70867728950e',
              alt: r() < 0.3 ? null : PIECES[Math.floor(r() * PIECES.length)]!,
            },
          }
    default:
      return para()
  }
}

/** Removes the cases the rules list as lossy, so the random round trip checks everything else. */
export function dropKnownLosses(n: DocNode, nested = false): DocNode {
  const inside = nested || ['listItem', 'taskItem', 'blockquote'].includes(n.type)
  const content = n.content?.map((c) => dropKnownLosses(c, inside))
  let out: DocNode = content ? { ...n, content } : { ...n }
  if (typeof out.text === 'string' && out.marks?.some((m) => m.type === 'code'))
    out = { ...out, text: out.text.replace(/\n/g, ' ') }
  if (out.type === 'codeBlock' && nested)
    out = { ...out, content: out.content?.map((c) => ({ ...c, text: c.text!.replace(/\t/g, ' ') })) }
  if (
    (out.type === 'paragraph' || out.type === 'heading') &&
    out.content?.length === 1 &&
    out.content[0]!.type === 'hardBreak'
  ) {
    out = { ...out, content: [t('x')] }
  }
  return out
}
