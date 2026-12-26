// 文書にファイルを上げる・読む経路（TD-1。SPEC_files_v02 の 6.1・6.2、S2・S5・S6・S8）のテスト。
// 経路 → D1（bun:sqlite）と R2（偽物。分けて上げるも、本物と同じ部品の決まりで確かめる）。
// 95 MiB の流し込みと、本物の R2 での F3 は、workerd のテスト（test/workerd/files.test.ts）。

import { describe, expect, test } from 'bun:test'
import type { ApiKeyScope } from '@app/shared'
import { and, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, attachments } from '../db/schema'
import { seedApiKey, seedArtifact, seedAttachment, seedCast, seedLinkShare } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_DOC, FILE_MAX_BYTES } from '../lib/attachments'
import { R2_WRITE_ATTEMPTS, type Sha256Sink, UPLOAD_PART_BYTES } from '../lib/file-upload'
import { contentKey } from '../lib/storage'
import { PUBLIC_ATTACHMENT_CSP, securityHeaders } from '../middleware/security-headers'
import { writeFreeze } from '../middleware/write-freeze'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createAttachmentRoutes } from './attachments'
import { createFileRoutes } from './files'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
const MIB = 1024 * 1024
// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文（形は各テストが確かめる）
type Json = Record<string, any>

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })
const hex = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
/** テストの実行環境には `crypto.DigestStream` が無いので、同じ形を Bun のハッシュで作る。 */
const bunHasher = (): Sha256Sink => {
  const h = new Bun.CryptoHasher('sha256')
  return {
    write: async (bytes) => {
      h.update(bytes)
    },
    hex: async () => h.digest('hex'),
  }
}

const enc = (s: string) => new TextEncoder().encode(s)
/** 頭（種類を決めるバイト）と、`size` まで埋めた中身。`tag` で中身（ハッシュ）を変える。 */
function make(head: Uint8Array | string, size: number, tag = 'x'): Uint8Array {
  const h = typeof head === 'string' ? enc(head) : head
  const out = new Uint8Array(size)
  out.set(h.subarray(0, Math.min(h.length, size)))
  const t = enc(tag)
  for (let i = h.length; i < size; i++) out[i] = (i * 31 + (t[i % t.length] ?? 0)) & 0xff
  return out
}
const PDF = '%PDF-1.7\n'
const MP4 = new Uint8Array([0, 0, 0, 0x18, ...enc('ftypisom'), 0, 0, 2, 0, ...enc('isomiso2avc1mp41')])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const pdf = (tag: string, size = 2048) => make(PDF, size, tag)

type BucketHooks = {
  /** `put` の前（投げれば、その書き込みは断られた扱い）。 */
  put: ((key: string, n: number) => Promise<void>) | null
  /** `complete` の前（投げれば断られた扱い）。 */
  complete: ((key: string, n: number) => Promise<void>) | null
  /** `createMultipartUpload` の前（投げれば断られた扱い）。 */
  create: ((key: string, n: number) => Promise<void>) | null
  /** `uploadPart` の前（投げれば断られた扱い。`n` は通しの回数、`partNumber` は部品の番号）。 */
  part: ((key: string, n: number, partNumber: number) => Promise<void>) | null
  /** `head` の前（行を足した後の確かめと重ねる）。 */
  head: ((key: string) => Promise<void>) | null
}

async function fixture(env: Record<string, unknown> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const hooks: BucketHooks = { put: null, complete: null, head: null, create: null, part: null }
  const calls = { put: 0, complete: 0, create: 0, part: 0, sleeps: [] as number[], partSizes: [] as number[][] }
  const bucket = {
    ...r2,
    put: async (...args: Parameters<typeof r2.put>) => {
      const n = ++calls.put
      if (hooks.put) await hooks.put(args[0], n)
      return r2.put(...args)
    },
    head: async (key: string) => {
      if (hooks.head) await hooks.head(key)
      return r2.head(key)
    },
    createMultipartUpload: async (...args: Parameters<typeof r2.createMultipartUpload>) => {
      const n = ++calls.create
      if (hooks.create) await hooks.create(args[0], n)
      const upload = await r2.createMultipartUpload(...args)
      // 送られた部品の大きさ（上げるごとに1つの並び。部品の番号の順）。
      const sizes: number[] = []
      calls.partSizes.push(sizes)
      return {
        ...upload,
        uploadPart: async (partNumber: number, value: Parameters<typeof upload.uploadPart>[1]) => {
          const m = ++calls.part
          if (hooks.part) await hooks.part(args[0], m, partNumber)
          sizes[partNumber - 1] = (value as ArrayBufferView).byteLength
          return upload.uploadPart(partNumber, value)
        },
        complete: async (parts: Parameters<typeof upload.complete>[0]) => {
          const n = ++calls.complete
          if (hooks.complete) await hooks.complete(args[0], n)
          return upload.complete(parts)
        },
      }
    },
  }
  const limiter = { keys: [] as string[], allow: true }
  const rl = {
    limit: async ({ key }: { key: string }) => {
      limiter.keys.push(key)
      return { success: limiter.allow }
    },
  }
  const fullEnv = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    FILES: r2,
    RL_WRITE: rl,
    RL_UPLOAD: rl,
    ROOM: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => Response.json({ ok: true, images: [] }) }),
    },
    ...env,
  } as unknown as AppEnv['Bindings']
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', securityHeaders)
  app.use('/api/*', writeFreeze)
  const people = new Map<string, Person>()
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  const sleep = async (ms: number) => {
    calls.sleeps.push(ms)
  }
  const deps = { now: () => NOW, bucket: () => bucket as unknown as R2Bucket, hasher: bunHasher, sleep }
  app.route('/api', createAttachmentRoutes({ now: () => NOW, bucket: () => bucket as unknown as R2Bucket }))
  app.route('/api', createFileRoutes(deps))

  let sequence = 0
  async function request(
    method: string,
    path: string,
    o: { body?: BodyInit; as?: Person | string; headers?: Record<string, string> } = {},
  ) {
    const name = String(++sequence)
    people.set(
      name,
      typeof (o.as ?? cast.owner) === 'string' ? session((o.as ?? cast.owner) as string) : (o.as as Person),
    )
    try {
      return await app.request(
        `${ORIGIN}${path}`,
        { method, headers: { 'X-Fixture-Person': name, ...o.headers }, body: o.body },
        fullEnv,
      )
    } finally {
      people.delete(name)
    }
  }
  /** `PUT /files`。`claim` で申告を変えられる（偽のハッシュ・大きさ）。 */
  const put = (
    id: string,
    bytes: Uint8Array,
    o: { as?: Person | string; name?: string; sha256?: string | null; length?: number | null } = {},
  ) =>
    request('PUT', `/api/artifacts/${id}/files${o.name === undefined ? '' : `?name=${encodeURIComponent(o.name)}`}`, {
      as: o.as,
      body: bytes,
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(o.length === null ? {} : { 'Content-Length': String(o.length ?? bytes.byteLength) }),
        ...(o.sha256 === null ? {} : { 'X-Content-SHA256': o.sha256 ?? hex(bytes) }),
      },
    })
  const check = (id: string, body: unknown, as?: Person | string) =>
    request('POST', `/api/artifacts/${id}/files/check`, {
      as,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    })
  const read = (id: string, ref: string, headers: Record<string, string> = {}, method = 'GET', query = '') =>
    request(method, `/api/artifacts/${id}/attachments/${ref}${query}`, { headers })
  const drafts = (id: string) =>
    db
      .select()
      .from(attachments)
      .where(and(eq(attachments.artifactId, id), isNull(attachments.versionNo)))
  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW }),
  })
  const json = async (res: Response) => (await res.json()) as Json
  const setEnv = (values: Record<string, unknown>) => Object.assign(fullEnv as object, values)
  return { db, cast, r2, hooks, calls, limiter, request, put, check, read, drafts, apiKey, json, setEnv }
}

