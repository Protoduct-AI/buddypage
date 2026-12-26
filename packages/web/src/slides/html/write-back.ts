// 枠の中で直した文字を、ソース（部屋の Y.Text）に戻す（TG-6。SPEC_slides_ext_v02 の 4.3 の 6）。React を使わない。
//
// - 描く時（`anchorRuns`）: 枠へ渡す写しを作るのと同じ同期の処理の中で、文字の区間ごとに、始まりの位置を Yjs の相対位置で
//   覚える（向きは既定＝始まりの字に付く）。覚えは、その描きの `seq` と組にする。終わりは追わない（自分の書き戻しで伸びる）。
// - `text` を受けた時（`writeBack`）: 次の4つを全部満たした時だけ入れる。
//   1. `seq` が、覚えの `seq` と同じ。
//   2. 覚えた相対位置を、今の位置に直せる（同じ Y.Text の中）。
//   3. 今のソースを読み直すと、ちょうどその位置から始まる文字の切れ目がある（空・空白だけの切れ目も数える）。
//   4. その切れ目の文字が「前の文字」と同じ（`runTextEdit` が見る。入れた後の形も、入れる前に確かめる）。
//   差は1回の transact で入れ、入れた直後に、その区間の始まりの相対位置を取り直す（続けて頭に打つ・全部消して打ち直す）。
// - 入れない時は、ソースを変えない（画面が「ソースの欄で直してください」と、打った文字を見せる）。
//
// 開きタグの宣言（TJ-4。8.2）: 描く時に、印つきの開きタグごとに頭 `<` と末尾 `>` の相対位置を覚え（`anchorTags`）、書く時に今の
// 位置に直して `planTagEdit` に渡す（条件が1つでも外れれば入れない）。差は1回の取引で当てる。入れた文字は 30 秒覚え、
// タグの外に残ったら自分で消す（`sweepResidue`。c5・c9）。
import {
  applyEditsWith,
  findResidue,
  htmlRuns,
  isEditableRun,
  type MarkedTag,
  planTagEdit,
  runTextEdit,
  type TagAnchor,
  type TagChange,
  type TagEditFailure,
} from '@app/shared'
import { MAX_HTML_BYTES } from '@app/slides'
import * as Y from 'yjs'

/** その描きの、文字の区間の始まりの覚え（区間の番号 → 相対位置）。番号は `htmlRuns(src)` の添え字（写しの印と同じ）。 */
export interface RunAnchors {
  seq: number
  starts: Map<number, Y.RelativePosition>
}

export interface TextEdit {
  seq: number
  run: number
  before: string
  after: string
}

export type WriteBackResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: 'seq' | 'anchor' | 'run' | 'text' | 'too_big' }

