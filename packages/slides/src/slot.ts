// 欄の決まり: `@app/editor` の文書の決まりを、欄の種類ごとに狭めたもの（SPEC v07 5.2）。文書の決まりの中身は変えず、
// その上に「この欄では使わない」を足すだけ。だから、欄に入る中身は、いつも文書としても正しい。
//
//   line（題・副題）: 段落1つの、1行の文字だけ。書式・改行・リンクは無し。
//   text（本文）    : 段落、箇条書き・番号つき（入れ子は2段まで）。太字・斜体・コード・リンク、改行（Shift+Enter）。
//                     表（TQ-10。5列・8行まで。セルは段落だけ）と、グラフ（TQ-10。言語 `chart` のコードの塊。欄に1つまで）。
//                     見出し・ほかの言語のコードの塊・引用・チェックリスト・区切り線・取り消し線・画像は無し。
//   image（画像）   : 画像1つ（文書の画像と同じ: 添付の ID と代替の文字）。
//   notes（ノート） : 発表者ノート（TQ-10）。段落、箇条書き・番号つき（2段まで）。太字・斜体・リンク。表・画像・グラフ・
//                     コード・改行の節は無し。
//
// 表の大きさ・グラフの数・コードの塊の言語は、節1つずつでは見られない（2人が同時に行・列を足す）。中身まるごとの口
// （`checkSlotNodes`）と、部屋の当てた後の写しの数え（`slotShapeOver`）が見る。
//
// 2つの口がある:
//   - 節1つずつ（`slotAllowsChild`・`slotAllowsMark`）: 部屋が Yjs の更新の項目を1つずつ見るとき（TL-2）と、画面の
//     エディターを狭めるとき（TL-4）。並びと数（「段落は1つ」「画像は1つ」）は見ない。2人が同時に足すと、正しい人どうしの
//     編集でも崩れうるため（文書の check.ts と同じ考え）。
//   - 中身まるごと（`checkSlotNodes`）: エージェントの書き込み（TL-3）と、デッキの検査（check.ts）。数と字数も見る。
//     使えない部品を見つけたら、何が使えるか（`allowedParts`）を一緒に返す。

import { allowedChildren, type DocNode, markBase, type Problem, type ProblemReason, validateNodes } from '@app/editor'
import type { SlotKind } from './layouts'
import {
  MAX_CHARTS_PER_SLOT,
  MAX_LIST_LEVELS,
  MAX_NOTES_CHARS,
  MAX_SLOT_CHARS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
} from './limits'

const LISTS = new Set(['bulletList', 'orderedList'])

/** 欄の種類ごとの、親 → 置ける子（文書の決まりと重ねて使う）。親の `null` は欄の根。 */
const CHILDREN: Readonly<Record<SlotKind, Readonly<Record<string, readonly string[]>>>> = {
  line: { '': ['paragraph'], paragraph: ['text'] },
  text: {
    '': ['paragraph', 'bulletList', 'orderedList', 'table', 'codeBlock'],
    paragraph: ['text', 'hardBreak'],
    bulletList: ['listItem'],
    orderedList: ['listItem'],
    listItem: ['paragraph', 'bulletList', 'orderedList'],
    table: ['tableRow'],
    tableRow: ['tableCell', 'tableHeader'],
    tableCell: ['paragraph'],
    tableHeader: ['paragraph'],
    codeBlock: ['text'],
  },
  image: { '': ['image'] },
  notes: {
    '': ['paragraph', 'bulletList', 'orderedList'],
    paragraph: ['text'],
    bulletList: ['listItem'],
    orderedList: ['listItem'],
    listItem: ['paragraph', 'bulletList', 'orderedList'],
  },
}

/** 本文の欄のコードの塊が持てる言語（グラフだけ）。 */
export const CHART_LANGUAGE = 'chart'

/**
 * 欄で使えない属性（TE-1。SPEC_doc_rich_v01 S8: 文書に足した部品は、欄には入れない）。画像のキャプションは、欄の画像には
 * 付けない（値が null・無しなら通す）。決まりの版の門（スライドの版）を上げずに済むように、欄の中身を版 2 の形に保つ。
 */
export function slotAllowsAttribute(node: string, key: string, value: unknown): boolean {
  if (node === 'image' && key === 'caption') return value === null || value === undefined
  // コードの塊はグラフだけ（TQ-10）。属性を消す（null）のは、節1つずつでは通す（言語の無い塊は、中身まるごとの数えが断る）。
  if (node === 'codeBlock' && key === 'language')
    return value === null || value === undefined || value === CHART_LANGUAGE
  return true
}

