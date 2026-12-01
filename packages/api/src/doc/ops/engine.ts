// エージェントの書き込み（doc_edit）の中身: ブロック単位の操作を、Yjs の更新に直す（SPEC v04 6.1、8.2。T2a-3）。
// 文書には `@app/editor` の docModel だけを通して触る（Tiptap の型を見ない）。
//
// 流れ:
//   1. 先に全部を確かめる（形、ブロックがあるか、元にした改訂番号より後に変わっていないか、Markdown が読めるか）。
//      1つでもだめなら、理由を全部集めて返す。文書には何も書かない。
//   2. 文書の「写し」の上で、操作を順に当てる。小さな手順（ステップ）ごとに Yjs の更新を1つ取る。写しの上で失敗したら
//      （探す文字が無い、人が触っているブロックの入れ直し、など）、そこでやめる。本物の文書には何も書いていない。
//   3. 取れた更新の並びを返す。本物の文書に入れるのは部屋（1つの更新にまとめて、確かめる → 保存する → 当てる → 配る）。
// 写しを使うので、本物の文書は「全部の操作が通ると分かった後」にだけ変わる（全部成功か全部失敗）。
//
// **照合（v04 6.1）**: 名指ししたブロック（差し替え・消す・文字の置き換え）が、元にした改訂番号より後に変わっていたら
// 全体を断る（409、理由は全部）。足す操作（後ろに挿入）の場所のブロックと、動かす操作は照合しない（試作B・C）。
//
// 元にしたもの: 試作B（doc-agent-edit/src/core/engine.ts）。変えた所: エディターのつなぎを docModel に、番号を
// 部屋の改訂番号に、言葉を英語に（API の決まり）。doc_create と doc_read は T2a-4（ここには無い）。
//
// **見える文字で探し、元の文字に書く（T2a-4。v04 付録C の B123）**: エージェントは、見えない字（異体字の印など）を
// 取り除いた文字を読む（mcp/untrusted.ts）。`replace_text` の探す文字と、文字だけのブロックの差し替えの比べは、
// 見える文字の上で行い、消す・入れるのは元の文字の位置にする（lib/invisible.ts の対応表）。変えない所の見えない字は残る。
import {
  type DocNode,
  MAX_TABS,
  type Run,
  assignIds,
  cleanTabTitle,
  docModel,
  insertTab,
  isBlockId,
  isSafeUrl,
  isTabId,
  listTabs,
  moveTab,
  newBlockId,
  newTabId,
  nodeId,
  removeTab,
  renameTab,
  stripMarkers,
  tabBody,
} from '@app/editor'
import * as Y from 'yjs'
import { stripInvisible, visibleOf } from '../../lib/invisible'
import type { Busy } from './presence'
import type { BlockTracker } from './tracker'
import { freshClientId } from '../../room/client-ids'

export type Op =
  | { op: 'replace_block'; id: string; markdown: string }
  | { op: 'insert_after'; after: string | null; markdown: string }
  | { op: 'delete_block'; id: string }
  /** ブロックを、after の後ろ（null なら先頭）へ動かす。ID は変わらない。 */
  | { op: 'move_block'; id: string; after: string | null }
  | { op: 'replace_text'; id: string; find: string; replace: string; occurrence?: number }
  // タブ（T2b-9）。タブの一覧は部屋だけが書く。ブロックの操作は、どれも `tab`（無ければ最初のタブ）に当てる。
  /** タブを足す。after: そのタブの後ろ（null なら先頭、無ければ最後）。markdown: 最初の中身（無ければ空の段落1つ）。 */
  | { op: 'add_tab'; title: string; after?: string | null; markdown?: string }
  | { op: 'rename_tab'; tab: string; title: string }
  /** タブを after の後ろ（null なら先頭）へ。 */
  | { op: 'move_tab'; tab: string; after: string | null }
  /** タブを消す（中身は文書の版から戻せる）。最後の1つは消せない。 */
  | { op: 'delete_tab'; tab: string }

/** タブの操作の名前（T2b-9）。 */
export const TAB_OPS = new Set(['add_tab', 'rename_tab', 'move_tab', 'delete_tab'])

export interface DocEditRequest {
  base_version: number
  tab?: string
  ops: Op[]
  /** true なら、書き込みを小さな更新に分けて流す（書いている様子が見える）。 */
  stream?: boolean
}

export type Reason =
  | 'bad_request'
  | 'tab_not_found'
  | 'base_version_in_future'
  | 'block_not_found'
  | 'block_deleted'
  | 'block_changed'
  | 'block_id_ambiguous'
  | 'block_busy'
  | 'bad_markdown'
  | 'empty_markdown'
  | 'unsafe_url'
  | 'too_large'
  | 'find_not_found'
  | 'find_ambiguous'
  | 'too_many_tabs'
  | 'last_tab'

export interface Problem {
  /** 何番目の操作か（0 から）。依頼の全体の問題なら -1。 */
  op: number
  reason: Reason
  block?: string
  /** そのブロックが最後に変わった改訂番号。 */
  changed_at_version?: number
  /** block_busy のとき: これだけ待ってから出し直す（ミリ秒）。 */
  retry_after_ms?: number
  /** block_busy のとき: このブロックで、続けて何回断られたか。 */
  attempts?: number
  /** block_busy が続いたとき: 入れ直しにならない直し方の案。 */
  suggestion?: string
  detail?: string
}