/** 描く時の覚え。`src` は、写しを作るのに読んだ、その時の `ytext` の文字（同じ同期の処理の中で呼ぶ）。 */
export function anchorRuns(ytext: Y.Text, src: string, seq: number): RunAnchors {
  const starts = new Map<number, Y.RelativePosition>()
  // 空の区間も数える（`annotateAdjust` の印と同じ数え方。TJ-9b）。
  htmlRuns(src, { empty: true }).forEach((r, n) => {
    if (isEditableRun(r)) starts.set(n, Y.createRelativePositionFromTypeIndex(ytext, r.start))
  })
  return { seq, starts }
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength

/** 1つの `text` を、4つの条件を満たした時だけソースに入れる。入れたら、その区間の覚えを取り直す。 */
export function writeBack(
  ytext: Y.Text,
  anchors: RunAnchors | null,
  edit: TextEdit,
  origin: unknown,
  maxBytes = MAX_HTML_BYTES,
  /** 入れた文字の、当てた後のソースの位置を受ける（決め 2 で自分の字を覚える。TJ-9b）。 */
  onRange?: (from: number, to: number) => void,
): WriteBackResult {
  if (!anchors || edit.seq !== anchors.seq) return { ok: false, reason: 'seq' }
  if (edit.before === edit.after) return { ok: true, changed: false }
  const rel = anchors.starts.get(edit.run)
  const doc = ytext.doc
  if (!rel || !doc) return { ok: false, reason: 'anchor' }
  // 空の区間（TJ-9b）: 区間の文字が無いので、相手が要素を消しても、覚えは隣の空の所へ動き、場合 8 の確かめ（前の文字）が
  // 効かない。覚えの次の字（閉じタグの頭）が消えていたら、消された要素として入れない。
  if (edit.before === '' && rel.item) {
    const next = Y.getItem(doc.store, rel.item)
    if (next.deleted) return { ok: false, reason: 'anchor' }
  }
  const abs = Y.createAbsolutePositionFromRelativePosition(rel, doc)
  if (!abs || abs.type !== ytext) return { ok: false, reason: 'anchor' }
  const src = ytext.toString()
  const at = htmlRuns(src, { blank: true }).find((r) => r.start === abs.index)
  if (!at || at.foreign || at.text === null) return { ok: false, reason: 'run' }
  const change = runTextEdit(src, at, edit.before, edit.after)
  if (!change) return { ok: false, reason: 'text' }
  const grown = change.insert.length - (change.to - change.from)
  if (grown > 0 && src.length * 3 + grown * 3 > maxBytes) {
    const next = src.slice(0, change.from) + change.insert + src.slice(change.to)
    if (utf8Bytes(next) > maxBytes) return { ok: false, reason: 'too_big' }
  }
  doc.transact(() => {
    if (change.to > change.from) ytext.delete(change.from, change.to - change.from)
    if (change.insert) ytext.insert(change.from, change.insert)
    // 取り直す（区間の始まりは変わらない。入れる所は始まりより後か、同じ所）。
    anchors.starts.set(edit.run, Y.createRelativePositionFromTypeIndex(ytext, at.start))
  }, origin)
  onRange?.(change.from, change.from + change.insert.length)
  return { ok: true, changed: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// 開きタグの宣言の書き戻し（TJ-4。SPEC_slides_ext_v03 の 8.2）

/** その描きの、印つきの開きタグの覚え（頭 `<` と末尾 `>` の相対位置。番号 = 印）。 */
export interface TagAnchors {
  seq: number
  tags: Array<{ head: Y.RelativePosition; tail: Y.RelativePosition; name: string }>
}

/** 描く時の覚え（写しを作るのと同じ同期の処理の中で呼ぶ）。`max` 個めから後は覚えない（枠も箱を言わない）。 */
export function anchorTags(ytext: Y.Text, tags: readonly MarkedTag[], seq: number, max: number): TagAnchors {
  return {
    seq,
    tags: tags.slice(0, max).map((t) => ({
      head: Y.createRelativePositionFromTypeIndex(ytext, t.start),
      // 末尾の `>` に付ける（後ろに足した文字で動かない）。
      tail: Y.createRelativePositionFromTypeIndex(ytext, t.end - 1),
      name: t.name,
    })),
  }
}

const absIndex = (ytext: Y.Text, rel: Y.RelativePosition): number | null => {
  const doc = ytext.doc
  if (!doc) return null
  const abs = Y.createAbsolutePositionFromRelativePosition(rel, doc)
  return abs && abs.type === ytext ? abs.index : null
}

/** 覚えを、今のソースの位置に直す（直せなければ頭・末尾が null。`planTagEdit` が断る）。 */
export function tagAnchorNow(ytext: Y.Text, anchors: TagAnchors, el: number): TagAnchor | null {
  const a = anchors.tags[el]
  if (!a) return null
  return { head: absIndex(ytext, a.head), tail: absIndex(ytext, a.tail), name: a.name }
}

/** 入れた文字の覚え（残りかすの後始末。相対位置で頭と末尾）。 */
export interface InsertedPiece {
  from: Y.RelativePosition
  to: Y.RelativePosition
  text: string
  /** 覚えた時刻。 */
  at: number
}

export type TagWriteResult =
  | { ok: true; pieces: InsertedPiece[] }
  | { ok: false; reason: TagEditFailure | 'seq' | 'too_big' }

/** 開きタグの宣言を、条件を満たした時だけ1回の取引で書く（8.2）。 */
export function writeTagStyle(
  ytext: Y.Text,
  anchors: TagAnchors | null,
  seq: number,
  el: number,
  change: TagChange,
  origin: unknown,
  now: number,
  maxBytes = MAX_HTML_BYTES,
): TagWriteResult {
  if (!anchors || anchors.seq !== seq) return { ok: false, reason: 'seq' }
  const doc = ytext.doc
  const anchor = tagAnchorNow(ytext, anchors, el)
  if (!doc || !anchor) return { ok: false, reason: 'anchor' }
  const src = ytext.toString()
  const plan = planTagEdit(src, anchor, change)
  if (!plan.ok) return plan
  if (plan.next.length > src.length && utf8Bytes(plan.next) > maxBytes) return { ok: false, reason: 'too_big' }
  const pieces: InsertedPiece[] = []
  doc.transact(() => {
    applyEditsWith(
      plan.edits,
      (from, len) => ytext.delete(from, len),
      (at, text) => ytext.insert(at, text),
    )
    for (const p of plan.inserted) {
      if (p.to <= p.from) continue
      pieces.push({
        from: Y.createRelativePositionFromTypeIndex(ytext, p.from),
        // 最後の字に付ける（後ろに足された文字で伸びない）。
        to: Y.createRelativePositionFromTypeIndex(ytext, p.to - 1),
        text: p.text,
        at: now,
      })
    }
  }, origin)
  return { ok: true, pieces }
}

/** 残りかすを覚えておく長さ（8.2。仮の値）。 */
export const RESIDUE_KEEP_MS = 30_000

/**
 * 残りかすの後始末（8.2・9.4）: 自分が入れた文字の頭と末尾を `RESIDUE_KEEP_MS` 覚え、それが生きた開きタグの中に無くなったら
 * （同時に要素を消された時など）、自分で消す。消す取引の origin は `origin`（取り消しの対象にしない）。
 */
export function sweepResidue(ytext: Y.Text, pieces: InsertedPiece[], now: number, origin: unknown): InsertedPiece[] {
  const keep = pieces.filter((p) => now - p.at < RESIDUE_KEEP_MS)
  const doc = ytext.doc
  if (!doc || keep.length === 0) return keep
  const src = ytext.toString()
  const edits: Array<{ from: number; to: number; insert: string }> = []
  const left: InsertedPiece[] = []
  for (const p of keep) {
    const from = absIndex(ytext, p.from)
    const last = absIndex(ytext, p.to)
    const edit = findResidue(src, { from, to: last === null ? null : last + 1, text: p.text })
    if (edit) edits.push(edit)
    else left.push(p)
  }
  if (edits.length) {
    // 重なる差は当てない（同じ所を2回消さない）。
    edits.sort((a, b) => a.from - b.from)
    const safe = edits.filter((e, i) => i === 0 || e.from >= (edits[i - 1] as { to: number }).to)
    doc.transact(() => {
      applyEditsWith(
        safe,
        (from, len) => ytext.delete(from, len),
        (at, text) => ytext.insert(at, text),
      )
    }, origin)
  }
  return left
}