/** 欄の種類ごとの、使える書式。 */
const MARKS: Readonly<Record<SlotKind, readonly string[]>> = {
  line: [],
  text: ['bold', 'italic', 'code', 'link'],
  image: [],
  notes: ['bold', 'italic', 'link'],
}

/**
 * 欄の中で、親の下にこの種類の節を置けるか（持ち方の決まり。部屋・エージェントの書き込み・デッキの検査が使う）。
 * `ancestors` は、欄の根から親までの節の種類（根の直下に置くなら空）。文書の決まり（`allowedChildren`）でも置けること。
 * 箇条書きの入れ子は `MAX_LIST_LEVELS` 段まで。
 */
export function slotAllowsStoredChild(kind: SlotKind, ancestors: readonly string[], child: string): boolean {
  const parent = ancestors.length ? ancestors[ancestors.length - 1]! : null
  if (!allowedChildren(parent)?.has(child)) return false
  if (!(CHILDREN[kind][parent ?? ''] ?? []).includes(child)) return false
  if (LISTS.has(child)) {
    let levels = 0
    for (const a of ancestors) if (LISTS.has(a)) levels++
    if (levels + 1 > MAX_LIST_LEVELS) return false
  }
  return true
}

/**
 * 画面のエディターでまだ作らせない部品（TQ-10 で持てるようにし、作る画面は TQ-12）。本文の欄の表とグラフ。画面の狭め
 * （`slotAllowsChild`）だけが外す。ほかの人・エージェントが書いた表とグラフは、そのまま見え、セルの中の文字は直せる。
 */
const EDITOR_LATER: Readonly<Partial<Record<SlotKind, ReadonlySet<string>>>> = {
  text: new Set(['table', 'codeBlock']),
}

/**
 * 画面のエディターの狭め（`narrow`）: 持ち方の決まり（`slotAllowsStoredChild`）から、まだ画面で作らせない部品を根の直下で
 * 外したもの。
 */
export function slotAllowsChild(kind: SlotKind, ancestors: readonly string[], child: string): boolean {
  if (ancestors.length === 0 && EDITOR_LATER[kind]?.has(child)) return false
  return slotAllowsStoredChild(kind, ancestors, child)
}

/** 欄の中で、この書式を使えるか（y-tiptap の「名前--ハッシュ」も読む）。 */
export function slotAllowsMark(kind: SlotKind, mark: string): boolean {
  return MARKS[kind].includes(markBase(mark))
}

/** 欄に置ける節の種類の全部（画面のエディターを狭めるとき用）。 */
export function slotNodeTypes(kind: SlotKind): string[] {
  const out = new Set<string>()
  for (const kids of Object.values(CHILDREN[kind])) for (const k of kids) out.add(k)
  return [...out]
}

/** 欄で使える書式の全部。 */
export function slotMarkTypes(kind: SlotKind): string[] {
  return [...MARKS[kind]]
}

/** 何が使えるか（エージェントへの答えに入れる。Markdown の言葉で）。 */
export const ALLOWED_PARTS: Readonly<Record<SlotKind, string>> = {
  line: 'one line of plain text (no Markdown formatting, no links, no line breaks)',
  text: `paragraphs, bullet lists and numbered lists (nested up to ${MAX_LIST_LEVELS} levels), **bold**, *italic*, \`code\`, [links](https://example.com), line breaks inside a paragraph, Markdown tables (up to ${MAX_TABLE_COLS} columns and ${MAX_TABLE_ROWS} rows including the header row; cells hold text only), and ${MAX_CHARTS_PER_SLOT} chart written as a \`\`\`chart code block`,
  image: 'one image written as ![alt text](attachment:ID), or nothing',
  notes: `speaker notes: paragraphs, bullet lists and numbered lists (nested up to ${MAX_LIST_LEVELS} levels), **bold**, *italic* and [links](https://example.com)`,
}

/**
 * 今、エージェントと画面が作れる部品（TQ-11・TQ-12 までは、本文の表とグラフを除く）。持ち方の決まり（`stored`）は部屋・
 * 版に戻す・デッキの検査が使う。エージェントの書き込み（`readSlotMarkdown`）は、TQ-11 で表とグラフを開けるまで `now`。
 */
export type SlotScope = 'now' | 'stored'

const ALLOWED_PARTS_NOW: Readonly<Record<SlotKind, string>> = {
  ...ALLOWED_PARTS,
  text: `paragraphs, bullet lists and numbered lists (nested up to ${MAX_LIST_LEVELS} levels), **bold**, *italic*, \`code\`, [links](https://example.com) and line breaks inside a paragraph`,
}