// ---------------------------------------------------------------------------------------------
// 上げる
// ---------------------------------------------------------------------------------------------

describe('PUT /api/artifacts/:id/files', () => {
  test('a small PDF: 201 with the ID, the checked type, the size and the cleaned name; one row; the bytes in R2', async () => {
    const t = await fixture()
    const bytes = pdf('first')
    const res = await t.put(t.cast.doc, bytes, { name: ' ../見積\u0007.pdf ' })
    expect(res.status).toBe(201)
    const body = await t.json(res)
    expect(body).toEqual({
      id: hex(bytes).slice(0, 32),
      mediaType: 'application/pdf',
      sizeBytes: 2048,
      name: '見積.pdf',
    })
    const rows = await t.drafts(t.cast.doc)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ contentHash: hex(bytes), mediaType: 'application/pdf', fileName: '見積.pdf' })
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
    // 8 MiB 以下は、確かめてから1回の put（分けて上げない）。
    expect(t.r2.multipart().created).toBe(0)
  })

  test('the same bytes again (another name): 200 with the first name; still one row', async () => {
    const t = await fixture()
    const bytes = pdf('again')
    expect((await t.put(t.cast.doc, bytes, { name: 'first.pdf' })).status).toBe(201)
    const res = await t.put(t.cast.doc, bytes, { name: 'second.pdf' })
    expect(res.status).toBe(200)
    expect((await t.json(res)).name).toBe('first.pdf')
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })

  test('a larger video goes up in 8 MiB parts (the same size but the last); the stored bytes are the bytes', async () => {
    const t = await fixture()
    const bytes = make(MP4, 2 * UPLOAD_PART_BYTES + 12345, 'video')
    const res = await t.put(t.cast.doc, bytes, { name: 'clip.mp4' })
    expect(res.status).toBe(201)
    expect(await t.json(res)).toMatchObject({ mediaType: 'video/mp4', sizeBytes: bytes.length, name: 'clip.mp4' })
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 1, aborted: 0, open: 0 })
  })

  test('exactly two parts (a multiple of 8 MiB) also completes', async () => {
    const t = await fixture()
    const bytes = make(MP4, 2 * UPLOAD_PART_BYTES, 'even')
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 1, aborted: 0, open: 0 })
  })

  test('an image is added as an image (the image limit, no name in the answer, inline when read)', async () => {
    const t = await fixture()
    const bytes = make(PNG, 4096, 'img')
    const res = await t.put(t.cast.doc, bytes, { name: 'photo.png' })
    expect(res.status).toBe(201)
    const body = await t.json(res)
    expect(body).toEqual({ id: hex(bytes).slice(0, 32), mediaType: 'image/png', sizeBytes: 4096 })
    const got = await t.read(t.cast.doc, body.id)
    expect(got.headers.get('Content-Type')).toBe('image/png')
    expect(got.headers.get('Content-Disposition')).toBe('inline')
    // 画像は 10 MiB まで（ファイルの上限より小さい）。プランの上限は当てない。
    const big = make(PNG, ATTACHMENT_MAX_BYTES + 1, 'big image')
    const refused = await t.put(t.cast.doc, big)
    expect(refused.status).toBe(413)
    expect(await t.json(refused)).toMatchObject({ error: 'file_too_large', max: ATTACHMENT_MAX_BYTES })
    expect(t.r2.store.has(contentKey(hex(big)))).toBe(false)
    t.setEnv({ LIMIT_FILE_MB: '1' })
    expect((await t.put(t.cast.doc, make(PNG, 2 * MIB, 'plan does not apply'))).status).toBe(201)
  })

  test('a slide deck takes images only; a board takes nothing', async () => {
    const t = await fixture()
    const deck = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'slides' })
    expect((await t.put(deck, make(PNG, 100, 'deck'))).status).toBe(201)
    const refused = await t.put(deck, pdf('deck pdf'))
    expect(refused.status).toBe(422)
    expect((await t.json(refused)).error).toBe('not_a_document')
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    expect((await t.put(board, pdf('board'))).status).toBe(422)
    expect(t.r2.store.has(contentKey(hex(pdf('deck pdf'))))).toBe(false)
  })

  const people = ['owner', 'editor', 'commenter', 'viewer', 'outsider', 'read-key', 'write-key'] as const
  const expected = [201, 201, 403, 403, 404, 403, 201]
  for (const [i, who] of people.entries()) {
    test(`who can upload: ${who} → ${expected[i]} (the same as images)`, async () => {
      const t = await fixture()
      const as =
        who === 'read-key'
          ? await t.apiKey(['artifacts:read'])
          : who === 'write-key'
            ? await t.apiKey(['artifacts:read', 'artifacts:write'])
            : who === 'outsider'
              ? t.cast.outsider
              : t.cast[who]
      const res = await t.put(t.cast.doc, pdf(`by ${who}`), { as })
      expect(res.status).toBe(expected[i]!)
      expect(await t.drafts(t.cast.doc)).toHaveLength(expected[i] === 201 ? 1 : 0)
      if (who === 'outsider') expect(await res.json()).toEqual(NOT_FOUND_BODY)
    })
  }

  test('while the document is shared by a public link, an agent (API key) is refused; a person is not', async () => {
    const t = await fixture()
    await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    expect((await t.put(t.cast.doc, pdf('agent'), { as: key })).status).toBe(403)
    expect((await t.put(t.cast.doc, pdf('person'))).status).toBe(201)
  })

  test('a document in the trash, or being purged: 404, nothing stored', async () => {
    const t = await fixture()
    expect((await t.put(t.cast.trashed, pdf('trash'))).status).toBe(404)
    await t.db.update(artifacts).set({ deletedAt: -1 }).where(eq(artifacts.id, t.cast.doc))
    expect((await t.put(t.cast.doc, pdf('claimed'))).status).toBe(404)
    expect(t.r2.store.size).toBe(0)
  })

  test('moved to the trash after the permission check, before the row: 404, no row', async () => {
    const t = await fixture()
    t.hooks.put = async () => {
      await t.db.update(artifacts).set({ deletedAt: NOW, deletedBy: t.cast.owner }).where(eq(artifacts.id, t.cast.doc))
    }
    expect((await t.put(t.cast.doc, pdf('race'))).status).toBe(404)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })
})

