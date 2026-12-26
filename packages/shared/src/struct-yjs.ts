// テストだけが使う道具（SPEC_slides_ext_v03 10.6 の試しを写した）: 2人の Yjs の文書を別々に直してから合わせ、計画の関数と
// 後始末（`cleanupPlan`）を、実際の相対位置で動かす。本番のコードからは使わない（index から出さない）。

import * as Y from 'yjs'
import { brokenCount, type CleanupInput, type CleanupResult, cleanupPlan, rememberPlan } from './html-struct-cleanup'
import type { StructOp, StructPlan } from './html-struct'
import { htmlRuns } from './html-runs'
import { applyEdits, type TagAnchor, type TextEdit } from './html-tags'

export const OP = 'op'
export const TEXT = (d: Y.Doc) => d.getText('t')
export const S = (d: Y.Doc) => TEXT(d).toString()

export interface Side {
  doc: Y.Doc
  um: Y.UndoManager
}

/** 同じ文字から始まる2人。`ida`・`idb` はクライアントの番号（合わせた時の順を決める）。 */
export function pair(src: string, ida: number, idb: number): [Side, Side] {
  const a = new Y.Doc()
  a.clientID = ida
  const b = new Y.Doc()
  b.clientID = idb
  TEXT(a).insert(0, src)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const um = (d: Y.Doc) => new Y.UndoManager(TEXT(d), { trackedOrigins: new Set([OP]), captureTimeout: 0 })
  return [
    { doc: a, um: um(a) },
    { doc: b, um: um(b) },
  ]
}

/** 2人を合わせる。2人の文字が違えば投げる。 */
export function sync(a: Side, b: Side): string {
  const ua = Y.encodeStateAsUpdate(a.doc)
  const ub = Y.encodeStateAsUpdate(b.doc)
  Y.applyUpdate(a.doc, ub)
  Y.applyUpdate(b.doc, ua)
  const sa = S(a.doc)
  if (sa !== S(b.doc)) throw new Error(`diverged:\n${sa}\n${S(b.doc)}`)
  return sa
}

/** 差を1回の取引で当てる（後ろから。同じ位置は、消してから入れる＝`applyEdits` と同じ結果）。 */
export function put(doc: Y.Doc, edits: readonly TextEdit[], origin: unknown): void {
  const t = TEXT(doc)
  const want = applyEdits(t.toString(), edits)
  const order = edits.map((e, i) => ({ e, i })).sort((x, y) => y.e.from - x.e.from || y.e.to - x.e.to || y.i - x.i)
  doc.transact(() => {
    for (const { e } of order) {
      if (e.to > e.from) t.delete(e.from, e.to - e.from)
      if (e.insert) t.insert(e.from, e.insert)
    }
  }, origin)
  if (t.toString() !== want) throw new Error('put: not the same as applyEdits')
}

/** 人が打つ・消す（取り消しの対象にしない）。 */
export const typeAt = (s: Side, at: number, text: string) => put(s.doc, [{ from: at, to: at, insert: text }], 'type')
export const cut = (s: Side, from: number, to: number) => put(s.doc, [{ from, to, insert: '' }], 'type')

/** 操作の後に覚える物（画面が 30 秒覚える。8.5 の 9）。 */
export interface Memory {
  op: StructOp
  pieces: Array<{ head: Y.RelativePosition; tail: Y.RelativePosition; text: string }>
  removed: Array<{ at: Y.RelativePosition; text: string }>
  scope: { head: Y.RelativePosition | null; name: string }
  base: number
}

/** 計画を当てて（取り消しの対象）、覚える。 */
export function act(s: Side, plan: StructPlan | { ok: false; reason: string }): Memory {
  if (!plan.ok) throw new Error(`plan failed: ${plan.reason}`)
  const t = TEXT(s.doc)
  const r = rememberPlan(plan)
  const removed = r.removed.map((x) => ({ at: Y.createRelativePositionFromTypeIndex(t, x.was), text: x.text }))
  put(s.doc, plan.edits, OP)
  if (t.toString() !== plan.next) throw new Error('act: next differs')
  const rel = (i: number) => Y.createRelativePositionFromTypeIndex(t, i)
  return {
    op: r.op,
    pieces: r.pieces.map((p) => ({ head: rel(p.head), tail: rel(p.tail), text: p.text })),
    removed,
    scope: { head: r.scope.name ? rel(r.scope.head) : null, name: r.scope.name },
    base: r.base,
  }
}

