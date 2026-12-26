// ページを読む・直す・作る中身（TP-3。SPEC v07 4.6、3b 章の V7、3章）。MCP の道具（page-read.ts、page-edit.ts、
// page-create.ts）と、同じことをする HTTP の経路（routes/pages.ts）が、両方ともここを呼ぶ（スライドの slides-core.ts と同じ形）。
//
// 確かめる順（どれも、部屋に頼む前に、本体で）:
//   1. 権限の判定（券の範囲 `artifacts:read`／`artifacts:write`、役割）。閲覧・コメントの人のエージェントは書けない。
//   2. 公開共有中か（書くときだけ）。エージェントと API キーは、持ち主の承認を頼む（部屋で書かずに当てて、形の前と後と
//      ソースの「違う所だけ」を作り、承認に保存する。実行は routes/approvals.ts）。
//   3. 種類（ページだけ）。
//   4. 部屋（読む口 `readRoom`、書く口 `editPageRoom`）。
//
// 読む答え: 形、ソース（文字のまま。無害にしない）、番号。**画面で出たエラーは返さない**（枠から来る信用できない文字で、
// 見る人ごとに違うため。4.6）。答えは MCP の「人の書いた文字の枠」に入る（tool.ts。読む道具の全部）。

import { API_STATUS, type ApiErrorBody, apiError, PAGE_FORMATS, type PageFormat, PAGE_LIMITS } from '@app/shared'
import { eq } from 'drizzle-orm'
import { type AccessDecision, authorizeWith, collectFacts, decideOrg } from '../../authz'
import { actorOf } from '../../db/actor'
import { sha256Hex } from '../../db/hash'
import { artifacts, folders } from '../../db/schema'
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
import type { PageDiff } from '../../page/ops/diff'
import { PAGE_EDIT_MAX_OPS, readPageAnchors, readPageCreate } from '../../page/ops/request'
import { editPageRoom } from '../../page/ops/room-edit'
import { APPROVAL_PREVIEW_MAX_CHARS, type IdemBinding, requestContentApproval } from '../../routes/approvals'
import {
  defaultOrgIdIn,
  entryRecheck,
  insertArtifactStatement,
  pagesAllowedIn,
  pagesOffError,
} from '../../routes/artifacts'
import { entryDecision } from '../../lib/projects'
import { checkLimits, limitProblem } from '../../lib/limits'
import type { Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok, deniedEntry } from '../tool'
import { type DocContext, JUDGE_ATTEMPTS, SHARING_CHANGING, needsContentApproval } from './doc-core'

export type PageContext = DocContext

/** 承認の画面に並べる「違う所」の数の上限。 */
export const PAGE_APPROVAL_MAX_HUNKS = 500

const refuse = (status: number, body: ApiErrorBody | (ApiErrorBody & Record<string, unknown>)): ToolOutcome =>
  fail(status, body as ApiErrorBody)

export const NOT_A_PAGE = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'not_a_page',
      'This item is not a page.',
      'Use doc_read and doc_edit for documents, board_read and board_edit for boards, slides_read and slides_edit for slide decks.',
    ),
  )

const ROOM_UNAVAILABLE = (): ToolOutcome =>
  refuse(
    API_STATUS.unavailable,
    apiError('room_unavailable', 'The page could not be opened right now.', 'Try again in a moment.'),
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
      'Split the change into smaller requests (for example several "replace" operations), or ask the owner to stop the public link first.',
    ),
  )

export const PAGE_APPROVAL_REQUIRED_MESSAGE =
  'This page is shared through a public link, so the owner has to approve this change first. Nothing was written ' +
  'yet. Give "approvalUrl" to the person and ask them to open it and decide. The owner sees only the parts of the ' +
  'source that change (with a few lines around them) and the format change. After they approve, the change is made ' +
  'unless the sharing changed, a "find" text is no longer in exactly one place, or (for rewrite and set_format) the ' +
  'page changed in between; then read the page again and send a new change. Check the result with page_read.'

