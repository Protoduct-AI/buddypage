// TD-1 の workerd のテスト（SPEC_files_v02 の S2・F3）。本物の workerd・手元の R2・D1・`crypto.DigestStream`・BYOB の読み手で、
// 95 MiB を流し込み、ハッシュが申告と違えば何も残らず元の中身も変わらないことを確かめる。
// 経路の細かい決まり（断る一覧・上限・429 の扱い・Range の全部）は src/routes/files.test.ts。

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer } from './dev-server'

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.td-1.jsonc'
const MIB = 1024 * 1024
const MAX = 95 * MIB
let stateDir: string
let server: DevServer
let cast: { owner: string; doc: string; second: string }

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-td-1-'))
  const run = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    { cwd: API_DIR, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } },
  )
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  server = await startDevServer({ config: CONFIG, stateDir })
  const seeded = await fetch(`${server.base}/fixtures/seed`, { method: 'POST' })
  expect(seeded.status).toBe(200)
  cast = (await seeded.json()) as typeof cast
}, 120_000)
afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

const hex = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
const MP4_HEAD = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypisom\0\0\x02\0isomiso2avc1mp41')])

/** MP4 の頭と、`seed` で変わる中身。 */
function video(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size)
  let x = seed >>> 0 || 1
  for (let i = 0; i < size; i += 4) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    out[i] = x & 0xff
    out[i + 1] = (x >>> 8) & 0xff
    out[i + 2] = (x >>> 16) & 0xff
    out[i + 3] = (x >>> 24) & 0xff
  }
  out.set(MP4_HEAD)
  return out
}

