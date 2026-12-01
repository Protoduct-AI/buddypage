// エージェントのボードの書き込み（board_create・board_edit の部屋の側。SPEC v06 2.3、3章 T3a-3）。
//
// 意味の単位の操作を、要素の書き込みに直す計算は `@app/board`（`planEdit`・`layoutBoard`。位置と大きさはサーバーが決める、
// 人が置いた・動かした要素を動かさない、置き場が無ければ枠の外、伸ばせなければ no_room）。ここは、その前と後:
//
//   1. 依頼の形（`base_version`、`ops` か `create`）を確かめる。
//   2. **照合**（2.3）: 名指しした要素（set_text・move・delete・patch の id。流れ・年表は単位の ID も）が、元にした改訂番号
//      より後に変わっていたら（消されていたら）、全体を断る（409 conflict）。仲間（箱と中の文字など。`planEdit` の
//      `touched`）も同じ。**足す操作と、場所を空けるために押す要素は照らさない。** 足す先のセクションが、元にした番号より後に
//      消されていたら、断る（409 conflict、`section_deleted`）。前から無いセクションは、依頼の誤り（422 `not_found`）。
//   3. 書く要素のうち、今と中身が同じもの（版の印 version・versionNonce・updated だけが違う）を落とす。中身の変わらない
//      送り直しで、改訂番号を進めない。全部落ちたら、書かない。
//   4. 承認の下見（T3a-4。R3）: 足す・直す・動かす・消す要素の、種類と文字の一覧と、承認に結びつける要素ごとの番号
//      （名指しした要素と仲間、足す先のセクション）。
//
// 部屋（room.ts の `#editBoard`）は、この計算と、書き込み（`boardWriteUpdate`）と、保存の間に待ちをはさまない。だから、
// 照合の後に人の書き込みが割り込むことは無い（DO の中で1つずつ動く）。
import {
  type BoardElement,
  BoardRequestError,
  type OpReport,
  boardKv,
  layoutBoard,
  planEdit,
  readElements,
  semOf,
} from '@app/board'
import * as Y from 'yjs'
import { BOARD_SERVER_CLIENT } from '../check'

/** 要素の最後の改訂番号（部屋の `block_ver`）。無ければ null（版から戻した部屋の、まだ書いていない要素など）。 */
export type RevOf = (id: string) => number | null

export type BoardEditError = 'conflict' | 'invalid' | 'no_room' | 'too_large' | 'board_full' | 'board_not_empty'

export type BoardReason =
  | 'bad_request'
  | 'base_version_in_future'
  | 'element_changed'
  | 'element_deleted'
  | 'section_deleted'
  | 'board_not_empty'
  | BoardRequestError['code']

export interface BoardProblem {
  /** 何番目の操作か（0 から）。依頼の全体・仲間の要素なら -1。 */
  op: number
  reason: BoardReason
  /** かかわる要素（か単位）の ID。英数字と `_` `-` だけ（`@app/board` の決まり）。 */
  element?: string
  /** その要素が最後に変わった改訂番号。 */
  changed_at_version?: number
  /** 依頼の中の場所（例: ops[2].text）。 */
  path?: string
  /** `@app/board` の言葉（何が違うか）と、直し方。 */
  detail?: string
  fix?: string
}

/** move は、位置・大きさ・重なりの順だけが変わった要素（押された要素、広げた枠、印を振り直した要素）。 */
export type ChangeKind = 'add' | 'edit' | 'move' | 'delete'

/** 書く要素1つの、下見の行（承認の画面に、種類と文字を並べる。T3a-4）。 */
export interface BoardChange {
  id: string
  change: ChangeKind
  /** Excalidraw の要素の種類（rectangle・text・frame・arrow など）。 */
  type: string
  /** 意味の単位の印の種類（note・section・flow-step など）。人が描いた要素には無い。 */
  kind?: string
  /** 文字（text の要素）か、セクションの名前（frame）。消すときは、消す前の文字。 */
  text?: string
}

export interface ChangeSummary {
  added: number
  edited: number
  moved: number
  deleted: number
}