export interface OpResult {
  op: number
  /** 中身が変わったブロック。 */
  changed?: string[]
  /** 新しく作ったブロック（並びの順）。 */
  created?: string[]
  deleted?: string[]
  /**
   * 消して、同じ ID で入れ直したブロック（種類を変えた、動かした）。入れ直す前のブロックに、あとから届いた人の文字は、
   * 部屋が新しいブロックへ移す（文字を救う仕組み。60秒の間だけ）。
   */
  recreated?: string[]
  /** タブの操作（T2b-9）: 足した・名前を変えた・動かした・消したタブの ID。 */
  tab?: string
}

export interface Step {
  update: Uint8Array
  /** この手順のあとの、エージェントのカーソルの位置。 */
  cursor: Y.RelativePosition | null
}

export type EditError = 'conflict' | 'invalid' | 'busy' | 'too_large'

export type Plan =
  | { ok: true; tab: string; steps: Step[]; results: OpResult[] }
  | {
      ok: false
      status: 409 | 413 | 422
      error: EditError
      message: string
      fix: string
      version: number
      problems: Problem[]
    }

export interface EngineOptions {
  /** 流すときの、1つの更新に入れる文字数。 */
  chunkChars?: number
  /** 1つの依頼の操作の数の上限。 */
  maxOps?: number
  /** 1つの操作の Markdown の上限（文字）。 */
  maxMarkdownChars?: number
  /** 1つの依頼の、Markdown と置き換える文字の合計の上限（文字）。 */
  maxTotalChars?: number
}

/** 上限（SPEC v04 6.1: 操作200個、1依頼20万文字。仮）。 */
export const EDIT_LIMITS = { maxOps: 200, maxTotalChars: 200_000, chunkChars: 8 } as const

const STEP = Symbol('doc-edit-step')
const CONFLICT_REASONS = new Set<Reason>(['block_deleted', 'block_changed'])

export function fail(version: number, problems: Problem[]): Plan {
  const conflict = problems.some((p) => CONFLICT_REASONS.has(p.reason))
  if (problems.some((p) => p.reason === 'too_large')) {
    return {
      ok: false,
      status: 413,
      error: 'too_large',
      message: 'The request is too large. Nothing was written.',
      fix: 'Split the operations into several smaller requests.',
      version,
      problems,
    }
  }
  if (!conflict && problems.some((p) => p.reason === 'block_busy')) {
    return {
      ok: false,
      status: 409,
      error: 'busy',
      message:
        'A person is editing that block right now, so it cannot be rebuilt (type change or move). Nothing was written.',
      fix: 'Wait retry_after_ms and send it again, or change only the words without changing the block type (replace_text).',
      version,
      problems,
    }
  }
  return conflict
    ? {
        ok: false,
        status: 409,
        error: 'conflict',
        message: 'A block this request touches changed after base_version. Nothing was written.',
        fix: 'Read the document again (doc_read), apply your change on top of the current text, and send it again.',
        version,
        problems,
      }
    : {
        ok: false,
        status: 422,
        error: 'invalid',
        message: 'Some operations do not apply. Nothing was written.',
        fix: 'Look at the reasons in problems, fix the operations, and send them again.',
        version,
        problems,
      }
}

/** 文字の並びを、サロゲートペアを割らずに、n 文字ずつに分ける。 */
export function chunksOf(text: string, n: number): string[] {
  if (!Number.isFinite(n) || text.length <= n) return text ? [text] : []
  const out: string[] = []
  let cur = ''
  let count = 0
  for (const ch of text) {
    cur += ch
    if (++count >= n) {
      out.push(cur)
      cur = ''
      count = 0
    }
  }
  if (cur) out.push(cur)
  return out
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff

/** 前と後ろの同じ部分の長さ（サロゲートペアの途中で切らない）。 */
export function commonEnds(a: string, b: string): { prefix: number; suffix: number } {
  const max = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < max && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++
  if (prefix > 0 && isHigh(a.charCodeAt(prefix - 1))) prefix--
  let suffix = 0
  while (suffix < max - prefix && a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)) suffix++
  if (suffix > 0 && isLow(a.charCodeAt(a.length - suffix))) suffix--
  return { prefix, suffix }
}

export function sameAttrs(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  const ka = Object.keys(a ?? {}).sort()
  const kb = Object.keys(b ?? {}).sort()
  if (ka.length !== kb.length) return false
  return ka.every((k, i) => k === kb[i] && JSON.stringify(a?.[k]) === JSON.stringify(b?.[k]))
}

type Delta = { insert: unknown; attributes?: Record<string, unknown> }[]
const deltaOf = (text: Y.XmlText): Delta => text.toDelta() as Delta
const plainOf = (text: Y.XmlText): string =>
  deltaOf(text)
    .map((d) => (typeof d.insert === 'string' ? d.insert : ''))
    .join('')

function runsOfText(text: Y.XmlText): Run[] {
  const runs: Run[] = []
  for (const d of deltaOf(text)) {
    if (typeof d.insert === 'string' && d.insert.length) runs.push({ text: d.insert, attrs: d.attributes ?? {} })
  }
  return runs
}

