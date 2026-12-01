import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'

// wrangler.jsonc の束ねと、types.ts の Bindings が、同じ名前を持つことを確かめる。
// あとの作業は wrangler.jsonc を触らないので、ここで食い違いを止める。

const stripComments = (jsonc: string) =>
  jsonc
    .split('\n')
    .map((line) => {
      let inString = false
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"' && line[i - 1] !== '\\') inString = !inString
        if (!inString && line[i] === '/' && line[i + 1] === '/') return line.slice(0, i)
      }
      return line
    })
    .join('\n')

const raw = readFileSync(join(import.meta.dir, '..', 'wrangler.jsonc'), 'utf8')
const config = JSON.parse(stripComments(raw)) as {
  name: string
  main: string
  compatibility_flags: string[]
  vars: Record<string, string>
  assets: { binding: string; run_worker_first: string[]; not_found_handling: string }
  d1_databases: { binding: string; database_id: string; migrations_dir: string }[]
  r2_buckets: { binding: string }[]
  kv_namespaces: { binding: string; id: string }[]
  durable_objects: { bindings: { name: string; class_name: string }[] }
  migrations: { tag: string; new_sqlite_classes?: string[] }[]
  ratelimits: { name: string; namespace_id: string; simple: { limit: number; period: number } }[]
  triggers: { crons: string[] }
  routes?: unknown
}
const types = readFileSync(join(import.meta.dir, 'types.ts'), 'utf8')
const declared = (name: string) => new RegExp(`^\\s+${name}\\??: `, 'm').test(types)

