// ページへのエージェントの書き込みの計算（TP-3。SPEC v07 4.6、3b 章の V7）。部屋（room.ts の `#editPage`）が、await を
// はさまずに呼ぶ。今の部屋の文書の写しの上で、操作を順に当て、1つの更新を作る。部屋は、それを人の更新と同じ検査（page/check.ts）
// に通して保存・配る。
//
// 照らすもの（名指ししたものだけ）:
//   replace     「前の文字列が、今のソース（前の操作を当てた後）に、ちょうど1か所」。元にした番号は見ない（人がほかの所を
//               打っていても通る）。
//   rewrite・set_format  ページ（ソースか形）が、元にした番号より後に変わっていないこと（`page_changed`）。
// 書き方: ソースは、変わった所だけを消して入れる（頭と尻の同じ所を残す）。同時に打っている人の、ほかの所の文字を消さない。
// 下見（承認）: 前と後の形と、ソースの「違う所だけ」（diff.ts）。結びつけ（`bindRev`）は、rewrite か set_format があるとき
// だけ（ページの番号）。replace だけなら、実行の時の「ちょうど1か所」と `meta_rev` で足りる（V7）。

import { PAGE_FORMAT_FIELD, PAGE_META_KEY, PAGE_SOURCE_KEY, type PageFormat } from '@app/shared'
import * as Y from 'yjs'
import { makeScratch } from '../../doc/ops/engine'
import { readPage } from '../content'
import { commonPrefix, commonSuffix, type PageDiff, pageDiff } from './diff'
import {
  PAGE_ANCHOR_CHARS,
  type PageAnchor,
  type PageOp,
  type PageProblem,
  readPageCreate,
  readPageOps,
  utf8Bytes,
} from './request'

export interface PagePlanContext {
  /** 部屋の今の改訂番号。 */
  version: number
  /** ページ（ソースか形）が最後に変わった改訂番号（まだなら 0）。 */
  pageRev: number
  /** ソースの UTF-8 のバイト数の上限。 */
  maxBytes: number
  /** 下見（前と後の違い）を作るか。 */
  preview?: boolean
  /**
   * 承認に結びつけた、replace の1か所の前後の字（承認の実行の時だけ）。その replace の「ちょうど1か所」の前後が、これと同じで
   * なければ書かない（`anchor_changed`）。人がほかの所を打っても、その1か所の近くでなければ止めない。
   */
  anchors?: readonly PageAnchor[] | null
}

export interface PageSummary {
  replaced: number
  rewritten: number
  format_set: number
}

export interface PageOpResult {
  op: number
  unchanged?: true
}

export interface PagePreview {
  /** 形が変わるとき、前と後。 */
  format: { before: PageFormat; after: PageFormat } | null
  diff: PageDiff
}

export type PagePlan =
  | {
      ok: true
      /** 当てる更新。何も変わらなければ null。 */
      update: Uint8Array | null
      results: PageOpResult[]
      summary: PageSummary
      /** 承認に、ページの番号を結びつけるか（rewrite・set_format・作る、があるとき）。 */
      bindRev: boolean
      /** 形を書き換えるなら、新しい形（出来事に入れる）。 */
      formatWritten: PageFormat | null
      /** replace ごとの、その1か所の前後の字（承認に結びつける）。 */
      anchors: PageAnchor[]
      preview: PagePreview | null
    }
  | {
      ok: false
      status: number
      error: string
      message: string
      fix: string
      problems: PageProblem[]
    }

