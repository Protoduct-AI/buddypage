// TD-6: MCP の `upload_file` と、券で上げる道 `PUT /mcp/upload`（SPEC_files_v02 の 6.4・7.1・7.2・9.2 の F6・F11、10章の TD-6 の行）。
// 本物の OAuth の層と入口（mcp-kit）、本物の部屋（文書）、本物の上げる芯（lib/file-upload.ts。作り物の R2）。
//
// 判定の行:
// - S1 の道具の分: 券の道で上げたファイルを doc_edit で置け、doc_read がブロックと `files` を返す。画像も券の道で上がり、
//   スライドのデッキにも置ける。
// - 券は、期限切れ・2回目・別の中身・権限を外した後・エージェントを切った後（鍵の取り消し、OAuth の許可の取り消し、
//   組織の設定）を、全部断る。公開共有中・書き込み止めも断る。
// - 答えに日本語が無い（SPEC_i18n の 8.7 の見張り）。
// - MCP の1通の上限は 8 MiB のまま（券の道は、それを通らない）。`upload_image` の動きは変えない（説明だけ）。
import { describe, expect, mock, test } from 'bun:test'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { apiKeys, artifacts, attachments, oauthGrants, shares, uploadTickets } from '../db/schema'
import { seedArtifact, seedCast, seedLinkShare } from '../db/seed'
import { D1_MAX_BOUND_PARAMETERS } from '../lib/d1'
import type { Sha256Sink } from '../lib/file-upload'
import {
  UPLOAD_TICKET_RE,
  UPLOAD_TICKET_SWEEP_BATCH,
  UPLOAD_TICKET_SWEEP_ROUNDS,
  UPLOAD_TICKET_TTL_MS,
  claimUploadTicket,
  findUploadTicket,
  sweepUploadTickets,
  uploadTicketSweepStatement,
} from '../lib/upload-tickets'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { captureConsole } from '../test/api-key-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import { MCP_REQUEST_MAX_BYTES } from './server'
import { DOC_FILES, IMAGES_SELF_HOST } from './tools/get-guide'
import { SHA256_FORMAT_HINT, UPLOAD_FILE_DESCRIPTION } from './tools/upload-file'
import { UPLOAD_IMAGE_DESCRIPTION } from './tools/upload-image'
import { createMcpUpload } from './upload'

const Room = await loadRoomClass(mock.module)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

/** 日本語の字（かな・カナ・漢字・全角の記号）。エージェントに返す文に、1つも無いこと（i18n 8.7）。 */
const JAPANESE = /[　-ヿ㐀-䶿一-鿿＀-￯]/

const enc = (s: string) => new TextEncoder().encode(s)
const hex = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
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

/** 頭（種類を決めるバイト）と、`size` まで埋めた中身。`tag` で中身（ハッシュ）を変える。 */
function make(head: Uint8Array | string, size: number, tag = 1): Uint8Array {
  const h = typeof head === 'string' ? enc(head) : head
  const out = new Uint8Array(size)
  out.set(h.subarray(0, Math.min(h.length, size)))
  for (let i = h.length; i < size; i++) out[i] = (i * 31 + tag) & 0xff
  return out
}
const pdf = (size = 2048, tag = 1) => make('%PDF-1.7\n', size, tag)
const mp4 = (size = 4096, tag = 1) =>
  make(new Uint8Array([0, 0, 0, 0x18, ...enc('ftypisom'), 0, 0, 2, 0, ...enc('isomiso2')]), size, tag)
const png = (size = 256, tag = 1) => make(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), size, tag)

async function setup() {
  const w = await makeMcpWorld(mock.module, { upload: createMcpUpload({ hasher: bunHasher, sleep: async () => {} }) })
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    RL_WRITE: { limit: async () => ({ success: true }) },
  })
  const owner = await w.key(cast.owner)
  const rows = (id = cast.doc) =>
    w.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.artifactId, id), isNull(attachments.versionNo)))
  /** 券の道で本文を送る（`curl -T` と同じ: PUT、長さつき）。 */
  const put = (bearer: string | null, body: Uint8Array | null, headers: Record<string, string> = {}, method = 'PUT') =>
    w.worker.fetch(
      new Request(`${ORIGIN}/mcp/upload`, {
        method,
        headers: {
          Host: new URL(ORIGIN).host,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...(body ? { 'Content-Length': String(body.byteLength) } : {}),
          ...headers,
        },
        ...(body ? { body } : {}),
      }) as never,
      w.world.env,
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
    )
  /** 券を取る。 */
  const ticket = async (bearer: string, artifact: string, bytes: Uint8Array, name = 'report.pdf') => {
    const r = await w.callTool(bearer, 'upload_file', {
      artifact,
      name,
      sha256: hex(bytes),
      size_bytes: bytes.byteLength,
    })
    if (r.error) throw new Error(`no ticket: ${JSON.stringify(r.error)}`)
    const data = r.data as Loose
    return { data, token: String(data.upload.headers.Authorization).replace(/^Bearer /, '') }
  }
  return { w, cast, owner, r2, rows, put, ticket }
}