describe('the claim is checked before anything is kept (S2, F3)', () => {
  test('no Content-Length: 411; no or bad X-Content-SHA256: 422 invalid_sha256; empty: 422', async () => {
    const t = await fixture()
    const bytes = pdf('claims')
    expect((await t.put(t.cast.doc, bytes, { length: null })).status).toBe(411)
    for (const sha256 of [null, 'abc', 'g'.repeat(64)]) {
      const res = await t.put(t.cast.doc, bytes, { sha256 })
      expect(res.status).toBe(422)
      expect((await t.json(res)).error).toBe('invalid_sha256')
    }
    const empty = await t.put(t.cast.doc, new Uint8Array(), { sha256: hex(new Uint8Array()) })
    expect(empty.status).toBe(422)
    expect((await t.json(empty)).error).toBe('attachment_empty')
    expect(t.r2.store.size).toBe(0)
    // 大文字のハッシュは受ける。
    expect((await t.put(t.cast.doc, bytes, { sha256: hex(bytes).toUpperCase() })).status).toBe(201)
  })

  test('a wrong hash (small): 422 hash_mismatch, nothing in R2, no row', async () => {
    const t = await fixture()
    const res = await t.put(t.cast.doc, pdf('real'), { sha256: hex(pdf('claimed')) })
    expect(res.status).toBe(422)
    expect((await t.json(res)).error).toBe('hash_mismatch')
    expect(t.r2.store.size).toBe(0)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })

  test('F3: fake bytes under somebody else’s hash (multipart) are thrown away; the stored content does not change', async () => {
    const t = await fixture()
    const real = make(MP4, UPLOAD_PART_BYTES + 5000, 'real video')
    const other = await seedArtifact(t.db, { orgId: t.cast.otherOrgId, ownerId: t.cast.outsider })
    expect((await t.put(other, real, { as: t.cast.outsider })).status).toBe(201)
    const fake = real.slice()
    fake[fake.length - 10] ^= 0xff
    const res = await t.put(t.cast.doc, fake, { sha256: hex(real) })
    expect(res.status).toBe(422)
    expect((await t.json(res)).error).toBe('hash_mismatch')
    expect(t.r2.store.get(contentKey(hex(real)))?.body).toEqual(real)
    // 鍵がもうあるので、2回目は「分けて上げる」を始めない（ハッシュだけ計算して断る）。
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 1, aborted: 0, open: 0 })
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })

  for (const [label, size] of [
    ['small (one put)', 3000],
    ['large (multipart)', 2 * UPLOAD_PART_BYTES + 4321],
  ] as const) {
    test(`F4, ${label}: the key already holds the content → nothing is written; the bytes are still read and checked`, async () => {
      const t = await fixture()
      const head = size > UPLOAD_PART_BYTES ? MP4 : enc(PDF)
      const real = make(head, size, `f4 ${label}`)
      const other = await seedArtifact(t.db, { orgId: t.cast.otherOrgId, ownerId: t.cast.outsider })
      expect((await t.put(other, real, { as: t.cast.outsider })).status).toBe(201)
      const before = { put: t.calls.put, create: t.calls.create, part: t.calls.part }
      // 偽の中身（同じ大きさ、申告は本物のハッシュ）: 422、行は足さない、鍵の中身は変わらない、何も書かない。
      const fake = real.slice()
      fake[fake.length - 3] ^= 0xff
      const refused = await t.put(t.cast.doc, fake, { sha256: hex(real) })
      expect(refused.status).toBe(422)
      expect((await t.json(refused)).error).toBe('hash_mismatch')
      expect(await t.drafts(t.cast.doc)).toHaveLength(0)
      // 本物の中身: 201 で行を足す。鍵には書かない（put も、分けて上げるも、部品も無い）。
      const res = await t.put(t.cast.doc, real)
      expect(res.status).toBe(201)
      expect(await t.drafts(t.cast.doc)).toHaveLength(1)
      expect({ put: t.calls.put, create: t.calls.create, part: t.calls.part }).toEqual(before)
      expect(t.r2.store.get(contentKey(hex(real)))?.body).toEqual(real)
      expect(t.r2.multipart().open).toBe(0)
    })
  }

  test('a body shorter or longer than Content-Length: 422 size_mismatch, nothing kept', async () => {
    const t = await fixture()
    const bytes = pdf('length', 4000)
    for (const length of [5000, 3000]) {
      const res = await t.put(t.cast.doc, bytes, { length })
      expect(res.status).toBe(422)
      expect((await t.json(res)).error).toBe('size_mismatch')
    }
    const big = make(MP4, UPLOAD_PART_BYTES + 100, 'big length')
    for (const length of [big.length + 1, big.length - 1]) {
      const res = await t.put(t.cast.doc, big, { length })
      expect(res.status).toBe(422)
    }
    expect(t.r2.store.size).toBe(0)
    expect(t.r2.multipart().open).toBe(0)
  })

  test(`over ${FILE_MAX_BYTES} bytes by Content-Length: 413 before reading the body (R2 untouched)`, async () => {
    const t = await fixture()
    const res = await t.put(t.cast.doc, pdf('huge'), { length: FILE_MAX_BYTES + 1 })
    expect(res.status).toBe(413)
    expect(await t.json(res)).toMatchObject({ error: 'file_too_large', max: FILE_MAX_BYTES })
    expect(t.r2.multipart().created).toBe(0)
    expect(t.calls.put).toBe(0)
  })

  test('the plan limit (LIMIT_FILE_MB) applies to files: 413 with the limit and how to change it', async () => {
    const t = await fixture({ LIMIT_FILE_MB: '1' })
    const res = await t.put(t.cast.doc, pdf('over plan', 2 * MIB))
    expect(res.status).toBe(413)
    const body = await t.json(res)
    expect(body.max).toBe(MIB)
    expect(body.fix).toContain('LIMIT_FILE_MB')
    expect((await t.put(t.cast.doc, pdf('under plan', MIB))).status).toBe(201)
  })

  test('a plan limit under the image limit: over it with a name that is not an image → 413 before reading the body', async () => {
    const t = await fixture({ LIMIT_FILE_MB: '1' })
    const size = 2 * MIB
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        controller.enqueue(new Uint8Array(1024)) // 頭の 4 KiB を読むなら 4 回以上
      },
    })
    const res = await t.request('PUT', `/api/artifacts/${t.cast.doc}/files?name=big.pdf`, {
      body,
      headers: { 'Content-Length': String(size), 'X-Content-SHA256': 'a'.repeat(64) },
    })
    expect(res.status).toBe(413)
    expect(await t.json(res)).toMatchObject({ error: 'file_too_large', max: MIB })
    expect(pulls).toBeLessThanOrEqual(1) // 本文は読まない（流れの作りが先に1つ溜めることはある）
    // check も、上げる前に同じ答え。
    const checked = await t.check(t.cast.doc, { sha256: 'a'.repeat(64), sizeBytes: size, name: 'big.pdf' })
    expect(checked.status).toBe(413)
    // 名前が画像か、終わりが無ければ、頭を読んで決める（画像は画像の上限で通る）。
    for (const name of ['photo.png', 'scan', undefined]) {
      expect((await t.put(t.cast.doc, make(PNG, size, `named ${name}`), { name })).status).toBe(201)
    }
    expect(await t.json(await t.check(t.cast.doc, { sha256: 'b'.repeat(64), sizeBytes: size, name: 'a.jpg' }))).toEqual(
      {
        exists: false,
      },
    )
  })
})