const failWith = (problems: PageProblem[]): Extract<PagePlan, { ok: false }> => {
  const reasons = new Set(problems.map((p) => p.reason))
  if (reasons.has('too_long')) {
    return {
      ok: false,
      status: 413,
      error: 'too_large',
      message: 'The page source would be over its size limit. Nothing was written.',
      fix: 'Make the page smaller, or split it into several pages.',
      problems,
    }
  }
  if (reasons.has('bad_request')) {
    return {
      ok: false,
      status: 422,
      error: 'invalid',
      message: 'The request is not in the expected shape. Nothing was written.',
      fix: 'Fix the parts named in problems and send it again.',
      problems,
    }
  }
  if (reasons.has('anchor_changed')) {
    return {
      ok: false,
      status: 409,
      error: 'approval_stale',
      message:
        'The text around a place to replace changed after the approval was asked for, so it may not be the place the owner saw. Nothing was written.',
      fix: 'Read the page again and ask for a new approval.',
      problems,
    }
  }
  if (reasons.has('not_empty')) {
    return {
      ok: false,
      status: 409,
      error: 'not_empty',
      message: 'This page already has content. Nothing was written.',
      fix: 'Read it with page_read and change it with page_edit.',
      problems,
    }
  }
  return {
    ok: false,
    status: 409,
    error: 'conflict',
    message: 'The page does not match what the request expects. Nothing was written.',
    fix:
      'Read the page again with page_read. "find_not_found": the text is not in the source any more (or never was). ' +
      '"find_ambiguous": it is in more than one place; send a longer "find" that appears once. "page_changed": the ' +
      'page changed after "base_version"; read it and send the change again.',
    problems,
  }
}

/** 文字を、変わった所だけ書き換える（頭と尻の同じ所を残す）。 */
function writeText(text: Y.Text, before: string, after: string): void {
  const p = commonPrefix(before, after)
  const q = commonSuffix(before.slice(p), after.slice(p))
  const del = before.length - p - q
  if (del > 0) text.delete(p, del)
  const ins = after.slice(p, after.length - q)
  if (ins.length > 0) text.insert(p, ins)
}

/** ページに、形の値が書いてあるか（無ければ `html` と読む）。 */
function hasFormatValue(doc: Y.Doc): boolean {
  const root = doc.share.get(PAGE_META_KEY) as Y.AbstractType<unknown> | undefined
  const item = root?._map.get(PAGE_FORMAT_FIELD)
  return !!item && !item.deleted
}

/** 写しの上で、変わった所を当てて、1つの更新にする。 */
function build(
  doc: Y.Doc,
  from: { source: string; format: PageFormat },
  to: { source: string; format: PageFormat; writeFormat: boolean },
): Uint8Array | null {
  const scratch = makeScratch(doc)
  const updates: Uint8Array[] = []
  scratch.on('update', (u: Uint8Array) => updates.push(u))
  try {
    scratch.transact(() => {
      if (from.source !== to.source) writeText(scratch.getText(PAGE_SOURCE_KEY), from.source, to.source)
      if (to.writeFormat) scratch.getMap(PAGE_META_KEY).set(PAGE_FORMAT_FIELD, to.format)
    })
  } finally {
    scratch.destroy()
  }
  if (updates.length === 0) return null
  return updates.length === 1 ? (updates[0] as Uint8Array) : Y.mergeUpdates(updates)
}

/** 何か所にあるか（2か所目で止める）。 */
function places(text: string, find: string): { count: number; at: number } {
  const at = text.indexOf(find)
  if (at < 0) return { count: 0, at }
  return { count: text.indexOf(find, at + 1) < 0 ? 1 : 2, at }
}

