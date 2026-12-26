// ボードの中身を読む・直す・作る HTTP の経路（T3a-4。SPEC v06 3章 T3a-4「同じことをする HTTP の経路」）。
// MCP の board_read・board_edit・board_create と同じ中身（mcp/tools/board-core.ts）を呼ぶ。決まり（券の範囲を部屋より先に
// 確かめる、公開共有中は API キーからは承認つき）は、そこに1つだけある。
//
//   GET  /api/boards/:id?section=      board_read（構造と文章と今の改訂番号）
//   POST /api/boards/:id/edit          board_edit（本文 `{ base_version, ops }`）
//   POST /api/boards                   board_create（本文 `{ title?, layout?, units?, orgId?, folderId? }`）
//   書く2つは、ヘッダー `Idempotency-Key` を受ける（ほかの経路と同じ。同じキーの2回目は1回目の結果と `Idempotent-Replayed`）。
//   公開共有中で承認を頼んだときは 202（まだ何も書いていない）。
//
// 答えは JSON のまま（MCP のような「人の書いた文字の枠」には入れない。画面とスクリプトの道のため）。書き込み止め・CSRF の
// 守り・ログインは、app.ts の門が先にかける（`/api/*`）。書く経路には頻度の制限（`writeLimit`）。
// **セルフホストでは、`/api/*` は Access のログインの後ろにあり、API キーだけでは届かない**（docs/self-host.md 3a。
// エージェントの入口は MCP）。

import { BOARD_LIMITS } from '@app/board'
import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { isId, notFound } from '../lib/artifact-input'
import { UNKNOWN_FIELDS_STATUS, unknownFieldPaths, unknownFieldsBody } from '../lib/unknown-fields'
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { writeLimit } from '../lib/write-limit'
import type { ToolOutcome } from '../mcp/tool'
import { type BoardContext, createBoardContent, editBoardContent, readBoardContent } from '../mcp/tools/board-core'
import {
  BOARD_OP_SCHEMA,
  BOARD_TITLE_ICON_SCHEMA,
  BOARD_UNIT_SCHEMA,
  LAYOUT_HINT_SCHEMA,
} from '../mcp/tools/board-schema'
import { TOOL_ID_PATTERN } from '../mcp/untrusted'
import type { AppEnv } from '../types'

type Ctx = Context<AppEnv>

/** 本文の上限（`@app/board` の1依頼の体の大きさと同じ）。 */
export const BOARD_BODY_MAX_BYTES = BOARD_LIMITS.requestBytes

const EDIT_BODY = z.strictObject({
  base_version: z.number().int().min(0),
  ops: z.array(BOARD_OP_SCHEMA).min(1),
})

const CREATE_BODY = z.strictObject({
  title: z.string().optional(),
  titleIcon: BOARD_TITLE_ICON_SCHEMA.optional(),
  layout: LAYOUT_HINT_SCHEMA.optional(),
  units: z.array(BOARD_UNIT_SCHEMA).optional(),
  orgId: z.string().regex(TOOL_ID_PATTERN).optional(),
  folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional(),
})

const invalidBody = (c: Ctx, detail: string) =>
  c.json(
    {
      ...apiError('invalid', 'The request body is not in the expected shape.', 'Fix the field named in detail.'),
      detail,
    },
    API_STATUS.unprocessable,
  )

/** 本文を読む（大きすぎ・JSON でないは断る。大きすぎは読み切る前に止める）。 */
async function readBody(c: Ctx): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  const reader = c.req.raw.body?.getReader()
  let text = ''
  if (reader) {
    const decoder = new TextDecoder()
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > BOARD_BODY_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        return {
          ok: false,
          res: c.json(
            apiError('body_too_large', 'The request body is too large.', 'Split it into several requests.'),
            API_STATUS.tooLarge,
          ),
        }
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, res: invalidBody(c, 'the body must be JSON') }
  }
}

/** 形が違うときの断り。知らない項目があれば `unknown_field`（TC-5。何も書かない）、ほかは `invalid`。 */
const refuseShape = (c: Ctx, error: z.ZodError) => {
  const unknown = unknownFieldPaths(error.issues)
  if (unknown) return c.json(unknownFieldsBody(unknown, 'route'), UNKNOWN_FIELDS_STATUS)
  return invalidBody(c, issue(error))
}

const issue = (error: z.ZodError) => {
  const first = error.issues[0]
  return first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'body'
}

function answer(c: Ctx, outcome: ToolOutcome, okStatus: 200 | 201 = 200) {
  if (outcome.ok) {
    const data = outcome.data as Record<string, unknown>
    if (data.status === 'approval_required') return c.json(data, 202)
    return c.json(data, okStatus, data.replayed === true ? { [IDEMPOTENCY_REPLAY_HEADER]: 'true' } : undefined)
  }
  return c.json(outcome.body, outcome.status as 401)
}

export function createBoardRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const context = (c: Ctx): BoardContext => ({
    db: c.get('db'),
    env: c.env,
    origin: c.env.PUBLIC_ORIGIN,
    now: () => Date.now(),
  })

  app.get('/boards/:id', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const section = c.req.query('section')
    if (section !== undefined && !TOOL_ID_PATTERN.test(section)) return invalidBody(c, 'section: a section id')
    return answer(c, await readBoardContent(context(c), c.get('person'), { id, section }))
  })

  app.post('/boards/:id/edit', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = EDIT_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await editBoardContent(context(c), c.get('person'), {
        id,
        base_version: parsed.data.base_version,
        ops: parsed.data.ops as Record<string, unknown>[],
        idempotency_key: key,
      }),
    )
  })

  app.post('/boards', writeLimit, async (c) => {
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = CREATE_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await createBoardContent(context(c), c.get('person'), {
        ...parsed.data,
        units: parsed.data.units as Record<string, unknown>[] | undefined,
        idempotency_key: key,
      }),
      201,
    )
  })

  return app
}

export const boards = createBoardRoutes()
