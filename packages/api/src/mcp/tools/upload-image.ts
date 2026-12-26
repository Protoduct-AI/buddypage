// `upload_image`（T2b-2。SPEC v06 4章 T2b-2 の (3)、3a 章 R10）: エージェントが、文書に画像を上げる。セルフホストでも
// 使える（セルフホストでは、API キーで HTTP の経路を呼べない。get-guide.ts の画像の決まり）。
//
// 決まり:
// - **上げるのは、画面と同じ添付の経路**（routes/attachments.ts の POST）を、呼んだエージェントとして通す
//   （`callCommentRoute` と同じ形）。権限（`content.edit`。編集以上で `artifacts:write`。公開共有中は断る）、種類を中身の
//   頭のバイトで決める（SVG・HTML などは 415）、300 の上限、同じ中身は同じ ID、ごみ箱の中には足さない、頻度の制限は、
//   経路がそのまま守る。決まりを2つに書かない。
// - 道具の答えの中身は JSON の中の base64 なので、元より約3分の1大きい。**道具で上げられるのは元の大きさで
//   `MCP_IMAGE_MAX_BYTES`（5 MiB。R10 の仮の値）まで**。それより大きい画像は、人が画面から上げる（画面の上限
//   `ATTACHMENT_MAX_BYTES` は変えない）。入口の1通の上限は mcp/server.ts の `MCP_REQUEST_MAX_BYTES`。
//   TD-6 から、大きな画像（10 MiB まで）は `upload_file` の券の道で上げられる（説明の文だけを足した。決まりは変えない）。
// - **文書とスライドのデッキ**（仕様設計の答え。SPEC v06 R19: slides_create は画像つきを断り「作ってから上げて
//   slides_edit で入れる」と答えるので、上げる道具がデッキに使えないと、セルフホストのエージェントには道が無い）。
//   ボード・シート・ページは断る（ボードは T3b-3）。種類を見せるのは、それを読める人にだけ（読めない人には、無いと同じ答え）。
// - base64 は、決まった字だけ（`A–Z a–z 0–9 + /` と、終わりの `=`）。data: の頭や、空白・改行は断る（何を受け取ったかを
//   1通りにする）。

