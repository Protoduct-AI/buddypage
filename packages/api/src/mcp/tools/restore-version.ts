// `restore_version`（SPEC v04 7.1・7.4、v05 T2a-13）: 前の版に戻す（戻した中身を、新しい版として足す）。
// 公開リンクで共有中の文書では、オーナーの承認つき（承認の画面に、違うブロックの前と後を出す）。
//
// 中身は `restoreVersion`（HTTP の復元の経路 routes/versions.ts も、エージェント・API キーのときに使う。決まりを2つに
// 書かない）:
//   1. 判定（`version.restore`。券の範囲 `artifacts:write`、役割は編集以上）と、戻す版があるかと、`meta_rev` を1回で読む。
//   2. 公開共有中（`public_content_change`）なら、承認を頼む: 今の中身（部屋の読む口）と戻す版（R2）を読み、違う
//      ブロックの前と後を作り（長いときは、はじめの部分だけ）、保存する。結びつけるのは戻す先の版と `meta_rev` だけ
//      （文書の改訂番号には結びつけない。承認の後に人が書いた分は、部屋が戻す前に版として写す。仕様設計の決め）。
//   3. そうでなければ、部屋に復元を頼む。エージェントは、判定の時の `meta_rev` を添え、部屋が当てる直前に D1 から
//      聞き直す（違えば、判定からやり直す。最大3回）。

