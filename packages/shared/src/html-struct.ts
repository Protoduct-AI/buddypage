// スライドの HTML の形を、画面から直す計画（SPEC_slides_ext_v03 8.5 の 1〜9。TJ-9a）。
//
// **純粋な関数だけ。木を作らない。HTML として解釈・実行しない。** ソース・覚え（相対位置から直した今の位置）・引数を受けて、
// 当てる差の並び（`TextEdit[]`）か、断りの理由を返す。入れる前に、入れた後のソースを作って読み直す（後の確かめ。8.5 の 1 の 4）。
// 入口・枠・板・Yjs の取引は TJ-9b〜9d。
//
// - 段落・改行（8.5 の 3）: 割る・改行を入れる・消す・空の段落を消す。
// - リスト（8.5 の 4）: 項目を足す・消す、下げる・上げる（4通り）、種類を替える、段落をリストに。
// - 表（8.5 の 5）: 整った表の判じ、行・列を足す・消す、セルの数をそろえる、次・前のセル。
// - 印（8.5 の 6）: 押された状態、付ける・外す、リンク（`href` の入れ替えは planTagEdit。8.5 の 7）。
// - 後始末（8.5 の 9）と取り消した後の確かめ（8.5 の 8）: html-struct-cleanup.ts。
// - 打ちながらの書式と貼り付け（8.5 の 10・11。TJ-9d の純粋な分）: html-paste.ts。
//
// 「人の書いた中身は動かさない」（8.5 の 1 の 3）: 差は、タグを足す・消す・名前を入れ替えるだけ。文字の区間の文字は1字も
// 動かさない（消す操作は、空の要素と、消す行・列の範囲だけ）。後の確かめ (iii) が、それを毎回数えて確かめる。

import { decodeRun, htmlRuns, type HtmlRun, runOffsetToSource, sourceToRunOffset } from './html-runs'
import {
  applyEdits,
  elementRange,
  escapeAttr,
  markedTags,
  planTagEdit,
  readStrictOpenTag,
  type TagAnchor,
  type TextEdit,
  walkHtml,
} from './html-tags'
import { safeSlideLink } from './slide-link'

// ---------------------------------------------------------------------------------------------------------------------
// 上限（packages/slides の limits.ts と同じ数。shared は slides を読まないので、同じ数を持つ。テストで照らす）

export const STRUCT_LIMITS = {
  /** 表の列（`MAX_TABLE_COLS`）。足す時だけ見る。 */
  tableCols: 5,
  /** 表の行（`MAX_TABLE_ROWS`。見出しの行も数える）。 */
  tableRows: 8,
  /** リストの段（`MAX_LIST_LEVELS`）。 */
  listLevels: 2,
  /** 1枚のソース（`MAX_HTML_BYTES`）。 */
  slideBytes: 256 * 1024,
} as const

// ---------------------------------------------------------------------------------------------------------------------
// 型

/** 選び（6.2 の `sel`）: 区間の番号（`htmlRuns(src, { empty: true })` の添え字。区間をまたぐ時は null）と、その中の位置。 */
export interface StructSel {
  run: number | null
  from: number
  to: number
}

/** 操作の種類（後始末が、R1 を当てるか・(1)(2) のどちらを試すかを、これで決める。8.5 の 9）。 */
export type StructOp =
  | 'split_p'
  | 'insert_br'
  | 'remove_br'
  | 'remove_p'
  | 'add_item'
  | 'remove_item'
  | 'indent'
  | 'outdent'
  | 'list_type'
  | 'to_list'
  | 'add_row'
  | 'add_col'
  | 'remove_row'
  | 'remove_col'
  | 'equalize'
  | 'mark'
  | 'unmark'
  | 'link_edit'
  | 'rule_list'
  | 'rule_mark'
  | 'rule_link'
  | 'paste'
  | 'paste_replace'

/** R1（二重）を見る操作＝状態を決める操作（8.5 の 9。2026-12-12 の決め）。 */
export const R1_OPS: ReadonlySet<StructOp> = new Set<StructOp>([
  'mark',
  'indent',
  'outdent',
  'list_type',
  'to_list',
  'rule_list',
  'rule_mark',
  'rule_link',
])

/** 消して入れる操作（R3 は (1) を飛ばして (2)。8.5 の 9 の R3）。 */
export const REPLACE_OPS: ReadonlySet<StructOp> = new Set<StructOp>([
  'list_type',
  'to_list',
  'rule_list',
  'rule_mark',
  'paste_replace',
])

/** 入れるだけの操作（R3 は (1) だけ）。 */
export const INSERT_ONLY_OPS: ReadonlySet<StructOp> = new Set<StructOp>([
  'split_p',
  'insert_br',
  'add_item',
  'add_row',
  'add_col',
  'equalize',
  'mark',
  'rule_link',
  'paste',
])

/** 消す操作（R4 を見る。自分の消した所に、相手の字が残った時）。 */
export const REMOVE_OPS: ReadonlySet<StructOp> = new Set<StructOp>([
  'remove_item',
  'remove_row',
  'remove_col',
  'remove_p',
])

export type StructReason =
  /** 覚え（E）が今のソースで読めない */
  | 'anchor'
  /** 選びが形として読めない（番号・位置の外・E の外） */
  | 'sel'
  /** 選びが区間をまたぐ（`sel.run` が null） */
  | 'cross_runs'
  /** 幅が要る（印を付ける） */
  | 'need_range'
  /** そのキー・ボタンは、ここでは何もしない */
  | 'none'
  /** リストの形が、画面では直せない（4 の共通の条件） */
  | 'list_shape'
  /** 前に項目が無いので、下げられない */
  | 'no_prev_item'
  /** 2段まで（入れ子のリストを持つ項目を下げると3段になる） */
  | 'level_max'
  /** 上げられない形（N が X の最後の子でない・入れ子を持つ） */
  | 'outdent_shape'
  /** 表の形が、画面では直せない */
  | 'table_shape'
  /** 行ごとのセルの数だけが違う（「セルの数をそろえる」を出す） */
  | 'table_uneven'
  /** 5列×8行 */
  | 'table_max'
  /** 枠の言う範囲の中と、ソースの範囲の中が違う（1 の 5） */
  | 'frame'
  /** リンクの URL が決まりを通らない */
  | 'link_url'
  /** `svg`・`math`・`<pre>`・`code` の中では行わない */
  | 'in_code'
  /** 入れた後の形が期待と違う（後の確かめ） */
  | 'check'
  /** 1枚の上限 */
  | 'too_big'

export interface StructFail {
  ok: false
  reason: StructReason
}

/** 入れた塊（当てた後のソースの位置）。画面が、頭と末尾の相対位置を覚える（8.5 の 9）。 */
export interface StructPiece {
  from: number
  to: number
  text: string
}

/** 消した文字。`at` は当てた後のソースの位置、`was` は当てる前のソースの位置。 */
export interface StructRemoved {
  at: number
  was: number
  text: string
}

export interface StructPlan {
  ok: true
  op: StructOp
  /** 1回の取引で当てる差（位置は今のソース。同じ位置は「消してから入れる」＝`applyEditsWith` の順）。 */
  edits: TextEdit[]
  /** 当てた後のソース。 */
  next: string
  /** 新しいカーソルの位置（当てた後のソース）。打てない形なら null（選んだ状態に戻す）。区間へは `caretToSel`。 */
  caret: number | null
  /** S の範囲（当てた後のソース）。`name` は S の開きタグの名前（スライド全体の時は ''）。 */
  scope: { from: number; to: number; name: string }
  inserted: StructPiece[]
  removed: StructRemoved[]
  /** R1 を見るか（操作の種類から）。 */
  r1: boolean
}

export type StructResult = StructPlan | StructFail

const fail = (reason: StructReason): StructFail => ({ ok: false, reason })

