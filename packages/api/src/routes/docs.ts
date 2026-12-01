// 文書の中身を読む・直す・作る HTTP の経路（T2a-4。SPEC v05 3章 T2a-4「同じことをする HTTP の経路」、v04 6.1・6.3）。
// MCP の doc_read・doc_edit・doc_create と同じ中身（mcp/tools/doc-core.ts）を呼ぶ。決まり（券の範囲を部屋より先に
// 確かめる、公開共有中は API キーからは書けない、段1の素の文字は断る）は、そこに1つだけある。
//
//   GET  /api/docs/:id?tab=&start=&max_chars=   doc_read（ID つきの Markdown と今の改訂番号）
//   POST /api/docs/:id/edit                     doc_edit（本文 `{ base_version, tab?, ops, stream? }`）
//   POST /api/docs                              doc_create（本文 `{ title?, markdown?, orgId?, folderId?, stream? }`）
//   書く2つは、ヘッダー `Idempotency-Key` を受ける（ほかの経路と同じ。同じキーの2回目は1回目の結果と `Idempotent-Replayed`）。
//
// 答えは JSON のまま（MCP のような「人の書いた文字の枠」には入れない。字も元のまま。画面とスクリプトの道のため）。
// 書き込み止め・CSRF の守り・ログインは、app.ts の門が先にかける（`/api/*`）。書く経路には頻度の制限（`writeLimit`）。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { isId, notFound } from '../lib/artifact-input'
import { UNKNOWN_FIELDS_STATUS, unknownFieldPaths, unknownFieldsBody } from '../lib/unknown-fields'
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { writeLimit } from '../lib/write-limit'
import type { ToolOutcome } from '../mcp/tool'
import {
  DOC_SERVICE_DEPS,
  type DocContext,
  type DocServiceDeps,
  READ_MAX_CHARS,
  createDoc,
  editDoc,
  readDoc,
} from '../mcp/tools/doc-core'
import { DOC_HTTP_OP_SCHEMA } from '../mcp/tools/doc-edit'
import { TOOL_ID_PATTERN } from '../mcp/untrusted'
import type { AppEnv } from '../types'

type Ctx = Context<AppEnv>

/** 本文の上限（20万文字の Markdown を JSON にしても入る大きさ。案）。 */
export const DOC_BODY_MAX_BYTES = 2 * 1024 * 1024

const EDIT_BODY = z.strictObject({
  base_version: z.number().int().min(0),
  tab: z.string().regex(TOOL_ID_PATTERN).optional(),
  ops: z.array(DOC_HTTP_OP_SCHEMA).min(1),
  stream: z.boolean().optional(),
  /** 「エージェントに送る」のスレッド（T2a-9。API キーだけ。送った人の権限とも重ねる）。 */
  thread_id: z.string().regex(TOOL_ID_PATTERN).optional(),
})

const CREATE_BODY = z.strictObject({
  title: z.string().optional(),
  markdown: z.string().optional(),
  orgId: z.string().regex(TOOL_ID_PATTERN).optional(),
  folderId: z.string().regex(TOOL_ID_PATTERN).nullable().optional(),
  stream: z.boolean().optional(),
})

const invalidBody = (c: Ctx, detail: string) =>
  c.json(
    {
      ...apiError('invalid', 'The request body is not in the expected shape.', 'Fix the field named in detail.'),
      detail,
    },
    API_STATUS.unprocessable,
  )

/** 本文を読む（大きすぎ・JSON でないは断る）。 */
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
      if (size > DOC_BODY_MAX_BYTES) {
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
    // 公開共有中で、オーナーの承認を頼んだ（まだ何も書いていない。T2a-13）。
    if (data.status === 'approval_required') return c.json(data, 202)
    // 冪等キーで、1回目の結果を返した（ほかの経路と同じヘッダー）。
    return c.json(data, okStatus, data.replayed === true ? { [IDEMPOTENCY_REPLAY_HEADER]: 'true' } : undefined)
  }
  return c.json(outcome.body, outcome.status as 401)
}

export function createDocRoutes(deps: DocServiceDeps = DOC_SERVICE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const context = (c: Ctx): DocContext => ({
    db: c.get('db'),
    env: c.env,
    origin: c.env.PUBLIC_ORIGIN,
    now: () => Date.now(),
  })

  app.get('/docs/:id', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const q = (name: string) => c.req.query(name)
    const int = (v: string | undefined) => (v === undefined ? undefined : /^\d{1,9}$/.test(v) ? Number(v) : Number.NaN)
    const start = int(q('start'))
    const maxChars = int(q('max_chars'))
    const tab = q('tab')
    if (Number.isNaN(start)) return invalidBody(c, 'start: a whole number of 0 or more')
    if (Number.isNaN(maxChars) || (maxChars !== undefined && (maxChars < 1 || maxChars > READ_MAX_CHARS))) {
      return invalidBody(c, `max_chars: a whole number from 1 to ${READ_MAX_CHARS}`)
    }
    if (tab !== undefined && !TOOL_ID_PATTERN.test(tab)) return invalidBody(c, 'tab: an id from "tabs"')
    return answer(c, await readDoc(context(c), c.get('person'), { id, tab, start, max_chars: maxChars }))
  })

  app.post('/docs/:id/edit', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = EDIT_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(c, await editDoc(context(c), c.get('person'), { id, ...parsed.data, idempotency_key: key }))
  })

  app.post('/docs', writeLimit, async (c) => {
    const body = await readBody(c)
    if (!body.ok) return body.res
    const parsed = CREATE_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(c, await createDoc(context(c), c.get('person'), { ...parsed.data, idempotency_key: key }, deps), 201)
  })

  return app
}

export const docs = createDocRoutes()
