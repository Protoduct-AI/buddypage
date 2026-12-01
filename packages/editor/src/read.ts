// エージェントの Markdown を文書に入れる前の、ただ1つの入口（レビュー1回目の指摘: parse と検査の呼び忘れを防ぐ）。
// parseMarkdown は危ないリンクも書かれたまま返す。部屋とエンジン（T2a-3・T2a-4）は、parseMarkdown を直に使わず、
// これを使う。problems が空でなければ、文書に入れずに断る。
import {
  MarkdownError,
  type ParseOptions,
  parseMarkdown,
  READ_NOTES,
  type ReadNote,
  type ReadNoteCounts,
} from './markdown'
import { assignIds } from './model'
import type { DocNode } from './types'
import { type Problem, validateNodes } from './validate'

export interface MarkdownRead {
  /** 読んだブロック（ID は全部新しい。いちばん上の階の ID はエンジンが決め直す）。problems があるときも返す（理由を示すため）。 */
  nodes: DocNode[]
  /** 決まりに合わない所（危ないリンクなど）。空でなければ断る。 */
  problems: Problem[]
  /** 黙って形を変えたもの（外の URL の画像をリンクにした、HTML を文字にした、など）。エージェントに知らせる。 */
  notes: ReadNote[]
  /**
   * 知らせの種類と数（`notes` と同じ種類。並びは READ_NOTES の順で、いつも同じ）。道具の答えの `markdown_losses`
   * （SPEC v08 2d 章の B7）にそのまま入れる。
   */
  losses: ReadLoss[]
}

/** 読むときに黙って変えたもの・使えない書き方の、種類と数。 */
export interface ReadLoss {
  kind: ReadNote
  count: number
}

/** 種類ごとの数を、答えの形（READ_NOTES の順の配列）にする。 */
export function lossesOf(notes: ReadNote[], counts: ReadNoteCounts): ReadLoss[] {
  return READ_NOTES.filter((kind) => notes.includes(kind)).map((kind) => ({ kind, count: counts[kind] ?? 1 }))
}

/** いくつもの読みの知らせを、種類ごとに足し合わせる（doc_edit の操作がいくつもあるとき）。 */
export function mergeLosses(lists: ReadLoss[][]): ReadLoss[] {
  const out: ReadLoss[] = []
  for (const list of lists) {
    for (const l of list) {
      const seen = out.find((o) => o.kind === l.kind)
      if (seen) seen.count += l.count
      else out.push({ ...l })
    }
  }
  return out.sort((a, b) => READ_NOTES.indexOf(a.kind) - READ_NOTES.indexOf(b.kind))
}

export function readMarkdown(markdown: string, options?: ParseOptions): MarkdownRead {
  const notes: ReadNote[] = []
  const counts: ReadNoteCounts = {}
  let nodes: DocNode[]
  try {
    nodes = assignIds(parseMarkdown(markdown, notes, counts, options))
  } catch (err) {
    const detail = err instanceof MarkdownError ? err.message : String(err)
    return {
      nodes: [],
      problems: [{ reason: 'schema', detail: detail.slice(0, 200), path: [] }],
      notes,
      losses: lossesOf(notes, counts),
    }
  }
  return { nodes, problems: validateNodes(nodes), notes, losses: lossesOf(notes, counts) }
}

/**
 * 書く前の Markdown で、読むときに黙って変えるもの・使えない書き方の、種類と数（道具の答えの `markdown_losses`）。
 * 読めない Markdown は空（その断りは、書く口が返す）。
 */
export function markdownReadLosses(markdown: string): ReadLoss[] {
  const notes: ReadNote[] = []
  const counts: ReadNoteCounts = {}
  try {
    parseMarkdown(markdown, notes, counts)
  } catch {
    return []
  }
  return lossesOf(notes, counts)
}