/** 入口の選べる引数。 */
export interface StructOptions {
  /**
   * 1 の 5: 枠の言う、S の範囲の中の印の番号（`markedTags` の番号。S の印の番号を受ける）。渡せば、ソースの範囲の中と照らし、
   * 違えば `frame` で断る。渡さなければ照らさない（単体テスト・道具）。
   */
  insideOf?: (el: number) => readonly number[] | null
}

// ---------------------------------------------------------------------------------------------------------------------
// 読み（ゆるい要素の並び。木ではなく、位置の並び）

const VOID_EL = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
  'param',
])

/** 要素1つの位置（`structNodes`）。閉じていない要素は `closed: false`（親の閉じ、無ければソースの終わりで切る）。 */
export interface StructNode {
  name: string
  start: number
  openEnd: number
  closeStart: number
  end: number
  /** 親の添え字（無ければ -1）。 */
  parent: number
  closed: boolean
  foreign: boolean
}

/**
 * 要素の位置の並び（出てきた順）。閉じタグは、開いている同じ名前まで戻って閉じる（間の要素は閉じていない扱い）。開いていない
 * 名前の閉じタグは捨てる。ゆるい読みなので、操作は必ず S を厳しく読み直す（`elementRange`・`isBalanced`）。
 */
export function structNodes(src: string): StructNode[] {
  const nodes: StructNode[] = []
  const stack: number[] = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.name === '') return undefined
      if (t.closing) {
        let k = stack.length - 1
        while (k >= 0 && nodes[stack[k]!]!.name !== t.name) k--
        if (k < 0) return undefined
        while (stack.length - 1 > k) {
          const n = nodes[stack.pop()!]!
          n.closeStart = t.start
          n.end = t.start
        }
        const n = nodes[stack.pop()!]!
        n.closeStart = t.start
        n.end = t.end
        n.closed = true
        return undefined
      }
      const node: StructNode = {
        name: t.name,
        start: t.start,
        openEnd: t.end,
        closeStart: -1,
        end: -1,
        parent: stack.length ? stack[stack.length - 1]! : -1,
        closed: false,
        foreign: t.foreign,
      }
      nodes.push(node)
      if (t.rawEnd !== undefined) {
        const c = t.rawClosed ? src.lastIndexOf('</', t.rawEnd - 1) : t.rawEnd
        node.closeStart = c < t.end ? t.rawEnd : c
        node.end = t.rawEnd
        node.closed = t.rawClosed === true
        return undefined
      }
      if (
        (VOID_EL.has(t.name) && !t.foreign) ||
        (t.selfClose && (t.foreign || t.name === 'svg' || t.name === 'math'))
      ) {
        node.closeStart = t.end
        node.end = t.end
        node.closed = true
        return undefined
      }
      stack.push(nodes.length - 1)
      return undefined
    },
  )
  for (const k of stack) {
    const n = nodes[k]!
    n.closeStart = src.length
    n.end = src.length
  }
  return nodes
}

/** `[a, b]` を中に持つ、一番内の要素の添え字（無ければ -1）。 */
function innermost(nodes: readonly StructNode[], a: number, b: number): number {
  let best = -1
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!
    if (n.start > a) break
    if (n.openEnd <= a && b <= n.closeStart && n.end > n.openEnd) best = i
  }
  return best
}

/** 自分から上への添え字の並び（自分を含む）。 */
function chain(nodes: readonly StructNode[], i: number): number[] {
  const out: number[] = []
  for (let k = i; k >= 0; k = nodes[k]!.parent) out.push(k)
  return out
}

const children = (nodes: readonly StructNode[], i: number) => {
  const out: number[] = []
  for (let k = i + 1; k < nodes.length && nodes[k]!.start < nodes[i]!.end; k++) if (nodes[k]!.parent === i) out.push(k)
  return out
}

const descendants = (nodes: readonly StructNode[], i: number) => {
  const out: number[] = []
  for (let k = i + 1; k < nodes.length && nodes[k]!.start < nodes[i]!.closeStart; k++) out.push(k)
  return out
}

/** 文字の区間（空白も）を順に。 */
function textSegments(src: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  walkHtml(src, (s, e) => {
    out.push([s, e])
    return undefined
  })
  return out
}

/** 要素の直下の文字（子の要素の中は除く）に、空白でない字があるか。 */
function hasDirectText(src: string, nodes: readonly StructNode[], i: number, segs = textSegments(src)): boolean {
  const n = nodes[i]!
  const kids = children(nodes, i).map((k) => nodes[k]!)
  for (const [s, e] of segs) {
    if (s < n.openEnd || e > n.closeStart) continue
    if (kids.some((c) => s >= c.start && e <= c.end)) continue
    if (src.slice(s, e).trim() !== '') return true
  }
  return false
}

const EMPTY_BREAKERS = new Set(['img', 'svg', 'bp-chart', 'video', 'audio', 'iframe', 'canvas', 'object', 'embed'])

/** 空の要素（8.5 の 0）: 中に、空白でない文字も、`img`・`svg`・`bp-chart` も無い。 */
function isEmptyNode(src: string, nodes: readonly StructNode[], i: number): boolean {
  const n = nodes[i]!
  for (const [s, e] of textSegments(src)) {
    if (s >= n.openEnd && e <= n.closeStart && src.slice(s, e).trim() !== '') return false
  }
  return !descendants(nodes, i).some((k) => EMPTY_BREAKERS.has(nodes[k]!.name))
}

/** 属性の無い開きタグか（厳しく読めない時は「ある」と見る）。 */
function noAttrs(src: string, n: StructNode): boolean {
  const t = readStrictOpenTag(src, n.start)
  return t !== null && t.end === n.openEnd && t.attrs.length === 0 && !t.selfClose
}

const anchorOfNode = (n: StructNode): TagAnchor => ({ head: n.start, tail: n.openEnd - 1, name: n.name })

/**
 * 範囲の釣り合い（8.5 の 1 の 4 の (i)、9 の後始末、8 の取り消した後）: `[from, to)` のタグが、閉じ忘れ・食い違いなく対になる。
 * 名前の無いタグ（`<>`・`</>`。名前の2字だけを入れ替える操作が重なると出る）は崩れと数える。生の文字の要素は閉じていること。
 */
export function isBalanced(src: string, from = 0, to = src.length): boolean {
  let ok = true
  const st: string[] = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.start < from) {
        if (t.end <= from) return undefined
        ok = false
        return true
      }
      if (t.start >= to) return true
      if (t.end > to || src[t.end - 1] !== '>') {
        ok = false
        return true
      }
      if (t.closing) {
        if (st.pop() !== t.name) {
          ok = false
          return true
        }
        return undefined
      }
      if (t.rawEnd !== undefined) {
        if (!t.rawClosed || t.rawEnd > to) {
          ok = false
          return true
        }
        return undefined
      }
      if (VOID_EL.has(t.name) && !t.foreign) return undefined
      if (t.selfClose) {
        if (t.foreign || t.name === 'svg' || t.name === 'math') return undefined
        ok = false
        return true
      }
      st.push(t.name)
      return undefined
    },
  )
  if (!ok || st.length) return false
  return !/<\/?>/.test(src.slice(from, to).replace(/<!--[\s\S]*?-->/g, ''))
}

/** `at` の開きタグから、厳しく数えて閉じるまでの終わり（読めなければ null）。 */
export function balancedEnd(src: string, at: number): number | null {
  if (src[at] !== '<') return null
  const nodes = structNodes(src)
  const i = nodes.findIndex((n) => n.start === at)
  if (i < 0) return null
  const n = nodes[i]!
  if (!n.closed) return null
  return isBalanced(src, n.start, n.end) ? n.end : null
}

// ---------------------------------------------------------------------------------------------------------------------
// 文字（後の確かめ (iii)）

/** ソースの位置ごとに、文字の区間（空白も）の字かどうか。 */
function textMask(src: string): Uint8Array {
  const m = new Uint8Array(src.length)
  for (const [s, e] of textSegments(src)) m.fill(1, s, e)
  return m
}

