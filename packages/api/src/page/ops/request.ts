// ページの道具（TP-3。SPEC v07 4.6、3b 章の V7）の依頼の形。本体（Worker の道具。部屋に頼む前の確かめ）と部屋
// （`#editPage`。実際に書く前の確かめ）の両方が使う（決まりを2つに書かない）。
//
//   操作（page_edit の ops）:
//     replace     { find, replace }   前の文字列 → 後の文字列。**前の文字列が、今のソースにちょうど1か所**でなければ失敗。
//                                     元にした番号は照らさない（人がほかの所を打っていても通る）。
//     rewrite     { source }          ソースを全部書き換える。元にした番号より後にページが変わっていたら断る。
//     set_format  { format }          形（html・react・svg・mermaid）。元にした番号より後にページが変わっていたら断る。
//   作る（page_create の中身）: { format, source }。空のページにだけ。
//
// 文字は、そのまま持つ（無害にしない。守りは枠。SPEC v07 4.3）。ただし、対にならないサロゲートの字は断る（Yjs の文字の
// 位置が字の途中を指し、壊れた字ができるため）。

import { isPageFormat, PAGE_FORMATS, PAGE_LIMITS, type PageFormat } from '@app/shared'

/** 1つの依頼の操作の数の上限。 */
export const PAGE_EDIT_MAX_OPS = 100
/** 1つの依頼の文字の合計（find・replace・source の合計。UTF-16 の単位）。ソースの上限の2つ分。 */
export const PAGE_EDIT_MAX_CHARS = 2 * PAGE_LIMITS.sourceBytes

export const PAGE_OP_NAMES = ['replace', 'rewrite', 'set_format'] as const
export type PageOpName = (typeof PAGE_OP_NAMES)[number]

export type PageOp =
  | { op: 'replace'; find: string; replace: string }
  | { op: 'rewrite'; source: string }
  | { op: 'set_format'; format: PageFormat }

export interface PageCreateInput {
  format: PageFormat
  source: string
}

/** 断る理由（答えの `problems[].reason`）。 */
export type PageReason =
  | 'bad_request'
  | 'base_version_in_future'
  | 'page_changed'
  | 'find_not_found'
  | 'find_ambiguous'
  | 'anchor_changed'
  | 'too_long'
  | 'not_empty'

export interface PageProblem {
  /** 何番目の操作か（0から）。依頼の全体なら -1。 */
  op: number
  reason: PageReason
  /** ページ（ソースか形）が最後に変わった改訂番号（`page_changed`）。 */
  changed_at_version?: number
  /** 見つかった数（`find_ambiguous`）。 */
  count?: number
  detail?: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 対にならないサロゲートの字が無いか。 */
export function isWellFormedText(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1)
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

const OP_KEYS: Record<PageOpName, readonly string[]> = {
  replace: ['op', 'find', 'replace'],
  rewrite: ['op', 'source'],
  set_format: ['op', 'format'],
}

/** 操作の並びを、形だけ確かめて読む（今のソースは見ない）。 */
export function readPageOps(raw: unknown): { ops: PageOp[] } | { problems: PageProblem[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: 'ops must be a list of 1 or more operations' }] }
  }
  if (raw.length > PAGE_EDIT_MAX_OPS) {
    return { problems: [{ op: -1, reason: 'too_long', detail: `up to ${PAGE_EDIT_MAX_OPS} operations` }] }
  }
  const ops: PageOp[] = []
  const problems: PageProblem[] = []
  let chars = 0
  const text = (i: number, name: string, v: unknown, min: number): string | null => {
    if (typeof v !== 'string' || v.length < min) {
      problems.push({ op: i, reason: 'bad_request', detail: `${name} must be text${min ? ' (not empty)' : ''}` })
      return null
    }
    if (!isWellFormedText(v)) {
      problems.push({ op: i, reason: 'bad_request', detail: `${name} has a broken character (a lone surrogate)` })
      return null
    }
    chars += v.length
    return v
  }
  for (const [i, op] of raw.entries()) {
    if (!isRecord(op) || typeof op.op !== 'string' || !(PAGE_OP_NAMES as readonly string[]).includes(op.op)) {
      problems.push({ op: i, reason: 'bad_request', detail: `op must be one of ${PAGE_OP_NAMES.join(', ')}` })
      continue
    }
    const name = op.op as PageOpName
    const extra = Object.keys(op).filter((k) => !OP_KEYS[name].includes(k))
    if (extra.length) {
      problems.push({ op: i, reason: 'bad_request', detail: `unknown fields: ${extra.slice(0, 5).join(', ')}` })
      continue
    }
    if (name === 'replace') {
      const find = text(i, 'find', op.find, 1)
      const replace = text(i, 'replace', op.replace, 0)
      if (find !== null && replace !== null) ops.push({ op: 'replace', find, replace })
    } else if (name === 'rewrite') {
      const source = text(i, 'source', op.source, 0)
      if (source !== null) ops.push({ op: 'rewrite', source })
    } else if (!isPageFormat(op.format)) {
      problems.push({ op: i, reason: 'bad_request', detail: `format must be one of ${PAGE_FORMATS.join(', ')}` })
    } else ops.push({ op: 'set_format', format: op.format })
  }
  if (problems.length) return { problems }
  if (chars > PAGE_EDIT_MAX_CHARS) {
    return { problems: [{ op: -1, reason: 'too_long', detail: `up to ${PAGE_EDIT_MAX_CHARS} characters per request` }] }
  }
  return { ops }
}

