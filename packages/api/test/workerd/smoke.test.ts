import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer } from './dev-server'

// 骨組みの確かめ（T1-1）。本物の workerd の上で、入口・束ね・静的ファイルがつながっていることを見る。
// あとの作業は、このフォルダに <名前>.test.ts を足す（例: auth.test.ts、room.test.ts、oauth.test.ts、mcp.test.ts）。

let server: DevServer
let stateDir: string

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')

beforeAll(async () => {
  // 定期実行の仕事（ごみ箱の削除など）は表を読むので、手元の D1 に移行を当ててから起動する
  // （db.test.ts と同じやり方。リモートには当てない。保存の場所は使い捨てのフォルダ）。
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-smoke-'))
  const applied = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', 'wrangler.jsonc', '--persist-to', stateDir],
    {
      cwd: API_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  )
  if (applied.exitCode !== 0)
    throw new Error(`wrangler d1 migrations apply failed:\n${applied.stdout}\n${applied.stderr}`)
  server = await startDevServer({ stateDir })
})

afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

describe('worker on workerd', () => {
  test('boots with every binding declared and answers /api/health', async () => {
    const res = await fetch(`${server.base}/api/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })

  test('API responses carry the security headers', async () => {
    const res = await fetch(`${server.base}/api/health`)
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('the page shell is served for the app paths, with its own security headers from _headers', async () => {
    for (const path of ['/', '/trash', '/d/some-id', '/b/some-id']) {
      const res = await fetch(`${server.base}${path}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      expect(html).toContain('<div id="root"></div>')
      expect(html).toContain('data-theme="u-c"')
      expect(html).not.toContain('%APP_')
      const csp = res.headers.get('content-security-policy') ?? ''
      expect(csp).toContain("script-src 'self'")
      expect(res.headers.get('x-frame-options')).toBe('DENY')
    }
  })

  test('the page shell has no inline script (CSP would block it)', async () => {
    const html = await (await fetch(`${server.base}/`)).text()
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const [, attrs, body] of scripts) {
      expect(attrs).toContain('src=')
      expect(body.trim()).toBe('')
    }
  })

  test('worker-first paths reach the worker, not the page shell', async () => {
    const api = await fetch(`${server.base}/api/artifacts`)
    expect(api.status).toBe(503)
    expect(((await api.json()) as { error: string }).error).toBe('login_unavailable')
    // OAuth の層（T1-8a1）が答える: トークンの無い /mcp は 401、発行元の案内は 200、GET の /oauth/token は 405。
    for (const [path, status] of [
      ['/mcp', 401],
      ['/.well-known/oauth-authorization-server', 200],
      ['/oauth/token', 405],
    ] as const) {
      const res = await fetch(`${server.base}${path}`)
      expect([path, res.status]).toEqual([path, status])
      expect(res.headers.get('content-type') ?? '').not.toContain('text/html')
    }
  })

  test('/s/* goes through the worker and falls back to the page shell', async () => {
    const res = await fetch(`${server.base}/s/some-token`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<div id="root"></div>')
    // 入口の安全のヘッダーが、Worker を通った応答に付いている。
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  // 直しの一覧の 63: 書体の道は Worker が先に受ける。本物の書体だけを長いキャッシュで返し、無い道は
  // 画面の殻ではなく、キャッシュなしの 404（本物の静的ファイルの束ねと run_worker_first で確かめる）。
  test('/fonts/*: a real font is served with the long cache; a missing one is a 404 that is not cached', async () => {
    const font = await fetch(`${server.base}/fonts/v1/inter/inter-latin-wght-normal.woff2`)
    expect(font.status).toBe(200)
    expect(font.headers.get('content-type') ?? '').not.toContain('text/html')
    expect(font.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000)
    const css = await fetch(`${server.base}/fonts/v1/fonts.css`)
    expect(css.status).toBe(200)
    expect(css.headers.get('content-type') ?? '').toContain('text/css')
    await css.arrayBuffer()
    for (const path of ['/fonts/v1/inter/missing.woff2', '/fonts/v0/old.woff2']) {
      const res = await fetch(`${server.base}${path}`, {
        headers: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'font' },
      })
      expect([path, res.status]).toEqual([path, 404])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.text()).not.toContain('<div id="root"></div>')
    }
  })

  // SPEC v04 10.2a の表の2: 無い /assets/… は、画面の殻ではなく、キャッシュなしの 404（本物の静的ファイルの層と
  // not_found_handling "none" で確かめる）。有る束ねのファイルは、静的ファイルの層が `_headers` の長いキャッシュで
  // 返す（Worker を通ると、`_headers` は付かず、安全のヘッダーの CSP も Worker の値になる。ここでは、殻の HTML が
  // 返らないことと、長いキャッシュが付くことを見る）。
  test('/assets/*: a real bundle file keeps the long cache; a missing one is a 404 that is not cached', async () => {
    const html = await (await fetch(`${server.base}/`)).text()
    const real = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
    expect(real).toBeDefined()
    const ok = await fetch(`${server.base}${real}`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type') ?? '').toContain('javascript')
    expect(ok.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    await ok.arrayBuffer()
    for (const [path, mode] of [
      ['/assets/index-OLDHASH.js', 'cors'],
      ['/assets/missing.css', 'no-cors'],
      ['/assets/index-OLDHASH.js', 'navigate'],
    ] as const) {
      const res = await fetch(`${server.base}${path}`, { headers: { 'Sec-Fetch-Mode': mode } })
      expect([path, mode, res.status]).toEqual([path, mode, 404])
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.text()).not.toContain('<div id="root"></div>')
    }
  })

  test('the scheduled handler runs every tick without error', async () => {
    for (const cron of ['* * * * *', '17 * * * *', '0 3 * * *']) {
      const res = await fetch(`${server.base}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(cron)}`)
      expect(res.status).toBe(200)
    }
  })
})