function normalizeRuns(runs: Run[]): Run[] {
  const out: Run[] = []
  for (const r of runs) {
    if (!r.text) continue
    const last = out[out.length - 1]
    if (last && sameAttrs(last.attrs, r.attrs)) last.text += r.text
    else out.push({ text: r.text, attrs: r.attrs })
  }
  return out
}

/** 元の文字の runs を、見える文字の runs にする（書式は、その字の元の位置の書式）。 */
function visibleRuns(raw: Run[], visible: { text: string; map: number[] }): Run[] {
  const attrsAt: Record<string, unknown>[] = []
  for (const r of raw) for (let i = 0; i < r.text.length; i++) attrsAt.push(r.attrs)
  const out: Run[] = []
  for (let k = 0; k < visible.text.length; k++) {
    out.push({ text: visible.text[k] as string, attrs: attrsAt[visible.map[k] as number] ?? {} })
  }
  return normalizeRuns(out)
}

/** runs の [from, to) の部分。 */
function sliceRuns(runs: Run[], from: number, to: number): Run[] {
  const out: Run[] = []
  let pos = 0
  for (const r of runs) {
    const start = Math.max(from, pos)
    const end = Math.min(to, pos + r.text.length)
    if (end > start) out.push({ text: r.text.slice(start - pos, end - pos), attrs: r.attrs })
    pos += r.text.length
  }
  return out
}

/**
 * 文書の写し。clientID は毎回新しい1回きりの番号で、文書にある番号を避ける（部屋が作る更新は、人の更新と番号が重ならない。
 * TC-9 のレビューの軽い3）。
 */
export function makeScratch(doc: Y.Doc): Y.Doc {
  const scratch = new Y.Doc({ gc: false })
  scratch.clientID = freshClientId(doc)
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
  return scratch
}

export interface PlanContext {
  /** 今の改訂番号。 */
  version: number
  tracker: BlockTracker
  /** そのブロックを、今、人が触っているか。「消して入れ直す」操作の前にだけ聞く。 */
  busy: (id: string) => Busy | null
  /**
   * タブの一覧（`listTabs`）の代わりに見るタブの ID（TL-3。スライドの欄はタブだが、タブの一覧を持たないため）。
   * 渡さなければ今までどおり。口を足しただけで、決まりの中身は変えない。
   */
  tabIds?: readonly string[]
}

export class DocEngine {
  readonly opts: Required<EngineOptions>

  constructor(opts: EngineOptions = {}) {
    this.opts = {
      chunkChars: opts.chunkChars ?? EDIT_LIMITS.chunkChars,
      maxOps: opts.maxOps ?? EDIT_LIMITS.maxOps,
      maxMarkdownChars: opts.maxMarkdownChars ?? EDIT_LIMITS.maxTotalChars,
      maxTotalChars: opts.maxTotalChars ?? EDIT_LIMITS.maxTotalChars,
    }
  }

  /** リンクの URL を確かめる。危ないものがあれば、その URL を返す。 */
  unsafeUrl(nodes: DocNode[]): string | null {
    for (const node of nodes) {
      for (const url of docModel.urls(node)) if (!isSafeUrl(url)) return url
    }
    return null
  }

  /**
   * ID の手当て: ID が無いブロック・単位に ID を付け、同じ ID が2つ以上あるものは、「元」（先に知っていた方）を残して、
   * ほかに新しい ID を付ける。要らなければ null。
   */
  planRepairIds(doc: Y.Doc, tracker: BlockTracker): Uint8Array | null {
    if (!tracker.needsRepair) return null
    const scratch = makeScratch(doc)
    const updates: Uint8Array[] = []
    scratch.on('update', (u: Uint8Array) => updates.push(u))
    const fix = (real: Y.XmlElement, copy: Y.XmlElement) => {
      const id = docModel.blockId(real)
      const dup = id !== null && tracker.duplicates.has(id) && tracker.original(id) !== real
      if (id === null || dup) docModel.setBlockId(copy, newBlockId())
    }
    scratch.transact(() => {
      for (const tab of listTabs(doc)) {
        // 本物と写しは同じ形なので、同じ順にたどれば対になる。
        const reals = docModel.blocks(docModel.root(doc, tab.id))
        const copies = docModel.blocks(docModel.root(scratch, tab.id))
        reals.forEach((real, i) => {
          const copy = copies[i]
          if (!copy) return
          fix(real, copy)
          const ru = docModel.units(real)
          const cu = docModel.units(copy)
          ru.forEach((u, j) => {
            const c = cu[j]
            if (c) fix(u.unit, c.unit)
          })
        })
      }
    })
    scratch.destroy()
    return updates.length ? Y.mergeUpdates(updates) : null
  }

