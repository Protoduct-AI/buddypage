// 中身の Worker が配るファイルを作る（`bun run build`。テストと `bun run licenses` も呼ぶ）。
//
// 出すもの（dist/public。中身の Worker の静的ファイル。これより多くは置かない）:
//   runner.html
//   lib/runner.<印>.js   runner（src/runner/runner.ts）
//   lib/react.<印>.js    React・ReactDOM 19（版は package.json で固定）
//   lib/sucrase.<印>.js  Sucrase
//   lib/mermaid.<印>.js  Mermaid（ELK を抜いて束ね直したもの。SPEC v07 4.8 の P6）
//   pdf.html                    PDF の枠（SPEC_files_v02 の 8.3。TD-3）
//   lib/pdfjs.<印>.js           pdf.js 6.5.438 の legacy の表示の芯 + 枠の糸（src/pdf/frame.ts）。classic の IIFE
//   lib/pdfjs-worker.<印>.js    pdf.js の Worker（legacy/build/pdf.worker.mjs）を classic の IIFE に組み直したもの
//   pdfjs/cmaps/*.bcmap, pdfjs/wasm/*.wasm   pdf.js の付属のファイル（src/pdf/files.ts の一覧だけ。標準の書体は配らない）
//   slide.html                  スライドの枠（SPEC_slides_ext_v02 の 8.2。TG-4）
//   lib/slide.<印>.js           スライドの枠の糸（src/slide/frame.ts）。`@font-face` の CSS を中に入れる（8.3 の 2）
//   fonts/v<番号>/<書体>/*.woff2, OFL.txt   本体の packages/web/public/fonts/v<番号>/ と同じファイル（fonts.css は配らない）
// 印は、中身の SHA-256 の頭 16 字（中身が変われば道が変わるので、長く覚えさせてよい。P7）。
// dist/build-meta.json: 道・大きさ・束に入った元のファイルの一覧（`bun run licenses` が読む）。
//
// 束ねは esbuild（wrangler と同じ版。Bun の束ねでは Mermaid が動かなかった。TP-0 の 6章）。
// 止める条件: Mermaid が `elkjs` を読む・束に `org.eclipse.elk` の文字がある・束に、許していない外のホストの URL がある
// （bundle-check.ts）。

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import * as esbuild from 'esbuild'
import { type BundleCheckOptions, checkBundleText, fontCssProblems } from './src/bundle-check'
import { PDFJS_CMAPS, PDFJS_NOT_SERVED, PDFJS_STANDARD_FONTS, PDFJS_WASM, pdfjsAssetPaths } from './src/pdf/files'
import { FONT_PATH, FONTS_BASE, rewriteFontCss } from './src/slide/fonts'

export const PKG_DIR = import.meta.dir
export const DIST = join(PKG_DIR, 'dist')
export const PUBLIC = join(DIST, 'public')
export const META = join(DIST, 'build-meta.json')
/** 本体が配る書体の置き場（版のフォルダ `v<番号>` が1つだけある。packages/web/FONTS.md）。 */
export const FONTS_SRC = join(PKG_DIR, '..', 'web', 'public', 'fonts')

export interface BuiltFile {
  name: string
  path: string
  bytes: number
  gzip: number
}
export interface BuildMeta {
  files: BuiltFile[]
  /** 束に入った元のファイル（絶対の道）。 */
  inputs: string[]
}

/** Mermaid の、遅れて読む ELK の塊（`dist/chunks/mermaid.core/elk-<印>.mjs`）。 */
const ELK_CHUNK = /[\\/]mermaid[\\/]dist[\\/]chunks[\\/]mermaid\.core[\\/]elk-[A-Z0-9]+\.mjs$/

/** Mermaid の配置の登録の塊（`dist/chunks/mermaid.core/chunk-<印>.mjs`）の中の、ELK を登録する式。 */
const LAYOUT_REGISTRY = /[\\/]mermaid[\\/]dist[\\/]chunks[\\/]mermaid\.core[\\/]chunk-[A-Z0-9]+\.mjs$/
const ELK_LOADERS = '...elkLayoutLoaders()'
let elkLoadersRemoved = 0

