// パッケージの単体テストを、組に分けて回す（TB-0。SPEC v08 の 2e 章の E1）。packages/web の `bun run test` が使う。
//
//   bun ../../scripts/test-split.ts            （パッケージのフォルダで。packages/web の package.json の test）
//   TEST_GROUP_TIMEOUT_MS=300000 bun run test  （1つの組の上限を替える。既定は 10 分）
//
// わけ: Bun 1.3.6 は、画面のテストをまとめて1回で回すと、ほぼ毎回落ちて固まる。src の下のフォルダごと（と src の直下の
// テストのファイルごと）に分けて回すと、落ちない。
//
// 弱めない決まり:
//   1. 組は「src の直下のフォルダ（テストを持つもの）」と「src の直下のテストのファイル」と、src の外のテストのファイル
//      （1つずつ）。**組の中のファイルを全部足すと、パッケージの中で見つけたテストのファイルの全部になる**ことを、回す前に
//      照らす。合わなければ、回さずに落ちる。
//   2. 回した後も、各組の「Ran N tests across M files」の M が、その組の受け持つファイルの数と同じこと、M の合計が
//      見つけたファイルの数と同じことを照らす（Bun が読まなかったファイルがあれば落ちる）。
//   3. 1つの組が上限の時間で終わらなければ、止めて（止まらない子は待たずに）失敗にする。回し直さない。
//   4. 組が Bun ごと落ちた（segfault など）ときだけ、その組を1回だけ回し直す（テストの失敗・時間切れは回し直さない）。
//      回し直したことは、結果の表に出す。
//   5. どれか1つでも失敗なら、全部の組を回した後に、失敗で終わる。

import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** `bun test` がテストと見なすファイルの名前（Bun の資料: `.test`・`_test_`・`.spec`・`_spec_`）。 */
export const TEST_FILE = /(\.test|_test_|\.spec|_spec_)\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/
const SKIP = new Set(['node_modules', 'dist', '.wrangler', '.git'])

/** dir の下のテストのファイル（dir からの道。`/` 区切り）。 */
export function findTests(dir: string, base: string = dir): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...findTests(path, base))
    else if (TEST_FILE.test(name)) out.push(relative(base, path).split(sep).join('/'))
  }
  return out
}

export interface Group {
  /** `bun test` に渡す道（パッケージからの相対。`./` から）。 */
  arg: string
  /** この組が受け持つファイル。 */
  files: string[]
}

/** 組に分ける（決まり 1）。found はパッケージの中のテストのファイルの全部。 */
export function planGroups(found: readonly string[], srcDir = 'src'): Group[] {
  const groups = new Map<string, Group>()
  for (const file of found) {
    const parts = file.split('/')
    let arg: string
    if (parts[0] === srcDir && parts.length > 2) arg = `./${srcDir}/${parts[1]}/`
    else arg = `./${file}`
    const group = groups.get(arg) ?? { arg, files: [] }
    group.files.push(file)
    groups.set(arg, group)
  }
  return [...groups.values()].sort((a, b) => a.arg.localeCompare(b.arg))
}

/** 組の合計が、見つけたファイルの全部と同じか（決まり 1）。違えば、足りない・余分なファイルを返す。 */
export function checkCoverage(
  found: readonly string[],
  groups: readonly Group[],
): { missing: string[]; extra: string[] } {
  const covered = new Set(groups.flatMap((g) => g.files))
  const all = new Set(found)
  return {
    missing: found.filter((f) => !covered.has(f)),
    extra: [...covered].filter((f) => !all.has(f)),
  }
}

export interface GroupResult {
  arg: string
  ok: boolean
  pass: number
  fail: number
  /** Bun が読んだファイルの数（Ran … across M files）。読めなければ null。 */
  files: number | null
  /** この組が受け持つファイルの数（読んだ数と、組ごとに比べる。レビューの軽2）。 */
  expected: number
  timedOut: boolean
  retried: boolean
  code: number | null
}

const sum = (out: string, re: RegExp) => [...out.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0)

/** Bun ごと落ちたか（テストの失敗ではない）。 */
export function crashed(code: number | null, out: string): boolean {
  if (code === 0) return false
  if (/^\s*[1-9]\d* fail\b/m.test(out)) return false
  return (code ?? 0) >= 128 || /Segmentation fault|panic\(|Bun has crashed|oh no: Bun has crashed/i.test(out)
}

/** 子を動かし、出力を流しつつ、終わりか上限まで待つ（決まり 3）。 */
export async function runOnce(
  cmd: string[],
  cwd: string,
  limitMs: number,
  write: (text: string) => void = (text) => process.stdout.write(text),
): Promise<{ code: number | null; out: string; timedOut: boolean }> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', env: process.env })
  let out = ''
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      const text = decoder.decode(chunk)
      out += text
      write(text)
    }
  }
  const pumps = Promise.all([pump(proc.stdout), pump(proc.stderr)])
  let timer: Timer | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), limitMs)
  })
  const result = await Promise.race([proc.exited, timeout])
  clearTimeout(timer)
  if (result === 'timeout') {
    // 固まった子（カーネルの中で止まったものは消せない）を待たずに先へ進む。
    proc.kill('SIGKILL')
    return { code: null, out, timedOut: true }
  }
  await Promise.race([pumps, Bun.sleep(5_000)])
  return { code: result, out, timedOut: false }
}