/** 答えの全部の文に、日本語が無いこと。 */
const noJapanese = (label: string, value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  expect([label, JAPANESE.test(text) ? text.match(JAPANESE)?.[0] : null]).toEqual([label, null])
}

describe('upload_file: the ticket path (PUT /mcp/upload)', () => {
  test('a PDF goes up with a ticket; doc_edit places it as a file block; doc_read shows it and lists it in "files"', async () => {
    const s = await setup()
    const bytes = pdf(5000)
    const { data, token } = await s.ticket(s.owner, s.cast.doc, bytes, 'Q3 [final].pdf')
    expect(token).toMatch(UPLOAD_TICKET_RE)
    expect(data.upload).toMatchObject({
      method: 'PUT',
      url: `${ORIGIN}/mcp/upload`,
      headers: { Authorization: `Bearer ${token}`, 'Content-Length': '5000' },
    })
    expect(data.upload.curl).toBe(`curl -fsS -T "FILE" -H "Authorization: Bearer ${token}" ${ORIGIN}/mcp/upload`)
    expect(Date.parse(data.upload.expires_at) - Date.now()).toBeGreaterThan(UPLOAD_TICKET_TTL_MS - 60_000)
    expect(Date.parse(data.upload.expires_at) - Date.now()).toBeLessThanOrEqual(UPLOAD_TICKET_TTL_MS)
    // 券は URL に入れない。D1 にはハッシュだけ。
    expect(data.upload.url).not.toContain(token)
    const stored = await s.w.db.select().from(uploadTickets)
    expect(stored).toHaveLength(1)
    expect(JSON.stringify(stored)).not.toContain(token)
    // 券を出しただけでは、何も置かない。
    expect(await s.rows()).toHaveLength(0)

    const res = await s.put(token, bytes)
    expect(res.status).toBe(201)
    // ブラウザーからは使えない（CORS の答えを付けない）。
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const body = (await res.json()) as Loose
    expect(body).toMatchObject({
      mediaType: 'application/pdf',
      sizeBytes: 5000,
      name: 'Q3 [final].pdf',
      sha256: hex(bytes),
    })
    expect(body.id).toBe(hex(bytes).slice(0, 32))
    expect(body.markdown).toBe(`[Q3 &#91;final&#93;.pdf](attachment:${body.id})`)
    expect(await s.rows()).toHaveLength(1)
    expect(s.r2.store.size).toBe(1)

    const before = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    const edit = await s.w.callTool(s.owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: before.version,
      ops: [{ op: 'insert_after', after: null, markdown: body.markdown }],
      stream: false,
    })
    expect(edit.error).toBeNull()
    expect((edit.data as Loose).markdown_losses).toBeUndefined()
    const after = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    expect(after.markdown).toContain(body.markdown)
    expect(after.blocks.some((b: Loose) => b.type === 'file')).toBe(true)
    expect(after.files).toEqual([
      { id: body.id, name: 'Q3 [final].pdf', mediaType: 'application/pdf', sizeBytes: 5000 },
    ])
  })

  test('a video over the 8 MiB MCP message limit goes up in parts through the ticket; /mcp itself keeps 8 MiB', async () => {
    const s = await setup()
    expect(MCP_REQUEST_MAX_BYTES).toBe(8 * 1024 * 1024)
    const bytes = mp4(MCP_REQUEST_MAX_BYTES + 3 * 1024 * 1024, 7)
    const { token } = await s.ticket(s.owner, s.cast.doc, bytes, 'demo.mp4')
    const res = await s.put(token, bytes)
    expect(res.status).toBe(201)
    const body = (await res.json()) as Loose
    expect(body).toMatchObject({ mediaType: 'video/mp4', sizeBytes: bytes.byteLength, name: 'demo.mp4' })
    expect(body.markdown).toBe(`[demo.mp4](attachment:${body.id})`)
    expect(s.r2.multipart().completed).toBe(1)
    expect(hex(s.r2.store.values().next().value?.body as Uint8Array)).toBe(hex(bytes))
  })

  test('an image goes up with a ticket (10 MiB rule) and answers image Markdown; a slide deck takes it, not a PDF', async () => {
    const s = await setup()
    const deck = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'slides' })
    // 画像の道具（5 MiB）より大きい画像。
    const big = png(6 * 1024 * 1024, 3)
    const { token } = await s.ticket(s.owner, deck, big, 'chart.png')
    const res = await s.put(token, big)
    expect(res.status).toBe(201)
    const body = (await res.json()) as Loose
    expect(body).toMatchObject({ mediaType: 'image/png', sizeBytes: big.byteLength })
    // 画像の名前は答えに出さない（画像の決まり）。Markdown の代替の文字には入る（エージェントが付けた名前）。
    expect(body.name).toBeUndefined()
    expect(body.markdown).toBe(`![chart.png](attachment:${body.id})`)
    expect(await s.rows(deck)).toHaveLength(1)
    const placed = await s.w.callTool(s.owner, 'slides_edit', {
      id: deck,
      base_version: 0,
      ops: [{ op: 'add_slide', layout: 'image_left', slots: { title: 'T', image: body.markdown } }],
    })
    expect(placed.error).toBeNull()
    // デッキに画像のほか（PDF）は置けない: 券は出る（種類は中身で決まる）が、本文を読んだところで断る。
    const doc = pdf(3000, 4)
    const second = await s.ticket(s.owner, deck, doc)
    const refused = await s.put(second.token, doc)
    expect(refused.status).toBe(422)
    expect(await refused.json()).toMatchObject({ error: 'not_a_document' })
    // デッキへの申告は、画像の上限（10 MiB）を越えると券を出さない。
    const huge = await s.w.callTool(s.owner, 'upload_file', {
      artifact: deck,
      name: 'x.png',
      sha256: 'a'.repeat(64),
      size_bytes: 10 * 1024 * 1024 + 1,
    })
    expect(huge.error).toMatchObject({ error: 'file_too_large', status: 413 })
    // 文書への 10 MiB を越える画像は、券は出る（動画かもしれない）が、中身が画像なので断る（画像の上限）。
    const tooBigImage = png(10 * 1024 * 1024 + 1, 5)
    const t3 = await s.ticket(s.owner, s.cast.doc, tooBigImage, 'huge.png')
    const r3 = await s.put(t3.token, tooBigImage)
    expect(r3.status).toBe(413)
    expect(await s.rows()).toHaveLength(0)
  })

  test('the same bytes already in this document: no ticket, the row comes back; another document still needs the bytes (F4)', async () => {
    const s = await setup()
    const bytes = pdf(1500, 9)
    const first = await s.ticket(s.owner, s.cast.doc, bytes, 'a.pdf')
    expect((await s.put(first.token, bytes)).status).toBe(201)
    const again = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'b.pdf',
      sha256: hex(bytes),
      size_bytes: bytes.byteLength,
    })
    expect(again.error).toBeNull()
    expect(again.data).toMatchObject({ already_uploaded: true, name: 'a.pdf', mediaType: 'application/pdf' })
    expect((again.data as Loose).upload).toBeUndefined()
    const other = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner })
    const elsewhere = await s.ticket(s.owner, other, bytes, 'c.pdf')
    expect(elsewhere.data.upload).toBeDefined()
  })
})

