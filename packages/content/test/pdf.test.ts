// PDF の枠（TD-3。SPEC_files_v02 の 8.3）: /pdf.html と /pdfjs/… の答え、配る道の一覧、知らせの形、NOTICE の札。
import { beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type BuildMeta, PDFJS_DIR, PKG_DIR } from '../build'
import { PERMISSIONS_POLICY } from '../src/headers'
import {
  PDFJS_CMAPS,
  PDFJS_NOT_SERVED,
  PDFJS_STANDARD_FONTS,
  PDFJS_WASM,
  pdfjsAssetPaths,
  pdfjsContentType,
} from '../src/pdf/files'
import {
  isAcceptableHostOrigin,
  newPdfFrame,
  PDF_ERROR_REASONS,
  PDF_LIMITS,
  PDF_PATH,
  parsePdfFrameMessage,
  parsePdfHostMessage,
  type PdfFrameGate,
  pdfFitMessage,
  pdfFrameAccepts,
  pdfFrameReplyTarget,
  pdfFrameUrl,
  pdfGotoMessage,
  pdfOpenMessage,
  pdfZoomMessage,
  stepZoom,
} from '../src/pdf/protocol'
import { handle, PDFJS_ASSET_PATHS } from '../src/worker'
import { APP, APP2, CONTENT, ensureBuilt, env } from './built'

let meta: BuildMeta
beforeAll(async () => {
  meta = await ensureBuilt()
}, 120_000)

const get = (path: string, init: RequestInit = {}) => handle(new Request(`${CONTENT}${path}`, init), env())
const N = '0123456789abcdef0123456789abcdef'

/** 8.3 の CSP（Liberation の許諾の結果、font-src は 'none'。8.3 の代わりの案）。 */
const PDF_DIRECTIVES = [
  'sandbox allow-scripts',
  "default-src 'none'",
  `script-src ${CONTENT}/lib/ 'wasm-unsafe-eval'`,
  "style-src 'unsafe-inline'",
  "font-src 'none'",
  `connect-src ${CONTENT}/pdfjs/`,
  'worker-src blob:',
  `frame-ancestors ${APP} ${APP2}`,
  "form-action 'none'",
  "base-uri 'none'",
]