/** `[from, to)` の、文字の区間の字をつないだ物（ソースのとおり。参照は解かない）。 */
export function joinedText(src: string, from = 0, to = src.length): string {
  const m = textMask(src)
  let out = ''
  for (let i = from; i < to; i++) if (m[i]) out += src[i]
  return out
}

/**
 * 差を当てる前と後で、文字の区間を照らす（後の確かめ (iii)）。残した字は、前と同じ役（文字か、タグ・注釈か）のままであること。
 * 消した範囲の文字と、入れた範囲の文字を返す。役が変わった字があれば null（`<` が文字からタグになった、など）。
 */
function textDiff(src: string, next: string, edits: readonly TextEdit[]): { deleted: string; inserted: string } | null {
  const m = textMask(src)
  const nm = textMask(next)
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to)
  let deleted = ''
  let inserted = ''
  let at = 0
  let shift = 0
  const keep = (a: number, b: number) => {
    for (let i = a; i < b; i++) if (m[i] !== nm[i + shift]) return false
    return true
  }
  for (const e of sorted) {
    if (e.from < at) return null
    if (!keep(at, e.from)) return null
    for (let i = e.from; i < e.to; i++) if (m[i]) deleted += src[i]
    const n0 = e.from + shift
    for (let i = n0; i < n0 + e.insert.length; i++) if (nm[i]) inserted += next[i]
    shift += e.insert.length - (e.to - e.from)
    at = e.to
  }
  if (!keep(at, src.length)) return null
  return { deleted, inserted }
}

/** 位置を、差を当てた後の位置に直す。`after`: 同じ位置に入れた文字の後ろへ。消した範囲の中は、その頭。 */
export function mapIndex(edits: readonly TextEdit[], pos: number, after = false): number {
  const sorted = edits.map((e, k) => ({ ...e, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)
  let d = 0
  for (const e of sorted) {
    const grow = e.insert.length - (e.to - e.from)
    if (e.to < pos || (e.to === pos && (e.from < pos || after))) d += grow
    else if (e.from < pos) return e.from + d
    else break
  }
  return pos + d
}

/** 当てた後の位置 → 区間の番号と位置（`htmlRuns(next, { empty: true })`）。 */
export function caretToSel(next: string, caret: number | null): { run: number; offset: number } | null {
  if (caret === null) return null
  const runs = htmlRuns(next, { empty: true })
  return sourceToRunOffset(next, runs, caret)
}

// ---------------------------------------------------------------------------------------------------------------------
// 共通: 選びを読む・後の確かめ

interface Ctx {
  src: string
  nodes: StructNode[]
  runs: HtmlRun[]
  /** E の添え字。 */
  e: number
  run: HtmlRun | null
  /** 選びの頭・末（ソースの位置）。区間をまたぐ時は null。 */
  from: number | null
  to: number | null
  /** 区間の親（一番内の要素）の添え字。 */
  runParent: number
}

/** E と選びを読む（J13: 形・範囲・E の中の区間かを確かめ、位置の元にするだけ）。 */
function resolve(src: string, anchor: TagAnchor, sel: StructSel | null): Ctx | StructFail {
  if (!elementRange(src, anchor)) return fail('anchor')
  const nodes = structNodes(src)
  const e = nodes.findIndex((n) => n.start === anchor.head)
  if (e < 0 || !nodes[e]!.closed) return fail('anchor')
  const runs = htmlRuns(src, { empty: true })
  if (sel === null) return { src, nodes, runs, e, run: null, from: null, to: null, runParent: e }
  if (typeof sel !== 'object' || !Number.isInteger(sel.from) || !Number.isInteger(sel.to)) return fail('sel')
  if (sel.run === null) return { src, nodes, runs, e, run: null, from: null, to: null, runParent: e }
  if (!Number.isInteger(sel.run) || sel.run < 0 || sel.run >= runs.length) return fail('sel')
  const run = runs[sel.run]!
  const E = nodes[e]!
  if (run.text === null || run.foreign || run.start < E.openEnd || run.end > E.closeStart) return fail('sel')
  if (sel.from < 0 || sel.from > sel.to) return fail('sel')
  const from = runOffsetToSource(src, run, sel.from)
  const to = runOffsetToSource(src, run, sel.to)
  if (from === null || to === null) return fail('sel')
  const runParent = innermost(nodes, run.start, run.end)
  if (runParent < 0) return fail('sel')
  return { src, nodes, runs, e, run, from, to, runParent }
}

const isFail = (x: unknown): x is StructFail => typeof x === 'object' && x !== null && (x as StructFail).ok === false

/** 1 の 5: S が厳しく読め、枠の言う範囲の中と同じ。 */
function checkScope(src: string, n: StructNode, opts: StructOptions): StructReason | null {
  const r = elementRange(src, anchorOfNode(n))
  if (!r || r.end !== n.end) return n.name === 'table' ? 'table_shape' : 'list_shape'
  if (!isBalanced(src, n.start, n.end)) return n.name === 'table' ? 'table_shape' : 'list_shape'
  if (opts.insideOf) {
    const m = markedTags(src).find((t) => t.start === n.start)
    const said = m ? opts.insideOf(m.el) : null
    if (!said || said.length !== r.inside.length || said.some((x, i) => x !== r.inside[i])) return 'frame'
  }
  return null
}

interface FinishOpts {
  /** 新しいカーソル: 前のソースの位置（差で直す）か、`{ next }`（当てた後の位置）か、null。 */
  caret: { src: number; after?: boolean } | { next: number } | null
  /** 文字の決まり: 'same' = 1字も変わらない。'blank' = 消してよいのは空白だけ。'any' = 差の分だけ（消す行・列・貼る）。 */
  text: 'same' | 'blank' | 'any'
  /** リストの段（2まで）を見る。 */
  lists?: boolean
  /** 表の行のセルの数（全部同じ）を見る。 */
  tables?: boolean
}

/** 後の確かめ（8.5 の 1 の 4）をして、計画を返す。 */
function finish(
  src: string,
  op: StructOp,
  edits: TextEdit[],
  range: { start: number; end: number },
  o: FinishOpts,
): StructResult {
  const scope = { from: range.start, to: range.end }
  if (edits.length === 0) return fail('none')
  for (const e of edits) if (e.from < scope.from || e.to > scope.to || e.from > e.to) return fail('check')
  let next: string
  try {
    next = applyEdits(src, edits)
  } catch {
    return fail('check')
  }
  if (new TextEncoder().encode(next).length > STRUCT_LIMITS.slideBytes) return fail('too_big')
  const delta = next.length - src.length
  const sa = { from: scope.from, to: scope.to + delta }
  // (ii) S の外は1字も変わらない
  if (next.slice(0, sa.from) !== src.slice(0, scope.from) || next.slice(sa.to) !== src.slice(scope.to))
    return fail('check')
  // (i) S の範囲が釣り合う
  if (!isBalanced(next, sa.from, sa.to)) return fail('check')
  // (iii) 文字
  const exp = textDiff(src, next, edits)
  if (!exp) return fail('check')
  if (o.text === 'same' && (exp.deleted !== '' || exp.inserted !== '')) return fail('check')
  if (o.text === 'blank' && (exp.deleted.trim() !== '' || exp.inserted !== '')) return fail('check')
  // (iv) 段・行
  const nodes = structNodes(next)
  if (o.lists) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!
      if (n.name !== 'li' || n.start < sa.from || n.start >= sa.to) continue
      if (chain(nodes, i).filter((k) => nodes[k]!.name === 'li').length > STRUCT_LIMITS.listLevels) return fail('check')
    }
  }
  if (o.tables) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!
      if (n.name !== 'table' || n.start < sa.from || n.start >= sa.to) continue
      const shape = tableShape(next, nodes, i)
      if (!shape.ok) return fail('check')
    }
  }
  // 入れた塊・消した文字
  const sorted = edits.map((e, k) => ({ ...e, k })).sort((a, b) => a.from - b.from || a.to - b.to || a.k - b.k)
  const inserted: StructPiece[] = []
  const removed: StructRemoved[] = []
  let shift = 0
  for (const e of sorted) {
    if (e.to > e.from) removed.push({ at: e.from + shift, was: e.from, text: src.slice(e.from, e.to) })
    if (e.insert !== '') inserted.push({ from: e.from + shift, to: e.from + shift + e.insert.length, text: e.insert })
    shift += e.insert.length - (e.to - e.from)
  }
  let caret: number | null = null
  if (o.caret && 'next' in o.caret) caret = o.caret.next
  else if (o.caret) caret = mapIndex(edits, o.caret.src, o.caret.after === true)
  const head = nodes.find((n) => n.start === sa.from)
  return {
    ok: true,
    op,
    edits,
    next,
    caret,
    scope: {
      from: sa.from,
      to: sa.to,
      name: sa.from === 0 && sa.to === next.length && !head ? '' : (head?.name ?? ''),
    },
    inserted,
    removed,
    r1: R1_OPS.has(op),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 段落・改行（8.5 の 3）

const BLOCK = new Set([
  'p',
  'div',
  'ul',
  'ol',
  'li',
  'table',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'section',
  'article',
  'header',
  'footer',
  'figure',
  'hr',
  'dl',
  'aside',
  'nav',
  'main',
])

/** 段落を割る（`enter`。E が属性の無い `<p>`）。 */
export function planSplitParagraph(src: string, anchor: TagAnchor, sel: StructSel): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.to === null) return fail('cross_runs')
  const E = c.nodes[c.e]!
  if (E.name !== 'p' || !noAttrs(src, E)) return fail('none')
  // 元の名前の大小のまま（`<P>abc</P>` → `<P>a</P><P>bc</P>`）
  const n = src.slice(E.start + 1, E.start + 2)
  if (c.runParent === c.e) {
    return finish(src, 'split_p', [{ from: c.to, to: c.to, insert: `</${n}><${n}>` }], E, {
      caret: { src: c.to, after: true },
      text: 'same',
    })
  }
  // 区間の親が E でない（太字の中など）: E の閉じタグの直後に `<p></p>`
  return finish(src, 'split_p', [{ from: E.end, to: E.end, insert: `<${n}></${n}>` }], E, {
    caret: { next: E.end + 3 },
    text: 'same',
  })
}