describe('refused kinds (S6)', () => {
  test('HTML named .pdf, SVG, a program: 415, no R2 write, no multipart started', async () => {
    const t = await fixture()
    const bad = [
      make('<!DOCTYPE html><script>alert(1)</script>', 3000, 'a'),
      make('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>', 3000, 'b'),
      make(new Uint8Array([0x4d, 0x5a, 0x90, 0]), 3000, 'c'),
      make(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]), UPLOAD_PART_BYTES + 10, 'd'),
    ]
    for (const bytes of bad) {
      const res = await t.put(t.cast.doc, bytes, { name: 'report.pdf' })
      expect(res.status).toBe(415)
      expect((await t.json(res)).error).toBe('unsupported_media_type')
    }
    expect(t.r2.store.size).toBe(0)
    expect(t.r2.multipart().created).toBe(0)
  })

  test('a refused name ending is 415 before reading, whatever the bytes are', async () => {
    const t = await fixture()
    for (const name of ['setup.exe', 'page.HTML', 'icon.svg', 'run.sh', 'x.js. ']) {
      const res = await t.put(t.cast.doc, pdf(name), { name })
      expect(res.status).toBe(415)
    }
    expect(t.r2.store.size).toBe(0)
  })
})

describe('limits (S8: the TC-4 checks on the new route)', () => {
  test('the organization total: uploads that each fit but not together, at the same time: one wins', async () => {
    const t = await fixture({ LIMIT_ATTACHMENT_MB: '1' })
    const results = await Promise.all([1, 2, 3].map((n) => t.put(t.cast.doc, pdf(`total ${n}`, 600 * 1024))))
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    for (const r of results) if (r.status !== 201) expect((await t.json(r)).error).toBe('limit_reached')
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })

  test('the organization total refuses before reading when it is already full', async () => {
    const t = await fixture({ LIMIT_ATTACHMENT_MB: '0' })
    const res = await t.put(t.cast.doc, pdf('full'))
    expect(res.status).toBe(403)
    expect(await t.json(res)).toMatchObject({ error: 'limit_reached', limit: 'attachmentBytes' })
    expect(t.r2.store.size).toBe(0)
  })

  test(`a document holds up to ${ATTACHMENTS_PER_DOC} images and files together (422 after that)`, async () => {
    const t = await fixture()
    for (let i = 0; i < ATTACHMENTS_PER_DOC - 1; i++)
      await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: null })
    const [a, b] = await Promise.all([t.put(t.cast.doc, pdf('last a')), t.put(t.cast.doc, pdf('last b'))])
    expect([a.status, b.status].sort()).toEqual([201, 422])
    expect(await t.drafts(t.cast.doc)).toHaveLength(ATTACHMENTS_PER_DOC)
  })
})

