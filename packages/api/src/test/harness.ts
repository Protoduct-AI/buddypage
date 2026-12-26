// Test harness: a real in-memory SQLite (bun:sqlite) wired through drizzle so the repo/route
// helpers run their actual query builders, plus mocks for KV, R2, the Cache API, WebSockets and
// Durable Object state. Cast to the D1 types the app expects — query semantics are identical; only
// the driver differs (D1's `.batch` is shimmed as one transaction run without yielding — fix 16).
//
// Carried over from Glance (packages/api/src/test/harness.ts). T1-1 kept the schema-independent
// part. The seed helpers (seedUser, seedSite, …) were tied to the old tables and are set aside with
// the original file (止め置きの台帳（T1-3）); T1-3 writes new ones for the new tables.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import type { DrizzleD1Database } from 'drizzle-orm/d1'

// Migration filenames are numbered, so a lexicographic sort is application order.
const MIGRATIONS_DIR = join(import.meta.dir, '../../drizzle')
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()

// --- S0 recorder: one shared, ordered timeline across D1/R2/cache mocks so perf specs can
// assert exact op INTERLEAVING (e.g. "cache:match before r2:full"), not just per-mock totals.
// Entry scheme: 'd1:batch' | 'd1:stmt' | 'd1:stmt:<insert|update|delete>' | 'r2:<full|ranged|
// head|onlyIf|put>' | 'cache:<match|put|delete>'. Every factory takes the recorder as an
// OPTIONAL param, so existing call sites (makeDb(), makeR2()) keep working unchanged. ---

/** Shared op recorder: ordered `timeline` + per-entry `counters`. `resetCounters()` clears
 *  BOTH (typical use: after seeding, so seed ops are excluded from assertions). */
export function makeRecorder() {
  const timeline: string[] = []
  const counters: Record<string, number> = {}
  return {
    timeline,
    counters,
    record(entry: string) {
      timeline.push(entry)
      counters[entry] = (counters[entry] ?? 0) + 1
    },
    resetCounters() {
      timeline.length = 0
      for (const k of Object.keys(counters)) delete counters[k]
    },
  }
}
export type Recorder = ReturnType<typeof makeRecorder>

/** D1 op counters exposed on the harness db. `loose` = statements executed OUTSIDE a
 *  db.batch; `batchStmts` = statements executed inside one; `insert`/`update`/`delete`
 *  count writes by SQL verb regardless of loose/batch placement. */
export type D1Counters = {
  batches: number
  loose: number
  batchStmts: number
  insert: number
  update: number
  delete: number
}
/** `peakBinds()` is the largest bound-parameter count any single statement has used since the last
 *  `resetCounters()`. The cap below is a hard throw; this is what lets a spec assert HEADROOM —
 *  that a feed folding correlated scalars into a chunked `inArray` still has room for the next one,
 *  instead of discovering it at 101 in production. Kept OFF `counters` so it can't disturb the
 *  exact-shape assertions specs make on the op counts. */
export type HarnessDb = DrizzleD1Database & {
  counters: D1Counters
  resetCounters: () => void
  peakBinds: () => number
}

// D1 rejects statements binding more than 100 parameters; bun:sqlite happily accepts them,
// which would let an over-wide `inArray` pass in tests and blow up in production. Enforced
// always-on at the statement-execution seam.
const D1_BIND_CAP = 100
const WRITE_VERB_RE = /^\s*(insert|update|delete)\b/i

const newD1Counters = (): D1Counters => ({ batches: 0, loose: 0, batchStmts: 0, insert: 0, update: 0, delete: 0 })

/** Number of values a statement execution binds: drizzle's bun-sqlite driver spreads
 *  positional params (`stmt.all(...params)`); a single plain-object arg is named-param form. */
function bindCount(args: unknown[]): number {
  if (args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !ArrayBuffer.isView(args[0]))
    return Object.keys(args[0] as object).length
  return args.length
}

/** Fresh in-memory DB with the real schema applied. Every statement execution is observed
 *  (drizzle's bun-sqlite driver funnels through `sqlite.prepare(...)` then
 *  `.run/.all/.get/.values`), feeding `db.counters`, the optional shared recorder, and the
 *  D1 bind-cap guard. Migrations run BEFORE the wrap, so they are never counted; seeds ARE
 *  counted — call `db.resetCounters()` after seeding to exclude them. */
