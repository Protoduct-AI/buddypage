// スライドの中身を読む・直す・作る HTTP の経路（TL-3。SPEC v07 5.4 の TL-3「HTTP の経路」）。MCP の slides_read・
// slides_edit・slides_create と同じ中身（mcp/tools/slides-core.ts）を呼ぶ（ボードの routes/boards.ts と同じ形）。
//
//   GET  /api/slides/:id?slide=        slides_read
//   POST /api/slides/:id/edit          slides_edit（本文 `{ base_version, ops }`）
//   POST /api/slides                   slides_create（本文 `{ title?, slides?, theme?, css?, orgId?, folderId? }`）
//   HTML のスライド・テーマ・共通の CSS（TG-3）も、道具と同じ形（slides-schema.ts）で受ける。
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
import { writeLimit } from '../lib/write-limit'
import type { ToolOutcome } from '../mcp/tool'
import {
  type SlidesContext,
  createSlidesContent,
  editSlidesContent,
  layoutRemovedOutcome,
  readSlidesContent,
} from '../mcp/tools/slides-core'
import { NEW_SLIDE_SCHEMA, SLIDES_OP_SCHEMA, THEME_SCHEMA } from '../mcp/tools/slides-schema'
import { TOOL_ID_PATTERN } from '../mcp/untrusted'
import { workerHtmlEnabled } from '../slides/gate'
import type { AppEnv } from '../types'

type Ctx = Context<AppEnv>

/** 本文の上限（Markdown の合計 20万字＋形。文字は UTF-8 で最大4バイト）。HTML を開けていない間（M2）の上限。 */
export const SLIDES_BODY_MAX_BYTES = 1024 * 1024

/**
 * HTML を開けたときの上限（HTML と CSS の合計 4 MiB（TG-3）＋形。JSON の逃がしで増える分も見て、ページの経路と同じ 8 MiB）。
 */
export const SLIDES_HTML_BODY_MAX_BYTES = 8 * 1024 * 1024

/** 今の上限。門（`workerHtmlEnabled`）に合わせる（M2。開けるまで 1 MiB のまま）。 */
export const slidesBodyMaxBytes = (): number =>
  workerHtmlEnabled() ? SLIDES_HTML_BODY_MAX_BYTES : SLIDES_BODY_MAX_BYTES

const EDIT_BODY = z.strictObject({
  base_version: z.number().int().min(0),
  ops: z.array(SLIDES_OP_SCHEMA).min(1),
})

const CREATE_BODY = z.strictObject({
  title: z.string().optional(),
  slides: z.array(NEW_SLIDE_SCHEMA).optional(),
  theme: THEME_SCHEMA.optional(),
  css: z.string().optional(),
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
      if (size > slidesBodyMaxBytes()) {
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

/**
 * 版 5（M4 の後）の型と欄の形は、形の確かめ（知らない項目の断りを含む）より先に `layout_removed` で断る（TJ-11。MCP の
 * `screen` と同じ。書き込み止めは、この経路より前のミドルウェア（writeFreeze）が先に断る）。
 */
function layoutRemovedFirst(raw: unknown, field: 'ops' | 'slides'): ToolOutcome | null {
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[field] : undefined
  return layoutRemovedOutcome({ [field]: value })
}

function answer(c: Ctx, outcome: ToolOutcome, okStatus: 200 | 201 = 200) {
  if (outcome.ok) {
    const data = outcome.data as Record<string, unknown>
    if (data.status === 'approval_required') return c.json(data, 202)
    return c.json(data, okStatus, data.replayed === true ? { [IDEMPOTENCY_REPLAY_HEADER]: 'true' } : undefined)
  }
  return c.json(outcome.body, outcome.status as 401)
}

export function createSlidesRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const context = (c: Ctx): SlidesContext => ({
    db: c.get('db'),
    env: c.env,
    origin: c.env.PUBLIC_ORIGIN,
    now: () => Date.now(),
  })

  app.get('/slides/:id', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const slide = c.req.query('slide')
    if (slide !== undefined && !TOOL_ID_PATTERN.test(slide)) return invalidBody(c, 'slide: a slide id')
    return answer(c, await readSlidesContent(context(c), c.get('person'), { id, slide }))
  })

  app.post('/slides/:id/edit', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const body = await readBody(c)
    if (!body.ok) return body.res
    const gone = layoutRemovedFirst(body.value, 'ops')
    if (gone) return answer(c, gone)
    const parsed = EDIT_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await editSlidesContent(context(c), c.get('person'), {
        id,
        base_version: parsed.data.base_version,
        ops: parsed.data.ops as Record<string, unknown>[],
        idempotency_key: key,
      }),
    )
  })

  app.post('/slides', writeLimit, async (c) => {
    const body = await readBody(c)
    if (!body.ok) return body.res
    const gone = layoutRemovedFirst(body.value, 'slides')
    if (gone) return answer(c, gone)
    const parsed = CREATE_BODY.safeParse(body.value)
    if (!parsed.success) return refuseShape(c, parsed.error)
    const key = c.req.header(IDEMPOTENCY_HEADER)
    return answer(
      c,
      await createSlidesContent(context(c), c.get('person'), {
        ...parsed.data,
        slides: parsed.data.slides as Record<string, unknown>[] | undefined,
        theme: parsed.data.theme as Record<string, unknown> | undefined,
        idempotency_key: key,
      }),
      201,
    )
  })

  return app
}

export const slides = createSlidesRoutes()