describe('a ticket refuses', () => {
  test('after it expired, the second use, different bytes and a different size; nothing is added', async () => {
    const s = await setup()
    const bytes = pdf(4000, 11)
    // 期限切れ（30 分を過ぎた）。
    const old = await s.ticket(s.owner, s.cast.doc, bytes)
    await s.w.db
      .update(uploadTickets)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(uploadTickets.contentHash, hex(bytes)))
    const expired = await s.put(old.token, bytes)
    expect(expired.status).toBe(410)
    expect(await expired.json()).toMatchObject({ error: 'ticket_expired' })
    expect(await s.rows()).toHaveLength(0)

    // 別の中身（同じ大きさ）: 読んで確かめて 422。何も残さない。券は使ったことになる。
    const other = pdf(4000, 12)
    const wrong = await s.ticket(s.owner, s.cast.doc, bytes)
    const mismatch = await s.put(wrong.token, other)
    expect(mismatch.status).toBe(422)
    expect(await mismatch.json()).toMatchObject({ error: 'hash_mismatch' })
    expect(await s.rows()).toHaveLength(0)
    expect(s.r2.store.size).toBe(0)
    expect((await s.put(wrong.token, bytes)).status).toBe(410)

    // 大きさが違う: 読む前に 422（券はまだ使っていない）。
    const sized = await s.ticket(s.owner, s.cast.doc, bytes)
    const short = await s.put(sized.token, bytes.subarray(0, 3999))
    expect(short.status).toBe(422)
    expect(await short.json()).toMatchObject({ error: 'size_mismatch' })

    // 正しい中身は1回だけ。2回目は 410。
    const ok = await s.put(sized.token, bytes)
    expect(ok.status).toBe(201)
    const twice = await s.put(sized.token, bytes)
    expect(twice.status).toBe(410)
    expect(await twice.json()).toMatchObject({ error: 'ticket_used' })
    expect(await s.rows()).toHaveLength(1)
  })

  test('two uploads with one ticket at the same time: only one gets through', async () => {
    const s = await setup()
    const bytes = pdf(3000, 13)
    const { token } = await s.ticket(s.owner, s.cast.doc, bytes)
    // 2つの要求を、使ったかの前の確かめ（410）の後、券を使う直前（頻度の制限）で待たせ、そろってから同時に放す。
    // こうしないと、2つ目は前の確かめで 410 になり、券を使う文の条件（used_at IS NULL）を確かめない。
    let arrived = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    s.w.setEnv({
      RL_UPLOAD: {
        async limit() {
          arrived++
          if (arrived === 2) release()
          await gate
          return { success: true }
        },
      },
    })
    const [a, b] = await Promise.all([s.put(token, bytes), s.put(token, bytes)])
    expect(arrived).toBe(2)
    expect([a.status, b.status].sort()).toEqual([201, 410])
    expect(await s.rows()).toHaveLength(1)
  })

  test('claiming a ticket is one statement that succeeds once (the guard itself)', async () => {
    const s = await setup()
    const bytes = pdf(3000, 15)
    const { token } = await s.ticket(s.owner, s.cast.doc, bytes)
    const found = await findUploadTicket(s.w.db, token)
    if (!found) throw new Error('ticket not found')
    const now = found.expiresAt - 1000
    const both = await Promise.all([claimUploadTicket(s.w.db, found.id, now), claimUploadTicket(s.w.db, found.id, now)])
    expect(both.sort()).toEqual([false, true])
    expect(await claimUploadTicket(s.w.db, found.id, now)).toBe(false)
  })

  test('after the permission was removed, after the key or the OAuth grant was revoked, after the organization turned agents off', async () => {
    const s = await setup()
    const bytes = pdf(2500, 14)

    // 編集の人の共有を外した。
    const editor = await s.w.key(s.cast.editor)
    const t1 = await s.ticket(editor, s.cast.doc, bytes)
    await s.w.db.delete(shares).where(and(eq(shares.artifactId, s.cast.doc), eq(shares.subjectId, s.cast.editor)))
    const r1 = await s.put(t1.token, bytes)
    expect(r1.status).toBe(404)
    expect(await r1.json()).toMatchObject({ error: 'not_found' })

    // API キーを取り消した（エージェントを切った）。
    const t2 = await s.ticket(s.owner, s.cast.doc, bytes)
    await s.w.db
      .update(apiKeys)
      .set({ revokedAt: Date.now() - 1 })
      .where(eq(apiKeys.userId, s.cast.owner))
    const r2 = await s.put(t2.token, bytes)
    expect(r2.status).toBe(401)

    // OAuth の許可を取り消した。
    const agent = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })
    const t3 = await s.ticket(agent.access_token, s.cast.doc, bytes)
    await s.w.db
      .update(oauthGrants)
      .set({ revokedAt: Date.now() - 1 })
      .where(eq(oauthGrants.userId, s.cast.owner))
    const r3 = await s.put(t3.token, bytes)
    expect(r3.status).toBe(401)

    // 組織の管理者がエージェントを切った。
    const agent2 = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })
    const t4 = await s.ticket(agent2.access_token, s.cast.doc, bytes)
    await s.w.db.run(sql`UPDATE "orgs" SET "agents_enabled" = 0 WHERE "id" = ${s.cast.orgId}`)
    const r4 = await s.put(t4.token, bytes)
    expect(r4.status).toBe(403)
    expect(await r4.json()).toMatchObject({ error: 'agents_disabled' })
    await s.w.db.run(sql`UPDATE "orgs" SET "agents_enabled" = 1 WHERE "id" = ${s.cast.orgId}`)

    // 券を出した後に、文書をごみ箱に入れた。
    const agent3 = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })
    const t5 = await s.ticket(agent3.access_token, s.cast.doc, bytes)
    await s.w.db
      .update(artifacts)
      .set({ deletedAt: Date.now() - 1, deletedBy: s.cast.owner })
      .where(eq(artifacts.id, s.cast.doc))
    const r5 = await s.put(t5.token, bytes)
    expect(r5.status).toBe(404)
    expect(await r5.json()).toMatchObject({ error: 'not_found' })

    expect(await s.rows()).toHaveLength(0)
    expect(s.r2.store.size).toBe(0)

    // 断った券には使った印が付かない: ごみ箱から戻せば、期限内ならそのまま使える。
    await s.w.db.update(artifacts).set({ deletedAt: null, deletedBy: null }).where(eq(artifacts.id, s.cast.doc))
    expect((await s.put(t5.token, bytes)).status).toBe(201)
    expect(await s.rows()).toHaveLength(1)
  })

  test('when the document became publicly shared, during the write freeze, and a ticket of an OAuth agent works', async () => {
    const s = await setup()
    const bytes = pdf(2200, 15)
    const agent = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })
    const t1 = await s.ticket(agent.access_token, s.cast.doc, bytes)
    s.w.setEnv({ WRITE_FREEZE: '1' })
    const frozen = await s.put(t1.token, bytes)
    expect(frozen.status).toBe(503)
    expect(await frozen.json()).toMatchObject({ error: 'maintenance' })
    s.w.setEnv({ WRITE_FREEZE: undefined })
    // 止めの間は印を付けていない: 後で使える。
    expect((await s.put(t1.token, bytes)).status).toBe(201)

    const other = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner })
    const t2 = await s.ticket(s.owner, other, bytes)
    await seedLinkShare(s.w.db, { artifactId: other, createdBy: s.cast.owner })
    const shared = await s.put(t2.token, bytes)
    expect(shared.status).toBe(403)
    expect(await shared.json()).toMatchObject({ error: 'publicly_shared' })
    expect(await s.rows(other)).toHaveLength(0)
    // 公開共有中は、券も出さない。
    const refused = await s.w.callTool(s.owner, 'upload_file', {
      artifact: other,
      name: 'x.pdf',
      sha256: hex(bytes),
      size_bytes: bytes.byteLength,
    })
    expect(refused.error).toMatchObject({ error: 'publicly_shared', status: 403 })
  })

  test('without a ticket, with an unknown or malformed one, in the URL, without a length, or with another method', async () => {
    const s = await setup()
    const bytes = pdf(1000, 16)
    const { token } = await s.ticket(s.owner, s.cast.doc, bytes)
    for (const bearer of [null, 'bpu_unknown', `bpu_${'A'.repeat(43)}`, s.owner, `${token}x`]) {
      const res = await s.put(bearer, bytes)
      expect([String(bearer).slice(0, 8), res.status]).toEqual([String(bearer).slice(0, 8), 401])
    }
    // 券を URL に入れても使えない（記録に残るため、ヘッダーだけ）。
    const inUrl = await s.w.worker.fetch(
      new Request(`${ORIGIN}/mcp/upload?ticket=${token}`, {
        method: 'PUT',
        headers: { Host: new URL(ORIGIN).host, 'Content-Length': String(bytes.byteLength) },
        body: bytes,
      }) as never,
      s.w.world.env,
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
    )
    expect(inUrl.status).toBe(401)
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      const res = await s.put(token, method === 'GET' || method === 'OPTIONS' ? null : bytes, {}, method)
      expect([method, res.status, res.headers.get('Access-Control-Allow-Origin')]).toEqual([method, 405, null])
    }
    // 長さの無い本文（流れ）は 411。
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes)
        c.close()
      },
    })
    const noLength = await s.w.worker.fetch(
      new Request(`${ORIGIN}/mcp/upload`, {
        method: 'PUT',
        headers: { Host: new URL(ORIGIN).host, Authorization: `Bearer ${token}` },
        body: stream,
        // biome-ignore lint/suspicious/noExplicitAny: Bun の Request は duplex を受ける
        ...({ duplex: 'half' } as any),
      }) as never,
      s.w.world.env,
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
    )
    expect(noLength.status).toBe(411)
    // ここまでで、券は使っていない。
    expect((await s.put(token, bytes)).status).toBe(201)
  })

  test('the ticket, the name and the hash are not written to the log', async () => {
    const s = await setup()
    const bytes = pdf(1800, 17)
    const logs = captureConsole()
    try {
      const { token } = await s.ticket(s.owner, s.cast.doc, bytes, 'secret-plan.pdf')
      await s.put(token, pdf(1800, 18))
      await s.put(token, bytes)
      const t2 = await s.ticket(s.owner, s.cast.doc, pdf(1900, 19), 'secret-plan.pdf')
      await s.put(t2.token, pdf(1900, 19))
      const text = logs.text()
      for (const secret of [token, t2.token, 'secret-plan', hex(bytes)]) expect(text).not.toContain(secret)
    } finally {
      logs.restore()
    }
  })
})

