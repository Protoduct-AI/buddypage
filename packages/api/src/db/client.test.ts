import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { D1ReplicaReadError, classifyDbError, onError, primaryDb, primaryOnly, withDb } from './client'

// 元の作り（Glance）が、ブラウザーと D1 の印をやり取りしていたヘッダーの名前。いまは、どこも使わない
// （@app/shared の定義も消す）。「送ってきても無視し、返さない」を確かめるために、名前を文字で持つ。
const OLD_BOOKMARK_HEADER = 'x-app-d1-bookmark'

// D1 の読み取りの複製は、コードでも止める（SPEC 5.1）。複製は Sessions API（withSession）を使ったときだけ
// 読まれるので、「withSession を1度も呼ばない」ことを見張る。
//
// T1-3 で入れ替えたテスト: Glance から来た4本（「最初の読みは複製でもよい」first-unconstrained、ブラウザーの印に
// 合わせる、印を応答に付ける、sessionDb）は、前提（複製から読む）が SPEC 5.1 で逆になったので、逆を確かめる
// テストに書き直した。時間切れの2本は、そのまま残してある。

/** 呼ばれた問い合わせを覚える、D1 の束ねの代わり。`withSession` を呼ぶと、その場でテストが落ちる。 */
function fakeBinding() {
  const prepared: string[] = []
  const batches: number[] = []
  let sessions = 0
  const statement = {
    bind: () => statement,
    all: async () => ({ results: [], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: {} }),
    raw: async () => [],
    first: async () => null,
  }
  const binding = {
    prepare: (q: string) => {
      prepared.push(q)
      return statement
    },
    batch: async (stmts: unknown[]) => {
      batches.push(stmts.length)
      return stmts.map(() => ({ results: [], success: true, meta: {} }))
    },
    withSession: () => {
      sessions++
      throw new Error('withSession must never be called: it is the only way a query reaches a read replica')
    },
  }
  return { binding: binding as unknown as D1Database, prepared, batches, sessions: () => sessions }
}

function mount() {
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', withDb)
  app.get('/x', async (c) => c.json(await c.get('db').all(sql`select 1`)))
  app.get('/batch', async (c) => {
    const db = c.get('db')
    await db.batch([db.run(sql`select 1`), db.run(sql`select 2`)])
    return c.text('ok')
  })
  return app
}

describe('withDb — every query runs on the primary database (no D1 session, no read replica)', () => {
  test('a request never opens a D1 session, with or without a bookmark from the browser', async () => {
    const { binding, prepared, sessions } = fakeBinding()
    const env = { DB: binding } as never
    expect((await mount().request('/x', {}, env)).status).toBe(200)
    expect((await mount().request('/x', { headers: { [OLD_BOOKMARK_HEADER]: 'bm-prev' } }, env)).status).toBe(200)
    expect(sessions()).toBe(0)
    expect(prepared).toEqual(['select 1', 'select 1'])
  })

  test('a bookmark sent by the browser is ignored and none is sent back', async () => {
    const { binding } = fakeBinding()
    const res = await mount().request('/x', { headers: { [OLD_BOOKMARK_HEADER]: 'bm-prev' } }, { DB: binding } as never)
    expect(res.status).toBe(200)
    expect(res.headers.get(OLD_BOOKMARK_HEADER)).toBeNull()
  })

  test('a batch goes to the binding itself, in one call', async () => {
    const { binding, batches, sessions } = fakeBinding()
    expect((await mount().request('/batch', {}, { DB: binding } as never)).status).toBe(200)
    expect(batches).toEqual([2])
    expect(sessions()).toBe(0)
  })
})

