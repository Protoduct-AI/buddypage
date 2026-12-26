// 同時の直しで崩れた時の後始末（SPEC_slides_ext_v03 8.5 の 9）と、取り消した後の確かめ（8.5 の 8）。TJ-9a の純粋な関数。
//
// 書いた人の画面（TJ-9b）が、操作の後 30 秒、自分の入れた塊（頭と末尾の相対位置）・消した所（相対位置）と文字・S の頭を覚え、
// ほかの人の直しが届くたびに、今の位置に直してから `cleanupPlan` を呼ぶ。返すのは、自分の入れた文字を消す・自分の消した文字を
// 戻す差か、自分の操作を取り消す合図だけ（相手の文字は消さない）。

import { applyEdits, type TextEdit, walkHtml } from './html-tags'
import {
  INSERT_ONLY_OPS,
  R1_OPS,
  REMOVE_OPS,
  REPLACE_OPS,
  type StructOp,
  type StructPlan,
  structNodes,
  tableShape,
} from './html-struct'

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

/**
 * 釣り合いの崩れの数（ゆるく数える）: 対の無い閉じタグ・閉じていない開きタグ・HTML の `<div/>`・閉じていない生の文字の要素・
 * 名前の無いタグ（`<>`・`</>`）。0 なら、文書全体が釣り合う。後始末は「崩れが、操作の直後より増えていないこと」で見る
 * （文書のほかの所が、もともと崩れていても動けるように）。
 */
export function brokenCount(src: string): number {
  let n = 0
  const st: string[] = []
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (src[t.end - 1] !== '>') {
        n++
        return undefined
      }
      if (t.closing) {
        const k = st.lastIndexOf(t.name)
        if (k < 0) n++
        else {
          n += st.length - 1 - k
          st.length = k
        }
        return undefined
      }
      if (t.rawEnd !== undefined) {
        if (!t.rawClosed) n++
        return undefined
      }
      if (VOID_EL.has(t.name) && !t.foreign) return undefined
      if (t.selfClose) {
        if (!(t.foreign || t.name === 'svg' || t.name === 'math')) n++
        return undefined
      }
      st.push(t.name)
      return undefined
    },
  )
  const bare = src.replace(/<!--[\s\S]*?-->/g, '').match(/<\/?>/g)
  return n + st.length + (bare?.length ?? 0)
}

const NO_TEXT_UNDER = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'ul', 'ol'])

/** 文字を置けない所（`table`・`thead`・`tbody`・`tfoot`・`tr`・`ul`・`ol` の直下）の、空白でない文字の区間。 */
export function strayText(src: string): Array<{ start: number; end: number }> {
  const nodes = structNodes(src)
  const out: Array<{ start: number; end: number }> = []
  walkHtml(src, (s, e) => {
    if (src.slice(s, e).trim() === '') return undefined
    let p = -1
    for (let i = 0; i < nodes.length && nodes[i]!.start < s; i++) {
      const n = nodes[i]!
      if (n.openEnd <= s && e <= n.closeStart) p = i
    }
    if (p >= 0 && NO_TEXT_UNDER.has(nodes[p]!.name)) out.push({ start: s, end: e })
    return undefined
  })
  return out
}

/**
 * 取り消した後の確かめ（8.5 の 8）: 取り消し・やり直しの前（`before`）と後（`after`）のソースで、(i) 文字を置けない所の文字が
 * 増えた、(ii) 釣り合いの崩れが増えた、のどちらかなら true（画面は、すぐ逆の操作で元に戻す）。
 */
export function undoBroke(before: string, after: string): boolean {
  return strayText(after).length > strayText(before).length || brokenCount(after) > brokenCount(before)
}

// ---------------------------------------------------------------------------------------------------------------------
// 後始末

/** 自分の入れた塊（今の位置。`head`・`tail` は頭と末尾の字の位置。相対位置が読めなければ null）。 */
export interface CleanupPiece {
  head: number | null
  tail: number | null
  text: string
}

/** 自分の消した文字（今の位置。消した所の相対位置から直した数）。 */
export interface CleanupRemoved {
  at: number | null
  text: string
}

export interface CleanupInput {
  /** 今のソース（ほかの人の直しが入った後）。 */
  src: string
  op: StructOp
  pieces: readonly CleanupPiece[]
  removed: readonly CleanupRemoved[]
  /** S の開きタグの頭（今の位置。S が消えた・読めなければ null）と、操作の直後の名前（スライド全体なら ''）。 */
  scope: { head: number | null; name: string }
  /** 操作の直後の崩れの数（`brokenCount(plan.next)`。`rememberPlan` が数える）。 */
  base: number
  /** 自分の操作が、取り消しの一番上の歩か（R4）。 */
  topOfUndo: boolean
}

export type CleanupRule = 'R1' | 'R2' | 'R3' | 'R4' | 'R5'

