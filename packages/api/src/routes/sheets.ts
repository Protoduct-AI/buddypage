// シートの中身を読む・直す・作る HTTP の経路（TS-3。SPEC v07 6.6 の TS-3「同じことをする HTTP の経路」）。MCP の
// sheet_read・sheet_edit・sheet_create と同じ中身（mcp/tools/sheet-core.ts）を呼ぶ（スライドの routes/slides.ts と同じ形）。
//
//   GET  /api/sheets/:id?sheet=&range=&values=&as=   sheet_read
//   POST /api/sheets/:id/edit                         sheet_edit（本文 `{ base_version, ops }`）
//   POST /api/sheets                                  sheet_create（本文 `{ title?, sheets?, timezone?, orgId?, folderId? }`）
//   GET  /api/sheets/:id/export.csv?sheet=            1枚のシートの CSV（TS-6。表示の値。式の守り V9。sheet/csv-export.ts。
//                                                     頻度の制限 RL_EXPORT。計算で見つけた止まる式は、この答えの中だけで外し、部屋に印を書かない。TS-8）
//   書く2つは、ヘッダー `Idempotency-Key` を受ける。公開共有中で承認を頼んだときは 202（まだ何も書いていない）。
//
// 答えは JSON のまま。**セルフホストでは、`/api/*` は Access のログインの後ろにあり、API キーだけでは届かない**
// （docs/self-host.md 3a。エージェントの入口は MCP）。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { isId, notFound } from '../lib/artifact-input'
import { UNKNOWN_FIELDS_STATUS, unknownFieldPaths, unknownFieldsBody } from '../lib/unknown-fields'
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { exportLimit } from '../lib/export-limit'
import { writeLimit } from '../lib/write-limit'
import type { ToolOutcome } from '../mcp/tool'
import { type SheetContext, createSheetContent, editSheetContent, readSheetContent } from '../mcp/tools/sheet-core'
import { NEW_SHEET_SCHEMA, SHEET_OP_SCHEMA } from '../mcp/tools/sheet-schema'
import { TOOL_ID_PATTERN } from '../mcp/untrusted'
import { exportSheetCsv } from '../sheet/csv-export'
import type { AppEnv } from '../types'

type Ctx = Context<AppEnv>

/** 本文の上限（セルの文字の合計 50万字＋形。文字は UTF-8 で最大4バイト）。 */
export const SHEETS_BODY_MAX_BYTES = 3 * 1024 * 1024

const EDIT_BODY = z.strictObject({
  base_version: z.number().int().min(0),
  ops: z.array(SHEET_OP_SCHEMA).min(1),
})

const CREATE_BODY = z.strictObject({
  title: z.string().optional(),
  sheets: z.array(NEW_SHEET_SCHEMA).optional(),
  timezone: z.string().optional(),
  orgId: z.string().regex(TOOL_ID_PATTERN).optional(),
  folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional(),
})

const READ_QUERY = z.strictObject({
  sheet: z.string().min(1).max(64).optional(),
  range: z.string().min(2).max(24).optional(),
  values: z.enum(['values', 'formulas', 'both']).optional(),
  as: z.enum(['json', 'markdown']).optional(),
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
      if (size > SHEETS_BODY_MAX_BYTES) {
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

export function createSheetsRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const context = (c: Ctx): SheetContext => ({
    db: c.get('db'),
    env: c.env,
    origin: c.env.PUBLIC_ORIGIN,
    now: () => Date.now(),
  })

  app.get('/sheets/:id', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const q = READ_QUERY.safeParse({
      sheet: c.req.query('sheet'),
      range: c.req.query('range'),
      values: c.req.query('values'),
      as: c.req.query('as'),
    })
    if (!q.success) return invalidBody(c, issue(q.error))
    // GET は部屋の印を書かない（TS-8。SPEC v07 4.9 の P10）。
    return answer(c, await readSheetContent(context(c), c.get('person'), { id, ...q.data }, { marks: 'never' }))
  })

  app.get('/sheets/:id/export.csv', exportLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const sheet = c.req.query('sheet')
    if (sheet !== undefined && (sheet.length < 1 || sheet.length > 64))
      return invalidBody(c, 'sheet: 1 to 64 characters')
    const r = await exportSheetCsv(context(c), c.get('person'), { id, sheet })
    if (!r.ok) return c.json(r.body, r.status as 401)
    return c.body(r.csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sheet.csv"; filename*=UTF-8''${encodeURIComponent(r.fileName).replace(/'/g, '%27')}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // 計算できたか（ok・not_configured・gave_up・unavailable）と、式の文字のまま書いたセルの数。
      'X-Sheet-Calculation': r.calculation,
      'X-Sheet-Not-Calculated': String(r.notCalculated),
    })
  })

  app.post('/sheets/:id/edit', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = EDIT_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await editSheetContent(context(c), c.get('person'), {
        id,
        base_version: parsed.data.base_version,
        ops: parsed.data.ops as Record<string, unknown>[],
        idempotency_key: key,
      }),
    )
  })

  app.post('/sheets', writeLimit, async (c) => {
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = CREATE_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await createSheetContent(context(c), c.get('person'), {
        ...parsed.data,
        sheets: parsed.data.sheets as Record<string, unknown>[] | undefined,
        idempotency_key: key,
      }),
      201,
    )
  })

  return app
}

export const sheets = createSheetsRoutes()