describe('primaryDb / primaryOnly — the client handed to code outside Hono (rooms, OAuth, cron)', () => {
  test('runs queries through the binding without a session', async () => {
    const { binding, prepared, sessions } = fakeBinding()
    const db = primaryDb(binding)
    await db.run(sql`select 1`)
    await db.run(sql`select 2`)
    expect(prepared).toEqual(['select 1', 'select 2'])
    expect(sessions()).toBe(0)
  })

  test('the wrapped binding refuses to open a session, so a replica read cannot be reached through it', () => {
    const { binding, sessions } = fakeBinding()
    const wrapped = primaryOnly(binding)
    expect(() => wrapped.withSession('first-unconstrained')).toThrow(D1ReplicaReadError)
    expect(() => wrapped.withSession('first-primary')).toThrow(D1ReplicaReadError)
    expect(() => wrapped.withSession()).toThrow(D1ReplicaReadError)
    // 包んだものが断る。元の束ねには届いていない。
    expect(sessions()).toBe(0)
  })
})

// 見張り: D1 の束ね（`env.DB`）に触れるのは db/client.ts だけ。ほかの所は、`primaryDb(env.DB)` か `c.get('db')` を使う。
//
// コードレビュー1回目の指摘（R3）: 定期実行と部屋は `env` を持つので、`env.DB.withSession(…)` を直に呼べる。
// だから、`c.get('db')` の道だけでなく、**src の全部**（room/、cron/、oauth/、mcp/、routes/、index.ts、app.ts…）を
// なめて、次のものを止める:
//   (1) `withSession` という名前が、db/client.ts の外に出てくること（`.withSession(` だけでなく、`['withSession']`、
//       別名への代入、取り出し（分割代入）も、名前が出てくるので止まる）。
//   (2) 束ね `DB` を、`primaryDb(…)`・`primaryOnly(…)` に渡す以外の形で使うこと（`env.DB.prepare(…)`・
//       `env.DB.batch(…)` の直呼び、`const d1 = env.DB` のような別名、`env['DB']`、`{ DB }` の取り出し）。
//       直呼びは、複製は読まないが、時間切れの守り（8秒で 503）を通らない。
//   (3) D1 用の drizzle のクライアントを作ること（`drizzle` を `drizzle-orm/d1` から読み込むこと）。
// 文字で探す見張りなので、わざと隠した書き方（名前を文字で組み立てる、`env` を丸ごと別の所へ渡して、そこで触る
// …はそこが止まる）までは塞げない。ふつうに書いたときに、気づかずに抜けることを止めるためのもの。
describe('the source tree — the D1 binding is touched in db/client.ts and nowhere else', () => {
  const SRC = join(import.meta.dir, '..')
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      // テスト（*.test.ts、src/test/）は、束ねの代わりを自分で作るので、見ない。
      if (entry.isDirectory()) return entry.name === 'test' ? [] : files(path)
      return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : []
    })
  /** コメントを除いた中身（説明の中に名前が出てくるのは、かまわない）。 */
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  const sources = files(SRC).map((path) => ({ path: relative(SRC, path), code: code(readFileSync(path, 'utf8')) }))
  const CLIENT = 'db/client.ts'

  /** `withSession` という名前が出てくるか（どんな書き方でも）。 */
  const mentionsSessions = (text: string) => /withSession/.test(text)

  /**
   * 束ね `DB` の、許していない使い方。許すのは `primaryDb(<何か>.DB…` と `primaryOnly(<何か>.DB…` だけ
   * （と、型の中の名前: `DB: D1Database`、`Pick<Bindings, 'DB'>`）。
   */
  const bindingMisuse = (text: string): string[] => {
    const found: string[] = []
    const allowed = /\b(?:primaryDb|primaryOnly)\(\s*[\w$.?]+\.DB\b(?=\s*[,)])/g
    const rest = text.replace(allowed, 'primary(<binding>')
    for (const m of rest.matchAll(/[\w$\])?]\s*\??\.\s*DB\b[^\n]{0,40}/g)) found.push(`member access: ${m[0].trim()}`)
    for (const m of rest.matchAll(/\[\s*['"`]DB['"`]\s*\]/g)) found.push(`bracket access: ${m[0]}`)
    // 取り出し（分割代入）: `const { DB } = env`、`({ DB }) =>`、`function f({ DB, ROOM }: Bindings)`。
    for (const m of rest.matchAll(
      /\{[^{}]*\bDB\b(?!\s*:\s*D1Database)[^{}]*\}\s*(?:=(?!=|>)|:\s*[\w{]|\)\s*(?:=>|\{|:))/g,
    )) {
      found.push(`destructuring: ${m[0].trim().slice(0, 60)}`)
    }
    return found
  }

  /** `import { … } from 'drizzle-orm/d1'` のうち、型でない `drizzle`（クライアントを作る関数）を読み込んでいるか。 */
  const importsDrizzleD1 = (text: string) =>
    [...text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]drizzle-orm\/d1['"]/g)].some(
      ([, typeOnly, names]) =>
        !typeOnly &&
        names
          .split(',')
          .map((name) => name.trim())
          .includes('drizzle'),
    )

  test('the check reads every source file — routes, rooms, cron, OAuth, MCP and the entry points', () => {
    const paths = new Set(sources.map((s) => s.path))
    for (const expected of [
      'index.ts',
      'app.ts',
      'types.ts',
      CLIENT,
      'db/ensure-user.ts',
      'authz/resolve.ts',
      'room/room.ts',
      'room/notify.ts',
      'room/snapshot.ts',
      'cron/index.ts',
      'cron/trash-purge.ts',
      'cron/room-outbox-retry.ts',
      'cron/oauth-ledger-sweep.ts',
      'oauth/provider.ts',
      'oauth/consent.ts',
      'mcp/server.ts',
      'lib/api-key.ts',
      'auth/person.ts',
      'routes/artifacts.ts',
      'routes/admin.ts',
    ]) {
      expect([expected, paths.has(expected)]).toEqual([expected, true])
    }
    // src の直下のフォルダは、全部（テスト用の test/ を除く）見ている。フォルダが増えても、見落とさない。
    const folders = readdirSync(SRC, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'test')
      .map((e) => e.name)
    for (const folder of folders) {
      const hasSource = files(join(SRC, folder)).length > 0
      expect([folder, !hasSource || sources.some((s) => s.path.startsWith(`${folder}/`))]).toEqual([folder, true])
    }
    expect(sources.length).toBeGreaterThan(40)
  })

  test('(1) the name withSession appears nowhere outside db/client.ts — whatever the way of calling it', () => {
    expect(sources.filter((s) => s.path !== CLIENT && mentionsSessions(s.code)).map((s) => s.path)).toEqual([])
    // db/client.ts の中にあるのは、断るための1つだけ（呼び出しではない）。
    const client = sources.find((s) => s.path === CLIENT)?.code ?? ''
    expect(client.match(/withSession/g)).toEqual(['withSession'])
    expect(client).toContain('withSession: refuse')

    // 見張りが、ふつうの呼び方も、別の書き方も、見つけること。
    for (const sample of [
      "const s = env.DB.withSession('first-primary')",
      "env.DB['withSession']('first-unconstrained')",
      'const open = env.DB.withSession\nopen()',
      'const { withSession } = env.DB',
      'env.DB?.withSession?.()',
      'Reflect.get(env.DB, "withSession")',
    ]) {
      expect([sample, mentionsSessions(code(sample))]).toEqual([sample, true])
    }
    // 説明（コメント）の中の名前は、数えない。
    expect(mentionsSessions(code('// withSession は使わない\nconst db = primaryDb(env.DB)\n/* withSession */'))).toBe(
      false,
    )
  })

  test('(2) the binding DB is only ever handed to primaryDb / primaryOnly — no direct prepare or batch, no alias', () => {
    const misuse = sources
      .filter((s) => s.path !== CLIENT)
      .flatMap((s) => bindingMisuse(s.code).map((found) => `${s.path}: ${found}`))
    expect(misuse).toEqual([])
    // db/client.ts でも、束ねに触れるのは withDb の1か所（`primaryDb(c.env.DB)`）だけ。
    expect(bindingMisuse(sources.find((s) => s.path === CLIENT)?.code ?? '')).toEqual([])

    // 許す書き方。
    for (const ok of [
      'const db = primaryDb(env.DB)',
      'const db = primaryDb(this.env.DB, 2000)',
      'const d1 = primaryOnly(c.env.DB)',
      'await roomAccess(primaryDb(env.DB), artifactId, userIds)',
      'export interface Bindings {\n  DB: D1Database\n}',
      "_env: Pick<Bindings, 'ROOM' | 'DB'>,",
    ]) {
      expect([ok, bindingMisuse(code(ok))]).toEqual([ok, []])
    }
    // 止める書き方。
    for (const bad of [
      "await env.DB.prepare('SELECT 1').all()",
      'await env.DB.batch(statements)',
      'await this.env.DB.exec(sql)',
      'const d1 = env.DB',
      'const db = drizzle(env.DB)',
      'await run(c.env.DB)',
      "env['DB'].prepare('SELECT 1')",
      'const { DB } = env',
      'const { ROOM, DB: d1 } = this.env',
      'export async function run({ DB }: Bindings) {}',
      'const sweep = ({ DB }) => DB.batch([])',
      'export const sweep = ({ DB }: { DB: D1Database }) => DB.batch([])',
      'async function sweep({ DB }): Promise<void> {}',
      'env?.DB.prepare(q)',
      'primaryDb(env.DB).run(q); env.DB.prepare(q)',
      'primaryDb(env.DB.withSomething())',
    ]) {
      expect([bad, bindingMisuse(code(bad)).length > 0]).toEqual([bad, true])
    }
  })

  test('(3) only db/client.ts builds a drizzle client for D1', () => {
    expect(sources.filter((s) => importsDrizzleD1(s.code)).map((s) => s.path)).toEqual([CLIENT])
    // 型だけの読み込み（`import type { DrizzleD1Database }`）は、数えない。数えるべきものは、数える。
    expect(importsDrizzleD1("import type { DrizzleD1Database } from 'drizzle-orm/d1'")).toBe(false)
    expect(importsDrizzleD1("import { type DrizzleD1Database } from 'drizzle-orm/d1'")).toBe(false)
    expect(
      importsDrizzleD1("import { and } from 'drizzle-orm'\nimport type { DrizzleD1Database } from 'drizzle-orm/d1'"),
    ).toBe(false)
    expect(importsDrizzleD1("import { drizzle } from 'drizzle-orm/d1'")).toBe(true)
    expect(importsDrizzleD1('import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1"')).toBe(true)
  })
})

describe('primaryOnly — bounded D1 calls', () => {
  const hang = () => new Promise<never>(() => {})

  test('a hung query rejects with a 503 at the deadline instead of waiting on D1', async () => {
    const statement = { bind: () => statement, all: hang, run: hang, raw: hang, first: hang }
    const binding = { prepare: () => statement, batch: hang } as unknown as D1Database
    const db = drizzle(primaryOnly(binding, 20))

    const app = new Hono<AppEnv>()
    app.onError(onError)
    app.get('/x', async (c) => c.json(await db.all(sql`select 1`)))
    const started = Date.now()
    const res = await app.request('/x')

    expect(res.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('batch hands D1 the native statements, not the wrappers', async () => {
    const native = { bind: () => native, all: hang, run: hang, raw: hang, first: hang }
    let received: unknown[] = []
    const binding = {
      prepare: () => native,
      batch: async (stmts: unknown[]) => {
        received = stmts
        return []
      },
    } as unknown as D1Database
    const wrapped = primaryOnly(binding, 20)

    await wrapped.batch([wrapped.prepare('select 1').bind(1)])

    expect(received).toEqual([native])
  })
})

// fix 43: D1 の失敗（D1_ERROR、通信の失敗）は 503（本文 { error, message, fix }）。制約の違反など、プログラムの誤りは
// 500 のまま（SPEC 6.1）。失敗は、本物と同じく Drizzle が DrizzleQueryError で包んだ形で届く。
describe('onError — a D1 failure is 503, a program error stays 500 (fix 43)', () => {
  function failingApp(error: Error) {
    const fail = async () => {
      throw error
    }
    const statement = { bind: () => statement, all: fail, run: fail, raw: fail, first: fail }
    const binding = { prepare: () => statement, batch: fail } as unknown as D1Database
    const db = drizzle(primaryOnly(binding, 1000))
    const app = new Hono<AppEnv>()
    app.onError(onError)
    app.get('/read', async (c) => c.json(await db.all(sql`select 1`)))
    app.get('/batch', async (c) => c.json(await db.batch([db.run(sql`select 1`), db.run(sql`select 2`)])))
    app.get('/plain', () => {
      throw error
    })
    return app
  }

  const unavailable = [
    'D1_ERROR: Network connection lost.',
    'Network connection lost.',
    'D1_ERROR: Internal error in D1 DB storage caused object to be reset.',
    'D1_ERROR: D1 DB reset because its code was updated.',
    'D1_ERROR: D1 DB is overloaded. Too many requests queued.',
    'D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node.',
    'D1_ERROR: Replica disconnected from primary.',
  ]
  for (const message of unavailable) {
    test(`503 with { error, message, fix }: ${message}`, async () => {
      for (const path of ['/read', '/batch']) {
        const res = await failingApp(new Error(message)).request(path)
        expect(res.status).toBe(503)
        const body = (await res.json()) as Record<string, unknown>
        expect(Object.keys(body).sort()).toEqual(['error', 'fix', 'message'])
        expect(body.error).toBe('database_unavailable')
        // 元の文（D1 の中の様子）は、答えに出さない。
        expect(JSON.stringify(body)).not.toContain('D1_ERROR')
      }
    })
  }

  const program = [
    'D1_ERROR: UNIQUE constraint failed: users.email: SQLITE_CONSTRAINT',
    'D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT',
    'D1_ERROR: NOT NULL constraint failed: artifacts.title: SQLITE_CONSTRAINT',
    'D1_EXEC_ERROR: Error in line 1: INSERTZ: sql error: near "INSERTZ": syntax error',
    'D1_TYPE_ERROR: Type undefined is not supported',
    'D1_COLUMN_NOTFOUND: Column not found',
    'D1_ERROR: no such table: nope: SQLITE_ERROR',
    // fix 57: 大きさの上限は、やり直しても直らない（D1_ERROR で始まっても 503 にしない）。
    'D1_ERROR: string or blob too big: SQLITE_TOOBIG',
    'D1_ERROR: Exceeded maximum DB size.',
    "D1_ERROR: Your account has exceeded D1's maximum account storage limit, please contact Cloudflare to raise your limit",
    'D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB',
    'D1_ERROR: database or disk is full: SQLITE_FULL',
  ]
  for (const message of program) {
    test(`500 stays for a program error: ${message}`, async () => {
      for (const path of ['/read', '/batch']) {
        const res = await failingApp(new Error(message)).request(path)
        expect(res.status).toBe(500)
        expect(((await res.json()) as { error: string }).error).toBe('internal_error')
      }
      expect(classifyDbError(new Error(message))).toBe('program')
    })
  }

  test('an error that is not from D1 stays 500', async () => {
    expect((await failingApp(new TypeError('x is not a function')).request('/plain')).status).toBe(500)
  })

  test('the SQL and values in the Drizzle wrapper are not read (a value that looks like a D1 failure does not make a 503)', async () => {
    // 制約の違反で、値に「Network connection lost」を含む。包んだ文には値が出るが、原因は制約の違反。
    const res = await failingApp(
      new Error('D1_ERROR: UNIQUE constraint failed: comments.id: SQLITE_CONSTRAINT'),
    ).request('/read')
    expect(res.status).toBe(500)
    expect(
      classifyDbError(
        Object.assign(new Error('Failed query: select ? params: Network connection lost'), {
          name: 'DrizzleQueryError',
        }),
      ),
    ).toBe('program')
  })
})