export function planPageEdit(doc: Y.Doc, body: Record<string, unknown>, ctx: PagePlanContext): PagePlan {
  if (body.create !== undefined) return planCreate(doc, body.create, ctx)
  const base = body.base_version
  if (!Number.isSafeInteger(base) || (base as number) < 0) {
    return failWith([{ op: -1, reason: 'bad_request', detail: 'base_version must be an integer of 0 or more' }])
  }
  const baseVersion = base as number
  if (baseVersion > ctx.version) return failWith([{ op: -1, reason: 'base_version_in_future' }])
  const read = readPageOps(body.ops)
  if ('problems' in read) return failWith(read.problems)
  const ops: PageOp[] = read.ops

  const now = readPage(doc)
  let source = now.source
  let format = now.format
  let writeFormat = false
  const problems: PageProblem[] = []
  const results: PageOpResult[] = []
  const summary: PageSummary = { replaced: 0, rewritten: 0, format_set: 0 }
  let bindRev = false
  const anchors: PageAnchor[] = []
  for (const [i, op] of ops.entries()) {
    if (op.op === 'replace') {
      const found = places(source, op.find)
      if (found.count === 0) {
        problems.push({ op: i, reason: 'find_not_found' })
        continue
      }
      if (found.count > 1) {
        problems.push({ op: i, reason: 'find_ambiguous', count: countAll(source, op.find) })
        continue
      }
      const anchor = anchorAt(source, found.at, op.find.length, i)
      const want = ctx.anchors?.find((a) => a.op === i)
      if (want && (want.before !== anchor.before || want.after !== anchor.after)) {
        problems.push({
          op: i,
          reason: 'anchor_changed',
          detail: 'the text around the place to replace changed after the approval was asked for',
        })
        continue
      }
      anchors.push(anchor)
      summary.replaced++
      if (op.find === op.replace) {
        results.push({ op: i, unchanged: true })
        continue
      }
      source = source.slice(0, found.at) + op.replace + source.slice(found.at + op.find.length)
      results.push({ op: i })
      continue
    }
    // rewrite と set_format は、元にした番号に結びつく。
    bindRev = true
    if (ctx.pageRev > baseVersion) {
      problems.push({ op: i, reason: 'page_changed', changed_at_version: ctx.pageRev })
      continue
    }
    if (op.op === 'rewrite') {
      summary.rewritten++
      results.push(op.source === source ? { op: i, unchanged: true } : { op: i })
      source = op.source
    } else {
      summary.format_set++
      if (op.format === format) {
        results.push({ op: i, unchanged: true })
        continue
      }
      format = op.format
      writeFormat = true
      results.push({ op: i })
    }
  }
  if (problems.length) return failWith(problems)
  if (source !== now.source && utf8Bytes(source) > ctx.maxBytes) {
    return failWith([{ op: -1, reason: 'too_long', detail: `the source can be up to ${ctx.maxBytes} bytes (UTF-8)` }])
  }
  // 形を同じ値に戻した（前の操作で替えて、後の操作で元に）: 書かない（形の値が無いページの html も、読み方は同じ）。
  if (writeFormat && format === now.format) writeFormat = false
  const update = build(doc, now, { source, format, writeFormat })
  return {
    ok: true,
    update,
    results,
    summary,
    bindRev,
    formatWritten: writeFormat ? format : null,
    anchors,
    preview: ctx.preview ? previewOf(now, { source, format }) : null,
  }
}

/** 1か所の前と後の `PAGE_ANCHOR_CHARS` 字（対のサロゲートの途中で切らない）。 */
function anchorAt(text: string, at: number, length: number, op: number): PageAnchor {
  let from = Math.max(0, at - PAGE_ANCHOR_CHARS)
  const low = (i: number) => {
    const c = text.charCodeAt(i)
    return c >= 0xdc00 && c <= 0xdfff
  }
  if (from > 0 && low(from)) from--
  const end = at + length
  let to = Math.min(text.length, end + PAGE_ANCHOR_CHARS)
  if (to < text.length && low(to)) to++
  return { op, before: text.slice(from, at), after: text.slice(end, to) }
}

function countAll(text: string, find: string): number {
  let n = 0
  for (let at = text.indexOf(find); at >= 0 && n < 1000; at = text.indexOf(find, at + 1)) n++
  return n
}

function previewOf(
  before: { source: string; format: PageFormat },
  after: { source: string; format: PageFormat },
): PagePreview {
  return {
    format: before.format === after.format ? null : { before: before.format, after: after.format },
    diff: pageDiff(before.source, after.source),
  }
}

/** 空のページに、形とソースを入れる（page_create）。中身がもうあれば断る（同じ依頼の送り直しは、冪等の印が先に返す）。 */
function planCreate(doc: Y.Doc, raw: unknown, ctx: PagePlanContext): PagePlan {
  const read = readPageCreate(raw)
  if ('problems' in read) return failWith(read.problems)
  const now = readPage(doc)
  if (now.source !== '' || hasFormatValue(doc) || ctx.pageRev > 0) {
    return failWith([{ op: -1, reason: 'not_empty' }])
  }
  const { format, source } = read.page
  if (utf8Bytes(source) > ctx.maxBytes) {
    return failWith([{ op: -1, reason: 'too_long', detail: `the source can be up to ${ctx.maxBytes} bytes (UTF-8)` }])
  }
  const update = build(doc, now, { source, format, writeFormat: true })
  return {
    ok: true,
    update,
    results: [{ op: 0 }],
    summary: { replaced: 0, rewritten: source === '' ? 0 : 1, format_set: 1 },
    bindRev: true,
    formatWritten: format,
    anchors: [],
    preview: ctx.preview ? previewOf(now, { source, format }) : null,
  }
}
