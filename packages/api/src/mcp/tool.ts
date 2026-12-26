// 道具の共通の枠（T1-8a2。SPEC 7.1〜7.3、6.1 の書き込み止め）。
//
// - 道具は `defineTool` で書く。1つにつき1ファイル（`tools/`）。
// - 道具の中の「誰か」は、要求ごとに作る `ToolContext.caller`（OAuth の層が確かめた `ctx.props`）。Worker 全体の
//   変数には置かない（SPEC 7.3）。
// - **呼ぶたびに**、範囲（scopes）と、書き込み止め（書き換えの道具だけ）を、ここで確かめる（`gateToolCall`）。
//   文書の権限は、道具の中で、T1-3 の判定（`authorize`・`visibleArtifacts`）を毎回通す。
// - 答え: 成功は、人が書いた文字を枠に入れた1つの文（`untrusted.ts`）。断りは `{ error, message, fix, status }`
//   の JSON（サーバーの文だけ）で `isError`。無い・見せられないは、どちらも同じ `not_found`（存在を漏らさない）。
// - D1 に聞けないなどの失敗は、通すことに変えない（`unavailable`）。記録は、道具の名前とエラーの種類だけ。

import { API_STATUS, type ApiErrorBody, type Scope, apiError, scopeSatisfied } from '@app/shared'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { z } from 'zod'
import { type AccessDecision, type FolderDecision, denyResponse, folderDenyResponse } from '../authz'
import { isHiddenDecision, projectsMode } from '../lib/projects'
import { UNKNOWN_FIELDS_STATUS, type UnknownFields, unknownFieldPaths, unknownFieldsBody } from '../lib/unknown-fields'
import type { Bindings, Person } from '../types'
import type { WaitClock } from './events-wait'
import { framed } from './untrusted'

/** `/mcp` に来る「誰か」（API キーか OAuth。セッションは `/mcp` を通らない）。 */
export type McpCaller = Extract<Person, { via: 'api_key' | 'oauth' }>

/** 1つの要求の中で、道具が使うもの。要求ごとに作る。 */
export interface ToolContext {
  readonly caller: McpCaller
  readonly db: DrizzleD1Database
  readonly env: Bindings
  /** 本体の URL（`PUBLIC_ORIGIN`。Host からは作らない）。 */
  readonly origin: string
  /** 今の時刻（ミリ秒）。権限の期限を比べるのに使う。 */
  now(): number
  /** `get_events` の「全部」の待ち幅（ミリ秒）。既定は T1-7b の値。 */
  readonly settleMs: number
  /** `get_events` の待つ読み方の時計と読み直しの間隔（TC-6a）。無ければ本物の時計と既定の間隔。テストが差し替える。 */
  readonly eventsWait?: { readonly clock?: WaitClock; readonly pollMs?: number }
  /** この要求の実行の文脈（答えの後も続ける仕事。コメントの合図を部屋へ送り切る。T2a-9）。テストでは無いことがある。 */
  readonly executionCtx?: ExecutionContext
}

export type ToolOutcome = { ok: true; data: unknown } | { ok: false; status: number; body: ApiErrorBody }

