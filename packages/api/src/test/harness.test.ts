// S0 harness-seam spec: the perf work (S1 access-facts batch, S2/S3 range+cache serving,
// T8.2 bind-cap red) asserts on op COUNTS and an interleaved op TIMELINE. This file pins
// the harness contracts those steps rely on: R2 true-byte model + etag rotation + onlyIf,
// a Cache-API mock, D1 statement/batch counters, and the D1 100-bound-parameter cap.
import { describe, expect, test } from 'bun:test'
import { eq, inArray, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { apiKeys } from '../db/schema'
import { seedApiKey, seedUser as seedProductUser } from '../db/seed'
import { type Recorder, makeCaches, makeDb as makeBareDb, makeR2, makeRecorder } from './harness'

// T1-1: these specs used to run against the product schema (users, spaces, sites) and its seed
// helpers. The harness's own specs now bring three fixture tables of the same shape — what they
// check (counters, the batch result-name guard, the bind cap) is unchanged.
// T1-3: the product tables exist now (drizzle/0000_tables.sql), so the fixture tables are named
// `fixture_*` to stay out of their way; the specs themselves are untouched. The two `api_keys`
// specs that had been stopped (止め置きの台帳（T1-3）) run again at the bottom, against the real
// table and the new seed helpers (src/db/seed.ts).
const users = sqliteTable('fixture_users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name'),
  role: text('role').notNull(),
})
const spaces = sqliteTable('fixture_spaces', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
})
const sites = sqliteTable('fixture_sites', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  spaceId: text('space_id')
    .notNull()
    .references(() => spaces.id),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id),
})
const FIXTURE_SQL = [
  'CREATE TABLE fixture_users (id text PRIMARY KEY NOT NULL, email text NOT NULL, name text, role text NOT NULL)',
  'CREATE TABLE fixture_spaces (id text PRIMARY KEY NOT NULL, slug text NOT NULL, created_by text NOT NULL REFERENCES fixture_users(id))',
  'CREATE TABLE fixture_sites (id text PRIMARY KEY NOT NULL, slug text NOT NULL, space_id text NOT NULL REFERENCES fixture_spaces(id), owner_id text NOT NULL REFERENCES fixture_users(id))',
]
const makeDb = (recorder?: Recorder) => makeBareDb(recorder, { setupSql: FIXTURE_SQL })

let seedSeq = 0
const nextId = (prefix: string) => `${prefix}-${++seedSeq}`
async function seedUser(db: DrizzleD1Database): Promise<string> {
  const id = nextId('u')
  await db.insert(users).values({ id, email: `${id}@example.com`, name: null, role: 'member' })
  return id
}
async function seedSpace(db: DrizzleD1Database, o: { createdBy: string }): Promise<string> {
  const id = nextId('sp')
  await db.insert(spaces).values({ id, slug: id, createdBy: o.createdBy })
  return id
}
async function seedSite(db: DrizzleD1Database, o: { spaceId: string; ownerId: string }): Promise<string> {
  const id = nextId('site')
  await db.insert(sites).values({ id, slug: id, spaceId: o.spaceId, ownerId: o.ownerId })
  return id
}