/**
 * 本体の移行の後に、いつも流す DDL（クラウド版のテストの preload が、クラウド版だけの表を入れる。TK-4）。
 * `makeDb` に `setupSql` を渡したときは、その後に流す。
 */
export const harnessDefaults: { setupSql: readonly string[] } = { setupSql: [] }

export function makeDb(recorder?: Recorder, options: { setupSql?: readonly string[] } = {}): HarnessDb {
  const sqlite = new Database(':memory:')
  // Mirror D1, which enforces foreign keys, so dangling-id fixture seeds fail loudly.
  sqlite.run('PRAGMA foreign_keys = ON')
  for (const file of MIGRATIONS) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    for (const stmt of sql.split('--> statement-breakpoint')) {
      const trimmed = stmt.trim()
      if (trimmed) sqlite.run(trimmed)
    }
  }
  // Extra DDL for a test that needs its own fixture tables (the harness's own specs use this so
  // they do not depend on the product schema). Runs BEFORE the wrap, like migrations: not counted.
  for (const stmt of harnessDefaults.setupSql) sqlite.run(stmt)
  for (const stmt of options.setupSql ?? []) sqlite.run(stmt)

  const counters = newD1Counters()
  let peakBinds = 0
  let inBatch = false

  const observe = (sql: string, args: unknown[]) => {
    const bound = bindCount(args)
    peakBinds = Math.max(peakBinds, bound)
    if (bound > D1_BIND_CAP)
      throw new Error(`D1 bind-parameter cap exceeded: statement binds ${bound} values (D1 max is ${D1_BIND_CAP})`)
    const verb = WRITE_VERB_RE.exec(sql)?.[1]?.toLowerCase() as 'insert' | 'update' | 'delete' | undefined
    if (verb) counters[verb]++
    if (inBatch) counters.batchStmts++
    else counters.loose++
    recorder?.record(verb ? `d1:stmt:${verb}` : 'd1:stmt')
  }

  // Statement-execution seam: wrap prepare() (drizzle's only entry) and shadow the four
  // execution methods on each returned statement instance — the rest of the native
  // Statement surface (columnNames etc.) stays untouched.
  //
  // D1 batch result-name guard: real D1 `.batch()` returns each row as a NAME-KEYED object, and
  // drizzle's d1 driver rebuilds the positional row array via Object.keys — two result columns
  // with the same name collapse into ONE key, silently shifting every later field (e.g. selecting
  // spaces.slug AND sites.slug emits two columns named "slug"). LOOSE queries are immune (the d1
  // driver runs them through `stmt.raw()`, positional); bun:sqlite maps positionally in both
  // modes, so without a guard the harness can never catch the class. Cheap detection: drizzle's
  // bun driver reads field selects through `stmt.values()` (positional width = true column count),
  // compared with the number of DISTINCT names in bun's `columnNames` — a width mismatch on a
  // batched statement is exactly a result-name collision. (Bun 1.3.x collapsed duplicate names in
  // `columnNames` itself; 1.4.x lists every column, duplicates included. Counting distinct names
  // catches the collision on both — TB-1.)
  const EXEC_METHODS = ['run', 'all', 'get', 'values'] as const
  const origPrepare = sqlite.prepare.bind(sqlite)
  const wrapStmt = (stmt: ReturnType<typeof origPrepare>, sql: string) => {
    for (const m of EXEC_METHODS) {
      const orig = (stmt[m] as (...a: unknown[]) => unknown).bind(stmt)
      ;(stmt as unknown as Record<string, unknown>)[m] = (...args: unknown[]) => {
        observe(sql, args)
        const out = orig(...args)
        if (inBatch && m === 'values') {
          const row = (out as unknown[][])[0]
          const names = stmt.columnNames
          const distinct = new Set(names).size
          // On 1.4.x `columnNames` itself shows the duplicate, so an EMPTY result is caught too.
          const width = row ? row.length : names.length
          if (width !== distinct)
            throw new Error(
              `D1 batch result-name collision: statement returns ${width} columns but only ${distinct} distinct names — real D1 batch maps rows by name and collapses duplicates, shifting every later field; alias one (.as()). SQL: ${sql.slice(0, 200)}`,
            )
        }
        return out
      }
    }
    return stmt
  }
  sqlite.prepare = ((sql: string, ...rest: unknown[]) =>
    wrapStmt((origPrepare as (...a: unknown[]) => ReturnType<typeof origPrepare>)(sql, ...rest), sql)) as never

  const db = drizzle(sqlite) as unknown as HarnessDb & {
    batch(stmts: unknown[]): Promise<unknown[]>
  }
  // D1's `.batch` is ONE transaction (fix 16, SPEC 5.1): the statements run in order, nothing from
  // another request runs between them, and if one fails none of them stays. The old shim awaited
  // each statement in turn, which let a concurrent request's statements slip in between and kept
  // the earlier writes of a failed batch — so concurrency and all-or-nothing specs could pass here
  // and fail on D1.
  //
  // bun-sqlite is synchronous, so each item is run through its prepared query right here
  // (`_prepare().execute()`, and `.sync()` on the lazy result the sync driver hands back) — the
  // same path `await item` takes, minus the microtask hops (a delete builder's `await` would
  // otherwise run its SQL only after the batch had returned). The whole batch therefore runs
  // between BEGIN and COMMIT/ROLLBACK without yielding, and a failure decides the rollback
  // without yielding either. An item that already ran (a sync `db.run(sql)` result) is refused:
  // on D1 it would have been part of the batch, here it would not.
  type Lazy = { _prepare?: () => { execute: () => unknown } }
  const runNow = (s: unknown): unknown => {
    const prepare = (s as Lazy | null)?._prepare
    if (typeof prepare !== 'function')
      throw new Error('harness: a db.batch item is not a lazy drizzle statement (it already ran outside the batch)')
    const out = prepare.call(s).execute() as { sync?: () => unknown } | unknown
    return out && typeof (out as { sync?: unknown }).sync === 'function' ? (out as { sync: () => unknown }).sync() : out
  }
  db.batch = async (stmts) => {
    counters.batches++
    recorder?.record('d1:batch')
    if (inBatch) throw new Error('harness: nested db.batch (D1 has no nested transactions)')
    const results: unknown[] = []
    let failed = false
    let failure: unknown
    inBatch = true
    sqlite.run('BEGIN')
    try {
      for (const s of stmts) results.push(runNow(s))
    } catch (error) {
      failed = true
      failure = error
    } finally {
      inBatch = false
    }
    if (failed) {
      sqlite.run('ROLLBACK')
      throw failure
    }
    sqlite.run('COMMIT')
    return results
  }
  db.counters = counters
  db.resetCounters = () => {
    Object.assign(counters, newD1Counters())
    peakBinds = 0
  }
  db.peakBinds = () => peakBinds
  return db
}

