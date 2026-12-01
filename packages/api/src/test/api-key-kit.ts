// API キーのテストの土台（T1-8a3）。**テストだけが読み込む。本体からは読み込まない。**
//
// - `makeD1()`: D1 の束ね（`env.DB`）の代わり。手元の SQLite（bun:sqlite）に、本物の移行（drizzle/）を当てたもの。
//   本体と同じ道（`primaryDb(env.DB)` → Drizzle の D1 のドライバー）で読むので、**本物のアプリ（app.ts）を、
//   そのまま呼べる**。batch は1つの取引（途中で失敗したら、全部戻る）で、結果は列の名前で返る（D1 と同じ）。
//   D1 の障害を起こせる（`failWhen`）。開いた回数・呼んだ文を数える。
// - `makeSessionApp()`: 本物のミドルウェアを本体と同じ順に付け、ログインの門には本物の `verifyApiKey` を入れ、
//   セッションの確かめ（T1-2a がまだ無い）だけを、テスト用の差し替え（ヘッダーで「誰か」を渡す）にしたもの。
//   本体には、テスト用の抜け道を作っていない。
// - `mintKey()`: 本物の作り方（`generateApiKey`・`hashApiKey`）で作ったキーを、行として種まきする。
// - `captureConsole()`・`dumpDatabase()`: 元の値が、記録と D1 のどこにも残っていないことを確かめる道具。

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import type { ApiKeyScope } from '@app/shared'
import { apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import { createLoginGate } from '../app'
import { authorize, authorizeOrg, denyResponse } from '../authz'
import { onError, primaryDb, withDb } from '../db/client'
import { artifacts } from '../db/schema'
import { seedApiKey } from '../db/seed'
import { apiKeyDisplayPrefix, generateApiKey, hashApiKey, looksLikeApiKey, verifyApiKey } from '../lib/api-key'
import { requireSameOrigin } from '../middleware/csrf'
import { writeFreeze } from '../middleware/write-freeze'
import { apiKeys } from '../routes/api-keys'
import type { AppEnv, PersonResult } from '../types'

export const ORIGIN = 'https://app.example.com'

const MIGRATIONS_DIR = join(import.meta.dir, '../../drizzle')

// ---------------------------------------------------------------------------------------------
// D1 の束ねの代わり
// ---------------------------------------------------------------------------------------------

export interface FakeD1 {
  /** `env.DB` に入れるもの。 */
  binding: D1Database
  /** 中の SQLite。行をじかに見る・壊すときに使う。 */
  sqlite: Database
  /** 本体と同じつなぎ（主のデータベースだけを読む）。種まきに使う。 */
  db: DrizzleD1Database
  /** 条件に当てはまる文を、失敗させる（D1 の障害）。`heal()` で戻す。 */
  failWhen(predicate: (sql: string) => boolean): void
  heal(): void
  /** 流れた文（古い順）。 */
  statements: string[]
  /** 文に渡した値の全部（古い順）。元の値が D1 に渡っていないことを確かめるのに使う。 */
  bound: unknown[]
  counts: { batches: number; sessions: number }
  resetCounts(): void
}

export function makeD1(): FakeD1 {
  const sqlite = new Database(':memory:')
  sqlite.run('PRAGMA foreign_keys = ON')
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    for (const stmt of readFileSync(join(MIGRATIONS_DIR, file), 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) sqlite.run(stmt.trim())
    }
  }

  const statements: string[] = []
  const bound: unknown[] = []
  const counts = { batches: 0, sessions: 0 }
  let failing: ((sql: string) => boolean) | null = null

  const execute = (text: string, params: unknown[], mode: 'rows' | 'values') => {
    statements.push(text)
    bound.push(...params)
    if (failing?.(text)) throw new Error('D1_ERROR: Network connection lost.')
    const stmt = sqlite.prepare(text)
    return mode === 'values'
      ? ((stmt.values(...(params as never[])) as unknown[][] | null) ?? [])
      : (stmt.all(...(params as never[])) as unknown[])
  }

  const statement = (text: string, params: unknown[] = []) => ({
    bind: (...values: unknown[]) => statement(text, values),
    all: async () => ({ results: execute(text, params, 'rows'), success: true, meta: {} }),
    run: async () => ({ results: execute(text, params, 'rows'), success: true, meta: {} }),
    raw: async () => execute(text, params, 'values'),
    first: async () => (execute(text, params, 'rows')[0] ?? null) as unknown,
    /** batch 用: 待ちをはさまずに動かす。 */
    allNow: () => ({ results: execute(text, params, 'rows'), success: true, meta: {} }),
  })

  const binding = {
    prepare: (text: string) => statement(text),
    // D1 の batch は、1つの取引。途中で失敗したら、前の文も残らない。ほかの要求の文が、間に入ることも無い
    // （ここでは、待ちをはさまずに全部の文を動かして、同じにしている）。
    batch: async (stmts: { allNow(): unknown }[]) => {
      counts.batches++
      sqlite.run('BEGIN')
      try {
        const out = stmts.map((s) => s.allNow())
        sqlite.run('COMMIT')
        return out
      } catch (error) {
        sqlite.run('ROLLBACK')
        throw error
      }
    },
    // 読み取りの複製を読む道。本体は、1度も開かないはず。
    withSession: () => {
      counts.sessions++
      throw new Error('a D1 session was opened')
    },
  } as unknown as D1Database

  return {
    binding,
    sqlite,
    db: primaryDb(binding),
    failWhen: (predicate) => {
      failing = predicate
    },
    heal: () => {
      failing = null
    },
    statements,
    bound,
    counts,
    resetCounts: () => {
      statements.length = 0
      bound.length = 0
      counts.batches = 0
      counts.sessions = 0
    },
  }
}