describe('T0.1 makeR2 byte model', () => {
  test('binary put + ranged get slice BYTES; size is always the full byte length', async () => {
    const r2 = makeR2()
    await r2.put('bin', new Uint8Array([0, 127, 128, 255]))
    const obj = await r2.get('bin', { range: { offset: 2, length: 2 } })
    if (!obj || !('body' in obj)) throw new Error('expected a body-bearing object')
    expect([...new Uint8Array(await obj.arrayBuffer())]).toEqual([128, 255])
    expect(obj.size).toBe(4) // full object size, matching real R2Object.size
  })

  test('string put stores UTF-8 bytes: size is encoded length, ranged text() decodes the slice', async () => {
    const r2 = makeR2()
    await r2.put('txt', 'aé') // 'a' = 1 byte, 'é' = 2 bytes
    const full = await r2.get('txt')
    if (!full || !('body' in full)) throw new Error('expected a body-bearing object')
    expect(full.size).toBe(3)
    expect(await full.text()).toBe('aé')
    const sliced = await r2.get('txt', { range: { offset: 1, length: 2 } })
    if (!sliced || !('text' in sliced)) throw new Error('expected a body-bearing object')
    expect(await sliced.text()).toBe('é')
    expect(sliced.size).toBe(3)
  })

  test('httpEtag rotates on every put of the same key and stays quoted', async () => {
    const r2 = makeR2()
    await r2.put('k', 'v1')
    const first = await r2.get('k')
    await r2.put('k', 'v2')
    const second = await r2.get('k')
    if (!first || !second) throw new Error('expected objects')
    expect(first.httpEtag).not.toBe(second.httpEtag)
    expect(first.httpEtag).toMatch(/^".*"$/)
    expect(second.httpEtag).toMatch(/^".*"$/)
  })

  test('head() exposes size/httpEtag/httpMetadata but NO body/text/arrayBuffer', async () => {
    const r2 = makeR2()
    await r2.put('h', 'abc', { httpMetadata: { contentType: 'text/plain' } })
    const head = await r2.head('h')
    if (!head) throw new Error('expected a head object')
    expect(head.size).toBe(3)
    expect(head.httpEtag).toMatch(/^".*"$/)
    expect(head.httpMetadata).toEqual({ contentType: 'text/plain' })
    expect('body' in head).toBe(false)
    expect('text' in head).toBe(false)
    expect('arrayBuffer' in head).toBe(false)
    expect(await r2.head('missing')).toBeNull()
  })

  test('onlyIf: current etag serves the body; stale etag resolves to a body-LESS object (R2Object, not R2ObjectBody)', async () => {
    const r2 = makeR2()
    await r2.put('g', 'v1')
    const stale = (await r2.get('g'))?.httpEtag as string
    await r2.put('g', 'v2')
    const current = (await r2.get('g'))?.httpEtag as string

    const hit = await r2.get('g', { onlyIf: { etagMatches: current } })
    if (!hit || !('text' in hit)) throw new Error('expected a body-bearing object')
    expect(await hit.text()).toBe('v2')

    const miss = await r2.get('g', { onlyIf: { etagMatches: stale } })
    if (!miss) throw new Error('expected a body-less object, not null')
    expect(miss.httpEtag).toBe(current)
    expect(miss.size).toBe(2)
    expect('body' in miss).toBe(false)
    expect('text' in miss).toBe(false)
    expect('arrayBuffer' in miss).toBe(false)

    // real-R2 tolerance: weak (W/) and unquoted forms, plus string-array conditions
    const weak = await r2.get('g', { onlyIf: { etagMatches: `W/${current}` } })
    expect(weak && 'text' in weak).toBe(true)
    const unquoted = await r2.get('g', { onlyIf: { etagMatches: current.slice(1, -1) } })
    expect(unquoted && 'text' in unquoted).toBe(true)
    const arr = await r2.get('g', { onlyIf: { etagDoesNotMatch: [stale, '"other"'] } })
    expect(arr && 'text' in arr).toBe(true)
  })

  test('per-kind op counters are exact and the legacy gets() total still works', async () => {
    const r2 = makeR2()
    await r2.put('bin', new Uint8Array([0, 127, 128, 255]))
    await r2.put('txt', 'aé')
    await r2.get('bin', { range: { offset: 2, length: 2 } }) // ranged 1
    await r2.get('txt') // full 1
    await r2.get('txt', { range: { offset: 1, length: 2 } }) // ranged 2
    const etag = (await r2.get('txt'))?.httpEtag as string // full 2
    await r2.head('txt') // head 1
    await r2.get('txt', { onlyIf: { etagMatches: etag } }) // onlyIf 1
    expect(r2.ops()).toEqual({ full: 2, ranged: 2, head: 1, onlyIf: 1 })
    expect(r2.gets()).toBe(5) // every get() call — full + ranged + onlyIf; head is not a get
  })
})