describe('the same key written at the same time (R2: one write per second per key, else 429)', () => {
  const tooMany = () => new Error('put: Reduce your concurrent request rate for the same object. (10058)')

  test('two uploads of the same small file at once: both succeed, one row', async () => {
    const t = await fixture()
    const bytes = pdf('twins')
    const [a, b] = await Promise.all([t.put(t.cast.doc, bytes), t.put(t.cast.doc, bytes)])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })

  test('two uploads of the same large file at once: both succeed, one row, no multipart left open', async () => {
    const t = await fixture()
    const bytes = make(MP4, UPLOAD_PART_BYTES + 777, 'twin video')
    const [a, b] = await Promise.all([t.put(t.cast.doc, bytes), t.put(t.cast.doc, bytes)])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
    expect(t.r2.multipart().open).toBe(0)
  })

  test('put refused with 429 while another writer stored the same content: treated as present, 201', async () => {
    const t = await fixture()
    const bytes = pdf('present')
    t.hooks.put = async (key, n) => {
      if (n === 1) {
        await t.r2.put(key, bytes) // ほかの人が同じ中身を置いた
        throw tooMany()
      }
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.put).toBe(1)
    expect(t.calls.sleeps).toEqual([])
  })

  test('put refused with 429 while the key holds content of another size: not taken as ours; tried again, 201', async () => {
    const t = await fixture()
    const bytes = pdf('other size')
    t.hooks.put = async (key, n) => {
      if (n === 1) {
        await t.r2.put(key, bytes.subarray(0, 100)) // 壊れた中身（大きさが違う）
        throw tooMany()
      }
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.put).toBe(2)
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
  })

  test('put refused with 429 and nothing there: waits a little, tries again, 201', async () => {
    const t = await fixture()
    t.hooks.put = async (_key, n) => {
      if (n === 1) throw tooMany()
    }
    expect((await t.put(t.cast.doc, pdf('retry'))).status).toBe(201)
    expect(t.calls.put).toBe(2)
    expect(t.calls.sleeps).toHaveLength(1)
  })

  test(`put refused every time (${R2_WRITE_ATTEMPTS} tries): 503, no row, nothing stored`, async () => {
    const t = await fixture()
    t.hooks.put = async () => {
      throw tooMany()
    }
    const res = await t.put(t.cast.doc, pdf('never'))
    expect(res.status).toBe(503)
    expect((await t.json(res)).error).toBe('attachment_unavailable')
    expect(t.calls.put).toBe(R2_WRITE_ATTEMPTS)
    expect(t.calls.sleeps).toHaveLength(R2_WRITE_ATTEMPTS - 1)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
    expect(t.r2.store.size).toBe(0)
  })

  test('complete refused with 429 while another writer completed the same content: 201, our upload aborted', async () => {
    const t = await fixture()
    const bytes = make(MP4, UPLOAD_PART_BYTES + 99, 'mpu present')
    t.hooks.complete = async (key, n) => {
      if (n === 1) {
        await t.r2.put(key, bytes)
        throw tooMany()
      }
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 0, aborted: 1, open: 0 })
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
  })

  test('complete refused once with nothing there: tried again and completed; refused every time: 503, aborted', async () => {
    const t = await fixture()
    t.hooks.complete = async (_key, n) => {
      if (n === 1) throw tooMany()
    }
    expect((await t.put(t.cast.doc, make(MP4, UPLOAD_PART_BYTES + 1, 'once'))).status).toBe(201)
    expect(t.r2.multipart()).toMatchObject({ completed: 1, open: 0 })
    t.hooks.complete = async () => {
      throw tooMany()
    }
    const res = await t.put(t.cast.doc, make(MP4, UPLOAD_PART_BYTES + 2, 'always'))
    expect(res.status).toBe(503)
    expect(t.r2.multipart()).toMatchObject({ aborted: 1, open: 0 })
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })
})

