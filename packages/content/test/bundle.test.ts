// 配る束を開いて確かめる（SPEC v07 4.7 の TP-1 の判定「束に、外の配布元の URL が無い」、4.8 の P6・P7）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type BuildMeta, PDFJS_DIR, PDFJS_DYNAMIC_IMPORTS, PKG_DIR, PUBLIC } from '../build'
import { ALLOWED_URL_HOSTS, CDN_HOSTS, checkBundleText, urlHosts } from '../src/bundle-check'
import { pdfjsAssetPaths } from '../src/pdf/files'
import { LIB_PATH } from '../src/worker'
import { ensureBuilt } from './built'

let meta: BuildMeta
const pdfjsCheck = (name: 'pdfjs' | 'pdfjs-worker') => ({
  dynamicImports: PDFJS_DYNAMIC_IMPORTS[name],
  noImportMeta: true,
})
const read = (path: string) => readFileSync(join(PUBLIC, path), 'utf8')
/** 束ねたファイル（pdf.js の付属のファイルと書体は、写しただけなので除く）。 */
const isCopied = (path: string) => path.startsWith('/pdfjs/') || path.startsWith('/fonts/')
beforeAll(async () => {
  meta = await ensureBuilt()
}, 120_000)

describe('束の中身', () => {
  test('束と HTML は10（runner・PDF の枠・スライドの枠）と、pdf.js の付属のファイルの一覧と、書体。束の道は、版の印つきで、Worker の決まりに合う', () => {
    const own = meta.files.filter((f) => !isCopied(f.path))
    expect(own.map((f) => f.name).sort()).toEqual(
      [
        'mermaid',
        'pdf.html',
        'pdfjs',
        'pdfjs-worker',
        'react',
        'runner',
        'runner.html',
        'slide',
        'slide.html',
        'sucrase',
      ].sort(),
    )
    expect(
      meta.files
        .filter((f) => f.path.startsWith('/pdfjs/'))
        .map((f) => f.path)
        .sort(),
    ).toEqual(pdfjsAssetPaths().sort())
    for (const f of own.filter((x) => !x.name.endsWith('.html'))) {
      expect(f.path).toMatch(LIB_PATH)
      expect(f.path.startsWith(`/lib/${f.name}.`)).toBe(true)
    }
  })
  test('どの束にも、外の配布元の URL が無い（出てくるホストは、全部、読み込み先でない一覧の中）', () => {
    for (const f of meta.files.filter((x) => !isCopied(x.path))) {
      const text = read(f.path)
      const opts = f.name === 'pdfjs' || f.name === 'pdfjs-worker' ? pdfjsCheck(f.name) : {}
      expect({ file: f.path, problems: checkBundleText(text, opts) }).toEqual({ file: f.path, problems: [] })
      for (const host of urlHosts(text)) {
        expect(CDN_HOSTS.test(host)).toBe(false)
        expect(Object.keys(ALLOWED_URL_HOSTS)).toContain(host)
      }
    }
  })
  test('runner と runner.html、slide.html には、外のホストの URL が1つも無い（スライドの枠の糸は、SVG・XLink の名前空間だけ）', () => {
    expect(urlHosts(read(meta.files.find((f) => f.name === 'runner')?.path ?? ''))).toEqual([])
    expect(urlHosts(read('/runner.html'))).toEqual([])
    expect(urlHosts(read(meta.files.find((f) => f.name === 'slide')?.path ?? ''))).toEqual(['www.w3.org'])
    expect(urlHosts(read('/slide.html'))).toEqual([])
  })
  test('Mermaid の束に ELK が無い（org.eclipse.elk の文字も、elkjs の元のファイルも）', () => {
    const text = read(meta.files.find((f) => f.name === 'mermaid')?.path ?? '')
    expect(text).not.toContain('org.eclipse.elk')
    // ELK の配置は登録しない（`layout: elk` の図は dagre で描く）。登録の名前も残らない。
    expect(text).not.toContain('elk.layered')
    expect(meta.inputs.filter((p) => /[\\/]elkjs[\\/]/.test(p))).toEqual([])
  })
  test('束に、遅れて読む import() も sourceMappingURL も無い（pdf.js の束は、動かない道の決まった数だけ）', () => {
    for (const f of meta.files.filter((x) => !isCopied(x.path))) {
      const text = read(f.path)
      const expected = f.name === 'pdfjs' || f.name === 'pdfjs-worker' ? PDFJS_DYNAMIC_IMPORTS[f.name] : 0
      expect({ file: f.name, imports: text.match(/\bimport\s*\(/g)?.length ?? 0 }).toEqual({
        file: f.name,
        imports: expected,
      })
      expect(text).not.toContain('sourceMappingURL')
    }
  })
  test('pdf.js の束（主と Worker）に import.meta が残っていない（classic で読む。8.3）', () => {
    for (const name of ['pdfjs', 'pdfjs-worker']) {
      const text = read(meta.files.find((f) => f.name === name)?.path ?? '')
      expect(text.length).toBeGreaterThan(100_000)
      expect({ name, importMeta: /\bimport\.meta\b/.test(text) }).toEqual({ name, importMeta: false })
      // ESM の文（import・export の文）も無い（classic の IIFE）。
      expect({ name, esm: /^\s*(import|export)\s[\w{*]/m.test(text) }).toEqual({ name, esm: false })
    }
  })
  test('pdf.js の主の束は Worker の束を名前で知っていて、枠の HTML は主の束を classic の script 1つで読む', () => {
    const main = read(meta.files.find((f) => f.name === 'pdfjs')?.path ?? '')
    const workerPath = meta.files.find((f) => f.name === 'pdfjs-worker')?.path ?? '???'
    // 中身が大きいので、真偽で見る（失敗した時に束の全文を出さない）。
    expect(main.includes(`/lib/${workerPath.split('/').pop()}`)).toBe(true)
    const html = read('/pdf.html')
    const scripts = html.match(/<script\b[^>]*>/g) ?? []
    expect(scripts).toEqual([`<script src="${meta.files.find((f) => f.name === 'pdfjs')?.path}">`])
    expect(html).not.toContain('type="module"')
    expect(urlHosts(html)).toEqual([])
  })
  test('pdf.js の版は 6.5.438 に固定（版を上げたら、8.3 の作りと NOTICE の 3.5 を見直す）', () => {
    const pkg = JSON.parse(readFileSync(join(PDFJS_DIR, 'package.json'), 'utf8')) as {
      version: string
      license: string
    }
    expect(pkg).toMatchObject({ version: '6.5.438', license: 'Apache-2.0' })
  })
  test('runner は、束を中身のオリジンの道（/lib/…）でだけ読む', () => {
    const runner = read(meta.files.find((f) => f.name === 'runner')?.path ?? '')
    for (const name of ['react', 'sucrase', 'mermaid'])
      expect(runner).toContain(meta.files.find((f) => f.name === name)?.path ?? '???')
  })
  test('版を固定している（package.json の依存に ^ や ~ が無い）', () => {
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    for (const [name, v] of Object.entries(pkg.dependencies))
      expect({ name, v }).toEqual({ name, v: v.replace(/^[\^~]/, '') })
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['mermaid', 'pdfjs-dist', 'react', 'react-dom', 'sucrase'])
  })
  test('入っている elkjs は、空の差し替え（stubs/elkjs）', () => {
    const mermaidDir = dirname(Bun.resolveSync('mermaid/package.json', PKG_DIR))
    const elk = Bun.resolveSync('elkjs/package.json', mermaidDir)
    const p = JSON.parse(readFileSync(elk, 'utf8')) as { private?: boolean }
    expect(p.private).toBe(true)
    expect(readFileSync(join(dirname(elk), 'index.js'), 'utf8')).toBe(
      readFileSync(join(PKG_DIR, '../../stubs/elkjs/index.js'), 'utf8'),
    )
  })
})

describe('見張りそのもの', () => {
  test('外の配布元・知らないホスト・ELK を見つける', () => {
    expect(checkBundleText('x="https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css"')).toHaveLength(1)
    expect(checkBundleText('fetch("https://api.iconify.design/x.json")')[0]).toContain('CDN')
    expect(checkBundleText('src="https://evil.example/a.js"')[0]).toContain('unknown external host')
    expect(checkBundleText('wss://evil.example/socket')[0]).toContain('unknown external host')
    expect(checkBundleText('"org.eclipse.elk.layered"')).toHaveLength(1)
    expect(checkBundleText('await import("./x.js")')).toHaveLength(1)
    expect(checkBundleText('//# sourceMappingURL=x.map')).toHaveLength(1)
    expect(checkBundleText('ns="http://www.w3.org/2000/svg"')).toEqual([])
    // pdf.js の束だけ: import() の数はちょうど決まった数、import.meta は残さない。
    expect(checkBundleText('import("a");import("b")', { dynamicImports: 2 })).toEqual([])
    expect(checkBundleText('import("a")', { dynamicImports: 2 })[0]).toContain('expected 2')
    expect(checkBundleText('var u = import.meta.url', { noImportMeta: true })[0]).toContain('import.meta')
    expect(checkBundleText('var u = self.location.href', { noImportMeta: true })).toEqual([])
  })
})
