// スライドへのエージェントの書き込みの計画（TL-3。SPEC v07 5.3・5.5）。部屋の `#editSlides` が、await をはさまずに呼ぶ。
//
// 流れ（ボードの board/ops/plan.ts、文書の doc/ops/engine.ts と同じ考え）:
//   1. 形を確かめる（request.ts）。
//   2. 今の部屋の文書で照らす（**名指ししたスライド・欄だけ**。3章「改訂番号」）:
//        - スライドが生きているか。`:x` があれば「そのスライドは消された」（`slide_deleted`。L8 の (2): 取り消しで足し直した
//          スライドは新しい ID なので、古い ID は消された扱い）。どこにも無ければ `slide_not_found`。
//        - set_slot・set_notes は欄（ノートのタブ）の番号、set_layout・set_chapter はスライドの番号、delete_slide はスライドと
//          全部の欄・ノートの番号が、`base_version` より後に変わっていたら断る（`slot_changed`・`slide_changed`。人が今打って
//          いる欄・ノートへの書き込みは、ここで断られる。TQ-11）。
//          ほかのスライド・欄の変化は見ない（人が別の欄を打っていても、通る）。
//   3. 写し（scratch）の上で、順に当てる。並び・型・消す・複製は `@app/slides` の関数。欄の書き込みは、**中身のある、前から
//      ある欄なら、文書のエンジン（DocEngine）をタブ＝欄で呼び、ブロックの違う所だけを書く**（変わらないブロックは Yjs の上で
//      同じもののまま。同じ種類のブロックは文字の違う所だけ。入れ直すブロックに後から届いた人の文字は、文書と同じく部屋が
//      救う。TL-1 の申し送り）。人が触っているブロックを入れ直す書き込みは `block_busy`。空の欄と、この依頼で足した
//      スライドの欄は、丸ごと書く。
//   4. 写しの上の全部の更新を1つにまとめて返す（部屋が「確かめる → 保存する → 当てる → 配る」。全部成功か全部失敗）。
//   下見（承認の画面）: スライドごとに「どの欄・ノートが、何から何に」（Markdown の文字）と、型・並び・章の変化。承認に結びつける
//   番号（名指ししたスライド・欄、足す・動かす先のスライド）。
//
// HTML のスライド・テーマ・共通の CSS（TG-3。SPEC_slides_ext_v02 7章）:
//   - 道具は、型のスライドと HTML のスライドの両方を見る（`readAllSlides`。並べる先・消す・複製・数）。
//   - set_html は、そのスライドの番号（ソースが変わると進む）が base_version より後なら断る。replace_html は番号を見ない
//     （`find` がちょうど1か所なら通る。ページの replace と同じ）。set_css はデッキの番号（`DECK_BOUND_ID`）を見る
//     （丸ごと書くので、人の直しを見ないまま消さないため。仕様に無い、安全側の足し）。set_theme は書いたキーだけ替える。
//   - 型のスライドと HTML のスライドの間の型の替えは断る。HTML のスライドの欄には書けない。
//   - 大きさ（1枚・共通の CSS・デッキの合計）は、写しの上で、部屋の検査と同じ数え方で先に断る（理由つき）。
//   - 下見: ソース・共通の CSS は「違う所だけ」（ページの下見と同じ `pageDiff`）、テーマはキーごとの前と後。
//   - 書いた直後の知らせ（7.4）は `warnings` に入れる: scripts_ignored・external_blocked・no_text と、添付の ID の一覧
//     （`attachments`。本体が、この文書の添付かを確かめて `unknown_attachment` に直す）。
//   - TJ-6（SPEC_slides_ext_v03 7.6）: 同じ `warnings` に、`@app/slides` の html-lint が文字として読んで見つけた
//     small_text・outside・too_much_text・duplicate_style と、ノートの無い HTML のスライドの no_notes も入れる（断らない）。

import { type ChartFailure, type DocNode, docModel, parseChart, stripIds } from '@app/editor'
import {
  bpChartProblems,
  htmlRootName,
  type HtmlLintIssue,
  lintDeckCss,
  lintSlideHtml,
  MAX_BP_CHARTS,
  addSlide,
  createDeck,
  deletedSlideIds,
  deleteSlide,
  duplicateSlide,
  filledSlots,
  fitSlide,
  NOTES_SLOT,
  type LayoutName,
  type NewSlide,
  type Random,
  isHtmlLayout,
  readAllSlides,
  readDeckCss,
  readSlideHtml,
  readSlides,
  readSlotNodes,
  readTheme,
  setDeckCss,
  setSlideHtml,
  type SlideLayout,
  SLIDES_KEY,
  SLOT_NAMES,
  type SlotName,
  SlidesError,
  setChapter,
  setLayout,
  setSlotNodes,
  moveSlide,
  slidesKv,
  slotRootName,
  slotsOf,
  slotTabId,
  TAB_SLOTS,
  type TabSlot,
  THEME_KEYS,
  type ThemeKey,
  checkTheme,
  themePatchOf,
  writeSlotMarkdown,
  writeTheme,
  DECK_CSS_KEY,
  HTML_PREFIX,
  MAX_DECK_CSS_BYTES,
  MAX_DECK_HTML_BYTES,
  MAX_HTML_BYTES,
} from '@app/slides'
import { cssExternal, htmlAttachmentIds, scanSlideHtml } from '@app/shared'
import * as Y from 'yjs'
import { makeScratch, type Op as DocOp } from '../../doc/ops/engine'
import type { DocSession } from '../../doc/ops/session'
import { type PageHunk, pageDiff } from '../../page/ops/diff'
import { deckHtmlBytes, htmlBytes } from '../html-check'
import {
  type NewSlideInput,
  parseNewSlots,
  parseNotes,
  parseSlot,
  LAYOUT_REMOVED_ADD_DETAIL,
  LAYOUT_REMOVED_EDIT_DETAIL,
  readCreate,
  readSlidesOps,
  themeProblems,
  type SlidesOp,
  type SlidesProblem,
  type SlotNote,
} from './request'

export type RevOf = (id: string) => number | null

/**
 * デッキ（テーマと共通の CSS）の番号を指す ID（`revOf`・承認に結びつける番号）。スライドの ID（`l` で始まる 11 字）とも、
 * 欄のタブの ID とも重ならない。部屋の `revOf` は、この ID を `slides.rev.deck` で引く。
 */
export const DECK_BOUND_ID = 'deck'

/** HTML がまだ開いていない部屋の断り（M2）。本体の道具（slides-core.ts）も同じ答えを返す。 */
export function htmlNotEnabled(problems: SlidesProblem[]): Extract<SlidesPlan, { ok: false }> {
  return {
    ok: false,
    status: 422,
    error: 'html_not_enabled',
    message: 'HTML slides, the deck theme and shared CSS are not available yet. Nothing was written.',
    fix: 'Use layout slides (title, section, content, two_column, image_left, image_right) and send it again without "html", "theme" or "css".',
    problems: problems.slice(0, 50),
  }
}

/**
 * 版 5（M4 の後）の、型と欄の形の断り（TJ-11。SPEC_slides_ext_v03 7.7）。本体の道具・HTTP の口・承認の実行が同じ答えを
 * 返す（部屋は、書く時の検査 `slides.layout-retired` で別に断る）。`fix` は、問題の種類に合わせて次の手を言う。
 */