describe('429 on starting or sending a part (the same retry as complete and put; SPEC 6.1)', () => {
  const tooMany = () => new Error('Reduce your concurrent request rate for the same object. (10058)')
  const big = (tag: string) => make(MP4, 2 * UPLOAD_PART_BYTES + 555, tag)

  test('start refused once with nothing there: waits, starts again, 201', async () => {
    const t = await fixture()
    t.hooks.create = async (_key, n) => {
      if (n === 1) throw tooMany()
    }
    const bytes = big('start once')
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.create).toBe(2)
    expect(t.calls.sleeps).toHaveLength(1)
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 1, aborted: 0, open: 0 })
  })

  test(`start refused every time (${R2_WRITE_ATTEMPTS} tries): 503, no row, nothing stored, no part sent`, async () => {
    const t = await fixture()
    t.hooks.create = async () => {
      throw tooMany()
    }
    const res = await t.put(t.cast.doc, big('start never'))
    expect(res.status).toBe(503)
    expect((await t.json(res)).error).toBe('attachment_unavailable')
    expect(t.calls.create).toBe(R2_WRITE_ATTEMPTS)
    expect(t.calls.sleeps).toHaveLength(R2_WRITE_ATTEMPTS - 1)
    expect(t.calls.part).toBe(0)
    expect(t.r2.store.size).toBe(0)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })

  test('start refused while another writer stored the same content: no upload of ours; the bytes are checked, 201', async () => {
    const t = await fixture()
    const bytes = big('start present')
    t.hooks.create = async (key) => {
      await t.r2.put(key, bytes)
      throw tooMany()
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.create).toBe(1)
    expect(t.calls.part).toBe(0)
    expect(t.r2.multipart().created).toBe(0)
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
    // 同じ場面で偽の中身なら、やはり 422 で行は足さない（F4）。
    const fake = big('start present fake')
    t.hooks.create = async (key) => {
      await t.r2.put(key, make(MP4, fake.length, 'someone else'))
      throw tooMany()
    }
    const refused = await t.put(t.cast.doc, fake, { sha256: hex(make(MP4, fake.length, 'someone else')) })
    expect(refused.status).toBe(422)
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })

  test('a part refused once: the same part is sent again (the box still holds it), 201 with the exact bytes', async () => {
    const t = await fixture()
    const bytes = big('part once')
    t.hooks.part = async (_key, n) => {
      if (n === 2) throw tooMany() // 2つ目の部品の初めの1回
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.part).toBe(4)
    expect(t.calls.sleeps).toHaveLength(1)
    expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
    expect(t.calls.partSizes).toEqual([[UPLOAD_PART_BYTES, UPLOAD_PART_BYTES, 555]])
  })

  test(`a part refused every time (${R2_WRITE_ATTEMPTS} tries): 503, our upload aborted, no row, nothing stored`, async () => {
    const t = await fixture()
    t.hooks.part = async (_key, n) => {
      if (n >= 2) throw tooMany()
    }
    const res = await t.put(t.cast.doc, big('part never'))
    expect(res.status).toBe(503)
    expect(t.calls.part).toBe(1 + R2_WRITE_ATTEMPTS)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 0, aborted: 1, open: 0 })
    expect(t.r2.store.size).toBe(0)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })

  test('a part refused while another writer stored the same content: ours is aborted, the rest is read and checked, 201', async () => {
    const t = await fixture()
    const bytes = big('part present')
    t.hooks.part = async (key, n) => {
      if (n === 2) {
        await t.r2.put(key, bytes)
        throw tooMany()
      }
    }
    expect((await t.put(t.cast.doc, bytes)).status).toBe(201)
    expect(t.calls.part).toBe(2)
    expect(t.r2.multipart()).toEqual({ created: 1, completed: 0, aborted: 1, open: 0 })
    expect(await t.drafts(t.cast.doc)).toHaveLength(1)
  })

  test('a part refused while the key holds other content of the same size under our claim: still 422, no row', async () => {
    const t = await fixture()
    const claimed = big('claimed content')
    const fake = big('fake content')
    t.hooks.part = async (key, n) => {
      if (n === 1) {
        await t.r2.put(key, claimed)
        throw tooMany()
      }
    }
    const res = await t.put(t.cast.doc, fake, { sha256: hex(claimed) })
    expect(res.status).toBe(422)
    expect((await t.json(res)).error).toBe('hash_mismatch')
    expect(t.r2.store.get(contentKey(hex(claimed)))?.body).toEqual(claimed)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })
})

describe('part sizes (R2: every part but the last the same size, 5 MiB or more; the last not bigger)', () => {
  /** 本文を、ばらばらの大きさの塊で流す（箱に溜めて部品にするのを確かめる）。 */
  const chunked = (bytes: Uint8Array, sizes: number[]) => {
    let at = 0
    let i = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) return controller.close()
        const n = sizes[i++ % sizes.length] as number
        controller.enqueue(bytes.slice(at, at + n))
        at += n
      },
    })
  }

  for (const [label, size] of [
    ['three parts and a short last one', 3 * UPLOAD_PART_BYTES + 1],
    ['an exact multiple of the part size', 3 * UPLOAD_PART_BYTES],
    ['one byte over one part', UPLOAD_PART_BYTES + 1],
  ] as const) {
    test(`${label}, sent in uneven chunks: parts of ${UPLOAD_PART_BYTES} bytes but the last`, async () => {
      const t = await fixture()
      const bytes = make(MP4, size, label)
      const res = await t.request('PUT', `/api/artifacts/${t.cast.doc}/files?name=a.mp4`, {
        body: chunked(bytes, [3 * MIB + 7, 1, 5 * MIB - 3, 65_536, 11 * MIB]),
        headers: { 'Content-Length': String(size), 'X-Content-SHA256': hex(bytes) },
      })
      expect(res.status).toBe(201)
      const n = Math.ceil(size / UPLOAD_PART_BYTES)
      const last = size - (n - 1) * UPLOAD_PART_BYTES
      expect(t.calls.partSizes).toEqual([[...Array.from({ length: n - 1 }, () => UPLOAD_PART_BYTES), last]])
      expect(t.r2.store.get(contentKey(hex(bytes)))?.body).toEqual(bytes)
    })
  }
})

describe('after the row is added, the content must still be there', () => {
  test('the content disappears (a purge removed it) between storing and checking: our row is removed, 503', async () => {
    const t = await fixture()
    const bytes = pdf('vanish')
    t.hooks.head = async (key) => {
      t.r2.store.delete(key)
    }
    const res = await t.put(t.cast.doc, bytes)
    expect(res.status).toBe(503)
    expect(await t.drafts(t.cast.doc)).toHaveLength(0)
  })
})

