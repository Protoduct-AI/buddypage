// TL-4a（SPEC v07 5.5 L10）: スライドのデッキの添付（画像）。上げる・読む・版・公開リンク・複製・版に戻す・完全削除。
// 文書の添付のテスト（attachments.test.ts）と同じ形の組み立て。部屋は偽の実行環境に載せた本物の部屋（スライド）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { DocNode } from '@app/editor'
import type { ApiKeyScope } from '@app/shared'
import { createDeck, deleteSlide, readSlotNodes, setLayout, setSlotNodes } from '@app/slides'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { SYSTEM_ACTOR } from '../db/actor'
import { onError } from '../db/client'
import { artifacts, attachments, versions } from '../db/schema'
import { seedApiKey, seedArtifact, seedAttachment, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { ATTACHMENTS_PER_DOC, attachmentIdOf } from '../lib/attachments'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import { TRASH_RETENTION_MS, purgeArtifact } from '../lib/trash'
import { PUBLIC_ATTACHMENT_CSP, securityHeaders } from '../middleware/security-headers'
import { writeFreeze } from '../middleware/write-freeze'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createArtifactRoutes } from './artifacts'
import { createAttachmentRoutes } from './attachments'
import { createPublicRoutes, forgetVisibleSlideImages, visibleSlideImageRefs } from './public'
import { createVersionRoutes } from './versions'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  forgetVisibleSlideImages()
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })
const png = (tag: string) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(tag)])
const SVG_WITH_SCRIPT = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>',
)
const para = (text: string): DocNode => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
const img = (attachment: string, alt = ''): DocNode => ({ type: 'image', attrs: { attachment, alt } })
const sorted = (xs: string[]) => [...xs].sort()

async function fixture() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const deck = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: 'Deck' })
  for (const [userId, role] of [
    [cast.editor, 'editor'],
    [cast.commenter, 'commenter'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: deck, userId, role, createdBy: cast.owner })
  }
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const rooms = new Map<string, RoomHarness>()
  const roomFor = (id: string) => {
    let harness = rooms.get(id)
    if (!harness) {
      harness = makeRoomHarness(Room, { artifactId: id, db })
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
          const harness = roomFor(name)
          const res = await harness.room.fetch(request)
          await harness.settle()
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
  // 公開リンクの版の中身を何回読んだか（見えている画像の組を覚えることの確かめ）。
  const versionKeysRead: string[] = []
  const attachmentKeys = new Set<string>()
  app.route(
    '/s',
    createPublicRoutes({
      now: () => NOW,
      bucket: () =>
        ({
          get: async (key: string) => {
            if (!attachmentKeys.has(key)) versionKeysRead.push(key)
            return r2.get(key)
          },
        }) as unknown as R2Bucket,
    }),
  )
  app.route('/api', createAttachmentRoutes({ now: () => NOW, bucket: () => r2 as unknown as R2Bucket }))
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
  const upload = (id: string, bytes: Uint8Array, as?: Person | string) =>
    request('POST', `/api/artifacts/${id}/attachments`, { body: bytes, as, headers: { 'Content-Type': 'image/png' } })
  const read = (id: string, ref: string, as?: Person | string) =>
    request('GET', `/api/artifacts/${id}/attachments/${ref}`, { as })
  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW }),
  })
  async function uploaded(id: string, tag: string): Promise<string> {
    const res = await upload(id, png(tag))
    expect(res.status).toBe(201)
    const ref = ((await res.json()) as { id: string }).id
    attachmentKeys.add(contentKey(await sha256HexOfBytes(png(tag))))
    return ref
  }
  async function saveVersion(id: string): Promise<number> {
    const res = await request('POST', `/api/artifacts/${id}/versions`, {
      headers: { 'Content-Type': 'application/json' },
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { versionNo: number }).versionNo
  }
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
  /** 人が部屋につないで、デッキを直す。 */
  async function edit(id: string, change: (doc: import('yjs').Doc) => void, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId, { kind: 'slides' })
    change(client.doc)
    await harness.settle()
    expect(client.rejections()).toEqual([])
    await harness.close(client)
  }
  const visit = (token: string, key: string) => request('GET', `/s/${token}/attachments/${key}`)
  return {
    db,
    cast,
    deck,
    r2,
    roomFor,
    request,
    upload,
    read,
    apiKey,
    uploaded,
    saveVersion,
    versionRefs,
    drafts,
    edit,
    visit,
    versionReads: () => versionKeysRead.length,
    versionKeysRead: () => [...versionKeysRead],
  }
}

