// 版を固定していること。エディターの依存が自由なライセンスで、有料の Tiptap（Pro）の拡張を使っていないこと。
// SPEC v05 T2a-1 と条件 b: @tiptap/* 3.35.0、@tiptap/y-tiptap 3.3.1、prosemirror-view を固定（T2a-5 の日本語入力の守りが
// これらの中の作りに頼る。上げるときは、日本語入力の試しと一緒に）。
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const PKG_DIR = join(import.meta.dir, '..')
const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

interface Installed {
  name: string
  version: string
  license: string
  dir: string
  deps: string[]
}

/** Finds an installed package as Node would from `from` (bun's store keeps a package's deps next to it). */
function findPackage(name: string, from: string): string | null {
  let dir = from
  for (;;) {
    const candidates = [join(dir, 'node_modules', name)]
    if (basename(dir) === 'node_modules' || basename(dirname(dir)) === 'node_modules') candidates.push(join(dir, name))
    for (const c of candidates) if (existsSync(join(c, 'package.json'))) return realpathSync(c)
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function read(dir: string): Installed {
  const j = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    name: string
    version: string
    license?: string | { type: string }
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
    peerDependenciesMeta?: Record<string, { optional?: boolean }>
  }
  const peers = Object.keys(j.peerDependencies ?? {}).filter((p) => !j.peerDependenciesMeta?.[p]?.optional)
  return {
    name: j.name,
    version: j.version,
    license: typeof j.license === 'string' ? j.license : (j.license?.type ?? ''),
    dir,
    deps: [...Object.keys(j.dependencies ?? {}), ...peers],
  }
}

/** Every package the editor needs at run time (dependencies and required peers, all the way down). */
function runtimeClosure(): Map<string, Installed> {
  const seen = new Map<string, Installed>()
  const queue: [string, string][] = Object.keys(pkg.dependencies).map((n) => [n, PKG_DIR])
  while (queue.length) {
    const [name, from] = queue.shift()!
    const dir = findPackage(name, from)
    if (!dir) throw new Error(`not installed: ${name} (needed from ${from})`)
    const info = read(dir)
    const key = `${info.name}@${info.version}`
    if (seen.has(key)) continue
    seen.set(key, info)
    for (const d of info.deps) queue.push([d, dir])
  }
  return seen
}

describe('pinned versions', () => {
  test('every dependency of the package is an exact version (no ranges)', () => {
    for (const [name, range] of Object.entries(pkg.dependencies))
      expect([name, range]).toEqual([name, expect.stringMatching(/^\d+\.\d+\.\d+$/)])
  })

  test('installed: Tiptap 3.35.0, @tiptap/y-tiptap 3.3.1, prosemirror-view 1.43.1, prosemirror-model 1.25.13, yjs 13.6.33; one copy each', () => {
    const all = [...runtimeClosure().values()]
    const versions = (name: string) => [...new Set(all.filter((p) => p.name === name).map((p) => p.version))]
    for (const p of all.filter((p) => p.name.startsWith('@tiptap/') && p.name !== '@tiptap/y-tiptap')) {
      expect([p.name, p.version]).toEqual([p.name, '3.35.0'])
    }
    expect(versions('@tiptap/y-tiptap')).toEqual(['3.3.1'])
    expect(versions('prosemirror-view')).toEqual(['1.43.1'])
    expect(versions('prosemirror-model')).toEqual(['1.25.13'])
    expect(versions('yjs')).toEqual(['13.6.33'])
    expect(versions('@tiptap/core')).toEqual(['3.35.0'])
  })
})

describe('licenses', () => {
  test('no paid Tiptap extension (@tiptap-pro) is a dependency or installed', () => {
    const all = [...runtimeClosure().values()]
    expect(all.filter((p) => p.name.startsWith('@tiptap-pro/'))).toEqual([])
    expect(
      Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => n.startsWith('@tiptap-pro/')),
    ).toEqual([])
    const store = join(PKG_DIR, '..', '..', 'node_modules', '.bun')
    if (existsSync(store)) {
      const names = (Bun.spawnSync(['ls', store]).stdout.toString() ?? '').split('\n')
      expect(names.filter((n) => n.startsWith('@tiptap-pro+'))).toEqual([])
    }
  })

  test('every run-time dependency has a free license (MIT, ISC, BSD, Apache-2.0)', () => {
    const allowed = /^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD)$/
    const all = [...runtimeClosure().values()].map((p) => `${p.name}@${p.version} ${p.license}`)
    expect(all.filter((line) => !allowed.test(line.split(' ')[1] ?? ''))).toEqual([])
    // 結果の文書のために、一覧をテストの出力に出せるようにしておく。
    expect(all.length).toBeGreaterThan(20)
    if (process.env.SHOW_LICENSES) console.log(all.sort().join('\n'))
  })
})
