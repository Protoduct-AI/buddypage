// 欄の決まり: `@app/editor` の文書の決まりを、欄の種類ごとに狭めたもの（SPEC v07 5.2）。文書の決まりの中身は変えず、
// その上に「この欄では使わない」を足すだけ。だから、欄に入る中身は、いつも文書としても正しい。
//
//   line（題・副題）: 段落1つの、1行の文字だけ。書式・改行・リンクは無し。
//   text（本文）    : 段落、箇条書き・番号つき（入れ子は2段まで）。太字・斜体・コード・リンク、改行（Shift+Enter）。
//                     見出し・表・コードの塊・引用・チェックリスト・区切り線・取り消し線・画像は無し（最初の範囲）。
//   image（画像）   : 画像1つ（文書の画像と同じ: 添付の ID と代替の文字）。
//
// 2つの口がある:
//   - 節1つずつ（`slotAllowsChild`・`slotAllowsMark`）: 部屋が Yjs の更新の項目を1つずつ見るとき（TL-2）と、画面の
//     エディターを狭めるとき（TL-4）。並びと数（「段落は1つ」「画像は1つ」）は見ない。2人が同時に足すと、正しい人どうしの
//     編集でも崩れうるため（文書の check.ts と同じ考え）。
//   - 中身まるごと（`checkSlotNodes`）: エージェントの書き込み（TL-3）と、デッキの検査（check.ts）。数と字数も見る。
//     使えない部品を見つけたら、何が使えるか（`allowedParts`）を一緒に返す。

import { allowedChildren, type DocNode, markBase, type Problem, type ProblemReason, validateNodes } from '@app/editor'
import type { SlotKind } from './layouts'
import { MAX_LIST_LEVELS, MAX_SLOT_CHARS } from './limits'

const LISTS = new Set(['bulletList', 'orderedList'])

/** 欄の種類ごとの、親 → 置ける子（文書の決まりと重ねて使う）。親の `null` は欄の根。 */
const CHILDREN: Readonly<Record<SlotKind, Readonly<Record<string, readonly string[]>>>> = {
  line: { '': ['paragraph'], paragraph: ['text'] },
  text: {
    '': ['paragraph', 'bulletList', 'orderedList'],
    paragraph: ['text', 'hardBreak'],
    bulletList: ['listItem'],
    orderedList: ['listItem'],
    listItem: ['paragraph', 'bulletList', 'orderedList'],
  },
  image: { '': ['image'] },
}

/** 欄の種類ごとの、使える書式。 */
const MARKS: Readonly<Record<SlotKind, readonly string[]>> = {
  line: [],
  text: ['bold', 'italic', 'code', 'link'],
  image: [],
}

/**
 * 欄の中で、親の下にこの種類の節を置けるか。`ancestors` は、欄の根から親までの節の種類（根の直下に置くなら空）。
 * 文書の決まり（`allowedChildren`）でも置けること。箇条書きの入れ子は `MAX_LIST_LEVELS` 段まで。
 */
export function slotAllowsChild(kind: SlotKind, ancestors: readonly string[], child: string): boolean {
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
  text: `paragraphs, bullet lists and numbered lists (nested up to ${MAX_LIST_LEVELS} levels), **bold**, *italic*, \`code\`, [links](https://example.com), and line breaks inside a paragraph`,
  image: 'one image written as ![alt text](attachment:ID), or nothing',
}

export function allowedParts(kind: SlotKind): string {
  return ALLOWED_PARTS[kind]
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
 * 欄の狭め、数、字数を見る。
 */
export function checkSlotNodes(kind: SlotKind, nodes: readonly DocNode[]): SlotProblem[] {
  const out: SlotProblem[] = []
  const add = (reason: SlotProblemReason, detail: string, path: number[]) => {
    if (out.length < 50) out.push({ reason, detail: detail.slice(0, 200), path })
  }
  if (!Array.isArray(nodes)) return [{ reason: 'schema', detail: 'slot content must be a list of nodes', path: [] }]
  for (const p of validateNodes(nodes as DocNode[]) as Problem[]) add(p.reason, p.detail, p.path)
  if (out.length) return out
  const walk = (n: DocNode, ancestors: string[], path: number[]) => {
    if (!slotAllowsChild(kind, ancestors, n.type)) {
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
    for (const m of n.marks ?? []) {
      if (!slotAllowsMark(kind, m.type))
        add('not_allowed', `${partName(m.type)} is not allowed in a ${kind} slot`, path)
    }
    if (typeof n.text === 'string' && /[\r\n]/.test(n.text)) {
      add('not_allowed', kind === 'line' ? 'a title is one line' : 'use a line break, not a newline in text', path)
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
  const chars = slotChars(nodes)
  if (chars > MAX_SLOT_CHARS) add('too_long', `slot has ${chars} characters; the limit is ${MAX_SLOT_CHARS}`, [])
  return out
}
