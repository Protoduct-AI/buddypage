// `upload_file`（TD-6。SPEC_files_v02 の 7.1・6.4）: エージェントが、文書にファイル（動画・PDF・そのほか。画像も）を上げる。
//
// 2つの道:
// - `data`（base64。元の大きさで 5 MiB まで。決まりは `upload_image` と同じ）: その場で上げて、`markdown` を返す。
// - `sha256` と `size_bytes`: 券を返す（lib/upload-tickets.ts）。エージェントは、返った `curl` で `PUT /mcp/upload`
//   （mcp/upload.ts）に本文を送る。MCP の1通の上限（8 MiB。mcp/server.ts）を通らないので、95 MiB まで上げられる。
//
// 決まり:
// - 中身の決まりは全部、画面の `PUT /files` と同じ芯（lib/file-upload.ts の `checkFile`・`ingestFile`）。種類は中身の
//   頭のバイトで決まる。HTML・SVG・実行ファイルは断る。画像なら画像の決まり（10 MiB。スライドのデッキにも置ける）。
//   画像のほかは文書だけ（段1）。
// - 権限は `upload_image` と同じ（`content.edit`。`artifacts:write`。読めない人には「無い」。公開共有中は断る）。
// - `exists`（同じ文書に同じ中身の行がもうある）なら、券を出さずに、その行を返す（`already_uploaded`）。ほかの文書に
//   同じ中身があっても、上げるのは省かない（F4）。
// - 答えの `markdown` は、文書に置く1行（画像は `![名前](attachment:ID)`、ほかは `[名前](attachment:ID)`）。上げた
//   だけでは文書は変わらない（doc_edit で置く）。
// - `upload_image` は変えない（説明に、大きな画像は券の道を使う、と足しただけ）。