export type BoardPlan =
  | {
      ok: true
      /** 書く要素（今と中身が同じものは落としてある）。空なら書かない。 */
      puts: BoardElement[]
      /** 操作ごとの答え（create のときは、置いた単位の一覧を1つ）。 */
      results: (OpReport | { op: 'create'; units: { id: string; type: string }[] })[]
      changes: BoardChange[]
      summary: ChangeSummary
      /** 承認に結びつける要素（名指しした要素と仲間、足す先のセクション）。 */
      bound: string[]
    }
  | {
      ok: false
      status: 409 | 413 | 422
      error: BoardEditError
      message: string
      fix: string
      problems: BoardProblem[]
    }

export interface PlanOptions {
  now: number
  /** 今の改訂番号（元にした番号が先を指していないかを見る）。 */
  rev: number
}

type Fail = Extract<BoardPlan, { ok: false }>

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function invalid(problems: BoardProblem[]): Fail {
  return {
    ok: false,
    status: 422,
    error: 'invalid',
    message: 'Some operations do not apply. Nothing was written.',
    fix: 'Look at the reasons in problems, fix the request, and send it again.',
    problems,
  }
}

function conflict(problems: BoardProblem[]): Fail {
  return {
    ok: false,
    status: 409,
    error: 'conflict',
    message: 'An element this request names changed after base_version. Nothing was written.',
    fix: 'Read the board again (board_read), apply your change on top of what is there now, and send it again.',
    problems,
  }
}

/** `@app/board` の断り（BoardRequestError）を、答えの形に直す。 */
function fromRequestError(e: BoardRequestError, op: number): Fail {
  const problem: BoardProblem = {
    op,
    reason: e.code,
    ...(e.ids[0] ? { element: e.ids[0] } : {}),
    ...(e.path ? { path: e.path } : {}),
    detail: e.message,
    fix: e.fix,
  }
  switch (e.code) {
    case 'no_room':
      return {
        ok: false,
        status: 409,
        error: 'no_room',
        message:
          'There is no room to grow the box without moving or covering elements a person placed. Nothing was written.',
        fix: 'Shorten the text, or split it into another note.',
        problems: [problem],
      }
    case 'board_full':
      return {
        ok: false,
        status: 413,
        error: 'board_full',
        message: 'The board would have too many elements. Nothing was written.',
        fix: 'Delete elements you no longer need, or duplicate the board and continue there.',
        problems: [problem],
      }
    case 'too_large':
    case 'too_many':
    case 'too_long':
      return {
        ok: false,
        status: 413,
        error: 'too_large',
        message: 'The request is too large. Nothing was written.',
        fix: 'Split it into several smaller requests.',
        problems: [problem],
      }
    default:
      return invalid([problem])
  }
}

/** 操作の番号を、`@app/board` の path（`ops[3].text` など）から読む。 */
function opIndexOf(path: string | undefined): number {
  const m = /^ops\[(\d+)\]/.exec(path ?? '')
  return m ? Number(m[1]) : -1
}

/** 版の印だけが違う（中身が同じ）か。 */
const VERSION_KEYS = new Set(['version', 'versionNonce', 'updated'])
function sameContent(a: BoardElement, b: BoardElement): boolean {
  return stable(a, true) === stable(b, true)
}
function stable(v: unknown, top = false): string {
  if (Array.isArray(v)) return `[${v.map((x) => stable(x)).join(',')}]`
  if (isObj(v)) {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined && !(top && VERSION_KEYS.has(k)))
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

// 位置・大きさ・重なりの順（セクションの印の振り直し。`@app/board` の reindexSection）だけの変化は move（配置の変化）。
const GEOMETRY_KEYS = new Set(['x', 'y', 'width', 'height', 'customData', 'points', 'index'])
function onlyGeometry(before: BoardElement, after: BoardElement): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const k of keys) {
    if (VERSION_KEYS.has(k) || GEOMETRY_KEYS.has(k)) continue
    if (stable(before[k]) !== stable(after[k])) return false
  }
  // customData の中は、置いた位置の記録だけが違うこと
  const sb = semOf(before)
  const sa = semOf(after)
  if (!!sb !== !!sa) return false
  if (sb && sa && stable({ ...sb, placed: null }) !== stable({ ...sa, placed: null })) return false
  return true
}

function textOf(el: BoardElement): string | undefined {
  if (el.type === 'text' && typeof el.originalText === 'string') return el.originalText
  if (el.type === 'text' && typeof el.text === 'string') return el.text
  if (el.type === 'frame' && typeof el.name === 'string') return el.name
  return undefined
}