export type CleanupResult =
  /** 行うことは無い（`wait` = R1 の前の人。相手の画面が消す）。 */
  | { kind: 'none'; wait?: true }
  /** 1回の取引で当てる差（位置は今のソース）。`step` は R3 の (1)(2)。 */
  | { kind: 'edits'; rule: CleanupRule; step?: 1 | 2; edits: TextEdit[]; next: string }
  /** 自分の操作を取り消す（R4）。 */
  | { kind: 'undo'; rule: 'R4' }
  /** 触らず案内する（R3 でどちらも釣り合わない・R4 で一番上でない）。 */
  | { kind: 'leave'; rule: 'R3' | 'R4' }

/** 計画から、後始末に要る覚えの元（相対位置を作る位置）を取り出す。`next` は当てた後のソース。 */
export function rememberPlan(plan: StructPlan): {
  op: StructOp
  pieces: Array<{ head: number; tail: number; text: string }>
  /** `was` は当てる前のソースの位置（ここで相対位置を作る）。 */
  removed: Array<{ was: number; text: string }>
  scope: { head: number; name: string }
  base: number
} {
  return {
    op: plan.op,
    pieces: plan.inserted.map((p) => ({ head: p.from, tail: p.to - 1, text: p.text })),
    removed: plan.removed.map((r) => ({ was: r.was, text: r.text })),
    scope: { head: plan.scope.from, name: plan.scope.name },
    base: brokenCount(plan.next),
  }
}

interface PieceState {
  alive: boolean
  head: number
  tail: number
  before: boolean
  after: boolean
}

const TAG_ONLY = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*)?>$/

/** 塊が、隙間なく隣に同じ塊を持つか（包むタグは、同じ名前の開き・閉じタグなら同じと見る。リンクの URL は問わない）。 */
function pieceState(src: string, p: CleanupPiece): PieceState {
  const dead = { alive: false, head: -1, tail: -1, before: false, after: false }
  if (p.head === null || p.tail === null || p.tail - p.head + 1 !== p.text.length) return dead
  if (src.slice(p.head, p.tail + 1) !== p.text) return dead
  const h = p.head
  const t = p.tail + 1
  let before = src.slice(Math.max(0, h - p.text.length), h) === p.text
  let after = src.slice(t, t + p.text.length) === p.text
  const tm = TAG_ONLY.exec(p.text)
  if (tm && (!before || !after)) {
    const same = (s: string) => {
      const m = TAG_ONLY.exec(s)
      return m !== null && m[1] === tm[1] && m[2]!.toLowerCase() === tm[2]!.toLowerCase()
    }
    if (!before && src[h - 1] === '>') {
      const s = src.lastIndexOf('<', h - 1)
      if (s >= 0) before = same(src.slice(s, h))
    }
    if (!after && src[t] === '<') {
      const e = src.indexOf('>', t)
      if (e >= 0) after = same(src.slice(t, e + 1))
    }
  }
  return { alive: true, head: h, tail: p.tail, before, after }
}

/**
 * 隙間なく続く自分の塊を1つの組として見て、組の隣に同じ組があれば、組の塊の全部に「隣に同じ物がある」を付ける。
 * 段落をリストに変える差（8.5 の 9 の決め 3）は、開きタグの中に `ul` と `><li` を続けて入れる。2人が同時に変えると
 * `<ul><liul><li>` と組ごとに並ぶので、塊を1つずつ見ても二重が分からない。
 */
function groupStates(src: string, states: PieceState[]): void {
  const alive = states.filter((s) => s.alive).sort((a, b) => a.head - b.head)
  let i = 0
  while (i < alive.length) {
    let j = i
    while (j + 1 < alive.length && alive[j + 1]!.head === alive[j]!.tail + 1) j++
    if (j > i) {
      const h = alive[i]!.head
      const t = alive[j]!.tail + 1
      const text = src.slice(h, t)
      const before = src.slice(Math.max(0, h - text.length), h) === text
      const after = src.slice(t, t + text.length) === text
      for (let k = i; k <= j; k++) {
        alive[k]!.before ||= before
        alive[k]!.after ||= after
      }
    }
    i = j + 1
  }
}

/** 自分の生きた塊を消す差。 */
function dropEdits(states: readonly PieceState[]): TextEdit[] {
  return states.filter((s) => s.alive).map((s) => ({ from: s.head, to: s.tail + 1, insert: '' }))
}

/** 自分の消した文字を戻す差（消した所に入れる。同じ位置では、消してから入れる）。 */
function restoreEdits(removed: readonly CleanupRemoved[]): TextEdit[] {
  return removed.filter((r) => r.at !== null && r.text !== '').map((r) => ({ from: r.at!, to: r.at!, insert: r.text }))
}

