// スライドを読む・直す・作る中身（TL-3。SPEC v07 5.3・5.5、3章）。MCP の道具（slides-read.ts、slides-edit.ts、
// slides-create.ts）と、同じことをする HTTP の経路（routes/slides.ts）が、両方ともここを呼ぶ（ボードの board-core.ts と同じ形）。
//
// 確かめる順（どれも、部屋に頼む前に、本体で）:
//   1. 権限の判定（券の範囲 `artifacts:read`／`artifacts:write`、役割）。閲覧・コメントの人のエージェントは書けない。
//   2. 公開共有中か（書くときだけ）。エージェントと API キーは、持ち主の承認を頼む（部屋で書かずに当てて、スライドごとの
//      「どの欄が、何から何に」と、結びつける番号を作り、承認に保存する。実行は routes/approvals.ts）。
//   3. 種類（スライドだけ）。
//   3b. 画像の欄が指す添付の ID が、**このデッキに上げた添付**か（TL-4a。SPEC v07 5.5 L10「ほかのデッキの添付の ID を、
//       画像の欄に書けない」）。無い ID があれば、何も書かずに断る（`attachment_not_found`）。下書きの添付の行は消えない
//       （完全削除のときだけ）ので、承認を待つ間に無くなることは無い。
//   4. 部屋（読む口 `readRoom`、書く口 `editSlidesRoom`）。
//
// 読む答え（L3・L8 の (6)）: 生きたスライドの、型が見せている欄の Markdown と番号。隠れていて中身のある欄は名前だけ。
// 消したスライドは数だけ。答えは MCP の「人の書いた文字の枠」に入る（tool.ts。読む道具の全部）。

import type { DocNode } from '@app/editor'
import { fitSlot, type LayoutName, MAX_SLIDES, MAX_SLOT_CHARS, type SlotName, writeSlotMarkdown } from '@app/slides'
import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { type AccessDecision, authorizeWith, collectFacts, decideOrg } from '../../authz'
import { actorOf } from '../../db/actor'
import { sha256Hex } from '../../db/hash'
import { artifacts, attachments, folders } from '../../db/schema'
import { ATTACHMENT_REF_RE } from '../../lib/attachments'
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
import { defaultOrgIdIn, insertArtifactStatement } from '../../routes/artifacts'
import { checkLimits, limitProblem } from '../../lib/limits'
import { parseCreate, type SlideChangeRow, type SlidesSummary } from '../../slides/ops/plan'
import { parseSlot, readCreateSlides, readSlidesOps, SLIDES_EDIT_MAX_OPS } from '../../slides/ops/request'
import { editSlidesRoom } from '../../slides/ops/room-edit'
import type { Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok } from '../tool'
import { type DocContext, JUDGE_ATTEMPTS, SHARING_CHANGING, needsContentApproval } from './doc-core'

export type SlidesContext = DocContext

/** slides_read の Markdown の合計の上限（文字）。越えたらスライドの切れ目で切る（`slide` で1枚ずつ読める）。 */
export const SLIDES_READ_MAX_CHARS = 200_000
/** 承認に結びつける番号の数の上限（部屋の `expect_slides` も 1,000 まで）。 */
export const SLIDES_APPROVAL_MAX_BOUND = 1000
/** 承認の画面に並べるスライドの数の上限。 */
export const SLIDES_APPROVAL_MAX_ROWS = 400

const refuse = (status: number, body: ApiErrorBody | (ApiErrorBody & Record<string, unknown>)): ToolOutcome =>
  fail(status, body as ApiErrorBody)

export const NOT_SLIDES = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'not_slides',
      'This item is not a slide deck.',
      'Use doc_read and doc_edit for documents, board_read and board_edit for boards.',
    ),
  )

const ROOM_UNAVAILABLE = (): ToolOutcome =>
  refuse(
    API_STATUS.unavailable,
    apiError('room_unavailable', 'The slide deck could not be opened right now.', 'Try again in a moment.'),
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
      'Split the change into smaller requests, or ask the owner to stop the public link first.',
    ),
  )