describe('POST /api/artifacts/:id/files/check', () => {
  test('exists only when this document has a row with the same content (F4); other documents do not count', async () => {
    const t = await fixture()
    const bytes = pdf('known')
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    expect((await t.put(other, bytes, { name: 'there.pdf' })).status).toBe(201)
    const claim = { sha256: hex(bytes), sizeBytes: bytes.length, name: 'here.pdf' }
    expect(await t.json(await t.check(t.cast.doc, claim))).toEqual({ exists: false })
    expect((await t.put(t.cast.doc, bytes, { name: 'here.pdf' })).status).toBe(201)
    expect(await t.json(await t.check(t.cast.doc, claim))).toEqual({
      exists: true,
      id: hex(bytes).slice(0, 32),
      mediaType: 'application/pdf',
      sizeBytes: bytes.length,
      name: 'here.pdf',
    })
  })

  test('says before uploading what the upload would refuse: size (413), name (415), total (403), shape (422), access (404)', async () => {
    const t = await fixture()
    const sha256 = 'a'.repeat(64)
    const big = await t.check(t.cast.doc, { sha256, sizeBytes: FILE_MAX_BYTES + 1, name: 'a.mp4' })
    expect(big.status).toBe(413)
    expect((await t.check(t.cast.doc, { sha256, sizeBytes: 10, name: 'a.exe' })).status).toBe(415)
    expect((await t.check(t.cast.doc, { sha256: 'nope', sizeBytes: 10 })).status).toBe(422)
    expect((await t.check(t.cast.doc, { sizeBytes: 10 })).status).toBe(422)
    expect((await t.check(t.cast.doc, { sha256, sizeBytes: 10 }, t.cast.outsider)).status).toBe(404)
    expect((await t.check(t.cast.doc, { sha256, sizeBytes: 10 }, t.cast.viewer)).status).toBe(403)
    t.setEnv({ LIMIT_ATTACHMENT_MB: '0' })
    expect((await t.check(t.cast.doc, { sha256, sizeBytes: 10 })).status).toBe(403)
  })

  test('the body is read up to 16 KiB: over that 413 body_too_large; not JSON or not an object: 422 invalid_body', async () => {
    const t = await fixture()
    const sha256 = 'a'.repeat(64)
    const huge = await t.check(t.cast.doc, { sha256, sizeBytes: 10, name: 'x'.repeat(17 * 1024) })
    expect(huge.status).toBe(413)
    expect((await t.json(huge)).error).toBe('body_too_large')
    for (const body of ['not json', '[1]', '']) {
      const res = await t.request('POST', `/api/artifacts/${t.cast.doc}/files/check`, {
        body,
        headers: { 'Content-Type': 'application/json' },
      })
      expect(res.status).toBe(422)
      expect((await t.json(res)).error).toBe('invalid_body')
    }
  })
})

