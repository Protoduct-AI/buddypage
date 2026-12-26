// 文書の添付（画像）の経路（routes/attachments.ts。T2a-7）のテスト。
// 経路 → D1（bun:sqlite）と R2（偽物）。版の写しと複製と公開リンクは、偽の実行環境に載せた本物の部屋（エディターの形）を
// 通して動かす。「誰か」は、ログインの門を通った後の値として入れる（ほかの経路のテストと同じ形）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { assignIds, docModel, listTabs, parseMarkdown, tabBody } from '@app/editor'
import { type ApiKeyScope, DOC_RULES, DOC_EDITOR_RULES } from '@app/shared'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import * as Y from 'yjs'
import { onError } from '../db/client'
import { artifacts, attachments, auditLog } from '../db/schema'
import { seedApiKey, seedArtifact, seedAttachment, seedCast, seedLinkShare, seedVersion } from '../db/seed'
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_DOC, attachmentIdOf, attachmentRefsIn } from '../lib/attachments'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { contentKey, PURGE_CLAIMED, sha256HexOfBytes } from '../lib/storage'
import { PUBLIC_ATTACHMENT_CSP, securityHeaders } from '../middleware/security-headers'
import { writeFreeze } from '../middleware/write-freeze'
import { readDocContent } from '../doc/read/tabs'
import type { RoomTuning } from '../room/room'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createArtifactRoutes } from './artifacts'
import { CLEANUP_MAX, createAttachmentRoutes } from './attachments'
import { createPublicRoutes } from './public'
import { createVersionRoutes } from './versions'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
const EDITOR = DOC_RULES.editor
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

/** PNG の頭（8バイト）と、中身を見分けるための字。画像として描ける必要はない（経路は頭だけを見る）。 */
const png = (tag: string) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(tag)])
const SVG_WITH_SCRIPT = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script><rect width="9" height="9"/></svg>',
)

async function fixture() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const tuning: Partial<RoomTuning> = { docRulesTarget: EDITOR }
  const rooms = new Map<string, RoomHarness>()
  const roomFor = (id: string) => {
    let harness = rooms.get(id)
    if (!harness) {
      harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
      harness.control.now = NOW
      rooms.set(id, harness)
      const made = harness
      cleanups.push(() => {
        for (const client of made.clients) {
          client.awareness.destroy()
          client.doc.destroy()
        }
      })
    }
    return harness
  }
  /** R2 に置くときに、割り込みを起こす（判定の後、行を足す前）。 */
  const hooks: {
    beforePut: (() => Promise<void>) | null
    /** R2 から消す直前（T2b-5 の行き違い）。 */
    beforeDelete: ((keys: string[]) => Promise<void>) | null
    /** R2 にまだあるかを確かめる直前（T2b-5 の行き違い）。 */
    beforeHead: (() => Promise<void>) | null
    /** 部屋への要求の直前（T2b-5 の行き違い）。何回目かを渡す。 */
    beforeRoom: ((n: number, request: Request) => Promise<void>) | null
    /** 部屋の答えの後（T2b-5 の行き違い）。 */
    afterRoom: ((n: number) => Promise<void>) | null
  } = { beforePut: null, beforeDelete: null, beforeHead: null, beforeRoom: null, afterRoom: null }
  let roomCalls = 0
  const bucket = {
    put: async (...args: Parameters<typeof r2.put>) => {
      if (hooks.beforePut) await hooks.beforePut()
      return r2.put(...args)
    },
    head: async (key: string) => {
      if (hooks.beforeHead) await hooks.beforeHead()
      return r2.head(key)
    },
    get: (key: string) => r2.get(key),
    delete: async (keys: string | string[]) => {
      if (hooks.beforeDelete) await hooks.beforeDelete(Array.isArray(keys) ? keys : [keys])
      return r2.delete(keys)
    },
  }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    FILES: r2,
    RL_WRITE: { limit: async () => ({ success: true }) },
    RL_PUBLIC: { limit: async () => ({ success: true }) },
    ROOM: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        async fetch(request: Request) {
          const call = ++roomCalls
          if (hooks.beforeRoom) await hooks.beforeRoom(call, request)
          const harness = roomFor(name)
          const res = await harness.room.fetch(request)
          await harness.settle()
          if (hooks.afterRoom) await hooks.afterRoom(call)
          return res
        },
      }),
    },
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
  app.use('/s/*', async (c, next) => {
    c.set('db', db)
    return next()
  })
  app.route('/s', createPublicRoutes({ now: () => NOW, bucket: () => r2 as unknown as R2Bucket }))
  app.route('/api', createAttachmentRoutes({ now: () => NOW, bucket: () => bucket as unknown as R2Bucket }))
  app.route('/api', createVersionRoutes({ now: () => NOW, requestSnapshot }))
  app.route(
    '/api',
    createArtifactRoutes({
      now: () => NOW,
      requestSnapshot,
      notifyRoom: async () => ({ delivered: true, status: 200 }),
    }),
  )

  let sequence = 0
  async function request(
    method: string,
    path: string,
    o: { body?: BodyInit; as?: Person | string; headers?: Record<string, string> } = {},
  ) {
    const name = String(++sequence)
    const as = o.as ?? cast.owner
    people.set(name, typeof as === 'string' ? session(as) : as)
    try {
      return await app.request(
        `${ORIGIN}${path}`,
        { method, headers: { 'X-Fixture-Person': name, ...o.headers }, body: o.body },
        env,
      )
    } finally {
      people.delete(name)
    }
  }
  const upload = (id: string, bytes: Uint8Array, o: { as?: Person | string; type?: string; name?: string } = {}) =>
    request('POST', `/api/artifacts/${id}/attachments${o.name ? `?name=${encodeURIComponent(o.name)}` : ''}`, {
      body: bytes,
      as: o.as,
      headers: { 'Content-Type': o.type ?? 'image/png' },
    })
  const read = (id: string, ref: string, as?: Person | string, headers?: Record<string, string>) =>
    request('GET', `/api/artifacts/${id}/attachments/${ref}`, { as, headers })
  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW }),
  })

  /** 部屋の文書の最初のタブの本文（部屋そのもの）。 */
  const body = (id: string) => {
    const doc = roomFor(id).room.document
    return tabBody(doc, listTabs(doc)[0]!.id)
  }
  /** 人が部屋につないで、文書の頭に Markdown のブロックを入れる。 */
  async function write(id: string, markdown: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId, { rules: DOC_EDITOR_RULES })
    const root = tabBody(client.doc, listTabs(client.doc)[0]!.id)
    docModel.insert(root, 0, assignIds(parseMarkdown(markdown)))
    await harness.settle()
    await harness.close(client)
  }
  /** 人が部屋につないで、その添付を指す画像のブロックを全部消す。 */
  async function removeImage(id: string, ref: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId, { rules: DOC_EDITOR_RULES })
    const root = tabBody(client.doc, listTabs(client.doc)[0]!.id)
    const blocks = docModel.blocks(root)
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i]!.nodeName === 'image' && blocks[i]!.getAttribute('attachment') === ref) root.delete(i, 1)
    }
    await harness.settle()
    await harness.close(client)
  }
  async function saveVersion(id: string): Promise<number> {
    const res = await request('POST', `/api/artifacts/${id}/versions`, {
      headers: { 'Content-Type': 'application/json' },
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { versionNo: number }).versionNo
  }
  /** その版の添付の行の ID（並びはハッシュの順）。 */
  const versionRefs = async (id: string, versionNo: number) =>
    (
      await db
        .select({ hash: attachments.contentHash })
        .from(attachments)
        .where(and(eq(attachments.artifactId, id), eq(attachments.versionNo, versionNo)))
        .orderBy(asc(attachments.contentHash))
    ).map((r) => attachmentIdOf(r.hash))
  const drafts = (id: string) =>
    db
      .select()
      .from(attachments)
      .where(and(eq(attachments.artifactId, id), isNull(attachments.versionNo)))
  const allRows = (id: string) => db.select().from(attachments).where(eq(attachments.artifactId, id))
  async function uploaded(id: string, tag: string): Promise<string> {
    const res = await upload(id, png(tag))
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }

  return {
    db,
    cast,
    r2,
    hooks,
    roomFor,
    request,
    upload,
    read,
    apiKey,
    body,
    write,
    removeImage,
    saveVersion,
    versionRefs,
    drafts,
    allRows,
    uploaded,
  }
}