describe('upload_file: "data" and what it refuses', () => {
  test('a small PDF in "data" goes up at once; HTML, SVG, programs and a refused name ending are refused', async () => {
    const s = await setup()
    const bytes = pdf(900, 21)
    const up = await s.w.callTool(s.owner, 'upload_file', { artifact: s.cast.doc, name: 'memo.pdf', data: b64(bytes) })
    expect(up.error).toBeNull()
    expect(up.data).toMatchObject({
      artifact: s.cast.doc,
      id: hex(bytes).slice(0, 32),
      mediaType: 'application/pdf',
      sizeBytes: 900,
      name: 'memo.pdf',
      sha256: hex(bytes),
      markdown: `[memo.pdf](attachment:${hex(bytes).slice(0, 32)})`,
    })
    for (const [name, content] of [
      ['page.pdf', enc('<!doctype html><script>alert(1)</script>')],
      ['pic.pdf', enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['tool.zip', new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])],
      ['run.exe', pdf(100, 22)],
    ] as const) {
      const r = await s.w.callTool(s.owner, 'upload_file', { artifact: s.cast.doc, name, data: b64(content) })
      expect([name, r.error?.error, r.error?.status]).toEqual([name, 'unsupported_media_type', 415])
      // 券の道でも同じ（名前で断るものは、券を出す前に断る）。
      if (name === 'run.exe') {
        const t = await s.w.callTool(s.owner, 'upload_file', {
          artifact: s.cast.doc,
          name,
          sha256: hex(content),
          size_bytes: content.byteLength,
        })
        expect(t.error).toMatchObject({ error: 'unsupported_media_type', status: 415 })
      }
    }
    expect(await s.rows()).toHaveLength(1)
  })

  test('the arguments: one way only; "data" up to 5 MiB; a bad hash; boards; who may upload', async () => {
    const s = await setup()
    const bytes = pdf(700, 23)
    const both = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'a.pdf',
      data: b64(bytes),
      sha256: hex(bytes),
      size_bytes: 700,
    })
    expect(both.error).toMatchObject({ error: 'invalid_arguments', status: 422 })
    const half = await s.w.callTool(s.owner, 'upload_file', { artifact: s.cast.doc, name: 'a.pdf', sha256: hex(bytes) })
    expect(half.error).toMatchObject({ error: 'invalid_arguments' })
    const neither = await s.w.callTool(s.owner, 'upload_file', { artifact: s.cast.doc, name: 'a.pdf' })
    expect(neither.error).toMatchObject({ error: 'invalid_arguments' })
    const over = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'big.pdf',
      data: b64(pdf(5 * 1024 * 1024 + 1, 24)),
    })
    expect(over.error).toMatchObject({ error: 'file_too_large_for_data', status: 413 })
    const badHash = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'a.pdf',
      sha256: 'not-a-hash',
      size_bytes: 700,
    })
    // 形の誤り（64 字の 16 進でない）は、入口の型が断る（券を出さない）。断りの文に、作り方の手がかりがある。
    expect(badHash.isError).toBe(true)
    expect(badHash.text).toContain('Input validation error')
    expect(badHash.text).toContain('sha256')
    expect(badHash.text).toContain(SHA256_FORMAT_HINT)
    expect(badHash.text).toContain('shasum -a 256 FILE')
    // 前後に空白のある 64 字も断る（そのままの 64 字だけを受ける）。
    const padded = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'a.pdf',
      sha256: ` ${hex(bytes)}\n`,
      size_bytes: 700,
    })
    expect(padded.isError).toBe(true)
    expect(padded.text).toContain('Input validation error')
    expect(await s.w.db.select().from(uploadTickets)).toHaveLength(0)
    // 大文字の 16 進は受けて、小文字にして券と答えに使う。
    const upper = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'a.pdf',
      sha256: hex(bytes).toUpperCase(),
      size_bytes: 700,
    })
    expect(upper.isError).toBeFalsy()
    expect((upper.data as Loose).sha256).toBe(hex(bytes))
    const issued = await s.w.db.select().from(uploadTickets)
    expect(issued.map((r) => r.contentHash)).toEqual([hex(bytes)])
    await s.w.db.delete(uploadTickets)
    const tooBig = await s.w.callTool(s.owner, 'upload_file', {
      artifact: s.cast.doc,
      name: 'a.mp4',
      sha256: 'b'.repeat(64),
      size_bytes: 95 * 1024 * 1024 + 1,
    })
    expect(tooBig.error).toMatchObject({ error: 'file_too_large', status: 413 })
    const board = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'board' })
    const onBoard = await s.w.callTool(s.owner, 'upload_file', { artifact: board, name: 'a.pdf', data: b64(bytes) })
    expect(onBoard.error).toMatchObject({ error: 'not_a_document', status: 422 })
    const cases: [string, string, string][] = [
      ['viewer', await s.w.key(s.cast.viewer), 'role_insufficient'],
      ['read only key', await s.w.key(s.cast.owner, ['artifacts:read']), 'scope_missing'],
      ['member without share', await s.w.key(s.cast.member), 'not_found'],
    ]
    for (const [label, bearer, want] of cases) {
      const r = await s.w.callTool(bearer, 'upload_file', { artifact: s.cast.doc, name: 'a.pdf', data: b64(bytes) })
      expect(`${label}: ${r.error?.error ?? 'ok'}`).toBe(`${label}: ${want}`)
    }
    expect(await s.w.db.select().from(uploadTickets)).toHaveLength(0)
    expect(await s.rows()).toHaveLength(0)
  })

  test('an attachment: line with an ID the document does not have is kept as a file block that shows nothing (as for images)', async () => {
    const s = await setup()
    const before = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    const missing = 'f'.repeat(32)
    const edit = await s.w.callTool(s.owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: before.version,
      ops: [
        {
          op: 'insert_after',
          after: null,
          markdown: `[nothing.pdf](attachment:${missing})\n\n![x](attachment:${missing})`,
        },
      ],
      stream: false,
    })
    expect(edit.error).toBeNull()
    const after = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    expect(after.markdown).toContain(`[nothing.pdf](attachment:${missing})`)
    expect(after.markdown).toContain(`![x](attachment:${missing})`)
    expect(after.files).toEqual([{ id: missing, name: 'nothing.pdf', missing: true }])
  })
})