/** In-memory stand-in for a KV namespace (SESSIONS, OAUTH_KV) (get/put/delete/list + ttl peek).
 *  `list` returns every matching key in one page (list_complete: true, no cursor) — enough to
 *  drive `revokeUserCliTokens`'s prefix enumeration; it never needs to exercise pagination. */
export function makeKv() {
  const store = new Map<string, string>()
  const ttls = new Map<string, number | undefined>()
  return {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    put: (key: string, value: string, options?: { expirationTtl?: number }) => {
      store.set(key, value)
      ttls.set(key, options?.expirationTtl)
      return Promise.resolve()
    },
    delete: (key: string) => {
      store.delete(key)
      ttls.delete(key)
      return Promise.resolve()
    },
    list: (options?: { prefix?: string; cursor?: string }) => {
      const prefix = options?.prefix ?? ''
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }))
      return Promise.resolve({ keys, list_complete: true, cursor: undefined })
    },
    store,
    ttls,
  }
}

/** Wrap a KV mock (default a fresh `makeKv()`) to COUNT get/put/delete ops — `makeKv` exposes
 *  store/ttls but no counters, and specs like "token absent → zero KV ops" or "cache hit → no
 *  put" need the count. `failNextPut(err)` makes exactly the next put reject (the op is still
 *  counted — it was issued, it just failed), proving a KV put failure doesn't abort delivery.
 *  Re-exposes the inner `store`/`ttls` so ttl assertions keep working. */