  plan(doc: Y.Doc, req: DocEditRequest, ctx: PlanContext): Plan {
    const { version, tracker } = ctx
    const problems: Problem[] = []
    const bad = (op: number, reason: Reason, extra: Partial<Problem> = {}) => problems.push({ op, reason, ...extra })

    // 1. 形
    if (!req || typeof req !== 'object' || !Number.isInteger(req.base_version) || req.base_version < 0) {
      return fail(version, [{ op: -1, reason: 'bad_request', detail: 'base_version must be an integer of 0 or more' }])
    }
    if (!Array.isArray(req.ops) || req.ops.length === 0 || req.ops.length > this.opts.maxOps) {
      return fail(version, [{ op: -1, reason: 'bad_request', detail: `ops must have 1 to ${this.opts.maxOps} items` }])
    }
    if (req.base_version > version) return fail(version, [{ op: -1, reason: 'base_version_in_future' }])
    let total = 0
    for (const op of req.ops as unknown as Record<string, unknown>[]) {
      for (const key of ['markdown', 'find', 'replace', 'title']) {
        const v = op?.[key]
        if (typeof v === 'string') total += v.length
      }
    }
    if (total > this.opts.maxTotalChars) {
      return fail(version, [
        {
          op: -1,
          reason: 'too_large',
          detail: `one request may carry up to ${this.opts.maxTotalChars} characters (this one has ${total})`,
        },
      ])
    }
    const tabs = ctx.tabIds ? ctx.tabIds.map((id) => ({ id })) : listTabs(doc)
    const tab = req.tab !== undefined ? tabs.find((t) => t.id === req.tab) : tabs[0]
    if (!tab) return fail(version, [{ op: -1, reason: 'tab_not_found' }])
    // タブの操作は、タブの一覧を持つ文書だけ（スライドの欄は、タブの一覧を持たない）。
    const hasTabOps = req.ops.some((op) => TAB_OPS.has(String((op as { op?: unknown })?.op)))
    if (hasTabOps && ctx.tabIds) {
      return fail(version, [{ op: -1, reason: 'bad_request', detail: 'tab operations are for documents only' }])
    }
    // タブの数と、今あるタブ（操作を順に当てた後）。
    const live = new Set(tabs.map((t) => t.id))
    let deletesTarget = false
    const tabRef = (i: number, id: unknown): boolean => {
      if (!isTabId(id)) {
        bad(i, 'bad_request', { detail: 'tab must be a tab id from "tabs"' })
        return false
      }
      if (!live.has(id)) {
        bad(i, 'tab_not_found', { detail: String(id).slice(0, 64) })
        return false
      }
      return true
    }
    const tabTitle = (i: number, raw: unknown): void => {
      if (cleanTabTitle(raw) === null)
        bad(i, 'bad_request', { detail: 'title must have at least one visible character' })
    }

    // 2. 操作ごとの確かめ（文書は触らない）
    const parsed: (DocNode[] | null)[] = []
    const target = (i: number, id: unknown, checkVersion: boolean): void => {
      if (!isBlockId(id)) return void bad(i, 'bad_request', { detail: 'id is required' })
      const st = tracker.state(id)
      if (!st || (!st.deleted && st.tab !== tab.id)) return void bad(i, 'block_not_found', { block: id })
      if (st.deleted) return void bad(i, 'block_deleted', { block: id, changed_at_version: st.ver })
      if (tracker.duplicates.has(id)) return void bad(i, 'block_id_ambiguous', { block: id })
      if (checkVersion && st.ver > req.base_version) {
        bad(i, 'block_changed', { block: id, changed_at_version: st.ver })
      }
    }
    const markdown = (i: number, md: unknown): DocNode[] | null => {
      if (typeof md !== 'string' || md.length > this.opts.maxMarkdownChars) {
        bad(i, 'bad_request', { detail: 'markdown must be a string within the limit' })
        return null
      }
      let nodes: DocNode[]
      try {
        nodes = docModel.parseMarkdown(stripMarkers(md))
      } catch (err) {
        bad(i, 'bad_markdown', { detail: String(err instanceof Error ? err.message : err).slice(0, 200) })
        return null
      }
      if (nodes.length === 0) {
        bad(i, 'empty_markdown')
        return null
      }
      const unsafe = this.unsafeUrl(nodes)
      if (unsafe !== null) {
        bad(i, 'unsafe_url', { detail: `links must be http, https, mailto or #…: ${unsafe.slice(0, 80)}` })
        return null
      }
      return nodes
    }
    req.ops.forEach((op, i) => {
      parsed.push(null)
      switch (op?.op) {
        case 'replace_block':
          target(i, op.id, true)
          parsed[i] = markdown(i, op.markdown)
          break
        case 'insert_after':
          if (op.after !== null) target(i, op.after, false)
          parsed[i] = markdown(i, op.markdown)
          break
        case 'delete_block':
          target(i, op.id, true)
          break
        case 'move_block':
          // 動かすだけなら、中身が変わっていても通す（中身は、今の物をそのまま持っていく）。
          target(i, op.id, false)
          if (op.after !== null) target(i, op.after, false)
          break
        case 'replace_text':
          target(i, op.id, true)
          if (typeof op.find !== 'string' || op.find.length === 0 || typeof op.replace !== 'string') {
            bad(i, 'bad_request', { detail: 'find (one character or more) and replace are required' })
          } else if (op.occurrence !== undefined && (!Number.isInteger(op.occurrence) || op.occurrence < 1)) {
            bad(i, 'bad_request', { detail: 'occurrence must be an integer of 1 or more' })
          }
          break
        case 'add_tab':
          tabTitle(i, op.title)
          if (op.after !== undefined && op.after !== null) tabRef(i, op.after)
          if (op.markdown !== undefined) {
            if (typeof op.markdown !== 'string') bad(i, 'bad_request', { detail: 'markdown must be a string' })
            else if (op.markdown.trim() !== '') parsed[i] = markdown(i, op.markdown)
          }
          if (live.size >= MAX_TABS) {
            bad(i, 'too_many_tabs', { detail: `a document can have up to ${MAX_TABS} tabs` })
          } else live.add(`+${i}`)
          break
        case 'rename_tab':
          tabRef(i, op.tab)
          tabTitle(i, op.title)
          break
        case 'move_tab':
          if (tabRef(i, op.tab) && op.after !== null) {
            if (op.after === op.tab) bad(i, 'bad_request', { detail: 'after must be another tab' })
            else tabRef(i, op.after)
          }
          break
        case 'delete_tab':
          if (tabRef(i, op.tab)) {
            if (live.size <= 1) bad(i, 'last_tab', { detail: 'a document keeps at least one tab' })
            else {
              live.delete(op.tab)
              if (op.tab === tab.id) deletesTarget = true
            }
          }
          break
        default:
          bad(i, 'bad_request', {
            detail:
              'op must be replace_block, insert_after, delete_block, move_block, replace_text, add_tab, rename_tab, ' +
              'move_tab or delete_tab',
          })
      }
    })
    if (deletesTarget && req.ops.some((op) => !TAB_OPS.has(String((op as { op?: unknown })?.op)))) {
      bad(-1, 'bad_request', { detail: 'the block operations write to "tab", which this request deletes' })
    }
    if (problems.length) return fail(version, problems)

    // 3. 写しの上で当てる
    const scratch = makeScratch(doc)
    const steps: Step[] = []
    let pending: Uint8Array[] = []
    scratch.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === STEP) pending.push(u)
    })
    const chunk = req.stream ? this.opts.chunkChars : Number.POSITIVE_INFINITY
    const run = new EditRun(scratch, docModel.root(scratch, tab.id), chunk, ctx.busy, (fn, cursor) => {
      pending = []
      scratch.transact(fn, STEP)
      if (pending.length === 0) return
      const update = pending.length === 1 ? (pending[0] as Uint8Array) : Y.mergeUpdates(pending)
      steps.push({ update, cursor: cursor ? cursor() : null })
    })
    const results: OpResult[] = []
    try {
      for (let i = 0; i < req.ops.length; i++) {
        const op = req.ops[i] as Op
        let problem: Trouble = null
        const result: OpResult = { op: i }
        try {
          switch (op.op) {
            case 'replace_block':
              problem = run.replaceBlock(op.id, parsed[i] as DocNode[], result)
              break
            case 'insert_after':
              problem = run.insertAfter(op.after, parsed[i] as DocNode[], result)
              break
            case 'delete_block':
              problem = run.deleteBlock(op.id, result)
              break
            case 'move_block':
              problem = run.moveBlock(op.id, op.after, result)
              break
            case 'replace_text':
              problem = run.replaceText(op.id, op.find, op.replace, op.occurrence, result)
              break
            case 'add_tab':
            case 'rename_tab':
            case 'move_tab':
            case 'delete_tab':
              problem = tabStep(scratch, op, parsed[i], result, (fn) => {
                pending = []
                scratch.transact(fn, STEP)
                if (pending.length > 0)
                  steps.push({
                    update: pending.length === 1 ? (pending[0] as Uint8Array) : Y.mergeUpdates(pending),
                    cursor: null,
                  })
              })
              break
          }
        } catch (err) {
          problem = {
            reason: 'bad_request',
            detail: `the operation cannot be applied: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`,
          }
        }
        if (problem) return fail(version, [{ op: i, ...problem }])
        results.push(result)
      }
      return { ok: true, tab: tab.id, steps, results }
    } finally {
      scratch.destroy()
    }
  }
}

