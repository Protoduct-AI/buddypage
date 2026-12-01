// 配る束を開いて確かめる（SPEC v07 4.7 の TP-1 の判定「束に、外の配布元の URL が無い」、4.8 の P6・P7）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type BuildMeta, PKG_DIR, PUBLIC } from '../build'
import { ALLOWED_URL_HOSTS, CDN_HOSTS, checkBundleText, urlHosts } from '../src/bundle-check'
import { LIB_PATH } from '../src/worker'
import { ensureBuilt } from './built'

let meta: BuildMeta
const read = (path: string) => readFileSync(join(PUBLIC, path), 'utf8')
beforeAll(async () => {
  meta = await ensureBuilt()
}, 120_000)

describe('束の中身', () => {
  test('5つのファイル。束の道は、版の印つきで、Worker の決まりに合う', () => {
    expect(meta.files.map((f) => f.name).sort()).toEqual(['mermaid', 'react', 'runner', 'runner.html', 'sucrase'])
    for (const f of meta.files.filter((x) => x.name !== 'runner.html')) {
      expect(f.path).toMatch(LIB_PATH)
      expect(f.path.startsWith(`/lib/${f.name}.`)).toBe(true)
    }
  })
  test('どの束にも、外の配布元の URL が無い（出てくるホストは、全部、読み込み先でない一覧の中）', () => {
    for (const f of meta.files) {
      const text = read(f.path)
      expect({ file: f.path, problems: checkBundleText(text) }).toEqual({ file: f.path, problems: [] })
      for (const host of urlHosts(text)) {
        expect(CDN_HOSTS.test(host)).toBe(false)
        expect(Object.keys(ALLOWED_URL_HOSTS)).toContain(host)
      }
    }
  })
  test('runner と runner.html には、外のホストの URL が1つも無い', () => {
    expect(urlHosts(read(meta.files.find((f) => f.name === 'runner')?.path ?? ''))).toEqual([])
    expect(urlHosts(read('/runner.html'))).toEqual([])
  })
  test('Mermaid の束に ELK が無い（org.eclipse.elk の文字も、elkjs の元のファイルも）', () => {
    const text = read(meta.files.find((f) => f.name === 'mermaid')?.path ?? '')
    expect(text).not.toContain('org.eclipse.elk')
    // ELK の配置は登録しない（`layout: elk` の図は dagre で描く）。登録の名前も残らない。
    expect(text).not.toContain('elk.layered')
    expect(meta.inputs.filter((p) => /[\\/]elkjs[\\/]/.test(p))).toEqual([])
  })
  test('束に、遅れて読む import() も sourceMappingURL も無い', () => {
    for (const f of meta.files) {
      const text = read(f.path)
      expect(/\bimport\s*\(/.test(text)).toBe(false)
      expect(text).not.toContain('sourceMappingURL')
    }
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
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['mermaid', 'react', 'react-dom', 'sucrase'])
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
  })
})