export function countingKv(inner = makeKv()) {
  const ops = { get: 0, put: 0, delete: 0 }
  let nextPutError: unknown = null
  return {
    get: (key: string) => {
      ops.get++
      return inner.get(key)
    },
    put: (key: string, value: string, options?: { expirationTtl?: number }) => {
      ops.put++
      if (nextPutError != null) {
        const err = nextPutError
        nextPutError = null
        return Promise.reject(err)
      }
      return inner.put(key, value, options)
    },
    delete: (key: string) => {
      ops.delete++
      return inner.delete(key)
    },
    store: inner.store,
    ttls: inner.ttls,
    ops: () => ({ ...ops }),
    failNextPut(err: unknown) {
      nextPutError = err
    },
  }
}

/** R2's 3 range shapes (`{offset, length?}` / `{offset?, length}` / `{suffix}`), sliced on
 *  BYTES. `size` on the returned object is always the FULL object size — matching real R2
 *  (`R2Object.size` is unaffected by the requested range) — so callers must slice the body,
 *  not the reported size. */
function sliceRange(
  bytes: Uint8Array,
  range: { offset?: number; length?: number; suffix?: number } | undefined,
): Uint8Array {
  if (!range) return bytes
  const total = bytes.length
  if ('suffix' in range && range.suffix != null) return bytes.slice(Math.max(0, total - range.suffix))
  const start = range.offset ?? 0
  const end = range.length != null ? start + range.length : total
  return bytes.slice(start, end)
}

/** Coerce every R2 put body shape to owned bytes: string → UTF-8 encode; ArrayBuffer /
 *  ArrayBufferView → copied bytes; ReadableStream → collected bytes. */