/** タブの操作を写しに当てる（T2b-9）。確かめは済んでいる（ここで見つかる食い違いは、問題として返す）。 */
function tabStep(
  scratch: Y.Doc,
  op: Extract<Op, { op: 'add_tab' | 'rename_tab' | 'move_tab' | 'delete_tab' }>,
  nodes: DocNode[] | null | undefined,
  result: OpResult,
  commit: (fn: () => void) => void,
): Trouble {
  let done = true
  switch (op.op) {
    case 'add_tab': {
      const id = newTabId()
      const content = assignIds(nodes && nodes.length > 0 ? nodes : [{ type: 'paragraph' }])
      commit(() => {
        insertTab(scratch, cleanTabTitle(op.title) as string, op.after, id)
        docModel.insert(tabBody(scratch, id), 0, content)
      })
      result.tab = id
      result.created = content.map((n) => nodeId(n)).filter((b): b is string => b !== null)
      break
    }
    case 'rename_tab':
      commit(() => {
        done = renameTab(scratch, op.tab, cleanTabTitle(op.title) as string)
      })
      result.tab = op.tab
      break
    case 'move_tab':
      commit(() => {
        done = moveTab(scratch, op.tab, op.after)
      })
      result.tab = op.tab
      break
    case 'delete_tab': {
      const blocks = docModel.blocks(tabBody(scratch, op.tab)).map((b) => docModel.blockId(b))
      commit(() => {
        done = removeTab(scratch, op.tab)
      })
      result.tab = op.tab
      result.deleted = blocks.filter((b): b is string => b !== null)
      break
    }
  }
  return done ? null : { reason: 'tab_not_found' }
}