const noElk: esbuild.Plugin = {
  name: 'no-elk',
  setup(b) {
    b.onResolve({ filter: /^elkjs(\/|$)/ }, (args) => ({
      errors: [{ text: `elkjs must not be bundled (imported from ${args.importer})` }],
    }))
    // ELK の配置を登録しない（Mermaid の公式の小さい版と同じ形。12 は既定の配置が "elk" で、登録が無ければ dagre に戻る）。
    b.onLoad({ filter: LAYOUT_REGISTRY }, async (args) => {
      const src = await Bun.file(args.path).text()
      if (!src.includes(ELK_LOADERS)) return undefined
      const count = src.split(ELK_LOADERS).length - 1
      if (count !== 1) return { errors: [{ text: `expected one "${ELK_LOADERS}" in ${args.path}, found ${count}` }] }
      elkLoadersRemoved++
      return { contents: src.replace(ELK_LOADERS, '/* ELK layout removed (SPEC v07 4.8 P6) */'), loader: 'js' }
    })
    b.onLoad({ filter: ELK_CHUNK }, () => ({
      contents:
        'export const render = async () => { throw new Error("The ELK layout is not included. Remove `layout: elk` to draw this diagram.") }\n',
      loader: 'js',
    }))
  },
}

const common: esbuild.BuildOptions = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  write: false,
  metafile: true,
  legalComments: 'eof',
  charset: 'utf8',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'error',
  absWorkingDir: import.meta.dir,
}

/** pdf.js の置き場（package.json で版を固定。6.5.438）。 */
export const PDFJS_DIR = dirname(Bun.resolveSync('pdfjs-dist/package.json', PKG_DIR))

/**
 * pdf.js の束に残る `import(` の数（bundle-check.ts の dynamicImports）。主: Worker を blob: の module で作る文字の中の1つと、
 * Worker の無いときの「主の糸で解く」の1つ。Worker: wasm の代わりの JS を読む1つ。どれも PDF の枠では動かない道。
 */
export const PDFJS_DYNAMIC_IMPORTS = { pdfjs: 2, 'pdfjs-worker': 1 } as const

/**
 * pdf.js の配布物は ESM だけ。閉じた枠では classic でしか読めないので、IIFE に組み直す（TD-0 (1) の報告の 3章・8章の 1）。
 * emscripten の部分に残る `import.meta.url`（IIFE では文法の誤り）は、`self.location.href` に置き換える（ファイルの場所を
 * 探すのにしか使わず、pdf.js は wasm を `wasmUrl` から自分で読むので、効かない）。残っていないかは checkBundleText が見る。
 */
const pdfjsOptions: esbuild.BuildOptions = {
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': 'self.location.href' },
  // pdf.js は Node のときだけ読む部品（fs など）を、文字の名前で `import()` する。束ねに入れない。
  external: ['fs', 'http', 'https', 'url', 'path', 'zlib', 'stream', '@napi-rs/canvas'],
}

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex').slice(0, 16)