export const PAGE_WRITTEN_NOTE =
  'Written. A person editing the same page at the same moment can still change it: check with page_read.'

/** 部屋の書く口の答えを、道具の答えに直す。 */
function fromRoom(answer: { status: number; body: Record<string, unknown> | null }): ToolOutcome {
  const { status, body } = answer
  if (status === 200 && body?.ok === true) {
    const { ok: _ok, ...rest } = body
    return ok(rest)
  }
  if (status === 404 && (!body || !Array.isArray(body.problems))) return notFound()
  if (!body || typeof body.error !== 'string' || typeof body.message !== 'string') return ROOM_UNAVAILABLE()
  const { ok: _ok, ...rest } = body
  return refuse(status, rest as ApiErrorBody & Record<string, unknown>)
}

function written(outcome: ToolOutcome): ToolOutcome {
  if (!outcome.ok) return outcome
  const data = outcome.data as Record<string, unknown>
  if (data.status === 'approval_required') return outcome
  return ok({ ...data, note: PAGE_WRITTEN_NOTE })
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

interface PageRoomRead {
  ok: true
  rev: number
  frozen: boolean
  format: PageFormat
  source: string
  sourceBytes: number
  pageRev: number
  capacity?: { structs: number; limit: number; level: 'ok' | 'near' | 'full' }
}

const CAPACITY_NOTES = {
  near: 'The page is nearly full (80% of what one page can hold, counting its history). Writes still work.',
  full: 'Writes to this page are refused now. Ask a person to duplicate the page and continue on the copy.',
} as const

export async function readPageContent(ctx: PageContext, person: Person, input: { id: string }): Promise<ToolOutcome> {
  const { decision, extras } = await authorizeWith(
    ctx.db,
    person,
    input.id,
    'artifact.read',
    ctx.now(),
    ctx.db
      .select({ kind: artifacts.kind, title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  if (!decision.ok) return denied(decision)
  const row = extras[0][0]
  if (!row || decision.role === null) return notFound()
  if (row.kind !== 'page') return NOT_A_PAGE()
  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'page' })
  if (!read.ok) return read.status === 404 ? notFound() : ROOM_UNAVAILABLE()
  const page = read as unknown as PageRoomRead
  const level = page.capacity?.level ?? 'ok'
  return ok({
    id: input.id,
    title: row.title,
    role: decision.role,
    format: page.format,
    source: typeof page.source === 'string' ? page.source : '',
    bytes: page.sourceBytes,
    version: page.rev,
    changed_at_version: page.pageRev,
    capacity: { level, structs: page.capacity?.structs ?? 0, limit: page.capacity?.limit ?? 0 },
    ...(level === 'near' || level === 'full' ? { capacity_note: CAPACITY_NOTES[level] } : {}),
    ...(page.frozen ? { editing_paused: true } : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------------------------

export interface PageEditInput {
  id: string
  base_version: number
  ops: Record<string, unknown>[]
  idempotency_key?: string | undefined
}

export type PageRequestBody =
  | { base_version: number; ops: Record<string, unknown>[] }
  | { create: { format: PageFormat; source: string } }

async function roomMark(person: Person, operation: string, key: string, payload: unknown): Promise<IdemBinding> {
  const mark = await requestMarkOf(person.userId, await requestHashOf(person, operation, null), key)
  const hash = await sha256Hex(canonicalJson(payload))
  return { mark, hash }
}

export async function editPageContent(ctx: PageContext, person: Person, input: PageEditInput): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  if (input.ops.length === 0 || input.ops.length > PAGE_EDIT_MAX_OPS) {
    return refuse(
      input.ops.length === 0 ? API_STATUS.unprocessable : API_STATUS.tooLarge,
      apiError(
        input.ops.length === 0 ? 'invalid' : 'too_large',
        `"ops" must have 1 to ${PAGE_EDIT_MAX_OPS} operations. Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  const request = { base_version: input.base_version, ops: input.ops }
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `page_edit ${input.id}`, input.idempotency_key, request)
  return written(await writeWithJudgment(ctx, person, input.id, request, idem))
}

async function writeWithJudgment(
  ctx: PageContext,
  person: Person,
  id: string,
  request: PageRequestBody,
  idem: IdemBinding | null,
): Promise<ToolOutcome> {
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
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
    )
    const asks = needsContentApproval(decision)
    if (!decision.ok && !asks) return denied(decision as Exclude<AccessDecision, { ok: true }>)
    const row = extras[0][0]
    if (!row) return notFound()
    if (row.kind !== 'page') return NOT_A_PAGE()
    if (asks) {
      if (person.via === 'session') return denied(decision as Exclude<AccessDecision, { ok: true }>)
      const asked = await askForPageEdit(ctx, person, id, row, request, idem)
      if (asked === 'retry') continue
      return asked
    }
    const answer = await editPageRoom(ctx.env, id, person, {
      ...request,
      ...(idem ? { idem } : {}),
      ...(person.via === 'session' ? {} : { expect_meta_rev: row.metaRev }),
    })
    if (answer.status === 409 && answer.body?.error === 'sharing_changed') continue
    return fromRoom(answer)
  }
  return SHARING_CHANGING()
}

interface RoomPreview {
  format: { before: PageFormat; after: PageFormat } | null
  diff: PageDiff
}

async function askForPageEdit(
  ctx: PageContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { metaRev: number; orgId: string },
  request: PageRequestBody,
  idem: IdemBinding | null,
): Promise<ToolOutcome | 'retry'> {
  const preview = await editPageRoom(ctx.env, id, person, { ...request, ...(idem ? { idem } : {}), preview: true })
  const body = preview.body
  if (!(preview.status === 200 && body?.ok === true)) return fromRoom(preview)
  // 同じキーの1回目（承認の実行）がもう済んでいる: その結果を返す。
  if (body.preview !== true) return written(fromRoom(preview))
  const changes = body.changes as RoomPreview | null
  const summary = body.summary as { replaced: number; rewritten: number; format_set: number }
  if (body.unchanged === true || !changes) {
    return ok({ version: body.version, results: body.results, summary, unchanged: true })
  }
  const hunks = Array.isArray(changes.diff?.hunks) ? changes.diff.hunks : []
  if (hunks.length > PAGE_APPROVAL_MAX_HUNKS)
    return PREVIEW_TOO_LARGE(`${hunks.length} changed places; up to ${PAGE_APPROVAL_MAX_HUNKS}`)
  const chars = typeof changes.diff?.chars === 'number' ? changes.diff.chars : Number.POSITIVE_INFINITY
  if (chars > APPROVAL_PREVIEW_MAX_CHARS)
    return PREVIEW_TOO_LARGE(`${chars} characters; up to ${APPROVAL_PREVIEW_MAX_CHARS}`)
  const pageRev = typeof body.page_rev === 'number' ? body.page_rev : null
  const anchors = readPageAnchors(body.anchors)
  if (!anchors) return ROOM_UNAVAILABLE()
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: {
      kind: 'page.edit',
      request,
      idem,
      pageRev,
      anchors,
      preview: { format: changes.format, hunks },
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
    message: PAGE_APPROVAL_REQUIRED_MESSAGE,
    approvalId: asked.approvalId,
    approvalUrl: asked.url,
    expiresAt: asked.expiresAt,
    approvalState: asked.state,
    version: body.version,
    summary,
  })
}

// ---------------------------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------------------------

export interface PageCreateInput {
  title?: string | undefined
  format?: string | undefined
  source?: string | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  idempotency_key?: string | undefined
}

function fillFailed(outcome: Extract<ToolOutcome, { ok: false }>, made: { id: string; url: string }): ToolOutcome {
  return fail(outcome.status, {
    ...outcome.body,
    message: `The page was created, but its source was not written: ${outcome.body.message}`,
    fix:
      `Do not create it again. Read it with page_read (id "${made.id}") and write the source with page_edit ` +
      `(rewrite and set_format), or send the same request with the same "idempotency_key". ${outcome.body.fix ?? ''}`,
    created: made,
  } as ApiErrorBody)
}

export async function createPageContent(
  ctx: PageContext,
  person: Person,
  input: PageCreateInput,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  let title: string
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  // 中身を先に確かめる（形・壊れた字・大きさ。空のページだけが残らないように）。部屋も、書くときにもう1度確かめる。
  const shape = readPageCreate({ format: input.format ?? 'html', source: input.source ?? '' })
  if ('problems' in shape) {
    return refuse(API_STATUS.unprocessable, {
      ...apiError(
        'invalid',
        'The page does not apply. Nothing was created.',
        `"format" is one of ${PAGE_FORMATS.join(', ')}; "source" is text.`,
      ),
      problems: shape.problems,
    })
  }
  const create = shape.page
  if (new TextEncoder().encode(create.source).length > PAGE_LIMITS.sourceBytes) {
    return refuse(
      API_STATUS.tooLarge,
      apiError(
        'too_large',
        `The source is over ${PAGE_LIMITS.sourceBytes} bytes (UTF-8). Nothing was created.`,
        'Make the page smaller, or split it into several pages.',
      ),
    )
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
  // 組織の管理者がページの種類を切っていたら、作らない（TC-3）。書く文の条件（insertArtifactStatement）にもあるが、理由を言うために先に見る。
  if (!(await pagesAllowedIn(ctx.db, orgId))) {
    const off = pagesOffError()
    return fail(off.status, off.body)
  }

  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'page' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    { operation: 'POST /api/pages', payload: { title, ...create, orgId, folderId } },
    async (idem) => {
      const id = crypto.randomUUID()
      const answer = { id, url: artifactUrl(ctx.origin, 'page', id), title }
      const guard = idem.guard()
      const results = await batchAll(ctx.db, [
        ...guard,
        insertArtifactStatement(ctx.db, {
          id,
          orgId,
          ownerId: person.userId,
          kind: 'page',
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
            detail: { kind: 'page' },
            now,
          },
          artifacts,
          eq(artifacts.id, id),
        ),
        ...idem.commit(201, answer, { artifactId: id, action: 'artifact.read' }, true),
      ])
      if ((results[guard.length] as { id: string }[]).length === 0) {
        // 同時に作った分で、上限に当たった（TC-4）。
        const hit = await limitProblem(ctx.db, orgId, allowance.limits, { artifact: 'page' })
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
  const base = { ...made, title: row.title, format: create.format, ...(replayedRow ? { replayed: true } : {}) }
  const idem = key === undefined ? null : await roomMark(person, `page_create ${row.id}`, key, { create })
  const answer = await writeWithJudgment(ctx, person, row.id, { create }, idem)
  if (!answer.ok) {
    // 同じキーの送り直しで、部屋の印が切れた後にもう中身が入っていた（`not_empty`）: 作り直さずに、読んで続けてもらう。
    return fillFailed(answer, made)
  }
  const data = answer.data as Record<string, unknown>
  if (data.status === 'approval_required') {
    return ok({
      ...base,
      status: 'approval_required',
      message:
        "The page was created, but it is shared through a public link, so its source waits for the owner's " +
        `approval. Do not create it again. ${PAGE_APPROVAL_REQUIRED_MESSAGE}`,
      approvalId: data.approvalId,
      approvalUrl: data.approvalUrl,
      expiresAt: data.expiresAt,
      approvalState: data.approvalState,
    })
  }
  return ok({
    ...base,
    version: data.version,
    ...(replayedRow || data.replayed === true ? { replayed: true } : {}),
    note: PAGE_WRITTEN_NOTE,
  })
}