const sorted = (xs: string[]) => [...xs].sort()

// ---------------------------------------------------------------------------------------------
// 上げる
// ---------------------------------------------------------------------------------------------

describe('POST /api/artifacts/:id/attachments', () => {
  test('the answer: 201, the ID is the head of the SHA-256 of the bytes, the type comes from the bytes', async () => {
    const t = await fixture()
    const bytes = png('one')
    const res = await t.upload(t.cast.doc, bytes, { type: 'application/octet-stream', name: 'shot.png' })
    expect(res.status).toBe(201)
    const hash = await sha256HexOfBytes(bytes)
    expect(await res.json()).toEqual({ id: hash.slice(0, 32), mediaType: 'image/png', sizeBytes: bytes.byteLength })
    const rows = await t.drafts(t.cast.doc)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({
      contentHash: hash,
      mediaType: 'image/png',
      fileName: 'shot.png',
      createdBy: t.cast.owner,
    })
    expect((await t.r2.get(contentKey(hash))) === null).toBe(false)
  })

  test('the same bytes again: 200 with the same answer, still one row', async () => {
    const t = await fixture()
    const first = await t.upload(t.cast.doc, png('same'))
    const firstBody = await first.json()
    const again = await t.upload(t.cast.doc, png('same'))
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(firstBody)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
  })

  test('a different image whose ID (first 32 hex of SHA-256) is already taken is refused with 409; the stored one is not swapped', async () => {
    const t = await fixture()
    const bytes = png('taken')
    const hash = await sha256HexOfBytes(bytes)
    expect((await t.upload(t.cast.doc, bytes)).status).toBe(201)
    // 同じ頭の32字で、残りが違う中身の行がある状態を作る（本物では、ほぼ起きない重なり）。
    const other = `${hash.slice(0, 32)}${'f'.repeat(32)}`
    await t.db.update(attachments).set({ contentHash: other }).where(eq(attachments.artifactId, t.cast.doc))
    const res = await t.upload(t.cast.doc, bytes)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('attachment_id_collision')
    const rows = await t.db.select().from(attachments).where(eq(attachments.artifactId, t.cast.doc))
    expect(rows.map((r) => r.contentHash)).toEqual([other])
  })

  const people = ['owner', 'editor', 'commenter', 'viewer', 'outsider', 'read-key', 'write-key'] as const
  const expected = [201, 201, 403, 403, 404, 403, 201]
  for (const [i, who] of people.entries()) {
    test(`who can add images: ${who} → ${expected[i]}`, async () => {
      const t = await fixture()
      const as =
        who === 'read-key'
          ? await t.apiKey(['artifacts:read'])
          : who === 'write-key'
            ? await t.apiKey(['artifacts:read', 'artifacts:write'])
            : who === 'outsider'
              ? t.cast.outsider
              : t.cast[who]
      const res = await t.upload(t.cast.doc, png(`by ${who}`), { as })
      expect(res.status).toBe(expected[i]!)
      expect((await t.drafts(t.cast.doc)).length).toBe(expected[i] === 201 ? 1 : 0)
      if (who === 'outsider') expect(await res.json()).toEqual(NOT_FOUND_BODY)
    })
  }

  test('a script-carrying SVG is refused (415), nothing is stored; so is HTML sent as image/png', async () => {
    const t = await fixture()
    for (const [bytes, type] of [
      [SVG_WITH_SCRIPT, 'image/svg+xml'],
      [SVG_WITH_SCRIPT, 'image/png'],
      [new TextEncoder().encode('<!doctype html><script>alert(1)</script>'), 'image/png'],
      [new TextEncoder().encode('%PDF-1.7'), 'image/png'],
    ] as const) {
      const res = await t.upload(t.cast.doc, bytes, { type })
      expect(res.status).toBe(415)
      expect(((await res.json()) as { error: string }).error).toBe('unsupported_media_type')
    }
    expect(await t.allRows(t.cast.doc)).toEqual([])
    expect(t.r2.store.size).toBe(0)
  })

  test('each accepted kind is told apart by its first bytes', async () => {
    const t = await fixture()
    const ascii = (s: string) => [...s].map((ch) => ch.charCodeAt(0))
    const cases: [number[], string][] = [
      [[0xff, 0xd8, 0xff, 0xe0, 1], 'image/jpeg'],
      [ascii('GIF89a..'), 'image/gif'],
      [[...ascii('RIFF'), 1, 0, 0, 0, ...ascii('WEBP'), 1], 'image/webp'],
      [[0, 0, 0, 0x1c, ...ascii('ftypavif'), 0], 'image/avif'],
    ]
    for (const [bytes, type] of cases) {
      const res = await t.upload(t.cast.doc, new Uint8Array(bytes), { type: 'image/png' })
      expect(res.status).toBe(201)
      expect(((await res.json()) as { mediaType: string }).mediaType).toBe(type)
    }
  })

  test('size: over the limit by Content-Length → 413 before reading; a body that grows past it → 413; empty → 422', async () => {
    const t = await fixture()
    const declared = await t.request('POST', `/api/artifacts/${t.cast.doc}/attachments`, {
      body: png('small'),
      headers: { 'Content-Type': 'image/png', 'Content-Length': String(ATTACHMENT_MAX_BYTES + 1) },
    })
    expect(declared.status).toBe(413)
    // 申告の無い本文（流れてくる）を、上限を越えたところで止める。
    const big = new Uint8Array(ATTACHMENT_MAX_BYTES + 1)
    big.set(png(''))
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < big.length; at += 1024 * 1024) controller.enqueue(big.subarray(at, at + 1024 * 1024))
        controller.close()
      },
    })
    const streamed = await t.request('POST', `/api/artifacts/${t.cast.doc}/attachments`, {
      body: stream,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(streamed.status).toBe(413)
    expect(((await streamed.json()) as { error: string }).error).toBe('attachment_too_large')
    const empty = await t.upload(t.cast.doc, new Uint8Array())
    expect(empty.status).toBe(422)
    expect(await t.allRows(t.cast.doc)).toEqual([])
  })

  test(`a document holds up to ${ATTACHMENTS_PER_DOC} images (422 after that); the same bytes again still answer`, async () => {
    const t = await fixture()
    for (let i = 0; i < ATTACHMENTS_PER_DOC - 1; i++) {
      const hash = (await sha256HexOfBytes(new TextEncoder().encode(`seed ${i}`))).slice(0, 64)
      await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: null, contentHash: hash })
    }
    expect((await t.upload(t.cast.doc, png('last one'))).status).toBe(201)
    const over = await t.upload(t.cast.doc, png('one too many'))
    expect(over.status).toBe(422)
    expect(((await over.json()) as { error: string }).error).toBe('too_many_attachments')
    expect((await t.upload(t.cast.doc, png('last one'))).status).toBe(200)
    expect((await t.drafts(t.cast.doc)).length).toBe(ATTACHMENTS_PER_DOC)
  })

  test('a board takes no images (422)', async () => {
    const t = await fixture()
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    const res = await t.upload(board, png('on a board'))
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toBe('not_a_document')
  })

  // ---- 削除の途中の文書には足せない（SPEC v04 の T1-5a の行。v05 の T2a-7 の行） ----

  test('a document in the trash: 404, nothing added', async () => {
    const t = await fixture()
    const res = await t.upload(t.cast.trashed, png('trashed'))
    expect(res.status).toBe(404)
    expect(await t.allRows(t.cast.trashed)).toEqual([])
  })

  test('a document being purged (claimed): 404, nothing added', async () => {
    const t = await fixture()
    await t.db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, t.cast.doc))
    const res = await t.upload(t.cast.doc, png('claimed'))
    expect(res.status).toBe(404)
    expect(await t.allRows(t.cast.doc)).toEqual([])
  })

  for (const how of ['trashed', 'claimed for purge'] as const) {
    test(`moved to the trash / claimed after the permission check but before the row is added (${how}): 404, nothing added`, async () => {
      const t = await fixture()
      t.hooks.beforePut = async () => {
        await t.db
          .update(artifacts)
          .set({ deletedAt: how === 'trashed' ? NOW : PURGE_CLAIMED, deletedBy: t.cast.owner })
          .where(eq(artifacts.id, t.cast.doc))
      }
      const res = await t.upload(t.cast.doc, png(`race ${how}`))
      expect(res.status).toBe(404)
      expect(await t.allRows(t.cast.doc)).toEqual([])
    })
  }
})

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

