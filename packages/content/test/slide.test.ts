// スライドの枠（/slide.html）・書体（/fonts/…）・知らせの形（SPEC_slides_ext_v02 の 6.2・8.2・8.3、TG-4）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type BuildMeta, FONTS_SRC, PUBLIC } from '../build'
import { fontCssProblems } from '../src/bundle-check'
import { PERMISSIONS_POLICY } from '../src/headers'
import {
  newNonce,
  parseSlideFrameMessage,
  parseSlideHostMessage,
  SLIDE_LIMITS,
  safeSlideLink,
  slideFrameUrl,
  slideMessage,
  slideVarsProblem,
} from '../src/slide/protocol'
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

/** 8.2 の CSP の並び（本体のオリジンは2つ並べた形）。 */
const SLIDE_DIRECTIVES = [
  'sandbox allow-scripts',
  "default-src 'none'",
  `script-src ${CONTENT}/lib/`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  `font-src ${CONTENT}/fonts/`,
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  `frame-ancestors ${APP} ${APP2}`,
]

/** 書体の版のフォルダ（packages/web/public/fonts/v<番号>）。 */
const fontVersion = () => readdirSync(FONTS_SRC).filter((n) => /^v\d+$/.test(n))[0] ?? '?'
/** 配る書体のファイル（dist の道）。 */
const fontFiles = () => meta.files.filter((f) => f.path.startsWith('/fonts/'))

describe('/slide.html のヘッダー（8.2）', () => {
  let res: Response
  let csp: string[]
  beforeAll(async () => {
    res = await get('/slide.html')
    csp = (res.headers.get('Content-Security-Policy') ?? '').split('; ')
  })
  test('200 で HTML。CSP は 8.2 の文字のとおり（並びも同じ）', () => {
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('Content-Security-Policy')).toBe(SLIDE_DIRECTIVES.join('; '))
  })
  test("スクリプトに 'unsafe-inline'・'unsafe-eval' が無い（どこにも 'unsafe-eval' が無い）。script-src は中身の /lib/ だけ", () => {
    const script = csp.find((d) => d.startsWith('script-src')) ?? ''
    expect(script).toBe(`script-src ${CONTENT}/lib/`)
    expect(csp.join('; ')).not.toContain("'unsafe-eval'")
    for (const d of csp) if (!d.startsWith('style-src')) expect(d).not.toContain("'unsafe-")
  })
  test('外へつながない（connect・frame・worker・media・object・form は none、画像は data: と blob: だけ、書体は中身の /fonts/ だけ）', () => {
    for (const name of ['connect-src', 'frame-src', 'worker-src', 'media-src', 'object-src', 'form-action', 'base-uri'])
      expect(csp.filter((d) => d.split(' ')[0] === name)).toEqual([`${name} 'none'`])
    expect(csp).toContain('img-src data: blob:')
    expect(csp).toContain(`font-src ${CONTENT}/fonts/`)
    expect(csp[0]).toBe('sandbox allow-scripts')
  })
  test('ほかのヘッダーは runner と同じ。CORS は開かない。覚えさせない（no-cache）', async () => {
    const runner = await get('/runner.html')
    for (const name of [
      'X-Content-Type-Options',
      'Referrer-Policy',
      'X-DNS-Prefetch-Control',
      'Permissions-Policy',
      'X-Robots-Tag',
      'Cross-Origin-Opener-Policy',
      'Cache-Control',
    ])
      expect({ name, v: res.headers.get(name) }).toEqual({ name, v: runner.headers.get(name) })
    expect(res.headers.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(res.headers.get('Set-Cookie')).toBeNull()
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
  })
  test('中身は作った slide.html（スライドの束を、版の印つきの道で classic の script 1つで読む。インラインのスクリプトは無い）', async () => {
    const html = await res.text()
    const scripts = html.match(/<script\b[^>]*>/g) ?? []
    expect(scripts).toEqual([`<script src="${lib('slide')}">`])
    expect(html).toContain(`<script src="${lib('slide')}"></script>`)
    expect(html).not.toContain('__SLIDE_JS__')
    expect(html).not.toMatch(/\son[a-z]+=/i)
  })
  test('HEAD と 304 にも同じ CSP', async () => {
    const head = await get('/slide.html', { method: 'HEAD' })
    expect(head.headers.get('Content-Security-Policy')).toBe(SLIDE_DIRECTIVES.join('; '))
    const etag = head.headers.get('ETag') ?? ''
    const res304 = await get('/slide.html', { headers: { 'If-None-Match': etag } })
    expect(res304.status).toBe(304)
    expect(res304.headers.get('Content-Security-Policy')).toBe(SLIDE_DIRECTIVES.join('; '))
  })
})

