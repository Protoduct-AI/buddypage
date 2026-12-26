// ボードを読む・直す・作る中身（T3a-4。SPEC v06 2.3、3章 T3a-4、3a 章 R2・R3。T3b-1 でコメントの位置）。MCP の道具（board-read.ts、
// board-edit.ts、board-create.ts）と、同じことをする HTTP の経路（routes/boards.ts）が、両方ともここを呼ぶ（決まりを2つに
// 書かない）。文書の doc-core.ts と同じ形。
//
// 確かめる順（どれも、部屋に頼む前に、本体で）:
//   1. 権限の判定（authz）。**券の範囲（`artifacts:read`／`artifacts:write`）は、ここで見る**（部屋は「その人が人として
//      読める・書けるか」しか見ない）。閲覧・コメントの人のエージェントは、ここで断る（部屋も、もう1度断る）。
//   2. 公開共有中か（書くときだけ）。**エージェントと API キーが、公開リンクで共有中のボードに書くときは、持ち主の承認を
//      頼む**（部屋で書かずに当てて、足す・直す・動かす・消す要素の一覧と、結びつける要素ごとの番号を作り、承認に保存する。
//      実行は承認の経路 routes/approvals.ts）。人（セッション）は、今までどおり書ける。判定の後に共有が変わったら、判定から
//      やり直す（部屋が書く直前に `meta_rev` を聞き直す。文書と同じ）。
//   3. 種類（ボードだけ）。
//   4. 部屋（読む口 `readRoom`、書く口 `editBoardRoom`）。位置と大きさは、部屋の中の `@app/board` が決める。
//
// 答えは `ToolOutcome`。MCP は成功を「人の書いた文字の枠」に入れる（tool.ts）。読む答えの `text` は、それとは別に、
// `@app/board` の「ボードの中身（データ）」の枠に入っている（ID と色は、ここでもう1度確かめてから文にする）。

import {
  BOARD_LIMITS,
  type BoardElement,
  type BoardOutline,
  BoardRequestError,
  checkBoardRequest,
  isElementId,
  isNoteColor,
  outlineToText,
  readBoard,
} from '@app/board'
import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'
import { and, asc, eq, sql } from 'drizzle-orm'
import { type AccessDecision, authorizeWith, collectFacts, decideArtifact, decideOrg } from '../../authz'
import { actorOf } from '../../db/actor'
import { sha256Hex } from '../../db/hash'
import { artifacts, commentThreads, folders } from '../../db/schema'
import { editBoardRoom } from '../../board/ops/room-edit'
import type { BoardChange, ChangeSummary } from '../../board/ops/plan'
import { readRoom } from '../../doc/read/room'
import { InputError, parseTitle } from '../../lib/artifact-input'
import { artifactUrl } from '../../lib/artifact-list'
import { auditWhenStatement } from '../../lib/audit'
import { batchAll } from '../../lib/d1'
import {
  IDEMPOTENCY_REPLAY_HEADER,
  canonicalJson,
  idempotentCore,
  isIdempotencyKey,
  requestHashOf,
  requestMarkOf,
} from '../../lib/idempotency'
import { APPROVAL_PREVIEW_MAX_CHARS, type IdemBinding, requestContentApproval } from '../../routes/approvals'
import { defaultOrgIdIn, entryRecheck, insertArtifactStatement } from '../../routes/artifacts'
import { entryDecision } from '../../lib/projects'
import { checkLimits, limitProblem } from '../../lib/limits'
import type { Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok, deniedEntry } from '../tool'
import { boardThreadPlace } from '@app/board'
import { boardPlaceOut } from './comments-core'
import {
  type DocContext,
  JUDGE_ATTEMPTS,
  SHARING_CHANGING,
  agentNameStatement,
  needsContentApproval,
  requesterForEdit,
} from './doc-core'

// ---------------------------------------------------------------------------------------------
// 決まりの数
// ---------------------------------------------------------------------------------------------

