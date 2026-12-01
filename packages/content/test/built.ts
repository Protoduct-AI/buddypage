// テストの用意: 束を1回だけ作り（同じプロセスの中で）、dist/public を静的ファイルの層の代わりにする。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { type BuildMeta, build, PUBLIC } from '../build'
import type { ContentEnv } from '../src/config'

let built: Promise<BuildMeta> | null = null
export const ensureBuilt = () => {
  built ??= build()
  return built
}

/** 静的ファイルの層の代わり（Cloudflare の ASSETS と同じく、ETag と If-None-Match の 304 を返す）。届いた依頼を残す。 */
export function fakeAssets() {
  const seen: Request[] = []
  return {
    seen,
    async fetch(request: Request): Promise<Response> {
      seen.push(request)
      const path = normalize(decodeURIComponent(new URL(request.url).pathname))
      const file = join(PUBLIC, path)
      if (!file.startsWith(PUBLIC) || !existsSync(file) || path.endsWith('/'))
        return new Response('nope', { status: 404 })
      const data = readFileSync(file)
      const etag = `"${createHash('sha256').update(data).digest('hex').slice(0, 32)}"`
      if (request.headers.get('If-None-Match') === etag)
        return new Response(null, { status: 304, headers: { ETag: etag } })
      return new Response(request.method === 'HEAD' ? null : data, {
        headers: { ETag: etag, 'Content-Type': 'application/octet-stream', 'Set-Cookie': 'x=1' },
      })
    },
  }
}

export const CONTENT = 'https://content.example.net'
export const APP = 'https://app.example.com'
export const APP2 = 'https://staging.example.com'

export function env(over: Partial<ContentEnv> = {}): ContentEnv & { ASSETS: ReturnType<typeof fakeAssets> } {
  return { ASSETS: fakeAssets(), CONTENT_ORIGIN: CONTENT, APP_ORIGINS: `${APP} ${APP2}`, ...over } as never
}