// ---------------------------------------------------------------------------------------------
// 上げる・読む
// ---------------------------------------------------------------------------------------------

describe('uploading to a slide deck (TL-4a)', () => {
  test('a deck takes an image: 201, then reads back with the same checked headers as a document image', async () => {
    const t = await fixture()
    const res = await t.upload(t.deck, png('slide'))
    expect(res.status).toBe(201)
    const view = (await res.json()) as { id: string; mediaType: string }
    expect(view.id).toBe(attachmentIdOf(await sha256HexOfBytes(png('slide'))))
    expect(view.mediaType).toBe('image/png')
    const again = await t.upload(t.deck, png('slide'))
    expect(again.status).toBe(200)
    const got = await t.read(t.deck, view.id)
    expect(got.status).toBe(200)
    expect(got.headers.get('Content-Type')).toBe('image/png')
    expect(got.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
    expect(got.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(png('slide'))
    // 読む人（閲覧）も読める。
    expect((await t.read(t.deck, view.id, t.cast.viewer)).status).toBe(200)
  })

  const people = ['owner', 'editor', 'commenter', 'viewer', 'outsider', 'read-key', 'write-key'] as const
  const expected = [201, 201, 403, 403, 404, 403, 201]
  for (const [i, who] of people.entries()) {
    test(`who can add images to a deck: ${who} → ${expected[i]}`, async () => {
      const t = await fixture()
      const as =
        who === 'read-key'
          ? await t.apiKey(['artifacts:read'])
          : who === 'write-key'
            ? await t.apiKey(['artifacts:read', 'artifacts:write'])
            : who === 'outsider'
              ? t.cast.outsider
              : t.cast[who]
      const res = await t.upload(t.deck, png(`by ${who}`), as)
      expect(res.status).toBe(expected[i]!)
      expect((await t.drafts(t.deck)).length).toBe(expected[i] === 201 ? 1 : 0)
      if (who === 'outsider') expect(await res.json()).toEqual(NOT_FOUND_BODY)
    })
  }

  test('boards and sheets still refuse (422 not_a_document); nothing is stored', async () => {
    const t = await fixture()
    for (const kind of ['board', 'sheet', 'page'] as const) {
      const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind })
      const res = await t.upload(id, png(`on a ${kind}`))
      expect(res.status).toBe(422)
      expect(((await res.json()) as { error: string }).error).toBe('not_a_document')
      expect((await t.drafts(id)).length).toBe(0)
    }
  })

  test('a script-carrying SVG is refused (415) on a deck too', async () => {
    const t = await fixture()
    const res = await t.upload(t.deck, SVG_WITH_SCRIPT)
    expect(res.status).toBe(415)
    expect((await t.drafts(t.deck)).length).toBe(0)
  })

  test(`a deck holds up to ${ATTACHMENTS_PER_DOC} images (422 after that, named for a deck)`, async () => {
    const t = await fixture()
    for (let i = 0; i < ATTACHMENTS_PER_DOC - 1; i++) {
      const hash = await sha256HexOfBytes(new TextEncoder().encode(`seed ${i}`))
      await seedAttachment(t.db, { artifactId: t.deck, versionNo: null, contentHash: hash })
    }
    expect((await t.upload(t.deck, png('last'))).status).toBe(201)
    const over = await t.upload(t.deck, png('too many'))
    expect(over.status).toBe(422)
    const body = (await over.json()) as { error: string; message: string }
    expect(body.error).toBe('too_many_attachments')
    expect(body.message).toContain('slide deck')
  })

  test('a deck in the trash: 404, nothing added', async () => {
    const t = await fixture()
    await t.db
      .update(artifacts)
      .set({ deletedAt: NOW - 1, deletedBy: t.cast.owner })
      .where(eq(artifacts.id, t.deck))
    expect((await t.upload(t.deck, png('trash'))).status).toBe(404)
    expect((await t.drafts(t.deck)).length).toBe(0)
  })

  test('only the deck’s own attachments: an image ID of another deck or a document is 404 here', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'slides' })
    const foreign = await t.uploaded(other, 'other deck')
    const docImage = await t.uploaded(t.cast.doc, 'a document')
    expect((await t.read(t.deck, foreign)).status).toBe(404)
    expect((await t.read(t.deck, docImage)).status).toBe(404)
    expect((await t.read(other, foreign)).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 版・公開リンク・複製・版に戻す・完全削除
// ---------------------------------------------------------------------------------------------

describe('slide images in versions and public links (L4, L10)', () => {
  async function deckWithImages() {
    const t = await fixture()
    const shown = await t.uploaded(t.deck, 'shown')
    const hidden = await t.uploaded(t.deck, 'hidden later')
    const gone = await t.uploaded(t.deck, 'on a deleted slide')
    let ids: string[] = []
    await t.edit(t.deck, (doc) => {
      ids = createDeck(doc, [
        { layout: 'image_left', slots: { title: [para('Shown')], image: [img(shown, 'a')] } },
        { layout: 'image_right', slots: { title: [para('Hidden')], image: [img(hidden, 'b')] } },
        { layout: 'image_left', slots: { title: [para('Gone')], image: [img(gone, 'c')] } },
      ])
    })
    const v1 = await t.saveVersion(t.deck)
    // 版1の後: 2枚めの型を替えて画像の欄を隠し、3枚めを消す。
    await t.edit(t.deck, (doc) => {
      setLayout(doc, ids[1]!, 'content')
      deleteSlide(doc, ids[2]!)
    })
    const v2 = await t.saveVersion(t.deck)
    return { ...t, shown, hidden, gone, ids, v1, v2 }
  }

  test('a version carries the images of live slides (hidden slots too, for restore); a deleted slide’s image is dropped', async () => {
    const t = await deckWithImages()
    expect(await t.versionRefs(t.deck, t.v1)).toEqual(sorted([t.shown, t.hidden, t.gone]))
    expect(await t.versionRefs(t.deck, t.v2)).toEqual(sorted([t.shown, t.hidden]))
  })

  test('the public link shows only images in shown slots of live slides; a pinned link only its version’s', async () => {
    const t = await deckWithImages()
    const pinned = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner, pinnedVersion: t.v1 })
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    // 版1: 3枚とも見えている。
    for (const ref of [t.shown, t.hidden, t.gone]) expect((await t.visit(pinned.token, ref)).status).toBe(200)
    const shot = await t.visit(pinned.token, t.shown)
    expect(new Uint8Array(await shot.arrayBuffer())).toEqual(png('shown'))
    expect(shot.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    // 最新（版2）: 隠れた欄の画像（行はある）と、消したスライドの画像は出ない。ハッシュで聞いても同じ。
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
    expect((await t.visit(latest.token, t.hidden)).status).toBe(404)
    expect((await t.visit(latest.token, await sha256HexOfBytes(png('hidden later')))).status).toBe(404)
    expect((await t.visit(latest.token, t.gone)).status).toBe(404)
    // 断る答えは、どれも同じ「使えません」。
    const refused = await t.visit(latest.token, t.hidden)
    const unknown = await t.visit(latest.token, 'f'.repeat(32))
    expect(await refused.json()).toEqual(await unknown.json())
    // 版の後の、まだ版になっていない変更は、公開リンクに出ない（最新のリンクは、最後の版を見せる）。
    const fresh = await t.uploaded(t.deck, 'not in a version')
    await t.edit(t.deck, (doc) => setSlotNodes(doc, t.ids[0]!, 'image', [img(fresh)]))
    expect((await t.visit(latest.token, fresh)).status).toBe(404)
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
  })

  test('the shown set is read once per version content, and a revoked link is refused every time', async () => {
    const t = await deckWithImages()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const before = t.versionReads()
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
    const once = t.versionReads()
    expect(once).toBe(before + 1)
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
    expect((await t.visit(latest.token, t.hidden)).status).toBe(404)
    expect(t.versionReads()).toBe(once)
    await t.db
      .update(artifacts)
      .set({ deletedAt: NOW - 1, deletedBy: t.cast.owner })
      .where(eq(artifacts.id, t.deck))
    expect((await t.visit(latest.token, t.shown)).status).toBe(404)
  })

  // L11 (a): ほかのデッキの添付の ID と、どこにも無い ID は、同じ答え（ログインの経路でも、公開リンクでも、道具でも）。
  test('another deck’s image ID answers exactly like an ID that exists nowhere (read route, public link, slides_edit check)', async () => {
    const t = await deckWithImages()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'slides' })
    const foreign = await t.uploaded(other, 'only in the other deck')
    const nowhere = '0123456789abcdef0123456789abcdef'
    const pair = async (get: (ref: string) => Promise<Response>) => {
      const [a, b] = [await get(foreign), await get(nowhere)]
      expect(a.status).toBe(b.status)
      expect(await a.text()).toBe(await b.text())
      expect([...a.headers.keys()].sort()).toEqual([...b.headers.keys()].sort())
      return a.status
    }
    expect(await pair((ref) => t.read(t.deck, ref))).toBe(404)
    expect(await pair((ref) => t.read(t.deck, ref, t.cast.viewer))).toBe(404)
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const pinned = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner, pinnedVersion: t.v1 })
    expect(await pair((ref) => t.visit(latest.token, ref))).toBe(404)
    expect(await pair((ref) => t.visit(pinned.token, ref))).toBe(404)
    // ハッシュ 64 字で聞いても同じ。
    const foreignHash = await sha256HexOfBytes(png('only in the other deck'))
    const a = await t.visit(latest.token, foreignHash)
    const b = await t.visit(latest.token, 'f'.repeat(64))
    expect(a.status).toBe(b.status)
    expect(await a.text()).toBe(await b.text())
    // 道具の確かめ（slides_edit）でも、両方とも同じ attachment_not_found（routes/slides.test.ts）。
  })

  // L11 (b): 公開の中身の答えと、添付の経路が、同じ版を見る（最新のリンクと、固定の版のリンク）。中身の答え（スライド）は
  // TL-5 で作るので、ここでは、添付の経路が読む版の中身が、中身の答えと同じ選び方（COALESCE(固定の版, 今の版)）の版であること。
  test('the attachment route reads the same version the content answer shows, for a latest link and a pinned link', async () => {
    const t = await deckWithImages()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const pinned = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner, pinnedVersion: t.v1 })
    const keyOf = async (n: number) =>
      (
        await t.db
          .select({ key: versions.storageKey })
          .from(versions)
          .where(and(eq(versions.artifactId, t.deck), eq(versions.versionNo, n)))
      )[0]!.key
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
    expect(t.versionKeysRead()).toEqual([await keyOf(t.v2)])
    expect((await t.visit(pinned.token, t.shown)).status).toBe(200)
    expect(t.versionKeysRead()).toEqual([await keyOf(t.v2), await keyOf(t.v1)])
    // 版を足すと、最新のリンクは新しい版を見る（隠れた欄を見せ直した版）。固定のリンクは版1のまま。
    await t.edit(t.deck, (doc) => setLayout(doc, t.ids[1]!, 'image_right'))
    const v3 = await t.saveVersion(t.deck)
    expect((await t.visit(latest.token, t.hidden)).status).toBe(200)
    expect(t.versionKeysRead().at(-1)).toBe(await keyOf(v3))
    expect((await t.visit(pinned.token, t.gone)).status).toBe(200)
    // 中身の答えの道（GET /s/:token、JSON）と、同じ版の選び方: 版の番号は、判定（decideLink）の答えと合わないと 404。
    const [row] = await t.db
      .select({ current: artifacts.currentVersion })
      .from(artifacts)
      .where(eq(artifacts.id, t.deck))
    expect(row!.current).toBe(v3)
  })

  // L11 (c): 覚えている「見えている ID の組」の鍵は、サーバーが計算したハッシュだけ。版の中身が鍵と合わなければ、覚えない。
  test('the remembered shown set is keyed only by the server-checked content hash; a tampered version content is not trusted or remembered', async () => {
    const t = await deckWithImages()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const [v] = await t.db
      .select({ key: versions.storageKey })
      .from(versions)
      .where(and(eq(versions.artifactId, t.deck), eq(versions.versionNo, t.v2)))
    const real = new Uint8Array(await (await t.r2.get(v!.key))!.arrayBuffer())
    // 版の中身を、隠れた欄の画像を見せる中身にすり替える（R2 だけ。D1 のハッシュは元のまま）。
    const Y = await import('yjs')
    const fake = new Y.Doc()
    createDeck(fake, [{ layout: 'image_left', slots: { image: [img(t.hidden)] } }])
    await t.r2.put(v!.key, Y.encodeStateAsUpdate(fake))
    fake.destroy()
    expect((await t.visit(latest.token, t.hidden)).status).toBe(503)
    expect((await t.visit(latest.token, t.shown)).status).toBe(503)
    // 元に戻すと、元の中身で選ぶ（すり替えた中身は覚えていない）。
    await t.r2.put(v!.key, real)
    expect((await t.visit(latest.token, t.hidden)).status).toBe(404)
    expect((await t.visit(latest.token, t.shown)).status).toBe(200)
    // 鍵や道に何を入れても、覚えた組は引けない（道に入るのは印と添付の ID だけ。版のハッシュは D1 の行から）。
    const forged = await t.request('GET', `/s/${latest.token}/attachments/${t.hidden}?version=${'0'.repeat(64)}`)
    expect(forged.status).toBe(404)
  })

  test('restoring version 1 brings the deleted slide’s image back to the public link', async () => {
    const t = await deckWithImages()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    expect((await t.visit(latest.token, t.gone)).status).toBe(404)
    const res = await t.request('POST', `/api/artifacts/${t.deck}/versions/${t.v1}/restore`, {
      headers: { 'Content-Type': 'application/json' },
    })
    expect(res.status).toBe(201)
    const v3 = ((await res.json()) as { versionNo: number }).versionNo
    expect(await t.versionRefs(t.deck, v3)).toEqual(sorted([t.shown, t.hidden, t.gone]))
    for (const ref of [t.shown, t.hidden, t.gone]) expect((await t.visit(latest.token, ref)).status).toBe(200)
    // 下書きの行は、どれも残っている（消さない）。
    expect((await t.drafts(t.deck)).length).toBe(3)
  })

  test('a duplicate carries every image (hidden slot too) with the same IDs; the copy reads them', async () => {
    const t = await deckWithImages()
    const res = await t.request('POST', `/api/artifacts/${t.deck}/duplicate`, { as: t.cast.editor })
    expect(res.status).toBe(201)
    const copy = ((await res.json()) as { id: string }).id
    expect(await t.versionRefs(copy, 1)).toEqual(sorted([t.shown, t.hidden]))
    expect(sorted((await t.drafts(copy)).map((r) => attachmentIdOf(r.contentHash)))).toEqual(
      sorted([t.shown, t.hidden]),
    )
    const harness = t.roomFor(copy)
    const c = await harness.connect(t.cast.editor, { kind: 'slides' })
    await harness.settle()
    expect(readSlotNodes(c.doc, t.ids[0]!, 'image')[0]?.attrs?.attachment).toBe(t.shown)
    // 隠れた欄も写る（型を戻すと出る）。
    expect(readSlotNodes(c.doc, t.ids[1]!, 'image')[0]?.attrs?.attachment).toBe(t.hidden)
    await harness.close(c)
    expect((await t.read(copy, t.shown, t.cast.editor)).status).toBe(200)
    expect((await t.read(copy, t.hidden, t.cast.editor)).status).toBe(200)
    // 消したスライドの画像は、写しには来ない。
    expect((await t.read(copy, t.gone, t.cast.editor)).status).toBe(404)
  })

  test('purging the deck removes its attachment rows and the stored images no one else points at', async () => {
    const t = await deckWithImages()
    // 写しを1つ作る（`shown` と `hidden` の中身を指す）。`gone` は、このデッキだけが指す。
    const dup = await t.request('POST', `/api/artifacts/${t.deck}/duplicate`)
    expect(dup.status).toBe(201)
    await t.db
      .update(artifacts)
      .set({ deletedAt: NOW - TRASH_RETENTION_MS - 1, deletedBy: t.cast.owner })
      .where(eq(artifacts.id, t.deck))
    const outcome = await purgeArtifact(
      {
        db: t.db,
        bucket: t.r2 as unknown as R2Bucket,
        notifyPurged: async () => ({ delivered: true }),
        now: NOW,
      },
      { id: t.deck, orgId: t.cast.orgId },
      SYSTEM_ACTOR,
      'retention',
    )
    expect(outcome).toBe('purged')
    expect(await t.db.select().from(attachments).where(eq(attachments.artifactId, t.deck))).toEqual([])
    expect(await t.r2.get(contentKey(await sha256HexOfBytes(png('on a deleted slide'))))).toBeNull()
    expect(await t.r2.get(contentKey(await sha256HexOfBytes(png('shown'))))).not.toBeNull()
  })
})