export async function build(): Promise<BuildMeta> {
  elkLoadersRemoved = 0
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(join(PUBLIC, 'lib'), { recursive: true })
  const files: BuiltFile[] = []
  const inputs = new Set<string>()

  const emit = (name: string, relPath: string, data: Uint8Array, check: BundleCheckOptions = {}) => {
    const text = new TextDecoder().decode(data)
    const problems = checkBundleText(text, check)
    if (problems.length > 0) throw new Error(`build: ${relPath}:\n  ${problems.join('\n  ')}`)
    const full = join(PUBLIC, relPath)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
    files.push({ name, path: `/${relPath}`, bytes: data.length, gzip: gzipSync(data).length })
  }

  const bundle = async (
    name: string,
    entry: string,
    extra: esbuild.BuildOptions = {},
    check: BundleCheckOptions = {},
  ) => {
    const res = await esbuild.build({
      ...common,
      ...extra,
      entryPoints: [isAbsolute(entry) ? entry : join(PKG_DIR, entry)],
    })
    for (const input of Object.keys(res.metafile?.inputs ?? {})) inputs.add(join(PKG_DIR, input))
    const out = res.outputFiles?.[0]
    if (!out) throw new Error(`build: no output for ${name}`)
    const rel = `lib/${name}.${hash(out.contents)}.js`
    emit(name, rel, out.contents, check)
    return `/${rel}`
  }

  const libs = {
    react: await bundle('react', 'src/lib/react.ts'),
    sucrase: await bundle('sucrase', 'src/lib/sucrase.ts'),
    mermaid: await bundle('mermaid', 'src/lib/mermaid.ts', { plugins: [noElk] }),
  }
  if (elkLoadersRemoved !== 1)
    throw new Error(`build: the ELK layout registration was not found in Mermaid (${elkLoadersRemoved})`)
  const runner = await bundle('runner', 'src/runner/runner.ts', { define: { __BP_LIBS__: JSON.stringify(libs) } })
  const html = readFileSync(join(PKG_DIR, 'src/runner/runner.html'), 'utf8').replace('__RUNNER_JS__', runner)
  if (html.includes('__RUNNER_JS__')) throw new Error('build: runner.html template was not filled')
  emit('runner.html', 'runner.html', new TextEncoder().encode(html))

  // PDF の枠（TD-3）。Worker の束を先に作り、その名前を主の束に入れる。
  const pdfWorker = await bundle('pdfjs-worker', join(PDFJS_DIR, 'legacy/build/pdf.worker.mjs'), pdfjsOptions, {
    dynamicImports: PDFJS_DYNAMIC_IMPORTS['pdfjs-worker'],
    noImportMeta: true,
  })
  const pdfMain = await bundle(
    'pdfjs',
    'src/pdf/frame.ts',
    {
      ...pdfjsOptions,
      define: { ...pdfjsOptions.define, __PDFJS_WORKER_FILE__: JSON.stringify(pdfWorker.split('/').pop()) },
    },
    { dynamicImports: PDFJS_DYNAMIC_IMPORTS.pdfjs, noImportMeta: true },
  )
  const pdfHtml = readFileSync(join(PKG_DIR, 'src/pdf/pdf.html'), 'utf8').replace('__PDFJS_JS__', pdfMain)
  if (pdfHtml.includes('__PDFJS_JS__')) throw new Error('build: pdf.html template was not filled')
  emit('pdf.html', 'pdf.html', new TextEncoder().encode(pdfHtml))
  copyPdfjsAssets(files, inputs)

  // スライドの枠（TG-4）。書体を先に写し、`@font-face` の CSS（URL は写した道）を枠の糸の束に入れる。
  const fontCss = copyFonts(files, inputs)
  const slide = await bundle('slide', 'src/slide/frame.ts', { define: { __BP_FONT_CSS__: JSON.stringify(fontCss) } })
  const slideHtml = readFileSync(join(PKG_DIR, 'src/slide/slide.html'), 'utf8').replace('__SLIDE_JS__', slide)
  if (slideHtml.includes('__SLIDE_JS__')) throw new Error('build: slide.html template was not filled')
  emit('slide.html', 'slide.html', new TextEncoder().encode(slideHtml))

  const meta: BuildMeta = { files, inputs: [...inputs].sort() }
  writeFileSync(META, `${JSON.stringify(meta, null, 1)}\n`)
  return meta
}

/**
 * pdf.js の付属のファイルを、一覧（src/pdf/files.ts）のとおりに写す。付属のファイルと一覧が違えば（pdf.js の版を上げて
 * 増えた・減った）、止める。配らないと決めたもの（quickjs-eval など）は写さない。
 */