async function toBytes(value: string | ReadableStream | ArrayBuffer | ArrayBufferView): Promise<Uint8Array> {
  if (typeof value === 'string') return new TextEncoder().encode(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (ArrayBuffer.isView(value))
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
  if (value && typeof (value as ReadableStream).getReader === 'function')
    return new Uint8Array(await new Response(value as ReadableStream).arrayBuffer())
  return new Uint8Array()
}

/** Etag comparison the way real R2 tolerates client forms: strip a weak `W/` prefix and
 *  surrounding quotes, compare the opaque value. */
function normalizeEtag(etag: string): string {
  const strong = etag.startsWith('W/') ? etag.slice(2) : etag
  return strong.length >= 2 && strong.startsWith('"') && strong.endsWith('"') ? strong.slice(1, -1) : strong
}

type R2Conditional = { etagMatches?: string | string[]; etagDoesNotMatch?: string | string[] }

/** R2Conditional check (etag conditions only — uploadedBefore/After are out of scope here).
 *  All present conditions must hold, matching real R2. */
function etagConditionsHold(onlyIf: R2Conditional, currentEtag: string): boolean {
  const current = normalizeEtag(currentEtag)
  const list = (x: string | string[]) => (Array.isArray(x) ? x : [x]).map(normalizeEtag)
  if (onlyIf.etagMatches != null && !list(onlyIf.etagMatches).includes(current)) return false
  if (onlyIf.etagDoesNotMatch != null && list(onlyIf.etagDoesNotMatch).includes(current)) return false
  return true
}

/** In-memory stand-in for the FILES R2 bucket with a TRUE BYTE model: bodies are
 *  stored as Uint8Array (string puts UTF-8-encoded), ranges slice bytes, `size` is always
 *  the full BYTE length, and `httpEtag` ROTATES on every put of the same key (quoted,
 *  version-suffixed — real R2 etags change when content changes; rotating unconditionally
 *  keeps stale-etag tests honest even for same-body re-puts).
 *
 *  `get` returns `body` (Uint8Array — a valid BodyInit), `text()` (UTF-8 decode of the
 *  sliced bytes), `arrayBuffer()`, `size`, `httpEtag`, `httpMetadata`. With `onlyIf`
 *  ({etagMatches}/{etagDoesNotMatch}, string or array, weak/quoted forms tolerated), a
 *  FAILED precondition resolves to a body-LESS object (mirroring real R2: R2Object, not
 *  R2ObjectBody — no body/text/arrayBuffer keys) so callers can distinguish "precondition
 *  failed" (metadata only) from "missing" (null). `head(key)` returns the same body-less
 *  shape. Per-kind counters via `ops()` → {full, ranged, head, onlyIf} (a get with BOTH
 *  onlyIf and range counts as onlyIf); the legacy `gets()` total counts every get() call
 *  (full + ranged + onlyIf — head excluded). Feeds the shared recorder when given one. */
export function makeR2(recorder?: Recorder) {
  const store = new Map<string, { body: Uint8Array; httpMetadata?: { contentType?: string }; httpEtag: string }>()
  const versions = new Map<string, number>() // survives delete → an etag is never reused
  const ops = { full: 0, ranged: 0, head: 0, onlyIf: 0 }
  // 分けて上げる（TD-1）。部品の決まりは本物の R2 と同じ（最後を除いて同じ大きさで 5 MiB 以上、最後はそれ以下）。
  const multipart = { created: 0, completed: 0, aborted: 0, open: 0 }
  let multipartSeq = 0
  const meta = (key: string, v: { body: Uint8Array; httpMetadata?: { contentType?: string }; httpEtag: string }) => ({
    key,
    size: v.body.length,
    httpEtag: v.httpEtag,
    httpMetadata: v.httpMetadata,
  })
  return {
    get: (
      key: string,
      options?: {
        range?: { offset?: number; length?: number; suffix?: number }
        onlyIf?: R2Conditional
      },
    ) => {
      const kind = options?.onlyIf ? 'onlyIf' : options?.range ? 'ranged' : 'full'
      ops[kind]++
      recorder?.record(`r2:${kind}`)
      const v = store.get(key)
      if (!v) return Promise.resolve(null)
      // Failed precondition → R2Object (metadata only), NOT R2ObjectBody: no body/text/arrayBuffer.
      if (options?.onlyIf && !etagConditionsHold(options.onlyIf, v.httpEtag)) return Promise.resolve(meta(key, v))
      const body = sliceRange(v.body, options?.range)
      return Promise.resolve({
        ...meta(key, v),
        body,
        text: () => Promise.resolve(new TextDecoder().decode(body)),
        arrayBuffer: () => Promise.resolve(body.slice().buffer),
      })
    },
    head: (key: string) => {
      ops.head++
      recorder?.record('r2:head')
      const v = store.get(key)
      return Promise.resolve(v ? meta(key, v) : null)
    },
    put: async (
      key: string,
      value: string | ReadableStream | ArrayBuffer | ArrayBufferView,
      options?: { httpMetadata?: { contentType?: string } },
    ) => {
      const version = (versions.get(key) ?? 0) + 1
      versions.set(key, version)
      const v = { body: await toBytes(value), httpMetadata: options?.httpMetadata, httpEtag: `"${key}-v${version}"` }
      store.set(key, v)
      recorder?.record('r2:put')
      // Real R2 put resolves to the written object's R2Object — upload denormalizes httpEtag from it.
      return meta(key, v)
    },
    delete: (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k)
      return Promise.resolve()
    },
    // R2 の list のうち、prefix・limit・cursor だけ（鍵の順。cursor は次に返す位置）。
    list: (options: { prefix?: string; limit?: number; cursor?: string } = {}) => {
      const keys = [...store.keys()].filter((k) => k.startsWith(options.prefix ?? '')).sort()
      const start = options.cursor ? Number(options.cursor) : 0
      const limit = options.limit ?? 1000
      const page = keys.slice(start, start + limit)
      const truncated = start + limit < keys.length
      return Promise.resolve({
        objects: page.map((key) => ({ key })),
        truncated,
        ...(truncated ? { cursor: String(start + limit) } : {}),
        delimitedPrefixes: [],
      })
    },
    createMultipartUpload: async (key: string, options?: { httpMetadata?: { contentType?: string } }) => {
      const uploadId = `mpu-${++multipartSeq}`
      const parts = new Map<number, Uint8Array>()
      let state: 'open' | 'done' | 'aborted' = 'open'
      multipart.created++
      multipart.open++
      recorder?.record('r2:mpu-create')
      const close = (to: 'done' | 'aborted') => {
        if (state === 'open') multipart.open--
        state = to
      }
      return {
        key,
        uploadId,
        uploadPart: async (n: number, value: string | ReadableStream | ArrayBuffer | ArrayBufferView) => {
          if (state !== 'open') throw new Error('The multipart upload is not open. (10024)')
          const body = await toBytes(value)
          parts.set(n, body)
          return { partNumber: n, etag: `"part-${uploadId}-${n}"` }
        },
        abort: async () => {
          if (state === 'open') multipart.aborted++
          parts.clear()
          close('aborted')
        },
        complete: async (uploaded: { partNumber: number; etag: string }[]) => {
          if (state !== 'open') throw new Error('The multipart upload is not open. (10024)')
          const sizes = uploaded.map((u) => parts.get(u.partNumber)?.length ?? -1)
          if (sizes.some((n) => n < 0)) throw new Error('There was a problem with the multipart upload. (10025)')
          const first = sizes[0] ?? 0
          const middleOk = sizes.slice(0, -1).every((n) => n === first && n >= 5 * 1024 * 1024)
          if (!middleOk || (sizes.at(-1) ?? 0) > first) {
            throw new Error('There was a problem with the multipart upload. (10048)')
          }
          const total = sizes.reduce((a, b) => a + b, 0)
          const body = new Uint8Array(total)
          let at = 0
          for (const u of uploaded) {
            const part = parts.get(u.partNumber) as Uint8Array
            body.set(part, at)
            at += part.length
          }
          const version = (versions.get(key) ?? 0) + 1
          versions.set(key, version)
          // 本物と同じく、分けて上げた中身の etag は中身のハッシュではない（`<何か>-<部品の数>`）。
          const v = { body, httpMetadata: options?.httpMetadata, httpEtag: `"mpu${version}-${uploaded.length}"` }
          store.set(key, v)
          multipart.completed++
          close('done')
          recorder?.record('r2:mpu-complete')
          return meta(key, v)
        },
      }
    },
    store,
    ops: () => ({ ...ops }),
    multipart: () => ({ ...multipart }),
    gets: () => ops.full + ops.ranged + ops.onlyIf,
  }
}

