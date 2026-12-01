import { expect, test } from 'bun:test'
import { seedArtifact, seedAttachment, seedCast, seedVersion } from '../db/seed'
import { makeCaches, makeDb, makeR2 } from '../test/harness'
import {
  contentKey,
  deleteArtifactObjects,
  deleteKeys,
  ensureContent,
  putContent,
  readFullObject,
  releaseContents,
  storageCacheKey,
} from './storage'

test('R2 deletion skips a document with no references and splits key batches at 1000', async () => {
  const db = makeDb()
  const { doc } = await seedCast(db)
  const deletions: string[][] = []
  const bucket = {
    async delete(keys: string[]) {
      deletions.push(keys)
    },
  } as unknown as R2Bucket
  expect((await deleteArtifactObjects(db, bucket, doc)).keys).toEqual([])
  expect(deletions).toEqual([])
  const keys = Array.from({ length: 1001 }, (_, i) => String(i))
  await deleteKeys(bucket, keys)
  expect(deletions.map((batch) => batch.length)).toEqual([1000, 1])
  expect(deletions.flat()).toEqual(keys)
})

test('one document deletion keeps a different document’s storage keys', async () => {
  const db = makeDb()
  const { doc, trashed } = await seedCast(db)
  const r2 = makeR2()
  const bucket = r2 as unknown as R2Bucket
  const stores = await Promise.all(
    ['first', 'second'].map((text) => putContent(bucket, new TextEncoder().encode(text))),
  )
  const [first, second] = stores
  expect(first?.key).toBe(contentKey(first!.contentHash))
  await seedVersion(db, { artifactId: doc, storageKey: first!.key, contentHash: first!.contentHash })
  await seedVersion(db, { artifactId: trashed, storageKey: second!.key, contentHash: second!.contentHash })
  expect((await deleteArtifactObjects(db, bucket, doc)).keys).toEqual([first!.key])
  expect(await r2.head(first!.key)).toBeNull()
  expect(await r2.head(second!.key)).not.toBeNull()
})

test('full R2 reads fill cache once, avoid a second fetch and fall back when cache cannot be read', async () => {
  const bucket = makeR2()
  const cache = makeCaches()
  const key = 'root/extra?#'
  const content = '日本語'
  await bucket.put(key, content)
  expect(storageCacheKey(key)).toBe('https://object-cache.internal/root/extra%3F%23')
  const defer = async (write: Promise<unknown>) => {
    await write
  }
  for (let i = 0; i < 2; i++) {
    const result = await readFullObject(cache.default, bucket, key, 'text/plain', defer)
    expect(await new Response(result?.body as BodyInit).text()).toBe(content)
    expect(result?.etag).toBe((await bucket.head(key))?.httpEtag)
  }
  expect(bucket.gets()).toBe(1)
  cache.failNextMatch(new Error('cache missed'))
  cache.failNextPut(new Error('write failed'))
  const result = await readFullObject(cache.default, bucket, key, 'text/plain', defer)
  expect(await new Response(result?.body as BodyInit).text()).toBe(content)
  expect(bucket.gets()).toBe(2)
  expect(await readFullObject(cache.default, bucket, 'missing', 'text/plain', defer)).toBeNull()
})

test('content can be put again by verified hash if storage has lost it', async () => {
  const r2 = makeR2()
  const bucket = r2 as unknown as R2Bucket
  const bytes = new TextEncoder().encode('same bytes')
  const value = await putContent(bucket, bytes)
  expect(await ensureContent(bucket, value.key, bytes)).toBe(false)
  await bucket.delete(value.key)
  expect(await ensureContent(bucket, value.key, bytes)).toBe(true)
  expect(await (await r2.get(value.key))?.text()).toBe('same bytes')
})

// T2b-5（レビュー1 の中）: 取り消した画像の中身を放すとき、持つのはいつも1つ分だけ。
test('releaseContents handles one content at a time: never more than one held before it is deleted, and frees only unreferenced ones', async () => {
  const db = makeDb()
  const { doc, orgId, owner } = await seedCast(db)
  const r2 = makeR2()
  const hashes: string[] = []
  for (let i = 0; i < 40; i++) {
    const { contentHash } = await putContent(r2 as unknown as R2Bucket, new TextEncoder().encode(`release ${i}`))
    hashes.push(contentHash)
  }
  // 1つは、ほかの文書がまだ指している（消さない）。
  const other = await seedArtifact(db, { orgId, ownerId: owner })
  await seedAttachment(db, { artifactId: other, versionNo: null, contentHash: hashes[7]! })
  let held = 0
  let peak = 0
  let readsBeforeFirstDelete = 0
  let deletedAny = false
  const bucket = {
    get: async (key: string) => {
      held += 1
      peak = Math.max(peak, held)
      if (!deletedAny) readsBeforeFirstDelete += 1
      return r2.get(key)
    },
    delete: async (keys: string | string[]) => {
      deletedAny = true
      held -= Array.isArray(keys) ? keys.length : 1
      return r2.delete(keys)
    },
    put: (...args: Parameters<typeof r2.put>) => r2.put(...args),
  }
  const result = await releaseContents(db, bucket as unknown as R2Bucket, hashes)
  expect(readsBeforeFirstDelete).toBe(1)
  expect(peak).toBe(1)
  expect(result.deleted.length).toBe(39)
  expect(result.deleted).not.toContain(hashes[7])
  expect(await r2.get(contentKey(hashes[7]!))).not.toBeNull()
  for (const h of result.deleted) expect(await r2.get(contentKey(h))).toBeNull()
  expect(doc).toBeTruthy()
})