/** 祖先（E まで）に、その名前があるか。 */
function underAny(c: Ctx, names: ReadonlySet<string>, upTo = -1): boolean {
  for (const k of chain(c.nodes, c.runParent)) {
    if (names.has(c.nodes[k]!.name)) return true
    if (k === upTo) break
  }
  return false
}

const PRE_LIKE = new Set(['pre', 'svg', 'math'])

/** 改行を入れる（`shift_enter`）。後ろに文字がある時だけ。`<pre>`・`svg` の中では入れない。 */
export function planInsertBreak(src: string, anchor: TagAnchor, sel: StructSel): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.to === null || c.run === null) return fail('cross_runs')
  if (underAny(c, PRE_LIKE)) return fail('in_code')
  if (sel.to >= (c.run.text ?? '').length) return fail('none')
  const E = c.nodes[c.e]!
  return finish(src, 'insert_br', [{ from: c.to, to: c.to, insert: '<br>' }], E, {
    caret: { src: c.to, after: true },
    text: 'same',
  })
}

/** 改行を消す（`back_edge`・`del_edge`）: 開きタグ（閉じタグ）だけを飛ばして、最初に当たる物が `<br>` なら消す。 */
export function planRemoveBreak(src: string, anchor: TagAnchor, sel: StructSel, dir: 'back' | 'forward'): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.from === null || c.to === null || c.run === null) return fail('cross_runs')
  const E = c.nodes[c.e]!
  const tags: Array<{ start: number; end: number; name: string; closing: boolean }> = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.start >= E.openEnd && t.end <= E.closeStart) tags.push(t)
      return t.start >= E.closeStart ? true : undefined
    },
  )
  if (dir === 'back') {
    if (sel.from !== 0) return fail('none')
    let p = c.from
    for (;;) {
      const t = tags.find((x) => x.end === p)
      if (!t) return fail('none')
      if (t.name === 'br' && !t.closing) {
        return finish(src, 'remove_br', [{ from: t.start, to: t.end, insert: '' }], E, {
          caret: { next: t.start },
          text: 'same',
        })
      }
      if (t.closing || VOID_EL.has(t.name)) return fail('none')
      p = t.start
    }
  }
  if (sel.to !== (c.run.text ?? '').length) return fail('none')
  let p = c.to
  for (;;) {
    const t = tags.find((x) => x.start === p)
    if (!t) return fail('none')
    if (t.name === 'br' && !t.closing) {
      return finish(src, 'remove_br', [{ from: t.start, to: t.end, insert: '' }], E, {
        caret: { next: t.start },
        text: 'same',
      })
    }
    if (!t.closing) return fail('none')
    p = t.end
  }
}

/** 空の、属性の無い `<p>`（前か後ろに兄弟の要素がある）を消す（`back_edge`）。 */
export function planRemoveEmptyParagraph(src: string, anchor: TagAnchor): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const E = c.nodes[c.e]!
  if (E.name !== 'p' || !noAttrs(src, E) || !isEmptyNode(src, c.nodes, c.e)) return fail('none')
  const sibs =
    E.parent >= 0
      ? children(c.nodes, E.parent)
      : c.nodes.map((n, i) => (n.parent === -1 ? i : -1)).filter((i) => i >= 0)
  if (sibs.length < 2) return fail('none')
  const scope = E.parent >= 0 ? c.nodes[E.parent]! : { start: 0, end: src.length, openEnd: 0, closeStart: src.length }
  const edits = [{ from: E.start, to: E.end, insert: '' }]
  return finish(src, 'remove_p', edits, scope, {
    caret: { next: caretNear(applyEdits(src, edits), E.start) },
    text: 'blank',
  })
}

/** 消した後のカーソル: その位置の直前の区間の末（無ければ直後の区間の頭）。`after` なら、直後を先に見る。 */
function caretNear(next: string, pos: number, after = false): number {
  const runs = htmlRuns(next, { empty: true }).filter((r) => r.text !== null && !r.foreign)
  let before: HtmlRun | null = null
  for (const r of runs) if (r.end <= pos) before = r
  const nextRun = runs.find((r) => r.start >= pos)
  if (after && nextRun) return nextRun.start
  if (before) return before.end
  return nextRun ? nextRun.start : pos
}

// ---------------------------------------------------------------------------------------------------------------------
// リスト（8.5 の 4）

const LISTS = new Set(['ul', 'ol'])

interface ListCtx {
  li: number
  list: number
  /** 一番外の ul・ol（S）。 */
  outer: number
  level: number
}

/** LI・L・S・段を読み、4 の共通の条件（L の直の子が `li` だけ・S が厳しく読める・1 の 5）を照らす。 */
function listCtx(c: Ctx, opts: StructOptions): ListCtx | StructFail {
  const ch = chain(c.nodes, c.e)
  const li = ch.find((k) => c.nodes[k]!.name === 'li')
  if (li === undefined) return fail('none')
  const list = c.nodes[li]!.parent
  if (list < 0 || !LISTS.has(c.nodes[list]!.name)) return fail('list_shape')
  const up = chain(c.nodes, li)
  const outer = [...up].reverse().find((k) => LISTS.has(c.nodes[k]!.name))!
  const level = up.filter((k) => c.nodes[k]!.name === 'li').length
  const why = checkScope(c.src, c.nodes[outer]!, opts)
  if (why) return fail(why)
  const segs = textSegments(c.src)
  // S の中の全部のリストで、直の子が li だけ（空白と注釈はよい）
  for (const k of [outer, ...descendants(c.nodes, outer)]) {
    if (!LISTS.has(c.nodes[k]!.name)) continue
    if (children(c.nodes, k).some((x) => c.nodes[x]!.name !== 'li')) return fail('list_shape')
    if (hasDirectText(c.src, c.nodes, k, segs)) return fail('list_shape')
  }
  if (level > STRUCT_LIMITS.listLevels) return fail('list_shape')
  return { li, list, outer, level }
}

