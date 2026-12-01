// 承認の画面に出す「何が変わるか」（T2a-13。SPEC v05 3章 T2a-13、v04 7.4）。触るブロックの、前と後の Markdown を並べる。
//
// - 単位は、いちばん上のブロック（リストの項目・表のセルを直したときは、それを含むブロック全体を出す）。
// - 前と後は、ID の印を付けない Markdown（リンクの URL も見える。危ないリンクを入れる変更を、人が見分けられるように）。
//   画面は、これを**文字として**出す（HTML にしない）。
// - 違いの色付けはしない（段2b）。
// - 文書の書き込み（doc_edit）は、触ったブロックだけ。版の復元は、前と後で違うブロック全部（`'all'`）。
// - 大きさは、呼ぶ側が決める: 文書の書き込みは、上限を超えたら承認を作らずに断る（見せられない変更を承認させない）。
//   版の復元は、上限で切って `truncated` を立てる（戻す先の版は、版の履歴で全部を見られる）。

import { type DocNode, nodeId, serializeMarkdown } from '@app/editor'
import type { TabContent } from '../read/tabs'

export interface PreviewBlock {
  /** いちばん上のブロックの ID（ID の無いブロックは null）。 */
  id: string | null
  /** どのタブか。 */
  tab: string
  /** 変える前の Markdown（新しく入るブロックは null）。 */
  before: string | null
  /** 変えた後の Markdown（消えるブロックは null）。 */
  after: string | null
  /** 並びの位置だけが変わる（中身は同じ）。 */
  moved?: true
  /**
   * 新しく入る・動くブロックの置き場: 後の文書で、その直前にある（新しく入るのではない）ブロックの Markdown。文書の
   * 先頭なら null。入る・動くブロックでなければ無い（コードレビュー1回目の指摘 1。どこに入るかを見せる）。
   */
  placedAfter?: string | null
  /**
   * タブの行（T2b-9）: before・after はタブの名前（足すタブは before が null、消すタブは after が null）。`moved` は
   * 並びの位置だけが変わる。id は null。
   */
  tabTitle?: true
}

export interface Preview {
  blocks: PreviewBlock[]
  /** 前と後の文字の合計。 */
  chars: number
  /** 上限で切った（版の復元だけ）。 */
  truncated: boolean
  /** 切って出していないブロックの数。 */
  omitted: number
}

/** ブロックとその中（リストの項目、表のセル）の ID の全部。 */
export function idsIn(node: DocNode, out: Set<string> = new Set()): Set<string> {
  const id = nodeId(node)
  if (id !== null) out.add(id)
  for (const child of node.content ?? []) idsIn(child, out)
  return out
}

/** 置き場の目印（`placedAfter`）に入れる字数の上限。 */
export const PLACED_AFTER_MAX = 200

const markdownOf = (node: DocNode): string => serializeMarkdown([node]).replace(/\n+$/, '')

interface Located {
  tab: string
  index: number
  node: DocNode
  md: string
}

/** いちばん上のブロックを、ID ごとに。中の ID も、そのブロックを指す。 */
function locate(tabs: readonly TabContent[]) {
  const byTop = new Map<string, Located>()
  const topOf = new Map<string, string>()
  const anonymous: Located[] = []
  for (const tab of tabs) {
    tab.nodes.forEach((node, index) => {
      const located = { tab: tab.id, index, node, md: markdownOf(node) }
      const id = nodeId(node)
      if (id === null || byTop.has(id)) {
        anonymous.push(located)
        return
      }
      byTop.set(id, located)
      for (const inner of idsIn(node)) if (!topOf.has(inner)) topOf.set(inner, id)
    })
  }
  return { byTop, topOf, anonymous }
}

/**
 * 前と後の文書から、見せるブロックを並べる。`touched` は、触った ID（ブロック・単位。作った・消したものを含む）か、
 * `'all'`（前と後で違うもの全部）。`moved` は、動かしたブロックの ID。並びは、後の文書の順（消えたものは、前の位置）。
 */