export async function runGroup(
  group: Group,
  cwd: string,
  limitMs: number,
  write?: (text: string) => void,
): Promise<GroupResult> {
  const cmd = [process.execPath, 'test', group.arg]
  let r = await runOnce(cmd, cwd, limitMs, write)
  let retried = false
  if (!r.timedOut && crashed(r.code, r.out)) {
    ;(write ?? ((t: string) => process.stdout.write(t)))(
      `\ntest-split: ${group.arg} は Bun ごと落ちたので、1回だけ回し直す\n`,
    )
    r = await runOnce(cmd, cwd, limitMs, write)
    retried = true
  }
  const ran = [...r.out.matchAll(/Ran \d+ tests? across (\d+) files?/g)].map((m) => Number(m[1]))
  return {
    arg: group.arg,
    ok: r.code === 0 && !r.timedOut,
    pass: sum(r.out, /^\s*(\d+) pass\b/gm),
    fail: sum(r.out, /^\s*(\d+) fail\b/gm),
    files: ran.length > 0 ? ran[ran.length - 1] : null,
    expected: group.files.length,
    timedOut: r.timedOut,
    retried,
    code: r.code,
  }
}

export interface SplitSummary {
  ok: boolean
  lines: string[]
}

/** 結果を照らして、表にする（決まり 2・5）。 */
export function summarize(found: readonly string[], results: readonly GroupResult[]): SplitSummary {
  const lines: string[] = []
  let ok = true
  for (const r of results) {
    // 組ごとに、読んだ数と受け持つ数を比べる（ある組が余分に読み、別の組が読み落としても、合計で隠れないように）。
    const short = r.ok && r.files !== r.expected
    if (!r.ok || short) ok = false
    const state = r.timedOut
      ? '時間切れ（止めた）'
      : short
        ? `読んだファイルの数が違う（受け持ち ${r.expected}、読んだ ${r.files ?? '?'}）`
        : r.ok
          ? '通過'
          : `失敗（終了 ${r.code}）`
    lines.push(
      `${r.ok && !short ? '通過' : '失敗'}\t${r.arg}\t${state}\tpass ${r.pass}, fail ${r.fail}, files ${r.files ?? '?'}${r.retried ? '\t回し直した' : ''}`,
    )
  }
  const ranFiles = results.reduce((n, r) => n + (r.files ?? 0), 0)
  if (ok && ranFiles !== found.length) {
    ok = false
    lines.push(`失敗\tファイルの数が合わない: 見つけた ${found.length}、Bun が読んだ ${ranFiles}`)
  }
  const pass = results.reduce((n, r) => n + r.pass, 0)
  const fail = results.reduce((n, r) => n + r.fail, 0)
  lines.push(
    `${ok ? '通過' : '失敗'}\t合計\t${results.length} 組、ファイル ${found.length}（読んだ ${ranFiles}）、pass ${pass}, fail ${fail}`,
  )
  return { ok, lines }
}

if (import.meta.main) {
  const cwd = process.cwd()
  const limitMs = Number(process.env.TEST_GROUP_TIMEOUT_MS ?? 10 * 60_000)
  const found = findTests(cwd)
  const groups = planGroups(found)
  const { missing, extra } = checkCoverage(found, groups)
  if (found.length === 0 || missing.length > 0 || extra.length > 0) {
    console.error(
      `test-split: 組がテストのファイルを覆っていない（見つけた ${found.length}、足りない ${missing.join(' ')}、余分 ${extra.join(' ')}）`,
    )
    process.exit(1)
  }
  console.log(
    `test-split: ${found.length} ファイルを ${groups.length} 組に分けて回す（1組の上限 ${Math.round(limitMs / 1000)} 秒）`,
  )
  const results: GroupResult[] = []
  for (const group of groups) {
    console.log(`\n=== test-split: ${group.arg}（${group.files.length} ファイル）`)
    results.push(await runGroup(group, cwd, limitMs))
  }
  const summary = summarize(found, results)
  console.log('\n=== test-split: 結果')
  for (const line of summary.lines) console.log(line)
  process.exit(summary.ok ? 0 : 1)
}