describe('TD-1 makeR2 multipart part-size rules (the same as R2: equal parts of 5 MiB or more but the last, last not bigger)', () => {
  const MIB = 1024 * 1024
  /** Uploads parts of these sizes, then completes. Returns what complete did (the stored size, or the error). */
  async function upload(sizes: number[]) {
    const r2 = makeR2()
    const mpu = await r2.createMultipartUpload('sha256/k')
    const parts = []
    for (const [i, n] of sizes.entries()) parts.push(await mpu.uploadPart(i + 1, new Uint8Array(n).fill(i + 1)))
    const outcome = await mpu.complete(parts).then(
      (o) => ({ ok: true as const, size: o.size }),
      (e: Error) => ({ ok: false as const, message: e.message }),
    )
    return { r2, outcome }
  }

  test('a middle part of a different size is refused; nothing is stored, the upload stays open', async () => {
    const { r2, outcome } = await upload([8 * MIB, 6 * MIB, 1000])
    expect(outcome).toEqual({ ok: false, message: expect.stringContaining('(10048)') })
    expect(r2.store.has('sha256/k')).toBe(false)
    expect(r2.multipart()).toMatchObject({ completed: 0, open: 1 })
  })

  test('a last part bigger than the others is refused', async () => {
    const { r2, outcome } = await upload([5 * MIB, 5 * MIB, 5 * MIB + 1])
    expect(outcome.ok).toBe(false)
    expect(r2.store.has('sha256/k')).toBe(false)
  })

  test('middle parts under 5 MiB are refused, even when they are all the same size', async () => {
    const { r2, outcome } = await upload([5 * MIB - 1, 5 * MIB - 1, 10])
    expect(outcome.ok).toBe(false)
    expect(r2.store.has('sha256/k')).toBe(false)
  })

  test('the rules hold: equal parts of 5 MiB or more and a smaller or equal last one; a single part of any size', async () => {
    for (const sizes of [[8 * MIB, 8 * MIB, 7 * MIB], [5 * MIB, 5 * MIB], [8 * MIB, 1], [1000]]) {
      const { r2, outcome } = await upload(sizes)
      expect(outcome).toEqual({ ok: true, size: sizes.reduce((a, b) => a + b, 0) })
      expect(r2.store.get('sha256/k')?.body.length).toBe(sizes.reduce((a, b) => a + b, 0))
      expect(r2.multipart()).toEqual({ created: 1, completed: 1, aborted: 0, open: 0 })
    }
  })
})

describe('T0.2 makeCaches Cache-API mock', () => {
  test('put stores a clone (caller body stays readable) and match serves a fresh Response every time', async () => {
    const caches = makeCaches()
    const original = new Response('x', { status: 200, headers: { 'content-type': 'text/plain' } })
    await caches.default.put('https://example.com/x', original)
    expect(await original.text()).toBe('x') // put must not consume the caller's body

    const m1 = await caches.default.match('https://example.com/x')
    const m2 = await caches.default.match(new Request('https://example.com/x'))
    if (!m1 || !m2) throw new Error('expected cache hits')
    expect(await m1.text()).toBe('x')
    expect(await m2.text()).toBe('x')
    expect(m1.headers.get('content-type')).toBe('text/plain')
    expect(caches.counters).toEqual({ matches: 2, puts: 1, hits: 2, misses: 0 })
  })

  test('miss returns undefined and counts; delete evicts', async () => {
    const caches = makeCaches()
    expect(await caches.default.match('https://example.com/none')).toBeUndefined()
    await caches.default.put('https://example.com/y', new Response('y'))
    expect(await caches.default.delete('https://example.com/y')).toBe(true)
    expect(await caches.default.match('https://example.com/y')).toBeUndefined()
    expect(caches.counters).toEqual({ matches: 2, puts: 1, hits: 0, misses: 2 })
  })

  test('failNextMatch/failNextPut reject exactly once (attempt still counted); reset() zeroes everything', async () => {
    const caches = makeCaches()
    await caches.default.put('https://example.com/z', new Response('z'))

    caches.failNextMatch(new Error('match boom'))
    await expect(caches.default.match('https://example.com/z')).rejects.toThrow('match boom')
    const after = await caches.default.match('https://example.com/z') // failure is one-shot
    expect(after && (await after.text())).toBe('z')

    caches.failNextPut(new Error('put boom'))
    await expect(caches.default.put('https://example.com/w', new Response('w'))).rejects.toThrow('put boom')
    await caches.default.put('https://example.com/w', new Response('w')) // one-shot again
    expect(caches.counters).toEqual({ matches: 2, puts: 3, hits: 1, misses: 0 })

    caches.reset()
    expect(caches.counters).toEqual({ matches: 0, puts: 0, hits: 0, misses: 0 })
    expect(await caches.default.match('https://example.com/z')).toBeUndefined() // store cleared too
  })
})

