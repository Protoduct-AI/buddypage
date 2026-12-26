// エージェントの券で上げる道 `PUT /mcp/upload`（TD-6。SPEC_files_v02 の 6.4・9.2 の F6・F11）。
//
//   PUT /mcp/upload
//     Authorization: Bearer bpu_<券>     Content-Length（必須）
//     本文: ファイルのバイト列そのもの（`curl -T FILE`）
//     → 201 { id, mediaType, sizeBytes, name?, sha256, markdown }（同じ中身の行がもうあれば 200）
//     → 401（券が無い・違う・出したエージェントが切れた）/ 410（期限切れ・使用済み）/ 411 / 413 / 415 / 422 /
//       403（公開共有中・組織がエージェントを切った・上限）/ 404 / 409 / 429 / 503
//
// 決まり:
// - OAuth の層（oauth/provider.ts）が、`/mcp/upload` だけをここに渡す（券は OAuth の券でも API キーでもないので、
//   `/mcp` の守りの前で分ける）。cookie を見ない。CORS のヘッダーを返さない（ブラウザーからは使えない）。
// - 券は URL に入れない（Workers の記録は URL を残す）。記録（console）にも、券・名前・ハッシュを出さない。
// - 使う時に確かめ直す: 期限、まだ使っていない、利用者と鍵・許可がまだ有効（判定が、保存してある鍵・許可の行を見る）、
//   文書をまだ編集できる（`content.edit`）、組織がエージェントを切っていない、公開リンクで共有中でない、書き込み止めでない。
// - 中身は画面の `PUT /files` と同じ芯（lib/file-upload.ts の `ingestFile`）を通す（決まりを2つに書かない）。申告の
//   ハッシュ・大きさ・名前は、券の行の値。画像なら画像の決まり（10 MiB。スライドのデッキにも置ける）。
// - 券の印は、確かめ終えて本文を読む直前に付ける（照合つきの1文）。そこから先で失敗しても、券は使ったことになる。
// - 頻度の制限は、画面の道と同じ `RL_UPLOAD`（券を出した人の枠）。

import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { authorizeWith, denyResponse } from '../authz'
import { primaryDb } from '../db/client'
import { artifacts } from '../db/schema'
import { type Sha256Sink, type UploadIo, ingestFile } from '../lib/file-upload'
import { UPLOAD_TICKET_PREFIX, claimUploadTicket, findUploadTicket } from '../lib/upload-tickets'
import { uploadAllowed } from '../lib/write-limit'
import type { Bindings } from '../types'
import { attachmentMarkdown } from './file-markdown'

/** 道（OAuth の層が、この道だけをここに渡す）。 */
export const MCP_UPLOAD_PATH = '/mcp/upload'