describe('/pdf.html の CSP（8.3。TD-3 の CSP のテスト）', () => {
  let res: Response
  let csp: string[]
  const directive = (name: string) => csp.filter((d) => d.split(' ')[0] === name)
  beforeAll(async () => {
    res = await get(PDF_PATH)
    csp = (res.headers.get('Content-Security-Policy') ?? '').split('; ')
  })

  test('200 で HTML。CSP は確定の並びのとおり', () => {
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(csp).toEqual(PDF_DIRECTIVES)
  })
  test("'unsafe-eval' がどこにも無い。script-src は中身の /lib/ と 'wasm-unsafe-eval' だけ（inline も無い）", () => {
    expect(res.headers.get('Content-Security-Policy')).not.toContain("'unsafe-eval'")
    expect(directive('script-src')).toEqual([`script-src ${CONTENT}/lib/ 'wasm-unsafe-eval'`])
    expect(directive('script-src')[0]).not.toContain("'unsafe-inline'")
    for (const d of csp.filter((x) => !x.startsWith('style-src'))) expect(d).not.toContain("'unsafe-")
  })
  test('connect-src は自分の /pdfjs/ だけ', () => {
    expect(directive('connect-src')).toEqual([`connect-src ${CONTENT}/pdfjs/`])
  })
  test("font-src は 'none'（標準の書体を配らない。/pdfjs/standard_fonts/ より狭い）", () => {
    expect(directive('font-src')).toEqual(["font-src 'none'"])
    expect(pdfjsAssetPaths().filter((p) => p.startsWith('/pdfjs/standard_fonts/'))).toEqual([])
  })
  test('worker-src は blob: だけ', () => {
    expect(directive('worker-src')).toEqual(['worker-src blob:'])
  })
  test('img-src・media-src・frame-src は書かない（default-src の none）。sandbox は allow-scripts だけ', () => {
    for (const name of ['img-src', 'media-src', 'frame-src', 'child-src', 'object-src'])
      expect(directive(name)).toEqual([])
    expect(csp[0]).toBe('sandbox allow-scripts')
  })
  test('frame-ancestors は本体のオリジンだけ', () => {
    expect(directive('frame-ancestors')).toEqual([`frame-ancestors ${APP} ${APP2}`])
  })
  test('ほかのヘッダーは runner と同じ。CORS は開かない。覚えさせない（no-cache）', () => {
    const h = res.headers
    expect(h.get('X-Content-Type-Options')).toBe('nosniff')
    expect(h.get('Referrer-Policy')).toBe('no-referrer')
    expect(h.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    expect(h.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
    expect(h.get('Cache-Control')).toBe('no-cache')
    expect(h.get('Access-Control-Allow-Origin')).toBeNull()
    expect(h.get('Set-Cookie')).toBeNull()
  })
  test('中身は作った pdf.html（pdfjs の束を、版の印つきの道で classic の script 1つで読む）', async () => {
    const html = await res.text()
    const main = meta.files.find((f) => f.name === 'pdfjs')?.path
    expect(html.match(/<script\b[^>]*>/g)).toEqual([`<script src="${main}">`])
    expect(html).not.toContain('__PDFJS_JS__')
  })
})

describe('配る道の一覧（TD-3 の「配る道の一覧のテスト」）', () => {
  test('付属のファイルは cMap 168・wasm 3 の 171 だけ。標準の書体・quickjs・wasm の代わりの JS・ICC・許諾のファイルは無い', () => {
    const paths = pdfjsAssetPaths()
    expect(paths.length).toBe(171)
    expect(new Set(paths).size).toBe(paths.length)
    expect([...PDFJS_ASSET_PATHS].sort()).toEqual([...paths].sort())
    expect(paths.filter((p) => p.startsWith('/pdfjs/cmaps/')).length).toBe(168)
    expect(paths.filter((p) => p.startsWith('/pdfjs/wasm/')).sort()).toEqual([
      '/pdfjs/wasm/jbig2.wasm',
      '/pdfjs/wasm/openjpeg.wasm',
      '/pdfjs/wasm/qcms_bg.wasm',
    ])
    for (const p of paths) expect(p).toMatch(/^\/pdfjs\/(cmaps\/[A-Za-z0-9-]+\.bcmap|wasm\/[a-z0-9_]+\.wasm)$/)
    for (const n of PDFJS_NOT_SERVED) expect(paths).not.toContain(`/pdfjs/${n}`)
  })
  test('一覧は pdfjs-dist の付属のファイルと合う（配らないと決めたものも、付属に実在する）', () => {
    const upstream = (dir: string) => readdirSync(join(PDFJS_DIR, dir)).filter((n) => !n.startsWith('LICENSE'))
    expect(upstream('cmaps').sort()).toEqual(PDFJS_CMAPS.map((n) => `${n}.bcmap`).sort())
    expect(upstream('standard_fonts').sort()).toEqual([...PDFJS_STANDARD_FONTS].sort())
    expect(upstream('wasm').sort()).toEqual(
      [...PDFJS_WASM, ...PDFJS_NOT_SERVED.filter((n) => n.startsWith('wasm/')).map((n) => n.slice(5))].sort(),
    )
    for (const n of PDFJS_NOT_SERVED) expect({ n, exists: existsSync(join(PDFJS_DIR, n)) }).toEqual({ n, exists: true })
  })
  test('一覧の道は全部 200（中身は pdfjs-dist のファイルと同じバイト）', async () => {
    for (const path of pdfjsAssetPaths()) {
      const res = await get(path)
      expect({ path, status: res.status }).toEqual({ path, status: 200 })
      const body = new Uint8Array(await res.arrayBuffer())
      const want = readFileSync(join(PDFJS_DIR, path.slice('/pdfjs/'.length)))
      expect({ path, same: Buffer.compare(Buffer.from(body), want) === 0 }).toEqual({ path, same: true })
    }
  })
  test('一覧に無い道は 404（名前の形が合っても）', async () => {
    const paths = [
      ...PDFJS_NOT_SERVED.map((n) => `/pdfjs/${n}`),
      '/pdfjs/',
      '/pdfjs',
      '/pdfjs/cmaps/',
      '/pdfjs/cmaps/LICENSE',
      '/pdfjs/cmaps/Nope-H.bcmap',
      '/pdfjs/cmaps/H.BCMAP',
      '/pdfjs/cmaps/..%2fwasm/openjpeg.wasm',
      '/pdfjs/cmaps/%48.bcmap',
      '/pdfjs/standard_fonts/',
      '/pdfjs/standard_fonts/LICENSE_LIBERATION',
      '/pdfjs/standard_fonts/LICENSE_FOXIT',
      '/pdfjs/wasm/LICENSE_OPENJPEG',
      '/pdfjs/wasm/openjpeg.wasm.map',
      '/pdfjs/iccs/CGATS001Compat-v2-micro.icc',
      '/pdfjs/web/viewer.html',
      '/pdfjs/build/pdf.sandbox.mjs',
      '/pdfjs/cmaps/H.bcmap?x=1',
      '/pdf.html/',
      '/PDF.html',
      '/pdf.htm',
      '/pdf.html?x=1',
      '/lib/pdfjs.js',
      '/lib/pdfjs-worker.0000000000000000.js',
      '/lib/pdf.worker.0123456789abcdef.js',
    ]
    for (const path of paths) {
      const res = await get(path)
      expect({ path, status: res.status }).toEqual({ path, status: 404 })
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
  })
})

describe('/pdfjs/… の答えのヘッダー（8.3）', () => {
  test.each([
    ['/pdfjs/cmaps/UniJIS-UCS2-H.bcmap', 'application/octet-stream'],
    ['/pdfjs/cmaps/Adobe-Japan1-UCS2.bcmap', 'application/octet-stream'],
    ['/pdfjs/wasm/openjpeg.wasm', 'application/wasm'],
    ['/pdfjs/wasm/jbig2.wasm', 'application/wasm'],
    ['/pdfjs/wasm/qcms_bg.wasm', 'application/wasm'],
  ])('%s', async (path, type) => {
    const res = await get(path, { headers: { Origin: 'null' } })
    expect(res.status).toBe(200)
    const h = res.headers
    // 不透明なオリジン（枠と blob: の Worker）からの CORS の取り寄せのため。無いと日本語が描けない（ブラウザーのテストの対照）。
    expect(h.get('Access-Control-Allow-Origin')).toBe('*')
    expect(h.get('Cross-Origin-Resource-Policy')).toBe('cross-origin')
    expect(h.get('Content-Type')).toBe(type)
    expect(pdfjsContentType(path)).toBe(type)
    expect(h.get('X-Content-Type-Options')).toBe('nosniff')
    expect(h.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
    expect(h.get('Cache-Control')).toBe('public, max-age=86400')
    expect(h.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(h.get('Set-Cookie')).toBeNull()
    expect(h.get('Access-Control-Allow-Credentials')).toBeNull()
  })
  test('HEAD と 304 にも、同じ CORS のヘッダー', async () => {
    const first = await get('/pdfjs/cmaps/H.bcmap')
    const head = await get('/pdfjs/cmaps/H.bcmap', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const again = await get('/pdfjs/cmaps/H.bcmap', { headers: { 'If-None-Match': first.headers.get('ETag') ?? '' } })
    expect(again.status).toBe(304)
    expect(again.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })
})

describe('PDF の枠の知らせの形（8.3）', () => {
  test('枠の URL は中身のオリジンの /pdf.html と、# の後ろの印', () => {
    expect(pdfFrameUrl(CONTENT, N)).toBe(`${CONTENT}/pdf.html#${N}`)
    expect(() => pdfFrameUrl(CONTENT, 'x')).toThrow()
    expect(() => pdfFrameUrl(`${CONTENT}/`, N)).toThrow()
    const f = newPdfFrame(CONTENT)
    expect(f.url).toBe(`${CONTENT}/pdf.html#${f.nonce}`)
  })
  test('枠からの知らせ: ready・page・error だけ。理由は4つ（no_worker を含む）。知らない欄は写さない', () => {
    expect(PDF_ERROR_REASONS).toEqual(['password', 'broken', 'too_many_pages', 'no_worker'])
    expect(parsePdfFrameMessage({ type: 'ready', nonce: N, pages: 3, x: 1 }, N)).toEqual({
      type: 'ready',
      nonce: N,
      pages: 3,
    })
    expect(parsePdfFrameMessage({ type: 'page', nonce: N, page: 2, scale: 1.5 }, N, 3)).toEqual({
      type: 'page',
      nonce: N,
      page: 2,
      scale: 1.5,
    })
    for (const reason of PDF_ERROR_REASONS)
      expect(parsePdfFrameMessage({ type: 'error', nonce: N, reason }, N)).toEqual({ type: 'error', nonce: N, reason })
    const bad: unknown[] = [
      null,
      [],
      'ready',
      { type: 'ready', nonce: N.replace('0', '1'), pages: 1 },
      { type: 'ready', nonce: N, pages: 0 },
      { type: 'ready', nonce: N, pages: PDF_LIMITS.maxPages + 1 },
      { type: 'ready', nonce: N, pages: 1.5 },
      { type: 'page', nonce: N, page: 4, scale: 1 },
      { type: 'page', nonce: N, page: 1, scale: Number.NaN },
      { type: 'page', nonce: N, page: 1, scale: 10 },
      { type: 'error', nonce: N, reason: 'eval' },
      { type: 'open', nonce: N, data: new ArrayBuffer(1) },
      Object.create({ type: 'ready', nonce: N, pages: 1 }),
    ]
    for (const d of bad) expect(parsePdfFrameMessage(d, N, 3)).toBeNull()
  })
  test('本体からの知らせ: open は ArrayBuffer（空でなく 50 MiB 以下）、goto・zoom・fit', () => {
    const data = new ArrayBuffer(8)
    expect(parsePdfHostMessage({ type: 'open', nonce: N, data }, N)).toEqual({ type: 'open', nonce: N, data })
    expect(parsePdfHostMessage({ type: 'open', nonce: N, data: new ArrayBuffer(0) }, N)).toBeNull()
    expect(parsePdfHostMessage({ type: 'open', nonce: N, data: new Uint8Array(8) }, N)).toBeNull()
    expect(parsePdfHostMessage({ type: 'goto', nonce: N, page: 2 }, N)).toEqual({ type: 'goto', nonce: N, page: 2 })
    expect(parsePdfHostMessage({ type: 'goto', nonce: N, page: 0 }, N)).toBeNull()
    expect(parsePdfHostMessage({ type: 'zoom', nonce: N, scale: 99 }, N)).toEqual({
      type: 'zoom',
      nonce: N,
      scale: PDF_LIMITS.maxScale,
    })
    expect(parsePdfHostMessage({ type: 'zoom', nonce: N, scale: 'x' }, N)).toBeNull()
    expect(parsePdfHostMessage({ type: 'fit', nonce: N }, N)).toEqual({ type: 'fit', nonce: N })
    expect(parsePdfHostMessage({ type: 'fit', nonce: 'x' }, 'x')).toBeNull()
  })
  test('本体が送る知らせを作る関数は、送る前に断る', () => {
    expect(pdfOpenMessage(N, new ArrayBuffer(4)).type).toBe('open')
    expect(() => pdfOpenMessage(N, new ArrayBuffer(0))).toThrow()
    expect(() => pdfOpenMessage(N, new ArrayBuffer(PDF_LIMITS.maxBytes + 1))).toThrow()
    expect(pdfGotoMessage(N, 5)).toEqual({ type: 'goto', nonce: N, page: 5 })
    expect(() => pdfGotoMessage(N, 0)).toThrow()
    expect(pdfZoomMessage(N, 0.1).scale).toBe(PDF_LIMITS.minScale)
    expect(pdfFitMessage(N)).toEqual({ type: 'fit', nonce: N })
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1, -1)).toBe(0.75)
    expect(stepZoom(4, 1)).toBe(4)
    expect(stepZoom(0.3, -1)).toBe(0.25)
  })
})

describe('NOTICE（8.3 の札が全部ある。TD-3）', () => {
  const notice = readFileSync(join(PKG_DIR, '..', '..', 'NOTICE'), 'utf8')
  /** 空白の違いを見ない（字下げして写すため）。 */
  const flat = (s: string) =>
    s
      .replace(/^\s*(\/\/|\*|%%Copyright:|\/\*)?/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
  const flatNotice = flat(notice)
  const section = flat(notice.slice(notice.indexOf('3.5 Files that pdf.js ships')))

  test('8.3 の札: pdf.js（Apache-2.0）、OpenJPEG（BSD-2-Clause）、JBIG2（PDFium）、qcms（MIT）、cMap（Adobe）、標準の書体（Foxit・Liberation）', () => {
    expect(notice).toContain('3.5 Files that pdf.js ships')
    for (const label of [
      'pdfjs-dist 6.5.438',
      'Apache-2.0',
      'OpenJPEG',
      'BSD-2-Clause',
      'JBIG2',
      'PDFium',
      'qcms',
      'MIT',
      'cMap',
      'Adobe Systems Incorporated',
      'Foxit',
      'Liberation',
      'core-js',
    ])
      expect({ label, inSection: section.includes(label) }).toEqual({ label, inSection: true })
  })
  test('配るファイルの許諾の文（pdfjs-dist に付いているもの）が、NOTICE に全文ある', () => {
    for (const file of [
      'cmaps/LICENSE',
      'wasm/LICENSE_OPENJPEG',
      'wasm/LICENSE_PDFJS_OPENJPEG',
      'wasm/LICENSE_QCMS',
      'wasm/LICENSE_PDFJS_QCMS',
      'wasm/LICENSE_PDFJS_JBIG2',
    ]) {
      const text = flat(readFileSync(join(PDFJS_DIR, file), 'utf8'))
      expect({ file, inNotice: flatNotice.includes(text) }).toEqual({ file, inNotice: true })
    }
    // LICENSE_JBIG2 は PDFium の BSD 型の許諾と、Apache-2.0 の全文（6章にある）をつなげたもの。BSD 型の部分を見る。
    const jbig2 = readFileSync(join(PDFJS_DIR, 'wasm/LICENSE_JBIG2'), 'utf8')
    const bsd = flat(jbig2.slice(0, jbig2.indexOf('Apache License')))
    expect(flatNotice.includes(bsd)).toBe(true)
    expect(jbig2.includes('Apache License')).toBe(true)
    expect(notice).toContain('Apache License')
  })
  test('pdf.js の付属の許諾のファイルの一覧が、読んだ時と同じ（増えたら NOTICE の 3.5 を読み直す）', () => {
    const licences = ['cmaps', 'standard_fonts', 'wasm'].flatMap((d) =>
      readdirSync(join(PDFJS_DIR, d))
        .filter((n) => n.startsWith('LICENSE'))
        .map((n) => `${d}/${n}`),
    )
    expect(licences.sort()).toEqual(
      [
        'cmaps/LICENSE',
        'standard_fonts/LICENSE_FOXIT',
        'standard_fonts/LICENSE_LIBERATION',
        'wasm/LICENSE_JBIG2',
        'wasm/LICENSE_OPENJPEG',
        'wasm/LICENSE_PDFJS_JBIG2',
        'wasm/LICENSE_PDFJS_OPENJPEG',
        'wasm/LICENSE_PDFJS_QCMS',
        'wasm/LICENSE_PDFJS_QUICKJS',
        'wasm/LICENSE_QCMS',
        'wasm/LICENSE_QUICKJS',
      ].sort(),
    )
  })
})

// TD-3 のレビュー1回目の必須2: 枠の側の、受ける・捨てるの決め（frame.ts はこれを使う）。
describe('枠の側の、受ける・捨てるの決め（8.3）', () => {
  const fresh = (): PdfFrameGate => ({ opened: false, finished: false, replyOrigin: null })
  const openedBy = (origin: string): PdfFrameGate => ({ opened: true, finished: false, replyOrigin: origin })
  const parent = (origin: string) => ({ fromParent: true, origin })

  test('受けてよい本体のオリジンは http(s) のオリジンだけ。"null"・"*"・ほかの形は受けない', () => {
    for (const o of [APP, 'https://buddypage.app', 'http://127.0.0.1:8787', 'https://xn--n8j.example'])
      expect([o, isAcceptableHostOrigin(o)]).toEqual([o, true])
    for (const o of [
      'null',
      '*',
      '',
      'file://',
      'data:',
      'blob:https://buddypage.app/x',
      'chrome-extension://abc',
      'https://buddypage.app/',
      'https://buddypage.app/path',
      'https://a.example?x',
      'https://a.example#x',
      'HTTPS://A.EXAMPLE',
      'javascript:alert(1)',
      undefined,
      null,
      1,
    ])
      expect([o, isAcceptableHostOrigin(o)]).toEqual([o, false])
  })

  test('open: 親から、http(s) のオリジンから、まだ開いていないときだけ', () => {
    expect(pdfFrameAccepts(fresh(), parent(APP), 'open')).toBe('open')
    // 親でない窓（同じオリジンの兄弟の枠など）からは受けない。
    expect(pdfFrameAccepts(fresh(), { fromParent: false, origin: APP }, 'open')).toBeNull()
    // 不透明なオリジン・http(s) でないオリジンからは受けない。
    for (const o of ['null', 'file://', 'chrome-extension://abc', '*'])
      expect([o, pdfFrameAccepts(fresh(), parent(o), 'open')]).toEqual([o, null])
    // 2回目の open は受けない（同じ本体からでも）。
    expect(pdfFrameAccepts(openedBy(APP), parent(APP), 'open')).toBeNull()
    // 止まった枠は何も受けない。
    expect(pdfFrameAccepts({ ...fresh(), finished: true }, parent(APP), 'open')).toBeNull()
  })

  test('ほかの命令: 開いた後に、最初の open と同じオリジンの親からだけ', () => {
    for (const t of ['goto', 'zoom', 'fit'] as const) {
      expect(pdfFrameAccepts(fresh(), parent(APP), t)).toBeNull()
      expect(pdfFrameAccepts(openedBy(APP), parent(APP), t)).toBe('command')
      expect(pdfFrameAccepts(openedBy(APP), parent(APP2), t)).toBeNull()
      expect(pdfFrameAccepts(openedBy(APP), { fromParent: false, origin: APP }, t)).toBeNull()
      expect(pdfFrameAccepts({ ...openedBy(APP), finished: true }, parent(APP), t)).toBeNull()
    }
  })

  test('返す宛先は、最初の open の e.origin だけ。"*" にはならない', () => {
    expect(pdfFrameReplyTarget(fresh())).toBeNull()
    expect(pdfFrameReplyTarget(openedBy(APP))).toBe(APP)
    for (const o of ['*', 'null', '', 'file://']) expect([o, pdfFrameReplyTarget(openedBy(o))]).toEqual([o, null])
    // 止まった枠でも、error を返す宛先はある（fail は止まった印を立ててから error を送る）。
    expect(pdfFrameReplyTarget({ ...openedBy(APP), finished: true })).toBe(APP)
    // 止まった後は、どの知らせも受けない。
    for (const t of ['open', 'goto', 'zoom', 'fit'] as const)
      expect([t, pdfFrameAccepts({ ...openedBy(APP), finished: true }, parent(APP), t)]).toEqual([t, null])
    // 開く前に宛先だけ入っていても、送らない。
    expect(pdfFrameReplyTarget({ opened: false, finished: false, replyOrigin: APP })).toBeNull()
  })

  test('frame.ts は、この決めを通してだけ受け、宛先も pdfFrameReplyTarget からだけ取る', () => {
    const src = readFileSync(join(PKG_DIR, 'src/pdf/frame.ts'), 'utf8')
    const code = src
      .split('\n')
      .filter((l) => !/^\s*\/\//.test(l))
      .join('\n')
    // 送るのは1か所だけで、宛先は pdfFrameReplyTarget の値。'*' は書かない。
    expect(code.match(/postMessage\(/g)?.length).toBe(1)
    expect(code).toMatch(/const target = pdfFrameReplyTarget\(gate\)[\s\S]*window\.parent\.postMessage\(msg, target\)/)
    expect(code).not.toMatch(/['"`]\*['"`]/)
    // 受け口は1つで、送り手が親かを pdfFrameAccepts に渡し、捨てる答えなら何もしない。
    expect(code.match(/addEventListener\('message'/g)?.length).toBe(1)
    expect(code).toContain(
      'pdfFrameAccepts(gate, { fromParent: e.source === window.parent, origin: e.origin }, msg.type)',
    )
    expect(code).toContain('if (accept === null) return')
    // 宛先は最初の open の e.origin。
    expect(code).toContain('gate.replyOrigin = e.origin')
    // 失敗したら、止まった印を立ててから error を1回だけ返す（その後は何も受けない。pdfFrameAccepts が finished を見る）。
    expect(code).toMatch(
      /function fail\(reason: PdfErrorReason\) \{\n {2}if \(gate\.finished\) return\n {2}gate\.finished = true\n {2}send\(\{ type: 'error'/,
    )
    // 止まった後のページの知らせ・描き直しも、finished を見る。
    expect(code).toContain('if (doc === null || gate.finished) return')
  })
})