export function allowedParts(kind: SlotKind, scope: SlotScope = 'now'): string {
  return (scope === 'stored' ? ALLOWED_PARTS : ALLOWED_PARTS_NOW)[kind]
}

/** エージェントに見せる部品の名前。 */
const PART_NAME: Readonly<Record<string, string>> = {
  heading: 'heading',
  codeBlock: 'code block',
  blockquote: 'quote',
  table: 'table',
  tableRow: 'table',
  tableCell: 'table',
  tableHeader: 'table',
  taskList: 'checklist',
  taskItem: 'checklist',
  horizontalRule: 'divider',
  image: 'image',
  callout: 'callout',
  gallery: 'image row',
  hardBreak: 'line break',
  paragraph: 'paragraph',
  bulletList: 'bullet list',
  orderedList: 'numbered list',
  listItem: 'list item',
  text: 'text',
  bold: 'bold',
  italic: 'italic',
  strike: 'strikethrough',
  code: 'inline code',
  link: 'link',
}

export function partName(type: string): string {
  return PART_NAME[markBase(type)] ?? type.slice(0, 40)
}

export type SlotProblemReason = ProblemReason | 'not_allowed' | 'too_many' | 'too_long'

/** 欄の字数の上限（ノートは `MAX_NOTES_CHARS`）。 */
export function slotCharLimit(kind: SlotKind): number {
  return kind === 'notes' ? MAX_NOTES_CHARS : MAX_SLOT_CHARS
}

/** 表の列の数（行ごとの、セルの横の広がり `colspan` の和）のいちばん多いものと、行の数。 */
export function tableSize(table: DocNode): { rows: number; cols: number } {
  // ProseMirror の TableMap と同じ置き方: 上の行から下りてくる縦の広がり（rowspan）が占めるマスを飛ばして、左から置く。
  // 上限を越えたかを見るだけなので、マスは CAP までしか数えない（大きな広がりで重くならない）。
  const CAP = 64
  const rows = table.content ?? []
  const taken: Set<number>[] = []
  const at = (r: number) => {
    while (taken.length <= r) taken.push(new Set())
    return taken[r]!
  }
  const span = (cell: DocNode, key: 'colspan' | 'rowspan') => {
    const v = (cell.attrs as Record<string, unknown> | undefined)?.[key]
    return typeof v === 'number' && Number.isInteger(v) && v > 1 ? Math.min(v, CAP) : 1
  }
  let cols = 0
  let height = rows.length
  rows.forEach((row, r) => {
    let c = 0
    for (const cell of row.content ?? []) {
      while (c < CAP && at(r).has(c)) c++
      const w = span(cell, 'colspan')
      const h = span(cell, 'rowspan')
      for (let i = 0; i < h && r + i < CAP; i++) for (let j = 0; j < w && c + j < CAP; j++) at(r + i).add(c + j)
      c = Math.min(CAP, c + w)
      height = Math.max(height, Math.min(CAP, r + h))
    }
  })
  for (const row of taken) for (const c of row) cols = Math.max(cols, c + 1)
  return { rows: height, cols }
}

/**
 * 欄の中身の形の問題（表の大きさ、グラフの数、グラフでないコードの塊）。節1つずつの検査では見られない所。`checkSlotNodes`
 * と部屋（当てた後の写しで、増えたかを見る）が使う。
 */
export function slotShapeProblems(kind: SlotKind, nodes: readonly DocNode[]): SlotProblem[] {
  if (kind !== 'text' || !Array.isArray(nodes)) return []
  const out: SlotProblem[] = []
  let charts = 0
  nodes.forEach((n, i) => {
    if (n.type === 'table') {
      const { rows, cols } = tableSize(n)
      if (rows > MAX_TABLE_ROWS)
        out.push({
          reason: 'too_many',
          detail: `a table in a slide has at most ${MAX_TABLE_ROWS} rows (including the header row); this one has ${rows}`,
          path: [i],
        })
      if (cols > MAX_TABLE_COLS)
        out.push({
          reason: 'too_many',
          detail: `a table in a slide has at most ${MAX_TABLE_COLS} columns; this one has ${cols}`,
          path: [i],
        })
    } else if (n.type === 'codeBlock') {
      const lang = (n.attrs as { language?: unknown } | undefined)?.language
      if (lang !== CHART_LANGUAGE) {
        out.push({ reason: 'not_allowed', detail: 'a code block in a slide must be a ```chart block', path: [i] })
      } else if (++charts > MAX_CHARTS_PER_SLOT) {
        out.push({ reason: 'too_many', detail: `a slide body holds at most ${MAX_CHARTS_PER_SLOT} chart`, path: [i] })
      }
    }
  })
  return out
}

