// 枠の中で文字を直す、本体の側の受け口（TG-6。SPEC_slides_ext_v02 の 4.3 の 6〜8、v03 の 6.2）。React を使わない。
//
// - 描く（`annotate(seq)`）: 今のソースを読み、印つきの写し（`annotateAdjust`）と書き戻しの覚え（`anchorRuns`）を、同じ同期の
//   処理の中で作る。
// - 直す間（`text_start` を送ってから `text_end` まで）は、その枠を描き直さない（`held`）。自分の書き戻しも、相手の直しも、
//   ためておく。
//   - 自分の直しだけなら、`text_end` で描き直す。
//   - 相手・エージェントの直しが入ったら、「ほかの人が直しました」の印を出し、`busy` が off になってから 1.5 秒静かな時、
//     または最初の直しから 60 秒たった時に描き直す（4.3 の 7。描き直すと枠の直しは知らせずに終わる）。焦点が外れた時は
//     `text_end` が来る。
// - `text`: `writeBack` で入れる（origin は `HTML_INPLACE`）。入れなければ、ソースは変えず、案内と打った文字（2,000 字まで）を
//   出して、すぐ描き直す（4.3 の 6 の「入れない時」）。
// - 取り消し・やり直し: その1枚の、この画面で直した分だけを戻す `Y.UndoManager`（4.3 の 8。ソースの欄は textarea の素の
//   取り消しのままなので、共用にはしていない）。1回の直し（`start` から終わりまで）を1歩にする（時間でまとめない）。
//   枠からの `key` でも、覆いのキーでも、戻した後に描き直す。
// - 微調整（TJ-4。v03 の 8.2）: 描く時に、印つきの開きタグの頭と末尾も覚える（直近の3つの描きの分。キーを続けて押す間に、
//   次の描きが送られても、写した描きの覚えで書けるように）。書くのは `writeTag`（同じ UndoManager。1回の書き込みを1歩に）。
//   引いている間・続けて押している間（`hold`）も、描き直さない。入れた文字は 30 秒覚え、残りかすを自分で消す。
// - 微調整、その2（TJ-5。v03 の 4.4・8.2・7.3）: 消す・複製・足す・グラフの数字を、同じ UndoManager の1歩で書く（1回の取引）。
//   要素を丸ごと入れた文字は、残りかすとして覚えない（タグの外にあるのが正しいので、後始末で消してしまうため）。書いた後は
//   すぐ描き直す（ためている間を除く）。
// - 枠とキー（TJ-9b。v03 の 6.2・8.5・9.4）: 枠の `sel` を覚え、構造を変える `key` を受けたら、確かめ → 計画 → 1回の取引・
//   取り消しの1歩で書く → 描き直し、新しいカーソルの要素と区間を `resume` で渡す（画面が `text_start` を送る）。次・前の
//   セルはソースを変えない。書いた後 30 秒、入れた塊・消した所・S の頭を覚え、ほかの人の直しが届くたびに `cleanupPlan` を
//   呼ぶ。取り消し・やり直しは、文字を置けない所の字が増えたら、すぐ戻す（8.5 の 8）。自分の打った字が、ほかの人の直しで
//   文字を置けない所に出たら、触らず知らせる（8.5 の 9 の決め 2）。
// - 打ちながらの書式・書式を残した貼り付け（TJ-9d。v03 の 8.5 の 10・11）: `rule` は当たらない時・ほかの人の直しを待たせて
//   いる時に何もせず（案内なし）、当たれば構造のキーと同じく書いて、`after_rule` つきで直し直す。その書き込みをすぐ取り消した
//   時は、取り消した後の字の位置で直し直す。`paste` は `validatePaste`（J18）→ 計画 → 同じく書く。後始末は貼った物を消した時に
//   知らせる。
import {
  SLIDE_ADJUST_LIMITS,
  type SlidePasteRaw,
  type SlideTextSel,
  type StructKeyName,
} from '@app/content/slide/protocol'
import {
  annotateAdjust,
  caretToSel,
  type CleanupInput,
  cleanupPlan,
  elementRange,
  htmlRuns,
  type MarkedTag,
  markState,
  planAddMark,
  planDuplicate,
  planKey,
  planPaste,
  planRemove,
  planRemoveMark,
  planRule,
  planTagEdit,
  rememberPlan,
  runOffsetToSource,
  type StructOp,
  type StructOptions,
  type StructPlan,
  type StructReason,
  type StructResult,
  strayText,
  type TagChange,
  undoBroke,
  validatePaste,
} from '@app/shared'
import { MAX_HTML_BYTES } from '@app/slides'
import * as Y from 'yjs'
import { elementTexts } from './adjust'
import { planAppend, planChartText, tooManyCharts } from './ops'
import {
  anchorRuns,
  anchorTags,
  type InsertedPiece,
  RESIDUE_KEEP_MS,
  type RunAnchors,
  sweepResidue,
  type TagAnchors,
  type TagWriteResult,
  tagAnchorNow,
  type TextEdit,
  writeBack,
  type WriteBackResult,
  writeTagStyle,
} from './write-back'