/** 何回続けて断られたら、入れ直しなしの案を勧めるか。 */
const SUGGEST_AFTER = 3

export function busyProblem(id: string, busy: Busy): Omit<Problem, 'op'> {
  const out: Omit<Problem, 'op'> = {
    reason: 'block_busy',
    block: id,
    detail: busy.why,
    retry_after_ms: busy.retryAfterMs,
  }
  if (busy.attempts !== undefined) out.attempts = busy.attempts
  if ((busy.attempts ?? 0) >= SUGGEST_AFTER) {
    out.suggestion =
      'Waiting does not seem to help. Change only the words without changing the block type (replace_text, or replace_block with the same type). Change the type after the person stops typing, or ask the person.'
  }
  return out
}

type StepFn = (fn: () => void, cursor?: () => Y.RelativePosition | null) => void
type Trouble = Omit<Problem, 'op'> | null

/** 指した ID が、いちばん上の階のブロックか、その中の単位（リストの項目、表のセル）か。 */
type Target =
  | { kind: 'block'; block: Y.XmlElement; index: number }
  | { kind: 'unit'; unit: Y.XmlElement }
  | { kind: 'none' }
  | { kind: 'ambiguous' }

/** 写しの上で、操作を1つずつ当てる。 */
class EditRun {
  constructor(
    private doc: Y.Doc,
    private root: Y.XmlFragment,
    private chunkChars: number,
    private busy: (id: string) => Busy | null,
    private step: StepFn,
  ) {}