import { API_STATUS, apiError } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { type AccessDecision, authorizeWith } from '../../authz'
import { actorOf } from '../../db/actor'
import { sha256Hex } from '../../db/hash'
import { approvals as approvalsTable, artifacts, versions as versionsTable } from '../../db/schema'
import { previewOf, truncatePreview } from '../../doc/ops/preview'
import { withVersionDoc } from '../../doc/read/form'
import { readRoom } from '../../doc/read/room'
import { readDocContent } from '../../doc/read/tabs'
import { IDEMPOTENCY_REPLAY_HEADER, idempotentCore } from '../../lib/idempotency'
import { batchAll } from '../../lib/d1'
import { sha256HexOfBytes } from '../../lib/storage'
import { type SnapshotResult, requestSnapshot } from '../../room/snapshot'
import { APPROVAL_PREVIEW_MAX_CHARS, requestContentApproval } from '../../routes/approvals'
import type { Bindings, Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, defineTool, denied, fail, isWriteFrozen, notFound, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { APPROVAL_REQUIRED_MESSAGE, JUDGE_ATTEMPTS, SHARING_CHANGING, needsContentApproval } from './doc-core'

/** 承認の画面に保存する、復元の前と後の文字の上限（超えたら、はじめの部分だけ）。 */
export const RESTORE_PREVIEW_MAX_CHARS = APPROVAL_PREVIEW_MAX_CHARS
const RESTORABLE_FORMAT = /^yjs-update-v1(;|$)/

export interface RestoreDeps {
  requestSnapshot: typeof requestSnapshot
  bucket: (env: Bindings) => Pick<R2Bucket, 'get'>
}

export const RESTORE_DEPS: RestoreDeps = { requestSnapshot, bucket: (env) => env.FILES }

export interface RestoreContext {
  db: import('drizzle-orm/d1').DrizzleD1Database
  env: Bindings
  origin: string
  now(): number
}

/** 復元の結果。`done` は部屋が戻した（版の番号）、`asked` は承認を頼んだ（答えの中身）、`failed` は断り。 */
export type RestoreOutcome =
  /** `before`: 戻す直前の中身を写した版の番号（TC-8。分からなければ null）。 */
  | { kind: 'done'; versionNo: number; before: number | null }
  | { kind: 'asked'; data: Record<string, unknown> }
  | { kind: 'failed'; outcome: ToolOutcome }

/** 部屋が断った・届かなかったときの答え（routes/versions.ts の `snapshotFailed` と同じ言葉）。 */
export function snapshotFailure(result: Extract<SnapshotResult, { ok: false }>): ToolOutcome {
  switch (result.detail) {
    case 'version_not_found':
    case 'artifact_gone':
      return notFound()
    case 'apply_too-large':
    case 'apply_too-many-parts':
      return fail(
        API_STATUS.tooLarge,
        apiError(
          'version_too_large',
          'Restoring this version would make the document too large.',
          'Split the document first.',
        ),
      )
    case 'apply_content':
    case 'apply_malformed':
    case 'version_format':
    case 'version_unreadable':
      return fail(
        API_STATUS.unprocessable,
        apiError(
          'version_not_restorable',
          'This version cannot be restored into the current document.',
          'Pick another version, or copy what you need by hand.',
        ),
      )
    case 'apply_frozen':
      return fail(
        API_STATUS.unavailable,
        apiError(
          'room_frozen',
          'Editing is stopped for this document.',
          'Ask an administrator to check it, then try again.',
        ),
      )
  }
  return fail(
    API_STATUS.unavailable,
    apiError('version_unavailable', 'We could not save the version right now.', 'Try again in a moment.'),
  )
}

/** ボードの版の復元は、エージェントからはまだできない（SPEC v06 R2）。 */
export const BOARD_RESTORE_REFUSED = () =>
  fail(
    API_STATUS.unprocessable,
    apiError(
      'board_restore_unavailable',
      'Restoring an earlier version of a board is not available to agents yet. Nothing was changed.',
      'Ask a person to restore it in the app (version history), or change the board with board_edit.',
    ),
  )

/**
 * 公開共有中のスライドの版の復元は、エージェントからはまだできない（SPEC v07 3章「スライドとシートは、最初は断る」。
 * 承認の下見を作るまで。TL-6a の B2。ボードの `board_restore_unavailable` と同じ形）。公開リンクの無いデッキは戻せる。
 */
export const SLIDES_RESTORE_REFUSED = () =>
  fail(
    API_STATUS.unprocessable,
    apiError(
      'slides_restore_unavailable',
      'Restoring an earlier version of a slide deck that is shared through a public link is not available to agents yet. Nothing was changed.',
      'Ask a person to restore it in the app (version history), or change the deck with slides_edit.',
    ),
  )

/**
 * 公開共有中のシートの版の復元も、エージェントからはまだできない（SPEC v07 3章。スライドと同じ形。TS-3）。公開リンクの無い
 * シートは戻せる。
 */
export const SHEET_RESTORE_REFUSED = () =>
  fail(
    API_STATUS.unprocessable,
    apiError(
      'sheet_restore_unavailable',
      'Restoring an earlier version of a sheet that is shared through a public link is not available to agents yet. Nothing was changed.',
      'Ask a person to restore it in the app (version history), or change the sheet with sheet_edit.',
    ),
  )

/**
 * 判定 → 戻す（または承認を頼む）。`mark` は部屋に渡す冪等の印（D1 の冪等キーの部品の `idem.mark`。無ければ null）。
 * 人（セッション）は承認が要らないので、照らし直さない。
 */
export async function restoreVersion(
  ctx: RestoreContext,
  person: Person,
  input: { id: string; version: number },
  mark: string | null,
  deps: RestoreDeps = RESTORE_DEPS,
): Promise<RestoreOutcome> {
  const { id, version } = input
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    const { decision, extras } = await authorizeWith(
      ctx.db,
      person,
      id,
      'version.restore',
      ctx.now(),
      ctx.db
        .select({
          versionNo: versionsTable.versionNo,
          storageKey: versionsTable.storageKey,
          contentHash: versionsTable.contentHash,
          contentFormat: versionsTable.contentFormat,
        })
        .from(versionsTable)
        .where(and(eq(versionsTable.artifactId, id), eq(versionsTable.versionNo, version)))
        .limit(1),
      ctx.db
        .select({ kind: artifacts.kind, metaRev: artifacts.metaRev, orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, id))
        .limit(1),
    )
    const asks = needsContentApproval(decision)
    if ((!decision.ok && !asks) || (asks && person.via === 'session')) {
      return { kind: 'failed', outcome: denied(decision as Exclude<AccessDecision, { ok: true }>) }
    }
    const target = extras[0][0]
    const row = extras[1][0]
    // ボードの版の復元は、エージェント（MCP・API キー）からは、公開共有の有無に関わらず断る（SPEC v06 R2。承認の下見を
    // 作るまで。段3b）。人（セッション）が画面から戻すのは、今までどおり（T3a-2）。版の有無より先に断る（部屋は変えない）。
    if (row && row.kind === 'board' && person.via !== 'session')
      return { kind: 'failed', outcome: BOARD_RESTORE_REFUSED() }
    // 公開共有中のデッキ（承認が要る形）も、版の有無より先に断る（ボードと同じ順。TL-6a のレビュー (5)）。
    if (row && row.kind === 'slides' && asks && person.via !== 'session')
      return { kind: 'failed', outcome: SLIDES_RESTORE_REFUSED() }
    if (row && row.kind === 'sheet' && asks && person.via !== 'session')
      return { kind: 'failed', outcome: SHEET_RESTORE_REFUSED() }
    if (!target || !row) return { kind: 'failed', outcome: notFound() }
    if (asks && person.via !== 'session') {
      const asked = await askForRestore(ctx, person, id, row, target, mark, deps)
      if (asked === 'retry') continue
      return asked
    }
    const result = await deps.requestSnapshot(ctx.env, id, {
      trigger: 'restore',
      actor: actorOf(person),
      restoredFrom: version,
      ...(mark === null ? {} : { mark }),
      ...(person.via === 'session' ? {} : { expect: { metaRev: row.metaRev } }),
    })
    if (!result.ok && result.reason === 'conflict') continue
    if (!result.ok) return { kind: 'failed', outcome: snapshotFailure(result) }
    if (!('versionNo' in result))
      return { kind: 'failed', outcome: snapshotFailure({ ok: false, reason: 'storage_failed' }) }
    const before =
      typeof result.before === 'number' &&
      Number.isSafeInteger(result.before) &&
      result.before > 0 &&
      result.before < result.versionNo
        ? result.before
        : null
    return { kind: 'done', versionNo: result.versionNo, before }
  }
  return { kind: 'failed', outcome: SHARING_CHANGING() }
}