import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { authorizeWith } from '../../authz'
import { artifacts } from '../../db/schema'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_NAME_MAX } from '../../lib/attachments'
import { attachmentRoutes } from '../../routes/attachments'
import type { AppEnv } from '../../types'
import { type ToolContext, type ToolOutcome, defineTool, denied, fail, invalid, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'

/** 道具で上げられる画像の、元の大きさの上限（R10。仮の値）。 */
export const MCP_IMAGE_MAX_BYTES = 5 * 1024 * 1024
/** その base64 の字数の上限（3バイトが4字）。 */
export const MCP_IMAGE_MAX_BASE64_CHARS = Math.ceil(MCP_IMAGE_MAX_BYTES / 3) * 4
/** 代替の文字（答えの Markdown の見本に入れる）の長さの上限。 */
export const MCP_IMAGE_ALT_MAX = 300

/** base64 の字（`A–Z a–z 0–9 + /`）か。 */
const isBase64Char = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 43 || code === 47

/**
 * 決まった字だけの base64 を、バイト列に戻す。読めなければ null。長さは4の倍数、`=` は終わりの2字まで。
 * 正規表現は使わない（数 MiB の文字に繰り返しの正規表現を当てると、実行環境によっては読み切れない）。
 */
export function decodeStrictBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0) return null
  let pad = 0
  if (text.endsWith('==')) pad = 2
  else if (text.endsWith('=')) pad = 1
  const body = text.length - pad
  for (let i = 0; i < body; i++) if (!isBase64Char(text.charCodeAt(i))) return null
  try {
    const binary = atob(text)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** 道具で画像を上げられる種類（R19）。経路の `ATTACHMENT_KINDS` と同じ。 */
export const UPLOAD_IMAGE_KINDS = ['doc', 'slides'] as const

export const UPLOAD_IMAGE_DESCRIPTION =
  'Uploads an image to a document or a slide deck, so that you can show it with doc_edit or slides_edit. Send the image bytes as base64 in ' +
  '"data" (only the base64 characters, no "data:" prefix, no spaces or line breaks). PNG, JPEG, GIF, WebP or AVIF; ' +
  'the type is read from the bytes. SVG is not accepted. ' +
  `Up to ${MCP_IMAGE_MAX_BYTES / 1024 / 1024} MiB per image here. For large images (up to ` +
  `${ATTACHMENT_MAX_BYTES / 1024 / 1024} MiB) use the upload_file ticket path instead: send "sha256" and ` +
  '"size_bytes" to upload_file and run the returned command. ' +
  'You need to be able to edit it and the "artifacts:write" permission. While it is shared through a public ' +
  'link, images cannot be uploaded to it. Uploading the same bytes again returns the same id.\n' +
  'Then point to the image as ![alt text](attachment:ID) (the answer gives "markdown" to paste): in doc_edit ' +
  'Markdown, or in the "image" slot with slides_edit. An image works only in the document or deck you uploaded it ' +
  'to. Uploading alone changes nothing. Boards and sheets are not supported.'

/** 添付の経路を、呼んだエージェントとして通す。 */
async function callAttachmentRoute(
  ctx: ToolContext,
  id: string,
  bytes: Uint8Array,
  name: string | undefined,
  routes: Hono<AppEnv>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const inner = new Hono<AppEnv>()
  inner.use('*', async (c, next) => {
    c.set('db', ctx.db)
    c.set('person', ctx.caller)
    await next()
  })
  inner.route('/', routes)
  const query = name === undefined ? '' : `?name=${encodeURIComponent(name)}`
  const res = await inner.request(
    `http://internal/artifacts/${id}/attachments${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
      body: bytes,
    },
    ctx.env,
    ctx.executionCtx,
  )
  let body: Record<string, unknown> = {}
  try {
    const value = (await res.json()) as unknown
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) body = value as Record<string, unknown>
  } catch {
    body = {}
  }
  return { status: res.status, body }
}

/** 経路の断りを、道具の断りにする（本文はサーバーの文だけ）。公開共有中は、道具の言葉で言い直す。 */
function fromRoute(result: { status: number; body: Record<string, unknown> }): ToolOutcome {
  const { error, message, fix } = result.body
  if (error === 'approval_required') {
    return fail(
      API_STATUS.forbidden,
      apiError(
        'publicly_shared',
        'This is shared through a public link, so agents cannot upload images to it.',
        'Ask a person to add the image in the app, or to stop the public link first.',
      ),
    )
  }
  // 上限で断った答え（TC-4）は、どの上限か・数を、そのまま渡す（画面と同じ本文）。
  if (error === 'limit_reached' && typeof message === 'string') {
    const { limit, max, used, kind } = result.body
    return fail(result.status, {
      ...apiError(error, message, typeof fix === 'string' ? fix : undefined),
      limit,
      ...(typeof max === 'number' ? { max } : {}),
      ...(typeof used === 'number' ? { used } : {}),
      ...(typeof kind === 'string' ? { kind } : {}),
    } as ReturnType<typeof apiError>)
  }
  if (typeof error === 'string' && typeof message === 'string') {
    return fail(result.status, apiError(error, message, typeof fix === 'string' ? fix : undefined))
  }
  return fail(
    result.status >= 400 ? result.status : API_STATUS.unavailable,
    apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
  )
}

/** markdown の見本に入れる代替の文字（角かっこと改行を外す。見本だけで、文書には書かない）。 */
const altText = (alt: string | undefined) => (alt ?? 'image').replace(/[[\]\r\n\\]/g, ' ').trim() || 'image'

export function createUploadImageTool(routes: Hono<AppEnv> = attachmentRoutes) {
  return defineTool({
    name: 'upload_image',
    title: 'Upload an image to a document or a slide deck',
    description: UPLOAD_IMAGE_DESCRIPTION,
    kind: 'write',
    scope: 'artifacts:write',
    input: z.strictObject({
      id: z.string().regex(TOOL_ID_PATTERN).describe('The document or slide deck id.'),
      data: z
        .string()
        .min(1)
        .max(MCP_IMAGE_MAX_BASE64_CHARS)
        .describe('The image bytes as base64 (no "data:" prefix, no spaces or line breaks).'),
      file_name: z.string().min(1).max(ATTACHMENT_NAME_MAX).optional().describe('Optional. The file name to keep.'),
      alt: z
        .string()
        .max(MCP_IMAGE_ALT_MAX)
        .optional()
        .describe('Optional. Alt text for the "markdown" in the answer (what the image shows).'),
    }),
    async run(args, ctx) {
      const bytes = decodeStrictBase64(args.data)
      if (bytes === null) {
        return invalid(
          'invalid_base64',
          '"data" is not base64.',
          'Send only the base64 characters (A-Z, a-z, 0-9, +, / and = at the end), without "data:" or line breaks.',
        )
      }
      if (bytes.byteLength > MCP_IMAGE_MAX_BYTES) {
        return fail(
          API_STATUS.tooLarge,
          apiError(
            'image_too_large_for_tool',
            `Images uploaded by a tool can be up to ${MCP_IMAGE_MAX_BYTES / 1024 / 1024} MiB.`,
            'Make the image smaller, or ask a person to add it in the app.',
          ),
        )
      }
      // 文書だけ。種類は、その文書を読める人にだけ見せる（読めなければ、無いと同じ答え）。
      const { decision, extras } = await authorizeWith(
        ctx.db,
        ctx.caller,
        args.id,
        'artifact.read',
        ctx.now(),
        ctx.db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, args.id)).limit(1),
      )
      if (!decision.ok) return denied(decision)
      if (!(UPLOAD_IMAGE_KINDS as readonly string[]).includes(extras[0][0]?.kind ?? '')) {
        return invalid(
          'not_a_document',
          'upload_image adds images to documents and slide decks only.',
          'For a board or a sheet, ask a person to add the image in the app.',
        )
      }
      const res = await callAttachmentRoute(ctx, args.id, bytes, args.file_name, routes)
      if (res.status !== 201 && res.status !== 200) return fromRoute(res)
      const attachmentId = typeof res.body.id === 'string' ? res.body.id : null
      if (attachmentId === null) return fromRoute({ status: API_STATUS.unavailable, body: {} })
      return ok({
        id: args.id,
        attachment_id: attachmentId,
        markdown: `![${altText(args.alt)}](attachment:${attachmentId})`,
        media_type: res.body.mediaType,
        size_bytes: res.body.sizeBytes,
        // 同じ中身が、この文書にもうあった（新しくは足していない）。
        ...(res.status === 200 ? { already_uploaded: true } : {}),
      })
    },
  })
}

export const uploadImage = createUploadImageTool()