describe('texts for agents', () => {
  test('the tool is listed as writing; descriptions and the guide name the ticket path and contain no Japanese (i18n 8.7)', async () => {
    const s = await setup()
    const listed = await s.w.listTools(s.owner)
    const tool = listed.tools.find((t) => t.name === 'upload_file')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(tool?.description).toBe(UPLOAD_FILE_DESCRIPTION)
    for (const words of ['95 MiB', '5 MiB', 'sha256', 'size_bytes', 'curl', 'once', '30 minutes', 'HTML', 'SVG']) {
      expect(UPLOAD_FILE_DESCRIPTION).toContain(words)
    }
    expect(UPLOAD_FILE_DESCRIPTION).toContain('[name](attachment:ID)')
    // upload_image の説明は、大きな画像を券の道へ案内する（決まりは変えない）。
    expect(UPLOAD_IMAGE_DESCRIPTION).toContain('upload_file ticket path')
    expect(UPLOAD_IMAGE_DESCRIPTION).toContain('5 MiB per image here')
    expect(IMAGES_SELF_HOST).toContain('upload_file ticket path')
    const guide = await s.w.callTool(s.owner, 'get_guide', { kind: 'doc' })
    const text = JSON.stringify(guide.data)
    expect(text).toContain(JSON.stringify(DOC_FILES).slice(1, -1))
    expect(text).toContain('upload_file')
    for (const t of listed.tools) {
      noJapanese(`${t.name} description`, t.description)
      noJapanese(`${t.name} schema`, t.inputSchema)
    }
    // 文書の手引き（ファイルの節を含む）。シートの手引きの「令和」の例は前からある（TI-7 の見張りが扱う）ので、ここでは見ない。
    noJapanese('get_guide doc', guide.text)
  })

  test('answers and refusals of upload_file and PUT /mcp/upload contain no Japanese (i18n 8.7)', async () => {
    const s = await setup()
    const bytes = pdf(1200, 31)
    const answers: [string, unknown][] = []
    const call = async (label: string, args: Record<string, unknown>) => {
      const r = await s.w.callTool(s.owner, 'upload_file', { artifact: s.cast.doc, name: 'a.pdf', ...args })
      answers.push([label, r.text])
      return r
    }
    await call('data', { data: b64(bytes) })
    await call('data again', { data: b64(bytes) })
    await call('html', { data: b64(enc('<html></html>')) })
    await call('both', { data: b64(bytes), sha256: hex(bytes), size_bytes: 1 })
    await call('bad base64', { data: '@@@@' })
    await call('bad hash', { sha256: 'x', size_bytes: 3 })
    await call('too large', { sha256: 'c'.repeat(64), size_bytes: 200 * 1024 * 1024 })
    const fresh = pdf(1300, 32)
    const t = await call('ticket', { sha256: hex(fresh), size_bytes: fresh.byteLength })
    const token = String((t.data as Loose).upload.headers.Authorization).replace(/^Bearer /, '')
    const responses: [string, Response][] = [
      ['no ticket', await s.put(null, fresh)],
      ['wrong size', await s.put(token, fresh.subarray(1))],
      ['wrong bytes', await s.put(token, pdf(1300, 33))],
      ['used', await s.put(token, fresh)],
      ['method', await s.put(token, null, {}, 'GET')],
    ]
    for (const [label, res] of responses) answers.push([label, await res.text()])
    for (const [label, text] of answers) noJapanese(label, text)
  })
})

