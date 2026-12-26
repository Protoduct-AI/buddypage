// 中身を文書の決まりで確かめる。サーバーでも動く（DOM を使わない）。部屋は、人とエージェントが書いたものに使う
// （T2a-2）。画面のエディターのスキーマは、打っている間に同じ決まりを守る。
//
// ProseMirror のスキーマは、知らない節と書式の種類、入れ子の誤りを断る。その上で、ここではスキーマが「何でも」通す
// 属性の値を確かめる: リンクの URL と class、見出しの段、リストの番号、セルの結合、コードの言語、ID の形、
// 知らない属性。さらに入れ子の深さの上限（深い入れ子で、文書をたどる処理のスタックを使い切らせない）。
import type * as Y from 'yjs'
import { checkAttribute, checkMark } from './check'
import { isBlockId } from './ids'
import { pmSchema } from './model'
import { MAX_GALLERY_IMAGES } from './rules'
import type { DocNode } from './types'
import { docModel } from './yjs'

export type ProblemReason = 'schema' | 'unsafe_url' | 'bad_attribute' | 'bad_id' | 'too_deep'

export interface Problem {
  reason: ProblemReason
  /** 記録と API の答え用の短い説明。中身の全文は入れない。 */
  detail: string
  /** 確かめた並びから、問題のある節までの子の番号の道。 */
  path: number[]
}

/** 許す入れ子の深さ（ブロックの中のブロック。例: リストの中のリスト）。 */
export const MAX_DEPTH = 32

/** 節（いちばん上の階のブロック、またはどの節でも）を決まりで確かめる。問題が無ければ空。 */
export function validateNodes(nodes: DocNode[]): Problem[] {
  const problems: Problem[] = []
  const add = (reason: ProblemReason, detail: string, path: number[]) => {
    if (problems.length < 50) problems.push({ reason, detail: detail.slice(0, 200), path })
  }
  const walk = (n: DocNode, path: number[], depth: number): boolean => {
    if (depth > MAX_DEPTH) {
      add('too_deep', `nesting deeper than ${MAX_DEPTH}`, path)
      return false
    }
    if (typeof n !== 'object' || n === null || typeof n.type !== 'string') {
      add('schema', 'not a node', path)
      return false
    }
    checkAttrs(n, path, add)
    for (const m of n.marks ?? []) checkMarkNode(m, path, add)
    let ok = true
    ;(n.content ?? []).forEach((c, i) => {
      if (ok) ok = walk(c, [...path, i], depth + 1)
    })
    return ok
  }
  let deepOk = true
  nodes.forEach((n, i) => {
    if (deepOk) deepOk = walk(n, [i], 1)
  })
  if (!deepOk) return problems
  // 形: 知らない種類、入れ子の誤り、一緒に使えない書式。
  try {
    if (nodes.length) pmSchema().nodeFromJSON({ type: 'doc', content: nodes }).check()
  } catch (err) {
    add('schema', String(err instanceof Error ? err.message : err), [])
  }
  return problems
}

type Add = (reason: ProblemReason, detail: string, path: number[]) => void

function checkAttrs(n: DocNode, path: number[], add: Add): void {
  const a = n.attrs ?? {}
  // 属性1つずつの確かめは check.ts（部屋の更新の検査と同じ関数）。知らない種類の節は、下のスキーマの確かめが断る。
  if (pmSchema().nodes[n.type]) {
    for (const [k, v] of Object.entries(a)) {
      const p = checkAttribute(n.type, k, v)
      if (p) add(p.reason, p.detail, path)
    }
    // 無いと困る属性（属性1つずつの確かめでは見えない）。
    if (n.type === 'heading' && !('level' in a)) add('bad_attribute', 'heading level must be 1 to 6', path)
    if (n.type === 'image' && !('attachment' in a))
      add('bad_attribute', 'image must point at an attachment of the document', path)
    if (n.type === 'file' && !('attachment' in a))
      add('bad_attribute', 'file must point at an attachment of the document', path)
    if (n.type === 'mention' && !('person' in a)) add('bad_attribute', 'mention must point at a person id', path)
    if (n.type === 'date' && !('date' in a)) add('bad_attribute', 'date must be a calendar day YYYY-MM-DD', path)
    // 並びの画像の数（TE-1）。部屋の項目ごとの検査は数を見ない（同時の編集で越えうるため）。中身まるごとの確かめだけ。
    if (n.type === 'gallery' && (n.content ?? []).length > MAX_GALLERY_IMAGES)
      add('bad_attribute', `a gallery holds up to ${MAX_GALLERY_IMAGES} images`, path)
  } else if ('id' in a && a.id !== null && !isBlockId(a.id)) {
    add('bad_id', `${n.type}: id has a bad shape`, path)
  }
  if (n.type === 'text') {
    if (typeof n.text !== 'string' || n.text === '') add('schema', 'text must not be empty', path)
  }
}

function checkMarkNode(m: { type: string; attrs?: Record<string, unknown> }, path: number[], add: Add): void {
  // 知らない種類の書式は、下のスキーマの確かめが断る。
  if (!pmSchema().marks[m.type]) return
  const p = checkMark(m.type, m.attrs)
  if (p) add(p.reason, p.detail, path)
}

/** Yjs の中のタブの本文を1つ確かめる（例: 更新を当てた写し）。 */
export function validateBody(root: Y.XmlFragment): Problem[] {
  const nodes: DocNode[] = []
  for (const child of root.toArray()) {
    if (!(child as { nodeName?: string }).nodeName) {
      return [{ reason: 'schema', detail: 'text directly in the body', path: [] }]
    }
    try {
      nodes.push(docModel.toNode(child as Y.XmlElement))
    } catch {
      // とても深い入れ子を読むと、スタックが足りなくなる。
      return [{ reason: 'too_deep', detail: 'content too deeply nested to read', path: [] }]
    }
  }
  return validateNodes(nodes)
}
