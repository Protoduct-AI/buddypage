// 版と移行の決まりを見張る（TO-5。lint の段）。決まりは scripts/lib/release.ts の頭。
//
//   bun scripts/check-release.ts            確かめる（1つでも外れていれば 1 で終わる）
//   bun scripts/check-release.ts --record   新しい版を出すとき（手で）: released.json を今の移行の一覧と SHA-256 で書き直す。
//                                           基準のコミットは --commit <40字>、版は --version <x.y.z> で渡す

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'
import { checkChangelog, checkMigrations, migrationCautions, parseVersion, type Released, sha256 } from './lib/release'

export const DRIZZLE_DIR = join(ROOT, 'packages', 'api', 'drizzle')
export const RELEASED_FILE = join(DRIZZLE_DIR, 'released.json')
export const CHANGELOG_FILE = join(ROOT, 'CHANGELOG.md')

export function readMigrationSet(dir = DRIZZLE_DIR) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
  const read = <T>(p: string): T | null => {
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as T
    } catch {
      return null
    }
  }
  return {
    files,
    journal: read<{ entries: { idx: number; tag: string }[] }>(join(dir, 'meta', '_journal.json')),
    released: read<Released>(join(dir, 'released.json')),
  }
}

export function packageVersion(root = ROOT): string {
  return String((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown }).version ?? '')
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const set = readMigrationSet()
  if (argv.includes('--record')) {
    const at = (flag: string) => {
      const i = argv.indexOf(flag)
      return i >= 0 ? argv[i + 1] : undefined
    }
    const commit = at('--commit')
    const version = at('--version') ?? null
    if (!commit || !/^[0-9a-f]{40}$/.test(commit) || (version !== null && !parseVersion(version))) {
      console.error('--record には --commit <40字の16進> と、出した版なら --version <x.y.z> が要る')
      process.exit(1)
    }
    const released: Released = {
      baseline: { version, commit, lastMigration: set.files[set.files.length - 1].name },
      migrations: Object.fromEntries(set.files.map((f) => [f.name, sha256(f.text)])),
    }
    writeFileSync(RELEASED_FILE, `${JSON.stringify(released, null, 2)}\n`)
    console.log(`released.json を書いた（移行 ${set.files.length}、基準 ${commit.slice(0, 7)}）`)
    process.exit(0)
  }
  const problems = [
    ...checkMigrations(set),
    ...(existsSync(CHANGELOG_FILE)
      ? checkChangelog(readFileSync(CHANGELOG_FILE, 'utf8'), packageVersion()).map((p) => `CHANGELOG.md: ${p}`)
      : ['CHANGELOG.md が無い']),
  ]
  if (problems.length) {
    console.error('版と移行の決まりに外れている（packages/api/drizzle/README.md、scripts/lib/release.ts）:')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  for (const c of migrationCautions(set))
    console.log(`check-release: 要確認（断らない。bun run check:upgrade で前の版のテストを回して確かめる）: ${c}`)
  console.log(`check-release: 移行 ${set.files.length}・版 ${packageVersion()}、決まりどおり`)
}