/** In-memory stand-in for the Workers Cache API (`caches.default.{match,put,delete}`,
 *  Request|string keys — string keys must be absolute URLs, like the real API). `put`
 *  reads from a CLONE, so the caller's response body stays readable; `match` mints a
 *  FRESH Response per call (bytes + headers + status), readable every time. Counters:
 *  {matches, puts, hits, misses}. `failNextMatch(err)`/`failNextPut(err)` make exactly
 *  the next call reject (the attempt is still counted and recorded — the op was issued,
 *  it just failed); `reset()` clears store, counters, and pending failures. */
export function makeCaches(recorder?: Recorder) {
  const store = new Map<string, { body: Uint8Array; status: number; statusText: string; headers: [string, string][] }>()
  const newCounters = () => ({ matches: 0, puts: 0, hits: 0, misses: 0 })
  const counters = newCounters()
  let nextMatchError: unknown = null
  let nextPutError: unknown = null
  const keyOf = (key: Request | string | URL) => (key instanceof Request ? key.url : new URL(String(key)).href)
  return {
    default: {
      match: async (key: Request | string | URL): Promise<Response | undefined> => {
        counters.matches++
        recorder?.record('cache:match')
        if (nextMatchError != null) {
          const err = nextMatchError
          nextMatchError = null
          throw err
        }
        const entry = store.get(keyOf(key))
        if (!entry) {
          counters.misses++
          return undefined
        }
        counters.hits++
        const body = entry.status === 204 || entry.status === 304 ? null : entry.body.slice()
        return new Response(body, { status: entry.status, statusText: entry.statusText, headers: entry.headers })
      },
      put: async (key: Request | string | URL, response: Response): Promise<void> => {
        counters.puts++
        recorder?.record('cache:put')
        if (nextPutError != null) {
          const err = nextPutError
          nextPutError = null
          throw err
        }
        // Store from a clone: the caller keeps a readable body (real cache.put contract).
        const body = new Uint8Array(await response.clone().arrayBuffer())
        store.set(keyOf(key), {
          body,
          status: response.status,
          statusText: response.statusText,
          headers: [...response.headers.entries()],
        })
      },
      delete: async (key: Request | string | URL): Promise<boolean> => {
        recorder?.record('cache:delete')
        return store.delete(keyOf(key))
      },
    },
    store,
    counters,
    failNextMatch(err: unknown) {
      nextMatchError = err
    },
    failNextPut(err: unknown) {
      nextPutError = err
    },
    reset() {
      store.clear()
      Object.assign(counters, newCounters())
      nextMatchError = null
      nextPutError = null
    },
  }
}

