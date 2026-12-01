// 計算の Worker（TS-2b）を出す。**本体より先に出す**（本体の束ね CALC が、この Worker の名前を指すため）。
//
//   bun packages/calc/scripts/deploy.ts --config <計算の Worker の設定> --main-config <本体の設定> [--dry-run]
//
// 順（どこかで食い違ったら、出さずに止まる。止まった理由を全部出す）:
//   1. 計算の Worker の設定を確かめる: 外からの道が無い（`workers_dev`・`preview_urls` が false、経路が無い）、束ね・保存場所・
//      vars が無い、CPU の上限がある。
//   2. 本体の設定の束ね CALC が、この Worker の名前を指す（名前を替え忘れると、本体のシートの計算が「使えない」になる）。
//   3. 中身を組む（scripts/build-core.ts。wasm の hash を確かめる）。
//   4. 出す（`wrangler deploy --config …`）。--dry-run なら、束ねて確かめるだけ（アップロードしない）。
// 本体は、このあと、いつもの手順（docs/self-host.md の 2）で出す。秘密は読まない・出さない（この Worker は秘密を持たない）。

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CALC_WORKER_CPU_MS } from '@app/sheet'
import { buildCore } from './build-core'

const PKG = join(import.meta.dir, '..')
const ROOT = join(PKG, '..', '..')
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')

/** JSONC（行の注記・ブロックの注記・末尾の ,）を読む。文字列の中は触らない。 */
export function parseJsonc(text: string): Record<string, unknown> {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

/** 計算の Worker の設定に書いてよい項目（これ以外があれば止まる。束ね・保存場所・vars・経路を足させない）。 */
export const CALC_CONFIG_KEYS = [
  '$schema',
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'limits',
  'observability',
  'build',
  'account_id',
] as const

/** 計算の Worker の設定の問題（無ければ空）。 */
export function checkCalcConfig(cfg: Record<string, unknown>): string[] {
  const problems: string[] = []
  for (const k of Object.keys(cfg))
    if (!(CALC_CONFIG_KEYS as readonly string[]).includes(k))
      problems.push(`計算の Worker の設定に「${k}」がある（束ね・保存場所・vars・経路は持たせない）`)
  if (cfg.workers_dev !== false) problems.push('"workers_dev": false が無い（workers.dev の道ができる）')
  if (cfg.preview_urls !== false) problems.push('"preview_urls": false が無い（版ごとの道ができる）')
  if (typeof cfg.name !== 'string' || cfg.name.length === 0) problems.push('"name" が無い')
  const cpu = (cfg.limits as { cpu_ms?: unknown } | undefined)?.cpu_ms
  if (typeof cpu !== 'number' || cpu <= 0 || cpu > CALC_WORKER_CPU_MS)
    problems.push(`"limits.cpu_ms" が無いか、${CALC_WORKER_CPU_MS} を越える`)
  return problems
}

/** 本体の設定の束ね CALC が、name を指すか。 */
export function checkMainBinding(main: Record<string, unknown>, name: string): string[] {
  const services = Array.isArray(main.services) ? (main.services as { binding?: string; service?: string }[]) : []
  const calc = services.filter((s) => s.binding === 'CALC')
  if (calc.length === 0)
    return ['本体の設定に束ね CALC が無い（シートの計算の結果を返さない形になる。置かないなら、この配置は要らない）']
  if (calc.length > 1) return ['本体の設定に束ね CALC が2つある']
  if (calc[0].service !== name)
    return [`本体の束ね CALC の先（${calc[0].service}）が、計算の Worker の名前（${name}）と違う`]
  return []
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

if (import.meta.main) {
  const configPath = arg('--config') ?? ''
  const mainPath = arg('--main-config') ?? ''
  const dryRun = process.argv.includes('--dry-run')
  if (!configPath || !mainPath) {
    console.error(
      '使い方: bun packages/calc/scripts/deploy.ts --config <計算の Worker の設定> --main-config <本体の設定> [--dry-run]',
    )
    process.exit(2)
  }
  const cfg = parseJsonc(readFileSync(resolve(configPath), 'utf8'))
  const main = parseJsonc(readFileSync(resolve(mainPath), 'utf8'))
  const problems = [...checkCalcConfig(cfg), ...checkMainBinding(main, String(cfg.name))]
  if (problems.length) {
    console.error(`出さずに止めた:\n- ${problems.join('\n- ')}`)
    process.exit(1)
  }
  await buildCore()
  const args = [WRANGLER, 'deploy', '--config', resolve(configPath)]
  if (dryRun) args.push('--dry-run', '--outdir', '/tmp/calc-deploy-dry-run')
  const proc = Bun.spawnSync(args, { cwd: PKG, stdout: 'inherit', stderr: 'inherit', env: { ...process.env } })
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1)
  console.log(
    dryRun
      ? '束ねて確かめた（出していない）。'
      : `出した: ${cfg.name}。次に本体を出す（docs/self-host.md の 2）。外からの道が無いことは、Cloudflare の画面の「Domains & Routes」が空であることで確かめる。`,
  )
}