const nestedLists = (c: Ctx, i: number) => descendants(c.nodes, i).filter((k) => LISTS.has(c.nodes[k]!.name))

/** 触る項目の直下の、空の入れ子のリスト（`<ul></ul>`。同時の直しの残り。d7・d9b）を消す差。 */
function dropEmptyLists(c: Ctx, items: number[], avoid: readonly TextEdit[]): TextEdit[] {
  const out: TextEdit[] = []
  for (const it of items) {
    for (const k of children(c.nodes, it)) {
      const n = c.nodes[k]!
      if (!LISTS.has(n.name) || !n.closed || children(c.nodes, k).length || hasDirectText(c.src, c.nodes, k)) continue
      if (avoid.some((e) => e.from < n.end && n.start < e.to)) continue
      out.push({ from: n.start, to: n.end, insert: '' })
    }
  }
  return out
}

const sibItems = (c: Ctx, li: number) => children(c.nodes, c.nodes[li]!.parent).filter((k) => c.nodes[k]!.name === 'li')

/** 項目を足す（`enter`。E が `li` の中）。空の項目では、段 2 → 上げる、段 1 → 何もしない。 */
export function planAddItem(src: string, anchor: TagAnchor, sel: StructSel, opts: StructOptions = {}): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.to === null) return fail('cross_runs')
  const L = listCtx(c, opts)
  if (isFail(L)) return L
  const LI = c.nodes[L.li]!
  if (isEmptyNode(src, c.nodes, L.li)) {
    if (L.level === 2) return planOutdent(src, anchor, sel, opts)
    return fail('none')
  }
  const S = c.nodes[L.outer]!
  const rp = c.nodes[c.runParent]!
  let edit: TextEdit
  let caret: FinishOpts['caret']
  if (c.runParent === L.li) {
    edit = { from: c.to, to: c.to, insert: '</li><li>' }
    caret = { src: c.to, after: true }
  } else if (
    rp.name === 'p' &&
    rp.parent === L.li &&
    noAttrs(src, rp) &&
    children(c.nodes, L.li)[0] === c.runParent &&
    !hasDirectText(src, c.nodes, L.li)
  ) {
    edit = { from: c.to, to: c.to, insert: '</p></li><li><p>' }
    caret = { src: c.to, after: true }
  } else {
    edit = { from: LI.end, to: LI.end, insert: '<li></li>' }
    caret = { next: LI.end + 4 }
  }
  const edits = [edit, ...dropEmptyLists(c, [L.li], [edit])]
  if (edits.length > 1 && 'next' in caret) caret = { next: mapIndex(edits.slice(1), LI.end) + 4 }
  return finish(src, 'add_item', edits, S, { caret, text: 'same', lists: true })
}

/** 項目を消す（`back_edge`。LI が空で、入れ子のリストを持たない）。 */
export function planRemoveItem(src: string, anchor: TagAnchor, opts: StructOptions = {}): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const L = listCtx(c, opts)
  if (isFail(L)) return L
  if (!isEmptyNode(src, c.nodes, L.li) || nestedLists(c, L.li).length) return fail('none')
  const S = c.nodes[L.outer]!
  const items = sibItems(c, L.li)
  let edits: TextEdit[]
  let near: number
  let firstItem = false
  if (items.length >= 2) {
    const LI = c.nodes[L.li]!
    edits = [{ from: LI.start, to: LI.end, insert: '' }]
    const at = items.indexOf(L.li)
    // 前の項目の末（無ければ次の項目の頭）
    const prev = at > 0 ? c.nodes[items[at - 1]!]! : null
    near = prev ? prev.closeStart : LI.start
    firstItem = !prev
  } else if (L.level === 2) {
    const list = c.nodes[L.list]!
    edits = [{ from: list.start, to: list.end, insert: '' }]
    near = list.start
  } else return fail('none')
  const next = applyEdits(src, edits)
  return finish(src, 'remove_item', edits, S, {
    caret: { next: caretNear(next, mapIndex(edits, near), firstItem) },
    text: 'blank',
    lists: true,
  })
}

/** 下げる（`tab`。段 1。前に兄弟の項目 P がある。LI が入れ子のリストを持たない）。 */
export function planIndent(
  src: string,
  anchor: TagAnchor,
  sel: StructSel | null,
  opts: StructOptions = {},
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const L = listCtx(c, opts)
  if (isFail(L)) return L
  if (L.level !== 1) return fail('level_max')
  if (nestedLists(c, L.li).length) return fail('level_max')
  const items = sibItems(c, L.li)
  const at = items.indexOf(L.li)
  if (at <= 0) return fail('no_prev_item')
  const P = c.nodes[items[at - 1]!]!
  const pi = items[at - 1]!
  const LI = c.nodes[L.li]!
  const T = c.nodes[L.list]!.name
  if (!P.closed || !LI.closed) return fail('list_shape')
  // P の末に入れ子のリスト N があるか（N の閉じと P の閉じの間が空白だけ）
  const kids = children(c.nodes, pi)
  const last = kids.length ? c.nodes[kids[kids.length - 1]!]! : null
  const N = last && LISTS.has(last.name) && src.slice(last.end, P.closeStart).trim() === '' ? last : null
  let edits: TextEdit[]
  if (!N) {
    edits = [
      { from: P.closeStart, to: P.end, insert: `<${T}>` },
      { from: LI.end, to: LI.end, insert: `</${T}></li>` },
    ]
  } else {
    if (!N.closed) return fail('list_shape')
    edits = [
      { from: N.closeStart, to: N.end, insert: '' },
      { from: P.closeStart, to: P.end, insert: '' },
      { from: LI.end, to: LI.end, insert: `</${N.name}></li>` },
    ]
  }
  edits.push(
    ...dropEmptyLists(
      c,
      [pi, L.li].filter((k) => !N || c.nodes[k] !== N),
      edits,
    ),
  )
  const caretSrc = c.to ?? null
  return finish(src, 'indent', edits, c.nodes[L.outer]!, {
    caret: caretSrc === null ? null : { src: caretSrc },
    text: 'same',
    lists: true,
  })
}

/** 上げる（`shift_tab`。段 2。N が X の最後の子。LI が入れ子のリストを持たない）。4通り（8.5 の 4 の表）。 */
export function planOutdent(
  src: string,
  anchor: TagAnchor,
  sel: StructSel | null,
  opts: StructOptions = {},
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const L = listCtx(c, opts)
  if (isFail(L)) return L
  if (L.level !== 2) return fail('none')
  const LI = c.nodes[L.li]!
  const N = c.nodes[L.list]!
  const xi = N.parent
  const X = xi >= 0 ? c.nodes[xi]! : null
  if (X?.name !== 'li' || !X.closed || !N.closed || !LI.closed) return fail('list_shape')
  if (src.slice(N.end, X.closeStart).trim() !== '' || children(c.nodes, xi).some((k) => c.nodes[k]!.start > N.start))
    return fail('outdent_shape')
  if (nestedLists(c, L.li).length) return fail('outdent_shape')
  const items = sibItems(c, L.li)
  const at = items.indexOf(L.li)
  const A = at > 0
  const B = at < items.length - 1
  const T = N.name
  const edits: TextEdit[] = []
  if (A) edits.push({ from: LI.start, to: LI.start, insert: `</${T}></li>` })
  else edits.push({ from: N.start, to: N.openEnd, insert: '</li>' })
  if (B) edits.push({ from: LI.closeStart, to: LI.end, insert: `<${T}>` })
  else {
    edits.push({ from: N.closeStart, to: N.end, insert: '' })
    edits.push({ from: X.closeStart, to: X.end, insert: '' })
  }
  edits.push(...dropEmptyLists(c, [L.li, xi], edits))
  return finish(src, 'outdent', edits, c.nodes[L.outer]!, {
    caret: c.to === null ? null : { src: c.to },
    text: 'same',
    lists: true,
  })
}

