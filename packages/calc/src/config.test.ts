// 計算の Worker の設定（TS-2b）: 外からの道が無い、束ね・秘密・保存場所を持たない、本体の束ねがこの名前を指す。
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { CALC_WORKER_CPU_MS, IRONCALC_WASM_SHA256 } from '@app/sheet'
import { LIMITS } from '@app/shared'
import { checkCalcConfig, checkMainBinding } from '../scripts/deploy'
import { CALC_MAX_REQUEST_BYTES } from './wire'

const PKG = join(import.meta.dir, '..')
const ROOT = join(PKG, '..', '..')

/** JSONC を読む（行の注記と、ブロックの注記。文字列の中は触らない）。 */
function readJsonc(path: string): Record<string, unknown> {
  const text = readFileSync(path, 'utf8')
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

const calc = readJsonc(join(PKG, 'wrangler.jsonc'))

/**
 * クラウド版（packages/cloud）がこの木にあるはずか（TF-9）。決めるのは根の package.json のワークスペースで、
 * ファイルがあるかどうかではない。本体の木はワークスペースに packages/cloud を持つので、設定が無ければ落ちる
 * （黙って飛ばさない）。公開用の木は、scripts/export-oss.ts がワークスペースから packages/cloud を外し
 * （本体に無ければ書き出しが止まる）、packages/cloud も写さないので、クラウド版の確かめだけを飛ばす。
 */
const CLOUD_EXPECTED = (
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { workspaces: string[] }
).workspaces.includes('packages/cloud')
const CLOUD_CONFIG = 'packages/cloud/wrangler.jsonc'

describe('計算の Worker の設定', () => {
  test('外からの道が無い（workers_dev・preview_urls は false、経路を書かない）', () => {
    expect(calc.workers_dev).toBe(false)
    expect(calc.preview_urls).toBe(false)
    for (const k of ['route', 'routes', 'triggers', 'assets', 'site', 'tail_consumers', 'dispatch_namespaces'])
      expect(calc[k]).toBeUndefined()
  })

  test('束ね・秘密・保存場所を持たない（知っている項目だけ）', () => {
    const allowed = [
      '$schema',
      'name',
      'main',
      'compatibility_date',
      'workers_dev',
      'preview_urls',
      'limits',
      'observability',
      'build',
    ]
    expect(Object.keys(calc).filter((k) => !allowed.includes(k))).toEqual([])
    expect(calc.compatibility_flags).toBeUndefined()
  })

  test('CPU の上限は CALC_WORKER_CPU_MS、要求の大きさの上限は部屋の上限と同じ', () => {
    expect((calc.limits as { cpu_ms: number }).cpu_ms).toBe(CALC_WORKER_CPU_MS)
    expect(CALC_MAX_REQUEST_BYTES).toBe(LIMITS.artifactBytes)
  })

  test('本体の束ね CALC が、この Worker の名前を指す（ほかの束ねは足していない）', () => {
    const cfg = readJsonc(join(ROOT, 'packages/api/wrangler.jsonc'))
    expect(cfg.services).toEqual([{ binding: 'CALC', service: calc.name }])
  })

  // 公開用の木では飛ばす（名前に【公開用の木では飛ばす】と出る）。本体の木では必ず回る。
  test.skipIf(!CLOUD_EXPECTED)(
    'クラウド版の束ね CALC が、この Worker の名前を指す（ほかの束ねは足していない）【公開用の木では飛ばす】',
    () => {
      const cfg = readJsonc(join(ROOT, CLOUD_CONFIG))
      expect(cfg.services).toEqual([{ binding: 'CALC', service: calc.name }])
    },
  )

  test('クラウド版があるはずかどうかと、木の中身が合う（飛ばすのは、クラウド版を写さない公開用の木だけ）', () => {
    // 本体の木: ワークスペースにあり、設定もある。公開用の木: どちらも無い。片方だけなら、飛ばし方が崩れている。
    expect(existsSync(join(ROOT, CLOUD_CONFIG))).toBe(CLOUD_EXPECTED)
    // 本体の木（git の中、書き出しの道具がある木）では、クラウド版の確かめを飛ばさない。
    if (existsSync(join(ROOT, 'scripts', 'export-oss.ts'))) expect(CLOUD_EXPECTED).toBe(true)
  })
})

describe('配置のスクリプトの確かめ（出さない）', () => {
  test('今の設定は通る', () => {
    expect(checkCalcConfig(calc)).toEqual([])
    expect(checkMainBinding(readJsonc(join(ROOT, 'packages/api/wrangler.jsonc')), String(calc.name))).toEqual([])
  })

  test('道・束ね・保存場所・vars を足した設定、上限の無い設定、名前の違う束ねは止める', () => {
    const bad: Record<string, unknown>[] = [
      { ...calc, workers_dev: true },
      { ...calc, workers_dev: undefined },
      { ...calc, preview_urls: true },
      { ...calc, routes: [{ pattern: 'calc.example.com/*' }] },
      { ...calc, route: 'calc.example.com/*' },
      { ...calc, d1_databases: [] },
      { ...calc, kv_namespaces: [] },
      { ...calc, r2_buckets: [] },
      { ...calc, durable_objects: {} },
      { ...calc, services: [] },
      { ...calc, vars: { X: '1' } },
      { ...calc, limits: undefined },
      { ...calc, limits: { cpu_ms: 30_000 } },
    ]
    for (const c of bad) expect(checkCalcConfig(c).length).toBeGreaterThan(0)
    expect(checkMainBinding({ services: [{ binding: 'CALC', service: 'other' }] }, String(calc.name))).toHaveLength(1)
    expect(checkMainBinding({}, String(calc.name))).toHaveLength(1)
  })
})

describe('束（wrangler deploy --dry-run。出さない）', () => {
  test(
    '束の wasm は1つで、固定した IronCalc の wasm と同じ hash。糊は eval・new Function・動的 import を使わない',
    () => {
      const out = mkdtempSync('/tmp/calc-bundle-')
      try {
        const res = Bun.spawnSync(
          [join(ROOT, 'node_modules', '.bin', 'wrangler'), 'deploy', '--dry-run', '--outdir', out],
          {
            cwd: PKG,
            env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        )
        expect(res.exitCode).toBe(0)
        const files = readdirSync(out, { recursive: true }).map(String)
        const wasm = files.filter((f) => f.endsWith('.wasm'))
        expect(wasm).toHaveLength(1)
        expect(
          createHash('sha256')
            .update(readFileSync(join(out, wasm[0])))
            .digest('hex'),
        ).toBe(IRONCALC_WASM_SHA256)
        const js = files
          .filter((f) => f.endsWith('.js'))
          .map((f) => readFileSync(join(out, f), 'utf8'))
          .join('\n')
        expect(js).not.toMatch(/\beval\s*\(|new Function\b|\bimport\s*\(/)
        // 通信の口を使わない（fetch・WebSocket・connect は、糊にも中身にも無い）。
        // 入口の `async fetch()`（404 を返すだけ）の定義は除く。
        expect(js.replace(/async fetch\(\)/g, '')).not.toMatch(
          /\bfetch\s*\(|new WebSocket\b|\bconnect\s*\(|XMLHttpRequest/,
        )
      } finally {
        rmSync(out, { recursive: true, force: true })
      }
    },
    { timeout: 120_000 },
  )
})
