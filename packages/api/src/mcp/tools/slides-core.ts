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
// TQ-11: スライドごとに発表者ノート（`notes: { version, markdown }`。中身のあるときだけ）と、そこから始まる章の名前
// （`chapter`）。全体に章の一覧（`chapters: [{ title, first_slide, count }]`。1枚だけ読むときもデッキ全体の一覧）。
// M2: HTML のスライドにも、ノートと章が付く。
//
// HTML のスライド（TG-3。SPEC_slides_ext_v02 7章）: 読む答えは `layout: 'html'`・`html`（ソース。人の書いた文字なので、ほかの
// 中身と同じくデータの枠の中。9.2 の H12）・`title`。デッキに `theme`（既定と違うキーだけ）・`css`・`deck_version`。
// 書いた答えの知らせ（7.4）: 部屋が文字として読んだ結果（`warnings` の scripts_ignored・external_blocked・no_text・attachments）
// を、`notices` に移す。添付の ID は、このデッキの下書きの添付かを本体で引いて、無いものだけ `unknown_attachment` にする
// （スロットの画像と違い、断らない。描くときは灰色の箱になる）。
// M2（SPEC_slides_ext_v03 5.4）: HTML のスライド・テーマ・共通の CSS を書く依頼は、部屋の版が 4 に上がるまで
// `html_not_enabled` で断る（`slidesGate`。部屋に頼む前に、ここでも同じ関数で判じる）。
// TJ-6（SPEC_slides_ext_v03 7.1・7.6・7.7）: `html` のある1枚は `layout` を省ける（ここで `layout: 'html'` を補ってから、
// 確かめと部屋に渡す）。作る時は、門が開いていれば土台の CSS（`STARTER_CSS`）を `css` の頭へ写し込む（`starter: false` で
// やめる）。書いた直後の知らせに、html-lint（small_text・outside・too_much_text・duplicate_style）と no_notes を足す。
// 門が開いている間（M3〜M4）は、型と欄の形を使った書き込みの答えに `layout_deprecated` を並べる（受けて、今のとおり書く）。

import type { DocNode } from '@app/editor'
import {
  fitSlot,
  isHtmlLayout,
  type LayoutName,
  layoutToHtml,
  MAX_NOTES_CHARS,
  MAX_SLIDE_TEXT_CHARS,
  MIN_TEXT_PX,
  MAX_SLIDES,
  MAX_SLOT_CHARS,
  type SlideLayout,
  type SlotName,
  type TabSlot,
  STARTER_CSS,
  type Theme,
  withLayoutCss,
  writeSlotMarkdown,
} from '@app/slides'
import { API_STATUS, type ApiErrorBody, apiError, slideHtmlTitle } from '@app/shared'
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
import { defaultOrgIdIn, entryRecheck, insertArtifactStatement } from '../../routes/artifacts'
import { entryDecision } from '../../lib/projects'
import { checkLimits, limitProblem } from '../../lib/limits'
import type { PageHunk } from '../../page/ops/diff'
import {
  type DeckChange,
  htmlNotEnabled,
  layoutRemoved,
  parseCreate,
  type SlideChangeRow,
  type SlidesSummary,
  type SlotWarning,
} from '../../slides/ops/plan'
import {
  htmlNotEnabledProblems,
  layoutRemovedProblems,
  parseSlot,
  readCreate,
  readCreateSlides,
  readSlidesOps,
  SLIDES_EDIT_MAX_OPS,
} from '../../slides/ops/request'
import { editSlidesRoom } from '../../slides/ops/room-edit'
import { workerHtmlEnabled, workerHtmlOnly } from '../../slides/gate'
import type { Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok, deniedEntry } from '../tool'
import { type DocContext, JUDGE_ATTEMPTS, SHARING_CHANGING, needsContentApproval } from './doc-core'
import { HTML_SLIDES_OPEN } from './slides-schema'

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

/** 承認の行に置く依頼と下見の大きさ（UTF-8）。D1 の1行の上限（約 2 MB）より小さく（TG-3 レビュー4）。 */
export const SLIDES_APPROVAL_MAX_BYTES = 1_500_000