describe('/fonts/… の答え（8.2。v02 の D2）', () => {
  test('書体のファイルは、本体の packages/web/public/fonts の版のフォルダと同じ（fonts.css だけは配らない）', () => {
    const version = fontVersion()
    const src: string[] = []
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true }))
        e.isDirectory() ? walk(join(dir, e.name), `${rel}/${e.name}`) : src.push(`${rel}/${e.name}`)
    }
    walk(join(FONTS_SRC, version), `/fonts/${version}`)
    const expected = src.filter((p) => !p.endsWith('/fonts.css')).sort()
    expect(
      fontFiles()
        .map((f) => f.path)
        .sort(),
    ).toEqual(expected)
    expect(expected.filter((p) => p.endsWith('.woff2')).length).toBe(250)
    // 書体と一緒に OFL.txt を配る（OFL 1.1 の決まり。各フォルダに1つ）。
    expect(expected.filter((p) => p.endsWith('/OFL.txt')).length).toBe(3)
    for (const f of fontFiles())
      expect(
        readFileSync(join(PUBLIC, f.path)).equals(readFileSync(join(FONTS_SRC, f.path.slice('/fonts/'.length)))),
      ).toBe(true)
  })
  test('書体の CSS のファイルは配らない（404）', async () => {
    const res = await get(`/fonts/${fontVersion()}/fonts.css`)
    expect(res.status).toBe(404)
    expect(existsSync(join(PUBLIC, 'fonts', fontVersion(), 'fonts.css'))).toBe(false)
  })
  test('書体: 長く覚えさせる、Cross-Origin-Resource-Policy: cross-origin、Access-Control-Allow-Origin: *（無いと Chromium・Firefox が書体を捨てる）', async () => {
    const woff = fontFiles().find((f) => f.path.endsWith('/inter-latin-wght-normal.woff2'))?.path ?? '?'
    for (const init of [{}, { method: 'HEAD' }]) {
      const res = await get(woff, init)
      expect(res.status).toBe(200)
      const h = res.headers
      expect(h.get('Access-Control-Allow-Origin')).toBe('*')
      expect(h.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
      expect(h.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
      expect(h.get('Content-Type')).toBe('font/woff2')
      expect(h.get('X-Content-Type-Options')).toBe('nosniff')
      expect(h.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
      expect(h.get('Set-Cookie')).toBeNull()
    }
    const first = await get(woff)
    const res304 = await get(woff, { headers: { 'If-None-Match': first.headers.get('ETag') ?? '' } })
    expect(res304.status).toBe(304)
    expect(res304.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })
  test('どの書体のファイルも 200 で、中身は同じバイト', async () => {
    for (const f of fontFiles()) {
      const res = await get(f.path)
      expect({ path: f.path, status: res.status }).toEqual({ path: f.path, status: 200 })
      expect((await res.arrayBuffer()).byteLength).toBe(f.bytes)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    }
  })
  test('OFL.txt は文字として配る', async () => {
    const res = await get(`/fonts/${fontVersion()}/inter/OFL.txt`)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
  })
  test('Access-Control-Allow-Origin を付けるのは /fonts/ だけ（/slide.html・/lib/ には付けない）', async () => {
    expect((await get('/slide.html')).headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect((await get(lib('slide'))).headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect((await get('/runner.html')).headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
  test('一覧に無い・形の違う書体の道は 404', async () => {
    const v = fontVersion()
    for (const path of [
      '/fonts/',
      `/fonts/${v}/`,
      `/fonts/${v}/inter/`,
      `/fonts/${v}/inter/nope.woff2`,
      `/fonts/${v}/inter/inter-latin-wght-normal.woff`,
      `/fonts/${v}/INTER/inter-latin-wght-normal.woff2`,
      '/fonts/v999/inter/inter-latin-wght-normal.woff2',
      `/fonts/${v}/inter/inter-latin-wght-normal.woff2?x=1`,
      `/fonts/${v}/fonts.css`,
      `/fonts/${v}/x/OFL.txt`,
    ]) {
      const res = await get(path)
      expect({ path, status: res.status }).toEqual({ path, status: 404 })
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
  })
})

describe('スライドの束（8.3 の 2。v02 の D3）', () => {
  const slideText = () => readFileSync(join(PUBLIC, lib('slide')), 'utf8')
  test('束に @font-face の CSS が入っていて、中の URL は全部、配る書体のファイル', () => {
    const text = slideText()
    const faces = text.match(/@font-face/g)?.length ?? 0
    expect(faces).toBe(250)
    const urls = [...text.matchAll(/url\(([^)]*)\)/g)].map((m) => (m[1] ?? '').replace(/^["']|["']$/g, ''))
    const fontUrls = urls.filter((u) => u.startsWith('/fonts/'))
    expect(fontUrls.length).toBe(250)
    const served = new Set(meta.files.map((f) => f.path))
    for (const u of fontUrls) expect({ u, served: served.has(u) }).toEqual({ u, served: true })
    // 3つの書体が全部ある。
    for (const family of ['Inter', 'Noto Sans JP', 'M PLUS 1 Code']) expect(text).toContain(`font-family:'${family}'`)
  })
  test('束は小さい（React・Sucrase・Mermaid を読まない。書体の CSS の分だけ大きい）', () => {
    const f = meta.files.find((x) => x.name === 'slide')
    expect(f?.bytes ?? 0).toBeLessThan(300_000)
    expect(meta.inputs.filter((p) => /[\\/]node_modules[\\/]/.test(p) && /slide/.test(p))).toEqual([])
    const text = slideText()
    expect(text).not.toContain('react.dev')
    expect(text).not.toContain('requestAnimationFrame')
  })
  test('書体の CSS の見張り: 配っていないファイル・外の URL・@import を見つける', () => {
    const served = new Set(['/fonts/v1/inter/a.woff2'])
    expect(fontCssProblems("@font-face{src:url(/fonts/v1/inter/a.woff2) format('woff2')}", served)).toEqual([])
    expect(fontCssProblems('@font-face{src:url(/fonts/v1/inter/b.woff2)}', served)[0]).toContain('not served')
    expect(fontCssProblems('@font-face{src:url(https://fonts.gstatic.com/x.woff2)}', served)[0]).toContain('not served')
    expect(fontCssProblems('@import "x.css";', served).join('\n')).toContain('@import')
    expect(fontCssProblems('', served)[0]).toContain('no @font-face')
  })
})

describe('スライドの枠の知らせの形（6.2）', () => {
  const nonce = newNonce()
  const ID = '0123456789abcdef0123456789abcdef'
  const vars = { '--bp-bg': '#ffffff', '--bp-text': '#0d0d0d', '--bp-heading-font': 'var(--bp-font-mono)' }
  test('枠の URL は中身のオリジンの /slide.html と、# の後ろの印', () => {
    expect(slideFrameUrl(CONTENT, nonce)).toBe(`${CONTENT}/slide.html#${nonce}`)
    expect(() => slideFrameUrl(`${CONTENT}/x`, nonce)).toThrow()
    expect(() => slideFrameUrl(CONTENT, 'x')).toThrow()
  })
  test('本体が送る slide を作る関数は、送る前に断る', () => {
    const img = { id: ID, type: 'image/png' as const, bytes: new ArrayBuffer(4) }
    const ok = slideMessage(nonce, 3, 'show', '<p>x</p>', '', vars, [img])
    expect(ok).toEqual({ type: 'slide', nonce, seq: 3, mode: 'show', html: '<p>x</p>', css: '', vars, images: [img] })
    expect(() => slideMessage(nonce, -1, 'show', '', '', {}, [])).toThrow('seq')
    expect(() => slideMessage(nonce, 1.5, 'show', '', '', {}, [])).toThrow('seq')
    expect(() => slideMessage(nonce, 0, 'raw' as never, '', '', {}, [])).toThrow('mode')
    expect(() => slideMessage(nonce, 0, 'show', '', '', { '--x': '1' }, [])).toThrow('unknown variable')
    expect(() => slideMessage(nonce, 0, 'show', '', '', { '--bp-bg': 'red;x:y' }, [])).toThrow('bad value')
    expect(() => slideMessage(nonce, 0, 'show', '', '', { '--bp-heading-font': 'url(x)' }, [])).toThrow('bad value')
    expect(() => slideMessage(nonce, 0, 'show', '', 'x'.repeat(SLIDE_LIMITS.cssBytes + 1), {}, [])).toThrow('css')
    expect(() => slideMessage(nonce, 0, 'show', 'x'.repeat(SLIDE_LIMITS.htmlBytes + 1), '', {}, [])).toThrow('html')
    expect(() => slideMessage(nonce, 0, 'show', '', '', {}, [{ ...img, id: '../x' }])).toThrow('image id')
    expect(() => slideMessage(nonce, 0, 'show', '', '', {}, [img, img])).toThrow('twice')
    expect(() => slideMessage(nonce, 0, 'show', '', '', {}, [{ ...img, type: 'text/html' as never }])).toThrow('type')
    expect(() =>
      slideMessage(
        nonce,
        0,
        'show',
        '',
        '',
        {},
        Array.from({ length: 13 }, (_, i) => ({ ...img, id: `${String(i).padStart(2, '0')}${ID.slice(2)}` })),
      ),
    ).toThrow('images')
    expect(() =>
      slideMessage(nonce, 0, 'show', '', '', {}, [{ ...img, bytes: new ArrayBuffer(SLIDE_LIMITS.imageBytes + 1) }]),
    ).toThrow('20 MiB')
  })
  test('テーマの変数は、名前ごとの決まった形だけ（文字の種類を広げて通さない。5.3）', () => {
    const shapes: [string, string[], string[]][] = [
      [
        '--bp-bg',
        ['#ffffff', '#0d0d0d', '#a1b2c3'],
        ['#fff', '#FFFFFF', 'white', 'rgb(0,0,0)', '#ffffff;x:y', '#ffffff ', 'var(--bp-text)'],
      ],
      ['--bp-text', ['#000000'], ['#00000g', '']],
      ['--bp-muted', ['#666666'], ['#6666666']],
      ['--bp-accent', ['#ff8800'], ['url(x)']],
      ['--bp-on-accent', ['#ffffff'], ['#ffffff !important']],
      [
        '--bp-heading-font',
        ['var(--bp-font-sans)', 'var(--bp-font-mono)'],
        [
          'var(--bp-font-serif)',
          'var(--bp-bg)',
          'var(--bp-font-sans) ',
          'var(--bp-font-sans),serif',
          '"Inter"',
          'url(var(--bp-font-sans))',
          'var(--bp-font-sans);x:y',
        ],
      ],
      ['--bp-heading-weight', ['500', '700', '800'], ['400', '700px', '7e2', 'bold', '700;', '']],
      ['--bp-space', ['48px', '0px', '96px'], ['48', '48em', '-1px', '1e2px', '48px;x', '1000px', '048px']],
      ['--bp-radius', ['0px', '8px', '24px'], ['8', '8%', 'calc(8px)', ' 8px']],
    ]
    for (const [name, ok, bad] of shapes) {
      for (const v of ok) {
        expect({ name, v, problem: slideVarsProblem({ [name]: v }) }).toEqual({ name, v, problem: null })
        expect(
          (
            parseSlideHostMessage(
              { type: 'slide', nonce, seq: 0, mode: 'show', html: '', css: '', vars: { [name]: v }, images: [] },
              nonce,
            ) as { vars?: unknown } | null
          )?.vars,
        ).toEqual({ [name]: v })
      }
      for (const v of bad) {
        expect({ name, v, refused: slideVarsProblem({ [name]: v }) !== null }).toEqual({ name, v, refused: true })
        expect(
          parseSlideHostMessage(
            { type: 'slide', nonce, seq: 0, mode: 'show', html: '', css: '', vars: { [name]: v }, images: [] },
            nonce,
          ),
        ).toBeNull()
      }
    }
    // 書体の名前の変数は、枠の糸が自分で置く（本体からは受けない）。知らない名前も断る。
    for (const name of ['--bp-font-sans', '--bp-font-mono', '--bp-x', 'color', '__proto__'])
      expect(slideVarsProblem({ [name]: '#ffffff' })).not.toBeNull()
  })
  test('枠の糸が受ける slide: 印・種類・形を確かめ、決まった欄だけを写す', () => {
    const img = { id: ID, type: 'image/png', bytes: new ArrayBuffer(4) }
    const good = { type: 'slide', nonce, seq: 1, mode: 'edit', html: '<p>', css: 'p{}', vars, images: [img], extra: 1 }
    expect(parseSlideHostMessage(good, nonce)).toEqual({
      type: 'slide',
      nonce,
      seq: 1,
      mode: 'edit',
      html: '<p>',
      css: 'p{}',
      vars,
      images: [img],
    } as never)
    expect(parseSlideHostMessage({ ...good, nonce: newNonce() }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, type: 'render' }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, seq: '1' }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, mode: 'raw' }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, html: 1 }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, vars: { '--bp-bg': 'red' } }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, vars: { __proto__: null, '--x': '#ffffff' } }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, images: [{ ...img, bytes: new Uint8Array(4) }] }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ ...good, images: [{ ...img, type: 'text/html' }] }, nonce)).toBeNull()
    expect(parseSlideHostMessage([good], nonce)).toBeNull()
    expect(parseSlideHostMessage(Object.create({ ...good }), nonce)).toBeNull()
    expect(parseSlideHostMessage(good, 'x')).toBeNull()
  })
  test('枠からの知らせ: 決まった種類だけ。seq を渡せば、今の描きのものだけ。知らない欄は写さない', () => {
    const removed = { scripts: 1, external: 2, missing: 0 }
    expect(parseSlideFrameMessage({ type: 'ready', nonce, x: 1 }, nonce)).toEqual({ type: 'ready', nonce })
    expect(
      parseSlideFrameMessage({ type: 'rendered', nonce, seq: 4, overflow: false, removed, extra: 'x' }, nonce, 4),
    ).toEqual({ type: 'rendered', nonce, seq: 4, overflow: false, removed })
    // 古い seq は使わない（6.2）。
    expect(parseSlideFrameMessage({ type: 'rendered', nonce, seq: 3, overflow: false, removed }, nonce, 4)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'error', nonce, seq: 3, message: 'x' }, nonce, 4)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'rendered', nonce, seq: 4, overflow: 1, removed }, nonce)).toBeNull()
    expect(
      parseSlideFrameMessage(
        { type: 'rendered', nonce, seq: 4, overflow: true, removed: { ...removed, missing: -1 } },
        nonce,
      ),
    ).toBeNull()
    expect(
      parseSlideFrameMessage(
        { type: 'rendered', nonce, seq: 4, overflow: true, removed: { ...removed, scripts: 1e12 } },
        nonce,
      ),
    ).toMatchObject({ removed: { scripts: SLIDE_LIMITS.removedMax } })
    expect(parseSlideFrameMessage({ type: 'rendered', nonce, overflow: false, removed }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'error', nonce, seq: 0, message: 'y'.repeat(5000) }, nonce)).toEqual({
      type: 'error',
      nonce,
      seq: 0,
      message: 'y'.repeat(SLIDE_LIMITS.errorChars),
    })
    expect(parseSlideFrameMessage({ type: 'error', nonce, message: 'no seq' }, nonce)).toBeNull()
    for (const key of ['next', 'prev', 'first', 'last', 'close', 'undo', 'redo'])
      expect(parseSlideFrameMessage({ type: 'key', nonce, key }, nonce)).toEqual({ type: 'key', nonce, key } as never)
    for (const key of ['ArrowRight', 'Enter', 'a', 1, 'print'])
      expect(parseSlideFrameMessage({ type: 'key', nonce, key }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'text', nonce, seq: 2, run: 5, before: 'a', after: 'b' }, nonce, 2)).toEqual({
      type: 'text',
      nonce,
      seq: 2,
      run: 5,
      before: 'a',
      after: 'b',
    })
    expect(parseSlideFrameMessage({ type: 'text', nonce, seq: 2, run: -1, before: 'a', after: 'b' }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'text', nonce, seq: 2, run: 1, before: 1, after: 'b' }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'busy', nonce, seq: 2, on: true }, nonce)).toEqual({
      type: 'busy',
      nonce,
      seq: 2,
      on: true,
    })
    expect(parseSlideFrameMessage({ type: 'busy', nonce, seq: 2, on: 'yes' }, nonce)).toBeNull()
    // 測った一覧は、確かめ（8.4）が入るまで（TG-8）捨てる。
    expect(parseSlideFrameMessage({ type: 'measured', nonce, seq: 1, items: [], losses: [] }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'csp', nonce }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'ready', nonce: newNonce() }, nonce)).toBeNull()
    expect(parseSlideFrameMessage(null, nonce)).toBeNull()
  })
  test('open_link: http・https・mailto だけ', () => {
    expect(parseSlideFrameMessage({ type: 'open_link', nonce, url: 'https://example.com/a' }, nonce)).toEqual({
      type: 'open_link',
      nonce,
      url: 'https://example.com/a',
    })
    expect(safeSlideLink('mailto:a@example.com')).toBe('mailto:a@example.com')
    expect(safeSlideLink('http://example.com')).toBe('http://example.com/')
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,x',
      'blob:https://x/y',
      'file:///etc/passwd',
      '/relative',
      '#top',
      'https://u:p@example.com/',
      `https://example.com/${'a'.repeat(3000)}`,
    ])
      expect({ bad, url: safeSlideLink(bad) }).toEqual({ bad, url: null })
  })
})
