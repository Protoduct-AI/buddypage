// 名前の検査。`bun run lint` が呼ぶ。
//
// 見ること:
// 1. 製品の名前（@app/shared の PRODUCT.name）を、コードに直に書いていない。書いてよいのは
//    packages/shared/src/product.ts だけ（SPEC 12章「コードの中の名前は1か所の設定で変えられる」）。
// 2. 元にしたソースの名前（Glance）を、製品の名前として残していない。コメントの中の出どころの説明は
//    よい（コメントを除いた中身に出てこなければ通る）。
// 3. 上流の会社の名前が、どこにも残っていない（コメントも含む。NOTICE と許諾文は別）。
//
// 文書（*.md）は見ない。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PRODUCT } from '../packages/shared/src/product'
import { ROOT, stripComments, walk } from './lib/files'

const CODE = /\.(ts|tsx|js|mjs|cjs|css|html|json|jsonc|toml)$/
const PRODUCT_FILE = 'packages/shared/src/product.ts'
// この検査そのものと、そのテストは、探す名前を文字で持つ。
const SELF = new Set(['scripts/check-names.ts', 'scripts/check-names.test.ts'])

export interface Finding {
  file: string
  line: number
  rule: 'product-name' | 'upstream-name' | 'vendor-name'
  text: string
}

const VENDOR = new RegExp(['pl', 'ivo'].join(''), 'i')
const UPSTREAM = /glance/i
/** 出どころを示す道（その名前は数えない）と、上流の会社の名前だけを見るフォルダ。手元だけの分は、公開用の木では落ちる。 */
const SOURCE_DIRS: string[] = []
const VENDOR_ONLY_DIRS: string[] = ['docs']

export function checkText(file: string, text: string, productName: string = PRODUCT.name): Finding[] {
  const findings: Finding[] = []
  const code = stripComments(text).split('\n')
  const raw = text.split('\n')
  for (let i = 0; i < raw.length; i++) {
    const snippet = raw[i].trim().slice(0, 120)
    if (VENDOR.test(raw[i])) findings.push({ file, line: i + 1, rule: 'vendor-name', text: snippet })
    // 止め置きのフォルダの名前は、出どころを示す道なので、数えない。
    if (UPSTREAM.test(SOURCE_DIRS.reduce((line, dir) => line.replaceAll(dir, ''), code[i] ?? '')))
      findings.push({ file, line: i + 1, rule: 'upstream-name', text: snippet })
    if (file !== PRODUCT_FILE && (code[i] ?? '').includes(productName)) {
      findings.push({ file, line: i + 1, rule: 'product-name', text: snippet })
    }
  }
  return findings
}

/** 検査するファイル。生きているコードの全部（止め置きは、上流の会社の名前だけを別に見る）。 */
export function liveFiles(): string[] {
  const inCode = (p: string) => CODE.test(p) && !SELF.has(p) && !p.endsWith('bun.lock')
  return [
    ...walk('packages', inCode),
    ...walk('scripts', inCode),
    ...walk('e2e', inCode),
    ...walk('stubs', inCode),
    ...['package.json', 'biome.json', 'tsconfig.base.json', 'playwright.config.ts'].filter((p) => walk(p).length > 0),
  ]
}

export function run(): Finding[] {
  const findings: Finding[] = []
  for (const file of liveFiles()) findings.push(...checkText(file, readFileSync(join(ROOT, file), 'utf8')))
  // 止め置き: 元のソースの名前は残っていてよい（戻すときに直す）。上流の会社の名前だけ見る。
  for (const file of [...VENDOR_ONLY_DIRS.flatMap((dir) => walk(dir)), 'README.md']) {
    let text: string
    try {
      text = readFileSync(join(ROOT, file), 'utf8')
    } catch {
      continue
    }
    text.split('\n').forEach((line, i) => {
      if (VENDOR.test(line)) findings.push({ file, line: i + 1, rule: 'vendor-name', text: line.trim().slice(0, 120) })
    })
  }
  return findings
}

if (import.meta.main) {
  const findings = run()
  const label = {
    'product-name': '製品の名前の直書き（@app/shared の PRODUCT を使う）',
    'upstream-name': '元にしたソースの名前が、コードに残っている',
    'vendor-name': '上流の会社の名前が残っている',
  }
  for (const f of findings) console.error(`${f.file}:${f.line}: ${label[f.rule]}: ${f.text}`)
  if (findings.length > 0) {
    console.error(`\ncheck-names: ${findings.length} 件`)
    process.exit(1)
  }
  console.log('check-names: 問題なし')
}