describe('T0.3 makeDb D1 counters + shared recorder timeline', () => {
  test('loose statements vs batches: exact counts, seeds excluded via resetCounters()', async () => {
    const db = makeDb()
    await seedUser(db)
    await seedUser(db)
    expect(db.counters.loose).toBe(2) // seeds ARE observed…
    db.resetCounters() // …and excluded from here on

    await db.select().from(users)
    expect(db.counters.loose).toBe(1)
    expect(db.counters.batches).toBe(0)
    expect(db.counters.batchStmts).toBe(0)

    await db.batch([db.select().from(users), db.select().from(users)] as never)
    expect(db.counters.batches).toBe(1)
    expect(db.counters.batchStmts).toBe(2)
    expect(db.counters.loose).toBe(1) // batch statements never leak into loose
  })

  test('write kinds counted by SQL verb', async () => {
    const db = makeDb()
    db.resetCounters() // exclude nothing yet, but pin the zero start
    const uid = await seedUser(db) // 1 insert
    await db.update(users).set({ name: 'renamed' }).where(eq(users.id, uid))
    await db.delete(users).where(eq(users.id, uid))
    expect(db.counters.insert).toBe(1)
    expect(db.counters.update).toBe(1)
    expect(db.counters.delete).toBe(1)
    expect(db.counters.loose).toBe(3)
  })

  test('one recorder interleaves d1 + r2 + cache ops into a single ordered timeline', async () => {
    const recorder = makeRecorder()
    const db = makeDb(recorder)
    const r2 = makeR2(recorder)
    const caches = makeCaches(recorder)
    await seedUser(db)
    await r2.put('site/index.html', '<html></html>')
    recorder.resetCounters() // drop seed noise (timeline + counters)

    await db.select().from(users)
    await r2.get('site/index.html')
    await caches.default.put('https://example.com/p', new Response('p'))
    await db.batch([db.select().from(users), db.select().from(users)] as never)
    await caches.default.match('https://example.com/p')
    const uid2 = await seedUser(db)
    await db.update(users).set({ name: 'x' }).where(eq(users.id, uid2))
    await db.delete(users).where(eq(users.id, uid2))

    expect(recorder.timeline).toEqual([
      'd1:stmt',
      'r2:full',
      'cache:put',
      'd1:batch',
      'd1:stmt',
      'd1:stmt',
      'cache:match',
      'd1:stmt:insert',
      'd1:stmt:update',
      'd1:stmt:delete',
    ])
    expect(recorder.counters['d1:batch']).toBe(1)
    expect(recorder.counters['d1:stmt']).toBe(3)
  })
})

