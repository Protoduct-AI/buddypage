// `bun run check:supply`（TX-3。docs/threat-model.md の N10）。main に入れる前に、毎回回す確かめ。
//
//   bun run check:supply                    依存の弱い所 → 秘密（履歴、公開用の木）→ 束に開発用のものが無い
//   bun run check:supply -- --allow-offline 依存の照らしで通信できなければ、知らせて通す（既定は落とす）
//   bun run check:supply -- --no-bundles    束を作らない（速く見たいとき。全部が通った、とは言わない）
//
// 1. 依存の弱い所: `bun audit`（npm の弱い所の一覧と、bun.lock の依存を照らす。外へ送るのは、パッケージの名前と版だけ）。
//    1件でもあれば落ちる（重さを問わない）。通信できないときは、既定で落とす（照らしていないものを「0 件」と言わない）。
// 2. 秘密: gitleaks（.gitleaks.toml。既定の決まりに、場所を絞った例外だけ）。
//    - git の木なら、全部の枝の全部の履歴（`--log-opts=--all`）。git でなければ（公開用の木の中）、この木のファイル。
//    - scripts/export-oss.ts がある木（手元）では、公開用の木を /tmp に書き出して、それも探す。
//    - 探す前に、道具が効いていることを確かめる（その場で作った、鍵の形の作り物を、ふつうのファイルとテストのファイルに
//      置き、両方とも見つかること）。例外を広げすぎて何も止まらない、を防ぐ。
//    - 値は出さない（`--redact`）。場所と種類だけを出す。
// 3. 束: 本体・中身・計算の Worker（`wrangler deploy --dry-run` の記録）と、画面（Vite）・中身の配る部品（packages/content の
//    build）・計算の芯（packages/calc の build）を作り、
//    - 入ったファイルに、テスト・作り物のデータ・手元の秘密のファイル・テストの道具の部品・開発の依存にだけある部品が無い
//    - 配る出力（画面・中身の部品）に、ソースマップ（.map、sourceMappingURL、sourcesContent）が無い
//    - 全部の出力に、gitleaks で見つかるものが無い。手元の `.dev.vars` の値が無い
//    を確かめる。束の作り方は `bun run licenses`（scripts/bundle-licenses.ts）と同じ。
//
// gitleaks が無いときは、入れ方を出して落ちる（macOS: `brew install gitleaks`。ほか: https://github.com/gitleaks/gitleaks の
// リリースの単体の実行ファイル。無料・MIT）。

import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { ROOT } from './lib/files'

const TMP = '/tmp'

// ---- 1. 依存の弱い所 ----

export interface Advisory {
  name: string
  severity: string
  title: string
  url: string
  vulnerable: string
}

/**
 * `bun audit --json` の出力を読む。読めない（空・JSON でない）なら null（通信できなかった、などで照らしていない）。
 * 形: { [パッケージ名]: [{ severity, title, url, vulnerable_versions }] }。
 */
export function parseAudit(stdout: string): Advisory[] | null {
  const text = stdout.trim()
  if (text === '') return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return null
  const out: Advisory[] = []
  for (const [name, list] of Object.entries(json as Record<string, unknown>)) {
    if (!Array.isArray(list)) return null
    for (const a of list as Record<string, unknown>[]) {
      out.push({
        name,
        severity: String(a.severity ?? '?'),
        title: String(a.title ?? ''),
        url: String(a.url ?? ''),
        vulnerable: String(a.vulnerable_versions ?? ''),
      })
    }
  }
  return out
}

// ---- 3. 束 ----

/** 束に入ってはいけない、テストの道具の部品（node_modules の中の名前）。 */
export const DEV_PACKAGES: readonly RegExp[] = [
  /^happy-dom$/,
  /^@happy-dom\//,
  /^@playwright\//,
  /^playwright(-core)?$/,
  /^@testing-library\//,
  /^vitest$/,
  /^@vitest\//,
  /^jsdom$/,
  /^msw$/,
  /^@faker-js\//,
  /^bun-types$/,
  /^@types\//,
]

/**
 * 束に入れると決めた、開発の依存だけにある部品と理由（devDependencies にあっても、束に入れてよいもの）。
 * 足すときは、理由を書く。今は無い。
 */
export const BUNDLED_DEV_ALLOWED: Readonly<Record<string, string>> = {}