/** 形の問題の数（部屋が、当てる前と後で比べる。増えたら断る）。 */
export function slotShapeOver(kind: SlotKind, nodes: readonly DocNode[]): number {
  return slotShapeProblems(kind, nodes).length
}

export interface SlotProblem {
  reason: SlotProblemReason
  /** 記録と答え用の短い説明（英語。中身の全文は入れない）。 */
  detail: string
  /** 中身の並びから、問題のある節までの子の番号の道。 */
  path: number[]
}

/** 欄の字数（コードポイント。改行は1字）。 */
export function slotChars(nodes: readonly DocNode[]): number {
  let n = 0
  const walk = (node: DocNode) => {
    if (typeof node.text === 'string') {
      for (const _ of node.text) n++
    } else if (node.type === 'hardBreak') n++
    for (const c of node.content ?? []) walk(c)
  }
  for (const node of nodes) walk(node)
  return n
}

/**
 * 欄の中身まるごとを、欄の決まりで確かめる。問題が無ければ空。文書の決まり（`validateNodes`）を先に見て、その上に
 * 欄の狭め、数、字数を見る。`scope` が `now` なら、まだ作らせない部品（本文の表とグラフ）も断る（エージェントの書き込み）。
 */
export function checkSlotNodes(kind: SlotKind, nodes: readonly DocNode[], scope: SlotScope = 'stored'): SlotProblem[] {
  const allows = scope === 'stored' ? slotAllowsStoredChild : slotAllowsChild
  const out: SlotProblem[] = []
  const add = (reason: SlotProblemReason, detail: string, path: number[]) => {
    if (out.length < 50) out.push({ reason, detail: detail.slice(0, 200), path })
  }
  if (!Array.isArray(nodes)) return [{ reason: 'schema', detail: 'slot content must be a list of nodes', path: [] }]
  for (const p of validateNodes(nodes as DocNode[]) as Problem[]) add(p.reason, p.detail, p.path)
  if (out.length) return out
  const walk = (n: DocNode, ancestors: string[], path: number[]) => {
    if (!allows(kind, ancestors, n.type)) {
      const deep = LISTS.has(n.type) && ancestors.some((a) => LISTS.has(a))
      add(
        'not_allowed',
        deep
          ? `lists nest at most ${MAX_LIST_LEVELS} levels in a slide`
          : `${partName(n.type)} is not allowed in a ${kind} slot`,
        path,
      )
      return
    }
    for (const [key, value] of Object.entries(n.attrs ?? {})) {
      if (!slotAllowsAttribute(n.type, key, value))
        add(
          'not_allowed',
          n.type === 'codeBlock' && key === 'language'
            ? 'a code block in a slide must be a ```chart block'
            : `a ${key} on ${partName(n.type)} is not allowed in a ${kind} slot`,
          path,
        )
    }
    for (const m of n.marks ?? []) {
      if (!slotAllowsMark(kind, m.type))
        add('not_allowed', `${partName(m.type)} is not allowed in a ${kind} slot`, path)
    }
    // グラフの文（コードの塊の中）は行で書く。ほかの文字に生の改行は入れない。
    const inCode = ancestors[ancestors.length - 1] === 'codeBlock'
    if (!inCode && typeof n.text === 'string' && /[\r\n]/.test(n.text)) {
      add(
        'not_allowed',
        kind === 'line'
          ? 'a title is one line'
          : kind === 'notes'
            ? 'start a new paragraph instead of a newline in notes'
            : 'use a line break, not a newline in text',
        path,
      )
    }
    ;(n.content ?? []).forEach((c, i) => {
      walk(c, [...ancestors, n.type], [...path, i])
    })
  }
  nodes.forEach((n, i) => {
    walk(n, [], [i])
  })
  if (kind === 'line' && nodes.length > 1) add('too_many', 'a title is one line (one paragraph)', [1])
  if (kind === 'image' && nodes.length > 1) add('too_many', 'an image slot holds one image', [1])
  if (out.length === 0) for (const p of slotShapeProblems(kind, nodes)) add(p.reason, p.detail, p.path)
  const chars = slotChars(nodes)
  const limit = slotCharLimit(kind)
  if (chars > limit)
    add('too_long', `${kind === 'notes' ? 'notes have' : 'slot has'} ${chars} characters; the limit is ${limit}`, [])
  return out
}