const put = (id: string, body: Uint8Array, sha256: string, name = 'clip.mp4', headers: Record<string, string> = {}) =>
  fetch(`${server.base}/api/artifacts/${id}/files?name=${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'X-Test-User': cast.owner, 'X-Content-SHA256': sha256, ...headers },
    body,
  })
const object = async (hash: string) =>
  (await (await fetch(`${server.base}/fixtures/object/${hash}`)).json()) as {
    exists: boolean
    size?: number
    sha256?: string
    contentType?: string
  }
const rows = async (id: string) =>
  (await (await fetch(`${server.base}/fixtures/rows/${id}`)).json()) as { contentHash: string; sizeBytes: number }[]
const read = (id: string, ref: string, headers: Record<string, string> = {}, method = 'GET') =>
  fetch(`${server.base}/api/artifacts/${id}/attachments/${ref}`, {
    method,
    headers: { 'X-Test-User': cast.owner, ...headers },
  })

test('S2: 95 MiB streams into R2 (12 parts), the hash is checked, a row is added, and it reads back with ranges', async () => {
  const bytes = video(MAX, 95)
  const sha256 = hex(bytes)
  const res = await put(cast.doc, bytes, sha256)
  expect(res.status).toBe(201)
  const body = (await res.json()) as { id: string; mediaType: string; sizeBytes: number; name: string }
  expect(body).toEqual({ id: sha256.slice(0, 32), mediaType: 'video/mp4', sizeBytes: MAX, name: 'clip.mp4' })
  expect(await object(sha256)).toEqual({ exists: true, size: MAX, sha256, contentType: 'video/mp4' })
  expect((await rows(cast.doc)).filter((r) => r.contentHash === sha256)).toHaveLength(1)

  // 途中から読む（R2 の範囲の読み）。ETag は R2 の etag ではなく、中身のハッシュ。
  const ranged = await read(cast.doc, body.id, { Range: 'bytes=50000000-50000099' })
  expect(ranged.status).toBe(206)
  expect(ranged.headers.get('Content-Range')).toBe(`bytes 50000000-50000099/${MAX}`)
  expect(ranged.headers.get('ETag')).toBe(`"${sha256}"`)
  expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(bytes.slice(50000000, 50000100))
  const tail = await read(cast.doc, body.id, { Range: 'bytes=-16' })
  expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(MAX - 16))
  const head = await read(cast.doc, body.id, {}, 'HEAD')
  expect(head.status).toBe(200)
  expect(head.headers.get('Content-Length')).toBe(String(MAX))
  expect(head.headers.get('Accept-Ranges')).toBe('bytes')
  const outside = await read(cast.doc, body.id, { Range: `bytes=${MAX}-` })
  expect(outside.status).toBe(416)
  expect(outside.headers.get('Content-Range')).toBe(`bytes */${MAX}`)
}, 180_000)

test('F3: fake bytes sent under another file’s hash are thrown away (422); the stored content stays the same', async () => {
  const real = video(20 * MIB + 123, 7)
  const sha256 = hex(real)
  expect((await put(cast.doc, real, sha256)).status).toBe(201)
  const fake = real.slice()
  fake[fake.length - 100] ^= 0xff
  const res = await put(cast.second, fake, sha256)
  expect(res.status).toBe(422)
  expect(((await res.json()) as { error: string }).error).toBe('hash_mismatch')
  expect(await object(sha256)).toEqual({ exists: true, size: real.length, sha256, contentType: 'video/mp4' })
  expect(await rows(cast.second)).toHaveLength(0)
  // 鍵がもうあるときの本物の中身: 分けて上げずにハッシュだけ確かめて、行を足す（SPEC v02 の 6.1）。
  expect((await put(cast.second, real, sha256)).status).toBe(201)
  expect(await rows(cast.second)).toHaveLength(1)
  expect(await object(sha256)).toEqual({ exists: true, size: real.length, sha256, contentType: 'video/mp4' })
  // 鍵の無い所に偽の中身: 何も残らない。
  const lonely = video(9 * MIB, 8)
  const lie = hex(video(9 * MIB, 9))
  expect((await put(cast.second, lonely, lie)).status).toBe(422)
  expect((await object(lie)).exists).toBe(false)
}, 120_000)

test('the same file twice at the same time: both answers succeed, one row, one object', async () => {
  const bytes = video(17 * MIB, 11)
  const sha256 = hex(bytes)
  const [a, b] = await Promise.all([put(cast.second, bytes, sha256), put(cast.second, bytes, sha256)])
  expect([a.status, b.status].sort()).toEqual([200, 201])
  expect((await rows(cast.second)).filter((r) => r.contentHash === sha256)).toHaveLength(1)
  expect((await object(sha256)).sha256).toBe(sha256)
}, 120_000)

test('no Content-Length (a streamed body): 411; an HTML page named .pdf: 415 and no object', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]))
      controller.close()
    },
  })
  const chunked = await fetch(`${server.base}/api/artifacts/${cast.doc}/files?name=a.bin`, {
    method: 'PUT',
    headers: { 'X-Test-User': cast.owner, 'X-Content-SHA256': 'a'.repeat(64) },
    body: stream,
    duplex: 'half',
  })
  expect(chunked.status).toBe(411)
  const html = new TextEncoder().encode(`<!doctype html><script>alert(1)</script>${' '.repeat(5000)}`)
  const res = await put(cast.doc, html, hex(html), 'report.pdf')
  expect(res.status).toBe(415)
  expect((await object(hex(html))).exists).toBe(false)
})

test('a small PDF (one put after the check) reads back as a download, never inline', async () => {
  const bytes = new TextEncoder().encode(`%PDF-1.7\n${'x'.repeat(3000)}`)
  const res = await put(cast.doc, bytes, hex(bytes), '見積.pdf')
  expect(res.status).toBe(201)
  const { id } = (await res.json()) as { id: string }
  const got = await read(cast.doc, id)
  expect(got.headers.get('Content-Type')).toBe('application/octet-stream')
  expect(got.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''%E8%A6%8B%E7%A9%8D.pdf`)
  expect(got.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
  expect(got.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes)
})
