// 公開リンクで返す、決まった要素だけの無害な木（T2a-2。SPEC v05 3章 T2a-2「公開リンクが返す中身」、6章）。
//
// 新しい形（エディター）も古い形（段1の素の文字）も、doc/read/tabs.ts で節の並びにしてから、ここを通す。
// 決め:
//   - 通すのは、決まりにある節の種類と書式だけ。知らない節は、子ごと落とす。知らない書式は落とす（文字は残す）。
//   - 属性は、描くのに要るものだけを、決まりの値の範囲で通す（見出しの段、番号の始まり、チェック、コードの言語、
//     セルの結合と寄せ、画像の添付の ID と代替の文字とキャプション、ファイルの添付の ID と表示名（TD-2）、日付のチップの日付、
//     囲みの種類、並びの列の数）。**ブロックの ID は出さない**（読む人に要らない）。
//     **メンションのチップは、人の ID も名前も出さない**（T2b-7）。
//   - リンクは `linkRenderAttrs`（`@app/editor`。部屋・公開リンク・画面が同じ関数で描く）の答えだけを持つ。
//     危ない URL は href が付かない（文字は残る）。外へのリンクには target と rel="noopener noreferrer …"。
//   - 入れ子は `MAX_DEPTH` まで（深い所は落とす）。文字の節は、空でない文字だけ。
//   - 画面（T2a-5 の shell/public）は、これを React の要素で描く（HTML の文字にしない）。
// 並びの決まり（「項目の最初は段落」など）は直さない: 2人の同時の編集で崩れることがあり、描くのに害は無いため。

import { type DocNode, MAX_DEPTH, checkAttribute, checkMark, isNodeType, linkRenderAttrs } from '@app/editor'

export type PublicMark =
  | { type: 'bold' | 'italic' | 'strike' | 'code' }
  | { type: 'link'; attrs: { href?: string; target?: string; rel?: string; title?: string } }

export interface PublicNode {
  type: string
  attrs?: Record<string, string | number | boolean | null>
  content?: PublicNode[]
  /** 文字の節だけ。 */
  text?: string
  /** 文字の節だけ。 */
  marks?: PublicMark[]
}

/** 節の種類ごとに、描くために通す属性。 */
const KEEP_ATTRS: Record<string, readonly string[]> = {
  heading: ['level'],
  orderedList: ['start', 'type'],
  taskItem: ['checked'],
  codeBlock: ['language'],
  tableCell: ['colspan', 'rowspan', 'align'],
  tableHeader: ['colspan', 'rowspan', 'align'],
  image: ['attachment', 'alt', 'caption'],
  // ファイル（TD-2）: 添付の ID と表示名だけ（種類と大きさは節に無い。公開の答えの `fileInfo` で出す。TD-5）。
  file: ['attachment', 'name'],
  // TE-1（SPEC_doc_rich_v01 6.2）: 囲みの種類、並びの列の数。
  callout: ['kind'],
  gallery: ['columns'],
  // チップ（T2b-7）: 日付は日付だけ。**メンションは、人の ID も名前も出さない**（公開リンクの外の人に、組織の人を見せない。
  // 画面は「@メンバー」と出す）。
  date: ['date'],
  mention: [],
}

const SIMPLE_MARKS = new Set(['bold', 'italic', 'strike', 'code'])

export interface PublicTreeOptions {
  /**
   * メンションのチップに人の ID を残す（ログインした人が前の版を見る画面だけ。名前は、画面が今見られる人の分だけ
   * 引く）。公開リンクでは残さない（既定）。
   */
  keepPeople?: boolean
}

/** 文書の節の並びを、公開リンクで返す無害な木にする。 */
export function publicTree(nodes: readonly DocNode[], options: PublicTreeOptions = {}): PublicNode[] {
  const out: PublicNode[] = []
  for (const n of nodes) {
    const safe = safeNode(n, 1, options.keepPeople === true)
    if (safe) out.push(safe)
  }
  return out
}

function safeNode(n: DocNode, depth: number, keepPeople: boolean): PublicNode | null {
  if (depth > MAX_DEPTH || typeof n !== 'object' || n === null) return null
  if (n.type === 'text') {
    if (typeof n.text !== 'string' || n.text === '') return null
    const marks = safeMarks(n.marks)
    return marks.length > 0 ? { type: 'text', text: n.text, marks } : { type: 'text', text: n.text }
  }
  if (!isNodeType(n.type)) return null
  const node: PublicNode = { type: n.type }
  const keep = n.type === 'mention' && keepPeople ? ['person'] : (KEEP_ATTRS[n.type] ?? [])
  const attrs: Record<string, string | number | boolean | null> = {}
  for (const key of keep) {
    const value = n.attrs?.[key]
    // キャプションの無い画像は、属性を持たない（前の版の木と同じ形）。
    if (value === undefined || (key === 'caption' && value === null)) continue
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean' && value !== null) continue
    if (checkAttribute(n.type, key, value) !== null) continue
    attrs[key] = value
  }
  // 見出しの段が無い・悪いときは、いちばん低い段にする（落とすと文字が消えるため）。
  if (n.type === 'heading' && !('level' in attrs)) attrs.level = 6
  // 添付を指していない画像は描けない。
  if (n.type === 'image' && !('attachment' in attrs)) return null
  if (n.type === 'file' && !('attachment' in attrs)) return null
  // 暦に無い日の日付のチップは描かない。
  if (n.type === 'date' && !('date' in attrs)) return null
  // 種類の無い・悪い囲みは、メモにする（落とすと中身が消えるため）。
  if (n.type === 'callout' && !('kind' in attrs)) attrs.kind = 'note'
  if (Object.keys(attrs).length > 0) node.attrs = attrs
  const content: PublicNode[] = []
  for (const c of n.content ?? []) {
    const safe = safeNode(c, depth + 1, keepPeople)
    if (safe) content.push(safe)
  }
  if (content.length > 0) node.content = content
  // 並び（TE-1）: 空は描かない。1枚だけなら、ふつうの画像として返す（2人の同時の編集で残る形。読む側が皆同じに描く）。
  if (n.type === 'gallery') {
    if (content.length === 0) return null
    if (content.length === 1) return content[0]!
  }
  return node
}

function safeMarks(marks: DocNode['marks']): PublicMark[] {
  const out: PublicMark[] = []
  const seen = new Set<string>()
  for (const m of marks ?? []) {
    if (typeof m?.type !== 'string' || seen.has(m.type)) continue
    if (SIMPLE_MARKS.has(m.type)) {
      seen.add(m.type)
      out.push({ type: m.type as 'bold' })
      continue
    }
    if (m.type !== 'link') continue
    // 危ない URL のリンクは、書式ごと落とす（文字は残る）。
    if (checkMark('link', { href: m.attrs?.href }) !== null) continue
    seen.add('link')
    out.push({ type: 'link', attrs: linkRenderAttrs(m.attrs?.href, m.attrs?.title) })
  }
  return out
}