function describe(before: BoardElement | undefined, after: BoardElement): BoardChange {
  const live = before && !before.isDeleted ? before : undefined
  const change: ChangeKind = after.isDeleted ? 'delete' : !live ? 'add' : onlyGeometry(live, after) ? 'move' : 'edit'
  const shown = change === 'delete' ? (live ?? after) : after
  const text = textOf(shown)
  const kind = semOf(shown)?.kind
  return {
    id: after.id,
    change,
    type: String(after.type),
    ...(kind ? { kind } : {}),
    ...(text !== undefined ? { text } : {}),
  }
}

/** 名指しした ID の、最後の改訂番号と、消えているか（要素の ID か、流れ・年表の単位の ID）。無ければ null。 */
function namedState(
  byId: Map<string, BoardElement>,
  units: Map<string, BoardElement[]>,
  id: string,
  revOf: RevOf,
): { rev: number; deleted: boolean } | null {
  const e = byId.get(id)
  if (e) return { rev: revOf(id) ?? 0, deleted: e.isDeleted === true }
  const members = units.get(id)
  if (!members || members.length === 0) return null
  let rev = 0
  for (const m of members) rev = Math.max(rev, revOf(m.id) ?? 0)
  return { rev, deleted: members.every((m) => m.isDeleted === true) }
}

const NAMED_OPS = new Set(['set_text', 'move', 'delete', 'patch'])

/**
 * 依頼（`{ base_version, ops }` か `{ create }`）を、今のボードに当てたときに書く要素を求める（まだ書かない）。
 * doc は部屋の文書（読むだけ）。
 */
export function planBoardEdit(doc: Y.Doc, revOf: RevOf, body: unknown, opts: PlanOptions): BoardPlan {
  if (!isObj(body)) return invalid([{ op: -1, reason: 'bad_request', detail: 'The request must be a JSON object.' }])
  const elements = readElements(doc, { includeDeleted: true })
  const byId = new Map(elements.map((e) => [e.id, e]))

  // ---- 新しいボード（board_create）: 意味の単位から、全部を置く。空のボードだけ ----
  if (body.create !== undefined) {
    if (body.ops !== undefined)
      return invalid([{ op: -1, reason: 'bad_request', detail: 'Send either "ops" or "create", not both.' }])
    if (elements.some((e) => !e.isDeleted)) {
      return {
        ok: false,
        status: 409,
        error: 'board_not_empty',
        message: 'The board already has elements, so it cannot be laid out from scratch. Nothing was written.',
        fix: 'Use board_edit with add_unit to add to it.',
        problems: [{ op: -1, reason: 'board_not_empty' }],
      }
    }
    try {
      const laid = layoutBoard(body.create, { now: opts.now, existing: elements })
      const puts = laid.elements
      return {
        ok: true,
        puts,
        results: [{ op: 'create', units: laid.units.map((u) => ({ id: u.unitId, type: u.type })) }],
        changes: puts.map((p) => describe(byId.get(p.id), p)),
        summary: { added: puts.length, edited: 0, moved: 0, deleted: 0 },
        bound: [],
      }
    } catch (e) {
      if (e instanceof BoardRequestError) return fromRequestError(e, -1)
      throw e
    }
  }

  // ---- 直す（board_edit） ----
  const base = body.base_version
  if (!Number.isSafeInteger(base) || (base as number) < 0)
    return invalid([{ op: -1, reason: 'bad_request', detail: 'base_version must be an integer of 0 or more.' }])
  const baseVersion = base as number
  if (baseVersion > opts.rev) return invalid([{ op: -1, reason: 'base_version_in_future' }])
  const ops = body.ops
  // 形の確かめと上限は `planEdit` が全部する。ここは、照合に要る id だけを、形が合うときに読む。
  const units = new Map<string, BoardElement[]>()
  for (const e of elements) {
    const unit = semOf(e)?.unit
    if (!unit) continue
    const list = units.get(unit) ?? []
    list.push(e)
    units.set(unit, list)
  }
  const named: BoardProblem[] = []
  const sections: string[] = []
  if (Array.isArray(ops)) {
    ops.forEach((raw, i) => {
      if (!isObj(raw)) return
      if (raw.op === 'add_note' && typeof raw.section === 'string') {
        sections.push(raw.section)
        const st = namedState(byId, units, raw.section, revOf)
        if (st?.deleted && st.rev > baseVersion)
          named.push({ op: i, reason: 'section_deleted', element: raw.section, changed_at_version: st.rev })
        return
      }
      if (!NAMED_OPS.has(String(raw.op)) || typeof raw.id !== 'string') return
      const st = namedState(byId, units, raw.id, revOf)
      if (st && st.rev > baseVersion)
        named.push({
          op: i,
          reason: st.deleted ? 'element_deleted' : 'element_changed',
          element: raw.id,
          changed_at_version: st.rev,
        })
    })
  }
  if (named.length > 0) return conflict(named)

  let plan: ReturnType<typeof planEdit>
  try {
    plan = planEdit(elements, ops, { now: opts.now })
  } catch (e) {
    if (e instanceof BoardRequestError) return fromRequestError(e, opIndexOf(e.path))
    throw e
  }
  // 仲間（箱と中の文字、セクションの中身、単位の部品）も、元にした番号より後に変わっていたら断る。
  const family: BoardProblem[] = []
  for (const id of plan.touched) {
    const rev = revOf(id) ?? 0
    if (rev > baseVersion)
      family.push({
        op: -1,
        reason: byId.get(id)?.isDeleted ? 'element_deleted' : 'element_changed',
        element: id,
        changed_at_version: rev,
      })
  }
  if (family.length > 0) return conflict(family)

  const puts = plan.puts.filter((p) => {
    const cur = byId.get(p.id)
    return !(cur && sameContent(cur, p))
  })
  const changes = puts.map((p) => describe(byId.get(p.id), p))
  const summary: ChangeSummary = { added: 0, edited: 0, moved: 0, deleted: 0 }
  for (const c of changes) {
    if (c.change === 'add') summary.added++
    else if (c.change === 'edit') summary.edited++
    else if (c.change === 'move') summary.moved++
    else summary.deleted++
  }
  const bound = [...new Set([...plan.touched, ...sections.filter((s) => byId.has(s))])]
  return { ok: true, puts, results: plan.report, changes, summary, bound }
}