function copyPdfjsAssets(files: BuiltFile[], inputs: Set<string>) {
  const listed = (dir: string, keep: (n: string) => boolean) => readdirSync(join(PDFJS_DIR, dir)).filter(keep).sort()
  const same = (what: string, actual: string[], expected: readonly string[]) => {
    const want = [...expected].sort()
    if (JSON.stringify(actual) !== JSON.stringify(want))
      throw new Error(`build: pdfjs-dist ${what} differ from src/pdf/files.ts (update the list after reading them)`)
  }
  same(
    'cmaps',
    listed('cmaps', (n) => n.endsWith('.bcmap')),
    PDFJS_CMAPS.map((n) => `${n}.bcmap`),
  )
  same(
    'standard_fonts',
    listed('standard_fonts', (n) => !n.startsWith('LICENSE')),
    PDFJS_STANDARD_FONTS,
  )
  const wasm = listed('wasm', (n) => !n.startsWith('LICENSE'))
  same(
    'wasm',
    wasm.filter((n) => !PDFJS_NOT_SERVED.includes(`wasm/${n}`)),
    PDFJS_WASM,
  )
  for (const path of pdfjsAssetPaths()) {
    const rel = path.slice(1) // pdfjs/…
    const src = join(PDFJS_DIR, rel.slice('pdfjs/'.length))
    const data = readFileSync(src)
    const full = join(PUBLIC, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
    inputs.add(src)
    files.push({ name: rel, path, bytes: data.length, gzip: gzipSync(data).length })
  }
}

/**
 * 本体の書体（packages/web/public/fonts/v<番号>/）を、同じ道の形で dist/public/fonts/ に写す（fonts.css は写さない）。
 * 返すのは、枠の糸の束に入れる `@font-face` の CSS（URL を `/fonts/v<番号>/…` にしたもの）。CSS の中の URL が全部、
 * 写したファイルにあることを確かめる（fontCssProblems）。
 */
function copyFonts(files: BuiltFile[], inputs: Set<string>): string {
  const versions = readdirSync(FONTS_SRC, { withFileTypes: true }).filter((e) => e.isDirectory())
  if (versions.length !== 1 || !/^v[0-9]+$/.test(versions[0]?.name ?? ''))
    throw new Error(`build: expected one version folder in ${FONTS_SRC} (packages/web/FONTS.md)`)
  const version = versions[0]?.name ?? ''
  const root = join(FONTS_SRC, version)
  const served = new Set<string>()
  for (const family of readdirSync(root, { withFileTypes: true })) {
    if (!family.isDirectory()) continue
    for (const file of readdirSync(join(root, family.name)).sort()) {
      const path = `${FONTS_BASE}${version}/${family.name}/${file}`
      if (!FONT_PATH.test(path)) throw new Error(`build: unexpected font file ${path}`)
      const src = join(root, family.name, file)
      const data = readFileSync(src)
      const rel = path.slice(1)
      const full = join(PUBLIC, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, data)
      inputs.add(src)
      files.push({ name: rel, path, bytes: data.length, gzip: gzipSync(data).length })
      served.add(path)
    }
  }
  const cssPath = join(root, 'fonts.css')
  const css = rewriteFontCss(readFileSync(cssPath, 'utf8'), version)
  inputs.add(cssPath)
  const problems = fontCssProblems(css, served)
  if (problems.length > 0) throw new Error(`build: fonts.css:\n  ${problems.join('\n  ')}`)
  return css
}

if (import.meta.main) {
  // esbuild の metafile の道は、今いるフォルダからの相対なので、パッケージのフォルダで動かす。
  process.chdir(PKG_DIR)
  const meta = await build()
  const line = (path: string, bytes: number, gzip: number | string) =>
    console.log(
      `${path.padEnd(40)} ${String(bytes).padStart(9)} B  ${typeof gzip === 'number' ? `gzip ${String(gzip).padStart(8)} B` : gzip}`,
    )
  for (const f of meta.files.filter((x) => !x.path.startsWith('/pdfjs/') && !x.path.startsWith(FONTS_BASE)))
    line(f.path, f.bytes, f.gzip)
  for (const dir of ['/pdfjs/cmaps/', '/pdfjs/wasm/', FONTS_BASE]) {
    const group = meta.files.filter((x) => x.path.startsWith(dir))
    line(
      dir,
      group.reduce((a, x) => a + x.bytes, 0),
      `${group.length} files`,
    )
  }
}