  /** ID で探す。同じ ID が2つ以上あれば、当てずに断る（黙って最初の1つに当てない）。 */
  #locate(id: string): Target {
    let found: Target = { kind: 'none' }
    let count = 0
    const blocks = docModel.blocks(this.root)
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i] as Y.XmlElement
      if (docModel.blockId(block) === id) {
        found = { kind: 'block', block, index: i }
        count++
      }
      for (const u of docModel.units(block)) {
        if (u.id === id) {
          found = { kind: 'unit', unit: u.unit }
          count++
        }
      }
    }
    return count > 1 ? { kind: 'ambiguous' } : found
  }

  #missing(id: string, t: Target): Trouble {
    return t.kind === 'ambiguous'
      ? {
          reason: 'block_id_ambiguous',
          block: id,
          detail: 'Two or more blocks have this ID. The room fixes it; read the document again.',
        }
      : { reason: 'block_not_found', block: id, detail: 'An earlier operation in this request removed it.' }
  }

  #at(text: Y.XmlText, index: number): Y.RelativePosition {
    return Y.createRelativePositionFromTypeIndex(text, index, -1)
  }

  #lastText(block: Y.XmlElement | undefined): Y.RelativePosition | null {
    if (!block) return null
    const texts = docModel.texts(block)
    const last = texts[texts.length - 1]
    return last ? this.#at(last, last.length) : null
  }

  /** 文字を、書式つきで、少しずつ入れる。 */
  #typeRuns(text: () => Y.XmlText, at: number, runs: Run[]): number {
    let pos = at
    for (const r of runs) {
      for (const piece of chunksOf(r.text, this.chunkChars)) {
        const p = pos
        this.step(
          () => text().insert(p, piece, { ...r.attrs }),
          () => this.#at(text(), p + piece.length),
        )
        pos += piece.length
      }
    }
    return pos
  }

  #insertNodes(index: number, nodes: DocNode[], created: string[], keepId = false): void {
    let at = index
    for (const raw of nodes) {
      // いちばん上の階の ID は、ここで決める（差し替えで元の ID を引き継ぐときだけ、渡された ID を使う）。
      const id = keepId ? (docModel.nodeId(raw) as string) : newBlockId()
      const node = docModel.withId(raw, id)
      created.push(id)
      const runs = Number.isFinite(this.chunkChars) ? docModel.runsOfNode(node) : null
      const where = at
      if (runs?.some((r) => r.text.length > 0)) {
        // 空のブロックを置いてから、文字を少しずつ入れる。
        this.step(() => docModel.insert(this.root, where, [docModel.emptied(node)]))
        let cachedText: Y.XmlText | null = null
        const text = () => {
          cachedText ??= docModel.textOf(docModel.blocks(this.root)[where] as Y.XmlElement, true) as Y.XmlText
          return cachedText
        }
        this.#typeRuns(text, 0, normalizeRuns(runs))
      } else {
        this.step(
          () => docModel.insert(this.root, where, [node]),
          () => this.#lastText(docModel.blocks(this.root)[where]),
        )
      }
      at++
    }
  }

  replaceBlock(id: string, nodes: DocNode[], result: OpResult): Trouble {
    const found = this.#locate(id)
    if (found.kind === 'unit') return this.#replaceUnit(id, found.unit, nodes, result)
    if (found.kind !== 'block') return this.#missing(id, found)
    const { block, index } = found
    const first = docModel.withId(nodes[0] as DocNode, id)
    const oldNode = docModel.toNode(block)
    const newRuns = docModel.runsOfNode(first)
    const oldRuns = docModel.runsOfNode(oldNode)
    let done = false

    if (newRuns && oldRuns) {
      // 文字だけのブロックどうし: 種類と属性を合わせ、文字は「違う部分だけ」を入れ替える。変わらない文字は Yjs の上でも
      // 同じもののままなので、人のカーソルやコメントの位置が動かない。
      let shellOk = false
      this.step(() => {
        shellOk = docModel.patchShell(block, first)
      })
      if (shellOk) {
        const want = normalizeRuns(newRuns)
        const text = () => docModel.textOf(block, true) as Y.XmlText
        const oldPlain = oldRuns.map((r) => r.text).join('')
        const newPlain = want.map((r) => r.text).join('')
        // 比べるのは見える文字どうし（エージェントが読んだ文字は、見えない字を取り除いてある。T2a-4）。書くのは元の文字の
        // 位置。変わらない所に付いた見えない字（異体字の印など）は、そのまま残る。
        const oldVisible = visibleOf(oldPlain)
        const { prefix, suffix } = commonEnds(oldVisible.text, newPlain)
        const from = oldVisible.map[prefix] as number
        const to = oldVisible.map[oldVisible.text.length - suffix] as number
        if (to > from) {
          this.step(
            () => text().delete(from, to - from),
            () => this.#at(text(), from),
          )
        }
        this.#typeRuns(text, from, sliceRuns(want, prefix, newPlain.length - suffix))
        // 残した文字の書式が違っていたら、書式を合わせる（見える文字の上で比べ、元の文字の位置で直す）。
        // 新しい文字そのものに見えない字がある（エージェントが書いた、つないだ絵文字など）ときは、元の文字のまま比べる。
        const raw = normalizeRuns(runsOfText(text()))
        const rawText = raw.map((r) => r.text).join('')
        const seen = visibleOf(rawText)
        const visible =
          seen.text === newPlain
            ? seen
            : rawText === newPlain
              ? { text: rawText, map: Array.from({ length: rawText.length + 1 }, (_, i) => i) }
              : null
        const now = visible ? visibleRuns(raw, visible) : raw
        const same =
          now.length === want.length &&
          now.every((r, i) => r.text === want[i]?.text && sameAttrs(r.attrs, want[i]?.attrs))
        if (!same && visible) {
          const keys = new Set<string>()
          for (const r of [...now, ...want]) for (const k of Object.keys(r.attrs)) keys.add(k)
          this.step(() => {
            let pos = 0
            for (const r of want) {
              const attrs: Record<string, unknown> = {}
              for (const k of keys) attrs[k] = k in r.attrs ? r.attrs[k] : null
              // 先頭の書式は、文字の頭の見えない字まで。ほかは、その字の位置から、次の見える字の前まで。
              const start = pos === 0 ? 0 : (visible.map[pos] as number)
              const end = visible.map[pos + r.text.length] as number
              text().format(start, end - start, attrs)
              pos += r.text.length
            }
          })
        }
        done = true
      }
    }
    if (!done) {
      let deep = false
      this.step(() => {
        deep = docModel.patchDeep(this.doc, block, first)
      })
      if (!deep) {
        // 種類が違って合わせられない: 消して、同じ ID で入れ直す。入れ直す前のブロックに人が打っている最中の文字は、
        // 行き違いで消えうるので、人が触っている間は断る。
        const busy = this.busy(id)
        if (busy) return busyProblem(id, busy)
        // 消すのと入れるのを、1つの手順（1つの Yjs の取引）にする。部屋が「入れ直し」と分かるように。
        this.step(
          () => {
            docModel.remove(this.root, index, 1)
            docModel.insert(this.root, index, [first])
          },
          () => this.#lastText(docModel.blocks(this.root)[index]),
        )
        result.recreated = [id]
      }
    }
    result.changed = [id]
    if (nodes.length > 1) {
      result.created = []
      this.#insertNodes(index + 1, nodes.slice(1), result.created)
    }
    return null
  }

  /** リストの項目・表のセルの差し替え。中身だけを、小さな差分で直す。ID は元のまま。 */
  #replaceUnit(id: string, unit: Y.XmlElement, nodes: DocNode[], result: OpResult): Trouble {
    const converted = docModel.unitNodes(unit, nodes)
    if (typeof converted === 'string') return { reason: 'bad_request', block: id, detail: converted }
    const first = docModel.withId(converted[0] as DocNode, id)
    this.step(
      () => docModel.patchUnit(this.doc, unit, first),
      () => this.#lastText(unit),
    )
    result.changed = [id]
    if (converted.length > 1) {
      const rest = converted.slice(1).map((n) => docModel.withId(n, newBlockId()))
      let ok = false
      this.step(() => {
        ok = docModel.insertUnitsAfter(unit, rest)
      })
      if (!ok)
        return { reason: 'bad_request', block: id, detail: 'Only one item fits here (a table cell, for example).' }
      result.created = rest.map((n) => docModel.nodeId(n) as string)
    }
    return null
  }

  insertAfter(after: string | null, nodes: DocNode[], result: OpResult): Trouble {
    let index = 0
    if (after !== null) {
      const found = this.#locate(after)
      if (found.kind === 'unit') {
        // 項目の後ろに、項目を足す。
        const converted = docModel.unitNodes(found.unit, nodes)
        if (typeof converted === 'string') return { reason: 'bad_request', block: after, detail: converted }
        const fresh = converted.map((n) => docModel.withId(n, newBlockId()))
        let ok = false
        this.step(() => {
          ok = docModel.insertUnitsAfter(found.unit, fresh)
        })
        if (!ok) {
          return { reason: 'bad_request', block: after, detail: 'Nothing can be added after this (a table cell).' }
        }
        result.created = fresh.map((n) => docModel.nodeId(n) as string)
        return null
      }
      if (found.kind !== 'block') return this.#missing(after, found)
      index = found.index + 1
    }
    result.created = []
    this.#insertNodes(index, nodes, result.created)
    return null
  }

  deleteBlock(id: string, result: OpResult): Trouble {
    const found = this.#locate(id)
    if (found.kind === 'unit') {
      let ok = false
      this.step(() => {
        ok = docModel.removeUnit(found.unit)
      })
      if (!ok) {
        return {
          reason: 'bad_request',
          block: id,
          detail: 'This cannot be removed on its own (a table cell). Replace the whole table.',
        }
      }
      result.deleted = [id]
      return null
    }
    if (found.kind !== 'block') return this.#missing(id, found)
    this.step(() => docModel.remove(this.root, found.index, 1))
    result.deleted = [id]
    return null
  }

  /**
   * ブロックを動かす。Yjs には「動かす」が無いので、消して、同じ中身・同じ ID で入れ直す。入れ直しなので、人が触って
   * いる間は断る。行き違いで古い方に届いた人の文字は、部屋が新しい方へ移す。
   */
  moveBlock(id: string, after: string | null, result: OpResult): Trouble {
    const found = this.#locate(id)
    if (found.kind === 'unit') {
      return {
        reason: 'bad_request',
        block: id,
        detail: 'List items cannot be moved with move_block. Replace the whole list.',
      }
    }
    if (found.kind !== 'block') return this.#missing(id, found)
    let anchor = -1
    if (after !== null) {
      const a = this.#locate(after)
      if (a.kind !== 'block') {
        return a.kind === 'unit'
          ? { reason: 'bad_request', block: after, detail: 'after must be a block ID' }
          : this.#missing(after, a)
      }
      anchor = a.index
    }
    if (after === id || anchor + 1 === found.index) return null // もう、そこにある。
    const busy = this.busy(id)
    if (busy) return busyProblem(id, busy)
    const node = docModel.toNode(found.block)
    this.step(() => {
      docModel.remove(this.root, found.index, 1)
      docModel.insert(this.root, anchor < found.index ? anchor + 1 : anchor, [node])
    })
    result.recreated = [id]
    return null
  }

  replaceText(id: string, find: string, replace: string, occurrence: number | undefined, result: OpResult): Trouble {
    const found = this.#locate(id)
    if (found.kind !== 'block' && found.kind !== 'unit') return this.#missing(id, found)
    const scope = found.kind === 'block' ? found.block : found.unit
    // 探すのは見える文字だけ（doc_read が見せる文字。見えない字は読ませるときに取り除いてある。T2a-4）。
    // 消すのと入れるのは、元の文字の位置で行う（見つけた所の外の、異体字の印などを消さない）。
    const want = stripInvisible(find)
    if (want.length === 0) return { reason: 'bad_request', block: id, detail: 'find has no visible characters' }
    const matches: { text: Y.XmlText; index: number; map: number[] }[] = []
    for (const text of docModel.texts(scope)) {
      const visible = visibleOf(plainOf(text))
      const plain = visible.text
      for (let i = plain.indexOf(want); i !== -1; i = plain.indexOf(want, i + want.length)) {
        matches.push({ text, index: i, map: visible.map })
      }
    }
    if (matches.length === 0) return { reason: 'find_not_found', block: id }
    if (occurrence === undefined && matches.length > 1) {
      return {
        reason: 'find_ambiguous',
        block: id,
        detail: `found in ${matches.length} places; say which one with occurrence`,
      }
    }
    const hit = matches[(occurrence ?? 1) - 1]
    if (!hit)
      return { reason: 'find_not_found', block: id, detail: `occurrence is too large (${matches.length} places)` }
    // 置き換える文字の書式は、見つけた文字の先頭の書式に合わせる。
    const first = hit.map[hit.index] as number
    let attrs: Record<string, unknown> = {}
    let pos = 0
    for (const d of deltaOf(hit.text)) {
      const len = typeof d.insert === 'string' ? d.insert.length : 1
      if (first < pos + len) {
        attrs = d.attributes ?? {}
        break
      }
      pos += len
    }
    const { prefix, suffix } = commonEnds(want, replace)
    const start = hit.map[hit.index + prefix] as number
    const end = hit.map[hit.index + want.length - suffix] as number
    if (end > start) {
      this.step(
        () => hit.text.delete(start, end - start),
        () => this.#at(hit.text, start),
      )
    }
    this.#typeRuns(() => hit.text, start, [{ text: replace.slice(prefix, replace.length - suffix), attrs }])
    result.changed = [id]
    return null
  }
}