/** 根と packages/* の package.json から、開発の依存にだけある部品の名前（本番の依存・peer・optional に無いもの）。 */
export function devOnlyPackages(manifests: readonly Record<string, unknown>[]): Set<string> {
  const names = (m: Record<string, unknown>, field: string) => Object.keys((m[field] as Record<string, string>) ?? {})
  const dev = new Set(manifests.flatMap((m) => names(m, 'devDependencies')))
  for (const m of manifests)
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'])
      for (const n of names(m, field)) dev.delete(n)
  for (const n of Object.keys(BUNDLED_DEV_ALLOWED)) dev.delete(n)
  return dev
}

function readManifests(root: string = ROOT): Record<string, unknown>[] {
  const paths = [join(root, 'package.json')]
  const pk = join(root, 'packages')
  if (existsSync(pk)) for (const name of readdirSync(pk)) paths.push(join(pk, name, 'package.json'))
  return paths.filter((p) => existsSync(p)).map((p) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>)
}

/** 束に入ってはいけない、自分のファイル（根からの道）。テスト・作り物のデータ・手元の秘密・手元だけの道具。 */
export const DEV_FILES: readonly (readonly [RegExp, string])[] = [
  [/\.(test|spec)\.[cm]?[jt]sx?$/, 'テスト'],
  [/(^|\/)(test|tests|__tests__|e2e|__mocks__)\//, 'テストのフォルダ'],
  [/(^|\/)_*fixtures?_*\//, '作り物のデータ'],
  [/(^|\/)[^/]*(fixture|fake|mock|seed|test-?helpers?|testing)[^/]*\.[cm]?[jt]sx?$/i, '作り物・テストの手助け'],
  [/(^|\/)\.dev\.vars/, '手元の秘密'],
  [/(^|\/)\.env(\.|$)/, '手元の秘密'],
  [/^scripts\//, '手元の道具'],
]

/** node_modules の中の道から、パッケージの名前を取る（無ければ null。自分のファイル）。 */
export function packageName(path: string): string | null {
  const i = path.lastIndexOf('node_modules/')
  if (i < 0) return null
  const rest = path.slice(i + 'node_modules/'.length).split('/')
  return rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1] ?? ''}` : (rest[0] ?? null)
}

/** 束に入ったファイルの一覧（絶対の道か、根からの道）から、入ってはいけないものを挙げる。 */
export function inputProblems(
  where: string,
  inputs: readonly string[],
  root: string = ROOT,
  devOnly: ReadonlySet<string> = new Set(),
): string[] {
  const problems: string[] = []
  for (const raw of inputs) {
    const path = raw.split(sep).join('/')
    const name = packageName(path)
    if (name !== null) {
      if (DEV_PACKAGES.some((re) => re.test(name)))
        problems.push(`束（${where}）に、テストの道具の部品が入っている: ${name}`)
      else if (devOnly.has(name))
        problems.push(
          `束（${where}）に、開発の依存にだけある部品が入っている: ${name}（入れるなら、本番の依存に移すか、BUNDLED_DEV_ALLOWED に理由つきで足す）`,
        )
      continue
    }
    const rel = path.startsWith('/') ? relative(root, path).split(sep).join('/') : path
    const hit = DEV_FILES.find(([re]) => re.test(rel))
    if (hit) problems.push(`束（${where}）に、${hit[1]}のファイルが入っている: ${rel}`)
  }
  return problems
}

/** 配る出力（人の手元に届くもの）に、ソースマップが無いか。files は出力の根からの道と中身。 */
export function sourceMapProblems(where: string, files: readonly { path: string; text: string | null }[]): string[] {
  const problems: string[] = []
  for (const { path, text } of files) {
    if (/\.map$/.test(path)) {
      problems.push(`束（${where}）に、ソースマップのファイルがある: ${path}`)
      continue
    }
    if (text === null) continue
    if (/[#@]\s*sourceMappingURL=(?!\s*$)/m.test(text) && /\.(m?js|css)$/.test(path))
      problems.push(`束（${where}）に、ソースマップへの印がある: ${path}`)
    if (/"sourcesContent"\s*:/.test(text) && /\.(m?js|json)$/.test(path))
      problems.push(`束（${where}）に、元のソースの写し（sourcesContent）がある: ${path}`)
  }
  return problems
}

/** `.dev.vars` の形（NAME=値）から、値を取る。短いもの（8字未満）・空・見本の置き場は除く。名前と値の組で返す。 */
export function devVarValues(text: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const name = m[1] as string
    const value = (m[2] as string).replace(/^(['"])(.*)\1$/, '$2')
    if (value.length < 8) continue
    out.push({ name, value })
  }
  return out
}

/** 出力に、手元の秘密の値が入っていないか。値は出さず、名前と場所だけを出す。 */
export function devValueProblems(
  where: string,
  files: readonly { path: string; text: string | null }[],
  values: readonly { source: string; name: string; value: string }[],
): string[] {
  const problems: string[] = []
  for (const { path, text } of files) {
    if (text === null) continue
    for (const v of values)
      if (text.includes(v.value))
        problems.push(`束（${where}）に、手元の秘密の値が入っている: ${path}（${v.source} の ${v.name}）`)
  }
  return problems
}

// ---- 手伝い ----

const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', FORCE_COLOR: '0' }

function sh(cmd: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  const r = spawnSync(cmd[0] as string, cmd.slice(1), {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  return { code: r.status ?? (r.error ? 127 : 1), out: r.stdout ?? '', err: r.stderr ?? '', error: r.error }
}

function filesUnder(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) out.push(...filesUnder(abs, base))
    else out.push(relative(base, abs).split(sep).join('/'))
  }
  return out
}

const TEXT_EXT = /\.(m?js|cjs|css|html|json|txt|svg|map|md|ts)$/

function readOutputs(dir: string): { path: string; text: string | null }[] {
  return filesUnder(dir).map((path) => ({
    path,
    text: TEXT_EXT.test(path) ? readFileSync(join(dir, path), 'utf8') : null,
  }))
}

export interface Leak {
  rule: string
  file: string
  line: number
  commit?: string
}

/** gitleaks の JSON の報告から、場所と種類だけを取る（値は持たない）。 */
export function readLeaks(json: string): Leak[] {
  const list = JSON.parse(json || '[]') as Record<string, unknown>[]
  return list.map((f) => ({
    rule: String(f.RuleID),
    file: String(f.File),
    line: Number(f.StartLine),
    ...(f.Commit ? { commit: String(f.Commit).slice(0, 8) } : {}),
  }))
}

const CONFIG = join(ROOT, '.gitleaks.toml')

function gitleaksPath(): string | null {
  const r = sh(['gitleaks', 'version'], ROOT)
  return r.code === 0 ? r.out.trim() : null
}

/** gitleaks を回し、見つかったものを返す。道具が動かなければ投げる。 */
function gitleaks(mode: 'git' | 'dir', target: string, work: string, extra: string[] = []): Leak[] {
  const report = join(work, `gitleaks-${Math.random().toString(36).slice(2)}.json`)
  const r = sh(
    [
      'gitleaks',
      mode,
      target,
      '--config',
      CONFIG,
      '--redact',
      '--no-banner',
      '--log-level',
      'error',
      '--exit-code',
      '0',
      '--report-format',
      'json',
      '--report-path',
      report,
      ...extra,
    ],
    work,
  )
  if (r.code !== 0 || !existsSync(report))
    throw new Error(`gitleaks ${mode} が動かなかった（終了 ${r.code}）: ${r.err}`)
  return readLeaks(readFileSync(report, 'utf8'))
}

/**
 * 道具が効いていることの確かめ。鍵の形の作り物を、その場で作る（このファイルに、そのままの形では書かない）。
 * ふつうのファイルの当て推量の鍵、テストのファイルの形の決まった鍵、の両方が見つかること。
 */
function canary(work: string): string[] {
  const dir = join(work, 'canary')
  mkdirSync(join(dir, 'src'), { recursive: true })
  const pick = (n: number) =>
    Array.from({ length: n }, (_, i) => 'Qx7Lm2Vb9Tz4Kp8Wd3Rf6Hs1Jc5Ng0Ye'[(i * 7) % 32]).join('')
  writeFileSync(join(dir, 'src', 'app.ts'), `export const apiKey = "${pick(40)}"\n`)
  writeFileSync(join(dir, 'src', 'app.test.ts'), `const t = "${['gh', 'p_'].join('')}${pick(36)}"\n`)
  const found = gitleaks('dir', dir, work)
  const problems: string[] = []
  if (!found.some((l) => l.file.endsWith('src/app.ts')))
    problems.push(
      '道具の確かめ: ふつうのファイルの、鍵の形の作り物が見つからなかった（.gitleaks.toml の例外が広すぎる）',
    )
  if (!found.some((l) => l.file.endsWith('src/app.test.ts')))
    problems.push(
      '道具の確かめ: テストのファイルの、形の決まった鍵の作り物が見つからなかった（.gitleaks.toml の例外が広すぎる）',
    )
  return problems
}

// ---- 段 ----

interface Stage {
  name: string
  ok: boolean
  detail: string
}

const stages: Stage[] = []
const problems: string[] = []

function record(name: string, ok: boolean, detail: string, found: string[] = []) {
  stages.push({ name, ok, detail })
  problems.push(...found)
}

function auditStage(allowOffline: boolean) {
  const r = sh([process.execPath, 'audit', '--json'], ROOT)
  const list = parseAudit(r.out)
  if (list === null) {
    const why = r.err.trim().split('\n').slice(-1)[0] ?? ''
    if (allowOffline) {
      record('依存の弱い所（bun audit）', true, `照らしていない（通信できない: ${why}）。--allow-offline で通した`)
      console.warn('check:supply: 注意: 依存の弱い所を照らしていない。通信できるときに、もう一度回す')
    } else {
      record('依存の弱い所（bun audit）', false, `照らせなかった（${why}）`, [
        '依存の弱い所を照らせなかった。通信を確かめて回し直す（知らせて通すなら --allow-offline）',
      ])
    }
    return
  }
  const by = new Map<string, number>()
  for (const a of list) by.set(a.severity, (by.get(a.severity) ?? 0) + 1)
  const counts = [...by.entries()].map(([s, n]) => `${s} ${n}`).join('、')
  record(
    '依存の弱い所（bun audit）',
    list.length === 0,
    `${list.length} 件${counts ? `（${counts}）` : ''}`,
    list.map((a) => `依存の弱い所: ${a.name} ${a.vulnerable}（${a.severity}）${a.title} ${a.url}`),
  )
}

function leakLines(where: string, leaks: Leak[]) {
  return leaks.map(
    (l) => `秘密の疑い（${where}）: ${l.file}:${l.line} ${l.rule}${l.commit ? ` コミット ${l.commit}` : ''}`,
  )
}

async function secretStages(work: string) {
  const version = gitleaksPath()
  if (version === null) {
    record('秘密（gitleaks）', false, '道具が無い', [
      'gitleaks が無い。入れ方: macOS は `brew install gitleaks`。ほかは https://github.com/gitleaks/gitleaks のリリースの単体の実行ファイル',
    ])
    return
  }
  // 既定の決まりは gitleaks の版で変わりうる。確かめた版（8.30）と違えば知らせる（止めない）。
  if (!/\b8\.30\./.test(version))
    console.warn(
      `check:supply: 注意: gitleaks ${version}。確かめた版は 8.30.x（既定の決まりが変わっているかもしれない）`,
    )
  const bad = canary(work)
  record('秘密: 道具の確かめ', bad.length === 0, `gitleaks ${version}`, bad)

  const isGit = sh(['git', 'rev-parse', '--is-inside-work-tree'], ROOT).out.trim() === 'true'
  if (isGit) {
    const count = sh(['git', 'rev-list', '--all', '--count'], ROOT).out.trim()
    const leaks = gitleaks('git', ROOT, work, ['--log-opts=--all'])
    record(
      '秘密: 全部の履歴',
      leaks.length === 0,
      `コミット ${count}、見つかった ${leaks.length}`,
      leakLines('履歴', leaks),
    )
  } else {
    const leaks = gitleaks('dir', ROOT, work)
    record('秘密: この木', leaks.length === 0, `見つかった ${leaks.length}`, leakLines('この木', leaks))
  }

  // 公開用の木（手元だけ。書き出す道具が公開用の木には入らないので、ある木でだけ回す）。
  const exporter = join(import.meta.dir, 'export-oss.ts')
  if (!existsSync(exporter)) return
  try {
    const { exportTree } = (await import(exporter)) as {
      exportTree: (dest: string, root?: string, opts?: { lockfile?: boolean }) => { dest: string; files: string[] }
    }
    const result = exportTree(join(work, 'oss-tree'), ROOT, { lockfile: false })
    const leaks = gitleaks('dir', result.dest, work)
    record(
      '秘密: 公開用の木',
      leaks.length === 0,
      `${result.files.length} ファイル、見つかった ${leaks.length}`,
      leakLines('公開用の木', leaks),
    )
  } catch (error) {
    record('秘密: 公開用の木', false, '書き出せなかった', [
      `公開用の木を書き出せなかった: ${error instanceof Error ? error.message : String(error)}`,
    ])
  }
}

/** Worker を `wrangler deploy --dry-run` で束ね、入ったファイルの一覧と出力の置き場を返す。 */
function dryRun(pkg: string, work: string): { inputs: string[]; outdir: string } {
  const dir = join(ROOT, 'packages', pkg)
  const outdir = join(work, `worker-${pkg}`)
  const meta = join(work, `worker-${pkg}-meta.json`)
  const r = sh(
    [join(ROOT, 'node_modules', '.bin', 'wrangler'), 'deploy', '--dry-run', '--outdir', outdir, '--metafile', meta],
    dir,
  )
  if (r.code !== 0) throw new Error(`${pkg} の wrangler deploy --dry-run が落ちた:\n${r.out}${r.err}`)
  const json = JSON.parse(readFileSync(meta, 'utf8')) as { inputs: Record<string, unknown> }
  return { inputs: Object.keys(json.inputs).map((p) => (p.startsWith('/') ? p : join(dir, p))), outdir }
}

/** 画面の束に入ったモジュール（Web Worker の分も）。scripts/bundle-licenses.ts と同じ作り方（dist は書かない）。 */
function webInputs(work: string): string[] {
  const out = join(work, 'web-modules.json')
  const code = `import { build } from 'vite'
import { writeFileSync } from 'node:fs'
const ids = new Set()
const collect = () => ({ name: 'collect', generateBundle(_o, bundle) { for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const id of Object.keys(c.modules)) ids.add(id) } })
await build({ logLevel: 'error', build: { write: false }, plugins: [collect()], worker: { plugins: () => [collect()] } })
writeFileSync(${JSON.stringify(out)}, JSON.stringify([...ids]))
`
  const r = sh([process.execPath, '-e', code], join(ROOT, 'packages', 'web'))
  if (r.code !== 0) throw new Error(`画面の束を作れなかった:\n${r.out}${r.err}`)
  const ids = JSON.parse(readFileSync(out, 'utf8')) as string[]
  return ids.map((id) => id.replace(/^\0/, '').split('?')[0] as string).filter((id) => id.startsWith('/'))
}

function localDevValues(): { source: string; name: string; value: string }[] {
  const out: { source: string; name: string; value: string }[] = []
  const dirs = [
    '',
    ...(existsSync(join(ROOT, 'packages')) ? readdirSync(join(ROOT, 'packages')).map((p) => `packages/${p}`) : []),
  ]
  for (const rel of dirs) {
    const dir = join(ROOT, rel)
    if (!statSync(dir).isDirectory()) continue
    for (const name of readdirSync(dir)) {
      if (!/^\.(dev\.vars|env)/.test(name) || name.endsWith('.example')) continue
      const source = rel ? `${rel}/${name}` : name
      for (const v of devVarValues(readFileSync(join(dir, name), 'utf8'))) out.push({ source, ...v })
    }
  }
  return out
}

function bundleStage(work: string) {
  const found: string[] = []
  // 画面を先に作る（本体の Worker の設定が、画面の dist を静的ファイルとして指しているため）。
  const web = sh([process.execPath, 'run', '--silent', 'build'], join(ROOT, 'packages', 'web'))
  if (web.code !== 0) throw new Error(`画面の build が落ちた:\n${web.out}${web.err}`)
  const content = sh([process.execPath, 'build.ts'], join(ROOT, 'packages', 'content'))
  if (content.code !== 0) throw new Error(`中身の build が落ちた:\n${content.out}${content.err}`)
  const calc = sh([process.execPath, join('scripts', 'build-core.ts')], join(ROOT, 'packages', 'calc'))
  if (calc.code !== 0) throw new Error(`計算の build が落ちた:\n${calc.out}${calc.err}`)

  const metaInputs = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as { inputs: string[] }).inputs
  const bundles: { where: string; inputs: string[]; outdir: string; served: boolean }[] = [
    { where: '本体の Worker', ...dryRun('api', work), served: false },
    { where: '中身の Worker', ...dryRun('content', work), served: false },
    { where: '計算の Worker', ...dryRun('calc', work), served: false },
    { where: '画面', inputs: webInputs(work), outdir: join(ROOT, 'packages', 'web', 'dist'), served: true },
    {
      where: '中身の配る部品',
      inputs: metaInputs(join(ROOT, 'packages', 'content', 'dist', 'build-meta.json')),
      outdir: join(ROOT, 'packages', 'content', 'dist', 'public'),
      served: true,
    },
    {
      where: '計算の芯',
      inputs: metaInputs(join(ROOT, 'packages', 'calc', 'gen', 'build-meta.json')),
      outdir: join(ROOT, 'packages', 'calc', 'gen'),
      served: false,
    },
  ]

  // 出力を /tmp に写して、まとめて gitleaks で探す（.gitleaks.toml は dist・gen を「探さない」とし、bundle-outputs/ には束の例外を付けている）。
  const copies = join(work, 'bundle-outputs')
  const devValues = localDevValues()
  const devOnly = devOnlyPackages(readManifests())
  const details: string[] = []
  for (const [i, b] of bundles.entries()) {
    found.push(...inputProblems(b.where, b.inputs, ROOT, devOnly))
    const outputs = readOutputs(b.outdir)
    // Worker の .map は、手元の書き出し先にだけ残る（設定で upload_source_maps を入れない限り、上がらない）。
    // 人の手元に届く出力（画面・中身の配る部品）だけ、ソースマップを禁じる。
    if (b.served) found.push(...sourceMapProblems(b.where, outputs))
    found.push(...devValueProblems(b.where, outputs, devValues))
    const to = join(copies, `b${i}`)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(b.outdir, to, { recursive: true, filter: (src) => !src.endsWith('.map') })
    details.push(`${b.where} ${b.inputs.length}/${outputs.length}`)
  }
  const leaks = gitleaks('dir', copies, work)
  const names = bundles.map((b, i) => [`b${i}`, b.where] as const)
  found.push(
    ...leaks.map((l) => {
      const rel = relative(copies, l.file.startsWith('/') ? l.file : join(copies, l.file))
      const [head, ...rest] = rel.split('/')
      const where = names.find(([n]) => n === head)?.[1] ?? head
      return `秘密の疑い（束 ${where}）: ${rest.join('/')}:${l.line} ${l.rule}`
    }),
  )
  // Worker の設定で、ソースマップを上げる設定が入っていないこと（入れるなら、ここを直して決めを書く）。
  for (const pkg of ['api', 'content', 'calc']) {
    const path = join(ROOT, 'packages', pkg, 'wrangler.jsonc')
    if (existsSync(path) && /"upload_source_maps"\s*:\s*true/.test(readFileSync(path, 'utf8')))
      found.push(`packages/${pkg}/wrangler.jsonc が、ソースマップを上げる設定になっている`)
  }
  record(
    '束に開発用のものが無い',
    found.length === 0,
    `入ったファイル/出力: ${details.join('、')}。手元の秘密の値 ${devValues.length} 個と照らした`,
    found,
  )
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2).filter((a) => a !== '--'))
  const work = mkdtempSync(join(TMP, 'buddypage-supply-'))
  let exitCode = 0
  try {
    console.log('=== check:supply: 依存の弱い所')
    auditStage(args.has('--allow-offline'))
    console.log('=== check:supply: 秘密')
    try {
      await secretStages(work)
    } catch (error) {
      record('秘密', false, '探せなかった', [error instanceof Error ? error.message : String(error)])
    }
    if (args.has('--no-bundles')) {
      console.log('（束の確かめは飛ばした）')
    } else {
      console.log('=== check:supply: 束')
      try {
        bundleStage(work)
      } catch (error) {
        record('束に開発用のものが無い', false, '束を作れなかった', [
          error instanceof Error ? error.message : String(error),
        ])
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  console.log('\n=== check:supply: 結果')
  for (const s of stages) console.log(`${s.ok ? '通過' : '失敗'}\t${s.name}\t${s.detail}`)
  for (const p of problems) console.error(`NG: ${p}`)
  exitCode = stages.length > 0 && stages.every((s) => s.ok) ? 0 : 1
  if (args.has('--no-bundles')) console.log('（束を飛ばしたので、全部が通った、とは言わない）')
  console.log(exitCode === 0 ? 'check:supply: 通過' : 'check:supply: 失敗')
  process.exit(exitCode)
}