/** 作る中身を、形だけ確かめて読む。 */
export function readPageCreate(raw: unknown): { page: PageCreateInput } | { problems: PageProblem[] } {
  if (!isRecord(raw) || Object.keys(raw).some((k) => k !== 'format' && k !== 'source')) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: 'create takes format and source' }] }
  }
  if (!isPageFormat(raw.format)) {
    return {
      problems: [{ op: -1, reason: 'bad_request', detail: `format must be one of ${PAGE_FORMATS.join(', ')}` }],
    }
  }
  if (typeof raw.source !== 'string' || !isWellFormedText(raw.source)) {
    return { problems: [{ op: -1, reason: 'bad_request', detail: 'source must be text without broken characters' }] }
  }
  return { page: { format: raw.format, source: raw.source } }
}

/**
 * 承認に結びつける、replace の1か所の前後の字（TP-3 のレビュー1往復めの必ず直す1）。下見の時に、その1か所（同じ依頼の前の操作を
 * 当てた後の位置）の前と後の `PAGE_ANCHOR_CHARS` 字を覚え、実行の時に、ちょうど1か所の前後が同じときだけ書く。
 */
export const PAGE_ANCHOR_CHARS = 64

export interface PageAnchor {
  /** 何番目の操作か（replace だけ）。 */
  op: number
  before: string
  after: string
}

/** 承認に保存した前後の字の並びを、形だけ確かめて読む。違えば null。 */
export function readPageAnchors(raw: unknown): PageAnchor[] | null {
  if (!Array.isArray(raw) || raw.length > PAGE_EDIT_MAX_OPS) return null
  const out: PageAnchor[] = []
  for (const a of raw) {
    if (!isRecord(a) || Object.keys(a).length !== 3) return null
    if (!Number.isSafeInteger(a.op) || (a.op as number) < 0 || (a.op as number) >= PAGE_EDIT_MAX_OPS) return null
    if (typeof a.before !== 'string' || typeof a.after !== 'string') return null
    if (a.before.length > PAGE_ANCHOR_CHARS + 1 || a.after.length > PAGE_ANCHOR_CHARS + 1) return null
    out.push({ op: a.op as number, before: a.before, after: a.after })
  }
  return out
}

/** UTF-8 のバイト数（TextEncoder を作らずに数える。対のサロゲートは4バイト）。 */
export function utf8Bytes(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4
      i++
    } else n += 3
  }
  return n
}