/** その場で直した変更の印（UndoManager が追うのはこれだけ）。 */
export const HTML_INPLACE = Symbol('slide-html-inplace')
/** 相手の直しが入った後、描き直すまで待つ静かな間（4.3 の 7）。 */
export const OTHERS_QUIET_MS = 1500
/** 相手の直しで描き直すのを遅らせる上限（4.3 の 7。仮の値）。 */
export const OTHERS_MAX_MS = 60_000
/** 残りかすを消す取引の印（取り消しの対象にしない）。 */
export const HTML_RESIDUE = Symbol('slide-html-residue')
/** 開きタグの覚えを持っておく描きの数。 */
const TAG_ANCHOR_SEQS = 3
/** 決め 2: 自分の字が文字を置けない所に出たままの時間がこれを越えたら知らせる（R4 の取り消しを待つ。仮の値）。 */
export const STRAY_GRACE_MS = 1500

/** その描きの、印つきの開きタグ（名前と中の文字の頭。番号 = 印）。 */
export interface TagInfo {
  seq: number
  tags: Array<{ name: string; text: string }>
}

/** 構造のキーの知らせ（見える1行。9.4）。 */
export type StructNote =
  | 'othersFirst'
  | 'check'
  | 'undoBlocked'
  | 'merged'
  | 'shapeLeft'
  | 'keptRemove'
  | 'notMarked'
  // 貼り付け（TJ-9d。8.5 の 11）
  | 'othersFirstPaste'
  | 'pasteLossy'
  | 'pasteOver'
  | 'pasteLost'
/** 構造のキーの断り（読み上げだけ。9.4）。 */
export type StructSay = 'listShape' | 'tableShape' | 'noPrevItem' | 'levelMax' | 'needRange' | 'crossRuns' | 'check'

/** 計画の断り → 知らせ（`none`・`sel` は何もしない。文の無い理由は、近い文に寄せた＝報告に書く）。 */
export function reasonNotice(reason: StructReason): { note?: StructNote; say?: StructSay } {
  switch (reason) {
    case 'list_shape':
    case 'outdent_shape':
      return { say: 'listShape' }
    case 'table_shape':
    case 'table_uneven':
    case 'table_max':
      return { say: 'tableShape' }
    case 'no_prev_item':
      return { say: 'noPrevItem' }
    case 'level_max':
      return { say: 'levelMax' }
    case 'need_range':
      return { say: 'needRange' }
    case 'cross_runs':
      return { say: 'crossRuns' }
    case 'check':
    case 'too_big':
      return { note: 'check' }
    case 'none':
    case 'sel':
      return {}
    default:
      return { say: 'check' }
  }
}

/** 構造のキーの結果: 何もしない（`key_none` を返す）、次・前のセルへ（`text_start`）、書いて描き直した。 */
export type KeyOutcome = { kind: 'none' } | { kind: 'cell'; el: number; sel: SlideTextSel } | { kind: 'redraw' }

/** 描き直しの後に、文字を直し直す所（`sel` が null なら、選んだ状態に戻す）。 */
export interface Resume {
  seq: number
  el: number
  sel: SlideTextSel | null
  /** 打ちながらの書式で書いた直後（`text_start` の `after_rule`。TJ-9d）。 */
  afterRule?: true
}

/** 文字を持つ塊を決める時に飛ばす、文の中の要素。 */
const INLINE_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'br',
  'code',
  'em',
  'i',
  'img',
  'kbd',
  'mark',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'u',
])

/** 入れなかった時に見せる文字の上限（4.3 の 6）。 */
export const REJECTED_TEXT_MAX = 2000

export interface InplaceEvents {
  /** 今のソースで描き直してほしい（ためていた分を出す）。 */
  rerender(): void
  /** 入れなかった（打った文字を見せる）。 */
  rejected(after: string, reason: Exclude<WriteBackResult, { ok: true }>['reason']): void
  /** 「ほかの人が直しました」の印。 */
  others(on: boolean): void
  /** 入れた（ロックの見張りなど）。 */
  typed?(): void
  /** 構造のキー・後始末・取り消しの、見える知らせ（TJ-9b）。 */
  note?(note: StructNote): void
  /** 構造のキーの断り（読み上げだけ）。 */
  say?(say: StructSay): void
}

export interface InplaceClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

const realClock: InplaceClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}

/**
 * 要素を丸ごと書く操作（消す・複製・足す・グラフの数字）の結果。`others` = ほかの人がこの要素を変えた（覚えが合わない）、
 * `cannot` = 範囲が厳しく読めない・照らしが合わない、`unbalanced` = 一番外が釣り合っていない（足さない）、
 * `charts` = グラフが上限を越える、`chart` = グラフの文が読めない、`too_big` = 1枚の上限を越える。
 */
export type WholeResult =
  | { ok: true; el?: number }
  | { ok: false; reason: 'others' | 'cannot' | 'unbalanced' | 'charts' | 'chart' | 'too_big' }

const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength

const NONE: KeyOutcome = { kind: 'none' }