/** 差を当てる（重なれば null）。 */
function preview(src: string, edits: readonly TextEdit[]): string | null {
  try {
    return applyEdits(src, edits)
  } catch {
    return null
  }
}

const PARENT_OF: Readonly<Record<string, ReadonlySet<string>>> = {
  li: new Set(['ul', 'ol']),
  tr: new Set(['table', 'thead', 'tbody', 'tfoot']),
  td: new Set(['tr']),
  th: new Set(['tr']),
}

/** 文字を持つ塊（段落・項目・セルなど）。S がこれで、頭が消え、自分の塊がもうどれの中にも無ければ「S が消えた」。 */
const TEXT_BLOCK = new Set([
  'p',
  'li',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'dt',
  'dd',
  'figcaption',
  'caption',
  'summary',
])

/** 段落をリストに変える操作（S の元の名前は `p`）。 */
const TO_LIST_OPS: ReadonlySet<string> = new Set(['to_list', 'rule_list'])

/** タグと注釈を外して、空白でない字が残るか。 */
function hasText(html: string): boolean {
  return (
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, '')
      .trim() !== ''
  )
}

/** 塊の中の、自分の塊を除いた文字（タグを外し、空白を詰めた物）。 */
function otherText(src: string, from: number, to: number, states: readonly PieceState[]): string {
  let s = ''
  let k = from
  const mine = states.filter((x) => x.alive && x.head >= from && x.tail < to).sort((a, b) => a.head - b.head)
  for (const m of mine) {
    if (m.head < k) continue
    s += src.slice(k, m.head)
    k = m.tail + 1
  }
  s += src.slice(k, to)
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .trim()
}

/**
 * R2: S が消えた（包んだ段落が、中の字ごと消えた）。または、入れた要素（項目・行・セル）が、置いた親の種類の直下に無い。
 * 「S が消えた」は、S の開きタグの字が消え、かつ、自分の生きた塊が、文字を持つ塊のどれの中にも無いか、いちばん内の
 * 文字を持つ塊に、自分の塊のほかの文字が残っていないこと。後の枝は、自分の塊が字を持たない（タグだけの）時に限る（li・blockquote・td の中の段落が消えた時も当たる。相手が段落を
 * リストに変えただけなら、項目に S の文字が残るので当たらない＝10.6 の f8 の釣り合う順・f3）。
 */
function misplaced(src: string, input: CleanupInput, states: readonly PieceState[]): boolean {
  const { head, name } = input.scope
  const nodes = structNodes(src)
  // 段落をリストに変えた時、S は元は段落（覚えの名前は新しい `ul`・`ol`）。決め 3 の差はタグの内側にしか書かないので、
  // 段落がタグごと切り取られると、字の屑（`ul><lili></ul`）だけが残り、要素の形では見つからない。
  const textBlock = TEXT_BLOCK.has(name) || TO_LIST_OPS.has(input.op)
  if (textBlock && (head === null || src[head] !== '<')) {
    const gone = (s: PieceState) => {
      let inner = -1
      for (let k = 0; k < nodes.length; k++) {
        const n = nodes[k]!
        if (TEXT_BLOCK.has(n.name) && n.openEnd <= s.head && s.head <= n.closeStart) inner = k
      }
      if (inner < 0) return true
      // 字を持つ塊は、文字を持つ塊の中にあれば置き場がある（空の段落に貼る ∥ 相手がリストに変える、で貼った字を消さない）。
      if (hasText(src.slice(s.head, s.tail + 1))) return false
      const n = nodes[inner]!
      return otherText(src, n.openEnd, n.closeStart, states) === ''
    }
    if (states.some((s) => s.alive && gone(s))) return true
  }
  for (let k = 0; k < states.length; k++) {
    const s = states[k]!
    if (!s.alive) continue
    for (const n of nodes) {
      if (n.start < s.head || n.start > s.tail) continue
      const want = PARENT_OF[n.name]
      if (!want) continue
      const parent = n.parent >= 0 ? nodes[n.parent]!.name : ''
      if (!want.has(parent)) return true
    }
  }
  return false
}

