// Markdown と欄の行き来（SPEC v07 5.3: 文書の `doc_edit` と同じ変換を、欄の部品に狭めて使う）。
//
// 読む: `@app/editor` の `readMarkdown`（文書の Markdown のただ1つの入口。読みと検査）に通し、その上で欄の決まり
// （`checkSlotNodes`）を見る。使えない部品があれば、問題と「何が使えるか」を返す（呼ぶ側は書かずに断る）。
// 書く: `@app/editor` の `serializeMarkdown`（ID の印は書かない。欄は丸ごと読んで丸ごと書くため）。
// 欄の部品の中では、書いて読むと同じ中身に戻る（test/markdown.test.ts）。

import { type DocNode, type ReadNote, readMarkdown, serializeMarkdown } from '@app/editor'
import type { SlotKind } from './layouts'
import { allowedParts, checkSlotNodes, type SlotProblem, type SlotScope } from './slot'

export interface SlotRead {
  /** 読んだ中身（ID は新しい）。problems があるときも返す（理由を示すため）。 */
  nodes: DocNode[]
  /** 決まりに合わない所。空でなければ断る。 */
  problems: SlotProblem[]
  /** 黙って形を変えたもの（文書と同じ。外の URL の画像をリンクにした、など）。 */
  notes: ReadNote[]
  /** 何が使えるか（problems があるときに、エージェントに返す）。 */
  allowed: string
}

/**
 * Markdown → 欄の中身。`scope` の既定は `now`（エージェントの書き込み。本文の表とグラフは TQ-11 まで断る）。
 * 持ち方の決まりまで通すときは `stored`。
 */
export function readSlotMarkdown(kind: SlotKind, markdown: string, scope: SlotScope = 'now'): SlotRead {
  const allowed = allowedParts(kind, scope)
  if (typeof markdown !== 'string') {
    return {
      nodes: [],
      problems: [{ reason: 'schema', detail: 'markdown must be text', path: [] }],
      notes: [],
      allowed,
    }
  }
  const read = readMarkdown(markdown)
  // 欄の画像はキャプションを持たない（TE-1。slotAllowsAttribute）。題（`![代替](attachment:ID "題")`）を書かれても断らず、
  // 前（版 2）と同じく落として image_title_removed で知らせる（コードレビュー TE-1 の⑤）。
  if (dropCaptions(read.nodes)) {
    read.notes = read.notes.filter((n) => n !== 'image_caption_truncated')
    if (!read.notes.includes('image_title_removed')) read.notes.push('image_title_removed')
  }
  if (read.problems.length) {
    return { nodes: read.nodes, problems: read.problems.map((p) => ({ ...p })), notes: read.notes, allowed }
  }
  return { nodes: read.nodes, problems: checkSlotNodes(kind, read.nodes, scope), notes: read.notes, allowed }
}

/** 欄の中身 → Markdown（空の欄は空の文字）。 */
export function writeSlotMarkdown(nodes: readonly DocNode[]): string {
  return serializeMarkdown(nodes as DocNode[])
}

/** 画像のキャプションを外す（入れ子もたどる）。1つでも外せば true。 */
function dropCaptions(nodes: DocNode[]): boolean {
  let dropped = false
  for (const n of nodes) {
    if (n.type === 'image' && n.attrs && 'caption' in n.attrs) {
      if (n.attrs.caption !== null && n.attrs.caption !== undefined) dropped = true
      const { caption: _caption, ...rest } = n.attrs
      n.attrs = rest
    }
    if (n.content && dropCaptions(n.content)) dropped = true
  }
  return dropped
}