export const SLIDES_APPROVAL_REQUIRED_MESSAGE =
  'This slide deck is shared through a public link, so the owner has to approve this change first. Nothing was ' +
  'written yet. Give "approvalUrl" to the person and ask them to open it and decide. The owner sees, for each slide, ' +
  'which slots change and from what to what, and the differences in HTML slide sources, the theme and the shared ' +
  'CSS. After they approve, the change is made unless a slide or slot you ' +
  'named, a slide you place after, the theme or shared CSS (when you change either), or the sharing changed in between (then read the deck again and send a new ' +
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

/** 書いた答えの `warnings` の説明（種類ごと）。 */
const WARNING_TEXT: Record<string, string> = {
  overflow:
    'Some slots look too full for the slide even at the smallest text size ("overflow"): shorten them or split the slide.',
  chart_unreadable:
    'A ```chart block was written but cannot be drawn ("chart_unreadable", see "reason"): the slide shows its text instead. Fix it with set_slot (see get_guide "slides").',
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

/** 知らせ（7.4）の説明の文。 */
const NOTICE_TEXT = {
  scripts_ignored:
    'Scripts (<script>, on… attributes, javascript: links) do not run on a slide; they are removed when it is drawn.',
  external_blocked:
    'Things loaded from outside (http(s) images, @import, outside fonts, <link>, <iframe>, <video> and the like) are not shown. Upload images with upload_image and write attachment:ID.',
  unknown_attachment:
    'Some attachment:ID references are not images uploaded to this slide deck; they show as a grey box. Upload them with upload_image (this deck id).',
  no_text:
    'A slide has no text, so it has no title (the list, screen readers and .pptx use the first heading or text).',
  small_text: `Some text is smaller than ${MIN_TEXT_PX}px ("samples"); it is hard to read when presented. Use ${MIN_TEXT_PX}px or more (body 24px or more).`,
  outside:
    'An inline left, top, width or height crosses the edge of the 1280 × 720 slide ("samples"); the part outside is cut.',
  too_much_text: `A slide has more than ${MAX_SLIDE_TEXT_CHARS} characters of text ("chars"). Keep one point per slide: shorten it or split it.`,
  duplicate_style: 'An opening tag has two style attributes; only the first one counts. Merge them into one.',
  no_notes: 'An HTML slide has no speaker notes. Add them (notes, or set_notes).',
  layout_deprecated:
    'Layout slides (layout + slots, set_slot, set_layout) still work but will be removed. Write new slides as HTML ({"html": "<div class=\\"slide\\">…</div>"}; see get_guide "slides").',
} as const

export type SlidesNotice =
  | { slide?: string; css?: true; notice: 'scripts_ignored'; count: number }
  | { slide?: string; css?: true; notice: 'external_blocked'; count: number; urls: string[] }
  | { slide?: string; css?: true; notice: 'unknown_attachment'; attachments: string[] }
  | { slide?: string; css?: true; notice: 'no_text' }
  | { slide?: string; css?: true; notice: 'small_text'; count: number; samples: string[] }
  | { slide?: string; css?: true; notice: 'outside'; count: number; samples: string[] }
  | { slide?: string; css?: true; notice: 'too_much_text'; chars: number; max: number }
  | { slide?: string; css?: true; notice: 'duplicate_style'; count: number }
  | { slide?: string; css?: true; notice: 'no_notes' }
  /** 型と欄の形を使った（M3〜M4。7.7）。`count` は、その形の枚・操作の数。 */
  | { notice: 'layout_deprecated'; count: number }

const whereOf = (w: { slide?: string; css?: true }) => ({
  ...(w.slide !== undefined ? { slide: w.slide } : {}),
  ...(w.css ? { css: true as const } : {}),
})

/**
 * 部屋の `warnings` を、はみ出し（`warnings`）と知らせ（`notices`）に分ける。添付の ID は、このデッキの下書きの添付に
 * 無いものだけを `unknown_attachment` にする。
 */
async function splitWarnings(
  ctx: SlidesContext,
  id: string,
  raw: unknown,
): Promise<{ warnings: SlotWarning[]; notices: SlidesNotice[] }> {
  const list = (Array.isArray(raw) ? raw : []) as SlotWarning[]
  const warnings: SlotWarning[] = []
  const notices: SlidesNotice[] = []
  const wanted = new Set<string>()
  for (const w of list) if (w.warning === 'attachments') for (const x of w.ids) wanted.add(x.toLowerCase())
  const missing = wanted.size ? new Set(await unknownImageRefs(ctx, id, [...wanted])) : new Set<string>()
  for (const w of list) {
    switch (w.warning) {
      // 型のスライドの欄の知らせ（はみ出しと TQ-11 の描けないグラフ）は `warnings` のまま（M2。合わせで落ちないように）。
      case 'overflow':
      case 'chart_unreadable':
        warnings.push(w)
        break
      case 'scripts_ignored':
        notices.push({ ...whereOf(w), notice: 'scripts_ignored', count: w.count })
        break
      case 'external_blocked':
        notices.push({ ...whereOf(w), notice: 'external_blocked', count: w.count, urls: w.urls.slice(0, 5) })
        break
      case 'no_text':
        notices.push({ ...whereOf(w), notice: 'no_text' })
        break
      case 'small_text':
      case 'outside':
        notices.push({ ...whereOf(w), notice: w.warning, count: w.count, samples: w.samples.slice(0, 5) })
        break
      case 'too_much_text':
        notices.push({ ...whereOf(w), notice: 'too_much_text', chars: w.chars, max: w.max })
        break
      case 'duplicate_style':
        notices.push({ ...whereOf(w), notice: 'duplicate_style', count: w.count })
        break
      case 'no_notes':
        notices.push({ ...whereOf(w), notice: 'no_notes' })
        break
      case 'attachments': {
        const bad = w.ids.filter((x) => missing.has(x.toLowerCase()))
        if (bad.length) notices.push({ ...whereOf(w), notice: 'unknown_attachment', attachments: bad.slice(0, 20) })
        break
      }
      default: {
        // 新しい種類を足したら、ここで型が落ちる（K26 のような取りこぼしを防ぐ）。
        const never: never = w
        void never
      }
    }
  }
  return { warnings, notices }
}

/** 書いた答え（成功）に、確かめの文と、黙って変えたことの文と、知らせ（7.4）を添える。 */
async function written(
  ctx: SlidesContext,
  id: string,
  outcome: ToolOutcome,
  extra: readonly SlidesNotice[] = [],
): Promise<ToolOutcome> {
  if (!outcome.ok) return outcome
  const data = outcome.data as Record<string, unknown>
  // TJ-11: 承認待ちの答えにも、型と欄の形の知らせ（`layout_deprecated`）を並べる（書いた後の知らせは、承認の後に出る）。
  if (data.status === 'approval_required') return extra.length ? ok({ ...data, ...noticeFields([...extra]) }) : outcome
  const results = Array.isArray(data.results) ? (data.results as Record<string, unknown>[]) : []
  const notes = new Set<string>()
  for (const r of results) {
    for (const n of (r.notes as { notes?: string[] }[] | undefined) ?? []) for (const x of n.notes ?? []) notes.add(x)
  }
  const { warnings: _raw, notices: _prev, notices_note: _pn, warnings_note: _wn, ...rest } = data
  const split = await splitWarnings(ctx, id, data.warnings)
  // 2回通しても同じ（承認の済んだ答えを、編集の道でもう1度通す）。
  const had = (Array.isArray(data.notices) ? data.notices : []) as SlidesNotice[]
  const notices = [...had, ...split.notices, ...extra.filter((x) => !had.some((h) => h.notice === x.notice))]
  return ok({
    ...rest,
    note: [SLIDES_WRITTEN_NOTE, ...[...notes].map((n) => NOTE_TEXT[n] ?? n)].join(' '),
    ...(split.warnings.length ? { warnings: split.warnings, warnings_note: warningsNote(split.warnings) } : {}),
    ...noticeFields(notices),
  })
}

/** 答えの `notices`・`notices_note`（無ければ空）。 */
function noticeFields(notices: SlidesNotice[]): { notices?: SlidesNotice[]; notices_note?: string } {
  if (!notices.length) return {}
  const kinds = [...new Set(notices.map((n) => n.notice))]
  return {
    notices,
    notices_note: `${kinds.map((k) => NOTICE_TEXT[k]).join(' ')}${kinds.some((k) => k !== 'layout_deprecated') ? ' Whether an HTML slide fits 1280 × 720 is not checked (the server does not draw it): what goes past the edge is cut.' : ''}`,
  }
}

function warningsNote(warnings: unknown[]): string {
  const kinds = new Set<string>()
  for (const w of warnings) {
    const k = (w as { warning?: unknown } | null)?.warning
    if (typeof k === 'string') kinds.add(k)
  }
  return [...kinds].map((k) => WARNING_TEXT[k] ?? k).join(' ')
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
  layout: SlideLayout
  rev: number
  slots: RoomSlot[]
  hidden: SlotName[]
  /** 発表者ノート（TQ-10 の部屋の読む口）。 */
  notes?: { rev: number; nodes: DocNode[] }
  /** このスライドから始まる章の名前。 */
  chapter?: string | null
  /** HTML のスライドだけ（TG-2 の読む口）。 */
  html?: string
  title?: string
}
interface SlidesRoomRead {
  ok: true
  rev: number
  frozen: boolean
  slides: RoomSlide[]
  deleted: number
  theme?: Partial<Theme>
  css?: string
  deckRev?: number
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
  // 章の一覧は、デッキ全体から（1枚だけ読むときも）。最初の章の印より前のスライドは、どの章にも入らない。
  const all = Array.isArray(deck.slides) ? deck.slides : []
  const chapters: { title: string; first_slide: string; count: number }[] = []
  for (const s of all) {
    if (typeof s.chapter === 'string') chapters.push({ title: s.chapter, first_slide: s.id, count: 0 })
    const last = chapters[chapters.length - 1]
    if (last) last.count++
  }
  const css = typeof deck.css === 'string' ? deck.css : ''
  let used = css.length
  let truncated = false
  const out: Record<string, unknown>[] = []
  // TJ-11（7.7）: 版 5 では HTML の枚だけを返す。部屋が開いた時に移し替えるので、型の枚が残るのは移し替えられなかった
  // デッキだけ（部屋は読むだけ）。その枚は、メモリーで HTML に組んで見せる（保存しない。`slots` などは返さない）。
  const htmlOnly = workerHtmlOnly()
  let unconverted = false
  for (const s of slides) {
    if (htmlOnly && !isHtmlLayout(s.layout)) {
      const shown: Partial<Record<SlotName, DocNode[]>> = {}
      for (const slot of s.slots) shown[slot.name] = slot.nodes
      const html = layoutToHtml({ layout: s.layout as LayoutName, slots: shown })
      unconverted = true
      s.html = html
      s.title = slideHtmlTitle(html)
      s.layout = 'html' as SlideLayout
    }
    if (isHtmlLayout(s.layout)) {
      // HTML のスライド: ソースと題（5.4）。ソースは人の書いた文字（答え全体がデータの枠に入る。9.2 の H12）。
      // M2: HTML のスライドにも発表者ノートと章が付く（TQ-11 と同じ形）。
      const html = typeof s.html === 'string' ? s.html : ''
      const htmlNotes = s.notes && Array.isArray(s.notes.nodes) ? writeSlotMarkdown(s.notes.nodes) : ''
      if (used + html.length + htmlNotes.length > SLIDES_READ_MAX_CHARS && out.length > 0) {
        truncated = true
        break
      }
      used += html.length + htmlNotes.length
      out.push({
        id: s.id,
        number: s.number,
        layout: s.layout,
        version: s.rev,
        ...(typeof s.chapter === 'string' ? { chapter: s.chapter } : {}),
        title: s.title ?? '',
        html,
        ...(htmlNotes !== '' ? { notes: { version: s.notes?.rev ?? 0, markdown: htmlNotes } } : {}),
      })
      continue
    }
    const layout = s.layout as LayoutName
    const slots = s.slots.map((slot) => {
      const markdown = writeSlotMarkdown(slot.nodes)
      const fit = fitSlot(layout, slot.name, slot.nodes)
      return {
        name: slot.name,
        version: slot.rev,
        markdown,
        ...(fit?.overflow ? { overflow: true } : {}),
      }
    })
    const notesMd = s.notes && Array.isArray(s.notes.nodes) ? writeSlotMarkdown(s.notes.nodes) : ''
    const size = slots.reduce((n, x) => n + x.markdown.length, 0) + notesMd.length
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
      ...(typeof s.chapter === 'string' ? { chapter: s.chapter } : {}),
      slots,
      ...(s.hidden.length ? { hidden_slots: s.hidden } : {}),
      ...(notesMd !== '' ? { notes: { version: s.notes?.rev ?? 0, markdown: notesMd } } : {}),
    })
  }
  const level = deck.capacity?.level ?? 'ok'
  return ok({
    id: input.id,
    title: row.title,
    role: decision.role,
    version: deck.rev,
    count: all.length,
    ...(chapters.length ? { chapters } : {}),
    slides: out,
    deleted: deck.deleted ?? 0,
    // デッキ（TG-3）: テーマは既定と違うキーだけ（空なら既定）。共通の CSS は HTML のスライドだけに効く。
    theme: deck.theme ?? {},
    // メモリーで組んだ枚の見た目には、移し替えと同じ型の CSS（`LAYOUT_CSS`）が要る（保存はしない）。
    css: unconverted ? withLayoutCss(css) : css,
    deck_version: deck.deckRev ?? 0,
    ...(truncated
      ? {
          truncated: true,
          truncated_note:
            'The deck is too large to read at once: "slides" stops early. Read one slide at a time with "slide".',
        }
      : {}),
    ...(unconverted
      ? {
          unconverted_note:
            'This deck could not be moved to HTML slides yet, so it cannot be changed now. The HTML shown is read from the old slides and is not saved.',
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
  const gone = layoutRemovedOutcome({ ops: input.ops })
  if (gone) return gone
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
  const request = {
    base_version: input.base_version,
    ops: workerHtmlEnabled() ? input.ops.map(withHtmlLayout) : input.ops,
  }
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `slides_edit ${input.id}`, input.idempotency_key, request)
  return written(
    ctx,
    input.id,
    await writeWithJudgment(ctx, person, input.id, request, idem),
    deprecatedNotices(request),
  )
}

/**
 * `html` があって `layout` の無い1枚・`add_slide` に、`layout: 'html'` を補う（7.1。`layout` を省いた形を正とする）。
 * ほかはそのまま（`layout` も `html` も無い形は、request.ts が直し方つきで断る）。
 */
export function withHtmlLayout(x: Record<string, unknown>): Record<string, unknown> {
  if (x.layout !== undefined || x.html === undefined) return x
  if ('op' in x && x.op !== 'add_slide') return x
  return { ...x, layout: 'html' }
}

/**
 * 版 5（M4 の後）の、型と欄の形の断り（TJ-11。SPEC_slides_ext_v03 7.7）。生の依頼を見る（MCP の型の確かめより先にも
 * 呼ばれる: tool.ts の `screen`）。断らない時は null。
 */
export function layoutRemovedOutcome(raw: { ops?: unknown; slides?: unknown }): ToolOutcome | null {
  const gone = layoutRemovedProblems(raw, workerHtmlOnly())
  if (!gone.length) return null
  const no = layoutRemoved(gone)
  return refuse(no.status, { ...apiError(no.error, no.message, no.fix), problems: no.problems })
}

/** 型と欄の形を使った数（7.7。作る枚の型、`add_slide` の型、`set_slot`、`set_layout`）。 */
export function layoutFormCount(request: SlidesRequestBody): number {
  const isLayout = (layout: unknown) => typeof layout === 'string' && !isHtmlLayout(layout as SlideLayout)
  if ('create' in request) return request.create.slides.filter((s) => isLayout(s.layout)).length
  return request.ops.filter(
    (o) => o.op === 'set_slot' || o.op === 'set_layout' || (o.op === 'add_slide' && isLayout(o.layout)),
  ).length
}

/** M3〜M4（門が開いている間）だけ、型と欄の形を使った書き込みに `layout_deprecated` を付ける。 */
function deprecatedNotices(request: SlidesRequestBody): SlidesNotice[] {
  if (!workerHtmlEnabled()) return []
  const count = layoutFormCount(request)
  return count > 0 ? [{ notice: 'layout_deprecated', count }] : []
}

export type SlidesRequestBody =
  | { base_version: number; ops: Record<string, unknown>[] }
  | { create: { slides: Record<string, unknown>[]; theme?: Record<string, unknown>; css?: string } }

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
  const readSlots = (slots: Partial<Record<TabSlot, string>> | undefined) => {
    for (const [slot, md] of Object.entries(slots ?? {}) as [TabSlot, string][]) {
      const p = parseSlot(slot, md)
      if (p.ok) walk(p.nodes)
    }
  }
  if ('create' in request) {
    const shape = readCreateSlides(request.create.slides)
    if (!('problems' in shape)) for (const s of shape.slides) if (s.layout !== 'html') readSlots(s.slots)
  } else {
    const shape = readSlidesOps(request.ops, true)
    if (!('problems' in shape)) {
      for (const op of shape.ops) {
        if (op.op === 'set_slot') readSlots({ [op.slot]: op.markdown })
        else if (op.op === 'add_slide' && op.layout !== 'html') readSlots(op.slots)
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
  // M2: HTML のスライド・テーマ・共通の CSS は、版 4 になるまで部屋に頼まずに断る（部屋も同じ関数で断る。承認も作らない）。
  const gate = htmlNotEnabledProblems('create' in request ? request.create : { ops: request.ops }, workerHtmlEnabled())
  if (gate.length) {
    const no = htmlNotEnabled(gate)
    return refuse(no.status, { ...apiError(no.error, no.message, no.fix), problems: no.problems })
  }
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

const hunkChars = (hunks: readonly PageHunk[] | undefined) =>
  (hunks ?? []).reduce(
    (n, h) => n + h.context_before.length + h.removed.length + h.added.length + h.context_after.length,
    0,
  )

/** 承認の画面に出す文字の数（前と後の合計。ソース・共通の CSS は違う所と添えた文字。テーマはキーごとの前と後）。 */
export function previewChars(rows: readonly SlideChangeRow[], deck?: DeckChange | null): number {
  let n = 0
  for (const r of rows) {
    for (const s of r.slots) n += (s.before?.length ?? 0) + (s.after?.length ?? 0)
    n += (r.chapter?.before?.length ?? 0) + (r.chapter?.after?.length ?? 0)
    n += hunkChars(r.html)
  }
  if (deck) {
    for (const t of deck.theme ?? []) n += (t.before?.length ?? 0) + (t.after?.length ?? 0)
    n += hunkChars(deck.css)
  }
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
  if (body.preview !== true) return written(ctx, id, fromRoom(preview))
  const changes = (Array.isArray(body.changes) ? body.changes : []) as SlideChangeRow[]
  const summary = (body.summary ?? { added: 0, edited: 0, moved: 0, deleted: 0 }) as SlidesSummary
  const slideRevs = (body.slide_revs ?? {}) as Record<string, number>
  const deck = (body.deck ?? null) as DeckChange | null
  if (changes.length === 0 && deck === null) {
    return ok({ version: body.version, results: body.results, summary, unchanged: true })
  }
  if (changes.length > SLIDES_APPROVAL_MAX_ROWS)
    return PREVIEW_TOO_LARGE(`${changes.length} slides; up to ${SLIDES_APPROVAL_MAX_ROWS}`)
  const bound = Object.keys(slideRevs).length
  if (bound > SLIDES_APPROVAL_MAX_BOUND)
    return PREVIEW_TOO_LARGE(`${bound} slides and slots to check; up to ${SLIDES_APPROVAL_MAX_BOUND}`)
  const chars = previewChars(changes, deck)
  if (chars > APPROVAL_PREVIEW_MAX_CHARS)
    return PREVIEW_TOO_LARGE(`${chars} characters; up to ${APPROVAL_PREVIEW_MAX_CHARS}`)
  // 承認の行には依頼の全文も入る。D1 の1行（約 2 MB）に収める（TG-3 レビュー4。HTML のスライドを丸ごと書く依頼で大きくなる）。
  const stored =
    new TextEncoder().encode(JSON.stringify(request)).byteLength +
    new TextEncoder().encode(JSON.stringify({ changes, deck })).byteLength
  if (stored > SLIDES_APPROVAL_MAX_BYTES)
    return PREVIEW_TOO_LARGE(`${stored} bytes to keep for the approval; up to ${SLIDES_APPROVAL_MAX_BYTES}`)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: { kind: 'slides.edit', request, idem, slideRevs, preview: changes, summary, ...(deck ? { deck } : {}) },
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
  /** デッキのテーマ（5.3 の形。TG-3）。 */
  theme?: Record<string, unknown> | undefined
  /** 共通の CSS（TG-3）。 */
  css?: string | undefined
  /**
   * 土台の CSS（`STARTER_CSS`）を `css` の頭へ写し込むか（TJ-6。7.1）。MCP の `slides_create` は既定 true を渡す。
   * 省けば写さない（HTTP の口・画面の「新しいデッキ」は今のまま）。門が閉じている間は、何もしない。
   */
  starter?: boolean | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  idempotency_key?: string | undefined
}

/** 土台の CSS を頭に写し込んだ `css`（写さない時は、渡されたまま）。 */
export function starterCss(css: string | undefined, starter: boolean): string | undefined {
  if (!starter) return css
  return css ? `${STARTER_CSS}\n${css}` : STARTER_CSS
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
  // 版 5: 型の枚は、デッキの行を作る前に断る（書き込み 0）。
  const gone = layoutRemovedOutcome({ slides: input.slides })
  if (gone) return gone
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  const slides = workerHtmlEnabled() ? (input.slides ?? []).map(withHtmlLayout) : (input.slides ?? [])
  let title: string
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  const css = starterCss(input.css, input.starter === true && workerHtmlEnabled())
  const deckParts = {
    ...(input.theme !== undefined ? { theme: input.theme } : {}),
    ...(css !== undefined ? { css } : {}),
  }
  // 中身を先に確かめる（形・欄の決まり・テーマ・上限。空のデッキだけが残らないように）。部屋も、置くときにもう1度確かめる。
  const shape = readCreate({ slides, ...deckParts }, workerHtmlEnabled())
  const parsed = 'problems' in shape ? shape : parseCreate(shape.slides)
  if ('problems' in parsed && parsed.problems.some((p) => p.reason === 'html_not_enabled')) {
    const no = htmlNotEnabled(parsed.problems)
    return refuse(no.status, { ...apiError(no.error, no.message, no.fix), problems: no.problems })
  }
  if ('problems' in parsed) {
    const big = parsed.problems.some((p) => p.reason === 'too_many_slides' || p.reason === 'too_long')
    const contrast = parsed.problems.filter((p) => p.reason === 'theme_contrast')
    return refuse(big ? API_STATUS.tooLarge : API_STATUS.unprocessable, {
      ...apiError(
        big ? 'too_large' : 'invalid',
        contrast.length
          ? `A theme color pair does not have enough contrast. Nothing was created. ${contrast.map((p) => p.detail).join('; ')}`
          : 'The slides do not apply. Nothing was created.',
        big
          ? `A deck holds up to ${MAX_SLIDES} slides, a slot up to ${MAX_SLOT_CHARS} characters, speaker notes up to ${MAX_NOTES_CHARS} characters${HTML_SLIDES_OPEN ? ' and an HTML slide up to 256 KiB' : ''}. Create fewer or smaller slides, then add more with slides_edit.`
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

  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'slides' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    { operation: 'POST /api/slides', payload: { title, slides, orgId, folderId, ...deckParts } },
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

  const read = await readRoom(ctx.env, row.id, { userId: person.userId, kind: 'slides' })
  if (!read.ok) return fillFailed((read.status === 404 ? notFound() : ROOM_UNAVAILABLE()) as never, made)
  const base = { ...made, title: row.title, version: read.rev, ...(replayedRow ? { replayed: true } : {}) }
  if (slides.length === 0 && input.theme === undefined && !css) return ok({ ...base, slides: [] })
  const create = { slides, ...deckParts }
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
      ...noticeFields(deprecatedNotices({ create })),
    })
  }
  const done = await written(ctx, row.id, answer, deprecatedNotices({ create }))
  const told = (done.ok ? done.data : {}) as Record<string, unknown>
  const first = (data.results as { slides?: unknown }[] | undefined)?.[0]
  const ids = Array.isArray(first?.slides) ? (first.slides as string[]) : []
  return ok({
    ...base,
    version: data.version,
    slides: ids.map((sid, i) => ({ id: sid, number: i + 1 })),
    ...(replayedRow || data.replayed === true ? { replayed: true } : {}),
    note: typeof told.note === 'string' ? told.note : SLIDES_WRITTEN_NOTE,
    ...(Array.isArray(told.warnings) ? { warnings: told.warnings, warnings_note: told.warnings_note } : {}),
    ...(Array.isArray(told.notices) ? { notices: told.notices, notices_note: told.notices_note } : {}),
  })
}
