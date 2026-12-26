// 中身の Worker の応答（SPEC v07 4.2 のヘッダーを1つずつ、決まったファイル以外は 404、設定の断り）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type BuildMeta, PUBLIC } from '../build'
import { PERMISSIONS_POLICY } from '../src/headers'
import { handle } from '../src/worker'
import { APP, APP2, CONTENT, ensureBuilt, env } from './built'

let meta: BuildMeta
const lib = (name: string) => {
  const f = meta.files.find((x) => x.name === name)
  if (!f) throw new Error(`no ${name}`)
  return f.path
}
beforeAll(async () => {
  meta = await ensureBuilt()
}, 120_000)

const get = (path: string, init: RequestInit = {}, e = env()) => handle(new Request(`${CONTENT}${path}`, init), e)

/** 4.2 の CSP の並び（本体のオリジンは2つ並べた形）。 */
const EXPECTED_DIRECTIVES = [
  'sandbox allow-scripts',
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${CONTENT}/lib/`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  `font-src ${CONTENT}/fonts/`,
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  `frame-ancestors ${APP} ${APP2}`,
]

describe('runner.html のヘッダー（4.2。1つずつ）', () => {
  let res: Response
  let csp: string[]
  beforeAll(async () => {
    res = await get('/runner.html')
    csp = (res.headers.get('Content-Security-Policy') ?? '').split('; ')
  })

  test('200 で、HTML', () => {
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
  })
  test('CSP は 4.2 の文字のとおり（並びも同じ）', () => {
    expect(res.headers.get('Content-Security-Policy')).toBe(EXPECTED_DIRECTIVES.join('; '))
  })
  test.each(EXPECTED_DIRECTIVES.map((d) => [d.split(' ')[0] ?? d, d]))('CSP の %s', (name, directive) => {
    expect(csp.filter((d) => d.split(' ')[0] === name)).toEqual([directive])
  })
  test('CSP に、4.2 に無い項目が無い', () => {
    expect(csp.length).toBe(EXPECTED_DIRECTIVES.length)
  })
  test('CSP の sandbox は allow-scripts だけ（allow-same-origin・allow-forms・allow-popups などを付けない）', () => {
    expect(csp[0]).toBe('sandbox allow-scripts')
  })
  test("'unsafe-inline'・'unsafe-eval' は、script-src と style-src（inline だけ）の外に無い", () => {
    for (const d of csp) {
      if (d.startsWith('script-src') || d.startsWith('style-src')) continue
      expect(d).not.toContain("'unsafe-")
    }
    expect(csp.find((d) => d.startsWith('style-src'))).not.toContain("'unsafe-eval'")
  })
  test('frame-ancestors は本体のオリジンだけ（* も中身のオリジンも無い）', () => {
    const fa = csp.find((d) => d.startsWith('frame-ancestors')) ?? ''
    expect(fa.split(' ').slice(1)).toEqual([APP, APP2])
  })
  test('X-Content-Type-Options: nosniff', () => {
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
  test('Referrer-Policy: no-referrer', () => {
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
  })
  test('X-DNS-Prefetch-Control: off', () => {
    expect(res.headers.get('X-DNS-Prefetch-Control')).toBe('off')
  })
  test('Permissions-Policy: 機能を全部空に。Chromium が知らない3項目は書かない', () => {
    const pp = res.headers.get('Permissions-Policy') ?? ''
    expect(pp).toBe(PERMISSIONS_POLICY)
    const items = pp.split(', ')
    for (const item of items) expect(item).toMatch(/^[a-z-]+=\(\)$/)
    for (const name of ['camera', 'microphone', 'geolocation', 'clipboard-write', 'clipboard-read', 'payment', 'usb'])
      expect(items).toContain(`${name}=()`)
    for (const name of ['ambient-light-sensor', 'battery', 'web-share']) expect(pp).not.toContain(name)
  })
  test('Cross-Origin-Opener-Policy: same-origin', () => {
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
  })
  test('Cache-Control: no-cache（中の束の道が変わりうる）', () => {
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
  })
  test('cookie を付けない・CORS を開かない（静的ファイルの層のヘッダーを写さない）', () => {
    expect(res.headers.get('Set-Cookie')).toBeNull()
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
  test('ヘッダーは、決まったものだけ', () => {
    expect([...res.headers.keys()].sort()).toEqual(
      [
        'cache-control',
        'content-security-policy',
        'content-type',
        'cross-origin-opener-policy',
        'etag',
        'permissions-policy',
        'referrer-policy',
        'x-content-type-options',
        'x-dns-prefetch-control',
        'x-robots-tag',
      ].sort(),
    )
  })
  test('中身は、作った runner.html（runner の束を、版の印つきの道で読む）', async () => {
    const html = await res.text()
    expect(html).toContain(`<script src="${lib('runner')}"></script>`)
    expect(html).not.toContain('__RUNNER_JS__')
  })
})

describe('束（/lib/…）のヘッダー', () => {
  test.each(['runner', 'react', 'sucrase', 'mermaid', 'pdfjs', 'pdfjs-worker', 'slide'])('%s', async (name) => {
    const res = await get(lib(name))
    expect(res.status).toBe(200)
    const h = res.headers
    expect(h.get('Content-Type')).toBe('text/javascript; charset=utf-8')
    expect(h.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(h.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
    expect(h.get('X-Content-Type-Options')).toBe('nosniff')
    expect(h.get('Referrer-Policy')).toBe('no-referrer')
    expect(h.get('X-DNS-Prefetch-Control')).toBe('off')
    expect(h.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
    expect(h.get('Set-Cookie')).toBeNull()
    expect(h.get('Access-Control-Allow-Origin')).toBeNull()
    expect((await res.arrayBuffer()).byteLength).toBe(meta.files.find((f) => f.name === name)?.bytes ?? -1)
  })
})

describe('決まったファイル以外は 404', () => {
  test('dist/public にあるのは、決まったファイルだけ（runner・PDF の枠・スライドの枠の HTML と束 10、pdf.js の付属のファイル 171、書体 253。どれも配れる）', async () => {
    const all: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true }))
        e.isDirectory() ? walk(join(dir, e.name)) : all.push(`/${relative(PUBLIC, join(dir, e.name))}`)
    }
    walk(PUBLIC)
    expect(all.sort()).toEqual(meta.files.map((f) => f.path).sort())
    // 10 = runner.html・pdf.html・slide.html と7つの束。171 = cMap 168・wasm 3（標準の書体は配らない。src/pdf/files.ts）。
    // 253 = 書体の woff2 250 と OFL.txt 3（fonts.css は配らない。src/slide/fonts.ts）。
    expect(all.length).toBe(10 + 171 + 253)
    for (const path of all) expect((await get(path)).status).toBe(200)
  })

  const paths = () => [
    '/',
    '/index.html',
    '/runner',
    '/runner.html/',
    '/RUNNER.html',
    '/runner.htm',
    '/%72unner.html',
    '/runner.html%00',
    '/lib',
    '/lib/',
    '/lib/react.js',
    '/lib/react.0000000000000000.js',
    '/lib/evil.0123456789abcdef.js',
    `/lib/${lib('react').split('/').pop()?.toUpperCase()}`,
    `/lib${lib('react')}`,
    `/lib/${lib('react').split('/').pop()}.map`,
    `/${lib('react').split('/').pop()}`,
    '/build-meta.json',
    '/../build-meta.json',
    '/favicon.ico',
    '/robots.txt',
    '/.well-known/security.txt',
    '/fonts/x.woff2',
    '/runner.html?x=1',
    '/runner.html?',
    `${lib('react')}?v=2`,
  ]
  test('並べた道が、全部 404（中身の説明も、静的ファイルの層の答えも出さない）', async () => {
    for (const path of paths()) {
      const res = await get(path)
      expect({ path, status: res.status }).toEqual({ path, status: 404 })
      expect(await res.text()).toBe('Not found\n')
      expect(res.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
  })
  test('GET・HEAD 以外は 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const res = await get('/runner.html', { method })
      expect(res.status).toBe(405)
      expect(res.headers.get('Allow')).toBe('GET, HEAD')
    }
  })
  test('HEAD は、同じヘッダーで中身なし', async () => {
    const res = await get('/runner.html', { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Security-Policy')).toBe(EXPECTED_DIRECTIVES.join('; '))
    expect(await res.text()).toBe('')
  })
  test('If-None-Match が合えば 304（ヘッダーは同じ）', async () => {
    const first = await get('/runner.html')
    const etag = first.headers.get('ETag') ?? ''
    expect(etag).not.toBe('')
    const res = await get('/runner.html', { headers: { 'If-None-Match': etag } })
    expect(res.status).toBe(304)
    expect(res.headers.get('Content-Security-Policy')).toBe(EXPECTED_DIRECTIVES.join('; '))
    expect(await res.text()).toBe('')
  })
  test('静的ファイルの層には、依頼の cookie などを渡さない（道と If-None-Match だけ）', async () => {
    const e = env()
    await get(
      '/runner.html',
      { headers: { Cookie: 'session=abc', Authorization: 'Bearer x', 'If-None-Match': '"q"', Referer: APP } },
      e,
    )
    const seen = e.ASSETS.seen[0]
    expect(seen).toBeDefined()
    expect([...(seen?.headers.keys() ?? [])]).toEqual(['if-none-match'])
  })
  test('CONTENT_ORIGIN でないホストへの依頼は 421', async () => {
    const res = await handle(new Request('https://other.example.net/runner.html'), env())
    expect(res.status).toBe(421)
    const res2 = await handle(new Request('http://content.example.net/runner.html'), env())
    expect(res2.status).toBe(421)
  })
})

// 検索よけ（SPEC_LP_v01 の 7.2・TW-4）: 中身の Worker の答えの全部に付ける。
describe('どの答えにも X-Robots-Tag: noindex, nofollow', () => {
  test('200（runner・束）、304、404、405、421、503', async () => {
    const first = await get('/runner.html')
    const answers: [string, Response][] = [
      ['runner', first],
      ['lib', await get(lib('react'))],
      ['304', await get('/runner.html', { headers: { 'If-None-Match': first.headers.get('ETag') ?? '' } })],
      ['404', await get('/nope')],
      ['405', await get('/runner.html', { method: 'POST' })],
      ['421', await handle(new Request('https://other.example.net/runner.html'), env())],
      ['503', await get('/runner.html', {}, env({ CONTENT_ORIGIN: undefined } as never))],
    ]
    for (const [name, res] of answers)
      expect({ name, robots: res.headers.get('X-Robots-Tag') }).toEqual({ name, robots: 'noindex, nofollow' })
    expect(answers.map(([, r]) => r.status)).toEqual([200, 200, 304, 404, 405, 421, 503])
  })
})

describe('設定がおかしいときは、全部を 503 で断る（起動を断る）', () => {
  const bad: [string, Record<string, string | undefined>][] = [
    ['CONTENT_ORIGIN が無い', { CONTENT_ORIGIN: undefined }],
    ['APP_ORIGINS が無い', { APP_ORIGINS: undefined }],
    ['APP_ORIGINS が空白だけ', { APP_ORIGINS: '   ' }],
    ['本体と中身が同じオリジン', { APP_ORIGINS: CONTENT }],
    ['並べた中に、中身のオリジン', { APP_ORIGINS: `${APP} ${CONTENT}` }],
    ['置き換え前の値', { CONTENT_ORIGIN: 'https://REPLACE_WITH_CONTENT_HOST' }],
    ['置き換え前の値（本体）', { APP_ORIGINS: 'REPLACE_WITH_APP_ORIGIN' }],
    ['道つき', { CONTENT_ORIGIN: `${CONTENT}/x` }],
    ['末尾の /', { APP_ORIGINS: `${APP}/` }],
    ['ワイルドカード', { APP_ORIGINS: 'https://*.example.com' }],
    ['*', { APP_ORIGINS: '*' }],
    ['手元でない http', { APP_ORIGINS: 'http://app.example.com' }],
    ['CSP を壊す文字', { APP_ORIGINS: `${APP};script-src` }],
    ['引用符', { APP_ORIGINS: `'self'` }],
    ['https でない', { CONTENT_ORIGIN: 'ftp://content.example.net' }],
    ['ユーザー名つき', { APP_ORIGINS: 'https://u@app.example.com' }],
  ]
  test.each(bad)('%s', async (_name, over) => {
    const res = await get('/runner.html', {}, env(over as never))
    expect(res.status).toBe(503)
    expect(res.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
    const body = await res.text()
    expect(body).not.toContain('CONTENT_ORIGIN')
    expect(body).not.toContain('APP_ORIGINS')
  })
  test('手元の http（localhost・127.0.0.1）は通す', async () => {
    const res = await handle(
      new Request('http://127.0.0.1:8789/runner.html'),
      env({ CONTENT_ORIGIN: 'http://127.0.0.1:8789', APP_ORIGINS: 'http://localhost:8787' }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Security-Policy')).toContain('frame-ancestors http://localhost:8787')
    expect(res.headers.get('Content-Security-Policy')).toContain(
      "script-src 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:8789/lib/",
    )
  })
  test('同じ本体のオリジンを2回書いても、1つにまとめる', async () => {
    const res = await get('/runner.html', {}, env({ APP_ORIGINS: `${APP}  ${APP}` }))
    expect(res.headers.get('Content-Security-Policy')).toEndWith(`frame-ancestors ${APP}`)
  })
})