export interface McpUploadOptions {
  now?: () => number
  bucket?: (env: Bindings) => UploadIo['bucket']
  hasher?: () => Sha256Sink
  sleep?: (ms: number) => Promise<void>
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

const NO_TICKET = () =>
  json(
    API_STATUS.unauthorized,
    apiError(
      'invalid_ticket',
      'This upload ticket is not valid.',
      'Call upload_file with "sha256" and "size_bytes" to get a new ticket, then send the file with the returned command.',
    ),
    { 'WWW-Authenticate': 'Bearer' },
  )

const GONE = (why: 'expired' | 'used') =>
  json(
    410,
    why === 'expired'
      ? apiError(
          'ticket_expired',
          'This upload ticket has expired (tickets last 30 minutes). Nothing was added.',
          'Call upload_file again to get a new ticket.',
        )
      : apiError(
          'ticket_used',
          'This upload ticket was already used (a ticket works once). Nothing more was added.',
          'Call upload_file again to get a new ticket.',
        ),
  )

/** 本文の `Content-Length`（10進の字だけ）。無い・読めないは null。 */
function declaredLength(request: Request): number | null {
  const raw = request.headers.get('content-length')
  if (raw === null || !/^\s*\d{1,16}\s*$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

/** `Authorization: Bearer bpu_…` の券（無い・形が違うは null）。 */
function bearerTicket(request: Request): string | null {
  const raw = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)\s*$/i.exec(raw)
  const token = match?.[1] ?? ''
  return token.startsWith(UPLOAD_TICKET_PREFIX) ? token : null
}

export function createMcpUpload(options: McpUploadOptions = {}) {
  const now = options.now ?? (() => Date.now())
  const bucketOf = options.bucket ?? ((env: Bindings) => env.FILES)
  return {
    async fetch(request: Request, env: Bindings, _ctx: ExecutionContext): Promise<Response> {
      if (request.method.toUpperCase() !== 'PUT') {
        return json(
          405,
          apiError('method_not_allowed', 'Send the file with PUT.', 'Use the command that upload_file returned.'),
          { Allow: 'PUT' },
        )
      }
      const token = bearerTicket(request)
      if (token === null) return NO_TICKET()
      if (env.WRITE_FREEZE === '1') {
        return json(
          API_STATUS.unavailable,
          apiError('maintenance', 'Changes are paused for maintenance.', 'Try again in a few minutes.'),
          { 'Retry-After': '300' },
        )
      }
      const size = declaredLength(request)
      if (size === null) {
        return json(
          411,
          apiError(
            'length_required',
            'The request must say the size of the file (Content-Length).',
            'Send the file as the request body with its exact size (for example `curl -T FILE`).',
          ),
        )
      }

      const db = primaryDb(env.DB)
      const at = now()
      const ticket = await findUploadTicket(db, token)
      if (!ticket) return NO_TICKET()
      if (ticket.usedAt !== null) return GONE('used')
      if (ticket.expiresAt <= at) return GONE('expired')
      if (size !== ticket.sizeBytes) {
        return json(
          API_STATUS.unprocessable,
          apiError(
            'size_mismatch',
            'The file is not the size that was given to upload_file. Nothing was saved.',
            'Send the same file you described to upload_file, or call upload_file again with its exact size and SHA-256.',
          ),
        )
      }

      const verdict = await uploadAllowed(env, ticket.agent.userId)
      if (verdict === 'unavailable') {
        console.warn('mcp upload refused: rate_limit_unavailable')
        return json(
          API_STATUS.unavailable,
          apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
        )
      }
      if (verdict === 'limited') {
        return json(
          API_STATUS.tooMany,
          apiError('rate_limited', 'Too many uploads in a short time.', 'Wait a minute, then try again.'),
          { 'Retry-After': '60' },
        )
      }

      // 出したエージェントとして、今、この文書を書けるか（鍵・許可・利用者・役割・組織の設定・公開共有）。
      const { decision, extras } = await authorizeWith(
        db,
        ticket.agent,
        ticket.artifactId,
        'content.edit',
        at,
        db
          .select({ kind: artifacts.kind, orgId: artifacts.orgId })
          .from(artifacts)
          .where(eq(artifacts.id, ticket.artifactId))
          .limit(1),
      )
      if (!decision.ok) {
        if (decision.outcome === 'needs_approval') {
          return json(
            API_STATUS.forbidden,
            apiError(
              'publicly_shared',
              'This is shared through a public link, so agents cannot upload files to it. Nothing was added.',
              'Ask a person to add the file in the app, or to stop the public link first.',
            ),
          )
        }
        const { status, body } = denyResponse(decision)
        return json(status, body)
      }
      const row = extras[0][0]
      if (!row) return json(API_STATUS.notFound, apiError('not_found', 'There is nothing at this address.'))

      if (!(await claimUploadTicket(db, ticket.id, at))) return GONE('used')

      const out = await ingestFile(
        {
          env,
          db,
          bucket: bucketOf(env),
          now,
          ...(options.hasher ? { hasher: options.hasher } : {}),
          ...(options.sleep ? { sleep: options.sleep } : {}),
        },
        { artifactId: ticket.artifactId, orgId: row.orgId, kind: row.kind, createdBy: ticket.agent.userId },
        { sha256: ticket.contentHash, sizeBytes: ticket.sizeBytes, name: ticket.fileName },
        request.body,
      )
      if (!out.ok) return json(out.status, out.body, out.headers)
      return json(out.status, {
        ...out.file,
        sha256: out.sha256,
        markdown: attachmentMarkdown(out.file.id, out.file.name ?? ticket.fileName, out.fileClass),
      })
    },
  }
}

export const mcpUpload = createMcpUpload()