/** 種類を替える（板の「箇条書き」「番号つき」。L が今と違う種類）: 名前の2字だけを入れ替える。 */
export function planListType(
  src: string,
  anchor: TagAnchor,
  sel: StructSel | null,
  to: 'ul' | 'ol',
  opts: StructOptions = {},
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const L = listCtx(c, opts)
  if (isFail(L)) return L
  const list = c.nodes[L.list]!
  if (list.name === to) return fail('none')
  if (src.slice(list.start + 1, list.start + 3).toLowerCase() !== list.name) return fail('list_shape')
  if (src.slice(list.closeStart + 2, list.closeStart + 4).toLowerCase() !== list.name) return fail('list_shape')
  const edits = [
    { from: list.start + 1, to: list.start + 3, insert: to },
    { from: list.closeStart + 2, to: list.closeStart + 4, insert: to },
  ]
  return finish(src, 'list_type', edits, c.nodes[L.outer]!, {
    caret: c.to === null ? null : { src: c.to },
    text: 'same',
    lists: true,
  })
}

/** 段落をリストに変える差（E が `<p>`、親が `li` でない、中にブロックの要素が無い）。条件に合わなければ理由。 */
function toListEdits(c: Ctx, to: 'ul' | 'ol'): TextEdit[] | StructFail {
  const E = c.nodes[c.e]!
  if (E.name !== 'p') return fail('none')
  if (E.parent >= 0 && c.nodes[E.parent]!.name === 'li') return fail('none')
  if (descendants(c.nodes, c.e).some((k) => BLOCK.has(c.nodes[k]!.name))) return fail('none')
  if (c.src[E.start + 1]?.toLowerCase() !== 'p' || c.src.slice(E.closeStart, E.closeStart + 3).toLowerCase() !== '</p')
    return fail('anchor')
  // 8.5 の 9 の決め 3: 今あるタグの `<` と `>` の内側だけに書く（相手が元の `>` の直後・最後の字の直後に打った字と、
  // 同じ位置に入れない）。開き: 名前 `p` → `ul`、古い `>` の直前に `><li`（古い `>` が `<li>` の閉じになる）。
  // 閉じ: `</` と `>` を残し、名前 `p` → `li></ul`。結果の文字は `<ul …><li>…</li></ul>`。
  return [
    { from: E.start + 1, to: E.start + 2, insert: to },
    { from: E.openEnd - 1, to: E.openEnd - 1, insert: '><li' },
    { from: E.closeStart + 2, to: E.closeStart + 3, insert: `li></${to}` },
  ]
}

/** 段落をリストに変える（板の「箇条書き」「番号つき」を、リストの外で押した時）。 */
export function planParagraphToList(
  src: string,
  anchor: TagAnchor,
  sel: StructSel | null,
  to: 'ul' | 'ol',
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const edits = toListEdits(c, to)
  if (isFail(edits)) return edits
  const E = c.nodes[c.e]!
  return finish(src, 'to_list', edits, E, {
    caret: c.to === null ? null : { src: c.to, after: c.to === E.openEnd },
    text: 'same',
    lists: true,
  })
}

/** 内部: TJ-9d の打ちながらの書式（`- `・`1. `）が使う。印の字を消してから、段落をリストに。 */
export function planRuleList(
  src: string,
  anchor: TagAnchor,
  sel: StructSel,
  marker: { from: number; to: number },
  to: 'ul' | 'ol',
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const edits = toListEdits(c, to)
  if (isFail(edits)) return edits
  const E = c.nodes[c.e]!
  // 印の字は、E の最初の中身（開きタグの直後）にあること
  if (marker.from !== E.openEnd || marker.to < marker.from || marker.to > E.closeStart) return fail('none')
  const all = [...edits]
  // 印の字を消す差（古い `>` の直後から。`><li` は古い `>` の前に入るので、重ならない）
  if (marker.to > marker.from) all.push({ from: marker.from, to: marker.to, insert: '' })
  return finish(src, 'rule_list', all, E, {
    caret: { next: E.openEnd + (to.length - 1) + 4 },
    text: 'any',
    lists: true,
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// 表（8.5 の 5）

const TABLE_SECTIONS = new Set(['thead', 'tbody', 'tfoot'])
const CELLS = new Set(['td', 'th'])

export interface TableRow {
  /** `tr` の添え字（`structNodes`）。 */
  tr: number
  cells: number[]
  /** 入っている `thead`・`tbody`・`tfoot` の添え字（`table` の直下の行は -1）。 */
  group: number
}

/** 整った表か（8.5 の 5）。セルの数だけが違う時は `table_uneven`（行は返す）。 */
export function tableShape(
  src: string,
  nodes: readonly StructNode[],
  t: number,
): { ok: true; rows: TableRow[] } | { ok: false; reason: 'table_shape' | 'table_uneven'; rows?: TableRow[] } {
  const T = nodes[t]!
  const bad = { ok: false as const, reason: 'table_shape' as const }
  if (T.name !== 'table' || !T.closed || !isBalanced(src, T.start, T.end)) return bad
  const segs = textSegments(src)
  const rows: TableRow[] = []
  for (const k of descendants(nodes, t)) {
    const n = nodes[k]!
    if (n.name === 'table' || n.name === 'colgroup' || n.name === 'col') return bad
  }
  if (hasDirectText(src, nodes, t, segs)) return bad
  for (const k of children(nodes, t)) {
    const n = nodes[k]!
    if (n.name === 'caption') continue
    if (TABLE_SECTIONS.has(n.name)) {
      if (hasDirectText(src, nodes, k, segs)) return bad
      for (const r of children(nodes, k)) {
        if (nodes[r]!.name !== 'tr') return bad
        rows.push({ tr: r, cells: [], group: k })
      }
      continue
    }
    if (n.name === 'tr') {
      rows.push({ tr: k, cells: [], group: -1 })
      continue
    }
    return bad
  }
  if (rows.length === 0) return bad
  for (const row of rows) {
    if (hasDirectText(src, nodes, row.tr, segs)) return bad
    for (const k of children(nodes, row.tr)) {
      const n = nodes[k]!
      if (!CELLS.has(n.name) || !n.closed) return bad
      const tag = readStrictOpenTag(src, n.start)
      if (!tag || tag.attrs.some((a) => a.name === 'colspan' || a.name === 'rowspan')) return bad
      row.cells.push(k)
    }
  }
  const counts = new Set(rows.map((r) => r.cells.length))
  if (counts.size > 1) return { ok: false, reason: 'table_uneven', rows }
  return { ok: true, rows }
}

interface TableCtx {
  table: number
  rows: TableRow[]
  /** 今の行の番号（`rows` の添え字）・セルの番号（左から）。 */
  r: number
  k: number
}

function tableCtx(c: Ctx, opts: StructOptions, allowUneven = false): TableCtx | StructFail {
  const ch = chain(c.nodes, c.e)
  const cell = ch.find((k) => CELLS.has(c.nodes[k]!.name))
  const table = ch.find((k) => c.nodes[k]!.name === 'table')
  if (table === undefined) return fail('none')
  const why = checkScope(c.src, c.nodes[table]!, opts)
  if (why) return fail(why)
  const shape = tableShape(c.src, c.nodes, table)
  if (!shape.ok && !(allowUneven && shape.reason === 'table_uneven')) return fail(shape.reason)
  const rows = shape.ok ? shape.rows : shape.rows!
  let r = -1
  let k = -1
  if (cell !== undefined) {
    r = rows.findIndex((x) => x.cells.includes(cell))
    k = r >= 0 ? rows[r]!.cells.indexOf(cell) : -1
  }
  return { table, rows, r, k }
}

const emptyCell = (name: string) => `<${name}></${name}>`

/** 行を足す（上に・下に）。R < 8。TR が `thead` の中の時は「下に」だけ（最初の `tbody` の頭に、`td` の行）。 */
export function planAddRow(
  src: string,
  anchor: TagAnchor,
  where: 'above' | 'below',
  opts: StructOptions = {},
): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts)
  if (isFail(t)) return t
  if (t.r < 0) return fail('none')
  if (t.rows.length >= STRUCT_LIMITS.tableRows) return fail('table_max')
  const row = t.rows[t.r]!
  const TR = c.nodes[row.tr]!
  const inHead = row.group >= 0 && c.nodes[row.group]!.name === 'thead'
  let at: number
  let names: string[]
  if (inHead) {
    if (where === 'above') return fail('none')
    names = row.cells.map(() => 'td')
    const head = c.nodes[row.group]!
    const body = children(c.nodes, t.table).find((k) => c.nodes[k]!.name === 'tbody')
    at = body !== undefined ? c.nodes[body]!.openEnd : head.end
  } else {
    names = row.cells.map((k) => c.nodes[k]!.name)
    at = where === 'above' ? TR.start : TR.end
  }
  const text = `<tr>${names.map(emptyCell).join('')}</tr>`
  const T = c.nodes[t.table]!
  return finish(src, 'add_row', [{ from: at, to: at, insert: text }], T, {
    caret: { next: at + 4 + names[0]!.length + 2 },
    text: 'same',
    tables: true,
  })
}

/** 列を足す（左に・右に）。C < 5。全部の行で、k 番めのセルの前（後ろ）に、同じ名前の空のセル。 */
export function planAddCol(
  src: string,
  anchor: TagAnchor,
  where: 'left' | 'right',
  opts: StructOptions = {},
): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts)
  if (isFail(t)) return t
  if (t.k < 0) return fail('none')
  if (t.rows[0]!.cells.length >= STRUCT_LIMITS.tableCols) return fail('table_max')
  const edits: TextEdit[] = []
  let mine = -1
  t.rows.forEach((row, i) => {
    const cell = c.nodes[row.cells[t.k]!]!
    const at = where === 'left' ? cell.start : cell.end
    edits.push({ from: at, to: at, insert: emptyCell(cell.name) })
    if (i === t.r) mine = edits.length - 1
  })
  const T = c.nodes[t.table]!
  const m = edits[mine]!
  // 自分の行に足したセルの中（開きタグ `<td>` の後）
  const at = mapIndex(
    edits.filter((e) => e !== m),
    m.from,
  )
  return finish(src, 'add_col', edits, T, {
    caret: { next: at + m.insert.indexOf('>') + 1 },
    text: 'same',
    tables: true,
  })
}