describe('wrangler.jsonc', () => {
  test('declares every binding SPEC 5.1 lists: D1, R2, KV×2, Durable Object, rate limits, cron', () => {
    expect(config.d1_databases.map((d) => d.binding)).toEqual(['DB'])
    expect(config.r2_buckets.map((b) => b.binding)).toEqual(['FILES'])
    expect(config.kv_namespaces.map((k) => k.binding)).toEqual(['SESSIONS', 'OAUTH_KV'])
    expect(config.durable_objects.bindings).toEqual([{ name: 'ROOM', class_name: 'ArtifactRoom' }])
    expect(config.ratelimits.length).toBeGreaterThan(0)
    expect(config.triggers.crons.length).toBeGreaterThan(0)
    expect(config.assets.binding).toBe('ASSETS')
  })

  test('the room is a SQLite-backed Durable Object and index.ts exports its class', () => {
    expect(config.migrations[0].new_sqlite_classes).toEqual(['ArtifactRoom'])
    const entry = readFileSync(join(import.meta.dir, 'index.ts'), 'utf8')
    expect(entry).toContain("export { ArtifactRoom } from './room/room'")
    expect(config.main).toBe('src/index.ts')
  })

  test('every binding and var is declared in the Bindings type', () => {
    const names = [
      ...config.d1_databases.map((d) => d.binding),
      ...config.r2_buckets.map((b) => b.binding),
      ...config.kv_namespaces.map((k) => k.binding),
      ...config.durable_objects.bindings.map((b) => b.name),
      ...config.ratelimits.map((r) => r.name),
      ...Object.keys(config.vars),
      config.assets.binding,
    ]
    for (const name of names) expect([name, declared(name)]).toEqual([name, true])
  })

  test('rate limits use a legal period and unique namespace ids', () => {
    for (const rl of config.ratelimits) expect([10, 60]).toContain(rl.simple.period)
    expect(new Set(config.ratelimits.map((r) => r.namespace_id)).size).toBe(config.ratelimits.length)
  })

  test('the worker handles its own paths first; everything else is the page shell', () => {
    // /fonts/* は、無い書体の道に画面の殻を長いキャッシュつきで返さないため（直しの一覧の 63。app.ts の 9a）。
    expect(config.assets.run_worker_first).toEqual([
      '/api/*',
      '/oauth/*',
      '/s/*',
      '/mcp',
      '/mcp/*',
      '/.well-known/*',
      '/fonts/*',
    ])
    // 無い道は Worker に来る（画面の道には殻、無い /assets/… には 404。app.ts の 9a・10）。/assets/* は Worker を
    // 先にしない（有る束ねのファイルを、Worker の要求として数えさせない）。
    expect(config.assets.not_found_handling).toBe('none')
    expect(config.assets.run_worker_first).not.toContain('/assets/*')
  })

  test('the OAuth library and MCP entry get the compatibility flags they need', () => {
    expect(config.compatibility_flags).toEqual(['nodejs_compat', 'global_fetch_strictly_public'])
  })

  test('holds no production identifiers: ids are local placeholders and no route or domain is set', () => {
    expect(config.d1_databases[0].database_id).toBe('00000000-0000-0000-0000-000000000000')
    for (const kv of config.kv_namespaces) expect(kv.id).toMatch(/^0+[12]$/)
    expect(config.routes).toBeUndefined()
    expect(config.vars.PUBLIC_ORIGIN).toBe('http://localhost:8787')
    expect(config.vars.ACCESS_AUD.startsWith('REPLACE_WITH_')).toBe(true)
    expect(config.vars.ACCESS_TEAM_DOMAIN.startsWith('REPLACE_WITH_')).toBe(true)
    expect(config.vars.BOOTSTRAP_OWNER_EMAIL).toBe('REPLACE_WITH_OWNER_EMAIL')
    // 値（コメントを除いた中身）に、実在の配置を指す名前が無い。
    expect(/workers\.dev|cloudflareaccess\.com|\.com"/.test(JSON.stringify(config))).toBe(false)
  })

  test('no real email address is written in the config or in the example file', () => {
    const example = readFileSync(join(import.meta.dir, '..', '.dev.vars.example'), 'utf8')
    const emails = [...`${raw}\n${example}`.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0])
    // 見本として書いてよいのは、example.com のものだけ。
    for (const email of emails) expect(email.endsWith('@example.com')).toBe(true)
    expect(emails).toContain('owner@example.com')
    // 見本の行は、コメントのまま（値として読まれない）。
    expect(/^BOOTSTRAP_OWNER_EMAIL=/m.test(example)).toBe(false)
    expect(/^# BOOTSTRAP_OWNER_EMAIL="owner@example\.com"$/m.test(example)).toBe(true)
  })

  test('the owner email is a plain var, optional in the type (the cloud edition does not use it)', () => {
    expect(Object.keys(config.vars)).toContain('BOOTSTRAP_OWNER_EMAIL')
    expect(/^\s+BOOTSTRAP_OWNER_EMAIL\?: string$/m.test(types)).toBe(true)
  })

  test('no secret lives in vars', () => {
    for (const key of Object.keys(config.vars)) expect(/SECRET|KEY|TOKEN|PASSWORD/i.test(key)).toBe(false)
  })
})

describe('types.ts', () => {
  // あとの作業は、types.ts を書き換えずに、自分のファイルで `declare module '../types' { interface Variables {…} }`
  // と書いて変数の型を足す（docs/SLOTS.md の 3.2）。`type` に変えると、この足し方ができなくなる。
  test('Variables stays an interface so later tasks can add context variables by declaration merging', () => {
    expect(/^export interface Variables \{$/m.test(types)).toBe(true)
    expect(/^export type Variables\b/m.test(types)).toBe(false)
    expect(types).toContain('export type AppEnv = { Bindings: Bindings; Variables: Variables }')
  })
})

describe('.dev.vars.example', () => {
  test('lists every secret the Bindings type declares, with empty values', () => {
    const example = readFileSync(join(import.meta.dir, '..', '.dev.vars.example'), 'utf8')
    const entries = [...example.matchAll(/^([A-Z_]+)="(.*)"$/gm)].map((m) => [m[1], m[2]])
    expect(entries.map(([k]) => k).sort()).toEqual(
      ['LINK_TOKEN_KEY', 'LINK_TOKEN_KEY_PREVIOUS', 'ROOM_TICKET_SECRET', 'SESSION_SECRET'].sort(),
    )
    for (const [key, value] of entries) {
      expect(value).toBe('')
      expect([key, declared(key)]).toEqual([key, true])
    }
  })
})