describe('removing a deck image (T2b-5): the same rules as a document', () => {
  test('an image in a hidden slot still counts as used; an unused upload is removed; a version’s image is kept', async () => {
    const t = await fixture()
    const shown = await t.uploaded(t.deck, 'deck shown')
    const hidden = await t.uploaded(t.deck, 'deck hidden')
    const versioned = await t.uploaded(t.deck, 'deck versioned')
    const unused = await t.uploaded(t.deck, 'deck unused')
    let ids: string[] = []
    await t.edit(t.deck, (doc) => {
      ids = createDeck(doc, [
        { layout: 'image_left', slots: { title: [para('A')], image: [img(shown, 'a')] } },
        { layout: 'image_right', slots: { title: [para('B')], image: [img(hidden, 'b')] } },
        { layout: 'image_left', slots: { title: [para('C')], image: [img(versioned, 'c')] } },
      ])
    })
    await t.saveVersion(t.deck)
    await t.edit(t.deck, (doc) => {
      setLayout(doc, ids[1]!, 'content')
      deleteSlide(doc, ids[2]!)
    })
    const remove = (ref: string) => t.request('DELETE', `/api/artifacts/${t.deck}/attachments/${ref}`)
    const codeOf = async (res: Response) => ((await res.json()) as { error?: string }).error
    const r1 = await remove(hidden)
    expect(r1.status).toBe(409)
    expect(await codeOf(r1)).toBe('attachment_in_body')
    const r2 = await remove(shown)
    expect(r2.status).toBe(409)
    const r3 = await remove(versioned)
    expect(r3.status).toBe(409)
    expect(await codeOf(r3)).toBe('attachment_in_version')
    expect((await remove(unused)).status).toBe(200)
    expect((await t.read(t.deck, unused)).status).toBe(404)
    const listed = (await (await t.request('GET', `/api/artifacts/${t.deck}/attachments`)).json()) as {
      images: { id: string; inBody: boolean; inVersion: boolean }[]
    }
    expect(Object.fromEntries(listed.images.map((i) => [i.id, [i.inBody, i.inVersion]]))).toEqual({
      [shown]: [true, true],
      [hidden]: [true, true],
      [versioned]: [false, true],
    })
  })
})