import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { authorizeWith } from '../../authz'
import { artifacts } from '../../db/schema'
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_NAME_MAX,
  FILE_MAX_BYTES,
  cleanUploadName,
  fileClassOf,
} from '../../lib/attachments'
import { type FileView, type UploadIo, type UploadTarget, checkFile, ingestFile } from '../../lib/file-upload'
import { UPLOAD_TICKET_TTL_MS, issueUploadTicket } from '../../lib/upload-tickets'
import { uploadAllowed } from '../../lib/write-limit'
import { attachmentMarkdown } from '../file-markdown'
import { type ToolContext, type ToolOutcome, defineTool, denied, fail, invalid, notFound, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'
import { MCP_UPLOAD_PATH } from '../upload'
import { MCP_IMAGE_MAX_BASE64_CHARS, MCP_IMAGE_MAX_BYTES, decodeStrictBase64 } from './upload-image'

const MIB = 1024 * 1024

/** `data` で上げられる元の大きさの上限（`upload_image` と同じ 5 MiB）。 */
export const MCP_FILE_DATA_MAX_BYTES = MCP_IMAGE_MAX_BYTES
/** 文書とデッキ（画像だけ）。 */
const UPLOAD_FILE_KINDS: readonly string[] = ['doc', 'slides']
/** `sha256` の形が違うときの、入口の型の断りの文（どう作るかの手がかりつき）。 */
export const SHA256_FORMAT_HINT =
  'Expected exactly 64 hexadecimal characters with no spaces, for example the first word printed by `shasum -a 256 FILE`.'

export const UPLOAD_FILE_DESCRIPTION =
  'Uploads a file (a video, a PDF, another file, or an image) to a document, so that you can place it with doc_edit. ' +
  'The type is decided from the bytes of the file, not from its name: MP4, MOV and WebM are videos, PDF is a PDF, ' +
  'PNG, JPEG, GIF, WebP and AVIF are images, and other files are offered for download. Web pages (HTML), SVG images ' +
  'and programs (for example .exe, .js, .sh) are refused. ' +
  `Up to ${FILE_MAX_BYTES / MIB} MiB per file (an organization's plan can allow less), images up to ` +
  `${ATTACHMENT_MAX_BYTES / MIB} MiB.\n` +
  'Two ways to send it:\n' +
  `1. "data": the bytes as base64 (only the base64 characters, no "data:" prefix, no spaces or line breaks), up to ` +
  `${MCP_FILE_DATA_MAX_BYTES / MIB} MiB. Use this if you cannot run shell commands.\n` +
  '2. "sha256" (the SHA-256 of the file, 64 hexadecimal characters, for example from `shasum -a 256 FILE`) and ' +
  '"size_bytes": the answer is an upload ticket with a "curl" command. Run it with the path of the file in place of ' +
  'FILE. The ticket works once, for 30 minutes, only for exactly those bytes and only for this document. Use this for ' +
  'large files, and for images larger than upload_image takes.\n' +
  'You need to be able to edit the document and the "artifacts:write" permission. While it is shared through a ' +
  'public link, files cannot be uploaded to it. Uploading alone changes nothing: put the returned "markdown" ' +
  '([name](attachment:ID), or ![name](attachment:ID) for an image) alone on its own line with doc_edit; it becomes a ' +
  'file block. An uploaded file works only in the document you uploaded it to. Slide decks take images only; boards ' +
  'and sheets take no files.'

/** 決まった ID・大きさ・名前の答え（`data` で上げた時と、もうあった時）。 */
function uploaded(artifact: string, file: FileView, sha256: string, name: string, already: boolean): ToolOutcome {
  const fileClass = fileClassOf(file.mediaType)
  return ok({
    artifact,
    id: file.id,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
    ...(file.name !== undefined ? { name: file.name } : {}),
    sha256,
    markdown: attachmentMarkdown(file.id, file.name ?? name, fileClass),
    ...(already ? { already_uploaded: true } : {}),
  })
}

const PUBLICLY_SHARED = () =>
  fail(
    API_STATUS.forbidden,
    apiError(
      'publicly_shared',
      'This is shared through a public link, so agents cannot upload files to it.',
      'Ask a person to add the file in the app, or to stop the public link first.',
    ),
  )

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

/** 芯の断りを、道具の断りにする（本文はそのまま。上限の数なども渡す）。 */
const refused = (out: { status: number; body: unknown }): ToolOutcome => fail(out.status, out.body as ApiErrorBody)

export const uploadFile = defineTool({
  name: 'upload_file',
  title: 'Upload a file to a document',
  description: UPLOAD_FILE_DESCRIPTION,
  kind: 'write',
  scope: 'artifacts:write',
  input: z.strictObject({
    artifact: z.string().regex(TOOL_ID_PATTERN).describe('The document id (or a slide deck id, for an image).'),
    name: z
      .string()
      .min(1)
      .max(ATTACHMENT_NAME_MAX)
      .describe(
        'The file name, with its ending (for example "report.pdf"). People see it and download the file with it.',
      ),
    data: z
      .string()
      .min(1)
      .max(MCP_IMAGE_MAX_BASE64_CHARS)
      .optional()
      .describe('The file bytes as base64 (up to 5 MiB). Leave out when you send "sha256" and "size_bytes".'),
    sha256: z
      .string()
      // 前後の空白は断る（そのまま、64 字の 16 進だけ）。大文字は受けて、小文字にして使う。
      .regex(/^[0-9a-fA-F]{64}$/, SHA256_FORMAT_HINT)
      .optional()
      .describe('The SHA-256 of the file (64 hexadecimal characters). With "size_bytes": get an upload ticket.'),
    size_bytes: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('The exact size of the file in bytes. With "sha256": get an upload ticket.'),
  }),
  async run(args, ctx) {
    const byData = args.data !== undefined
    const byTicket = args.sha256 !== undefined || args.size_bytes !== undefined
    if (byData === byTicket || (byTicket && (args.sha256 === undefined || args.size_bytes === undefined))) {
      return invalid(
        'invalid_arguments',
        'Send either "data", or both "sha256" and "size_bytes".',
        'Use "data" for files up to 5 MiB; for larger files send "sha256" and "size_bytes" and run the returned command.',
      )
    }
    const { decision, extras } = await authorizeWith(
      ctx.db,
      ctx.caller,
      args.artifact,
      'content.edit',
      ctx.now(),
      ctx.db
        .select({ kind: artifacts.kind, orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, args.artifact))
        .limit(1),
    )
    if (!decision.ok) return decision.outcome === 'needs_approval' ? PUBLICLY_SHARED() : denied(decision)
    const row = extras[0][0]
    if (!row) return notFound()
    if (!UPLOAD_FILE_KINDS.includes(row.kind)) {
      return invalid(
        'not_a_document',
        'upload_file adds files to documents (and images to slide decks) only.',
        'For a board or a sheet, ask a person to add the file in the app.',
      )
    }
    const target: UploadTarget = {
      artifactId: args.artifact,
      orgId: row.orgId,
      kind: row.kind,
      createdBy: ctx.caller.userId,
    }
    const io: UploadIo = { env: ctx.env, db: ctx.db, bucket: ctx.env.FILES, now: () => ctx.now() }
    const name = cleanUploadName(args.name)
    return byData ? fromData(ctx, io, target, args.data as string, name) : ticketFor(ctx, io, target, args, name)
  },
})

async function fromData(
  ctx: ToolContext,
  io: UploadIo,
  target: UploadTarget,
  data: string,
  name: string,
): Promise<ToolOutcome> {
  const bytes = decodeStrictBase64(data)
  if (bytes === null) {
    return invalid(
      'invalid_base64',
      '"data" is not base64.',
      'Send only the base64 characters (A-Z, a-z, 0-9, +, / and = at the end), without "data:" or line breaks.',
    )
  }
  if (bytes.byteLength > MCP_FILE_DATA_MAX_BYTES) {
    return fail(
      API_STATUS.tooLarge,
      apiError(
        'file_too_large_for_data',
        `Files sent in "data" can be up to ${MCP_FILE_DATA_MAX_BYTES / MIB} MiB.`,
        'Send "sha256" and "size_bytes" instead, and run the returned command to upload the file.',
      ),
    )
  }
  const limited = await rateLimited(ctx)
  if (limited) return limited
  const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes))
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
  const out = await ingestFile(io, target, { sha256, sizeBytes: bytes.byteLength, name }, body)
  if (!out.ok) return refused(out)
  return uploaded(target.artifactId, out.file, out.sha256, name, out.status === 200)
}