/** 本物のアプリ（app.ts）に渡す束ね。静的ファイルは、画面の殻を返すだけ。 */
export function makeEnv(d1: FakeD1, overrides: Record<string, unknown> = {}): AppEnv['Bindings'] {
  return {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    // 公開リンクの鍵（T2b-8）。テストだけの値。
    LINK_TOKEN_KEY: 'test-link-token-key-for-api-tests-0123456789abcdef',
    DB: d1.binding,
    ASSETS: { fetch: async () => new Response('<!doctype html><div id="root"></div>') },
    ...overrides,
  } as unknown as AppEnv['Bindings']
}

/** 応答の後に回した仕事（`ctx.waitUntil`）を集める。`settle()` で、全部が終わるのを待つ。 */
export function makeExecutionContext() {
  const pending: Promise<unknown>[] = []
  return {
    ctx: {
      waitUntil: (work: Promise<unknown>) => {
        pending.push(work)
      },
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
    pending,
    settle: () => Promise.allSettled(pending),
  }
}

// ---------------------------------------------------------------------------------------------
// セッションの人を差し込むアプリ
// ---------------------------------------------------------------------------------------------

/** テストで「誰か」（セッションの人）を渡すヘッダー。本体は、このヘッダーを読まない。 */
export const TEST_SESSION_HEADER = 'x-test-session-user'

/** セッションの確かめの、テスト用の差し替え。ヘッダーがあれば、その人。無ければ「だれでもない」。 */
async function sessionFromTestHeader(c: { req: { header(name: string): string | undefined } }): Promise<PersonResult> {
  const userId = c.req.header(TEST_SESSION_HEADER)
  if (!userId) return { ok: false, reason: 'anonymous' }
  return { ok: true, person: { via: 'session', userId, loginProvider: 'access' } }
}

/**
 * 本体と同じ順の守り（書き込み止め → CSRF → D1 → ログインの門）に、API キーの経路を付けたアプリ。
 * 門は本物（`createLoginGate`）で、API キーの確かめも本物（`verifyApiKey`）。違うのは、セッションの確かめだけ。
 *
 * `/api/probe/…` は、門を通った「誰か」を、権限の関数（authz）にそのまま渡すだけの、テスト用の道。
 * キーの範囲が、行 → 門 → 「誰か」 → 判定、と届くことを確かめるために置いてある。
 */
export function makeSessionApp(): Hono<AppEnv> {
  const built = new Hono<AppEnv>()
  built.onError(onError)
  built.use('/api/*', writeFreeze)
  built.use('/api/*', requireSameOrigin)
  built.use('/api/*', withDb)
  built.use('/api/*', createLoginGate({ looksLikeApiKey, verifyApiKey, currentPerson: sessionFromTestHeader }))
  built.route('/api', apiKeys)

  built.get('/api/probe/whoami', (c) => c.json(c.get('person')))
  const onArtifact =
    (
      action: Parameters<typeof authorize>[3],
      effect?: (c: Parameters<typeof authorize>[0], id: string) => Promise<void>,
    ) =>
    async (c: import('hono').Context<AppEnv>) => {
      const id = c.req.param('id') ?? ''
      const decision = await authorize(c.get('db'), c.get('person'), id, action)
      if (!decision.ok) {
        const { status, body } = denyResponse(decision)
        return c.json({ ...body, outcome: decision.outcome }, status)
      }
      await effect?.(c.get('db'), id)
      return c.json({ ok: true, action })
    }
  built.get('/api/probe/artifacts/:id', onArtifact('artifact.read'))
  built.patch(
    '/api/probe/artifacts/:id',
    onArtifact('meta.rename', async (db, id) => {
      await db.update(artifacts).set({ title: 'Renamed' }).where(eq(artifacts.id, id))
    }),
  )
  built.post('/api/probe/artifacts/:id/duplicate', onArtifact('artifact.duplicate'))
  built.post('/api/probe/artifacts/:id/content', onArtifact('content.edit'))
  built.delete('/api/probe/artifacts/:id', onArtifact('artifact.trash'))
  built.post('/api/probe/artifacts/:id/purge', onArtifact('artifact.purge'))
  built.post('/api/probe/artifacts/:id/shares', onArtifact('share.widen'))
  built.delete('/api/probe/artifacts/:id/shares', onArtifact('share.narrow'))
  const onOrg = (action: Parameters<typeof authorizeOrg>[3]) => async (c: import('hono').Context<AppEnv>) => {
    const decision = await authorizeOrg(c.get('db'), c.get('person'), c.req.param('id') ?? '', action)
    if (!decision.ok) {
      const { status, body } = denyResponse(decision)
      return c.json(body, status)
    }
    return c.json({ ok: true, action })
  }
  built.post('/api/probe/orgs/:id/artifacts', onOrg('artifact.create'))
  built.post('/api/probe/orgs/:id/members', onOrg('org.members.manage'))

  built.all('/api/*', (c) => c.json(apiError('not_found', 'There is nothing at this address.'), 404))
  return built
}

/** セッションの人としての要求のヘッダー（書き換えは、同じオリジンから）。 */
export const asSession = (userId: string): Record<string, string> => ({
  [TEST_SESSION_HEADER]: userId,
  Origin: ORIGIN,
  'Content-Type': 'application/json',
})

/** API キーでの要求のヘッダー。 */
export const asKey = (secret: string): Record<string, string> => ({
  Authorization: `Bearer ${secret}`,
  'Content-Type': 'application/json',
})

// ---------------------------------------------------------------------------------------------
// キーの種まき
// ---------------------------------------------------------------------------------------------

export interface MintedKey {
  id: string
  /** 元の値。テストの中で作ったもの（でたらめな値）。 */
  secret: string
  hash: string
}

/**
 * 本物の作り方でキーを作り、行を入れる（経路を通さない種まき）。既定は、読むと書く、期限は30日後。
 * 壊れた行を作りたいときは、入れた後で `sqlite` をじかに書き換える。
 */
export async function mintKey(
  db: DrizzleD1Database,
  o: { userId: string; scopes?: readonly ApiKeyScope[] } & Omit<Parameters<typeof seedApiKey>[1], 'userId' | 'scopes'>,
): Promise<MintedKey> {
  const secret = generateApiKey()
  const hash = await hashApiKey(secret)
  const id = await seedApiKey(db, { prefix: apiKeyDisplayPrefix(secret), hash, ...o })
  return { id, secret, hash }
}

// ---------------------------------------------------------------------------------------------
// 元の値が残っていないことの確かめ
// ---------------------------------------------------------------------------------------------

/** D1 の全部の表の、全部の行を、1つの文字にする（元の値を探すため）。 */
export function dumpDatabase(sqlite: Database): string {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[]
  return tables
    .map(({ name }) => `${name}:${JSON.stringify(sqlite.prepare(`SELECT * FROM "${name}"`).all())}`)
    .join('\n')
}

/** console に出たものを、全部つかまえる。`restore()` で戻す。 */
export function captureConsole() {
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const original = Object.fromEntries(methods.map((m) => [m, console[m]])) as Record<
    (typeof methods)[number],
    typeof console.log
  >
  const lines: string[] = []
  const render = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack ?? ''}`
    try {
      return JSON.stringify(value) ?? String(value)
    } catch {
      return String(value)
    }
  }
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      lines.push(`${m}: ${args.map(render).join(' ')}`)
    }
  }
  return {
    lines,
    text: () => lines.join('\n'),
    restore: () => {
      for (const m of methods) console[m] = original[m]
    },
  }
}