export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string
  title: string
  description: string
  /** 読むだけか、書き換えるか。書き換える道具は、書き込み止めの間は断る。 */
  kind: 'read' | 'write'
  /** 要る範囲（権限の言葉）。呼ぶたびに確かめる。null は「範囲を問わない」（`whoami`。SPEC 7.1）。 */
  scope: Scope | null
  /** `scope` の代わりに、これがあっても通る言葉（T2b-2。`reply_comment` の `comments:reply`）。 */
  orScope?: Scope
  input: S
  /**
   * 足す類の書き込みか（TC-5、SPEC v08 2b 章 A6）。真で、`idempotency_key` が無いと、答えに「キーを付けると、送り直しても
   * 1回で済む」を足す。決まり: **送り直すと、同じものがもう1つできる操作の全部**（作る道具、文書の insert_after、ボードの
   * add_note と add_unit、スライドの add_slide と duplicate_slide、reply_comment、新しい ask_user）。新しい道具もこの決まりで。
   */
  adds?: (args: z.infer<S>) => boolean
  /**
   * 形の確かめ（zod）より先に、生の引数で断るか（TJ-11。版 5 の後の、型と欄の古い形 → `layout_removed`）。断るなら答え、
   * 通すなら null。断る時も、範囲と書き込み止め（`gateToolCall`）は先に確かめる。知らない引数の断りより先。
   */
  screen?: (raw: unknown) => ToolOutcome | null
  /**
   * プロジェクトの道具か（T6。SPEC_oss_release v01 7章）。切り替え `PROJECTS_MODE` が `on` でない配置では、`tools/list` に
   * 出さず、呼ばれたら `projects_off` で断る。
   */
  projectsOnly?: true
  /**
   * 切り替えが `on` でない配置での、説明と入力の形（T6。SPEC_oss_release v01 7章）。プロジェクトの欄・引数を言わない形。
   * 無ければ、いつも同じ。入力は、`input` から欄を除いた・説明を戻したもの（除いた引数は、知らない引数と同じ `unknown_field`）。
   */
  projectsOff?: { description?: string; input?(input: S): z.ZodObject }
  run(args: z.infer<S>, ctx: ToolContext): Promise<ToolOutcome>
}

export const defineTool = <S extends z.ZodObject>(tool: ToolDefinition<S>): ToolDefinition<S> => tool

/** 切り替え `PROJECTS_MODE` が `on` か（lib/projects.ts の `projectsMode`）。 */
const projectsOn = (env: { readonly PROJECTS_MODE?: unknown } | undefined) => projectsMode(env ?? {}) === 'on'

/** この配置の `tools/list` に出さない道具か（プロジェクトの道具で、切り替えが `on` でない）。 */
export const hiddenTool = (tool: ToolDefinition, env: { readonly PROJECTS_MODE?: unknown } | undefined): boolean =>
  tool.projectsOnly === true && !projectsOn(env)

/** この配置での道具の形（切り替えが `on` でなければ、`projectsOff` の説明と入力）。 */
export function toolForMode<S extends z.ZodObject>(
  tool: ToolDefinition<S>,
  env: { readonly PROJECTS_MODE?: unknown } | undefined,
): ToolDefinition<S> {
  if (projectsOn(env) || !tool.projectsOff) return tool
  return {
    ...tool,
    description: tool.projectsOff.description ?? tool.description,
    input: (tool.projectsOff.input ? tool.projectsOff.input(tool.input) : tool.input) as S,
  }
}

/** プロジェクトが使えない配置で、プロジェクトの道具を呼んだ（SPEC_oss_release v01 7章）。 */
export const PROJECTS_OFF: ApiErrorBody = apiError(
  'projects_off',
  'Projects are not available on this server.',
  'Do not use list_projects, project_create or move_artifact here.',
)

// ---------------------------------------------------------------------------------------------
// 答えの形
// ---------------------------------------------------------------------------------------------

export const ok = (data: unknown): ToolOutcome => ({ ok: true, data })

export const fail = (status: number, body: ApiErrorBody): ToolOutcome => ({ ok: false, status, body })

/** 権限の判定の断り（401・403・404。本文は `denyResponse` のまま。自分で 403 と 404 を選ばない）。 */
export function denied(decision: Exclude<AccessDecision, { ok: true }>): ToolOutcome {
  const { status, body } = denyResponse(decision)
  return fail(status, body)
}

/**
 * 項目を共有のプロジェクトへ入れる判定（lib/projects.ts の `entryDecision`）の断り。役割の無いプロジェクトは、無いフォルダと
 * 同じ答え（`folderMissing`）。止まっていれば 409 `project_paused`。通っても、道具からは 403 `approval_required`（仮。T6）。
 */
export function deniedEntry(
  decision: Exclude<FolderDecision, { ok: true }>,
  folderMissing: () => ToolOutcome,
): ToolOutcome {
  if (isHiddenDecision(decision)) return folderMissing()
  const { status, body } = folderDenyResponse(decision)
  return fail(status, body)
}