describe('visibleSlideImageRefs', () => {
  test('reads only shown slots of live slides', async () => {
    const t = await fixture()
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const c = 'c'.repeat(32)
    await t.edit(t.deck, (doc) => {
      const ids = createDeck(doc, [
        { layout: 'image_left', slots: { image: [img(a)] } },
        { layout: 'content', slots: { title: [para('x')] } },
        { layout: 'image_right', slots: { image: [img(c)] } },
      ])
      setSlotNodes(doc, ids[1]!, 'image', [img(b)])
      deleteSlide(doc, ids[2]!)
    })
    const Y = await import('yjs')
    const bytes = Y.encodeStateAsUpdate(t.roomFor(t.deck).room.document)
    expect([...visibleSlideImageRefs(bytes)]).toEqual([a])
  })
})

// ---------------------------------------------------------------------------------------------
// 公開リンクの中身の答え（TL-5。SPEC v07 5.5 L4・L11 (b)）
// ---------------------------------------------------------------------------------------------

describe('the public content answer for a deck (TL-5)', () => {
  interface Slide {
    layout: string
    slots: { name: string; nodes: unknown[] }[]
  }
  interface View {
    title: string | null
    kind: string
    content: { type: string; slides: Slide[] }
  }
  const visitContent = async (t: Awaited<ReturnType<typeof fixture>>, token: string) => {
    const res = await t.request('GET', `/s/${token}`, { headers: { Accept: 'application/json' } })
    const text = await res.text()
    return { status: res.status, text, view: JSON.parse(text) as View }
  }
  const imagesIn = (view: View): string[] => {
    const out: string[] = []
    const walk = (nodes: unknown[]) => {
      for (const n of nodes as { type: string; attrs?: { attachment?: string }; content?: unknown[] }[]) {
        if (n.type === 'image' && n.attrs?.attachment) out.push(n.attrs.attachment.toLowerCase())
        if (n.content) walk(n.content)
      }
    }
    for (const s of view.content.slides) for (const slot of s.slots) walk(slot.nodes)
    return sorted(out)
  }

  /**
   * 版1: 表紙、2段（右に隠れる前の文）、画像の左、消す前のスライド。版1の後: 2段を1段に替えて右の欄を隠し、画像の左を
   * content に替えて画像を隠し、4枚めを消す。どの欄にも、外に出してはいけない印の文字を入れておく。
   */
  async function deckForContent() {
    const t = await fixture()
    const shown = await t.uploaded(t.deck, 'tl5 shown')
    const hidden = await t.uploaded(t.deck, 'tl5 hidden')
    const gone = await t.uploaded(t.deck, 'tl5 gone')
    let ids: string[] = []
    await t.edit(t.deck, (doc) => {
      ids = createDeck(doc, [
        { layout: 'title', slots: { title: [para('Cover')], subtitle: [para('Sub')] } },
        { layout: 'two_column', slots: { title: [para('Two')], body: [para('Left')], body2: [para('SECRET-RIGHT')] } },
        { layout: 'image_left', slots: { title: [para('Pic')], image: [img(hidden, 'h')], body: [para('Beside')] } },
        { layout: 'image_right', slots: { title: [para('SECRET-GONE')], image: [img(gone, 'g')] } },
        { layout: 'image_right', slots: { title: [para('Kept')], image: [img(shown, 's')] } },
      ])
      // 表紙の、型が見せない本文の欄（隠れた欄）。
      setSlotNodes(doc, ids[0]!, 'body', [para('SECRET-COVER-BODY')])
    })
    const v1 = await t.saveVersion(t.deck)
    await t.edit(t.deck, (doc) => {
      setLayout(doc, ids[1]!, 'content')
      setLayout(doc, ids[2]!, 'content')
      deleteSlide(doc, ids[3]!)
    })
    const v2 = await t.saveVersion(t.deck)
    return { ...t, shown, hidden, gone, ids, v1, v2 }
  }

  test('only live slides, only the slots the layout shows; no hidden or deleted text, no IDs (L4)', async () => {
    const t = await deckForContent()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const { status, text, view } = await visitContent(t, latest.token)
    expect(status).toBe(200)
    expect(view.kind).toBe('slides')
    expect(view.content.type).toBe('slides')
    expect(view.content.slides.map((s) => s.layout)).toEqual(['title', 'content', 'content', 'image_right'])
    expect(view.content.slides.map((s) => s.slots.map((x) => x.name))).toEqual([
      ['title', 'subtitle'],
      ['title', 'body'],
      ['title', 'body'],
      ['title', 'body', 'image'],
    ])
    for (const secret of ['SECRET-RIGHT', 'SECRET-GONE', 'SECRET-COVER-BODY', t.hidden, t.gone]) {
      expect(text).not.toContain(secret)
    }
    // スライドの ID、欄のタブの ID、ブロックの ID、順の印、隠れた欄の名前・数は出さない。
    for (const id of t.ids) expect(text).not.toContain(id)
    for (const word of ['"id"', '"order"', '"rev"', '"hidden"', '"deleted"', '"number"'])
      expect(text).not.toContain(word)
    expect(imagesIn(view)).toEqual([t.shown])
  })

  test('a pinned link shows that version: every slide it had, in its layouts', async () => {
    const t = await deckForContent()
    const pinned = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner, pinnedVersion: t.v1 })
    const { status, text, view } = await visitContent(t, pinned.token)
    expect(status).toBe(200)
    expect(view.content.slides.map((s) => s.layout)).toEqual([
      'title',
      'two_column',
      'image_left',
      'image_right',
      'image_right',
    ])
    expect(text).toContain('SECRET-RIGHT')
    expect(text).toContain('SECRET-GONE')
    // 版1でも、表紙の型が見せない欄は出ない。
    expect(text).not.toContain('SECRET-COVER-BODY')
    expect(imagesIn(view)).toEqual(sorted([t.shown, t.hidden, t.gone]))
  })

  test('changes after the last version do not show (the latest link shows the last version)', async () => {
    const t = await deckForContent()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    await t.edit(t.deck, (doc) => setSlotNodes(doc, t.ids[0]!, 'title', [para('UNSAVED-EDIT')]))
    const { text } = await visitContent(t, latest.token)
    expect(text).not.toContain('UNSAVED-EDIT')
    expect(text).toContain('Cover')
  })

  // L11 (b): 中身の答えに出る画像と、添付の経路が出す画像は、同じ版の同じ組（最新のリンクと、固定の版のリンクの両方）。
  test('the content answer and the attachment route see the same version, for a latest and a pinned link', async () => {
    const t = await deckForContent()
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const pinned = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner, pinnedVersion: t.v1 })
    const all = sorted([t.shown, t.hidden, t.gone])
    for (const link of [latest, pinned]) {
      const inContent = imagesIn((await visitContent(t, link.token)).view)
      const served: string[] = []
      for (const ref of all) if ((await t.visit(link.token, ref)).status === 200) served.push(ref)
      expect(served).toEqual(inContent)
    }
    // 新しい版を足すと、最新のリンクだけが新しい版へ移り、固定のリンクはそのまま（両方の道で）。
    await t.edit(t.deck, (doc) => setLayout(doc, t.ids[2]!, 'image_left'))
    await t.saveVersion(t.deck)
    const now = imagesIn((await visitContent(t, latest.token)).view)
    expect(now).toEqual(sorted([t.shown, t.hidden]))
    expect((await t.visit(latest.token, t.hidden)).status).toBe(200)
    expect(imagesIn((await visitContent(t, pinned.token)).view)).toEqual(all)
  })

  test('an empty deck answers with an empty list; a revoked or trashed deck answers 404 like any link', async () => {
    const t = await fixture()
    await t.edit(t.deck, (doc) => {
      createDeck(doc, [])
    })
    await t.saveVersion(t.deck)
    const latest = await seedLinkShare(t.db, { artifactId: t.deck, createdBy: t.cast.owner })
    const empty = await visitContent(t, latest.token)
    expect(empty.status).toBe(200)
    expect(empty.view.content).toEqual({ type: 'slides', slides: [], theme: {}, css: '' })
    const unknown = await t.request('GET', '/s/tok_nothing', { headers: { Accept: 'application/json' } })
    await t.db
      .update(artifacts)
      .set({ deletedAt: NOW - 1, deletedBy: t.cast.owner })
      .where(eq(artifacts.id, t.deck))
    const trashed = await t.request('GET', `/s/${latest.token}`, { headers: { Accept: 'application/json' } })
    expect(trashed.status).toBe(404)
    expect(await trashed.json()).toEqual(await unknown.json())
  })
})