/** 行を消す（R ≥ 2）。TR が `thead` のただ1つの行なら、`thead` ごと。 */
export function planRemoveRow(src: string, anchor: TagAnchor, opts: StructOptions = {}): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts)
  if (isFail(t)) return t
  if (t.r < 0) return fail('none')
  if (t.rows.length < 2) return fail('none')
  const row = t.rows[t.r]!
  const g = row.group >= 0 ? c.nodes[row.group]! : null
  const alone = g?.name === 'thead' && t.rows.filter((x) => x.group === row.group).length === 1
  const n = alone ? g! : c.nodes[row.tr]!
  const edits = [{ from: n.start, to: n.end, insert: '' }]
  return finish(src, 'remove_row', edits, c.nodes[t.table]!, { caret: null, text: 'any', tables: true })
}

/** 列を消す（C ≥ 2）。全部の行の、k 番めのセルの範囲を消す。 */
export function planRemoveCol(src: string, anchor: TagAnchor, opts: StructOptions = {}): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts)
  if (isFail(t)) return t
  if (t.k < 0) return fail('none')
  if (t.rows[0]!.cells.length < 2) return fail('none')
  const edits = t.rows.map((row) => {
    const n = c.nodes[row.cells[t.k]!]!
    return { from: n.start, to: n.end, insert: '' }
  })
  return finish(src, 'remove_col', edits, c.nodes[t.table]!, { caret: null, text: 'any', tables: true })
}

/** セルの数をそろえる（行ごとの数が違う時。人が押す）。一番多い行に合わせ、短い行の末に空のセルを足す。 */
export function planEqualizeTable(src: string, anchor: TagAnchor, opts: StructOptions = {}): StructResult {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts, true)
  if (isFail(t)) return t
  const max = Math.max(...t.rows.map((r) => r.cells.length))
  const edits: TextEdit[] = []
  for (const row of t.rows) {
    const need = max - row.cells.length
    if (need <= 0) continue
    const lastCell = row.cells.length ? c.nodes[row.cells[row.cells.length - 1]!]! : null
    const at = lastCell ? lastCell.end : c.nodes[row.tr]!.openEnd
    edits.push({ from: at, to: at, insert: emptyCell(lastCell?.name ?? 'td').repeat(need) })
  }
  if (!edits.length) return fail('none')
  return finish(src, 'equalize', edits, c.nodes[t.table]!, { caret: null, text: 'same', tables: true })
}

/**
 * 次・前のセル（`tab`・`shift_tab`。ソースは変えない）: 行い先のセルの、最初の直せる区間の番号（`htmlRuns(src, { empty: true })`）。
 * 表の最後（最初）のセルでは null（行は増やさない）。打てない形のセルは飛ばす。
 */
export function nextCell(
  src: string,
  anchor: TagAnchor,
  dir: 1 | -1,
  opts: StructOptions = {},
): number | null | StructFail {
  const c = resolve(src, anchor, null)
  if (isFail(c)) return c
  const t = tableCtx(c, opts, true)
  if (isFail(t)) return t
  if (t.r < 0) return fail('none')
  const all = t.rows.flatMap((r) => r.cells)
  let i = all.indexOf(t.rows[t.r]!.cells[t.k]!)
  for (;;) {
    i += dir
    if (i < 0 || i >= all.length) return null
    const n = c.nodes[all[i]!]!
    const run = c.runs.findIndex((r) => r.start >= n.openEnd && r.end <= n.closeStart && r.text !== null && !r.foreign)
    if (run >= 0) return run
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 印（8.5 の 6）

export type MarkKind = 'bold' | 'italic' | 'code' | 'link'

/** 外す時は `b`・`i` も同じ種類（AI は `<b>` も書く）。 */
export const MARK_TAGS: Readonly<Record<MarkKind, readonly string[]>> = {
  bold: ['strong', 'b'],
  italic: ['em', 'i'],
  code: ['code'],
  link: ['a'],
}

const MARK_OPEN: Readonly<Record<Exclude<MarkKind, 'link'>, string>> = { bold: 'strong', italic: 'em', code: 'code' }

/** 選びの頭から E まで上がる途中の、その種類の一番内の要素（無ければ -1）。 */
function markAncestor(c: Ctx, kind: MarkKind): number {
  for (const k of chain(c.nodes, c.runParent)) {
    if (MARK_TAGS[kind].includes(c.nodes[k]!.name)) return k
    if (k === c.e) break
  }
  return -1
}

/** ボタンの押された状態（本体がソースから出す）。`link` は、押されていれば今の `href`（読めなければ ''）。 */
export function markState(
  src: string,
  anchor: TagAnchor,
  sel: StructSel,
): { bold: boolean; italic: boolean; code: boolean; link: string | null } | StructFail {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null) return fail('cross_runs')
  const a = markAncestor(c, 'link')
  let link: string | null = null
  if (a >= 0) {
    const tag = readStrictOpenTag(src, c.nodes[a]!.start)
    const h = tag?.attrs.find((x) => x.name === 'href')?.value
    link = h ? (decodeRun(h)?.text ?? '') : ''
  }
  return {
    bold: markAncestor(c, 'bold') >= 0,
    italic: markAncestor(c, 'italic') >= 0,
    code: markAncestor(c, 'code') >= 0,
    link,
  }
}

const NO_MARK_UNDER = new Set(['svg', 'math', 'pre'])

/** 印を付ける（押されていない時）: 選びの末に閉じタグ、頭に開きタグ。リンクは URL が決まりを通ること。 */
export function planAddMark(
  src: string,
  anchor: TagAnchor,
  sel: StructSel,
  kind: MarkKind,
  href?: string,
): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null || c.from === null || c.to === null) return fail('cross_runs')
  if (c.from === c.to) return fail('need_range')
  if (underAny(c, NO_MARK_UNDER)) return fail('in_code')
  if (markAncestor(c, kind) >= 0) return fail('none')
  let open: string
  let close: string
  if (kind === 'link') {
    const url = typeof href === 'string' ? safeSlideLink(href) : null
    if (!url) return fail('link_url')
    open = `<a href="${escapeAttr(url)}">`
    close = '</a>'
  } else {
    open = `<${MARK_OPEN[kind]}>`
    close = `</${MARK_OPEN[kind]}>`
  }
  const edits = [
    { from: c.from, to: c.from, insert: open },
    { from: c.to, to: c.to, insert: close },
  ]
  const E = c.nodes[c.e]!
  const r = finish(src, 'mark', edits, E, { caret: { src: c.to, after: true }, text: 'same' })
  if (r.ok && kind === 'link' && !linkLands(r.next, r.inserted[0]!.from, href ?? '')) return fail('check')
  return r
}