export const SLIDES_APPROVAL_REQUIRED_MESSAGE =
  'This slide deck is shared through a public link, so the owner has to approve this change first. Nothing was ' +
  'written yet. Give "approvalUrl" to the person and ask them to open it and decide. The owner sees, for each slide, ' +
  'which slots change and from what to what. After they approve, the change is made unless a slide or slot you ' +
  'named, a slide you place after, or the sharing changed in between (then read the deck again and send a new ' +
  'change). Check the result with slides_read.'

export const SLIDES_WRITTEN_NOTE =
  'Written. A person editing the same slide at the same moment can still change it: check with slides_read.'

/** 題の `# ` を外したときの知らせ（L5）。 */
const NOTE_TEXT: Record<string, string> = {
  heading_marker_removed: 'The leading "# " was removed: a title slot holds plain text only.',
  outside_image_as_link: 'An image from outside the service was written as a link.',
  inline_attachment_image_as_text: 'An image inside text was written as text.',
  html_as_text: 'HTML was written as plain text.',
  details_as_text: 'A <details> block was written as plain text (folding is not supported).',
  footnote_as_text: 'A footnote ([^1]) was written as plain text (footnotes are not supported).',
  callout_as_quote: 'A callout (> [!NOTE]) was read as a plain quote.',
  front_matter_as_text: 'Front matter (--- at the start) was read as a divider and text.',
  math_as_text: 'A math block ($$) was written as plain text.',
  table_of_contents_as_text: 'A table of contents marker ([TOC]) was written as plain text.',
  html_comment_removed: 'An HTML comment was left out.',
  link_definition_removed: 'A link definition ([name]: URL) that nothing used was left out.',
  code_language_removed: 'A code language name that is not allowed was left out.',
  image_title_removed: 'The title of an image was left out (images keep only their alt text).',
}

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