/** board_read の文章（`text`）の上限（文字）。超えたら行の切れ目で切り、構造は目次だけにする（`section` で分けて読む）。 */
export const BOARD_READ_MAX_CHARS = 200_000
/** board_edit の1依頼の操作の数（`@app/board` と同じ数）。 */
export const BOARD_EDIT_MAX_OPS = BOARD_LIMITS.opsPerRequest
/**
 * 承認の画面に並べる要素の数の上限（足す・直す・動かす・消すの合計）。部屋の承認の結びつけ（`expect_elements`）も
 * 1,000 個までなので、結びつける要素が 1,000 を超える変更も、承認を作らずに断る（分けて送ってもらう）。
 */
export const BOARD_APPROVAL_MAX_CHANGES = 5000
export const BOARD_APPROVAL_MAX_BOUND = 1000

export type BoardContext = DocContext

// ---------------------------------------------------------------------------------------------
// 断りの答え（サーバーの文だけ）
// ---------------------------------------------------------------------------------------------

const refuse = (status: number, body: ApiErrorBody | (ApiErrorBody & Record<string, unknown>)): ToolOutcome =>
  fail(status, body as ApiErrorBody)

export const NOT_A_BOARD = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError('not_a_board', 'This item is a document, not a board.', 'Use doc_read and doc_edit for documents.'),
  )

const ROOM_UNAVAILABLE = (): ToolOutcome =>
  refuse(
    API_STATUS.unavailable,
    apiError('room_unavailable', 'The board could not be opened right now.', 'Try again in a moment.'),
  )

const BAD_KEY = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'invalid_idempotency_key',
      'The idempotency key is not valid.',
      'Use 1 to 255 printable ASCII characters, for example a UUID.',
    ),
  )

const PREVIEW_TOO_LARGE = (what: string): ToolOutcome =>
  refuse(
    API_STATUS.tooLarge,
    apiError(
      'approval_too_large',
      `This change is too large for the owner to check on the approval screen (${what}). Nothing was written and no approval was asked for.`,
      'Split the change into smaller requests.',
    ),
  )

/** 満杯の案内（R14・T3a-2 の申し送り: 構造が多すぎるで断られたら、満杯として「複製して続ける」）。 */
export const BOARD_FULL_FIX =
  'The board is full. Delete elements you no longer need, or ask a person to duplicate the board in the app and ' +
  'continue on the copy (a fresh copy starts small).'

/** 承認を頼んだ（まだ何も書いていない）答えの文。 */
export const BOARD_APPROVAL_REQUIRED_MESSAGE =
  'This board is shared through a public link, so the owner has to approve this change first. Nothing was written ' +
  'yet. Give "approvalUrl" to the person and ask them to open it and decide. The owner sees the kind and text of ' +
  'each element that is added, changed or deleted. After they approve, the change is made unless an element you ' +
  'named, its family, the section you add to, or the sharing changed in between (then read the board again and ' +
  'send a new change). Where new elements go is decided again at that moment, so positions can differ from now. ' +
  'Check the result with board_read.'

/** 書いた後の答えに添える文（人の同時の書き込みが勝つことがある。T3a-3 の申し送り）。 */
export const BOARD_WRITTEN_NOTE =
  'Written. If a person wrote the same element at the same moment, their change can win: check with board_read.'

// ---------------------------------------------------------------------------------------------
// 部屋への頼み
// ---------------------------------------------------------------------------------------------

/** 部屋の読む口の、ボードの分（room.ts の `#read`）。 */
interface BoardRoomRead {
  ok: true
  rev: number
  frozen: boolean
  role: string
  elements: BoardElement[]
  revs: Record<string, number>
  deleted: number
  skipped: number
  capacity: { structs: number; limit: number; level: 'ok' | 'near' | 'full' }
}

/** 部屋の書く口の答えを、道具の答えに直す。 */
function fromBoardEdit(answer: { status: number; body: Record<string, unknown> | null }): ToolOutcome {
  const { status, body } = answer
  if (status === 200 && body?.ok === true) {
    const { ok: _ok, ...rest } = body
    return ok(rest)
  }
  if (status === 404) return notFound()
  if (!body || typeof body.error !== 'string' || typeof body.message !== 'string') return ROOM_UNAVAILABLE()
  const { ok: _ok, ...rest } = body
  if (rest.error === 'board_full') rest.fix = BOARD_FULL_FIX
  return refuse(status, rest as ApiErrorBody & Record<string, unknown>)
}