export function layoutRemoved(problems: SlidesProblem[]): Extract<SlidesPlan, { ok: false }> {
  const adds = problems.some((p) => p.detail === LAYOUT_REMOVED_ADD_DETAIL)
  const edits = problems.some((p) => p.detail === LAYOUT_REMOVED_EDIT_DETAIL)
  const fix = [adds ? LAYOUT_REMOVED_ADD_DETAIL : null, edits ? LAYOUT_REMOVED_EDIT_DETAIL : null]
    .filter((x): x is string => x !== null)
    .join(' ')
  return {
    ok: false,
    status: 422,
    error: 'layout_removed',
    message: 'Layout slides ("layout" names, "slots", set_slot and set_layout) were removed. Nothing was written.',
    fix: fix || LAYOUT_REMOVED_ADD_DETAIL,
    problems: problems.slice(0, 50),
  }
}

export interface SlidesPlanContext {
  /** 今の改訂番号。 */
  version: number
  /** スライドの ID か欄のタブの ID の、最後の改訂番号（部屋の kv。まだ無ければ null）。 */
  revOf: RevOf
  /** 文書の土台（エンジン、ブロックの番号、人が触っているか）。スライドの部屋にも作られる（TL-2）。 */
  session: DocSession | null
  /** 下見では、人が触っているかを見ない（実行の時に見る）。 */
  ignoreBusy?: boolean
  random?: Random
  /**
   * HTML のスライド・テーマ・共通の CSS を書いてよいか（M2。SPEC_slides_ext_v03 5.4）。部屋が自分の版から
   * `htmlSlidesEnabled(rules)` で決めて渡す。偽なら、その操作を `html_not_enabled` で断る（何も書かない）。
   */
  html: boolean
}

export interface SlidesOpResult {
  op: number
  /** 書いたスライド（足す・複製は新しい ID）。デッキの操作（set_theme・set_css）には無い。 */
  slide?: string
  /** デッキの操作（TG-3）。 */
  deck?: 'theme' | 'css'
  slot?: TabSlot
  /** 何も変わらなかった。 */
  unchanged?: true
  /** 黙って変えたこと（題の `# ` を外した、など。L5）。 */
  notes?: { slot: TabSlot; notes: SlotNote[]; slide?: string }[]
  /** 作る（slides_create）: 並びの順のスライドの ID。 */
  slides?: string[]
}

/** 承認の画面の行（スライド1枚）。文字は Markdown（画面は文字として出す）。 */
export interface SlideChangeRow {
  slide: string
  change: 'add' | 'edit' | 'move' | 'delete'
  /** 書いた後の並びの番号（消すときは消す前の番号）。 */
  number: number
  layout: SlideLayout
  /** 型が変わったときの前の型。 */
  layoutBefore?: LayoutName
  /** 並びの位置が変わった。 */
  moved?: true
  /** HTML のスライドのソースの「違う所だけ」（TG-3。足す・消すは全部が違う所。変わらなければ無い）。 */
  html?: PageHunk[]
  /**
   * 変わった欄（足す・消すは、中身のある欄の全部）。型が見せていない欄（隠れた欄）も出す（`hidden`。承認する人が、見えない
   * 欄の変化も見られるように）。空の欄は null。発表者ノートは `notes` の名前で出す（TQ-11）。
   */
  slots: { name: TabSlot; before: string | null; after: string | null; hidden?: true }[]
  /** 章の印の変化（付ける・替える・外す。TQ-11）。無いときは null。 */
  chapter?: { before: string | null; after: string | null }
}

export interface SlidesSummary {
  added: number
  edited: number
  moved: number
  deleted: number
}

/** 欄の中の、描けないグラフの理由（無ければ null）。 */
function chartFailure(nodes: readonly DocNode[]): ChartFailure | null {
  for (const n of nodes) {
    if (n.type !== 'codeBlock' || (n.attrs as { language?: unknown } | undefined)?.language !== 'chart') continue
    const source = (n.content ?? []).map((c) => c.text ?? '').join('')
    const p = parseChart(source)
    if (!p.ok) return p.reason
  }
  return null
}

/** デッキの変化の下見（TG-3）。テーマはキーごとの前と後（値の JSON の文字。既定なら null）。共通の CSS は違う所だけ。 */
export interface DeckChange {
  theme?: { key: ThemeKey; before: string | null; after: string | null }[]
  css?: PageHunk[]
}

/**
 * 書いた答えの知らせ。`overflow` は型のスライドの欄。ほかは HTML のスライドのソース（`slide`）か共通の CSS（`css`）を
 * 文字として読んで分かること（7.4。描いていないので、はみ出しは分からない）。`attachments` は本体が `unknown_attachment` に直す。
 */
export type SlotWarning =
  | { slide: string; slot: SlotName; warning: 'overflow' }
  /** 書いたグラフが描けない（TQ-11。断らずに知らせる）。 */
  | { slide: string; slot: SlotName; warning: 'chart_unreadable'; reason: ChartFailure }
  | { slide: string; warning: 'scripts_ignored'; count: number }
  | { slide?: string; css?: true; warning: 'external_blocked'; count: number; urls: string[] }
  | { slide: string; warning: 'no_text' }
  | { slide?: string; css?: true; warning: 'attachments'; ids: string[] }
  /** 書いた直後の知らせ（TJ-6。7.6。`@app/slides` の html-lint）。 */
  | { slide?: string; css?: true; warning: 'small_text'; count: number; samples: string[] }
  | { slide: string; warning: 'outside'; count: number; samples: string[] }
  | { slide: string; warning: 'too_much_text'; chars: number; max: number }
  | { slide: string; warning: 'duplicate_style'; count: number }
  | { slide: string; warning: 'no_notes' }

export type SlidesPlan =
  | {
      ok: true
      /** 部屋に当てる更新（何も変わらなければ null）。 */
      update: Uint8Array | null
      results: SlidesOpResult[]
      changes: SlideChangeRow[]
      summary: SlidesSummary
      /** 承認に結びつける ID（スライドの ID と欄のタブの ID と `DECK_BOUND_ID`）。 */
      bound: string[]
      warnings: SlotWarning[]
      /** テーマ・共通の CSS の変化（無ければ null）。 */
      deck: DeckChange | null
    }
  | {
      ok: false
      status: 404 | 409 | 413 | 422
      error:
        | 'conflict'
        | 'busy'
        | 'invalid'
        | 'deck_full'
        | 'too_large'
        | 'not_found'
        | 'html_not_enabled'
        | 'layout_removed'
      message: string
      fix: string
      problems: SlidesProblem[]
    }

const CONFLICT = new Set(['slide_changed', 'slot_changed', 'slide_deleted', 'deck_changed'])