const unreadable = (): RestoreOutcome => ({
  kind: 'failed',
  outcome: fail(
    API_STATUS.unavailable,
    apiError('version_unavailable', 'We could not read that version right now.', 'Try again in a moment.'),
  ),
})

async function askForRestore(
  ctx: RestoreContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { kind: string; metaRev: number; orgId: string },
  target: { versionNo: number; storageKey: string; contentHash: string; contentFormat: string },
  mark: string | null,
  deps: RestoreDeps,
): Promise<RestoreOutcome | 'retry'> {
  if (row.kind !== 'doc') {
    // ほかの種類（ボードとスライドは先に断る。これから作る種類は、その作業で名前を決める）。
    return {
      kind: 'failed',
      outcome: fail(
        API_STATUS.unprocessable,
        apiError(
          'not_a_document',
          'Restoring this kind of item while it is shared through a public link is not available to agents yet. Nothing was changed.',
          'Ask the owner to restore it in the app.',
        ),
      ),
    }
  }
  if (!RESTORABLE_FORMAT.test(target.contentFormat))
    return { kind: 'failed', outcome: snapshotFailure({ ok: false, reason: 'bad_request', detail: 'version_format' }) }
  const current = await readRoom(ctx.env, id, { userId: person.userId, kind: 'doc' })
  if (!current.ok || !current.tabs) {
    return current.ok || current.status !== 404 ? unreadable() : { kind: 'failed', outcome: notFound() }
  }
  let bytes: Uint8Array
  try {
    const object = await deps.bucket(ctx.env).get(target.storageKey)
    if (!object) return unreadable()
    bytes = new Uint8Array(await object.arrayBuffer())
  } catch {
    return unreadable()
  }
  if ((await sha256HexOfBytes(bytes)) !== target.contentHash) return unreadable()
  let afterTabs: ReturnType<typeof readDocContent>['tabs']
  try {
    afterTabs = withVersionDoc(bytes, (doc) => readDocContent(doc).tabs)
  } catch {
    return {
      kind: 'failed',
      outcome: snapshotFailure({ ok: false, reason: 'bad_request', detail: 'version_unreadable' }),
    }
  }
  const shown = truncatePreview(previewOf(current.tabs, afterTabs, 'all'), RESTORE_PREVIEW_MAX_CHARS)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: {
      kind: 'version.restore',
      restoredFrom: target.versionNo,
      baseRev: current.rev,
      idem: mark === null ? null : { mark, hash: await sha256Hex(`restore:${target.versionNo}`) },
      preview: shown.blocks,
      truncated: shown.truncated,
      omitted: shown.omitted,
    },
    origin: ctx.origin,
    now: ctx.now(),
  })
  if (!asked.ok) {
    if (asked.status === API_STATUS.conflict && asked.body.error === 'meta_rev_conflict') return 'retry'
    if (asked.status === API_STATUS.notFound) return { kind: 'failed', outcome: notFound() }
    return { kind: 'failed', outcome: fail(asked.status, asked.body) }
  }
  return {
    kind: 'asked',
    data: {
      status: 'approval_required',
      message: APPROVAL_REQUIRED_MESSAGE,
      approvalId: asked.approvalId,
      approvalUrl: asked.url,
      expiresAt: asked.expiresAt,
      approvalState: asked.state,
      restoredFrom: target.versionNo,
    },
  }
}

