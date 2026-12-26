// 中身の Worker（SPEC v07 4.1・4.2）。**決まったファイルとヘッダーだけを配る。**
//
// - 配るのは `/runner.html`、`/pdf.html`、`/slide.html`、`/lib/<名前>.<中身の印>.js`（runner・react・sucrase・mermaid・
//   pdfjs・pdfjs-worker・slide）と、pdf.js の付属のファイル（`/pdfjs/…`。src/pdf/files.ts の一覧のものだけ）と、書体
//   （`/fonts/v<番号>/…`。src/slide/fonts.ts の形で、組む時に写したものだけ）。ほかの道は全部 404。
//   ファイルは静的ファイルの束ね（ASSETS。`dist/public`）から読む。静的ファイルの層は、いつもこの Worker が先に受ける
//   （wrangler.jsonc の `run_worker_first: true`）。
// - 利用者のデータは通らない。ログイン・cookie・D1・R2・KV のつなぎを持たない。依頼のヘッダーをログに残さない
//   （console に何も出さない。wrangler.jsonc で observability を切る。セルフホストの手順書の V5）。
// - GET・HEAD だけ。問い（`?…`）のある道は 404（決まったファイルの、決まった道だけ）。
// - 設定がおかしい（config.ts）・依頼の宛先が CONTENT_ORIGIN でないときは、断る。

import { type ContentEnv, readConfig } from './config'
import {
  fontHeaders,
  libHeaders,
  pdfHeaders,
  pdfjsAssetHeaders,
  plainHeaders,
  runnerHeaders,
  slideHeaders,
} from './headers'
import { pdfjsAssetPaths } from './pdf/files'
import { PDF_PATH } from './pdf/protocol'
import { RUNNER_PATH } from './protocol'
import { FONT_PATH } from './slide/fonts'
import { SLIDE_PATH } from './slide/protocol'

/** 配る束の名前。 */
export const LIB_NAMES = ['runner', 'react', 'sucrase', 'mermaid', 'pdfjs', 'pdfjs-worker', 'slide'] as const
export type LibName = (typeof LIB_NAMES)[number]

/** 束の道: `/lib/<名前>.<中身の SHA-256 の頭 16 字>.js`。 */
export const LIB_PATH = new RegExp(`^/lib/(${LIB_NAMES.join('|')})\\.[0-9a-f]{16}\\.js$`)

/** pdf.js の付属のファイルの道（一覧で固定。src/pdf/files.ts）。 */
export const PDFJS_ASSET_PATHS: ReadonlySet<string> = new Set(pdfjsAssetPaths())

const text = (status: number, body: string, extra?: Record<string, string>) => {
  const headers = plainHeaders()
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v)
  return new Response(body, { status, headers })
}

export const notFound = () => text(404, 'Not found\n')

async function serveAsset(request: Request, env: ContentEnv, path: string, headers: Headers): Promise<Response> {
  const url = new URL(request.url)
  url.pathname = path
  url.search = ''
  // 静的ファイルの層には、道と、確かめの印だけを渡す（cookie などの依頼のヘッダーは渡さない）。
  const forward = new Headers()
  const inm = request.headers.get('If-None-Match')
  if (inm !== null) forward.set('If-None-Match', inm)
  const res = await env.ASSETS.fetch(new Request(url, { method: request.method, headers: forward }))
  if (res.status !== 200 && res.status !== 304) {
    await res.body?.cancel()
    return notFound()
  }
  const etag = res.headers.get('ETag')
  if (etag !== null) headers.set('ETag', etag)
  const body = request.method === 'HEAD' || res.status === 304 ? null : res.body
  if (body === null) await res.body?.cancel()
  return new Response(body, { status: res.status, headers })
}

export async function handle(request: Request, env: ContentEnv): Promise<Response> {
  const config = readConfig(env)
  // 中身の説明は出さない（設定の名前を、だれにでも見せる必要は無い）。直すのは置いた人。
  if (!config.ok) return text(503, 'This content server is not configured.\n')

  const url = new URL(request.url)
  if (url.origin !== config.config.contentOrigin) return text(421, 'Misdirected request\n')
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return text(405, 'Method not allowed\n', { Allow: 'GET, HEAD' })
  // `?` だけ（url.search は空になる）も断る。
  if (url.search !== '' || request.url.split('#')[0]?.includes('?')) return notFound()

  if (url.pathname === RUNNER_PATH) return serveAsset(request, env, RUNNER_PATH, runnerHeaders(config.config))
  if (url.pathname === PDF_PATH) return serveAsset(request, env, PDF_PATH, pdfHeaders(config.config))
  if (url.pathname === SLIDE_PATH) return serveAsset(request, env, SLIDE_PATH, slideHeaders(config.config))
  if (LIB_PATH.test(url.pathname)) return serveAsset(request, env, url.pathname, libHeaders())
  if (PDFJS_ASSET_PATHS.has(url.pathname))
    return serveAsset(request, env, url.pathname, pdfjsAssetHeaders(url.pathname))
  if (FONT_PATH.test(url.pathname)) return serveAsset(request, env, url.pathname, fontHeaders(url.pathname))
  return notFound()
}

export default {
  fetch(request: Request, env: ContentEnv): Promise<Response> {
    return handle(request, env)
  },
}
