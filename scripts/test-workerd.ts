// workerd の上のテストを回す。`bun run test:workerd`、絞るときは `bun run test:workerd -- auth room`。
//
// テストは packages/<パッケージ>/test/workerd/<名前>.test.ts。`wrangler dev`（本物の workerd）を子プロセスで立てて、
// 本物の通信で確かめる（道具は packages/api/test/workerd/dev-server.ts）。画面は先にビルドする
// （Worker の設定が、画面の dist を静的ファイルとして指しているため）。

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'

// workerd の上のテストを持つパッケージの全部（本体は packages/api。ほかの入口のパッケージがあれば、それも）。
const suites = readdirSync(join(ROOT, 'packages'))
  .sort()
  .map((name) => join(ROOT, 'packages', name))
  .filter((dir) => existsSync(join(dir, 'test', 'workerd')))
  .map((dir) => ({ dir, tests: join(dir, 'test', 'workerd') }))
const filters = process.argv.slice(2).filter((arg) => arg !== '--')
const runs = suites
  .map((suite) => ({
    ...suite,
    files: readdirSync(suite.tests)
      .filter((name) => name.endsWith('.test.ts'))
      .filter((name) => filters.length === 0 || filters.some((f) => name.includes(f)))
      .sort(),
  }))
  .filter((run) => run.files.length > 0)

if (runs.length === 0) {
  console.error(
    `test:workerd: 当てはまるテストが無い（${filters.join(' ') || '全部'}）。場所: packages/*/test/workerd/`,
  )
  process.exit(1)
}

const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }
const build = Bun.spawnSync([process.execPath, 'run', '--silent', 'build', '--logLevel', 'error'], {
  cwd: join(ROOT, 'packages', 'web'),
  stdout: 'inherit',
  stderr: 'inherit',
  env,
})
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1)

// 組の用意: test/workerd/prepare.ts があれば、テストの前に1回動かす（その入口の画面を組むなど）。
for (const run of runs) {
  const prepare = join(run.tests, 'prepare.ts')
  if (!existsSync(prepare)) continue
  const proc = Bun.spawnSync([process.execPath, prepare], { cwd: run.dir, stdout: 'inherit', stderr: 'inherit', env })
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1)
}

// `bun test` は、設定（bunfig.toml の root = ./src）の外のファイルも、道を名指しすれば回す。
// 1つの組が落ちても、残りの組を回してから、落ちたことを返す。
let failed = 0
for (const run of runs) {
  const proc = Bun.spawnSync(
    [process.execPath, 'test', '--timeout', '90000', ...run.files.map((name) => `./test/workerd/${name}`)],
    { cwd: run.dir, stdout: 'inherit', stderr: 'inherit', env },
  )
  if (proc.exitCode !== 0) failed = proc.exitCode ?? 1
}
process.exit(failed)