function failWith(problems: SlidesProblem[]): Extract<SlidesPlan, { ok: false }> {
  const p = problems.slice(0, 50)
  if (p.some((x) => x.reason === 'html_not_enabled')) return htmlNotEnabled(p)
  if (p.some((x) => x.reason === 'block_busy')) {
    return {
      ok: false,
      status: 409,
      error: 'busy',
      message: 'A person is typing in a block this change would rewrite. Nothing was written.',
      fix: 'Wait for "retry_after_ms" and send it again, or change only the words without changing the block type.',
      problems: p,
    }
  }
  if (p.some((x) => CONFLICT.has(x.reason))) {
    const gone = p.some((x) => x.reason === 'slide_deleted')
    return {
      ok: false,
      status: 409,
      error: 'conflict',
      message: gone
        ? 'A slide you named was deleted (a slide brought back by undo gets a new id). Nothing was written.'
        : 'A slide or slot you named changed after "base_version" (a person may be editing it). Nothing was written.',
      fix: 'Read the deck again with slides_read and send the change with the new ids and version.',
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'theme_contrast')) {
    return {
      ok: false,
      status: 422,
      error: 'invalid',
      message:
        'A theme color pair does not have enough contrast. Nothing was written. ' +
        p
          .filter((x) => x.reason === 'theme_contrast')
          .map((x) => x.detail)
          .join('; '),
      fix: 'Choose colors so that each pair named in problems reaches its minimum ratio ("pair": "ratio" and "min").',
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'chart_invalid')) {
    return {
      ok: false,
      status: 422,
      error: 'invalid',
      message: 'A <bp-chart> block cannot be drawn. Nothing was written. See "detail" in problems.',
      fix:
        'Put chart text inside <bp-chart> (a first line "type: bar", "line" or "pie", an optional "title: ...", then a ' +
        'Markdown table or CSV with a name column and up to 8 number columns, up to 100 rows) and close it with ' +
        `</bp-chart>. w is 80-1280 and h is 60-720 (px), highlight is one row name, values is "on" or "off". Up to ${MAX_BP_CHARTS} per slide.`,
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'too_many_slides')) {
    return {
      ok: false,
      status: 413,
      error: 'deck_full',
      message: 'The deck would have more slides than it can hold. Nothing was written.',
      fix: 'Delete slides you no longer need, or start a new deck.',
      problems: p,
    }
  }
  if (p.some((x) => x.reason === 'too_long')) {
    return {
      ok: false,
      status: 413,
      error: 'too_large',
      message: 'A slot, an HTML slide source, the shared CSS or the request is too long. Nothing was written.',
      fix:
        `Write less, or split the request. Limits: ${MAX_HTML_BYTES / 1024} KiB per HTML slide, ${MAX_DECK_CSS_BYTES / 1024} KiB ` +
        `of shared CSS, ${MAX_DECK_HTML_BYTES / 1024 / 1024} MiB of HTML and CSS per deck (UTF-8). See "detail" in problems.`,
      problems: p,
    }
  }
  if (p.every((x) => x.reason === 'slide_not_found')) {
    return {
      ok: false,
      status: 404,
      error: 'not_found',
      message: 'A slide you named is not in this deck. Nothing was written.',
      fix: 'Read the deck with slides_read and use the ids it returns.',
      problems: p,
    }
  }
  return {
    ok: false,
    status: 422,
    error: 'invalid',
    message: 'The change does not apply. Nothing was written.',
    fix: p.some((x) => x.reason === 'find_not_found' || x.reason === 'find_ambiguous')
      ? 'Read the slide again with slides_read and use a "find" that appears exactly once in its source (add the text around it).'
      : 'Fix the parts named in problems and send it again. "allowed" lists what a slot can hold.',
    problems: p,
  }
}

// ---------------------------------------------------------------------------------------------
// 欄の書き込み（ブロックの違う所だけ）
// ---------------------------------------------------------------------------------------------

const keyOf = (node: DocNode) => JSON.stringify(stripIds([node])[0])
const mdOf = (nodes: DocNode[]) => writeSlotMarkdown(stripIds(nodes))

/** 古いブロックの並びを新しい並びにする、文書のエンジンの操作（LCS で、同じブロックはそのまま残す）。大きすぎれば null。 */
export function blockOps(oldBlocks: { id: string; node: DocNode }[], fresh: DocNode[]): DocOp[] | null {
  const n = oldBlocks.length
  const m = fresh.length
  if (n * m > 250_000) return null
  const a = oldBlocks.map((b) => keyOf(b.node))
  const b = fresh.map(keyOf)
  // LCS の表（後ろから）。
  const t: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!)
    }
  }
  const ops: DocOp[] = []
  let anchor: string | null = null
  let i = 0
  let j = 0
  let gapOld: number[] = []
  let gapNew: number[] = []
  const flush = () => {
    const k = Math.min(gapOld.length, gapNew.length)
    for (let x = 0; x < k; x++) {
      const id = oldBlocks[gapOld[x]!]!.id
      ops.push({ op: 'replace_block', id, markdown: mdOf([fresh[gapNew[x]!]!]) })
      anchor = id
    }
    for (let x = k; x < gapOld.length; x++) ops.push({ op: 'delete_block', id: oldBlocks[gapOld[x]!]!.id })
    if (gapNew.length > k) {
      ops.push({ op: 'insert_after', after: anchor, markdown: mdOf(gapNew.slice(k).map((y) => fresh[y]!)) })
    }
    gapOld = []
    gapNew = []
  }
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush()
      anchor = oldBlocks[i]!.id
      i++
      j++
    } else if (j >= m || (i < n && t[i + 1]![j]! >= t[i]![j + 1]!)) {
      gapOld.push(i++)
    } else {
      gapNew.push(j++)
    }
  }
  flush()
  return ops
}

const sameNodes = (x: DocNode[], y: DocNode[]) => JSON.stringify(stripIds(x)) === JSON.stringify(stripIds(y))

type SlotWrite = { ok: true; changed: boolean } | { ok: false; problem: Omit<SlidesProblem, 'op'> }

/** 写しの上で、欄を `nodes` にする。 */
function writeSlot(
  scratch: Y.Doc,
  slideId: string,
  slot: TabSlot,
  nodes: DocNode[],
  wholesale: boolean,
  ctx: SlidesPlanContext,
): SlotWrite {
  const current = readSlotNodes(scratch, slideId, slot)
  if (sameNodes(current, nodes)) return { ok: true, changed: false }
  const tab = slotTabId(slideId, slot)
  const session = ctx.session
  if (!wholesale && current.length > 0 && session) {
    const root = docModel.root(scratch, tab)
    const oldBlocks = docModel
      .blocks(root)
      .map((b) => ({ id: docModel.blockId(b), node: docModel.toNode(b) }))
      .filter((b): b is { id: string; node: DocNode } => b.id !== null)
    const ops = oldBlocks.length === docModel.blocks(root).length ? blockOps(oldBlocks, nodes) : null
    if (ops && ops.length > 0) {
      const busy = ctx.ignoreBusy ? () => null : (id: string) => session.busy(id)
      const plan = session.engine.plan(
        scratch,
        { base_version: ctx.version, tab, ops },
        { version: ctx.version, tracker: session.tracker, busy, tabIds: [tab] },
      )
      if (!plan.ok) {
        const busyP = plan.problems.find((p) => p.reason === 'block_busy')
        if (busyP) {
          return {
            ok: false,
            problem: {
              reason: 'block_busy',
              slide: slideId,
              slot,
              ...(busyP.retry_after_ms !== undefined ? { retry_after_ms: busyP.retry_after_ms } : {}),
              detail: busyP.detail ?? 'a person is typing in this slot',
            },
          }
        }
        // ほかの失敗（ID の重なりの手当て前など）は、丸ごと書く形に倒す（中身は同じになる）。
      } else {
        for (const step of plan.steps) Y.applyUpdate(scratch, step.update)
        if (sameNodes(readSlotNodes(scratch, slideId, slot), nodes)) return { ok: true, changed: true }
        // Markdown の往復で形がずれた（隣り合うリストがまとまる、など）: 残りを丸ごと書いて、中身をそろえる。
      }
    }
  }
  setSlotNodes(scratch, slideId, slot, nodes)
  return { ok: true, changed: true }
}

// ---------------------------------------------------------------------------------------------
// 下見の行
// ---------------------------------------------------------------------------------------------

interface SlotSnap {
  /** 中身（Markdown。空の欄は null）。 */
  md: string | null
  /** 型が見せていない欄（中身は残る。L3）。 */
  hidden: boolean
}