describe('GET /api/artifacts/:id/attachments/:ref', () => {
  test('the image comes back with its checked type, inline, sandboxed, same-origin only, with an ETag; 304 on a match', async () => {
    const t = await fixture()
    const bytes = png('read me')
    const ref = await t.uploaded(t.cast.doc, 'read me')
    const res = await t.read(t.cast.doc, ref)
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    const hash = await sha256HexOfBytes(bytes)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Content-Disposition')).toBe('inline')
    expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(res.headers.get('ETag')).toBe(`"${hash}"`)
    const again = await t.read(t.cast.doc, ref, undefined, { 'If-None-Match': `"${hash}"` })
    expect(again.status).toBe(304)
    // 大文字の ID も同じ。
    expect((await t.read(t.cast.doc, ref.toUpperCase())).status).toBe(200)
  })

  const people = ['owner', 'editor', 'commenter', 'viewer', 'outsider', 'read-key'] as const
  const expected = [200, 200, 200, 200, 404, 200]
  for (const [i, who] of people.entries()) {
    test(`who can read: ${who} → ${expected[i]}`, async () => {
      const t = await fixture()
      const ref = await t.uploaded(t.cast.doc, 'who reads')
      const as =
        who === 'read-key' ? await t.apiKey(['artifacts:read']) : who === 'outsider' ? t.cast.outsider : t.cast[who]
      expect((await t.read(t.cast.doc, ref, as)).status).toBe(expected[i]!)
    })
  }

  test('only the attachments of that document: another document’s image ID is 404 here', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const ref = await t.uploaded(other, 'elsewhere')
    expect((await t.read(other, ref)).status).toBe(200)
    const res = await t.read(t.cast.doc, ref)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual(NOT_FOUND_BODY)
  })

  test('a document in the trash: 404; a bad ID: 404', async () => {
    const t = await fixture()
    const ref = await t.uploaded(t.cast.doc, 'soon trashed')
    await t.db.update(artifacts).set({ deletedAt: NOW, deletedBy: t.cast.owner }).where(eq(artifacts.id, t.cast.doc))
    expect((await t.read(t.cast.doc, ref)).status).toBe(404)
    expect((await t.read(t.cast.doc, 'https%3A%2F%2Fevil.example%2Fa.png')).status).toBe(404)
    expect((await t.read(t.cast.doc, 'zz'.repeat(16))).status).toBe(404)
  })

  test('a stored row that is not an image (an SVG from somewhere else) is handed over as a file, never inline', async () => {
    const t = await fixture()
    const hash = await sha256HexOfBytes(SVG_WITH_SCRIPT)
    await seedAttachment(t.db, {
      artifactId: t.cast.doc,
      versionNo: null,
      contentHash: hash,
      mediaType: 'image/svg+xml',
    })
    await t.r2.put(contentKey(hash), SVG_WITH_SCRIPT)
    const res = await t.read(t.cast.doc, hash.slice(0, 32))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
    // TD-1: ファイルとして、落ちてくる名前つき（行に名前が無いので `file`）。
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''file`)
    expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
  })
})

// ---------------------------------------------------------------------------------------------
// 版の写しが、前の版の添付を引き継ぐ（v04 10.2a・T1-5a の行）。公開リンクは、その版の添付だけ
// ---------------------------------------------------------------------------------------------

describe('versions carry the attachments their content points at', () => {
  test('each version gets exactly the images in its content; earlier images carry over; removed ones do not; restore brings them back', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'A')
    const b = await t.uploaded(t.cast.doc, 'B')
    await t.write(t.cast.doc, `![first](attachment:${a})`)
    expect(attachmentRefsIn(t.roomFor(t.cast.doc).room.document)).toEqual([a])
    const v1 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v1)).toEqual([a])
    await t.write(t.cast.doc, `![second](attachment:${b})`)
    const v2 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v2)).toEqual(sorted([a, b]))
    // 版が変わらない中身でも、手動の版は行を持つ（前の版の添付を引き継ぐ）。
    const v3 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v3)).toEqual(sorted([a, b]))
    await t.removeImage(t.cast.doc, a)
    const v4 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v4)).toEqual([b])
    // 版1に戻すと、A が中身に戻り、新しい版に A の行が付く。
    const restored = await t.request('POST', `/api/artifacts/${t.cast.doc}/versions/${v1}/restore`, {
      headers: { 'Content-Type': 'application/json' },
    })
    expect(restored.status).toBe(201)
    const v5 = ((await restored.json()) as { versionNo: number }).versionNo
    expect(await t.versionRefs(t.cast.doc, v5)).toEqual([a])
    // 下書きの行は、消した画像の分も残る（あとで戻せるように）。
    expect((await t.drafts(t.cast.doc)).length).toBe(2)
  })

  test('the automatic version (the room alarm) carries them too', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'auto')
    await t.write(t.cast.doc, `![auto](attachment:${a})`)
    const harness = t.roomFor(t.cast.doc)
    harness.control.now = NOW + 6 * 60_000
    await harness.alarm()
    const [row] = await t.db
      .select({ versionNo: artifacts.currentVersion })
      .from(artifacts)
      .where(eq(artifacts.id, t.cast.doc))
    expect(row!.versionNo).toBeGreaterThan(0)
    expect(await t.versionRefs(t.cast.doc, row!.versionNo)).toEqual([a])
  })

  test('an image ID copied from another document gives that document nothing (no version row, 404 on read)', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const foreign = await t.uploaded(other, 'not yours')
    await t.write(t.cast.doc, `![stolen](attachment:${foreign})`)
    const v = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v)).toEqual([])
    expect((await t.read(t.cast.doc, foreign)).status).toBe(404)
  })

  test('a public link returns only the attachments of its version, by image ID or by hash', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'public A')
    const b = await t.uploaded(t.cast.doc, 'public B')
    await t.write(t.cast.doc, `![a](attachment:${a})`)
    const v1 = await t.saveVersion(t.cast.doc)
    await t.write(t.cast.doc, `![b](attachment:${b})`)
    await t.removeImage(t.cast.doc, a)
    const v2 = await t.saveVersion(t.cast.doc)
    const pinned = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner, pinnedVersion: v1 })
    const latest = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    const visit = (token: string, key: string) => t.request('GET', `/s/${token}/attachments/${key}`)
    const hashA = await sha256HexOfBytes(png('public A'))
    // 版1を固定したリンク: A だけ。
    const first = await visit(pinned.token, a)
    expect(first.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(png('public A'))
    expect(first.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect((await visit(pinned.token, hashA)).status).toBe(200)
    expect((await visit(pinned.token, b)).status).toBe(404)
    // 最新のリンク（版2）: B だけ。A は、版2の中身に無いので出ない。
    expect(v2).toBeGreaterThan(v1)
    expect((await visit(latest.token, b)).status).toBe(200)
    expect((await visit(latest.token, a)).status).toBe(404)
    expect((await visit(latest.token, hashA)).status).toBe(404)
    // 形の合わない鍵は、同じ「使えません」。
    expect((await visit(latest.token, 'abc')).status).toBe(404)
  })
})

// ---------------------------------------------------------------------------------------------
// 複製した写しに画像が写る（T2a-1 のレビューの持ち越し）
// ---------------------------------------------------------------------------------------------

describe('images in image rows and table cells count as used (TE-2)', () => {
  test('versions and the room see images inside a row and inside a cell; the public link of the version has them', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'A')
    const b = await t.uploaded(t.cast.doc, 'B')
    const c = await t.uploaded(t.cast.doc, 'C')
    await t.write(t.cast.doc, `![a](attachment:${a}) ![b](attachment:${b})\n\n| x |\n|---|\n| ![c](attachment:${c}) |`)
    expect(sorted(attachmentRefsIn(t.roomFor(t.cast.doc).room.document))).toEqual(sorted([a, b, c]))
    const v1 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v1)).toEqual(sorted([a, b, c]))
  })
})

describe('a duplicate shows the images', () => {
  test('the copy points at its own attachments with the same IDs: its room, its read route and its public link show them', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'copied')
    // 版になっていない変更（画像を入れたばかり）のまま複製する（複製の前に、部屋が写す）。
    await t.write(t.cast.doc, `![copied](attachment:${a})\n\nsome text`)
    const res = await t.request('POST', `/api/artifacts/${t.cast.doc}/duplicate`, { as: t.cast.viewer })
    expect(res.status).toBe(201)
    const copy = ((await res.json()) as { id: string }).id
    // 写しの版1と下書きに、同じ中身の行がある（ID は行ごとに新しい。中身のハッシュは同じ）。
    expect(await t.versionRefs(copy, 1)).toEqual([a])
    const copyDrafts = await t.drafts(copy)
    expect(copyDrafts.map((r) => attachmentIdOf(r.contentHash))).toEqual([a])
    expect(copyDrafts[0]!.createdBy).toBe(t.cast.viewer)
    // 写しの部屋は版1から始まり、画像は同じ ID を指す。写しの持ち主は、その ID で画像を読める。
    const opened = await t.roomFor(copy).connect(t.cast.viewer, { rules: DOC_EDITOR_RULES })
    await t.roomFor(copy).settle()
    const content = readDocContent(opened.doc)
    expect(content.tabs[0]!.nodes.find((n) => n.type === 'image')?.attrs?.attachment).toBe(a)
    await t.roomFor(copy).close(opened)
    const image = await t.read(copy, a, t.cast.viewer)
    expect(image.status).toBe(200)
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png('copied'))
    // 元の文書を完全に消しても（行が消えても）、写しの画像は写しの行で読める。
    await t.db.delete(artifacts).where(eq(artifacts.id, t.cast.doc))
    expect((await t.read(copy, a, t.cast.viewer)).status).toBe(200)
    // 写しの公開リンクにも出る。写しの版を足しても引き継ぐ。
    const link = await seedLinkShare(t.db, { artifactId: copy, createdBy: t.cast.viewer })
    expect((await t.request('GET', `/s/${link.token}/attachments/${a}`)).status).toBe(200)
    expect((await t.upload(copy, png('copied'), { as: t.cast.viewer })).status).toBe(200)
  })

  test('the original still points at its own rows (the copy did not move them)', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'stays')
    await t.write(t.cast.doc, `![stays](attachment:${a})`)
    const res = await t.request('POST', `/api/artifacts/${t.cast.doc}/duplicate`)
    expect(res.status).toBe(201)
    expect((await t.read(t.cast.doc, a)).status).toBe(200)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
  })
})

describe('the room refuses outside images (6章: only the document’s own attachment IDs)', () => {
  test('an image pointing at a URL never reaches the room document', async () => {
    const t = await fixture()
    const harness = t.roomFor(t.cast.doc)
    const client = await harness.connect(t.cast.owner, { rules: DOC_EDITOR_RULES })
    const root = tabBody(client.doc, listTabs(client.doc)[0]!.id)
    const image = new Y.XmlElement('image')
    image.setAttribute('attachment', 'https://tracker.example/pixel.png')
    root.insert(0, [image])
    await harness.settle()
    expect(docModel.blocks(t.body(t.cast.doc)).some((b) => b.nodeName === 'image')).toBe(false)
    expect(attachmentRefsIn(harness.room.document)).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------
// 取り消し・一覧・片づけ（T2b-5。SPEC v06 の T2b-5 の行と R12）
// ---------------------------------------------------------------------------------------------

describe('removing an image uploaded by mistake (T2b-5)', () => {
  const remove = (t: Awaited<ReturnType<typeof fixture>>, id: string, ref: string, as?: Person | string) =>
    t.request('DELETE', `/api/artifacts/${id}/attachments/${ref}`, { as })
  const list = (t: Awaited<ReturnType<typeof fixture>>, id: string, as?: Person | string) =>
    t.request('GET', `/api/artifacts/${id}/attachments`, { as })
  const cleanup = (t: Awaited<ReturnType<typeof fixture>>, id: string, as?: Person | string) =>
    t.request('POST', `/api/artifacts/${id}/attachments/cleanup`, { as })
  const hashOf = (tag: string) => sha256HexOfBytes(png(tag))

  test('an image no version and no content uses: removed; its row and its R2 content are gone; the ID no longer reads', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'mistake')
    const res = await remove(t, t.cast.doc, a)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: a, removed: true })
    expect(await t.allRows(t.cast.doc)).toEqual([])
    expect(await t.r2.get(contentKey(await hashOf('mistake')))).toBeNull()
    // ID を知っていても取れない。
    expect((await t.read(t.cast.doc, a)).status).toBe(404)
    // 二度目は 404。上げ直せば、同じ ID で戻る。
    expect((await remove(t, t.cast.doc, a)).status).toBe(404)
    const again = await t.upload(t.cast.doc, png('mistake'))
    expect(again.status).toBe(201)
    expect(((await again.json()) as { id: string }).id).toBe(a)
    expect((await t.read(t.cast.doc, a)).status).toBe(200)
  })

  test('an image the current content uses: 409 attachment_in_body, nothing removed', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'in body')
    await t.write(t.cast.doc, `![used](attachment:${a})`)
    const res = await remove(t, t.cast.doc, a)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('attachment_in_body')
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    expect((await t.read(t.cast.doc, a)).status).toBe(200)
  })

  test('an image a saved version uses (no longer in the content): 409 attachment_in_version; the version and its public link keep it', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'in version')
    await t.write(t.cast.doc, `![kept](attachment:${a})`)
    const v1 = await t.saveVersion(t.cast.doc)
    await t.removeImage(t.cast.doc, a)
    await t.saveVersion(t.cast.doc)
    const res = await remove(t, t.cast.doc, a)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('attachment_in_version')
    expect(await t.versionRefs(t.cast.doc, v1)).toEqual([a])
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    const link = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner, pinnedVersion: v1 })
    expect((await t.request('GET', `/s/${link.token}/attachments/${a}`)).status).toBe(200)
    // 片づけも、版の画像は消さない。
    const swept = await cleanup(t, t.cast.doc)
    expect(await swept.json()).toEqual({ removed: [], remaining: 0 })
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
  })

  test('a version written after the content check but before the row is removed wins: 409, the version is complete', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'late version')
    // 確かめ（部屋の1回目の読み）の後、行を消す前に、版の行が足される（版の写しと重なった形）。
    t.hooks.afterRoom = async (n) => {
      if (n !== 1) return
      await seedVersion(t.db, { artifactId: t.cast.doc, versionNo: 1 })
      const [draft] = await t.drafts(t.cast.doc)
      await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: 1, contentHash: draft!.contentHash })
    }
    const res = await remove(t, t.cast.doc, a)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('attachment_in_version')
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    expect(await t.r2.get(contentKey(await hashOf('late version')))).not.toBeNull()
  })

  test('the content starts using the image between the check and the removal: the row comes back, 409, R2 untouched', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'raced')
    // 2回目の部屋の読み（消した後の確かめ）の前に、人が本文に同じ画像を入れる。
    t.hooks.beforeRoom = async (n) => {
      if (n !== 2) return
      t.hooks.beforeRoom = null
      await t.write(t.cast.doc, `![back](attachment:${a})`)
    }
    const res = await remove(t, t.cast.doc, a)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe('attachment_in_body')
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    expect((await t.read(t.cast.doc, a)).status).toBe(200)
    // その後の版にも入る（版の中身が欠けない）。
    const v = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v)).toEqual([a])
  })

  test('a document moved to the trash while an image is being removed gets no row back', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'trashed meanwhile')
    t.hooks.beforeRoom = async (n) => {
      if (n !== 2) return
      t.hooks.beforeRoom = null
      await t.write(t.cast.doc, `![back](attachment:${a})`)
      await t.db.update(artifacts).set({ deletedAt: NOW, deletedBy: t.cast.owner }).where(eq(artifacts.id, t.cast.doc))
    }
    await remove(t, t.cast.doc, a)
    expect(await t.allRows(t.cast.doc)).toEqual([])
  })

  test('R25: each removal leaves an audit row (who, which document, which image ID; no names); a row that comes back leaves a restore row', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'audited one')
    const u1 = await t.uploaded(t.cast.doc, 'audited sweep 1')
    const u2 = await t.uploaded(t.cast.doc, 'audited sweep 2')
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    expect((await remove(t, t.cast.doc, a, key)).status).toBe(200)
    expect((await cleanup(t, t.cast.doc, t.cast.editor)).status).toBe(200)
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.artifactId, t.cast.doc))
    const removals = rows.filter((r) => r.action === 'attachment.remove')
    expect(removals.map((r) => r.targetId).sort()).toEqual(sorted([a, u1, u2]))
    for (const r of removals) {
      expect(r.targetType).toBe('attachment')
      expect(r.orgId).toBe(t.cast.orgId)
      expect(r.detail).toBeNull()
    }
    const byKey = removals.find((r) => r.targetId === a)!
    expect(byKey.actorVia).toBe('api_key')
    expect(byKey.actorUserId).toBe(t.cast.owner)
    expect(byKey.actorCredentialId).toBe(key.via === 'api_key' ? key.credentialId : null)
    expect(removals.filter((r) => r.targetId !== a).every((r) => r.actorUserId === t.cast.editor)).toBe(true)
    // 断られた取り消しは、記録を残さない。
    const kept = await t.uploaded(t.cast.doc, 'audited kept')
    await t.write(t.cast.doc, `![k](attachment:${kept})`)
    expect((await remove(t, t.cast.doc, kept)).status).toBe(409)
    // 行き違いで戻したときは、戻した記録も残る。
    const raced = await t.uploaded(t.cast.doc, 'audited raced')
    // 部屋の呼び出しの番号は、作った時からの通し番号。ここからの2回目（消した後の確かめ）の前に、本文へ戻す。
    let calls = 0
    t.hooks.beforeRoom = async () => {
      calls += 1
      if (calls !== 2) return
      t.hooks.beforeRoom = null
      await t.write(t.cast.doc, `![r](attachment:${raced})`)
    }
    expect((await remove(t, t.cast.doc, raced)).status).toBe(409)
    const after = await t.db.select().from(auditLog).where(eq(auditLog.artifactId, t.cast.doc))
    expect(after.filter((r) => r.targetId === kept)).toEqual([])
    expect(
      after
        .filter((r) => r.targetId === raced)
        .map((r) => r.action)
        .sort(),
    ).toEqual(['attachment.remove', 'attachment.restore'])
  })

  test('R25: while the document is shared by a public link, an agent (API key) cannot remove or clean up; a person can', async () => {
    const t = await fixture()
    await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    const a = await t.uploaded(t.cast.doc, 'public meanwhile')
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const byAgent = await remove(t, t.cast.doc, a, key)
    expect(byAgent.status).toBe(403)
    expect(((await byAgent.json()) as { error: string }).error).toBe('approval_required')
    expect((await cleanup(t, t.cast.doc, key)).status).toBe(403)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    expect((await remove(t, t.cast.doc, a)).status).toBe(200)
  })

  test('the room cannot be read: 503, nothing removed', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'no room')
    t.hooks.beforeRoom = async () => {
      throw new Error('room down')
    }
    expect((await remove(t, t.cast.doc, a)).status).toBe(503)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
  })

  test('R12: the same image in two documents; removing it from one leaves it showing in the other (shared R2 content stays)', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const a = await t.uploaded(t.cast.doc, 'shared')
    expect(await t.uploaded(other, 'shared')).toBe(a)
    await t.write(other, `![there](attachment:${a})`)
    expect((await remove(t, t.cast.doc, a)).status).toBe(200)
    expect((await t.read(t.cast.doc, a)).status).toBe(404)
    const there = await t.read(other, a)
    expect(there.status).toBe(200)
    expect(new Uint8Array(await there.arrayBuffer())).toEqual(png('shared'))
    // 写し（複製）が指す中身も同じ: 元から消しても、写しでは出る。版の行（ほかの文書の版）だけが指す中身も残る。
    const third = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const b = await t.uploaded(third, 'only in another version')
    const hash = await hashOf('only in another version')
    await t.db.delete(attachments).where(eq(attachments.artifactId, third))
    await seedVersion(t.db, { artifactId: third, versionNo: 1 })
    await seedAttachment(t.db, { artifactId: third, versionNo: 1, contentHash: hash })
    expect(await t.uploaded(t.cast.doc, 'only in another version')).toBe(b)
    expect((await remove(t, t.cast.doc, b)).status).toBe(200)
    expect(await t.r2.get(contentKey(hash))).not.toBeNull()
  })

  test('another document adds the same content while we delete it from R2: it is put back', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const a = await t.uploaded(t.cast.doc, 'arriving elsewhere')
    const hash = await hashOf('arriving elsewhere')
    // 「指されていない」と見た後、R2 から消す直前に、ほかの文書の上げ手が行を足し、まだあると確かめ終える。
    t.hooks.beforeDelete = async () => {
      t.hooks.beforeDelete = null
      await seedAttachment(t.db, { artifactId: other, versionNo: null, contentHash: hash })
    }
    expect((await remove(t, t.cast.doc, a)).status).toBe(200)
    const there = await t.read(other, a)
    expect(there.status).toBe(200)
    expect(new Uint8Array(await there.arrayBuffer())).toEqual(png('arriving elsewhere'))
  })

  test('an upload of the same image while it is being removed: the upload still ends with a row and the content', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'upload during removal')
    const hash = await hashOf('upload during removal')
    // 上げ直し（同じ中身、もう行がある → 200）が行を見つけた後、答える前に、取り消しが行と中身を消す。
    t.hooks.beforeHead = async () => {
      t.hooks.beforeHead = null
      await t.db.delete(attachments).where(eq(attachments.artifactId, t.cast.doc))
      await t.r2.delete(contentKey(hash))
    }
    const res = await t.upload(t.cast.doc, png('upload during removal'))
    expect(res.status === 200 || res.status === 201).toBe(true)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
    const image = await t.read(t.cast.doc, a)
    expect(image.status).toBe(200)
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png('upload during removal'))
  })

  test(`the ${ATTACHMENTS_PER_DOC} limit does not count removed images`, async () => {
    const t = await fixture()
    for (let i = 0; i < ATTACHMENTS_PER_DOC - 1; i++) {
      const hash = await sha256HexOfBytes(new TextEncoder().encode(`full ${i}`))
      await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: null, contentHash: hash })
    }
    const last = await t.uploaded(t.cast.doc, 'the 300th')
    expect((await t.upload(t.cast.doc, png('one more'))).status).toBe(422)
    expect((await remove(t, t.cast.doc, last)).status).toBe(200)
    expect((await t.upload(t.cast.doc, png('one more'))).status).toBe(201)
  })

  const people = ['owner', 'editor', 'commenter', 'viewer', 'outsider', 'read-key', 'write-key'] as const
  const expected = [200, 200, 403, 403, 404, 403, 200]
  for (const [i, who] of people.entries()) {
    test(`who can remove (and list, and clean up): ${who} → ${expected[i]}`, async () => {
      const t = await fixture()
      const as =
        who === 'read-key'
          ? await t.apiKey(['artifacts:read'])
          : who === 'write-key'
            ? await t.apiKey(['artifacts:read', 'artifacts:write'])
            : who === 'outsider'
              ? t.cast.outsider
              : t.cast[who]
      const a = await t.uploaded(t.cast.doc, `remove by ${who}`)
      expect((await list(t, t.cast.doc, as)).status).toBe(expected[i]!)
      expect((await cleanup(t, t.cast.doc, as)).status).toBe(expected[i]!)
      if (expected[i] !== 200) {
        const res = await remove(t, t.cast.doc, a, as)
        expect(res.status).toBe(expected[i]!)
        if (who === 'outsider') expect(await res.json()).toEqual(NOT_FOUND_BODY)
        expect((await t.drafts(t.cast.doc)).length).toBe(1)
        expect(await t.r2.get(contentKey(await hashOf(`remove by ${who}`)))).not.toBeNull()
      } else {
        // 片づけで、もう消えている。
        expect((await t.drafts(t.cast.doc)).length).toBe(0)
      }
    })
  }

  test('another document’s image ID is 404 here and removes nothing there', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.outsider })
    const { contentHash } = await seedAttachment(t.db, {
      artifactId: other,
      versionNo: null,
      contentHash: await hashOf('not yours'),
    })
    const foreign = attachmentIdOf(contentHash)
    expect((await remove(t, t.cast.doc, foreign)).status).toBe(404)
    expect((await t.drafts(other)).length).toBe(1)
  })

  test('the trash, a board, a bad ID: refused, nothing removed', async () => {
    const t = await fixture()
    const board = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    expect((await remove(t, board, 'a'.repeat(32))).status).toBe(422)
    expect((await remove(t, t.cast.doc, 'not-an-id')).status).toBe(404)
    const a = await t.uploaded(t.cast.doc, 'then trashed')
    await t.db.update(artifacts).set({ deletedAt: NOW, deletedBy: t.cast.owner }).where(eq(artifacts.id, t.cast.doc))
    expect((await remove(t, t.cast.doc, a)).status).toBe(404)
    expect((await cleanup(t, t.cast.doc)).status).toBe(404)
    expect((await t.drafts(t.cast.doc)).length).toBe(1)
  })

  test('the list tells, for each uploaded image, whether the content or a version uses it (no file names)', async () => {
    const t = await fixture()
    const inBody = await t.uploaded(t.cast.doc, 'list body')
    const inVersion = await t.uploaded(t.cast.doc, 'list version')
    const unused = await t.uploaded(t.cast.doc, 'list unused')
    await t.write(t.cast.doc, `![v](attachment:${inVersion})`)
    await t.saveVersion(t.cast.doc)
    await t.removeImage(t.cast.doc, inVersion)
    await t.write(t.cast.doc, `![b](attachment:${inBody})`)
    const res = await list(t, t.cast.doc)
    expect(res.status).toBe(200)
    const answer = (await res.json()) as { images: Record<string, unknown>[]; limit: number }
    expect(answer.limit).toBe(ATTACHMENTS_PER_DOC)
    const by = Object.fromEntries(answer.images.map((i) => [i.id as string, i]))
    expect(by[inBody]).toMatchObject({ inBody: true, inVersion: false, mediaType: 'image/png' })
    expect(by[inVersion]).toMatchObject({ inBody: false, inVersion: true })
    expect(by[unused]).toMatchObject({ inBody: false, inVersion: false })
    for (const item of answer.images)
      expect(Object.keys(item).sort()).toEqual(['createdAt', 'id', 'inBody', 'inVersion', 'mediaType', 'sizeBytes'])
  })

  test('the cleanup removes only images that neither the content nor a version uses', async () => {
    const t = await fixture()
    const inBody = await t.uploaded(t.cast.doc, 'sweep body')
    const inVersion = await t.uploaded(t.cast.doc, 'sweep version')
    const u1 = await t.uploaded(t.cast.doc, 'sweep unused 1')
    const u2 = await t.uploaded(t.cast.doc, 'sweep unused 2')
    await t.write(t.cast.doc, `![v](attachment:${inVersion})`)
    await t.saveVersion(t.cast.doc)
    await t.removeImage(t.cast.doc, inVersion)
    await t.write(t.cast.doc, `![b](attachment:${inBody})`)
    const res = await cleanup(t, t.cast.doc)
    expect(res.status).toBe(200)
    const answer = (await res.json()) as { removed: string[]; remaining: number }
    expect(sorted(answer.removed)).toEqual(sorted([u1, u2]))
    expect(answer.remaining).toBe(0)
    expect(sorted((await t.drafts(t.cast.doc)).map((r) => attachmentIdOf(r.contentHash)))).toEqual(
      sorted([inBody, inVersion]),
    )
    expect((await t.read(t.cast.doc, u1)).status).toBe(404)
    expect((await t.read(t.cast.doc, inBody)).status).toBe(200)
  })

  test(`the cleanup removes at most ${CLEANUP_MAX} at a time and tells how many are left`, async () => {
    const t = await fixture()
    for (let i = 0; i < CLEANUP_MAX + 5; i++) await t.uploaded(t.cast.doc, `many ${i}`)
    const first = (await (await cleanup(t, t.cast.doc)).json()) as { removed: string[]; remaining: number }
    expect(first.removed.length).toBe(CLEANUP_MAX)
    expect(first.remaining).toBe(5)
    const second = (await (await cleanup(t, t.cast.doc)).json()) as { removed: string[]; remaining: number }
    expect(second).toMatchObject({ remaining: 0 })
    expect(second.removed.length).toBe(5)
    expect(await t.drafts(t.cast.doc)).toEqual([])
  })

  test('a duplicate keeps its images when the original removes them', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'dup then remove')
    await t.write(t.cast.doc, `![d](attachment:${a})`)
    const res = await t.request('POST', `/api/artifacts/${t.cast.doc}/duplicate`)
    const copy = ((await res.json()) as { id: string }).id
    // 元は版1に入っているので消せない。写しも同じ。
    expect((await remove(t, t.cast.doc, a)).status).toBe(409)
    expect((await remove(t, copy, a)).status).toBe(409)
    expect((await t.read(copy, a)).status).toBe(200)
  })
})