/** 書いた答え（成功）に、確かめの文と、黙って変えたことの文を添える。 */
function written(outcome: ToolOutcome): ToolOutcome {
  if (!outcome.ok) return outcome
  const data = outcome.data as Record<string, unknown>
  if (data.status === 'approval_required') return outcome
  const results = Array.isArray(data.results) ? (data.results as Record<string, unknown>[]) : []
  const notes = new Set<string>()
  for (const r of results) {
    for (const n of (r.notes as { notes?: string[] }[] | undefined) ?? []) for (const x of n.notes ?? []) notes.add(x)
  }
  return ok({
    ...data,
    note: [SLIDES_WRITTEN_NOTE, ...[...notes].map((n) => NOTE_TEXT[n] ?? n)].join(' '),
    ...(Array.isArray(data.warnings) && data.warnings.length
      ? {
          warnings_note:
            'Some slots look too full for the slide even at the smallest text size ("overflow"): shorten them or split the slide.',
        }
      : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

interface RoomSlot {
  name: SlotName
  kind: string
  rev: number
  nodes: DocNode[]
}
interface RoomSlide {
  id: string
  number: number
  layout: LayoutName
  rev: number
  slots: RoomSlot[]
  hidden: SlotName[]
}
interface SlidesRoomRead {
  ok: true
  rev: number
  frozen: boolean
  slides: RoomSlide[]
  deleted: number
  capacity: { structs: number; limit: number; level: 'ok' | 'near' | 'full' }
}

export interface SlidesReadInput {
  id: string
  /** このスライドだけを読む。 */
  slide?: string | undefined
}

const CAPACITY_NOTES = {
  near: 'The deck is nearly full (80% of what one deck can hold). Writes still work.',
  full: 'Writes to this deck are refused now. Delete slides you no longer need, or ask a person to duplicate the deck.',
} as const

export async function readSlidesContent(
  ctx: SlidesContext,
  person: Person,
  input: SlidesReadInput,
): Promise<ToolOutcome> {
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
  if (row.kind !== 'slides') return NOT_SLIDES()
  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'slides' })
  if (!read.ok) return read.status === 404 ? notFound() : ROOM_UNAVAILABLE()
  const deck = read as unknown as SlidesRoomRead
  let slides = Array.isArray(deck.slides) ? deck.slides : []
  if (input.slide !== undefined) {
    const one = slides.find((s) => s.id === input.slide)
    if (!one) {
      return refuse(
        API_STATUS.notFound,
        apiError(
          'slide_not_found',
          'This deck has no live slide with that id (it may have been deleted; a slide brought back by undo has a new id).',
          'Leave "slide" out to read the whole deck.',
        ),
      )
    }
    slides = [one]
  }
  let used = 0
  let truncated = false
  const out: Record<string, unknown>[] = []
  for (const s of slides) {
    const slots = s.slots.map((slot) => {
      const markdown = writeSlotMarkdown(slot.nodes)
      const fit = fitSlot(s.layout, slot.name, slot.nodes)
      return {
        name: slot.name,
        version: slot.rev,
        markdown,
        ...(fit?.overflow ? { overflow: true } : {}),
      }
    })
    const size = slots.reduce((n, x) => n + x.markdown.length, 0)
    if (used + size > SLIDES_READ_MAX_CHARS && out.length > 0) {
      truncated = true
      break
    }
    used += size
    out.push({
      id: s.id,
      number: s.number,
      layout: s.layout,
      version: s.rev,
      slots,
      ...(s.hidden.length ? { hidden_slots: s.hidden } : {}),
    })
  }
  const level = deck.capacity?.level ?? 'ok'
  return ok({
    id: input.id,
    title: row.title,
    role: decision.role,
    version: deck.rev,
    count: Array.isArray(deck.slides) ? deck.slides.length : 0,
    slides: out,
    deleted: deck.deleted ?? 0,
    ...(truncated
      ? {
          truncated: true,
          truncated_note:
            'The deck is too large to read at once: "slides" stops early. Read one slide at a time with "slide".',
        }
      : {}),
    ...(out.some((s) => s.hidden_slots)
      ? {
          hidden_note:
            '"hidden_slots" are slots with content that the current layout does not show. Their content is kept and comes back when the layout shows them again.',
        }
      : {}),
    capacity: { level, structs: deck.capacity?.structs ?? 0, limit: deck.capacity?.limit ?? 0 },
    ...(level === 'near' || level === 'full' ? { capacity_note: CAPACITY_NOTES[level] } : {}),
    ...(deck.frozen ? { editing_paused: true } : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------------------------

export interface SlidesEditInput {
  id: string
  base_version: number
  ops: Record<string, unknown>[]
  idempotency_key?: string | undefined
}

async function roomMark(person: Person, operation: string, key: string, payload: unknown): Promise<IdemBinding> {
  const mark = await requestMarkOf(person.userId, await requestHashOf(person, operation, null), key)
  const hash = await sha256Hex(canonicalJson(payload))
  return { mark, hash }
}

export async function editSlidesContent(
  ctx: SlidesContext,
  person: Person,
  input: SlidesEditInput,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  if (input.ops.length === 0 || input.ops.length > SLIDES_EDIT_MAX_OPS) {
    return refuse(
      input.ops.length === 0 ? API_STATUS.unprocessable : API_STATUS.tooLarge,
      apiError(
        input.ops.length === 0 ? 'invalid' : 'too_large',
        `"ops" must have 1 to ${SLIDES_EDIT_MAX_OPS} operations. Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  const request = { base_version: input.base_version, ops: input.ops }
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `slides_edit ${input.id}`, input.idempotency_key, request)
  return written(await writeWithJudgment(ctx, person, input.id, request, idem))
}

export type SlidesRequestBody =
  | { base_version: number; ops: Record<string, unknown>[] }
  | { create: { slides: Record<string, unknown>[] } }

/**
 * 書く中身の、画像が指す添付の ID（小文字、重なりなし）。形の誤りのある要求は空（部屋が、理由をつけて断る）。欄の読み方は
 * 部屋と同じ `parseSlot`（文の欄の画像は、文に直されるので入らない）。
 */
export function requestImageRefs(request: SlidesRequestBody): string[] {
  const seen = new Set<string>()
  const walk = (nodes: readonly DocNode[]) => {
    for (const n of nodes) {
      if (n.type === 'image') {
        const ref = (n.attrs as { attachment?: unknown } | undefined)?.attachment
        if (typeof ref === 'string') seen.add(ref.toLowerCase())
      }
      if (n.content) walk(n.content)
    }
  }
  const readSlots = (slots: Partial<Record<SlotName, string>> | undefined) => {
    for (const [slot, md] of Object.entries(slots ?? {}) as [SlotName, string][]) {
      const p = parseSlot(slot, md)
      if (p.ok) walk(p.nodes)
    }
  }
  if ('create' in request) {
    const shape = readCreateSlides(request.create.slides)
    if (!('problems' in shape)) for (const s of shape.slides) readSlots(s.slots)
  } else {
    const shape = readSlidesOps(request.ops)
    if (!('problems' in shape)) {
      for (const op of shape.ops) {
        if (op.op === 'set_slot') readSlots({ [op.slot]: op.markdown })
        else if (op.op === 'add_slide') readSlots(op.slots)
      }
    }
  }
  return [...seen]
}

/** 画像の ID のうち、このデッキの下書きの添付に無いもの。 */
async function unknownImageRefs(ctx: SlidesContext, id: string, refs: readonly string[]): Promise<string[]> {
  const wanted = refs.filter((r) => ATTACHMENT_REF_RE.test(r))
  const bad = refs.filter((r) => !ATTACHMENT_REF_RE.test(r))
  if (wanted.length === 0) return bad
  const rows = await ctx.db
    .select({ ref: sql<string>`substr(${attachments.contentHash}, 1, 32)` })
    .from(attachments)
    .where(
      and(
        eq(attachments.artifactId, id),
        isNull(attachments.versionNo),
        sql`substr(${attachments.contentHash}, 1, 32) IN (SELECT "value" FROM json_each(${JSON.stringify(wanted)}))`,
      ),
    )
  const have = new Set(rows.map((r) => r.ref))
  return [...bad, ...wanted.filter((r) => !have.has(r))]
}

const ATTACHMENT_NOT_FOUND = (missing: readonly string[]): ToolOutcome =>
  refuse(API_STATUS.unprocessable, {
    ...apiError(
      'attachment_not_found',
      'An image slot points at an image that was not uploaded to this slide deck. Nothing was written.',
      'Upload the image to this slide deck first (upload_image with the deck ID), then ' +
        'point to the returned "id" as ![alt text](attachment:ID). IDs from other documents or decks do not work here.',
    ),
    attachments: missing.slice(0, 20),
  })

async function writeWithJudgment(
  ctx: SlidesContext,
  person: Person,
  id: string,
  request: SlidesRequestBody,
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
    if (row.kind !== 'slides') return NOT_SLIDES()
    if (attempt === 0) {
      const refs = requestImageRefs(request)
      if (refs.length) {
        const missing = await unknownImageRefs(ctx, id, refs)
        if (missing.length) return ATTACHMENT_NOT_FOUND(missing)
      }
    }
    if (asks) {
      if (person.via === 'session') return denied(decision as Exclude<AccessDecision, { ok: true }>)
      const asked = await askForSlidesEdit(ctx, person, id, row, request, idem)
      if (asked === 'retry') continue
      return asked
    }
    const answer = await editSlidesRoom(ctx.env, id, person, {
      ...request,
      ...(idem ? { idem } : {}),
      ...(person.via === 'session' ? {} : { expect_meta_rev: row.metaRev }),
    })
    if (answer.status === 409 && answer.body?.error === 'sharing_changed') continue
    return fromRoom(answer)
  }
  return SHARING_CHANGING()
}

/** 承認の画面に出す文字の数（前と後の合計）。 */
export function previewChars(rows: readonly SlideChangeRow[]): number {
  let n = 0
  for (const r of rows) for (const s of r.slots) n += (s.before?.length ?? 0) + (s.after?.length ?? 0)
  return n
}

async function askForSlidesEdit(
  ctx: SlidesContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { metaRev: number; orgId: string },
  request: SlidesRequestBody,
  idem: IdemBinding | null,
): Promise<ToolOutcome | 'retry'> {
  const preview = await editSlidesRoom(ctx.env, id, person, { ...request, ...(idem ? { idem } : {}), preview: true })
  const body = preview.body
  if (!(preview.status === 200 && body?.ok === true)) return fromRoom(preview)
  // 同じキーの1回目（承認の実行）がもう済んでいる: その結果を返す。
  if (body.preview !== true) return written(fromRoom(preview))
  const changes = (Array.isArray(body.changes) ? body.changes : []) as SlideChangeRow[]
  const summary = (body.summary ?? { added: 0, edited: 0, moved: 0, deleted: 0 }) as SlidesSummary
  const slideRevs = (body.slide_revs ?? {}) as Record<string, number>
  if (changes.length === 0) {
    return ok({ version: body.version, results: body.results, summary, unchanged: true })
  }
  if (changes.length > SLIDES_APPROVAL_MAX_ROWS)
    return PREVIEW_TOO_LARGE(`${changes.length} slides; up to ${SLIDES_APPROVAL_MAX_ROWS}`)
  const bound = Object.keys(slideRevs).length
  if (bound > SLIDES_APPROVAL_MAX_BOUND)
    return PREVIEW_TOO_LARGE(`${bound} slides and slots to check; up to ${SLIDES_APPROVAL_MAX_BOUND}`)
  const chars = previewChars(changes)
  if (chars > APPROVAL_PREVIEW_MAX_CHARS)
    return PREVIEW_TOO_LARGE(`${chars} characters; up to ${APPROVAL_PREVIEW_MAX_CHARS}`)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: { kind: 'slides.edit', request, idem, slideRevs, preview: changes, summary },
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
    message: SLIDES_APPROVAL_REQUIRED_MESSAGE,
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

export interface SlidesCreateInput {
  title?: string | undefined
  slides?: Record<string, unknown>[] | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  idempotency_key?: string | undefined
}

function fillFailed(outcome: Extract<ToolOutcome, { ok: false }>, made: { id: string; url: string }): ToolOutcome {
  return fail(outcome.status, {
    ...outcome.body,
    message: `The slide deck was created, but its slides were not written: ${outcome.body.message}`,
    fix:
      `Do not create it again. Read it with slides_read (id "${made.id}") and add the slides with slides_edit ` +
      `(add_slide), or send the same request with the same "idempotency_key". ${outcome.body.fix ?? ''}`,
    created: made,
  } as ApiErrorBody)
}

export async function createSlidesContent(
  ctx: SlidesContext,
  person: Person,
  input: SlidesCreateInput,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  const slides = input.slides ?? []
  let title: string
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  // 中身を先に確かめる（形・欄の決まり・上限。空のデッキだけが残らないように）。部屋も、置くときにもう1度確かめる。
  const shape = readCreateSlides(slides)
  const parsed = 'problems' in shape ? shape : parseCreate(shape.slides)
  if ('problems' in parsed) {
    const big = parsed.problems.some((p) => p.reason === 'too_many_slides' || p.reason === 'too_long')
    return refuse(big ? API_STATUS.tooLarge : API_STATUS.unprocessable, {
      ...apiError(
        big ? 'too_large' : 'invalid',
        'The slides do not apply. Nothing was created.',
        big
          ? `A deck holds up to ${MAX_SLIDES} slides and a slot up to ${MAX_SLOT_CHARS} characters. Create fewer slides, then add more with slides_edit.`
          : 'Fix the parts named in problems and send it again. "allowed" lists what a slot can hold.',
      ),
      problems: parsed.problems.slice(0, 50),
    })
  }
  // 新しいデッキには、まだ添付が無い（上げるにはデッキの ID が要る）。画像は、作った後に上げて slides_edit で入れる（TL-4a）。
  const createRefs = requestImageRefs({ create: { slides } })
  if (createRefs.length) {
    return refuse(API_STATUS.unprocessable, {
      ...apiError(
        'attachment_not_found',
        'A new slide deck has no uploaded images yet, so an image slot cannot point at one. Nothing was created.',
        'Create the deck without images, upload each image to the new deck (upload_image with the deck ID), ' +
          'then put it in with slides_edit (set_slot, slot "image").',
      ),
      attachments: createRefs.slice(0, 20),
    })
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
    { principals: [person], orgIds: [orgId] },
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

  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'slides' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    { operation: 'POST /api/slides', payload: { title, slides, orgId, folderId } },
    async (idem) => {
      const id = crypto.randomUUID()
      const answer = { id, url: artifactUrl(ctx.origin, 'slides', id), title }
      const guard = idem.guard()
      const results = await batchAll(ctx.db, [
        ...guard,
        insertArtifactStatement(ctx.db, {
          id,
          orgId,
          ownerId: person.userId,
          kind: 'slides',
          title,
          folderId,
          createdAt: now,
          updatedAt: now,
          createdBy: actorOf(person),
          limits: allowance.limits,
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
            detail: { kind: 'slides' },
            now,
          },
          artifacts,
          eq(artifacts.id, id),
        ),
        ...idem.commit(201, answer, { artifactId: id, action: 'artifact.read' }, true),
      ])
      if ((results[guard.length] as { id: string }[]).length === 0) {
        // 同時に作った分で、上限に当たった（TC-4）。
        const hit = await limitProblem(ctx.db, orgId, allowance.limits, { artifact: 'slides' })
        if (hit) return refuse(API_STATUS.forbidden, hit)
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

  const read = await readRoom(ctx.env, row.id, { userId: person.userId, kind: 'slides' })
  if (!read.ok) return fillFailed((read.status === 404 ? notFound() : ROOM_UNAVAILABLE()) as never, made)
  const base = { ...made, title: row.title, version: read.rev, ...(replayedRow ? { replayed: true } : {}) }
  if (slides.length === 0) return ok({ ...base, slides: [] })
  const create = { slides }
  const idem = key === undefined ? null : await roomMark(person, `slides_create ${row.id}`, key, { create })
  const answer = await writeWithJudgment(ctx, person, row.id, { create }, idem)
  if (!answer.ok) {
    // 同じキーの送り直しで、もう中身が入っていた（部屋の印が切れた後）: 作り直さずに、読んで続けてもらう。
    return fillFailed(answer, made)
  }
  const data = answer.data as Record<string, unknown>
  if (data.status === 'approval_required') {
    return ok({
      ...base,
      status: 'approval_required',
      message:
        "The slide deck was created, but it is shared through a public link, so its slides wait for the owner's " +
        `approval. Do not create it again. ${SLIDES_APPROVAL_REQUIRED_MESSAGE}`,
      approvalId: data.approvalId,
      approvalUrl: data.approvalUrl,
      expiresAt: data.expiresAt,
      approvalState: data.approvalState,
    })
  }
  const done = written(answer)
  const first = (data.results as { slides?: unknown }[] | undefined)?.[0]
  const ids = Array.isArray(first?.slides) ? (first.slides as string[]) : []
  return ok({
    ...base,
    version: data.version,
    slides: ids.map((sid, i) => ({ id: sid, number: i + 1 })),
    ...(replayedRow || data.replayed === true ? { replayed: true } : {}),
    note: done.ok ? (done.data as { note: string }).note : SLIDES_WRITTEN_NOTE,
    ...(Array.isArray(data.warnings) && data.warnings.length ? { warnings: data.warnings } : {}),
  })
}