export const RESTORE_VERSION_DESCRIPTION =
  'Restores an earlier version of a document: the content goes back to that version and is saved as a ' +
  'new version (no version is changed or removed). Use list_versions to find the version number. Needs ' +
  'artifacts:write and edit access. The answer has "beforeRestore": the version that holds the content just ' +
  'before the restore (restore that version to undo; null if it is not known).\n' +
  'If the item is shared through a public link, the owner has to approve it first: the answer is "status": ' +
  '"approval_required" with "approvalUrl", and nothing is changed yet. Give the URL to the person. The owner sees ' +
  'what changes; the current content is kept as a version first, so edits made before the approval are not lost. ' +
  'If the sharing or the title changes before the approval, the approval stops working (read again and ask ' +
  'again).\n' +
  'Give an "idempotency_key" (for example a UUID) so that a request you send again after a lost answer does not ' +
  'restore twice: the same key returns the first answer for 24 hours; the same key with another version is refused.\n' +
  'Boards: restoring an earlier version of a board is not available to agents yet ("board_restore_unavailable"); ' +
  'a person can restore it in the app.' +
  '\nSlide decks: a deck that is not shared through a public link can be restored. For a deck shared through a ' +
  'public link, restoring is not available to agents yet ("slides_restore_unavailable"); a person can restore it in ' +
  'the app.' +
  '\nSheets: the same as slide decks ("sheet_restore_unavailable" for a sheet shared through a public link).'

export function createRestoreVersionTool(deps: RestoreDeps = RESTORE_DEPS) {
  return defineTool({
    name: 'restore_version',
    title: 'Restore an earlier version',
    description: RESTORE_VERSION_DESCRIPTION,
    kind: 'write',
    scope: 'artifacts:write',
    input: z.strictObject({
      id: z
        .string()
        .regex(TOOL_ID_PATTERN)
        .describe(
          'The document or slide deck id (boards, and decks shared through a public link, cannot be restored by agents yet).',
        ),
      version: z.number().int().min(1).describe('The version number to go back to (from list_versions).'),
      idempotency_key: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe('Optional. Send the same key again to repeat the request safely: it is not restored twice.'),
    }),
    async run(args, ctx) {
      if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
      const person = ctx.caller
      const out = await idempotentCore<ToolOutcome>(
        { db: ctx.db, person, key: args.idempotency_key },
        { operation: `restore_version ${args.id}`, payload: { version: args.version } },
        async (idem) => {
          const done = await restoreVersion(ctx, person, { id: args.id, version: args.version }, idem.mark, deps)
          if (done.kind === 'failed') return done.outcome
          const answer =
            done.kind === 'asked'
              ? done.data
              : {
                  status: 'restored',
                  id: args.id,
                  restoredFrom: args.version,
                  versionNo: done.versionNo,
                  // TC-8: 戻す直前の中身の版（restore_version にこの番号を渡すと、戻す前に戻せる）。分からなければ null。
                  beforeRestore: done.before,
                }
          if (idem.active) {
            await batchAll(ctx.db, [
              ...idem.guard(),
              ...idem.commit(200, answer, { artifactId: args.id, action: 'version.list' }),
            ])
          }
          return ok(answer)
        },
        {
          statusOf: (o) => (o.ok ? 200 : o.status),
          reply: (status, body, headers) =>
            status >= 200 && status < 300
              ? ok({
                  ...(body as object),
                  ...(headers?.[IDEMPOTENCY_REPLAY_HEADER] === 'true' ? { replayed: true } : {}),
                })
              : fail(status, body as never),
        },
        { now: () => ctx.now() },
      )
      // 同じキーの送り直しで、覚えた「承認を頼んだ」答えを返すときは、承認の今の状態に直す（コードレビュー1回目の 3）。
      if (out.ok && (out.data as Record<string, unknown>).replayed === true) {
        return ok(await withCurrentApprovalState(ctx.db, out.data as Record<string, unknown>, ctx.now()))
      }
      return out
    },
  })
}

/**
 * 覚えた「承認を頼んだ」答え（冪等キーの送り直し）の `approvalState` を、承認の今の状態にする（承認の後・無効の後に、
 * 古い「待ち」を返さない）。承認の答えでなければ、そのまま。
 */
export async function withCurrentApprovalState(
  db: RestoreContext['db'],
  data: Record<string, unknown>,
  now: number,
): Promise<Record<string, unknown>> {
  if (data.status !== 'approval_required' || typeof data.approvalId !== 'string') return data
  const [row] = await db
    .select({ status: approvalsTable.status, expiresAt: approvalsTable.expiresAt })
    .from(approvalsTable)
    .where(eq(approvalsTable.id, data.approvalId))
    .limit(1)
  if (!row) return data
  return { ...data, approvalState: row.status === 'pending' && row.expiresAt <= now ? 'expired' : row.status }
}

export const restoreVersionTool = createRestoreVersionTool()