async function ticketFor(
  ctx: ToolContext,
  io: UploadIo,
  target: UploadTarget,
  args: { sha256?: string | undefined; size_bytes?: number | undefined },
  name: string,
): Promise<ToolOutcome> {
  const claim = { sha256: args.sha256 as string, sizeBytes: args.size_bytes as number, name }
  const checked = await checkFile(io, target, claim)
  if (!checked.ok) return refused(checked)
  // 形は入口の型が確かめ済み（前後の空白は無い）。大文字だけを小文字にする。
  const sha256 = claim.sha256.toLowerCase()
  if (checked.exists) return uploaded(target.artifactId, checked.file, sha256, name, true)
  const at = ctx.now()
  const ticket = await issueUploadTicket(
    ctx.db,
    ctx.caller,
    target.artifactId,
    { fileName: name, contentHash: sha256, sizeBytes: claim.sizeBytes },
    at,
  )
  const url = `${ctx.origin}${MCP_UPLOAD_PATH}`
  const authorization = `Bearer ${ticket.token}`
  return ok({
    artifact: target.artifactId,
    name,
    sha256,
    sizeBytes: claim.sizeBytes,
    upload: {
      method: 'PUT',
      url,
      headers: { Authorization: authorization, 'Content-Length': String(claim.sizeBytes) },
      expires_at: new Date(ticket.expiresAt).toISOString(),
      curl: `curl -fsS -T "FILE" -H "Authorization: ${authorization}" ${url}`,
    },
    next:
      'Run the "curl" command with the path of the file in place of FILE (or send the file bytes as the body of a ' +
      `PUT to "url" with these headers). The ticket works once, within ${UPLOAD_TICKET_TTL_MS / 60000} minutes, ` +
      'and only for the exact bytes you described. The answer is JSON with "id" and "markdown"; put "markdown" alone ' +
      'on its own line with doc_edit. If the upload fails, call upload_file again for a new ticket.',
  })
}

/** `data` の道も、ファイルを上げる頻度の制限（`RL_UPLOAD`。券の道と同じ枠）で数える。 */
async function rateLimited(ctx: ToolContext): Promise<ToolOutcome | null> {
  const verdict = await uploadAllowed(ctx.env, ctx.caller.userId)
  if (verdict === 'ok') return null
  if (verdict === 'limited') {
    return fail(
      API_STATUS.tooMany,
      apiError('rate_limited', 'Too many uploads in a short time.', 'Wait a minute, then try again.'),
    )
  }
  return fail(
    API_STATUS.unavailable,
    apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
  )
}
