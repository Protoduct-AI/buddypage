// テストの入口で、Bun の版を確かめる（TB-1。SPEC v08 の 2e 章 E2）。
//
//   bun scripts/check-bun-version.ts
//
// わけ: Bun 自身は package.json の `packageManager` も `engines.bun` も見ない。古い Bun（1.3.x は、画面の単体テストを
// まとめて回すと落ちて固まることがある）のまま、黙ってテストが回らないように、根の `packageManager` の版より古ければ、
// 版の名前と上げ方を出して止める（終了 1）。新しい版は通す。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'

/** `bun@1.4.5` から `1.4.5` を取り出す。形が違えば null。 */
export function pinnedVersion(packageManager: unknown): string | null {
  if (typeof packageManager !== 'string') return null
  const m = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager.trim())
  return m ? m[1] : null
}

/** a が b より古ければ負、同じなら 0、新しければ正。`1.4.5` や `1.4.5-canary.1+abc` の数の部分だけを比べる。 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
    if (!m) throw new Error(`check-bun-version: 版の形が分からない: ${v}`)
    return [Number(m[1]), Number(m[2]), Number(m[3])]
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

/** 通れば null、止めるときは、出す文を返す。 */
export function checkBunVersion(running: string, packageManager: unknown): string | null {
  const want = pinnedVersion(packageManager)
  if (!want)
    return `check-bun-version: package.json の packageManager が "bun@x.y.z" の形でない（${JSON.stringify(packageManager)}）`
  if (compareVersions(running, want) >= 0) return null
  return [
    `check-bun-version: Bun ${running} は古い。このリポジトリは Bun ${want} 以上で回す（package.json の packageManager）。`,
    `  1.3.x は、画面の単体テストをまとめて回すと落ちて固まることがある。`,
    `  上げ方: curl -fsSL https://bun.sh/install | bash -s "bun-v${want}"`,
    `  （ほかの作業と同じ Bun を使っているときは、別の置き場に入れて、PATH の先頭に置いてもよい）`,
  ].join('\n')
}

if (import.meta.main) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { packageManager?: unknown }
  const problem = checkBunVersion(Bun.version, pkg.packageManager)
  if (problem) {
    console.error(problem)
    process.exit(1)
  }
}
