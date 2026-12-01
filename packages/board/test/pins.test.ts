// 版の固定、依存のライセンス、Excalidraw に頼らないこと、文字の幅の表が今の書体のファイルと合っていること。
//   - yjs 13.6.33（文書と同じ）、fractional-indexing 3.2.0（Excalidraw 0.18.1 が使う版。重なりの順の印の形を合わせる）。
//   - 実行時の依存（束に入るもの）は MIT か CC0-1.0 だけ。
//   - Excalidraw の型を外に出さない: src のどこも @excalidraw を読み込まない。package.json の依存にも無い。
//   - 表（src/font-metrics.generated.ts）は、画面が配る書体のファイルから作り直したものと同じ（書体を替えたら落ちる）。
import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { generate, sourceHashes } from '../scripts/build-font-metrics'
import { BOARD_FONT_FAMILIES, FONT_FAMILY_BODY } from '../src/elements'
import { ADVANCES, FONT_SOURCES_SHA256, MAX_POSITIVE_KERN, PAIR_PLUS } from '../src/font-metrics.generated'

const PKG_DIR = join(import.meta.dir, '..')
const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as {
  name: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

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

interface Installed {
  name: string
  version: string
  license: string
}

/** 実行時に要る全部（依存と、要る peer の、その先まで）。 */
function runtimeClosure(): Installed[] {
  const seen = new Map<string, Installed>()
  const queue: [string, string][] = Object.keys(pkg.dependencies).map((n) => [n, PKG_DIR])
  while (queue.length) {
    const [name, from] = queue.shift()!
    const dir = findPackage(name, from)
    if (!dir) throw new Error(`not installed: ${name}`)
    const j = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string
      version: string
      license?: string
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
      peerDependenciesMeta?: Record<string, { optional?: boolean }>
    }
    const key = `${j.name}@${j.version}`
    if (seen.has(key)) continue
    seen.set(key, { name: j.name, version: j.version, license: j.license ?? '' })
    const peers = Object.keys(j.peerDependencies ?? {}).filter((p) => !j.peerDependenciesMeta?.[p]?.optional)
    for (const d of [...Object.keys(j.dependencies ?? {}), ...peers]) queue.push([d, dir])
  }
  return [...seen.values()]
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)],
  )
}

describe('版とライセンス', () => {
  test('名前は @app/board。実行時の依存は yjs 13.6.33 と fractional-indexing 3.2.0 と、同じリポジトリの @app/shared・@app/ykv だけ（決まった版）', () => {
    expect(pkg.name).toBe('@app/board')
    expect(pkg.dependencies).toEqual({
      '@app/shared': 'workspace:*',
      '@app/ykv': 'workspace:*',
      'fractional-indexing': '3.2.0',
      yjs: '13.6.33',
    })
  })

  test('入っている版と、実行時の依存のライセンス（MIT か CC0-1.0 だけ）', () => {
    const all = runtimeClosure()
    const v = (name: string) => all.filter((p) => p.name === name).map((p) => p.version)
    expect(v('yjs')).toEqual(['13.6.33'])
    expect(v('fractional-indexing')).toEqual(['3.2.0'])
    expect(v('lib0')).toEqual(['0.2.120'])
    // 同じリポジトリのパッケージ（@app/*。ライセンスの欄を持たない）は飛ばし、その先の依存は見る。
    for (const p of all) {
      if (p.name.startsWith('@app/')) continue
      expect([p.name, ['MIT', 'CC0-1.0'].includes(p.license)]).toEqual([p.name, true])
    }
    if (process.env.SHOW_LICENSES) console.log(all.map((p) => `${p.name}@${p.version} ${p.license}`).join('\n'))
  })

  test('開発だけの道具の版も決まっている（fontkit・Arimo は表を作るときとテストの物差しだけ）', () => {
    expect(pkg.devDependencies.fontkit).toBe('3.0.0')
    expect(pkg.devDependencies['@fontsource/arimo']).toBe('5.3.0')
  })
})

describe('Excalidraw に頼らない（型を外に出さない）', () => {
  test('src のどのファイルも @excalidraw を読み込まない。依存にも無い', () => {
    for (const f of walk(join(PKG_DIR, 'src'))) {
      const text = readFileSync(f, 'utf8')
      expect([f, /from\s+['"]@excalidraw|import\(\s*['"]@excalidraw|require\(\s*['"]@excalidraw/.test(text)]).toEqual([
        f,
        false,
      ])
    }
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((n) => n.startsWith('@excalidraw'))).toBe(
      false,
    )
  })

  test('src は DOM と bun の道具を使わない（サーバー入口の型の検査は tsconfig.server.json。ここでは名前で見張る）', () => {
    for (const f of walk(join(PKG_DIR, 'src'))) {
      const text = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')
      expect([f, /\b(document|window|navigator|Bun\.|node:)\b/.test(text)]).toEqual([f, false])
    }
  })
})

describe('文字の幅の表（SPEC v06 3a 章 R8）', () => {
  test('表は、書体のファイルの版（ハッシュ）と結んである。今のファイルのハッシュと同じ（替えたら落ちる）', () => {
    expect(Object.keys(FONT_SOURCES_SHA256).sort()).toEqual(['arimo', 'inter', 'notoSansJp'])
    for (const h of Object.values(FONT_SOURCES_SHA256)) expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect({ ...FONT_SOURCES_SHA256 }).toEqual(sourceHashes())
  })

  test('書体の番号は定数（Excalidraw の 2 = Helvetica）。段3a で使う番号はこれだけ', () => {
    expect(FONT_FAMILY_BODY).toBe(2)
    expect([...BOARD_FONT_FAMILIES]).toEqual([2])
  })

  test('表は、画面が配っている書体のファイル（packages/web/public/fonts）から作り直したものと同じ', () => {
    const fresh = generate()
    expect(ADVANCES.length).toBeGreaterThan(400)
    expect([...ADVANCES]).toEqual(fresh.advances)
    expect([...PAIR_PLUS]).toEqual(fresh.pairPlus)
    expect(MAX_POSITIVE_KERN).toBe(fresh.maxPositiveKern)
    expect({ ...FONT_SOURCES_SHA256 }).toEqual(fresh.hashes)
  }, 30_000)
})