/** R5: 自分の足した行のセルの数を、ほかの行（全部同じ数）に合わせる差。 */
function rowFix(src: string, states: readonly PieceState[]): TextEdit[] | null {
  const nodes = structNodes(src)
  const mine = states.find((s) => s.alive && src.startsWith('<tr', s.head))
  if (!mine) return null
  const tr = nodes.findIndex((n) => n.start === mine.head && n.name === 'tr')
  if (tr < 0) return null
  let t = nodes[tr]!.parent
  while (t >= 0 && nodes[t]!.name !== 'table') t = nodes[t]!.parent
  if (t < 0) return null
  const shape = tableShape(src, nodes, t)
  if (shape.ok || shape.reason !== 'table_uneven' || !shape.rows) return null
  const row = shape.rows.find((r) => r.tr === tr)
  const others = shape.rows.filter((r) => r.tr !== tr)
  if (!row || !others.length) return null
  const want = others[0]!.cells.length
  if (others.some((r) => r.cells.length !== want)) return null
  const have = row.cells.length
  if (have < want) {
    const last = row.cells.length ? nodes[row.cells[row.cells.length - 1]!]! : null
    const name = last?.name ?? 'td'
    const at = last ? last.end : nodes[tr]!.openEnd
    return [{ from: at, to: at, insert: `<${name}></${name}>`.repeat(want - have) }]
  }
  // 多い: 自分の入れた空のセルを、末から消す
  const out: TextEdit[] = []
  for (let i = row.cells.length - 1; i >= 0 && out.length < have - want; i--) {
    const c = nodes[row.cells[i]!]!
    const empty = c.closed && src.slice(c.openEnd, c.closeStart) === ''
    if (!empty || c.start < mine.head || c.end > mine.tail + 1) return null
    out.push({ from: c.start, to: c.end, insert: '' })
  }
  return out.length === have - want ? out : null
}

/**
 * 相手だけが作った崩れの数: 自分の操作を外した形（自分の塊を消した物と、さらに消した文字を戻した物）の、少ない方。
 * どちらの形にも残る崩れは、自分の操作から来ていない。塊の位置が1つでも読めなければ 0（誰の崩れか分からない）。
 */
function othersBroken(src: string, input: CleanupInput, states: readonly PieceState[]): number {
  if (states.some((s) => !s.alive)) return 0
  const drop = dropEdits(states)
  let n = Number.POSITIVE_INFINITY
  for (const e of [drop, [...drop, ...restoreEdits(input.removed)]]) {
    const x = preview(src, e)
    if (x !== null) n = Math.min(n, brokenCount(x))
  }
  return Number.isFinite(n) ? n : 0
}

/**
 * 後始末（8.5 の 9）。R1 → R2 → R3 → R4 → R5 の順に見て、当たった最初の1つを返す。
 * 「釣り合う」は、崩れの数（`brokenCount`）が、操作の直後（`base`）と、相手だけが作った崩れ（`othersBroken`）の多い方より
 * 増えていないこと（ほかの所の、相手だけの崩れでは、自分は動かない）。
 */
export function cleanupPlan(input: CleanupInput): CleanupResult {
  const { src, op } = input
  const states = input.pieces.map((p) => pieceState(src, p))
  groupStates(src, states)
  const floor = Math.max(input.base, othersBroken(src, input, states))
  const ok = (s: string | null) => s !== null && brokenCount(s) <= floor
  const edits = (rule: CleanupRule, e: TextEdit[], step?: 1 | 2): CleanupResult => {
    const next = preview(src, e)
    if (next === null || e.length === 0) return { kind: 'none' }
    return step ? { kind: 'edits', rule, step, edits: e, next } : { kind: 'edits', rule, edits: e, next }
  }

  // R1 二重（状態を決める操作だけ）
  if (R1_OPS.has(op) && states.length > 0 && states.every((s) => s.alive && (s.before || s.after))) {
    const first = states.reduce((m, s) => (s.head < m.head ? s : m))
    if (!first.before) return { kind: 'none', wait: true }
    const drop = dropEdits(states)
    if (ok(preview(src, drop))) return edits('R1', drop)
    // 釣り合わなければ R1 は行わず、R3 へ
  }

  // R2 置き場が無い（消すと崩れが増えるなら、R3 へ）
  if (states.some((s) => s.alive) && misplaced(src, input, states)) {
    const drop = dropEdits(states)
    if (ok(preview(src, drop))) return edits('R2', drop)
  }

  // R3 崩れた
  if (!ok(src)) {
    const drop = dropEdits(states)
    const replace = REPLACE_OPS.has(op)
    const insertOnly = INSERT_ONLY_OPS.has(op)
    if (!replace && drop.length && ok(preview(src, drop))) return edits('R3', drop, 1)
    if (!insertOnly) {
      const all = [...drop, ...restoreEdits(input.removed)]
      if (all.length && ok(preview(src, all))) return edits('R3', all, 2)
    }
    return { kind: 'leave', rule: 'R3' }
  }

  // R4 消した所に字
  if (REMOVE_OPS.has(op)) {
    const stray = strayText(src)
    const hit = input.removed.some((r) => r.at !== null && stray.some((x) => x.start <= r.at! && r.at! <= x.end))
    if (hit) return input.topOfUndo ? { kind: 'undo', rule: 'R4' } : { kind: 'leave', rule: 'R4' }
  }

  // R5 行の長さ
  if (op === 'add_row') {
    const fix = rowFix(src, states)
    if (fix?.length) return edits('R5', fix)
  }
  return { kind: 'none' }
}