/** 構造の操作の覚え（相対位置。8.5 の 9）。`item` は、その操作の取り消しの歩。 */
interface Memo {
  op: StructOp
  pieces: Array<{ head: Y.RelativePosition; tail: Y.RelativePosition; text: string }>
  removed: Array<{ at: Y.RelativePosition; text: string }>
  scope: { head: Y.RelativePosition | null; name: string }
  base: number
  at: number
  item: Y.UndoManager['undoStack'][number] | null
}

export interface Inplace {
  /** 送る直前に呼ぶ（frame.ts の `annotate`）。 */
  annotate(seq: number): string
  /** 描き直しを、ためるか（直している間）。 */
  held(): boolean
  /** 引いている間・続けて押している間（真の間は描き直さない。偽にした時、描き直す）。 */
  hold(on: boolean): void
  /** その描きの開きタグ（名前・文字の頭）。無ければ null。 */
  tags(seq: number): TagInfo | null
  /** その描きの印 `el` の開きタグの、今のソースの位置（`<`）。読めなければ null。 */
  tagStart(seq: number, el: number): number | null
  /** 開きタグの宣言を書く（その描きの覚えで）。 */
  writeTag(seq: number, el: number, change: TagChange): TagWriteResult
  /** 要素を消す（`inside` は枠の言う中の印。ソースの範囲と同じ時だけ）。 */
  removeEl(seq: number, el: number, inside: readonly number[]): WholeResult
  /** 要素を複製する（閉じタグの直後に）。 */
  duplicateEl(seq: number, el: number, inside: readonly number[]): WholeResult
  /** ソースの末尾に要素を足す。`el` は足した要素の、次の描きの印。 */
  append(html: string): WholeResult
  /** グラフの中身を入れ替える。 */
  setChartText(seq: number, el: number, text: string): WholeResult
  /** 書いた後に、ためていなければ描き直す。 */
  redraw(): void
  /** 最後に送った描きの番号（無ければ -1）。書いた後の描きは、これより大きい。 */
  lastSeq(): number
  /** `text_start` を送った（`seq` の描きの、印 `el` の要素）。 */
  start(seq?: number, el?: number): void
  /** 枠の選び（6.2 の `sel`。番号は、その描きの区間の番号）。 */
  sel(seq: number, run: number | null, from: number, to: number): void
  /** 構造を変えるキー（6.2 の `key`。`rule` も）。`opts` は計画の関数の照らし（枠の言う中の印）。 */
  key(seq: number, key: StructKeyName, opts?: StructOptions): KeyOutcome
  /** 書式を残した貼り付け（6.2 の `paste`。`body` は確かめる前）。`cell` は返さない。 */
  paste(seq: number, body: SlidePasteRaw, opts?: StructOptions): KeyOutcome
  /** その描きの後に、文字を直し直す所（1回だけ返す）。 */
  resume(seq: number): Resume | null
  text(edit: TextEdit): void
  busy(on: boolean): void
  /** `text_end` を受けた。 */
  end(): void
  /** 取り消す。書く前のカーソルで直し直す時だけ真。偽なら、枠がためた字を `key_none` で放す。 */
  undo(): boolean
  redo(): void
  canUndo(): boolean
  canRedo(): boolean
  destroy(): void
}