describe('T0.5 D1 batch result-name guard', () => {
  // Real D1 `.batch()` returns rows as NAME-KEYED objects; drizzle's d1 driver rebuilds the row
  // array via Object.keys (d1ToRawMapping), so duplicate result names collapse and shift every
  // later field. Loose queries are immune (the d1 driver runs them through stmt.raw(), positional).
  test('a batched two-table select with colliding result names throws', async () => {
    const db = makeDb()
    const uid = await seedUser(db)
    const spId = await seedSpace(db, { createdBy: uid })
    await seedSite(db, { spaceId: spId, ownerId: uid })
    const collide = db
      .select({ spaceSlug: spaces.slug, slug: sites.slug })
      .from(sites)
      .innerJoin(spaces, eq(sites.spaceId, spaces.id))
    await expect(db.batch([collide] as never)).rejects.toThrow(/result-name collision/)
  })

  test('colliding result names throw even when the batched select returns no rows (TB-1, Bun 1.4)', async () => {
    const db = makeDb()
    const empty = db
      .select({ spaceSlug: spaces.slug, slug: sites.slug })
      .from(sites)
      .innerJoin(spaces, eq(sites.spaceId, spaces.id))
    await expect(db.batch([empty] as never)).rejects.toThrow(/result-name collision/)
  })

  test('the same shape with one side aliased passes', async () => {
    const db = makeDb()
    const uid = await seedUser(db)
    const spId = await seedSpace(db, { createdBy: uid })
    await seedSite(db, { spaceId: spId, ownerId: uid })
    const aliased = db
      .select({ spaceSlug: sql<string>`${spaces.slug}`.as('spaceSlug'), slug: sites.slug })
      .from(sites)
      .innerJoin(spaces, eq(sites.spaceId, spaces.id))
    const [rows] = (await db.batch([aliased] as never)) as [{ spaceSlug: string; slug: string }[]]
    expect(rows.length).toBe(1)
    expect(rows[0].spaceSlug).toBe(spId) // seed defaults slug to the id
  })

  test('a LOOSE statement with duplicate result names does NOT throw (real D1 maps loose queries positionally via raw())', async () => {
    const db = makeDb()
    const uid = await seedUser(db)
    const spId = await seedSpace(db, { createdBy: uid })
    await seedSite(db, { spaceId: spId, ownerId: uid })
    const rows = await db
      .select({ spaceSlug: spaces.slug, slug: sites.slug })
      .from(sites)
      .innerJoin(spaces, eq(sites.spaceId, spaces.id))
    expect(rows.length).toBe(1)
    expect(rows[0].spaceSlug).toBe(spId)
  })

  test('batched writes and single-table selects stay unaffected', async () => {
    const db = makeDb()
    const uid = await seedUser(db)
    await db.batch([
      db.insert(users).values({ id: 'g-1', email: 'g1@example.com', name: null, role: 'member' }),
      db.select().from(users).where(eq(users.id, uid)),
    ] as never)
    expect(db.counters.batchStmts).toBeGreaterThanOrEqual(2)
  })
})