/**
 * 書く要素を、部屋の文書に当てる更新にする（サーバー用のクライアント番号。`@app/ykv` の `setMany`: そのキーの生きた項目を
 * 全部消してから終わりに1つ足す。1つの取引）。部屋の文書の写しに当てた**後で**番号を決める（Yjs は、ほかから自分の番号の
 * 項目が届くと、番号を替えるため）。**作ってから当てるまで、待ちをはさまないこと**（同じ番号の更新を2つ作らない）。
 */
export function boardWriteUpdate(doc: Y.Doc, puts: readonly BoardElement[]): Uint8Array {
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
    scratch.clientID = BOARD_SERVER_CLIENT
    const before = Y.encodeStateVector(scratch)
    boardKv(scratch).setMany(puts.map((el) => [el.id, JSON.parse(JSON.stringify(el)) as unknown] as const))
    return Y.encodeStateAsUpdate(scratch, before)
  } finally {
    scratch.destroy()
  }
}

/** 承認の結びつけ（T3a-4。R3）: 承認を頼んだ時点の、要素ごとの番号。無い要素は 0。 */
export function boundRevs(ids: readonly string[], revOf: RevOf): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of ids) out[id] = revOf(id) ?? 0
  return out
}

/**
 * 承認の後、実行の前の確かめ（T3a-4。R3）: 結びつけた要素の番号が今と違う・要素が消えた・無くなったものを返す。
 * 空なら、実行してよい。
 */
export function staleBound(
  doc: Y.Doc,
  expected: readonly (readonly [string, number])[],
  revOf: RevOf,
): { element: string; changed_at_version: number | null }[] {
  const kv = boardKv(doc)
  const out: { element: string; changed_at_version: number | null }[] = []
  for (const [id, ver] of expected) {
    const cur = kv.get(id) as BoardElement | undefined
    const rev = revOf(id)
    if (!cur || cur.isDeleted === true || (rev ?? 0) !== ver) out.push({ element: id, changed_at_version: rev })
  }
  return out
}