/** 無い、または見せられない（同じ答え）。 */
export const notFound = (): ToolOutcome =>
  fail(API_STATUS.notFound, apiError('not_found', 'There is nothing at this address.'))

export const invalid = (error: string, message: string, fix: string): ToolOutcome =>
  fail(API_STATUS.unprocessable, apiError(error, message, fix))

/** 保守のための書き込み止め（SPEC 6.1）。app.ts の書き込み止めと同じ言葉。 */
export const MAINTENANCE: ApiErrorBody = apiError(
  'maintenance',
  'Changes are paused for maintenance.',
  'Try again in a few minutes.',
)

export const isWriteFrozen = (env: Pick<Bindings, 'WRITE_FREEZE'>): boolean => env.WRITE_FREEZE === '1'

/**
 * 呼ぶたびの入口の判定（道具を動かす前）。通すなら null、断るなら断りの答え。
 * - 書き換えの道具は、書き込み止めの間は 503（読む道具は通す）。T1-8b の `set_sharing` もここを通る。
 * - 範囲が足りなければ 403 `scope_missing`。
 */
export function gateToolCall(
  tool: Pick<ToolDefinition, 'kind' | 'scope' | 'orScope'>,
  ctx: Pick<ToolContext, 'caller' | 'env'>,
) {
  if (tool.kind === 'write' && isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (!scopeSatisfied(tool, (s) => (ctx.caller.scopes as readonly string[]).includes(s))) {
    const words = tool.orScope ? `"${tool.scope}" or "${tool.orScope}"` : `"${tool.scope}"`
    return fail(
      API_STATUS.forbidden,
      apiError(
        'scope_missing',
        `This connection does not have the ${words} permission.`,
        'Connect again and allow it, or use a key that includes it.',
      ),
    )
  }
  return null
}

export interface CallToolResult {
  [key: string]: unknown
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

export function toCallToolResult(outcome: ToolOutcome): CallToolResult {
  if (outcome.ok) return { content: [{ type: 'text', text: framed(outcome.data) }] }
  return {
    content: [{ type: 'text', text: JSON.stringify({ ...outcome.body, status: outcome.status }) }],
    isError: true,
  }
}

// ---------------------------------------------------------------------------------------------
// 知らない引数（TC-5）
// ---------------------------------------------------------------------------------------------

/** 形の確かめで、知らない項目が見つかった印（MCP の部品から道具の手前までだけ通る。外には出ない）。 */
const UNKNOWN_FIELDS = Symbol('unknownFields')

type UnknownMarker = { [UNKNOWN_FIELDS]: UnknownFields }

/** 形の確かめより先に、道具の `screen` が断った印（`toolInputSchema` から `runTool` までだけ通る）。 */
const SCREENED = Symbol('screened')

const screenedMarker = (args: unknown): ToolOutcome | null =>
  typeof args === 'object' && args !== null && SCREENED in args ? (args as { [SCREENED]: ToolOutcome })[SCREENED] : null

const unknownMarker = (args: unknown): UnknownFields | null =>
  typeof args === 'object' && args !== null && UNKNOWN_FIELDS in args ? (args as UnknownMarker)[UNKNOWN_FIELDS] : null

/**
 * MCP の部品に渡す入力の形。中身は道具の zod の形のまま（`tools/list` の JSON Schema も同じ）。違いは1つ: 確かめで
 * **知らない項目**が出たら、部品の文の断り（"Input validation error: …"）にせず、印を付けて道具の手前（`runTool`）に
 * 渡す。そこで、範囲と書き込み止めを先に確かめてから、`unknown_field` の JSON で断る（道具は動かない）。
 * ほかの確かめの失敗は、今までと同じ（部品の断り）。`screen` があれば、確かめより先に呼び、断るなら印を付けて渡す（TJ-11）。
 */
export function toolInputSchema(input: z.ZodObject, screen?: (raw: unknown) => ToolOutcome | null): unknown {
  const std = input['~standard']
  type Result = ReturnType<typeof std.validate> extends infer R ? Awaited<R> : never
  const mark = (result: Result): Result => {
    if (!result.issues) return result
    const found = unknownFieldPaths(result.issues as never)
    return found ? ({ value: { [UNKNOWN_FIELDS]: found } } as never) : result
  }
  return {
    '~standard': {
      ...std,
      validate: (value: unknown) => {
        const early = screen?.(value)
        if (early) return { value: { [SCREENED]: early } } as never
        const result = std.validate(value)
        return result instanceof Promise ? result.then(mark) : mark(result)
      },
    },
  }
}

/** 知らない項目の断り（道具の答えの形）。 */
export const unknownArgs = (found: UnknownFields): ToolOutcome =>
  fail(UNKNOWN_FIELDS_STATUS, unknownFieldsBody(found, 'tool'))

// ---------------------------------------------------------------------------------------------
// 冪等キーの言葉（TC-5、SPEC v08 2b 章 A6）
// ---------------------------------------------------------------------------------------------

/** 同じキーの送り直しの答えに足す文（`replayed: true` と一緒に）。 */
export const REPLAYED_NOTE =
  'This is the answer to your earlier request with the same idempotency_key: nothing new was written. A "version" ' +
  'in it can be older than the current one. Before you go on, read the current state again with the matching read ' +
  'tool.'

/** 足す類の書き込みに、キーが無いときに足す文。 */
export const ADD_KEY_HINT =
  'Tip: give an "idempotency_key" (for example a UUID). Then, if the answer is lost and you send the same request ' +
  'again, it is written only once. Without a key, sending it again adds it twice.'

/** 答えに冪等キーの言葉を足す（書き換えの道具の成功だけ）。答えの中身は変えない。 */
export function withIdempotencyNote(
  tool: { kind: ToolDefinition['kind']; adds?: ((args: never) => boolean) | undefined },
  args: unknown,
  outcome: ToolOutcome,
): ToolOutcome {
  if (!outcome.ok || tool.kind !== 'write') return outcome
  const data = outcome.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return outcome
  const record = data as Record<string, unknown>
  if (record.replayed === true) return ok({ ...record, idempotency_note: REPLAYED_NOTE })
  const hasKey =
    typeof args === 'object' && args !== null && (args as { idempotency_key?: unknown }).idempotency_key !== undefined
  if (!hasKey && tool.adds?.(args as never)) return ok({ ...record, idempotency_note: ADD_KEY_HINT })
  return outcome
}

/** 依頼の操作に、この中のどれかがあるか（`adds` を書くため）。 */
export const hasOp = (args: { ops?: readonly unknown[] }, names: readonly string[]): boolean =>
  (args.ops ?? []).some(
    (op) => typeof op === 'object' && op !== null && names.includes(String((op as { op?: unknown }).op)),
  )

/** 1回の呼び出し: 入口の判定 → 知らない引数 → 道具 → 答えの形。失敗は「確かめられない」（通すことに変えない）。 */
export async function runTool<S extends z.ZodObject>(
  tool: ToolDefinition<S>,
  args: z.infer<S>,
  ctx: ToolContext,
): Promise<CallToolResult> {
  if (hiddenTool(tool, ctx.env)) return toCallToolResult(fail(API_STATUS.notFound, PROJECTS_OFF))
  const refused = gateToolCall(tool, ctx)
  if (refused) return toCallToolResult(refused)
  const screened = screenedMarker(args)
  if (screened) return toCallToolResult(screened)
  const unknown = unknownMarker(args)
  if (unknown) return toCallToolResult(unknownArgs(unknown))
  try {
    return toCallToolResult(withIdempotencyNote(tool, args, await tool.run(args, ctx)))
  } catch (error) {
    console.warn('mcp tool failed:', tool.name, error instanceof Error ? error.name : typeof error)
    return toCallToolResult(
      fail(
        API_STATUS.unavailable,
        apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
      ),
    )
  }
}