export function createInplace(ytext: Y.Text, events: InplaceEvents, clock: InplaceClock = realClock): Inplace {
  let anchors: RunAnchors | null = null
  let tagAnchors: TagAnchors[] = []
  let tagInfo: TagInfo[] = []
  let pieces: InsertedPiece[] = []
  let sweepTimer: unknown = null
  let adjusting = false
  let editing = false
  let isBusy = false
  /** 相手の直しが入った時刻（無ければ null）。 */
  let othersSince: number | null = null
  let lastActive = 0
  let timer: unknown = null
  let destroyed = false
  const undoManager = new Y.UndoManager(ytext, {
    trackedOrigins: new Set([HTML_INPLACE]),
    captureTimeout: Number.MAX_SAFE_INTEGER,
  })
  /** 今直している要素（`text_start` の描きと印）。 */
  let session: { seq: number; el: number } | null = null
  /** 枠の最後の選び（その描きの番号）。 */
  let lastSel: { seq: number; run: number | null; from: number; to: number } | null = null
  /** 描き直しの後に直し直す所（カーソルと、置けない時に選ぶ要素の頭）。 */
  let resumeAt: { caret: Y.RelativePosition | null; head: Y.RelativePosition | null; afterRule?: true } | null = null
  /** 最後の打ちながらの書式（取り消しの歩と、書く前のソース・カーソル。すぐ取り消した時に、そこで直し直す）。 */
  let lastRule: {
    item: Y.UndoManager['undoStack'][number] | null
    src: string
    caret: number
    head: Y.RelativePosition | null
  } | null = null
  let resumeOut: Resume | null = null
  /** 構造の操作の覚え（8.5 の 9。30 秒）。 */
  let memos: Memo[] = []
  /** 自分の打った字（決め 2。30 秒）。 */
  let typedRanges: Array<{ head: Y.RelativePosition; tail: Y.RelativePosition; at: number; strayAt?: number }> = []
  let cleanTimer: unknown = null
  let strayTimer: unknown = null

  const rel = (i: number) => Y.createRelativePositionFromTypeIndex(ytext, i)
  const absOf = (rp: Y.RelativePosition | null): number | null => {
    const doc = ytext.doc
    if (!rp || !doc) return null
    const a = Y.createAbsolutePositionFromRelativePosition(rp, doc)
    return a && a.type === ytext ? a.index : null
  }

  const stopTimer = () => {
    if (timer !== null) clock.clearTimeout(timer)
    timer = null
  }

  /** ためていた分を出す（直しは、枠の側で知らせずに終わる）。 */
  const release = () => {
    stopTimer()
    undoManager.stopCapturing()
    editing = false
    isBusy = false
    if (othersSince !== null) {
      othersSince = null
      events.others(false)
    }
    events.rerender()
  }

  /** 相手の直しがある時、描き直してよいかを見て、よくなる時刻に見直す。 */
  const check = () => {
    stopTimer()
    if (destroyed || !editing || othersSince === null) return
    const now = clock.now()
    const capAt = othersSince + OTHERS_MAX_MS
    if (now >= capAt) {
      release()
      return
    }
    if (!isBusy) {
      const quietAt = lastActive + OTHERS_QUIET_MS
      if (now >= quietAt) {
        release()
        return
      }
      timer = clock.setTimeout(check, Math.min(quietAt, capAt) - now)
      return
    }
    timer = clock.setTimeout(check, capAt - now)
  }

  /** 残りかすを見る（ほかの人の変更の後。取引の外で）。 */
  const sweepSoon = () => {
    if (pieces.length === 0 || sweepTimer !== null) return
    sweepTimer = clock.setTimeout(() => {
      sweepTimer = null
      if (destroyed) return
      pieces = sweepResidue(ytext, pieces, clock.now(), HTML_RESIDUE)
    }, 0)
  }

  /** 差を1回の取引で当てる（後ろから。同じ位置は、消してから入れる＝`applyEdits` と同じ）。 */
  const put = (edits: StructPlan['edits'], origin: unknown) => {
    const doc = ytext.doc
    if (!doc) return
    const order = edits.map((e, i) => ({ e, i })).sort((x, y) => y.e.from - x.e.from || y.e.to - x.e.to || y.i - x.i)
    doc.transact(() => {
      for (const { e } of order) {
        if (e.to > e.from) ytext.delete(e.from, e.to - e.from)
        if (e.insert) ytext.insert(e.from, e.insert)
      }
    }, origin)
  }

  /** 覚えを今の位置に直す（S の頭の字が消えていれば null）。 */
  const inputOf = (m: Memo): CleanupInput => {
    let head: number | null = null
    const doc = ytext.doc
    if (m.scope.head && doc) {
      const id = m.scope.head.item
      const item = id ? Y.getItem(doc.store, id) : null
      head = item && !item.deleted ? absOf(m.scope.head) : null
    }
    const stack = undoManager.undoStack
    return {
      src: ytext.toString(),
      op: m.op,
      pieces: m.pieces.map((p) => ({ head: absOf(p.head), tail: absOf(p.tail), text: p.text })),
      removed: m.removed.map((r) => ({ at: absOf(r.at), text: r.text })),
      scope: { head, name: m.scope.name },
      base: m.base,
      topOfUndo: m.item !== null && stack[stack.length - 1] === m.item,
    }
  }

  /** ほかの人の直しの後: 後始末（8.5 の 9）と、決め 2 の見張り。 */
  const cleanNow = () => {
    if (destroyed) return
    const now = clock.now()
    memos = memos.filter(
      (m) => now - m.at < RESIDUE_KEEP_MS && m.item !== null && undoManager.undoStack.includes(m.item),
    )
    const notes = new Set<StructNote>()
    let changed = false
    for (const m of [...memos]) {
      const r = cleanupPlan(inputOf(m))
      if (r.kind === 'none') continue
      memos = memos.filter((x) => x !== m)
      if (r.kind === 'edits') {
        put(r.edits, HTML_RESIDUE)
        changed = true
        if (m.op === 'paste' || m.op === 'paste_replace') notes.add('pasteLost')
        else if (r.rule === 'R1') notes.add('merged')
        else if (r.rule === 'R3' && (m.op === 'mark' || m.op === 'rule_mark')) notes.add('notMarked')
      } else if (r.kind === 'undo') {
        if (undoManager.undo() !== null) changed = true
        notes.add('keptRemove')
      } else {
        notes.add(r.rule === 'R4' ? 'keptRemove' : 'shapeLeft')
      }
    }
    // 決め 2: 自分の打った字が、文字を置けない所に出た（触らず知らせる）。出てすぐは、消した人の後始末（R4 の取り消し）で
    // 戻ることがあるので、STRAY_GRACE_MS 出たままなら知らせる。
    typedRanges = typedRanges.filter((t) => now - t.at < RESIDUE_KEEP_MS)
    if (typedRanges.length > 0) {
      const stray = strayText(ytext.toString())
      let wait = false
      const hit = typedRanges.filter((t) => {
        const head = absOf(t.head)
        const tail = absOf(t.tail)
        const out = head !== null && tail !== null && stray.some((x) => x.start <= tail && head < x.end)
        if (!out) {
          t.strayAt = undefined
          return false
        }
        if (t.strayAt === undefined) t.strayAt = now
        if (now - t.strayAt >= STRAY_GRACE_MS) return true
        wait = true
        return false
      })
      if (hit.length > 0) {
        typedRanges = typedRanges.filter((t) => !hit.includes(t))
        notes.add('shapeLeft')
      }
      if (wait && strayTimer === null)
        strayTimer = clock.setTimeout(() => {
          strayTimer = null
          cleanNow()
        }, STRAY_GRACE_MS)
    }
    for (const n of notes) events.note?.(n)
    if (changed) {
      // 打っている間は、相手の直しと同じ道で待つ（すぐ描き直すと、まだ送っていない字と変換中の字が消える）。
      if (editing) othersChanged()
      else redraw()
    }
  }

  const cleanSoon = () => {
    if ((memos.length === 0 && typedRanges.length === 0) || cleanTimer !== null) return
    cleanTimer = clock.setTimeout(() => {
      cleanTimer = null
      cleanNow()
    }, 0)
  }

  /** 描き直しの後に、`caret`（無ければ選ぶ要素の頭 `head`）で直し直す。 */
  const resumeLater = (caret: number | null, head: Y.RelativePosition | null, afterRule = false) => {
    resumeAt = { caret: caret === null ? null : rel(caret), head }
    if (afterRule) resumeAt.afterRule = true
    resumeOut = null
  }

  /** 描く時に、直し直す所を、その描きの印と区間の番号にする。 */
  const placeResume = (seq: number, src: string, tags: readonly MarkedTag[]) => {
    if (!resumeAt) return
    const caret = absOf(resumeAt.caret)
    const head = absOf(resumeAt.head)
    const max = SLIDE_ADJUST_LIMITS.els
    const at = caret === null ? null : caretToSel(src, caret)
    let el = -1
    if (caret !== null && at) {
      for (let k = Math.min(tags.length, max) - 1; k >= 0; k--) {
        const t = tags[k] as MarkedTag
        if (t.start >= caret || INLINE_TAGS.has(t.name)) continue
        const r = elementRange(src, { head: t.start, tail: t.end - 1, name: t.name })
        if (!r) continue
        const close = /<\/[a-zA-Z][^>]*>$/.exec(src.slice(r.openEnd, r.end))
        const closeStart = close ? r.end - close[0].length : r.end
        if (r.openEnd <= caret && caret <= closeStart) {
          el = t.el
          break
        }
      }
    }
    if (el >= 0 && at) {
      resumeOut = { seq, el, sel: { run: at.run, from: at.offset, to: at.offset } }
      if (resumeAt.afterRule) resumeOut.afterRule = true
      return
    }
    const back = head === null ? undefined : tags.find((t) => t.start === head)
    resumeOut = back && back.el < max ? { seq, el: back.el, sel: null } : null
  }

  /** 枠の区間の番号 → 今のソースの区間の番号（`htmlRuns(src, { empty: true })`）。 */
  const runNow = (src: string, n: number): number | null => {
    const at = absOf(anchors?.starts.get(n) ?? null)
    if (at === null) return null
    const k = htmlRuns(src, { empty: true }).findIndex((r) => r.start === at)
    return k < 0 ? null : k
  }

  /** 今のソースの区間の番号 → 枠の区間の番号。 */
  const runFrame = (src: string, k: number): number | null => {
    const r = htmlRuns(src, { empty: true })[k]
    if (!r || !anchors) return null
    for (const [n, rp] of anchors.starts) if (absOf(rp) === r.start) return n
    return null
  }

  const tellFail = (reason: StructReason) => {
    const n = reasonNotice(reason)
    if (n.note) events.note?.(n.note)
    if (n.say) events.say?.(n.say)
  }

  /** 計画を1回の取引・取り消しの1歩で書き、覚え、描き直す（8.5 の 1.6・1.7・9）。 */
  const applyPlan = (plan: StructPlan, head: Y.RelativePosition | null, afterRule = false): KeyOutcome => {
    if (utf8Bytes(plan.next) > MAX_HTML_BYTES) {
      events.note?.('check')
      return NONE
    }
    const r = rememberPlan(plan)
    const removed = r.removed.map((x) => ({ at: rel(x.was), text: x.text }))
    undoManager.stopCapturing()
    put(plan.edits, HTML_INPLACE)
    undoManager.stopCapturing()
    const stack = undoManager.undoStack
    memos = [
      ...memos,
      {
        op: r.op,
        pieces: r.pieces.map((p) => ({ head: rel(p.head), tail: rel(p.tail), text: p.text })),
        removed,
        scope: { head: r.scope.name ? rel(r.scope.head) : null, name: r.scope.name },
        base: r.base,
        at: clock.now(),
        item: stack[stack.length - 1] ?? null,
      },
    ]
    resumeLater(plan.caret, head, afterRule)
    events.typed?.()
    release()
    return { kind: 'redraw' }
  }

  /** 6.2 の確かめ (1)(2)(4) の前半: 今直している描きか。今の選び（その描きの物）と、E の頭の覚え。 */
  const current = (seq: number) => {
    if (destroyed || !editing || !session || session.seq !== seq || !anchors || anchors.seq !== seq) return null
    const sel = lastSel?.seq === seq ? lastSel : null
    const headRel = tagAnchors.find((t) => t.seq === seq)?.tags[session.el]?.head ?? null
    const src = ytext.toString()
    const run = sel && sel.run !== null ? runNow(src, sel.run) : null
    return { E: session.el, sel, headRel, src, run }
  }

  /** 打ちながらの書式（8.5 の 10）。当たらない時・待たせている時は、案内なしで何もしない。 */
  const rule = (seq: number): KeyOutcome => {
    const c = current(seq)
    if (!c || othersSince !== null || !c.sel || c.run === null || c.sel.from !== c.sel.to) return NONE
    const anchor = anchorOf(seq, c.E)
    if (!anchor || anchor.head === null) return NONE
    const plan = planRule(c.src, anchor, { run: c.run, from: c.sel.from, to: c.sel.to })
    if (!plan.ok) return NONE
    const r = htmlRuns(c.src, { empty: true })[c.run]
    const caret = r ? runOffsetToSource(c.src, r, c.sel.to) : null
    const out = applyPlan(plan, c.headRel, true)
    const stack = undoManager.undoStack
    lastRule =
      out.kind === 'redraw' && caret !== null
        ? { item: stack[stack.length - 1] ?? null, src: c.src, caret, head: c.headRel }
        : null
    return out
  }

  const onChange = (_e: Y.YTextEvent, tr: Y.Transaction) => {
    if (destroyed) return
    if (tr.origin !== HTML_INPLACE && tr.origin !== HTML_RESIDUE) sweepSoon()
    if (tr.origin !== HTML_INPLACE && tr.origin !== HTML_RESIDUE && tr.origin !== undoManager) cleanSoon()
    if (!editing) return
    if (tr.origin === HTML_INPLACE || tr.origin === undoManager) return
    othersChanged()
  }

  /** 打っている間に、ほかの人の直し（と、その後始末）が入った。 */
  function othersChanged() {
    if (othersSince === null) {
      othersSince = clock.now()
      events.others(true)
    }
    check()
  }
  ytext.observe(onChange)

  const touch = () => {
    lastActive = clock.now()
  }

  const redraw = () => {
    if (!destroyed && !editing && !adjusting) events.rerender()
  }

  /** その描きの覚えを、今の位置に直す（無ければ null）。 */
  const anchorOf = (seq: number, el: number) => {
    const a = tagAnchors.find((t) => t.seq === seq)
    return a ? tagAnchorNow(ytext, a, el) : null
  }

  /** 覚えが今のソースの生きたタグを指していなければ `others`、指していれば `cannot`。 */
  const missReason = (src: string, anchor: ReturnType<typeof anchorOf>): 'others' | 'cannot' => {
    if (!anchor) return 'others'
    const live = planTagEdit(src, anchor, {})
    return !live.ok && live.reason === 'anchor' ? 'others' : 'cannot'
  }

  /** 1つの差を、1回の取引・取り消しの1歩で当てる（残りかすとしては覚えない）。 */
  const applyWhole = (from: number, to: number, insert: string, src: string): WholeResult => {
    const doc = ytext.doc
    if (!doc) return { ok: false, reason: 'cannot' }
    const grown = insert.length - (to - from)
    if (grown > 0 && utf8Bytes(src) - utf8Bytes(src.slice(from, to)) + utf8Bytes(insert) > MAX_HTML_BYTES)
      return { ok: false, reason: 'too_big' }
    undoManager.stopCapturing()
    doc.transact(() => {
      if (to > from) ytext.delete(from, to - from)
      if (insert) ytext.insert(from, insert)
    }, HTML_INPLACE)
    undoManager.stopCapturing()
    events.typed?.()
    redraw()
    return { ok: true }
  }

  return {
    annotate(seq) {
      const src = ytext.toString()
      const marked = annotateAdjust(src, seq)
      anchors = anchorRuns(ytext, src, seq)
      const max = SLIDE_ADJUST_LIMITS.els
      tagAnchors = [...tagAnchors, anchorTags(ytext, marked.tags, seq, max)].slice(-TAG_ANCHOR_SEQS)
      const texts = elementTexts(src, marked.tags, max)
      const info = { seq, tags: marked.tags.slice(0, max).map((t) => ({ name: t.name, text: texts[t.el] ?? '' })) }
      tagInfo = [...tagInfo, info].slice(-TAG_ANCHOR_SEQS)
      placeResume(seq, src, marked.tags)
      return marked.html
    },
    held: () => editing || adjusting,
    hold(on) {
      if (adjusting === on) return
      adjusting = on
      if (!on && !editing && !destroyed) events.rerender()
    },
    tags: (seq) => tagInfo.find((t) => t.seq === seq) ?? null,
    tagStart(seq, el) {
      const a = tagAnchors.find((t) => t.seq === seq)
      return a ? (tagAnchorNow(ytext, a, el)?.head ?? null) : null
    },
    writeTag(seq, el, change) {
      const a = tagAnchors.find((t) => t.seq === seq) ?? null
      undoManager.stopCapturing()
      const result = writeTagStyle(ytext, a, seq, el, change, HTML_INPLACE, clock.now())
      undoManager.stopCapturing()
      if (result.ok) {
        pieces = [...pieces.filter((p) => clock.now() - p.at < RESIDUE_KEEP_MS), ...result.pieces]
        events.typed?.()
      }
      return result
    },
    removeEl(seq, el, inside) {
      const src = ytext.toString()
      const anchor = anchorOf(seq, el)
      const edit = anchor ? planRemove(src, anchor, inside) : null
      if (!edit) return { ok: false, reason: missReason(src, anchor) }
      return applyWhole(edit.from, edit.to, edit.insert, src)
    },
    duplicateEl(seq, el, inside) {
      const src = ytext.toString()
      const anchor = anchorOf(seq, el)
      const edit = anchor ? planDuplicate(src, anchor, inside) : null
      if (!edit) return { ok: false, reason: missReason(src, anchor) }
      if (tooManyCharts(src, edit.insert)) return { ok: false, reason: 'charts' }
      return applyWhole(edit.from, edit.to, edit.insert, src)
    },
    append(html) {
      const src = ytext.toString()
      const plan = planAppend(src, html)
      if (!plan.ok) return plan
      if (tooManyCharts(src, html)) return { ok: false, reason: 'charts' }
      const res = applyWhole(plan.edit.from, plan.edit.to, plan.edit.insert, src)
      return res.ok ? { ok: true, el: plan.el } : res
    },
    setChartText(seq, el, text) {
      const src = ytext.toString()
      const anchor = anchorOf(seq, el)
      const live = anchor ? planTagEdit(src, anchor, {}) : null
      if (!anchor || anchor.head === null || !live || (!live.ok && live.reason === 'anchor'))
        return { ok: false, reason: 'others' }
      const plan = planChartText(src, anchor.head, text)
      if (!plan.ok) return { ok: false, reason: plan.reason === 'chart' ? 'chart' : 'cannot' }
      if (src.slice(plan.edit.from, plan.edit.to) === plan.edit.insert) return { ok: true }
      return applyWhole(plan.edit.from, plan.edit.to, plan.edit.insert, src)
    },
    redraw,
    lastSeq: () => tagInfo[tagInfo.length - 1]?.seq ?? -1,
    start(seq, el) {
      undoManager.stopCapturing()
      session = seq !== undefined && el !== undefined ? { seq, el } : null
      lastSel = null
      resumeAt = null
      resumeOut = null
      editing = true
      isBusy = false
      touch()
    },
    text(edit) {
      // 描き直しを出した後でも、次の描きが枠に届くまでは同じ seq の text が来る（入れる）。
      touch()
      const result = writeBack(ytext, anchors, edit, HTML_INPLACE, MAX_HTML_BYTES, (from, to) => {
        if (to <= from) return
        const now = clock.now()
        typedRanges = [
          ...typedRanges.filter((t) => now - t.at < RESIDUE_KEEP_MS),
          { head: rel(from), tail: rel(to - 1), at: now },
        ]
      })
      if (result.ok) {
        if (result.changed) events.typed?.()
        check()
        return
      }
      events.rejected(edit.after.slice(0, REJECTED_TEXT_MAX), result.reason)
      // 古い描きのまま打たせない（入れなかった区間の前の文字が、枠とソースで食い違ったまま）。
      anchors = null
      release()
    },
    busy(on) {
      isBusy = on
      touch()
      check()
    },
    end() {
      resumeAt = null
      resumeOut = null
      session = null
      if (!editing) return
      release()
    },
    sel(seq, run, from, to) {
      if (editing && session?.seq === seq) lastSel = { seq, run, from, to }
    },
    key(seq, key, opts = {}) {
      if (key === 'rule') return rule(seq)
      if (destroyed || !editing || !session || session.seq !== seq || !anchors || anchors.seq !== seq) return NONE
      if (key === 'link') return NONE // 板とリンクは TJ-9c
      const E = session.el
      const sel = lastSel?.seq === seq ? lastSel : null
      const headRel = tagAnchors.find((t) => t.seq === seq)?.tags[E]?.head ?? null
      const src = ytext.toString()
      const run = sel && sel.run !== null ? runNow(src, sel.run) : null
      // (3) ほかの人の直しがたまっている: 先に描き直して、もう一度押してもらう。
      if (othersSince !== null) {
        const r = run === null ? undefined : htmlRuns(src, { empty: true })[run]
        const caret = r && sel ? runOffsetToSource(src, r, sel.to) : null
        resumeLater(caret, headRel)
        events.note?.('othersFirst')
        release()
        return { kind: 'redraw' }
      }
      if (!sel) return NONE
      const anchor = anchorOf(seq, E)
      if (!anchor || anchor.head === null) return NONE
      if (sel.run !== null && run === null) return NONE
      const s = run === null ? { run: null, from: 0, to: 0 } : { run, from: sel.from, to: sel.to }
      if (key === 'bold' || key === 'italic') {
        if (run === null) {
          tellFail('cross_runs')
          return NONE
        }
        const st = markState(src, anchor, s)
        if ('reason' in st) {
          tellFail(st.reason)
          return NONE
        }
        const plan: StructResult = st[key] ? planRemoveMark(src, anchor, s, key) : planAddMark(src, anchor, s, key)
        if (!plan.ok) {
          tellFail(plan.reason)
          return NONE
        }
        return applyPlan(plan, headRel)
      }
      if (run === null) return NONE
      const r = planKey(src, anchor, s, key, opts)
      if (!r.ok) {
        tellFail(r.reason)
        return NONE
      }
      if (r.op === 'cell') {
        // 次・前のセル（ソースは変えない。表の端では何もしない）。
        if (r.run === null) return NONE
        const n = runFrame(src, r.run)
        const at = htmlRuns(src, { empty: true })[r.run]?.start
        const tags = tagAnchors.find((t) => t.seq === seq)?.tags ?? []
        let el = -1
        let best = -1
        tags.forEach((t, k) => {
          if (t.name !== 'td' && t.name !== 'th') return
          const h = absOf(t.head)
          if (h !== null && at !== undefined && h <= at && h > best) {
            best = h
            el = k
          }
        })
        if (n === null || el < 0) return NONE
        session = { seq, el }
        lastSel = null
        return { kind: 'cell', el, sel: { run: n, from: 0, to: 0 } }
      }
      return applyPlan(r, headRel)
    },
    paste(seq, body, opts = {}) {
      const c = current(seq)
      if (!c) return NONE
      // J18: 形が外れたら、知らせごと捨てる。
      const v = validatePaste(body)
      if (!v.ok) return NONE
      // (3) ほかの人の直しがたまっている: 先に描き直して、もう一度貼ってもらう（貼らない）。
      if (othersSince !== null) {
        const r = c.run === null ? undefined : htmlRuns(c.src, { empty: true })[c.run]
        const caret = r && c.sel ? runOffsetToSource(c.src, r, c.sel.to) : null
        resumeLater(caret, c.headRel)
        events.note?.('othersFirstPaste')
        release()
        return { kind: 'redraw' }
      }
      if (v.over) {
        events.note?.('pasteOver')
        return NONE
      }
      if (!c.sel || c.run === null) return NONE
      const anchor = anchorOf(seq, c.E)
      if (!anchor || anchor.head === null) return NONE
      const plan = planPaste(c.src, anchor, { run: c.run, from: c.sel.from, to: c.sel.to }, v.blocks, opts)
      if (!plan.ok) {
        tellFail(plan.reason)
        return NONE
      }
      const out = applyPlan(plan, c.headRel)
      if (out.kind === 'redraw' && (v.lossy || plan.lossy)) events.note?.('pasteLossy')
      return out
    },
    resume(seq) {
      const out = resumeOut
      if (!out || out.seq !== seq) return null
      resumeOut = null
      resumeAt = null
      return out
    },
    undo() {
      const before = ytext.toString()
      const stack = undoManager.undoStack
      // 打ちながらの書式をすぐ取り消す（6.2 の `after_rule`・Ctrl/Cmd+Z）: 戻した後、書く前のカーソルで直し直す。
      const r = lastRule && lastRule.item !== null && stack[stack.length - 1] === lastRule.item ? lastRule : null
      lastRule = null
      if (undoManager.undo() === null) return false
      let resumed = false
      // 8.5 の 8: 文字を置けない所の字・崩れが増えたら、すぐ戻す。
      if (undoBroke(before, ytext.toString())) {
        undoManager.redo()
        events.note?.('undoBlocked')
      } else if (r && editing && ytext.toString() === r.src) {
        resumeLater(r.caret, r.head)
        resumed = true
      }
      release()
      // 直し直さない時（ほかの人の直しで形が変わった・戻すのを止めた）は、枠がためた字を待たせない。
      return resumed
    },
    redo() {
      const before = ytext.toString()
      if (undoManager.redo() === null) return
      if (undoBroke(before, ytext.toString())) {
        undoManager.undo()
        events.note?.('undoBlocked')
      }
      release()
    },
    canUndo: () => undoManager.canUndo(),
    canRedo: () => undoManager.canRedo(),
    destroy() {
      destroyed = true
      stopTimer()
      if (sweepTimer !== null) clock.clearTimeout(sweepTimer)
      if (cleanTimer !== null) clock.clearTimeout(cleanTimer)
      if (strayTimer !== null) clock.clearTimeout(strayTimer)
      ytext.unobserve(onChange)
      undoManager.destroy()
    },
  }
}
