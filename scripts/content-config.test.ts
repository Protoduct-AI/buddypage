// TX-1b（守りの一覧 S1・N9）: 中身の Worker（ページの枠を配る。別のオリジン）は、秘密・束ね・保存場所を持たない。
// 持つのは、静的ファイルの束ね（ASSETS）と、秘密でない2つのオリジン（CONTENT_ORIGIN・APP_ORIGINS）だけ。
// 手元の設定・ひな形・`bun run setup` が作る配置の設定の3つと、Worker が読む env の型・読み方を見る。
// 人が書いたコードが動く所なので、ここに秘密や D1・R2 の束ねが入ると、枠の中から届きうる。
// env の読み方は `env.X`・`env['X']`・`const { X } = env` を拾う（別の名前に移してから読む形は見ない。束ねの側は設定の項目で閉じている）。
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseJsonc } from '../packages/calc/scripts/deploy'
import { readConfig } from '../packages/content/src/config'
import { type Inputs, SECRET_NAMES, ratelimitBaseFor, readExamples, renderContent } from './setup'

const ROOT = join(import.meta.dir, '..')
const CONTENT = join(ROOT, 'packages', 'content')
type Cfg = Record<string, unknown>

/** 中身の Worker の設定に書いてよい項目（束ね・秘密・保存場所・サービスの束ね・ほかの Worker への道は、どれも無い）。 */
const ALLOWED_KEYS = [
  '$schema',
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'routes',
  'observability',
  'logpush',
  'vars',
  'assets',
]
const VARS = ['APP_ORIGINS', 'CONTENT_ORIGIN']

const INPUTS: Inputs = {
  name: 'pages',
  publicOrigin: 'https://pages.example.com',
  accessTeamDomain: 'myteam.cloudflareaccess.com',
  ownerEmail: 'owner@example.com',
  contentOrigin: 'https://pages-content.example.net',
  calc: true,
  ratelimitBase: ratelimitBaseFor('pages'),
}

const fsDeps = {
  readFile: (rel: string) => {
    try {
      return readFileSync(join(ROOT, rel), 'utf8')
    } catch {
      return null
    }
  },
}

function configs(): [string, Cfg][] {
  return [
    ['wrangler.jsonc', parseJsonc(readFileSync(join(CONTENT, 'wrangler.jsonc'), 'utf8'))],
    ['wrangler.example.jsonc', parseJsonc(readFileSync(join(CONTENT, 'wrangler.example.jsonc'), 'utf8'))],
    ['setup の配置の設定', renderContent(readExamples(fsDeps).content, INPUTS)],
  ]
}

/** その設定の、中身の Worker の約束からの外れ（空なら守れている）。 */
function problemsOf(cfg: Cfg): string[] {
  const p: string[] = []
  for (const k of Object.keys(cfg)) if (!ALLOWED_KEYS.includes(k)) p.push(`項目 ${k}`)
  const vars = (cfg.vars ?? {}) as Record<string, unknown>
  const names = Object.keys(vars).sort()
  if (JSON.stringify(names) !== JSON.stringify(VARS)) p.push(`vars ${names.join(',')}`)
  for (const name of SECRET_NAMES) if (name in vars) p.push(`秘密 ${name}`)
  const assets = (cfg.assets ?? {}) as Record<string, unknown>
  if (assets.binding !== 'ASSETS') p.push('assets の束ねの名前')
  if ((cfg.observability as { enabled?: unknown } | undefined)?.enabled !== false) p.push('observability')
  if (cfg.logpush !== false) p.push('logpush')
  return p
}

describe('the content Worker holds no secret, no binding and no storage (S1)', () => {
  test('N9: the local config, the template and the config setup writes have only the assets binding and the two origin vars', () => {
    const found = configs().map(([name, cfg]) => [name, problemsOf(cfg)] as const)
    expect(found).toEqual(configs().map(([name]) => [name, []] as const))
    // vars の値は、どれも秘密ではなく、オリジン（か、置き換え前の印）。
    for (const [, cfg] of configs()) {
      for (const value of Object.values((cfg.vars ?? {}) as Record<string, string>)) {
        for (const part of value.split(/\s+/)) expect(part).toMatch(/^(https?:\/\/[^/\s]+|REPLACE_WITH_[A-Z_]+)$/)
      }
    }
    expect(readConfig((configs()[2]?.[1].vars ?? {}) as never).ok).toBe(true)
  })

  test('N9: the Worker reads only ASSETS, CONTENT_ORIGIN and APP_ORIGINS from its env', () => {
    const config = readFileSync(join(CONTENT, 'src', 'config.ts'), 'utf8')
    const body = /export interface ContentEnv \{([\s\S]*?)\n\}/.exec(config)?.[1] ?? ''
    const members = [...body.matchAll(/^\s*([A-Z_]+)\??:/gm)].map((m) => m[1]).sort()
    expect(members).toEqual(['APP_ORIGINS', 'ASSETS', 'CONTENT_ORIGIN'])
    const used = new Set<string>()
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const text = readFileSync(path, 'utf8')
          for (const m of text.matchAll(/\benv\.([A-Za-z_]+)/g)) used.add(m[1] as string)
          for (const m of text.matchAll(/\benv\[\s*['"`]([A-Za-z_]+)['"`]\s*\]/g)) used.add(m[1] as string)
          for (const m of text.matchAll(/\{([^}]*)\}\s*=\s*env\b/g))
            for (const part of (m[1] ?? '').split(',')) {
              const name = part.trim().split(/[:=\s]/)[0]
              if (name) used.add(name)
            }
        }
      }
    }
    walk(join(CONTENT, 'src'))
    expect([...used].filter((n) => !members.includes(n))).toEqual([])
  })

  test('the check is not idle: a secret var, a D1 or R2 binding, a service binding, or logs turned on are caught', () => {
    const base = configs()[0]?.[1] as Cfg
    const vars = base.vars as Cfg
    const bad: Cfg[] = [
      { ...base, vars: { ...vars, LINK_TOKEN_KEY: 'x' } },
      { ...base, vars: { ...vars, EXTRA: 'https://a.example' } },
      { ...base, d1_databases: [{ binding: 'DB' }] },
      { ...base, r2_buckets: [{ binding: 'FILES' }] },
      { ...base, kv_namespaces: [{ binding: 'KV' }] },
      { ...base, services: [{ binding: 'API' }] },
      { ...base, durable_objects: { bindings: [] } },
      { ...base, secrets_store_secrets: [{ binding: 'S' }] },
      { ...base, observability: { enabled: true } },
    ]
    for (const cfg of bad) expect(problemsOf(cfg).length).toBeGreaterThan(0)
  })
})