// --- Durable Object / WebSocket-hibernation fakes ---------------------------------------------
// bun is not workerd: there is no DO runtime, no hibernation, no eviction, and neither
// `WebSocketPair` nor `WebSocketRequestResponsePair` exists as a global. These fakes drive the
// SiteRoom's hibernation CONTRACT — which sockets it accepts, the tags it accepts them with, what
// it puts in an attachment, who it sends to — and prove NOTHING about real hibernation, eviction,
// or billing. Every socket is an inert object that records the calls made on it.

/** A stand-in for a hibernatable WebSocket: records accept/send/close and round-trips an
 *  attachment through a structured clone (as the real one does), so a test can read exactly what
 *  the room persisted per connection. `failNextSend` makes exactly the next send throw. */
export function makeWebSocket() {
  let attachment: unknown
  let sendError: unknown = null
  return {
    accepts: 0,
    sent: [] as string[],
    closed: [] as { code?: number; reason?: string }[],
    accept() {
      this.accepts++
    },
    send(data: string) {
      if (sendError != null) {
        const err = sendError
        sendError = null
        throw err
      }
      this.sent.push(data)
    },
    close(code?: number, reason?: string) {
      this.closed.push({ code, reason })
    },
    serializeAttachment(value: unknown) {
      attachment = structuredClone(value)
    },
    // Real API: null when nothing was ever attached.
    deserializeAttachment() {
      return attachment === undefined ? null : structuredClone(attachment)
    },
    failNextSend(err: unknown) {
      sendError = err
    },
  }
}
export type FakeWebSocket = ReturnType<typeof makeWebSocket>

/** A stand-in for `DurableObjectState`, holding accepted sockets the way the runtime does: OUTSIDE
 *  the object instance. A test can therefore construct a SECOND room over the same state — the
 *  closest bun can get to "the object hibernated and woke up as a fresh instance". `name` mirrors
 *  `DurableObjectId.name` (populated for every `idFromName` stub). */
export function makeDurableObjectState(name?: string) {
  const accepted: { ws: FakeWebSocket; tags: string[] }[] = []
  let autoResponse: { request: string; response: string } | null = null
  return {
    id: { name, toString: () => name ?? '' },
    accepted,
    acceptWebSocket(ws: FakeWebSocket, tags: string[] = []) {
      accepted.push({ ws, tags })
    },
    getWebSockets(tag?: string) {
      return accepted.filter((s) => tag === undefined || s.tags.includes(tag)).map((s) => s.ws)
    },
    getTags(ws: FakeWebSocket) {
      return accepted.find((s) => s.ws === ws)?.tags ?? []
    },
    setWebSocketAutoResponse(pair: { request: string; response: string } | null) {
      autoResponse = pair
    },
    getWebSocketAutoResponse() {
      return autoResponse
    },
  }
}
export type FakeDurableObjectState = ReturnType<typeof makeDurableObjectState>

class FakeWebSocketPair {
  0: FakeWebSocket
  1: FakeWebSocket
  constructor() {
    this[0] = makeWebSocket()
    this[1] = makeWebSocket()
  }
}

class FakeWebSocketRequestResponsePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

/** Install fake `WebSocketPair` / `WebSocketRequestResponsePair` globals — the seam the upgrade
 *  path reads them through (the same `globalThis.x ?? …` idiom content.ts uses for
 *  `caches.default`). Idempotent, and never overwrites a real workerd global. */
export function installWorkerSocketGlobals() {
  const g = globalThis as unknown as Record<string, unknown>
  g.WebSocketPair ??= FakeWebSocketPair
  g.WebSocketRequestResponsePair ??= FakeWebSocketRequestResponsePair
}