// fix 16: D1 runs a batch as ONE transaction — nothing of another request runs between its
// statements, and if one fails none of them stays.
describe('fix 16: db.batch is one transaction, like D1', () => {
  const row = (db: DrizzleD1Database, id: string) =>
    db.insert(users).values({ id, email: `${id}@example.com`, name: null, role: 'member' })

  test('a failing statement leaves none of the batch behind (the earlier writes roll back)', async () => {
    const db = makeDb()
    await expect(
      db.batch([row(db, 'tx-1'), row(db, 'tx-2'), row(db, 'tx-1') /* duplicate primary key */] as never),
    ).rejects.toThrow()
    expect(await db.select().from(users)).toEqual([])
    // The database is usable afterwards (no transaction left open).
    await db.batch([row(db, 'tx-3')] as never)
    expect((await db.select().from(users)).map((u) => u.id)).toEqual(['tx-3'])
  })

  test('a concurrent request never sees the batch half done', async () => {
    const db = makeDb()
    const seen: number[] = []
    const reader = (async () => {
      for (let i = 0; i < 20; i++) {
        await null
        seen.push((await db.select().from(users)).length)
      }
    })()
    await Promise.all([
      db.batch([row(db, 'c-1'), row(db, 'c-2'), row(db, 'c-3'), db.delete(users).where(eq(users.id, 'c-2'))] as never),
      reader,
    ])
    expect(seen.every((n) => n === 0 || n === 2)).toBe(true)
    expect((await db.select().from(users)).map((u) => u.id).sort()).toEqual(['c-1', 'c-3'])
  })

  test('the batch has finished every statement (deletes too) when it returns, in order', async () => {
    const db = makeDb()
    await row(db, 'd-1')
    const [, after] = (await db.batch([
      db.delete(users).where(eq(users.id, 'd-1')),
      db.select().from(users),
    ] as never)) as [unknown, unknown[]]
    expect(after).toEqual([])
  })

  test('an item that already ran outside the batch (a sync raw run) is refused, and nothing stays', async () => {
    const db = makeDb()
    await expect(
      db.batch([
        row(db, 'r-1'),
        db.run(sql`INSERT INTO fixture_users (id, email, role) VALUES ('r-2', 'x', 'm')`),
      ] as never),
    ).rejects.toThrow(/not a lazy drizzle statement/)
    expect((await db.select().from(users)).map((u) => u.id)).toEqual(['r-2']) // only the eager one, which ran first
  })
})

describe('T0.4 bind-cap adapter (D1 100-bound-parameter limit)', () => {
  test('a statement binding 101 values rejects with the count and the cap; 100 passes', async () => {
    const db = makeDb()
    const over = Array.from({ length: 101 }, (_, i) => `id-${i}`)
    // drizzle builders are thenables, not Promises — resolve into one for .rejects
    await expect((async () => db.select().from(users).where(inArray(users.id, over)))()).rejects.toThrow(
      /101.*100|100.*101/,
    )
    const atCap = Array.from({ length: 100 }, (_, i) => `id-${i}`)
    expect(await db.select().from(users).where(inArray(users.id, atCap))).toEqual([])
  })
})

// Restored from the set-aside original (`0025_api_keys migration + seedApiKey`, 2 specs). What changed
// with the new table (SPEC 5.2, 7.3): times are integer milliseconds instead of ISO text, the key's
// permissions are `scopes` (a list of scope words) instead of `grants`, and a non-secret `prefix`
// replaces `displaySuffix`. Both specs still check what they checked: every column survives the
// round trip, and a second key with the same hash is refused.
describe('api_keys table + seedApiKey', () => {
  test('seedApiKey through the harness round-trips every column on read-back', async () => {
    const db = makeBareDb()
    const uid = await seedProductUser(db)
    const expiresAt = Date.UTC(2999, 0, 1)
    const id = await seedApiKey(db, {
      userId: uid,
      name: 'ci token',
      hash: 'a'.repeat(64),
      prefix: 'appk_Ab12',
      scopes: ['artifacts:read', 'sharing:write'],
      createdAt: 1_800_000_000_000,
      expiresAt,
    })
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id))
    expect(row).toEqual({
      id,
      userId: uid,
      name: 'ci token',
      prefix: 'appk_Ab12',
      hash: 'a'.repeat(64),
      scopes: ['artifacts:read', 'sharing:write'],
      expiresAt,
      createdAt: 1_800_000_000_000,
      revokedAt: null,
      lastUsedAt: null,
    })
  })

  test('hash is UNIQUE — a second key with the same hash rejects', async () => {
    const db = makeBareDb()
    const uid = await seedProductUser(db)
    const hash = 'd00e'.repeat(16)
    await seedApiKey(db, { userId: uid, hash })
    await expect(seedApiKey(db, { userId: uid, hash })).rejects.toThrow(/UNIQUE constraint failed: api_keys.hash/)
  })
})