interface SlideSnap {
  number: number
  layout: SlideLayout
  order: string
  slots: Map<TabSlot, SlotSnap>
  chapter: string | null
  /** HTML のスライドのソース（型のスライドには無い）。 */
  html?: string
}

/**
 * 下見の材料: スライドごとに、型が見せる欄と、**型が見せていなくても中身のある欄（隠れた欄）**の全部（レビュー1往復めの中:
 * 1つの依頼の中で型を替えて隠れた欄へ書き、型を戻すと、見せる欄だけの下見では承認する人に見えないまま書けた）。
 */
function snapOf(doc: Y.Doc, ids: Set<string>): Map<string, SlideSnap> {
  const out = new Map<string, SlideSnap>()
  for (const s of readAllSlides(doc)) {
    if (!ids.has(s.id)) continue
    if (isHtmlLayout(s.layout)) {
      out.set(s.id, {
        number: s.number,
        layout: s.layout,
        order: s.order,
        slots: notesSnap(doc, s.id),
        chapter: s.chapter ?? null,
        html: readSlideHtml(doc, s.id),
      })
      continue
    }
    const shown = slotsOf(s.layout)
    const filled = filledSlots(doc, s.id)
    const slots = new Map<TabSlot, SlotSnap>()
    for (const name of SLOT_NAMES) {
      if (!shown.includes(name) && !filled.includes(name)) continue
      const md = mdOf(readSlotNodes(doc, s.id, name))
      slots.set(name, { md: md === '' ? null : md, hidden: !shown.includes(name) })
    }
    // ノートは型に関わらず、中身があれば出す（隠れた欄ではない）。
    for (const [k, v] of notesSnap(doc, s.id)) slots.set(k, v)
    out.set(s.id, { number: s.number, layout: s.layout, order: s.order, slots, chapter: s.chapter ?? null })
  }
  return out
}

/** ノートの下見（中身があるときだけ。型のスライドにも HTML のスライドにも付く。M2）。 */
function notesSnap(doc: Y.Doc, slideId: string): Map<TabSlot, SlotSnap> {
  const notes = mdOf(readSlotNodes(doc, slideId, NOTES_SLOT))
  return new Map(notes === '' ? [] : [[NOTES_SLOT, { md: notes, hidden: false }]])
}

type SlotRow = SlideChangeRow['slots'][number]

const slotRow = (name: TabSlot, before: string | null, after: string | null, hidden: boolean): SlotRow => ({
  name,
  before,
  after,
  ...(hidden ? { hidden: true as const } : {}),
})

/** ソースの「違う所だけ」（どちらもソースが無ければ・同じなら null）。 */
function htmlHunks(before: string | undefined, after: string | undefined): PageHunk[] | null {
  if (before === undefined && after === undefined) return null
  const d = pageDiff(before ?? '', after ?? '')
  return d.hunks.length ? d.hunks : null
}

/** 下見に出す、消す・写すソースの頭の長さ（TG-3 レビュー3）。 */
export const HTML_PREVIEW_HEAD_CHARS = 2_000

/**
 * 消す・写すときのソースは、もう人が見ている中身なので、頭だけを下見に出す（大きな HTML のスライドでも、承認の下見の上限に
 * 当たらないように。1つの削除は分けられないため）。承認は、元のスライドの番号に結ぶ（変わっていれば実行しない。消す・
 * duplicate_slide は操作の対象として、add_slide で同じソースを書く写しは `finish` で足す）。
 */
function headOf(html: string | undefined): string | undefined {
  if (html === undefined || html.length <= HTML_PREVIEW_HEAD_CHARS) return html
  let cut = HTML_PREVIEW_HEAD_CHARS
  if (/[\uD800-\uDBFF]/.test(html[cut - 1] as string)) cut--
  return `${html.slice(0, cut)}\n… (${html.length - cut} more characters)`
}

function changeRows(
  before: Map<string, SlideSnap>,
  after: Map<string, SlideSnap>,
  ids: string[],
  known: ReadonlySet<string> = new Set(),
): SlideChangeRow[] {
  const rows: SlideChangeRow[] = []
  for (const id of ids) {
    const b = before.get(id)
    const a = after.get(id)
    if (!b && !a) continue
    if (!b && a) {
      // 写し（前からあるソースと同じ）は頭だけ。新しい中身は全部を見せる。
      const html = htmlHunks('', a.html !== undefined && known.has(a.html) ? headOf(a.html) : a.html)
      rows.push({
        slide: id,
        change: 'add',
        number: a.number,
        layout: a.layout,
        slots: [...a.slots].filter(([, v]) => v.md !== null).map(([name, v]) => slotRow(name, null, v.md, v.hidden)),
        ...(a.chapter !== null ? { chapter: { before: null, after: a.chapter } } : {}),
        ...(html ? { html } : {}),
      })
      continue
    }
    if (b && !a) {
      const html = htmlHunks(headOf(b.html), '')
      rows.push({
        slide: id,
        change: 'delete',
        number: b.number,
        layout: b.layout,
        slots: [...b.slots].filter(([, v]) => v.md !== null).map(([name, v]) => slotRow(name, v.md, null, v.hidden)),
        ...(b.chapter !== null ? { chapter: { before: b.chapter, after: null } } : {}),
        ...(html ? { html } : {}),
      })
      continue
    }
    const x = b as SlideSnap
    const y = a as SlideSnap
    const slots = TAB_SLOTS.filter((n) => x.slots.has(n) || y.slots.has(n))
      .map((name) => {
        const was = x.slots.get(name)
        const now = y.slots.get(name)
        // 隠れているかは、書いた後の型で（後に無ければ前の型で）。
        return slotRow(name, was?.md ?? null, now?.md ?? null, now ? now.hidden : (was?.hidden ?? false))
      })
      .filter((r) => r.before !== r.after)
    const moved = x.order !== y.order
    const layoutChanged = x.layout !== y.layout
    const chapterChanged = x.chapter !== y.chapter
    const html = htmlHunks(x.html, y.html)
    if (!moved && !layoutChanged && !chapterChanged && slots.length === 0 && !html) continue
    rows.push({
      slide: id,
      change: layoutChanged || chapterChanged || slots.length > 0 || html ? 'edit' : 'move',
      number: y.number,
      layout: y.layout,
      // 型の替えは、型のスライドの間だけ（HTML との間は断る）。
      ...(layoutChanged && !isHtmlLayout(x.layout) ? { layoutBefore: x.layout } : {}),
      ...(moved ? { moved: true as const } : {}),
      slots,
      ...(chapterChanged ? { chapter: { before: x.chapter, after: y.chapter } } : {}),
      ...(html ? { html } : {}),
    })
  }
  return rows.sort((p, q) => p.number - q.number || (p.change === 'delete' ? -1 : 1))
}

// ---------------------------------------------------------------------------------------------
// 計画
// ---------------------------------------------------------------------------------------------

function liveIds(doc: Y.Doc): Set<string> {
  return new Set(readAllSlides(doc).map((s) => s.id))
}

const slideOf = (doc: Y.Doc, id: string) => readAllSlides(doc).find((s) => s.id === id)

/** スライドを指す ID の確かめ（今の部屋の文書で）。 */
function missing(id: string, live: Set<string>, gone: Set<string>, op: number): SlidesProblem | null {
  if (live.has(id)) return null
  return gone.has(id)
    ? {
        op,
        reason: 'slide_deleted',
        slide: id,
        detail: 'this slide was deleted; a slide brought back by undo has a new id (read the deck again)',
      }
    : { op, reason: 'slide_not_found', slide: id }
}

