// 文書にファイル（動画・PDF・そのほか。画像も受ける）を上げる経路（TD-1。SPEC_files_v02 の 6.1）。
// 中身の決まりは全部 lib/file-upload.ts の芯（`checkFile`・`ingestFile`）。ここは、権限と、HTTP の形だけ。
// TD-6 の券の道（`PUT /mcp/upload`）も、同じ芯を呼ぶ。
//
//   POST /api/artifacts/:id/files/check   { sha256, sizeBytes, name }
//        → 200 { exists: true, id, mediaType, sizeBytes, name? }  この文書に同じ中身がもうある（上げなくてよい）
//        → 200 { exists: false }                                 上げてよい
//        → 403 limit_reached / 413 / 415（名前で断る分）/ 404 / 422
//   PUT  /api/artifacts/:id/files?name=<名前>
//        Content-Length（必須）、X-Content-SHA256: <16進64字>（必須）。本文はファイルのバイト列そのもの
//        → 201 { id, mediaType, sizeBytes, name? }（同じ中身の行がもうあれば 200。名前は最初のまま）
//        → 411 / 413 / 415 / 422 hash_mismatch・size_mismatch / 403 limit_reached / 404 / 409 / 503
//
// 決まり:
// - 権限は今の添付と同じ（`content.edit`。API キー・OAuth は `artifacts:write`、公開共有中は承認が要るので断る）。
//   無い・権限が無いは 404。
// - **画像が来たら、画像として行を足す**（種類は中身で決まる。上限は画像の 10 MiB。スライドのデッキには画像だけ）。
//   画像の決まり（種類・上限・ID）は今の画像の経路と同じ。答えに名前は付けない。
// - 頻度の制限: `PUT` は `RL_UPLOAD`（無い配置は `RL_WRITE`。lib/write-limit.ts の `uploadLimit`）。`check` は上げないので
//   `RL_WRITE`。書き込み止め・CSRF の守り・ログインは、app.ts の門が先にかける（芯も書き込み止めを見直す）。

import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { authorizeWith } from '../authz'
import { artifacts } from '../db/schema'
import { InputError, invalid, isId, notFound, readJsonObject } from '../lib/artifact-input'
import { type Sha256Sink, type UploadIo, type UploadTarget, checkFile, ingestFile } from '../lib/file-upload'
import { uploadLimit, writeLimit } from '../lib/write-limit'
import type { AppEnv, Bindings } from '../types'
import { refuse } from './artifacts'

type Ctx = Context<AppEnv>

/** 経路が外に頼るもの（テストが時計・R2・ハッシュ・待ちを差し替える）。 */
export interface FileRouteDeps {
  now: () => number
  bucket: (env: Bindings) => UploadIo['bucket']
  hasher?: () => Sha256Sink
  sleep?: (ms: number) => Promise<void>
}

export const FILE_ROUTE_DEPS: FileRouteDeps = { now: () => Date.now(), bucket: (env) => env.FILES }

/** 本文の `Content-Length`（10進の字だけ）。無い・読めないは null。 */
function declaredLength(c: Ctx): number | null {
  const raw = c.req.header('content-length')
  if (raw === undefined || !/^\s*\d{1,16}\s*$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

/** 上げる先を確かめる（本文を書ける人。無い・権限が無いは 404）。 */
async function target(
  c: Ctx,
  deps: FileRouteDeps,
  id: string,
): Promise<{ target: UploadTarget } | { response: Response }> {
  const db = c.get('db')
  const person = c.get('person')
  const { decision, extras } = await authorizeWith(
    db,
    person,
    id,
    'content.edit',
    deps.now(),
    db.select({ kind: artifacts.kind, orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
  )
  if (!decision.ok) return { response: refuse(c, decision) }
  const row = extras[0][0]
  if (!row) return { response: notFound(c) }
  return { target: { artifactId: id, orgId: row.orgId, kind: row.kind, createdBy: person.userId } }
}

const io = (c: Ctx, deps: FileRouteDeps): UploadIo => ({
  env: c.env,
  db: c.get('db'),
  bucket: deps.bucket(c.env),
  now: deps.now,
  ...(deps.hasher ? { hasher: deps.hasher } : {}),
  ...(deps.sleep ? { sleep: deps.sleep } : {}),
})

export function createFileRoutes(deps: FileRouteDeps = FILE_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.post('/artifacts/:id/files/check', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    // 本文は 16 KiB まで（越えると 413。API.md の決まり。読み過ぎない）。
    let input: Record<string, unknown> | null = null
    try {
      input = await readJsonObject(c)
    } catch (err) {
      if (!(err instanceof InputError)) throw err
      if (err.status === API_STATUS.tooLarge) return invalid(c, err)
    }
    if (
      !input ||
      typeof input.sha256 !== 'string' ||
      typeof input.sizeBytes !== 'number' ||
      (input.name !== undefined && input.name !== null && typeof input.name !== 'string')
    ) {
      return c.json(
        apiError(
          'invalid_body',
          'Send { sha256, sizeBytes, name } as JSON.',
          'sha256 is the SHA-256 of the file as 64 hexadecimal characters; sizeBytes is its size in bytes.',
        ),
        API_STATUS.unprocessable,
      )
    }
    const found = await target(c, deps, id)
    if ('response' in found) return found.response
    const out = await checkFile(io(c, deps), found.target, {
      sha256: input.sha256,
      sizeBytes: input.sizeBytes,
      name: (input.name as string | null | undefined) ?? null,
    })
    if (!out.ok) return c.json(out.body, out.status, out.headers)
    return c.json(out.exists ? { exists: true, ...out.file } : { exists: false })
  })

  app.put('/artifacts/:id/files', uploadLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const size = declaredLength(c)
    if (size === null) {
      return c.json(
        apiError(
          'length_required',
          'The request must say the size of the file (Content-Length).',
          'Send the file as the request body with its exact size (for example `curl -T FILE`).',
        ),
        411,
      )
    }
    const sha256 = c.req.header('x-content-sha256') ?? ''
    const found = await target(c, deps, id)
    if ('response' in found) return found.response
    const out = await ingestFile(
      io(c, deps),
      found.target,
      { sha256, sizeBytes: size, name: c.req.query('name') ?? null },
      c.req.raw.body,
    )
    if (!out.ok) return c.json(out.body, out.status, out.headers)
    return c.json(out.file, out.status)
  })

  return app
}

export const fileRoutes = createFileRoutes()