/** 覚えた相対位置を、今の位置に直す（S の頭の字が消えていれば null）。 */
export function inputOf(s: Side, m: Memory, topOfUndo = true): CleanupInput {
  const abs = (rp: Y.RelativePosition) => Y.createAbsolutePositionFromRelativePosition(rp, s.doc)?.index ?? null
  let head: number | null = null
  if (m.scope.head) {
    const id = m.scope.head.item
    const item = id ? Y.getItem(s.doc.store, id) : null
    head = item && !item.deleted ? abs(m.scope.head) : null
  }
  return {
    src: S(s.doc),
    op: m.op,
    pieces: m.pieces.map((p) => ({ head: abs(p.head), tail: abs(p.tail), text: p.text })),
    removed: m.removed.map((r) => ({ at: abs(r.at), text: r.text })),
    scope: { head, name: m.scope.name },
    base: m.base,
    topOfUndo,
  }
}

export const cleanupOf = (s: Side, m: Memory, top = true): CleanupResult => cleanupPlan(inputOf(s, m, top))

/** 後始末を当てる（差は取り消しの対象にしない。`undo` は取り消す）。 */
export function runCleanup(s: Side, r: CleanupResult): void {
  if (r.kind === 'edits') put(s.doc, r.edits, 'cleanup')
  else if (r.kind === 'undo') s.um.undo()
}

/** 結果の短い名（`R3(1)`・`R1`・`wait`・`none`・`undo` など）。 */
export function label(r: CleanupResult): string {
  if (r.kind === 'none') return r.wait ? 'wait' : 'none'
  if (r.kind === 'edits') return r.step ? `${r.rule}(${r.step})` : r.rule
  if (r.kind === 'undo') return 'R4:undo'
  return `${r.rule}:leave`
}

/** 2人の後始末を、合わせた同じ文字の上で同時に計算して当て、もう一度合わせる（10.6 の「2人の画面が同時に後始末」）。 */
export function cleanBoth(
  a: Side,
  ma: Memory | null,
  b: Side,
  mb: Memory | null,
): { ra: string | null; rb: string | null; after: string } {
  const ra = ma ? cleanupOf(a, ma) : null
  const rb = mb ? cleanupOf(b, mb) : null
  if (ra) runCleanup(a, ra)
  if (rb) runCleanup(b, rb)
  return { ra: ra && label(ra), rb: rb && label(rb), after: sync(a, b) }
}

/** 開きタグの位置（`find` の `nth` 番め）から、計画の関数の `TagAnchor` を作る。 */
export function anchorAt(src: string, find: string, nth = 0): TagAnchor {
  let i = -1
  for (let k = 0; k <= nth; k++) {
    i = src.indexOf(find, i + 1)
    if (i < 0) throw new Error(`no ${find}`)
  }
  const m = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(src.slice(i))
  if (!m) throw new Error(`not a tag: ${find}`)
  return { head: i, tail: src.indexOf('>', i), name: m[1]!.toLowerCase() }
}

/** `text` を含む文字の区間の中の選び（`off`〜`to` は `text` の頭から数える）。 */
export function selIn(src: string, text: string, off: number, to = off): { run: number; from: number; to: number } {
  const runs = htmlRuns(src, { empty: true })
  const r = runs.findIndex((x) => x.text?.includes(text))
  if (r < 0) throw new Error(`no run with ${text}`)
  const o = runs[r]!.text!.indexOf(text)
  return { run: r, from: o + off, to: o + to }
}

export const at = (s: string, f: string, n = 0) => {
  let i = -1
  for (let k = 0; k <= n; k++) {
    i = s.indexOf(f, i + 1)
    if (i < 0) throw new Error(`no ${f}`)
  }
  return i
}

export const balanced = (s: string) => brokenCount(s) === 0
export const ORDERS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [2, 1],
]