export function planSlidesEdit(doc: Y.Doc, body: Record<string, unknown>, ctx: SlidesPlanContext): SlidesPlan {
  if (body.create !== undefined) return planCreate(doc, body.create, ctx)
  const base = body.base_version
  if (!Number.isSafeInteger(base) || (base as number) < 0) {
    return failWith([{ op: -1, reason: 'bad_request', detail: 'base_version must be an integer of 0 or more' }])
  }
  const baseVersion = base as number
  if (baseVersion > ctx.version) return failWith([{ op: -1, reason: 'base_version_in_future' }])
  const read = readSlidesOps(body.ops, ctx.html)
  if ('problems' in read) return failWith(read.problems)
  const ops = read.ops

  // 2. 照らす（今の部屋の文書で。名指ししたものだけ）。
  const live = liveIds(doc)
  const gone = new Set(deletedSlideIds(doc))
  const problems: SlidesProblem[] = []
  const bound = new Set<string>()
  const changedAfter = (id: string) => {
    const r = ctx.revOf(id) ?? 0
    return r > baseVersion ? r : null
  }
  for (const [i, op] of ops.entries()) {
    // デッキの操作（スライドを名指ししない）。
    if (op.op === 'set_theme' || op.op === 'set_css') {
      bound.add(DECK_BOUND_ID)
      if (op.op === 'set_css') {
        const r = changedAfter(DECK_BOUND_ID)
        if (r !== null)
          problems.push({
            op: i,
            reason: 'deck_changed',
            changed_at_version: r,
            detail: 'the theme or the shared CSS changed after base_version; read the deck again',
          })
      }
      continue
    }
    const after = 'after' in op && typeof op.after === 'string' ? op.after : null
    if (after !== null) {
      const p = missing(after, live, gone, i)
      if (p) problems.push(p)
      else bound.add(after)
    }
    if (!('slide' in op)) continue
    const p = missing(op.slide, live, gone, i)
    if (p) {
      problems.push(p)
      continue
    }
    bound.add(op.slide)
    if (op.op === 'set_slot' || op.op === 'set_notes') {
      const slot = op.op === 'set_slot' ? op.slot : NOTES_SLOT
      const tab = slotTabId(op.slide, slot)
      bound.add(tab)
      const r = changedAfter(tab)
      if (r !== null) problems.push({ op: i, reason: 'slot_changed', slide: op.slide, slot, changed_at_version: r })
    } else if (op.op === 'set_layout' || op.op === 'set_chapter' || op.op === 'set_html') {
      // set_html: ソースが変わるとスライドの番号が進む（TG-2）。set_slot と同じく、元にした番号より後なら断る。
      const r = changedAfter(op.slide)
      if (r !== null) problems.push({ op: i, reason: 'slide_changed', slide: op.slide, changed_at_version: r })
    } else if (op.op === 'delete_slide') {
      const r = changedAfter(op.slide)
      if (r !== null) problems.push({ op: i, reason: 'slide_changed', slide: op.slide, changed_at_version: r })
      for (const slot of TAB_SLOTS) {
        const tab = slotTabId(op.slide, slot)
        if (!doc.share.has(slotRootName(op.slide, slot))) continue
        bound.add(tab)
        const rs = changedAfter(tab)
        if (rs !== null) problems.push({ op: i, reason: 'slot_changed', slide: op.slide, slot, changed_at_version: rs })
      }
    } else if (op.op === 'duplicate_slide') {
      // 写す中身は全部の欄（隠れた欄も）とノート。空の欄も結びつける（承認の後に人が書いた中身を、見ないまま写さない。レビュー軽2）。
      // HTML のスライドのソースは、スライドの番号で結びつく（上の bound.add(op.slide)）。
      for (const slot of TAB_SLOTS) bound.add(slotTabId(op.slide, slot))
    }
    // replace_html は番号を見ない（`find` がちょうど1か所なら通る）。承認では、スライドの番号に結びつく（上）。
  }
  if (problems.length) return failWith(problems)

  // 3. 写しの上で当てる。
  const scratch = makeScratch(doc)
  const updates: Uint8Array[] = []
  scratch.on('update', (u: Uint8Array) => updates.push(u))
  const fresh = new Set<string>()
  const touched: string[] = []
  const touch = (id: string) => {
    if (!touched.includes(id)) touched.push(id)
  }
  const sources: Sources = { html: new Set(), htmlOp: new Map(), css: false }
  const results: SlidesOpResult[] = []
  const random = ctx.random !== undefined ? { random: ctx.random } : {}
  try {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i] as SlidesOp
      const stop = (p: Omit<SlidesProblem, 'op'>) => failWith([{ op: i, ...p }])
      try {
        switch (op.op) {
          case 'add_slide': {
            if (op.layout === 'html') {
              // ノート・章は型に属さないので、HTML のスライドにも付く（M2）。
              const notes = op.notes !== undefined ? parseNotes(op.notes, { op: i }) : null
              if (notes && 'problems' in notes) return failWith(notes.problems)
              const id = addSlide(
                scratch,
                {
                  layout: 'html',
                  html: op.html,
                  ...(notes?.nodes.length ? { notes: notes.nodes } : {}),
                  ...(op.chapter !== undefined ? { chapter: op.chapter } : {}),
                },
                { ...(op.after !== undefined ? { after: op.after } : {}), ...random },
              )
              fresh.add(id)
              touch(id)
              sources.html.add(id)
              sources.htmlOp.set(id, i)
              const said = notes?.notes.length ? [{ slot: NOTES_SLOT, notes: notes.notes }] : []
              results.push({ op: i, slide: id, ...(said.length ? { notes: said } : {}) })
              break
            }
            const parsed = parseNewSlots(op.layout, op.slots ?? {}, { op: i })
            if ('problems' in parsed) return failWith(parsed.problems)
            const notes = op.notes !== undefined ? parseNotes(op.notes, { op: i }) : null
            if (notes && 'problems' in notes) return failWith(notes.problems)
            const slide: NewSlide = {
              layout: op.layout,
              slots: parsed.nodes,
              ...(notes?.nodes.length ? { notes: notes.nodes } : {}),
              ...(op.chapter !== undefined ? { chapter: op.chapter } : {}),
            }
            const id = addSlide(scratch, slide, { ...(op.after !== undefined ? { after: op.after } : {}), ...random })
            fresh.add(id)
            touch(id)
            const said = [...parsed.notes, ...(notes?.notes.length ? [{ slot: NOTES_SLOT, notes: notes.notes }] : [])]
            results.push({ op: i, slide: id, ...(said.length ? { notes: said } : {}) })
            break
          }
          case 'duplicate_slide': {
            const id = duplicateSlide(scratch, op.slide, random)
            fresh.add(id)
            touch(id)
            results.push({ op: i, slide: id })
            break
          }
          case 'set_layout': {
            const cur = slideOf(scratch, op.slide)
            if (cur && isHtmlLayout(cur.layout)) {
              return stop({
                reason: 'layout_kind_change',
                slide: op.slide,
                detail:
                  'this is an HTML slide; it cannot change to a layout. Add a new slide with add_slide and delete this one with delete_slide',
              })
            }
            touch(op.slide)
            if (cur?.layout === op.layout) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            setLayout(scratch, op.slide, op.layout)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'move_slide': {
            if (op.after === op.slide)
              return stop({ reason: 'bad_request', slide: op.slide, detail: 'a slide cannot be placed after itself' })
            const list = readAllSlides(scratch)
            const at = list.findIndex((s) => s.id === op.slide)
            const prev = at > 0 ? (list[at - 1] as { id: string }).id : null
            touch(op.slide)
            if (prev === op.after) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            moveSlide(scratch, op.slide, op.after, random)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'delete_slide': {
            // 章の印は次のスライドへ移る（`deleteSlide`）。下見に出すため、次のスライドも触ったものに入れる。
            const list = readAllSlides(scratch)
            const at = list.findIndex((s) => s.id === op.slide)
            const next = list[at + 1]
            deleteSlide(scratch, op.slide)
            touch(op.slide)
            if (at >= 0 && list[at]?.chapter !== undefined && next) touch(next.id)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'set_chapter': {
            const cur = readAllSlides(scratch).find((s) => s.id === op.slide)
            touch(op.slide)
            if ((cur?.chapter ?? null) === op.title) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            setChapter(scratch, op.slide, op.title)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'set_notes': {
            const parsed = parseNotes(op.markdown, { op: i, slide: op.slide })
            if ('problems' in parsed) return failWith(parsed.problems)
            const w = writeSlot(scratch, op.slide, NOTES_SLOT, parsed.nodes, fresh.has(op.slide), ctx)
            if (!w.ok) return failWith([{ op: i, ...w.problem }])
            touch(op.slide)
            results.push({
              op: i,
              slide: op.slide,
              slot: NOTES_SLOT,
              ...(w.changed ? {} : { unchanged: true as const }),
              ...(parsed.notes.length ? { notes: [{ slot: NOTES_SLOT, notes: parsed.notes }] } : {}),
            })
            break
          }
          case 'set_slot': {
            const cur = slideOf(scratch, op.slide)
            if (!cur) return stop({ reason: 'slide_not_found', slide: op.slide })
            if (isHtmlLayout(cur.layout)) {
              return stop({
                reason: 'slot_on_html_slide',
                slide: op.slide,
                slot: op.slot,
                detail: 'this is an HTML slide; it has no slots. Change its source with set_html or replace_html',
              })
            }
            const shown = slotsOf(cur.layout)
            if (!shown.includes(op.slot)) {
              return stop({
                reason: 'slot_not_in_layout',
                slide: op.slide,
                slot: op.slot,
                layout_slots: shown,
                detail: `the ${cur.layout} layout shows ${shown.join(', ')}; change the layout first (set_layout)`,
              })
            }
            const parsed = parseSlot(op.slot, op.markdown)
            if (!parsed.ok) {
              return stop({
                reason: parsed.reason,
                slide: op.slide,
                slot: op.slot,
                detail: parsed.detail,
                allowed: parsed.allowed,
              })
            }
            const w = writeSlot(scratch, op.slide, op.slot, parsed.nodes, fresh.has(op.slide), ctx)
            if (!w.ok) return failWith([{ op: i, ...w.problem }])
            touch(op.slide)
            results.push({
              op: i,
              slide: op.slide,
              slot: op.slot,
              ...(w.changed ? {} : { unchanged: true as const }),
              ...(parsed.notes.length ? { notes: [{ slot: op.slot, notes: parsed.notes }] } : {}),
            })
            break
          }
          case 'set_html':
          case 'replace_html': {
            const cur = slideOf(scratch, op.slide)
            if (!cur) return stop({ reason: 'slide_not_found', slide: op.slide })
            if (!isHtmlLayout(cur.layout)) {
              return stop({
                reason: 'not_html_slide',
                slide: op.slide,
                detail: `this slide uses the ${cur.layout} layout; change its slots with set_slot (an HTML slide is added with add_slide, layout html)`,
              })
            }
            const before = readSlideHtml(scratch, op.slide)
            let next = op.op === 'set_html' ? op.html : before
            if (op.op === 'replace_html') {
              const found = places(before, op.find)
              if (found.count === 0) return stop({ reason: 'find_not_found', slide: op.slide })
              if (found.count > 1)
                return stop({ reason: 'find_ambiguous', slide: op.slide, count: countAll(before, op.find) })
              next = before.slice(0, found.at) + op.replace + before.slice(found.at + op.find.length)
            }
            touch(op.slide)
            sources.html.add(op.slide)
            sources.htmlOp.set(op.slide, i)
            if (next === before) {
              results.push({ op: i, slide: op.slide, unchanged: true })
              break
            }
            // 前後の同じ所は残す（`replaceText`。人が同時に打っている位置を、なるべく動かさない）。
            setSlideHtml(scratch, op.slide, next)
            results.push({ op: i, slide: op.slide })
            break
          }
          case 'set_theme': {
            const base = readTheme(scratch)
            const checked = checkTheme(op.theme, base)
            if (!checked.ok) return failWith(themeProblems(op.theme, { op: i }))
            const keys = (Object.keys(op.theme) as ThemeKey[]).filter(
              (k) => JSON.stringify(checked.theme[k]) !== JSON.stringify(base[k]),
            )
            if (keys.length === 0) {
              results.push({ op: i, deck: 'theme', unchanged: true })
              break
            }
            writeTheme(scratch, checked.theme, keys)
            results.push({ op: i, deck: 'theme' })
            break
          }
          case 'set_css': {
            sources.css = true
            if (readDeckCss(scratch) === op.css) {
              results.push({ op: i, deck: 'css', unchanged: true })
              break
            }
            setDeckCss(scratch, op.css)
            results.push({ op: i, deck: 'css' })
            break
          }
        }
      } catch (err) {
        if (err instanceof SlidesError) {
          if (err.code === 'too_many_slides')
            return stop({ reason: 'too_many_slides', detail: err.message.slice(0, 200) })
          if (err.code === 'no_slide' || err.code === 'bad_position')
            return stop({ reason: 'slide_not_found', detail: err.message.slice(0, 200) })
          if (err.code === 'bad_layout')
            return stop({ reason: 'layout_kind_change', detail: err.message.slice(0, 200) })
          return stop({ reason: 'bad_request', detail: err.message.slice(0, 200) })
        }
        throw err
      }
    }
    return finish(doc, scratch, updates, results, touched, [...bound], sources)
  } finally {
    scratch.destroy()
  }
}

/** この依頼で書いた（または書こうとした）ソース。知らせ（7.4）を出す所。 */
interface Sources {
  html: Set<string>
  /** そのスライドの HTML を最後に書いた操作の番号（`chart_invalid` の op に出す）。 */
  htmlOp: Map<string, number>
  css: boolean
}

/** 何か所にあるか（2か所目で止める）。ページの replace と同じ。 */
function places(text: string, find: string): { count: number; at: number } {
  const at = text.indexOf(find)
  if (at < 0) return { count: 0, at }
  return { count: text.indexOf(find, at + 1) < 0 ? 1 : 2, at }
}

/** 重ならずに何か所あるか（答えに出す数。数えるのは 1,000 まで）。 */
function countAll(text: string, find: string): number {
  let n = 0
  for (let at = text.indexOf(find); at >= 0 && n < 1000; at = text.indexOf(find, at + find.length)) n++
  return n
}

/**
 * 大きさ（UTF-8）を、部屋の検査（html-check.ts の `htmlProbeRule`）と同じ数え方で、先に断る。増やした根だけ見る
 * （越えた所から減らすのは通す）。
 */
function sizeProblems(doc: Y.Doc, scratch: Y.Doc): SlidesProblem[] {
  const problems: SlidesProblem[] = []
  let grew = false
  for (const name of scratch.share.keys()) {
    if (name !== DECK_CSS_KEY && !name.startsWith(HTML_PREFIX)) continue
    const after = htmlBytes(scratch, name)
    const was = htmlBytes(doc, name)
    if (after <= was) continue
    grew = true
    const css = name === DECK_CSS_KEY
    const max = css ? MAX_DECK_CSS_BYTES : MAX_HTML_BYTES
    if (after > max) {
      problems.push({
        op: -1,
        reason: 'too_long',
        ...(css ? {} : { slide: name.slice(HTML_PREFIX.length) }),
        detail: css
          ? `the shared CSS would be ${after} bytes; it may be up to ${max / 1024} KiB (UTF-8)`
          : `the source of this HTML slide would be ${after} bytes; it may be up to ${max / 1024} KiB (UTF-8)`,
      })
    }
  }
  if (grew && problems.length === 0) {
    const total = deckHtmlBytes(scratch)
    if (total > MAX_DECK_HTML_BYTES && total > deckHtmlBytes(doc)) {
      problems.push({
        op: -1,
        reason: 'too_long',
        detail: `the HTML and CSS of the deck would be ${total} bytes; a deck may hold up to ${MAX_DECK_HTML_BYTES / 1024 / 1024} MiB (UTF-8)`,
      })
    }
  }
  return problems
}

/** テーマ・共通の CSS の変化（下見）。変わらなければ null。 */
function deckChange(doc: Y.Doc, scratch: Y.Doc): DeckChange | null {
  const a = themePatchOf(doc) as Record<string, unknown>
  const b = themePatchOf(scratch) as Record<string, unknown>
  const text = (v: unknown) => (v === undefined ? null : JSON.stringify(v))
  const theme = THEME_KEYS.map((key) => ({ key, before: text(a[key]), after: text(b[key]) })).filter(
    (r) => r.before !== r.after,
  )
  const css = pageDiff(readDeckCss(doc), readDeckCss(scratch)).hunks
  if (theme.length === 0 && css.length === 0) return null
  return { ...(theme.length ? { theme } : {}), ...(css.length ? { css } : {}) }
}

/** html-lint の知らせを、答えの形に直す。 */
function lintWarning(slide: string, issue: HtmlLintIssue): SlotWarning {
  switch (issue.kind) {
    case 'small_text':
    case 'outside':
      return { slide, warning: issue.kind, count: issue.count, samples: issue.samples }
    case 'too_much_text':
      return { slide, warning: 'too_much_text', chars: issue.chars, max: issue.max }
    case 'duplicate_style':
      return { slide, warning: 'duplicate_style', count: issue.count }
  }
}

/** 書いたソースを文字として読んで分かる知らせ（7.4）。 */
function sourceWarnings(scratch: Y.Doc, sources: Sources): SlotWarning[] {
  const out: SlotWarning[] = []
  for (const s of readAllSlides(scratch)) {
    if (!sources.html.has(s.id) || !isHtmlLayout(s.layout)) continue
    const scan = scanSlideHtml(readSlideHtml(scratch, s.id))
    if (scan.scripts > 0) out.push({ slide: s.id, warning: 'scripts_ignored', count: scan.scripts })
    if (scan.external > 0)
      out.push({ slide: s.id, warning: 'external_blocked', count: scan.external, urls: scan.externalUrls })
    if (scan.noText) out.push({ slide: s.id, warning: 'no_text' })
    if (scan.attachments.length) out.push({ slide: s.id, warning: 'attachments', ids: scan.attachments })
    // TJ-6（7.6）: 崩れやすい所（断らない）と、ノートの無い枚。
    for (const issue of lintSlideHtml(readSlideHtml(scratch, s.id))) out.push(lintWarning(s.id, issue))
    if (readSlotNodes(scratch, s.id, NOTES_SLOT).length === 0) out.push({ slide: s.id, warning: 'no_notes' })
  }
  if (sources.css) {
    const css = readDeckCss(scratch)
    const ext = cssExternal(css)
    if (ext.length)
      out.push({
        css: true,
        warning: 'external_blocked',
        count: ext.length,
        urls: ext.slice(0, 5).map((u) => u.slice(0, 200)),
      })
    const ids = htmlAttachmentIds(css)
    if (ids.length) out.push({ css: true, warning: 'attachments', ids })
    for (const issue of lintDeckCss(css))
      if (issue.kind === 'small_text')
        out.push({ css: true, warning: 'small_text', count: issue.count, samples: issue.samples })
  }
  return out
}

/**
 * `<bp-chart>`（TJ-3。7.3・9.4）: 書いた HTML のスライドで、**新しく**描けなくなる塊と、増やして上限（1枚 8）を越える数を
 * `chart_invalid` で断る。前から描けなかった塊（人が打っている途中など）は、同じ文字のままなら断らない（ほかの直しを止めない）。
 */
export function chartProblems(
  before: string,
  after: string,
  where: Pick<SlidesProblem, 'op' | 'slide' | 'slide_index'>,
): SlidesProblem[] {
  const a = bpChartProblems(after)
  if (a.problems.length === 0) return []
  const b = bpChartProblems(before)
  const had = new Map<string, number>()
  for (const p of b.problems) if (p.failure !== 'too_many') had.set(p.raw, (had.get(p.raw) ?? 0) + 1)
  const out: SlidesProblem[] = []
  for (const p of a.problems) {
    if (p.failure === 'too_many') {
      if (a.count > b.count)
        out.push({ ...where, reason: 'chart_invalid', detail: `${a.count} <bp-chart> blocks; ${p.detail}` })
      continue
    }
    const left = had.get(p.raw) ?? 0
    if (left > 0) {
      had.set(p.raw, left - 1)
      continue
    }
    out.push({
      ...where,
      reason: 'chart_invalid',
      detail: `<bp-chart> number ${p.index + 1}: ${p.failure === 'chart' ? `the chart text cannot be read (${p.detail})` : p.detail}`,
    })
  }
  return out
}

/** 書いた HTML のスライドの `<bp-chart>` を確かめる（`chartProblems`）。 */
function bpChartFailures(doc: Y.Doc, scratch: Y.Doc, sources: Sources): SlidesProblem[] {
  const out: SlidesProblem[] = []
  for (const id of sources.html) {
    const after = readSlideHtml(scratch, id)
    const before = doc.share.has(htmlRootName(id)) ? readSlideHtml(doc, id) : ''
    if (after === before) continue
    out.push(...chartProblems(before, after, { op: sources.htmlOp.get(id) ?? -1, slide: id }))
  }
  return out
}

function finish(
  doc: Y.Doc,
  scratch: Y.Doc,
  updates: Uint8Array[],
  results: SlidesOpResult[],
  touched: string[],
  bound: string[],
  sources: Sources = { html: new Set(), htmlOp: new Map(), css: false },
): SlidesPlan {
  const big = sizeProblems(doc, scratch)
  if (big.length) return failWith(big)
  const charts = bpChartFailures(doc, scratch, sources)
  if (charts.length) return failWith(charts)
  const ids = new Set(touched)
  // 前からあるソース（写しの見分け。デッキの全部の HTML のスライドから）と、そのソースを持つスライド。
  const owners = new Map<string, string[]>()
  for (const x of readAllSlides(doc)) {
    if (!isHtmlLayout(x.layout)) continue
    const h = readSlideHtml(doc, x.id)
    if (h.length <= HTML_PREVIEW_HEAD_CHARS) continue
    owners.set(h, [...(owners.get(h) ?? []), x.id])
  }
  const known = new Set(owners.keys())
  // 写しを頭だけ見せるなら、元のスライドも承認に結ぶ（承認までに元が直されたら、見せていない後ろを足さない。TG-3
  // レビュー2往復め。duplicate_slide は元を bound に入れているが、add_slide で同じソースを書く道は入れていなかった）。
  const boundAll = new Set(bound)
  if (owners.size > 0) {
    const had = new Set(readAllSlides(doc).map((x) => x.id))
    const htmlNow = new Set(
      readAllSlides(scratch)
        .filter((x) => isHtmlLayout(x.layout))
        .map((x) => x.id),
    )
    for (const id of touched) {
      if (had.has(id) || !htmlNow.has(id)) continue
      for (const owner of owners.get(readSlideHtml(scratch, id)) ?? []) boundAll.add(owner)
    }
  }
  const changes = changeRows(snapOf(doc, ids), snapOf(scratch, ids), touched, known)
  const deck = deckChange(doc, scratch)
  const summary: SlidesSummary = { added: 0, edited: 0, moved: 0, deleted: 0 }
  for (const c of changes) {
    if (c.change === 'add') summary.added++
    else if (c.change === 'delete') summary.deleted++
    else if (c.change === 'move') summary.moved++
    else summary.edited++
  }
  const warnings: SlotWarning[] = []
  for (const s of readSlides(scratch)) {
    if (!ids.has(s.id)) continue
    for (const f of fitSlide(scratch, s))
      if (f.overflow) warnings.push({ slide: s.id, slot: f.slot, warning: 'overflow' })
  }
  // 書いた（変わった・足した）本文の欄のグラフだけを見る（前からある、触らなかったグラフは知らせない）。
  for (const c of changes) {
    if (c.change === 'delete') continue
    for (const slot of c.slots) {
      if (slot.after === null || (slot.name !== 'body' && slot.name !== 'body2')) continue
      const reason = chartFailure(readSlotNodes(scratch, c.slide, slot.name))
      if (reason) warnings.push({ slide: c.slide, slot: slot.name, warning: 'chart_unreadable', reason })
    }
  }
  warnings.push(...sourceWarnings(scratch, sources))
  const update = (changes.length === 0 && deck === null) || updates.length === 0 ? null : Y.mergeUpdates(updates)
  return { ok: true, update, results, changes, summary, bound: [...boundAll], warnings, deck }
}

function planCreate(doc: Y.Doc, raw: unknown, ctx: SlidesPlanContext): SlidesPlan {
  const read = readCreate(raw, ctx.html)
  if ('problems' in read) return failWith(read.problems)
  // 空のデッキにだけ作る（同じ依頼の送り直し・承認の後に人が足していたら、作らない）。
  if (doc.share.has(SLIDES_KEY) && slidesKv(doc).size > 0) {
    return failWith([
      { op: -1, reason: 'not_empty', detail: 'the deck already has slides; use slides_edit (add_slide)' },
    ])
  }
  const parsed = parseCreate(read.slides)
  if ('problems' in parsed) return failWith(parsed.problems)
  const scratch = makeScratch(doc)
  const updates: Uint8Array[] = []
  scratch.on('update', (u: Uint8Array) => updates.push(u))
  try {
    const ids = parsed.slides.length
      ? createDeck(scratch, parsed.slides, ctx.random !== undefined ? { random: ctx.random } : {})
      : []
    if (read.theme !== undefined) {
      const checked = checkTheme(read.theme, readTheme(scratch))
      if (!checked.ok) return failWith(themeProblems(read.theme, { op: -1 }))
      writeTheme(scratch, checked.theme, Object.keys(read.theme) as ThemeKey[])
    }
    if (read.css !== undefined && read.css !== '') setDeckCss(scratch, read.css)
    const notes = parsed.notes.flatMap((n) =>
      ids[n.index] ? [{ slide: ids[n.index] as string, slot: n.slot, notes: n.notes }] : [],
    )
    const results: SlidesOpResult[] = [
      {
        op: 0,
        slide: ids[0] ?? '',
        slides: ids,
        ...(notes.length ? { notes } : {}),
      },
    ]
    const html = new Set(ids.filter((_, i) => parsed.slides[i]?.layout === 'html'))
    return finish(doc, scratch, updates, results, ids, [], { html, htmlOp: new Map(), css: read.css !== undefined })
  } catch (err) {
    if (err instanceof SlidesError && err.code === 'too_many_slides') {
      return failWith([{ op: -1, reason: 'too_many_slides', detail: err.message.slice(0, 200) }])
    }
    throw err
  } finally {
    scratch.destroy()
  }
}

/** 作る中身の欄を読む（本体の道具も、作る前に使う）。HTML のスライドはソースのまま（大きさは request.ts で確かめた）。 */
export function parseCreate(
  slides: NewSlideInput[],
):
  | { slides: NewSlide[]; notes: { index: number; slot: TabSlot; notes: SlotNote[] }[] }
  | { problems: SlidesProblem[] } {
  const out: NewSlide[] = []
  const notes: { index: number; slot: TabSlot; notes: SlotNote[] }[] = []
  const problems: SlidesProblem[] = []
  for (const [index, s] of slides.entries()) {
    if (s.layout === 'html') {
      const n = s.notes !== undefined ? parseNotes(s.notes, { op: -1, slide_index: index }) : null
      if (n && 'problems' in n) {
        problems.push(...n.problems)
        continue
      }
      const charts = chartProblems('', s.html, { op: -1, slide_index: index })
      if (charts.length) {
        problems.push(...charts)
        continue
      }
      out.push({
        layout: 'html',
        html: s.html,
        ...(n?.nodes.length ? { notes: n.nodes } : {}),
        ...(s.chapter !== undefined ? { chapter: s.chapter } : {}),
      })
      if (n?.notes.length) notes.push({ index, slot: NOTES_SLOT, notes: n.notes })
      continue
    }
    const p = parseNewSlots(s.layout, s.slots ?? {}, { op: -1, slide_index: index })
    const n = s.notes !== undefined ? parseNotes(s.notes, { op: -1, slide_index: index }) : null
    if ('problems' in p || (n && 'problems' in n)) {
      if ('problems' in p) problems.push(...p.problems)
      if (n && 'problems' in n) problems.push(...n.problems)
      continue
    }
    out.push({
      layout: s.layout,
      slots: p.nodes,
      ...(n?.nodes.length ? { notes: n.nodes } : {}),
      ...(s.chapter !== undefined ? { chapter: s.chapter } : {}),
    })
    for (const x of p.notes) notes.push({ index, ...x })
    if (n?.notes.length) notes.push({ index, slot: NOTES_SLOT, notes: n.notes })
  }
  return problems.length ? { problems } : { slides: out, notes }
}

/** 承認の後、実行の前の確かめ: 結びつけた番号が今と違う・スライドが生きていないものを返す。空なら実行してよい。 */
export function staleSlides(
  doc: Y.Doc,
  expected: readonly (readonly [string, number])[],
  revOf: RevOf,
): { id: string; changed_at_version: number | null }[] {
  const live = liveIds(doc)
  const out: { id: string; changed_at_version: number | null }[] = []
  for (const [id, ver] of expected) {
    const rev = revOf(id) ?? 0
    // デッキ（テーマと共通の CSS）は番号だけを見る。
    if (id === DECK_BOUND_ID) {
      if (rev !== ver) out.push({ id, changed_at_version: revOf(id) })
      continue
    }
    // 欄のタブの ID は `<スライドの ID>-<欄>`。スライドが生きていることも見る。
    const slideId = id.includes('-') ? id.slice(0, id.lastIndexOf('-')) : id
    if (!live.has(slideId) || rev !== ver) out.push({ id, changed_at_version: revOf(id) })
  }
  return out
}

export function boundSlideRevs(ids: readonly string[], revOf: RevOf): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of ids) out[id] = revOf(id) ?? 0
  return out
}