describe('the hourly sweep', () => {
  test('removes expired tickets (used or not) and keeps live ones; the cron job is registered', async () => {
    const s = await setup()
    const a = pdf(1000, 41)
    const b = pdf(1000, 42)
    await s.ticket(s.owner, s.cast.doc, a)
    await s.ticket(s.owner, s.cast.doc, b)
    await s.w.db
      .update(uploadTickets)
      .set({ expiresAt: Date.now() - 1, usedAt: Date.now() - 2 })
      .where(eq(uploadTickets.contentHash, hex(a)))
    expect(await sweepUploadTickets(s.w.db, Date.now())).toBe(1)
    const left = await s.w.db.select().from(uploadTickets)
    expect(left.map((r) => r.contentHash)).toEqual([hex(b)])
    const { JOBS, CRON } = await import('../cron')
    expect(JOBS.find((j) => j.name === 'upload-tickets-sweep')?.schedule).toBe(CRON.hourly)
  })

  for (const extra of [0, 1, UPLOAD_TICKET_SWEEP_BATCH - 1, UPLOAD_TICKET_SWEEP_BATCH, UPLOAD_TICKET_SWEEP_BATCH * 2 + 7]) {
    test(`deletes ${extra} expired tickets with one statement per batch (bound parameters stay under the D1 limit)`, async () => {
      const s = await setup()
      const a = pdf(1000, 43)
      await s.ticket(s.owner, s.cast.doc, a)
      const [template] = await s.w.db.select().from(uploadTickets)
      for (let i = 0; i < extra; i++) {
        await s.w.db.insert(uploadTickets).values({
          ...template,
          id: `ticket-${i}`,
          tokenHash: hex(enc(`token ${i}`)),
          expiresAt: Date.now() - 1,
        })
      }
      // 1文は、ID の一覧を束ねない（束ねる値は時刻と LIMIT の2つ）。束ねる値の数は D1 の上限の内。
      const stmt = uploadTicketSweepStatement(s.w.db, Date.now()).toSQL()
      expect(stmt.sql).toMatch(/^delete from "upload_tickets" where "upload_tickets"\."id" in \(select /)
      expect(stmt.params).toHaveLength(2)
      expect(UPLOAD_TICKET_SWEEP_BATCH + 1).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMETERS)
      // DELETE の数を数える（1回の DELETE が1文）。消えた数が 1 束に満たない回で止まる。
      let deletes = 0
      const counted = new Proxy(s.w.db, {
        get(target, prop) {
          const value = Reflect.get(target, prop)
          if (prop === 'delete') {
            return (...args: Parameters<typeof target.delete>) => {
              deletes++
              return target.delete(...args)
            }
          }
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      expect(await sweepUploadTickets(counted, Date.now())).toBe(extra)
      expect(deletes).toBe(Math.floor(extra / UPLOAD_TICKET_SWEEP_BATCH) + 1)
      expect(deletes).toBeLessThanOrEqual(UPLOAD_TICKET_SWEEP_ROUNDS)
      expect(await s.w.db.select().from(uploadTickets)).toHaveLength(1)
    })
  }

  test('one run stops after UPLOAD_TICKET_SWEEP_ROUNDS statements; the next run takes the rest', async () => {
    const s = await setup()
    await s.ticket(s.owner, s.cast.doc, pdf(1000, 44))
    const [template] = await s.w.db.select().from(uploadTickets)
    const count = UPLOAD_TICKET_SWEEP_BATCH * UPLOAD_TICKET_SWEEP_ROUNDS + 5
    await s.w.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
      INSERT INTO "upload_tickets" ("id", "token_hash", "artifact_id", "actor_via", "actor_user_id",
        "actor_credential_id", "requested_by", "client_id", "content_hash", "size_bytes", "file_name", "expires_at",
        "created_at")
      SELECT 'bulk-' || i, printf('%064x', i), ${template?.artifactId}, ${template?.actorVia}, ${template?.actorUserId},
        ${template?.actorCredentialId}, ${template?.requestedBy}, ${template?.clientId}, ${template?.contentHash},
        ${template?.sizeBytes}, ${template?.fileName}, ${Date.now() - 1}, ${Date.now() - 2} FROM n`)
    expect(await sweepUploadTickets(s.w.db, Date.now())).toBe(UPLOAD_TICKET_SWEEP_BATCH * UPLOAD_TICKET_SWEEP_ROUNDS)
    expect(await sweepUploadTickets(s.w.db, Date.now())).toBe(5)
    expect(await s.w.db.select().from(uploadTickets)).toHaveLength(1)
  })
})