/** 入れた後を読み直して、`href` が入れた値か（8.5 の 6）。 */
function linkLands(next: string, at: number, href: string): boolean {
  const tag = readStrictOpenTag(next, at)
  const v = tag?.attrs.find((a) => a.name === 'href')?.value
  return tag?.name === 'a' && tag.attrs.length === 1 && v != null && decodeRun(v)?.text === safeSlideLink(href)
}

/**
 * 印を外す（押されている時。幅は無くてもよい）: 一番内のその種類の要素 M の開きタグ（属性ごと）と閉じタグを消す。M のすぐ外・
 * すぐ内に、同じ種類が隙間なく重なっていれば、それも消す（同時に付けた二重。d13）。
 */
export function planRemoveMark(src: string, anchor: TagAnchor, sel: StructSel, kind: MarkKind): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null) return fail('cross_runs')
  const m = markAncestor(c, kind)
  if (m < 0) return fail('none')
  const same = (k: number) => MARK_TAGS[kind].includes(c.nodes[k]!.name)
  const take = [m]
  // 外へ
  for (let k = m; ; ) {
    const p = c.nodes[k]!.parent
    if (p < 0 || p === c.e || !same(p)) break
    const P = c.nodes[p]!
    const K = c.nodes[k]!
    if (P.openEnd !== K.start || K.end !== P.closeStart) break
    take.push(p)
    k = p
  }
  // 内へ
  for (let k = m; ; ) {
    const kids = children(c.nodes, k)
    if (kids.length !== 1 || !same(kids[0]!)) break
    const K = c.nodes[k]!
    const C = c.nodes[kids[0]!]!
    if (C.start !== K.openEnd || C.end !== K.closeStart) break
    take.push(kids[0]!)
    k = kids[0]!
  }
  const edits: TextEdit[] = []
  for (const k of take) {
    const n = c.nodes[k]!
    if (!n.closed) return fail('check')
    edits.push({ from: n.start, to: n.openEnd, insert: '' }, { from: n.closeStart, to: n.end, insert: '' })
  }
  const E = c.nodes[c.e]!
  return finish(src, 'unmark', edits, E, { caret: c.to === null ? null : { src: c.to }, text: 'same' })
}

/**
 * リンク（板の URL の欄）: リンクの中なら、`href` を丸ごと入れ替える（`url` が null なら外す）。外なら、付ける。
 * 入れ替えは planTagEdit（8.5 の 7。R1 には当てない）。
 */
export function planLink(src: string, anchor: TagAnchor, sel: StructSel, url: string | null): StructResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  if (c.run === null) return fail('cross_runs')
  const a = markAncestor(c, 'link')
  if (a < 0) return url === null ? fail('none') : planAddMark(src, anchor, sel, 'link', url)
  if (url === null) return planRemoveMark(src, anchor, sel, 'link')
  const v = safeSlideLink(url)
  if (!v) return fail('link_url')
  const A = c.nodes[a]!
  const p = planTagEdit(src, anchorOfNode(A), { attrs: { href: v } })
  if (!p.ok) return fail(p.reason === 'value' ? 'link_url' : 'check')
  const E = c.nodes[c.e]!
  return finish(src, 'link_edit', p.edits, E, { caret: c.to === null ? null : { src: c.to }, text: 'same' })
}

// ---------------------------------------------------------------------------------------------------------------------
// キー（8.5 の 2 の表。上から、当たった最初の1つ）

export type StructKey = 'enter' | 'shift_enter' | 'back_edge' | 'del_edge' | 'tab' | 'shift_tab'

/** キーの結果: 計画、断り、または次・前のセルへ（ソースは変えない。`run` は区間の番号）。 */
export type KeyResult = StructResult | { ok: true; op: 'cell'; run: number | null }

/** 知らないキーは捨てる（J13）。 */
export function planKey(
  src: string,
  anchor: TagAnchor,
  sel: StructSel,
  key: StructKey,
  opts: StructOptions = {},
): KeyResult {
  const c = resolve(src, anchor, sel)
  if (isFail(c)) return c
  const ch = chain(c.nodes, c.e)
  const li = ch.find((k) => c.nodes[k]!.name === 'li')
  switch (key) {
    case 'enter': {
      if (li !== undefined) return planAddItem(src, anchor, sel, opts)
      const E = c.nodes[c.e]!
      if (E.name === 'p' && noAttrs(src, E)) return planSplitParagraph(src, anchor, sel)
      return fail('none')
    }
    case 'shift_enter':
      return planInsertBreak(src, anchor, sel)
    case 'back_edge': {
      const br = planRemoveBreak(src, anchor, sel, 'back')
      if (br.ok) return br
      if (li !== undefined) {
        const r = planRemoveItem(src, anchor, opts)
        if (r.ok || r.reason !== 'none') return r
      }
      return planRemoveEmptyParagraph(src, anchor)
    }
    case 'del_edge':
      return planRemoveBreak(src, anchor, sel, 'forward')
    case 'tab':
    case 'shift_tab': {
      const cell = ch.find((k) => CELLS.has(c.nodes[k]!.name))
      // 両方の中なら、近い方（E に近い祖先）
      const useCell = cell !== undefined && (li === undefined || ch.indexOf(cell) < ch.indexOf(li))
      if (useCell) {
        const r = nextCell(src, anchor, key === 'tab' ? 1 : -1, opts)
        if (isFail(r)) return r
        return { ok: true, op: 'cell', run: r }
      }
      if (li !== undefined)
        return key === 'tab' ? planIndent(src, anchor, sel, opts) : planOutdent(src, anchor, sel, opts)
      return fail('none')
    }
    default:
      return fail('none')
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 内部の部品を、後始末・貼り付けに渡す

/** @internal html-struct-cleanup.ts・html-paste.ts が使う。 */
export const structInternals = {
  resolve,
  finish,
  chain,
  children,
  descendants,
  innermost,
  isEmptyNode,
  noAttrs,
  listCtx,
  textSegments,
  textDiff,
  hasDirectText,
  isFail,
  fail,
  underAny,
  markAncestor,
  LISTS,
  CELLS,
  BLOCK,
}
export type { Ctx as StructCtx, FinishOpts as StructFinishOpts }