export function previewOf(
  before: readonly TabContent[],
  after: readonly TabContent[],
  touched: Iterable<string> | 'all',
  moved: Iterable<string> = [],
): Preview {
  const b = locate(before)
  const a = locate(after)
  const tops = new Set<string>()
  if (touched === 'all') {
    for (const [id, located] of b.byTop) if (a.byTop.get(id)?.md !== located.md) tops.add(id)
    for (const id of a.byTop.keys()) if (!b.byTop.has(id)) tops.add(id)
  } else {
    for (const id of touched) {
      const top = a.topOf.get(id) ?? b.topOf.get(id)
      if (top !== undefined) tops.add(top)
      // 入れ直しで、前と後で違うブロックに入った単位（前のブロックも出す）。
      const prior = b.topOf.get(id)
      if (prior !== undefined) tops.add(prior)
    }
  }
  const movedSet = new Set<string>()
  for (const id of moved) {
    const top = a.topOf.get(id) ?? b.topOf.get(id)
    if (top !== undefined) {
      movedSet.add(top)
      tops.add(top)
    }
  }
  const entries: { order: [number, number]; block: PreviewBlock }[] = []
  const tabOrder = new Map<string, number>()
  for (const tab of [...after, ...before]) if (!tabOrder.has(tab.id)) tabOrder.set(tab.id, tabOrder.size)
  for (const id of tops) {
    const pb = b.byTop.get(id)
    const pa = a.byTop.get(id)
    const where = pa ?? pb
    if (!where) continue
    const block: PreviewBlock = { id, tab: where.tab, before: pb?.md ?? null, after: pa?.md ?? null }
    if (movedSet.has(id) && pb && pa && pb.md === pa.md) block.moved = true
    entries.push({ order: [tabOrder.get(where.tab) ?? 0, where.index], block })
  }
  // 新しく入る・動くブロックの置き場（直前の、新しく入るのではないブロック）。
  const added = new Set(entries.filter((e) => e.block.before === null && e.block.id !== null).map((e) => e.block.id))
  for (const e of entries) {
    const block = e.block
    if (block.id === null || !(block.before === null || block.moved)) continue
    const at = a.byTop.get(block.id)
    const tabNodes = after.find((t) => t.id === at?.tab)?.nodes
    if (!at || !tabNodes) continue
    let placed: string | null = null
    for (let i = at.index - 1; i >= 0; i--) {
      const node = tabNodes[i] as DocNode
      const id = nodeId(node)
      if (id !== null && added.has(id)) continue
      // 目印は、どこに入るかが分かれば足りる。頭の `PLACED_AFTER_MAX` 字だけ（大きいブロックで、承認の行と画面が
      // 膨らまないように。コードレビュー2回目の気づいた点）。
      const md = markdownOf(node)
      placed = [...md].length > PLACED_AFTER_MAX ? `${[...md].slice(0, PLACED_AFTER_MAX).join('')}…` : md
      break
    }
    block.placedAfter = placed
  }
  // ID の無いブロック（版の復元だけ。段1の形の版は、読むたびに ID が新しい）: 中身で照らし、片方にしか無いものを出す。
  if (touched === 'all') {
    const count = (list: Located[]) => {
      const m = new Map<string, number>()
      for (const l of list) m.set(l.md, (m.get(l.md) ?? 0) + 1)
      return m
    }
    const left = count(a.anonymous.concat([...a.byTop.values()]))
    for (const l of b.anonymous) {
      const n = left.get(l.md) ?? 0
      if (n > 0) left.set(l.md, n - 1)
      else
        entries.push({
          order: [tabOrder.get(l.tab) ?? 0, l.index],
          block: { id: null, tab: l.tab, before: l.md, after: null },
        })
    }
    const right = count(b.anonymous.concat([...b.byTop.values()]))
    for (const l of a.anonymous) {
      const n = right.get(l.md) ?? 0
      if (n > 0) right.set(l.md, n - 1)
      else
        entries.push({
          order: [tabOrder.get(l.tab) ?? 0, l.index],
          block: { id: null, tab: l.tab, before: null, after: l.md },
        })
    }
  }
  // 同じ位置では、消えるブロックを先に（前の文書のその位置にあったもの）。
  const gone = (b: PreviewBlock) => (b.after === null ? 0 : 1)
  entries.sort((x, y) => x.order[0] - y.order[0] || x.order[1] - y.order[1] || gone(x.block) - gone(y.block))
  const blocks = entries.map((e) => e.block)
  return { blocks, chars: charsOf(blocks), truncated: false, omitted: 0 }
}

const charsOf = (blocks: readonly PreviewBlock[]) =>
  blocks.reduce((n, x) => n + (x.before?.length ?? 0) + (x.after?.length ?? 0), 0)

/** 上限で切る（版の復元だけが使う）。1つのブロックが上限より長いときは、その文字を切る（末尾に「…」）。 */
export function truncatePreview(preview: Preview, maxChars: number): Preview {
  if (preview.chars <= maxChars) return preview
  const out: PreviewBlock[] = []
  let used = 0
  for (const block of preview.blocks) {
    const size = (block.before?.length ?? 0) + (block.after?.length ?? 0)
    if (used + size <= maxChars) {
      out.push(block)
      used += size
      continue
    }
    if (out.length === 0) {
      const half = Math.max(1, Math.floor(maxChars / 2))
      const cut = (s: string | null) => (s === null ? null : s.length > half ? `${s.slice(0, half)}…` : s)
      const first = { ...block, before: cut(block.before), after: cut(block.after) }
      out.push(first)
    }
    break
  }
  return { blocks: out, chars: charsOf(out), truncated: true, omitted: preview.blocks.length - out.length }
}

/**
 * タブの一覧の前と後の違いを、承認の行にする（T2b-9）。足す・消す・名前を変える・並びが変わる（ほかのタブの足し消しで
 * ずれただけのものは出さない）。
 */
export function tabPreview(
  before: readonly Pick<TabContent, 'id' | 'title'>[],
  after: readonly Pick<TabContent, 'id' | 'title'>[],
): PreviewBlock[] {
  const rows: PreviewBlock[] = []
  const prior = new Map(before.map((t) => [t.id, t.title]))
  const kept = new Set(after.map((t) => t.id))
  // 両方にあるタブの、前と後の並び（足し消しを除いた順）で、位置が変わったものを「動いた」とする。
  const orderBefore = before.filter((t) => kept.has(t.id)).map((t) => t.id)
  const orderAfter = after.filter((t) => prior.has(t.id)).map((t) => t.id)
  for (const tab of after) {
    const old = prior.get(tab.id)
    if (old === undefined) rows.push({ id: null, tab: tab.id, before: null, after: tab.title, tabTitle: true })
    else if (old !== tab.title) rows.push({ id: null, tab: tab.id, before: old, after: tab.title, tabTitle: true })
    else if (orderBefore.indexOf(tab.id) !== orderAfter.indexOf(tab.id))
      rows.push({ id: null, tab: tab.id, before: old, after: tab.title, tabTitle: true, moved: true })
  }
  for (const tab of before) {
    if (!kept.has(tab.id)) rows.push({ id: null, tab: tab.id, before: tab.title, after: null, tabTitle: true })
  }
  return rows
}
