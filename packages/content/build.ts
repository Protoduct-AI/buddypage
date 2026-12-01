// 中身の Worker が配るファイルを作る（`bun run build`。テストと `bun run licenses` も呼ぶ）。
//
// 出すもの（dist/public。中身の Worker の静的ファイル。これより多くは置かない）:
//   runner.html
//   lib/runner.<印>.js   runner（src/runner/runner.ts）
//   lib/react.<印>.js    React・ReactDOM 19（版は package.json で固定）
//   lib/sucrase.<印>.js  Sucrase
//   lib/mermaid.<印>.js  Mermaid（ELK を抜いて束ね直したもの。SPEC v07 4.8 の P6）
// 印は、中身の SHA-256 の頭 16 字（中身が変われば道が変わるので、長く覚えさせてよい。P7）。
// dist/build-meta.json: 道・大きさ・束に入った元のファイルの一覧（`bun run licenses` が読む）。
//
// 束ねは esbuild（wrangler と同じ版。Bun の束ねでは Mermaid が動かなかった。TP-0 の 6章）。
// 止める条件: Mermaid が `elkjs` を読む・束に `org.eclipse.elk` の文字がある・束に、許していない外のホストの URL がある
// （bundle-check.ts）。

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import * as esbuild from 'esbuild'
import { checkBundleText } from './src/bundle-check'

export const PKG_DIR = import.meta.dir
export const DIST = join(PKG_DIR, 'dist')
export const PUBLIC = join(DIST, 'public')
export const META = join(DIST, 'build-meta.json')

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

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex').slice(0, 16)

export async function build(): Promise<BuildMeta> {
  elkLoadersRemoved = 0
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(join(PUBLIC, 'lib'), { recursive: true })
  const files: BuiltFile[] = []
  const inputs = new Set<string>()

  const emit = (name: string, relPath: string, data: Uint8Array) => {
    const text = new TextDecoder().decode(data)
    const problems = checkBundleText(text)
    if (problems.length > 0) throw new Error(`build: ${relPath}:\n  ${problems.join('\n  ')}`)
    const full = join(PUBLIC, relPath)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
    files.push({ name, path: `/${relPath}`, bytes: data.length, gzip: gzipSync(data).length })
  }

  const bundle = async (name: string, entry: string, extra: esbuild.BuildOptions = {}) => {
    const res = await esbuild.build({ ...common, ...extra, entryPoints: [join(PKG_DIR, entry)] })
    for (const input of Object.keys(res.metafile?.inputs ?? {})) inputs.add(join(PKG_DIR, input))
    const out = res.outputFiles?.[0]
    if (!out) throw new Error(`build: no output for ${name}`)
    const rel = `lib/${name}.${hash(out.contents)}.js`
    emit(name, rel, out.contents)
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

  const meta: BuildMeta = { files, inputs: [...inputs].sort() }
  writeFileSync(META, `${JSON.stringify(meta, null, 1)}\n`)
  return meta
}

if (import.meta.main) {
  // esbuild の metafile の道は、今いるフォルダからの相対なので、パッケージのフォルダで動かす。
  process.chdir(PKG_DIR)
  const meta = await build()
  for (const f of meta.files)
    console.log(`${f.path.padEnd(36)} ${String(f.bytes).padStart(9)} B  gzip ${String(f.gzip).padStart(8)} B`)
}