/** 書いた答え（成功）に、確かめの文を添える。 */
function written(outcome: ToolOutcome): ToolOutcome {
  if (!outcome.ok) return outcome
  const data = outcome.data as Record<string, unknown>
  if (data.status === 'approval_required') return outcome
  return ok({ ...data, note: BOARD_WRITTEN_NOTE })
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

export interface BoardReadInput {
  id: string
  /** このセクションだけを読む（大きいボード）。 */
  section?: string | undefined
}

/**
 * 構造の中の ID と色を、もう1度確かめる（`@app/board` の読み取りと、部屋の検査が先に限っているが、文にする前の
 * 最後の守り。ID は英数字と `_` `-` だけ、色は5色の名前だけ。合わなければ ID は null、色は落とす）。
 */
export function cleanOutline(o: BoardOutline): BoardOutline {
  const id = (v: string) => (isElementId(v) ? v : '?')
  const ref = (v: string | null) => (v !== null && isElementId(v) ? v : null)
  const color = <T extends { color?: unknown }>(x: T): T => {
    if (x.color === undefined || isNoteColor(x.color)) return x
    const { color: _c, ...rest } = x
    return rest as T
  }
  const edge = <T extends { from: string | null; to: string | null }>(e: T): T => ({
    ...e,
    from: ref(e.from),
    to: ref(e.to),
  })
  return {
    ...o,
    sections: o.sections.map((s) =>
      color({
        ...s,
        id: id(s.id),
        notes: s.notes.map((n) => color({ ...n, id: id(n.id) })),
        others: s.others.map((x) => ({ ...x, id: id(x.id), type: /^[a-z]{1,32}$/.test(x.type) ? x.type : 'unknown' })),
      }),
    ),
    flows: o.flows.map((f) => ({
      ...f,
      id: id(f.id),
      steps: f.steps.map((st) => ({ ...st, id: id(st.id) })),
      edges: f.edges.map(edge),
    })),
    timelines: o.timelines.map((t) => ({ ...t, id: id(t.id), items: t.items.map((it) => ({ ...it, id: id(it.id) })) })),
    notes: o.notes.map((n) => color({ ...n, id: id(n.id) })),
    texts: o.texts.map((x) => ({ ...x, id: id(x.id) })),
    shapes: o.shapes.map((x) => ({ ...x, id: id(x.id), type: /^[a-z]{1,32}$/.test(x.type) ? x.type : 'unknown' })),
    connections: o.connections.map(edge),
  }
}

/** board_read が返す、開いているコメントのスレッドの数の上限（T3b-1）。 */
export const BOARD_READ_MAX_THREADS = 200

/**
 * ボードの開いているコメントの位置（T3b-1。SPEC v08 T3b-1「board_read（コメントの位置を返す）」）。コメントを見られない人
 * （閲覧の人。文書と同じ権限 `comment.read`）には、null（答えに入れない）。本文は入れない（list_comments で読む）。
 */
async function boardCommentPlaces(
  ctx: BoardContext,
  person: Person,
  id: string,
  live: ReadonlySet<string>,
  now: number,
) {
  const t = commentThreads
  // 1つの表の select では、drizzle が列に表の名前を付けないので、外の行の ID は表の名前つきで書く。
  const count = sql<number>`(SELECT COUNT(*) FROM "comments" c WHERE c."thread_id" = "comment_threads"."id" AND c."deleted_at" IS NULL)`
  const { facts, extras } = await collectFacts(
    ctx.db,
    { principals: [person], artifactIds: [id] },
    ctx.db
      .select({ id: t.id, anchor: t.anchor, sentAt: t.sentToAgentAt, comments: count.as('comment_count') })
      .from(t)
      .where(and(eq(t.artifactId, id), eq(t.status, 'open')))
      .orderBy(asc(t.createdAt), asc(t.id))
      .limit(BOARD_READ_MAX_THREADS + 1),
  )
  if (!decideArtifact(facts, person, id, 'comment.read', now).ok) return null
  const rows = extras[0]
  return {
    open_threads: rows.slice(0, BOARD_READ_MAX_THREADS).map((r) => ({
      thread_id: r.id,
      ...boardPlaceOut(boardThreadPlace(r.anchor, live)),
      comment_count: r.comments,
      sent_to_agent: r.sentAt !== null,
    })),
    ...(rows.length > BOARD_READ_MAX_THREADS ? { more: true } : {}),
    note:
      'Open comment threads and where they are: "element_id" (on that element), "point" (a spot on the canvas), ' +
      '"detached" (its element was deleted) or "on_whole_board". Read the comments with list_comments.',
  }
}

/** 1つのセクションだけの構造（ほかは空）。無ければ null。 */
function onlySection(o: BoardOutline, sectionId: string): BoardOutline | null {
  const section = o.sections.find((s) => s.id === sectionId)
  if (!section) return null
  return {
    ...(o.title !== undefined ? { title: o.title } : {}),
    sections: [section],
    flows: [],
    timelines: [],
    notes: [],
    texts: [],
    shapes: [],
    connections: [],
    other: {},
    counts: o.counts,
  }
}

/** 長すぎる文章を、行の切れ目で切る（枠は必ず閉じる）。 */
function cutText(text: string, max: number): string {
  const lines = text.replace(/\n$/, '').split('\n')
  const close = lines[lines.length - 1] as string
  const kept: string[] = []
  let used = close.length + 1
  for (const line of lines.slice(0, -1)) {
    if (used + line.length + 1 > max && kept.length >= 2) break
    kept.push(line)
    used += line.length + 1
  }
  return `${[...kept, close].join('\n')}\n`
}

const CAPACITY_NOTES = {
  near: 'The board is nearly full (80% of what one board can hold). Writes still work; plan to duplicate the board soon.',
  full: `Writes to this board are refused now. ${BOARD_FULL_FIX}`,
} as const

export async function readBoardContent(ctx: BoardContext, person: Person, input: BoardReadInput): Promise<ToolOutcome> {
  const now = ctx.now()
  const { decision, extras } = await authorizeWith(
    ctx.db,
    person,
    input.id,
    'artifact.read',
    now,
    ctx.db
      .select({ kind: artifacts.kind, title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  // 券の範囲（`artifacts:read`）は、この判定の中で見る。部屋には、まだ何も頼んでいない。
  if (!decision.ok) return denied(decision)
  const row = extras[0][0]
  if (!row || decision.role === null) return notFound()
  if (row.kind !== 'board') return NOT_A_BOARD()

  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'board' })
  if (!read.ok) return read.status === 404 ? notFound() : ROOM_UNAVAILABLE()
  const board = read as unknown as BoardRoomRead
  const elements = Array.isArray(board.elements) ? board.elements : []
  let outline = cleanOutline(readBoard(elements))
  if (input.section !== undefined) {
    const one = onlySection(outline, input.section)
    if (!one) {
      return refuse(
        API_STATUS.notFound,
        apiError(
          'section_not_found',
          'This board has no section with that id.',
          'Leave "section" out to read the whole board.',
        ),
      )
    }
    outline = one
  }
  let text = outlineToText(outline)
  let truncated = false
  if (text.length > BOARD_READ_MAX_CHARS) {
    text = cutText(text, BOARD_READ_MAX_CHARS)
    truncated = true
  }
  const level = board.capacity?.level ?? 'ok'
  const comments = await boardCommentPlaces(ctx, person, input.id, new Set(elements.map((e) => e.id)), now)
  return ok({
    id: input.id,
    title: row.title,
    role: decision.role,
    version: board.rev,
    text,
    ...(truncated
      ? {
          truncated: true,
          truncated_note:
            'The board is too large to read at once: "text" stops early and "outline" lists only the sections. ' +
            'Read one section at a time with "section".',
          outline: {
            sections: outline.sections.map((s) => ({
              id: s.id,
              title: s.title,
              notes: s.notes.length,
              others: s.others.length,
            })),
            counts: outline.counts,
          },
        }
      : { outline }),
    elements: { live: elements.length, deleted: board.deleted ?? 0, skipped: board.skipped ?? 0 },
    capacity: { level, structs: board.capacity?.structs ?? 0, limit: board.capacity?.limit ?? 0 },
    ...(level === 'near' || level === 'full' ? { capacity_note: CAPACITY_NOTES[level] } : {}),
    // 部屋が編集を止めている（壊れた記録の修復待ちなど）。board_edit は断られる。
    ...(board.frozen ? { editing_paused: true } : {}),
    ...(comments ? { comments } : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------------------------

export interface BoardEditInput {
  id: string
  base_version: number
  ops: Record<string, unknown>[]
  idempotency_key?: string | undefined
  /**
   * 「エージェントに送る」のスレッド（T3b-1。文書の doc_edit と同じ）。添えると、送った人（頼んだ人）の今の権限とも
   * 重ねて確かめる（SPEC v04 7.4）。エージェントだけが添えられる。
   */
  thread_id?: string | undefined
}

const THREAD_FOR_AGENTS = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError('invalid', '"thread_id" is only for agents answering a thread sent to them.', 'Leave "thread_id" out.'),
  )

/** 部屋に置く冪等の印と、中身のハッシュ（文書と同じ作り。キーそのものは部屋に渡さない）。 */
async function roomMark(person: Person, operation: string, key: string, payload: unknown): Promise<IdemBinding> {
  const mark = await requestMarkOf(person.userId, await requestHashOf(person, operation, null), key)
  const hash = await sha256Hex(canonicalJson(payload))
  return { mark, hash }
}

export async function editBoardContent(ctx: BoardContext, person: Person, input: BoardEditInput): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  if (input.thread_id !== undefined && person.via === 'session') return THREAD_FOR_AGENTS()
  if (input.ops.length === 0 || input.ops.length > BOARD_EDIT_MAX_OPS) {
    return refuse(
      input.ops.length === 0 ? API_STATUS.unprocessable : API_STATUS.tooLarge,
      apiError(
        input.ops.length === 0 ? 'invalid' : 'too_large',
        `"ops" must have 1 to ${BOARD_EDIT_MAX_OPS} operations. Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  const request = { base_version: input.base_version, ops: input.ops }
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `board_edit ${input.id}`, input.idempotency_key, {
          ...request,
          ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
        })
  return written(await writeWithJudgment(ctx, person, input.id, request, idem, input.thread_id))
}

type BoardRequestBody = { base_version: number; ops: Record<string, unknown>[] } | { create: Record<string, unknown> }

/**
 * 判定 → 書く（または承認を頼む）。判定の後に共有が変わっていたら、判定からやり直す（文書の doc-core.ts と同じ）。
 * board_edit と、board_create の中身の書き込みが使う。
 */
async function writeWithJudgment(
  ctx: BoardContext,
  person: Person,
  id: string,
  request: BoardRequestBody,
  idem: IdemBinding | null,
  threadId?: string,
): Promise<ToolOutcome> {
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    // 送られたスレッドの依頼なら、送った人の今の権限とも重ねる（T3b-1。文書と同じ。判定からやり直すたびに、もう1度）。
    let onBehalfOf: string | undefined
    if (threadId !== undefined && person.via !== 'session') {
      const checked = await requesterForEdit(ctx, person, id, threadId, ctx.now())
      if (!checked.ok) return checked.outcome
      onBehalfOf = checked.requesterId
    }
    const { decision, extras } = await authorizeWith(
      ctx.db,
      person,
      id,
      'content.edit',
      ctx.now(),
      ctx.db
        .select({ kind: artifacts.kind, metaRev: artifacts.metaRev, orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, id))
        .limit(1),
      agentNameStatement(ctx.db, person),
    )
    // 券の範囲（`artifacts:write`）と、役割（編集以上）と、公開共有中かは、この判定の中で見る。部屋にはまだ頼んでいない。
    const asks = needsContentApproval(decision)
    if (!decision.ok && !asks) return denied(decision as Exclude<AccessDecision, { ok: true }>)
    const row = extras[0][0]
    if (!row) return notFound()
    if (row.kind !== 'board') return NOT_A_BOARD()
    // 書いている印（T3a-6）に出すエージェントの名前（文書の doc_edit と同じ決め方。冪等の印の中身には入れない）。
    const name = person.via === 'session' ? null : (extras[1][0]?.name ?? null)
    const body = { ...request, ...(name ? { agent: { name } } : {}), ...(idem ? { idem } : {}) }
    if (asks) {
      if (person.via === 'session') return denied(decision as Exclude<AccessDecision, { ok: true }>)
      const asked = await askForBoardEdit(ctx, person, id, row, request, idem, onBehalfOf)
      if (asked === 'retry') continue
      return asked
    }
    // 人（セッション）は承認が要らないので、照らし直さない。エージェントは、判定の時の番号を添える。
    const answer = await editBoardRoom(ctx.env, id, person, {
      ...body,
      ...(person.via === 'session' ? {} : { expect_meta_rev: row.metaRev }),
    })
    if (answer.status === 409 && answer.body?.error === 'sharing_changed') continue
    return fromBoardEdit(answer)
  }
  return SHARING_CHANGING()
}

/**
 * 公開共有中のボードへの、エージェントの書き込み: 部屋で書かずに当てて（下見）、足す・直す・動かす・消す要素の一覧と、
 * 結びつける要素ごとの番号（名指しした要素と仲間、足す先のセクション。R3）を作り、承認を頼む。同じ冪等キーの1回目が
 * もう済んでいれば、その結果を返す（承認は作らない）。判定の後に `meta_rev` が変わっていたら `'retry'`。
 */
async function askForBoardEdit(
  ctx: BoardContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { metaRev: number; orgId: string },
  request: BoardRequestBody,
  idem: IdemBinding | null,
  onBehalfOf?: string,
): Promise<ToolOutcome | 'retry'> {
  const preview = await editBoardRoom(ctx.env, id, person, { ...request, ...(idem ? { idem } : {}), preview: true })
  const body = preview.body
  if (!(preview.status === 200 && body?.ok === true)) return fromBoardEdit(preview)
  // 同じキーの1回目（承認の実行）の結果。何も書かずに、それを返す。
  if (body.preview !== true) return written(fromBoardEdit(preview))
  const changes = (Array.isArray(body.changes) ? body.changes : []) as BoardChange[]
  const summary = (body.summary ?? { added: 0, edited: 0, moved: 0, deleted: 0 }) as ChangeSummary
  const elementRevs = (body.element_revs ?? {}) as Record<string, number>
  // 何も変わらない（同じ文、同じ位置）: 書く物が無いので、承認も頼まない。
  if (changes.length === 0) {
    return ok({ version: body.version, results: body.results, changes: [], summary, unchanged: true })
  }
  if (changes.length > BOARD_APPROVAL_MAX_CHANGES)
    return PREVIEW_TOO_LARGE(`${changes.length} elements; up to ${BOARD_APPROVAL_MAX_CHANGES}`)
  const bound = Object.keys(elementRevs).length
  if (bound > BOARD_APPROVAL_MAX_BOUND)
    return PREVIEW_TOO_LARGE(`${bound} elements to check; up to ${BOARD_APPROVAL_MAX_BOUND}`)
  const chars = changes.reduce((n, c) => n + (typeof c.text === 'string' ? c.text.length : 0), 0)
  if (chars > APPROVAL_PREVIEW_MAX_CHARS)
    return PREVIEW_TOO_LARGE(`${chars} characters; up to ${APPROVAL_PREVIEW_MAX_CHARS}`)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: {
      kind: 'board.edit',
      request: request as never,
      idem,
      elementRevs,
      preview: changes.map((c) => ({
        id: c.id,
        change: c.change,
        type: c.type,
        ...(c.kind !== undefined ? { kind: c.kind } : {}),
        ...(c.text !== undefined ? { text: c.text } : {}),
      })),
      summary,
    },
    origin: ctx.origin,
    now: ctx.now(),
  })
  if (!asked.ok) {
    if (asked.status === API_STATUS.conflict && asked.body.error === 'meta_rev_conflict') return 'retry'
    if (asked.status === API_STATUS.notFound) return notFound()
    return fail(asked.status, asked.body)
  }
  return ok({
    status: 'approval_required',
    message: BOARD_APPROVAL_REQUIRED_MESSAGE,
    approvalId: asked.approvalId,
    approvalUrl: asked.url,
    expiresAt: asked.expiresAt,
    approvalState: asked.state,
    version: body.version,
    results: body.results,
    summary,
  })
}

// ---------------------------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------------------------

export interface BoardCreateInput {
  title?: string | undefined
  /** 題の左のアイコン（`@app/board` の BOARD_ICON_NAMES の名前）。題が要る */
  titleIcon?: string | undefined
  layout?: Record<string, unknown> | undefined
  units?: Record<string, unknown>[] | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  idempotency_key?: string | undefined
}

/** `@app/board` の頼み方の誤りを、答えにする（作る前。何も作っていない）。 */
function requestRefused(e: BoardRequestError): ToolOutcome {
  const problem = {
    reason: e.code,
    ...(e.path ? { path: e.path } : {}),
    ...(e.ids[0] ? { element: e.ids[0] } : {}),
    detail: e.message,
    fix: e.fix,
  }
  const big = e.code === 'too_large' || e.code === 'too_many' || e.code === 'too_long' || e.code === 'board_full'
  return refuse(big ? API_STATUS.tooLarge : API_STATUS.unprocessable, {
    ...apiError(
      big ? 'too_large' : 'invalid',
      'The board request does not apply. Nothing was created.',
      big
        ? 'Create the board with fewer units, then add the rest with board_edit (add_unit).'
        : 'Fix the part named in problems and send it again.',
    ),
    problems: [problem],
  })
}

/** 作ったボードに中身を入れられなかった（ボードは残る。作り直さずに board_edit で足してもらう）。 */
function fillFailed(outcome: Extract<ToolOutcome, { ok: false }>, made: { id: string; url: string }): ToolOutcome {
  return fail(outcome.status, {
    ...outcome.body,
    message: `The board was created, but its content was not written: ${outcome.body.message}`,
    fix:
      `Do not create it again. Read it with board_read (id "${made.id}") and add the units with board_edit ` +
      `(add_unit), or send the same request with the same "idempotency_key". ${outcome.body.fix ?? ''}`,
    created: made,
  } as ApiErrorBody)
}

export async function createBoardContent(
  ctx: BoardContext,
  person: Person,
  input: BoardCreateInput,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  const units = input.units ?? []
  let title: string
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  const titleIcon = input.titleIcon
  const create = {
    ...(title !== '' ? { title } : {}),
    ...(titleIcon !== undefined ? { titleIcon } : {}),
    ...(input.layout !== undefined ? { layout: input.layout } : {}),
    units,
  }
  // 題のアイコンだけでも、ボードに題を置く（アイコンは題の文字の左に描く）。
  const writes = units.length > 0 || titleIcon !== undefined
  // 中身を先に確かめる（上限・形の誤りで、空のボードだけが残らないように）。部屋も、置くときにもう1度確かめる。
  if (writes) {
    try {
      checkBoardRequest(create)
    } catch (e) {
      if (e instanceof BoardRequestError) return requestRefused(e)
      throw e
    }
  }
  let orgId: string
  const folderId = input.folderId ?? null
  try {
    orgId = input.orgId ?? (await defaultOrgIdIn(ctx.db, person))
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  const now = ctx.now()
  // 権限の判定（組織の「作る」。券の範囲 `artifacts:write` もここで見る）と、フォルダの確かめを、同じ1回で読む。
  const { facts, extras } = await collectFacts(
    ctx.db,
    { principals: [person], orgIds: [orgId], folderIds: folderId === null ? [] : [folderId] },
    ctx.db
      .select({ id: folders.id, orgId: folders.orgId })
      .from(folders)
      .where(eq(folders.id, folderId ?? ''))
      .limit(1),
  )
  const decision = decideOrg(facts, person, orgId, 'artifact.create', now)
  if (!decision.ok) return denied(decision as Exclude<AccessDecision, { ok: true }>)
  const folderMissing = () =>
    refuse(
      API_STATUS.unprocessable,
      apiError(
        'folder_not_found',
        'That folder does not exist in this organization.',
        'Choose a folder from the list.',
      ),
    )
  if (folderId !== null && extras[0][0]?.orgId !== orgId) return folderMissing()
  // 共有のプロジェクトの中に作るなら、そのプロジェクトの決まり（SPEC_projects 5.3、7章。道具からは人の承認が要る）。
  const entry = entryDecision(facts, person, folderId, null, now, ctx.placementProjectId ?? null)
  if (entry && !entry.decision.ok) return deniedEntry(entry.decision, folderMissing)

  // ボードの行（と監査の行）。冪等キーがあれば、D1 の冪等の部品で守る。中身（部屋）は、同じキーの部屋の印で守る。
  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'board' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    {
      operation: 'POST /api/boards',
      payload: { title, titleIcon: titleIcon ?? null, layout: input.layout ?? null, units, orgId, folderId },
    },
    async (idem) => {
      const id = crypto.randomUUID()
      const answer = { id, url: artifactUrl(ctx.origin, 'board', id), title }
      const guard = idem.guard()
      const results = await batchAll(ctx.db, [
        ...guard,
        insertArtifactStatement(ctx.db, {
          id,
          orgId,
          ownerId: person.userId,
          kind: 'board',
          title,
          folderId,
          createdAt: now,
          updatedAt: now,
          createdBy: actorOf(person),
          limits: allowance.limits,
          folderShape: entry?.shape ?? null,
        }),
        auditWhenStatement(
          ctx.db,
          {
            orgId,
            actor: actorOf(person),
            action: 'artifact.create',
            targetType: 'artifact',
            targetId: id,
            artifactId: id,
            detail: { kind: 'board' },
            now,
          },
          artifacts,
          eq(artifacts.id, id),
        ),
        ...idem.commit(201, answer, { artifactId: id, action: 'artifact.read' }, true),
      ])
      if ((results[guard.length] as { id: string }[]).length === 0) {
        // 同時に作った分で、上限に当たった（TC-4）。
        const hit = await limitProblem(ctx.db, orgId, allowance.limits, { artifact: 'board' })
        if (hit) return refuse(API_STATUS.forbidden, hit)
        const again = await entryRecheck(ctx.db, person, folderId, null, ctx.placementProjectId ?? null)
        if (again) return deniedEntry(again, folderMissing)
        return folderId !== null ? folderMissing() : notFound()
      }
      return ok(answer)
    },
    {
      statusOf: (o) => (o.ok ? 201 : o.status),
      reply: (status, body, headers) =>
        status >= 200 && status < 300
          ? ok({ ...(body as object), replayed: headers?.[IDEMPOTENCY_REPLAY_HEADER] === 'true' })
          : fail(status, body as ApiErrorBody),
    },
  )
  if (!created.ok) return created
  const row = created.data as { id: string; url: string; title: string; replayed?: boolean }
  const made = { id: row.id, url: row.url }
  const replayedRow = row.replayed === true

  // 部屋を開く（新しいボードは空で始まる。種類を部屋に覚えさせる）。
  const read = await readRoom(ctx.env, row.id, { userId: person.userId, kind: 'board' })
  if (!read.ok) return fillFailed((read.status === 404 ? notFound() : ROOM_UNAVAILABLE()) as never, made)
  const base = { ...made, title: row.title, version: read.rev, ...(replayedRow ? { replayed: true } : {}) }
  if (!writes) return ok({ ...base, units: [] })
  // 中身の書き込みも、board_edit と同じ判定（content.edit。公開共有中は承認）を通す。作ったばかりのボードはふつう公開
  // 共有ではないが、同じキーの送り直しの間に、持ち主が公開リンクを作っていることがある。
  const idem = key === undefined ? null : await roomMark(person, `board_create ${row.id}`, key, { create })
  const answer = await writeWithJudgment(ctx, person, row.id, { create }, idem)
  if (!answer.ok) return fillFailed(answer, made)
  const data = answer.data as Record<string, unknown>
  if (data.status === 'approval_required') {
    return ok({
      ...base,
      status: 'approval_required',
      message:
        "The board was created, but it is shared through a public link, so its content waits for the owner's " +
        `approval. Do not create it again. ${BOARD_APPROVAL_REQUIRED_MESSAGE}`,
      approvalId: data.approvalId,
      approvalUrl: data.approvalUrl,
      expiresAt: data.expiresAt,
      approvalState: data.approvalState,
    })
  }
  const first = (data.results as { units?: unknown }[] | undefined)?.[0]
  return ok({
    ...base,
    version: data.version,
    units: Array.isArray(first?.units) ? first.units : [],
    ...(replayedRow || data.replayed === true ? { replayed: true } : {}),
    note: BOARD_WRITTEN_NOTE,
  })
}