describe('the request rate (RL_UPLOAD, or RL_WRITE where RL_UPLOAD is not bound) and the write freeze', () => {
  test('uploads count on RL_UPLOAD per person; over the rate: 429', async () => {
    const t = await fixture()
    expect((await t.put(t.cast.doc, pdf('rate'))).status).toBe(201)
    expect(t.limiter.keys).toEqual([`upload:${t.cast.owner}`])
    t.limiter.allow = false
    const res = await t.put(t.cast.doc, pdf('rate 2'))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
  })

  test('without RL_UPLOAD the upload falls back to RL_WRITE; with neither, 503', async () => {
    const t = await fixture()
    const keys: string[] = []
    t.setEnv({
      RL_UPLOAD: undefined,
      RL_WRITE: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key)
          return { success: true }
        },
      },
    })
    expect((await t.put(t.cast.doc, pdf('fallback'))).status).toBe(201)
    expect(keys).toEqual([`upload:${t.cast.owner}`])
    t.setEnv({ RL_WRITE: undefined })
    expect((await t.put(t.cast.doc, pdf('none'))).status).toBe(503)
  })

  test('the write freeze: uploading and checking are 503; reading still works', async () => {
    const t = await fixture()
    const bytes = pdf('frozen')
    const ref = (await t.json(await t.put(t.cast.doc, bytes))).id
    t.setEnv({ WRITE_FREEZE: '1' })
    expect((await t.put(t.cast.doc, pdf('frozen 2'))).status).toBe(503)
    expect((await t.check(t.cast.doc, { sha256: 'a'.repeat(64), sizeBytes: 1 })).status).toBe(503)
    expect((await t.read(t.cast.doc, ref)).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 読む（Range・HEAD・種類の表）
// ---------------------------------------------------------------------------------------------

describe('GET|HEAD /api/artifacts/:id/attachments/:ref for files (6.2)', () => {
  async function withVideo() {
    const t = await fixture()
    const bytes = make(MP4, 1000, 'range')
    const ref = (await t.json(await t.put(t.cast.doc, bytes, { name: '動画 (1).mp4' }))).id as string
    return { t, bytes, ref, etag: `"${hex(bytes)}"` }
  }

  test('a video: its own type, inline, Accept-Ranges, the content hash as ETag, the strict CSP and nosniff kept', async () => {
    const { t, bytes, ref, etag } = await withVideo()
    const res = await t.read(t.cast.doc, ref)
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    expect(res.headers.get('Content-Type')).toBe('video/mp4')
    expect(res.headers.get('Content-Disposition')).toBe('inline')
    expect(res.headers.get('Accept-Ranges')).toBe('bytes')
    expect(res.headers.get('ETag')).toBe(etag)
    expect(res.headers.get('Content-Length')).toBe('1000')
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
    const dl = await t.read(t.cast.doc, ref, {}, 'GET', '?download=1')
    expect(dl.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''%E5%8B%95%E7%94%BB%20%281%29.mp4`)
  })

  test('ranges: a-b, a-, -n → 206 with Content-Range and the slice; past the end → 416 bytes */size', async () => {
    const { t, bytes, ref } = await withVideo()
    const cases: [string, number, number][] = [
      ['bytes=0-99', 0, 99],
      ['bytes=900-', 900, 999],
      ['bytes=-10', 990, 999],
      ['bytes=995-5000', 995, 999],
      ['bytes=-5000', 0, 999],
    ]
    for (const [range, a, b] of cases) {
      const res = await t.read(t.cast.doc, ref, { Range: range })
      expect(res.status).toBe(206)
      expect(res.headers.get('Content-Range')).toBe(`bytes ${a}-${b}/1000`)
      expect(res.headers.get('Content-Length')).toBe(String(b - a + 1))
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes.slice(a, b + 1))
    }
    for (const range of ['bytes=1000-', 'bytes=-0']) {
      const res = await t.read(t.cast.doc, ref, { Range: range })
      expect(res.status).toBe(416)
      expect(res.headers.get('Content-Range')).toBe('bytes */1000')
    }
  })

  test('a row whose content is gone: 404 for every request, also a range past the end (not 416)', async () => {
    const { t, bytes, ref } = await withVideo()
    t.r2.store.delete(contentKey(hex(bytes)))
    for (const [method, headers] of [
      ['GET', {}],
      ['GET', { Range: 'bytes=0-9' }],
      ['GET', { Range: 'bytes=5000-' }],
      ['HEAD', { Range: 'bytes=5000-' }],
      ['HEAD', {}],
    ] as const) {
      const res = await t.read(t.cast.doc, ref, { ...headers }, method)
      expect(res.status).toBe(404)
    }
  })

  test('several ranges, a broken range or another unit: 200 with everything', async () => {
    const { t, bytes, ref } = await withVideo()
    for (const range of ['bytes=0-9,20-29', 'bytes=9-1', 'items=0-1', 'bytes=x']) {
      const res = await t.read(t.cast.doc, ref, { Range: range })
      expect(res.status).toBe(200)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    }
  })

  test('If-Range: the same strong ETag → 206; another ETag, a weak one or a date → 200 with everything', async () => {
    const { t, ref, etag } = await withVideo()
    expect((await t.read(t.cast.doc, ref, { Range: 'bytes=0-9', 'If-Range': etag })).status).toBe(206)
    for (const ifRange of ['"other"', `W/${etag}`, 'Wed, 21 Oct 2015 07:28:00 GMT']) {
      const res = await t.read(t.cast.doc, ref, { Range: 'bytes=0-9', 'If-Range': ifRange })
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Length')).toBe('1000')
    }
  })

  test('HEAD: the same status and headers, no body; with a range 206', async () => {
    const { t, ref } = await withVideo()
    const head = await t.read(t.cast.doc, ref, {}, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe('1000')
    expect(head.headers.get('Content-Type')).toBe('video/mp4')
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    const ranged = await t.read(t.cast.doc, ref, { Range: 'bytes=10-19' }, 'HEAD')
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('Content-Range')).toBe('bytes 10-19/1000')
    expect(ranged.headers.get('Content-Length')).toBe('10')
  })

  test('If-None-Match with the ETag: 304', async () => {
    const { t, ref, etag } = await withVideo()
    expect((await t.read(t.cast.doc, ref, { 'If-None-Match': etag })).status).toBe(304)
  })

  test('S5: a PDF is never inline from this origin (GET, HEAD, ranges, ?download)', async () => {
    const t = await fixture()
    const bytes = pdf('never inline', 3000)
    const ref = (await t.json(await t.put(t.cast.doc, bytes, { name: 'doc.pdf' }))).id as string
    for (const [headers, method, query] of [
      [{}, 'GET', ''],
      [{}, 'HEAD', ''],
      [{ Range: 'bytes=0-9' }, 'GET', ''],
      [{}, 'GET', '?download=1'],
      [{}, 'GET', '?download=0'],
    ] as const) {
      const res = await t.read(t.cast.doc, ref, headers, method, query)
      expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
      expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''doc.pdf`)
      expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    }
  })

  test('other files: octet-stream attachments with the cleaned name', async () => {
    const t = await fixture()
    const bytes = make(new Uint8Array([0x50, 0x4b, 3, 4]), 500, 'zip')
    const ref = (await t.json(await t.put(t.cast.doc, bytes, { name: 'a;b".zip' }))).id as string
    const res = await t.read(t.cast.doc, ref)
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''a%3Bb%22.zip`)
  })
})

describe('GET /api/artifacts/:id/attachments/info and the list', () => {
  test('info: every draft row with type and size; names for files only; readers can read it; others 404', async () => {
    const t = await fixture()
    const file = pdf('info')
    const image = make(PNG, 300, 'info image')
    await t.put(t.cast.doc, file, { name: 'info.pdf' })
    await t.put(t.cast.doc, image, { name: 'secret-photo-name.png' })
    const res = await t.request('GET', `/api/artifacts/${t.cast.doc}/attachments/info`, { as: t.cast.viewer })
    expect(res.status).toBe(200)
    const body = await t.json(res)
    // 並びは足した順（同じ時刻なら行の ID の順）。ここでは中身だけを比べる。
    const byId = (a: Json, b: Json) => (a.id < b.id ? -1 : 1)
    expect([...body.files].sort(byId)).toEqual(
      [
        { id: hex(file).slice(0, 32), mediaType: 'application/pdf', sizeBytes: file.length, name: 'info.pdf' },
        { id: hex(image).slice(0, 32), mediaType: 'image/png', sizeBytes: image.length },
      ].sort(byId),
    )
    expect(JSON.stringify(body)).not.toContain('secret')
    expect(
      (await t.request('GET', `/api/artifacts/${t.cast.doc}/attachments/info`, { as: t.cast.outsider })).status,
    ).toBe(404)
  })

  test('the list keeps its `images` key (for older clients) and now also holds files, with their names', async () => {
    const t = await fixture()
    await t.put(t.cast.doc, pdf('listed'), { name: 'listed.pdf' })
    await t.put(t.cast.doc, make(PNG, 100, 'listed image'), { name: 'photo.png' })
    const res = await t.request('GET', `/api/artifacts/${t.cast.doc}/attachments`)
    expect(res.status).toBe(200)
    const body = await t.json(res)
    expect(body.images).toHaveLength(2)
    const file = body.images.find((i: Json) => i.mediaType === 'application/pdf')
    const image = body.images.find((i: Json) => i.mediaType === 'image/png')
    expect(file).toMatchObject({ name: 'listed.pdf', inBody: false, inVersion: false })
    expect(image.name).toBeUndefined()
  })
})
