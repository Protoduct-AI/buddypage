// 計算の Worker の中身を、1回の呼び出しごとに作り直せる形に組む（TS-2b。src/core.ts の頭の理由）。
//
//   bun scripts/build-core.ts        gen/core.js（`createCore()`）と gen/ironcalc.wasm を作る
//
// - src/core-entry.ts（src/core.ts と `@app/sheet/engine`、IronCalc の糊）を1つの IIFE に束ね、`export function createCore()`
//   の中に置く。呼ぶたびに、束の頭からもう一度動く（糊の `wasm`・文字の表・止まった印が新しくなる）。`eval` は使わない。
// - 糊が `new WebAssembly.Instance` を呼ぶ所を、包みの中だけで見張り、その Instance のメモリーを中身に渡す（測る用）。
// - wasm は `@app/sheet` が持つ IronCalc のものを写す。SHA-256 が `IRONCALC_WASM_SHA256` と違えば止まる（S12）。
// - gen/ は git に入れない（`wrangler deploy` と `wrangler dev` の前に、wrangler.jsonc の `build.command` がこれを動かす）。

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IRONCALC_WASM_SHA256 } from '@app/sheet'
import { wasmPath } from '@app/sheet/engine-node'

const DIR = join(import.meta.dir, '..')
const GEN = join(DIR, 'gen')

export async function buildCore(): Promise<{ js: string; wasm: string; bytes: number }> {
  const res = await Bun.build({
    entrypoints: [join(DIR, 'src', 'core-entry.ts')],
    format: 'iife',
    target: 'browser',
    minify: false,
    metafile: true,
  } as Parameters<typeof Bun.build>[0])
  if (!res.success) throw new Error(`build-core: ${res.logs.map(String).join('\n')}`)
  const body = await res.outputs[0].text()
  if (/\bimport\.meta\b|\bimport\s*\(|\beval\s*\(|new Function\b/.test(body))
    throw new Error('build-core: the bundle must not use import.meta, dynamic import, eval or new Function')
  const js = [
    '// 組んだもの（scripts/build-core.ts）。手で直さない。git に入れない。',
    '// 中身: packages/calc/src/core.ts、@app/sheet（式の検査と組み立て）、IronCalc の糊（@ironcalc/wasm 0.9.1、MIT OR Apache-2.0。',
    '// 出典と注記は IronCalc の THIRD-PARTY-NOTICES.md と、リポジトリの NOTICE）。',
    'export function createCore() {',
    '  let out',
    '  let setMem',
    '  const __calcCoreOut = (c, s) => {',
    '    out = c',
    '    setMem = s',
    '  }',
    '  const WebAssembly = Object.create(globalThis.WebAssembly, {',
    '    Instance: {',
    '      value: function Instance(module, imports) {',
    '        const instance = new globalThis.WebAssembly.Instance(module, imports)',
    '        setMem(instance.exports.memory instanceof globalThis.WebAssembly.Memory ? instance.exports.memory : null)',
    '        return instance',
    '      },',
    '    },',
    '  });',
    `;${body};`,
    '  return out',
    '}',
    '',
  ].join('\n')
  const wasm = readFileSync(wasmPath())
  const hash = createHash('sha256').update(wasm).digest('hex')
  if (hash !== IRONCALC_WASM_SHA256) throw new Error(`build-core: IronCalc wasm hash ${hash} is not the pinned one`)
  mkdirSync(GEN, { recursive: true })
  const jsPath = join(GEN, 'core.js')
  const wasmOut = join(GEN, 'ironcalc.wasm')
  writeFileSync(jsPath, js)
  writeFileSync(wasmOut, wasm)
  // 束に入ったファイル（ライセンスの一覧 `bun run licenses` が読む。wasm も入れる）。
  const meta = (res as { metafile?: { inputs: Record<string, unknown> } }).metafile
  const inputs = Object.keys(meta?.inputs ?? {}).map((p) => (p.startsWith('/') ? p : join(DIR, p)))
  writeFileSync(join(GEN, 'build-meta.json'), JSON.stringify({ inputs: [...inputs, wasmPath()] }, null, 2))
  writeFileSync(
    join(GEN, 'core.d.ts'),
    "import type { CalcCore } from '../src/core'\nexport declare function createCore(): CalcCore\n",
  )
  return { js: jsPath, wasm: wasmOut, bytes: js.length }
}

if (import.meta.main) {
  const r = await buildCore()
  console.log(`build-core: ${r.js} (${(r.bytes / 1024).toFixed(0)} KiB), ${r.wasm}`)
}
