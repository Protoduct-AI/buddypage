// TD-2（SPEC_files の S9）: ファイルのブロック（`[名前](attachment:ID)`）が指す添付が、画像と同じに動く。
// 版の写し（残る）・版に戻す・複製（写る）・取り消しと片づけ（使っている間は消えない）・ごみ箱・完全に消す・退会（消える）。
// attachments.test.ts の画像のテストと同じ組み立て（経路 → D1（bun:sqlite）と R2（偽物）、偽の実行環境に載せた本物の部屋）。
// 中身は PNG の頭のバイト列を使う（TD-1 の上げる経路はまだ無い。節の種類だけで動きが決まることを見る）。
//
// 「古い画面」: ファイルを知らない画面（y-tiptap は知らない節を消す。@app/editor の test/files.test.ts）は、決まりの版 3
// を名乗るので、版 4 の部屋は中身を送らずに閉じる（門は TE-0。ファイルは版 4。SPEC_doc_rich_v01 10.1）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { docModel, listTabs, readMarkdown, tabBody } from '@app/editor'
import { DOC_EDITOR_RULES, DOC_RULES } from '@app/shared'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { SYSTEM_ACTOR } from '../db/actor'
import { onError } from '../db/client'
import { artifacts, attachments } from '../db/schema'
import { seedArtifact, seedCast, seedLinkShare } from '../db/seed'
import { attachmentIdOf, attachmentRefsIn } from '../lib/attachments'
import { contentKey, PURGE_CLAIMED, sha256HexOfBytes } from '../lib/storage'
import { purgeArtifact } from '../lib/trash'
import { securityHeaders } from '../middleware/security-headers'
import { writeFreeze } from '../middleware/write-freeze'
import { readDocContent } from '../doc/read/tabs'
import type { RoomTuning } from '../room/room'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createArtifactRoutes } from './artifacts'
import { createAttachmentRoutes } from './attachments'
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
const bytesOf = (tag: string) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(tag)])
const sorted = (xs: string[]) => [...xs].sort()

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
  app.route('/s', createPublicRoutes({ now: () => NOW, bucket: () => r2 as unknown as R2Bucket }))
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
  const json = { 'Content-Type': 'application/json' }
  async function uploaded(id: string, tag: string, as?: string): Promise<string> {
    const res = await request('POST', `/api/artifacts/${id}/attachments`, {
      body: bytesOf(tag),
      as,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }
  const read = (id: string, ref: string, as?: string) =>
    request('GET', `/api/artifacts/${id}/attachments/${ref}`, { as })
  /** 人が部屋につないで、文書の頭に Markdown のブロックを入れる。 */
  async function write(id: string, markdown: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId, { rules: DOC_EDITOR_RULES })
    const root = tabBody(client.doc, listTabs(client.doc)[0]!.id)
    const read = readMarkdown(markdown)
    expect(read.problems).toEqual([])
    docModel.insert(root, 0, read.nodes)
    await harness.settle()
    await harness.close(client)
  }
  /** 人が部屋につないで、その添付を指すファイルのブロックを全部消す。 */
  async function removeFile(id: string, ref: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId, { rules: DOC_EDITOR_RULES })
    const root = tabBody(client.doc, listTabs(client.doc)[0]!.id)
    const blocks = docModel.blocks(root)
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i]!.nodeName === 'file' && blocks[i]!.getAttribute('attachment') === ref) root.delete(i, 1)
    }
    await harness.settle()
    await harness.close(client)
  }
  async function saveVersion(id: string): Promise<number> {
    const res = await request('POST', `/api/artifacts/${id}/versions`, { headers: json })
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
  const allRows = (id: string) => db.select().from(attachments).where(eq(attachments.artifactId, id))
  const fileBlocks = (id: string) =>
    docModel
      .blocks(tabBody(roomFor(id).room.document, listTabs(roomFor(id).room.document)[0]!.id))
      .filter((b) => b.nodeName === 'file')
      .map((b) => b.getAttribute('attachment'))
  return {
    db,
    cast,
    r2,
    roomFor,
    request,
    json,
    uploaded,
    read,
    write,
    removeFile,
    saveVersion,
    versionRefs,
    drafts,
    allRows,
    fileBlocks,
  }
}

describe('S9: versions carry the attachments of file blocks, like images', () => {
  test('each version gets the files in its content; removed ones do not carry over; restore brings them back', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'file A')
    const b = await t.uploaded(t.cast.doc, 'image B')
    await t.write(t.cast.doc, `[報告書.pdf](attachment:${a})`)
    expect(attachmentRefsIn(t.roomFor(t.cast.doc).room.document)).toEqual([a])
    const v1 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v1)).toEqual([a])
    // 画像とファイルが並んでも、両方。
    await t.write(t.cast.doc, `![絵](attachment:${b})`)
    const v2 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v2)).toEqual(sorted([a, b]))
    await t.removeFile(t.cast.doc, a)
    const v3 = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v3)).toEqual([b])
    // 版1に戻すと、ファイルが中身に戻り、新しい版に行が付く。
    const restored = await t.request('POST', `/api/artifacts/${t.cast.doc}/versions/${v1}/restore`, {
      headers: t.json,
    })
    expect(restored.status).toBe(201)
    const v4 = ((await restored.json()) as { versionNo: number }).versionNo
    expect(await t.versionRefs(t.cast.doc, v4)).toEqual([a])
    expect(t.fileBlocks(t.cast.doc)).toEqual([a])
    // 下書きの行は、消したファイルの分も残る。
    expect((await t.drafts(t.cast.doc)).length).toBe(2)
  })

  test('the automatic version (the room alarm) carries them too', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'auto file')
    await t.write(t.cast.doc, `[auto.mp4](attachment:${a})`)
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

  test('a file inside text (only its name is kept) and a file ID of another document give nothing', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const mine = await t.uploaded(t.cast.doc, 'mine')
    const foreign = await t.uploaded(other, 'not yours')
    await t.write(t.cast.doc, `see [mine](attachment:${mine}) here\n\n[stolen](attachment:${foreign})`)
    const v = await t.saveVersion(t.cast.doc)
    expect(await t.versionRefs(t.cast.doc, v)).toEqual([])
    expect((await t.read(t.cast.doc, foreign)).status).toBe(404)
  })

  test('a public link returns the attachments of file blocks in its version only (pinned and latest)', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'public A')
    const b = await t.uploaded(t.cast.doc, 'public B')
    await t.write(t.cast.doc, `[a.pdf](attachment:${a})`)
    const v1 = await t.saveVersion(t.cast.doc)
    await t.write(t.cast.doc, `[b.zip](attachment:${b})`)
    await t.removeFile(t.cast.doc, a)
    await t.saveVersion(t.cast.doc)
    const pinned = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner, pinnedVersion: v1 })
    const latest = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    const visit = (token: string, key: string) => t.request('GET', `/s/${token}/attachments/${key}`)
    const first = await visit(pinned.token, a)
    expect(first.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(bytesOf('public A'))
    expect((await visit(pinned.token, b)).status).toBe(404)
    expect((await visit(latest.token, b)).status).toBe(200)
    expect((await visit(latest.token, a)).status).toBe(404)
  })
})

describe('S9: a duplicate shows the files', () => {
  test('the copy points at its own rows with the same IDs; its room, read route and public link show them', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'copied file')
    await t.write(t.cast.doc, `[copied.pdf](attachment:${a})\n\nsome text`)
    const res = await t.request('POST', `/api/artifacts/${t.cast.doc}/duplicate`, { as: t.cast.viewer })
    expect(res.status).toBe(201)
    const copy = ((await res.json()) as { id: string }).id
    expect(await t.versionRefs(copy, 1)).toEqual([a])
    expect((await t.drafts(copy)).map((r) => attachmentIdOf(r.contentHash))).toEqual([a])
    const opened = await t.roomFor(copy).connect(t.cast.viewer, { rules: DOC_EDITOR_RULES })
    await t.roomFor(copy).settle()
    const content = readDocContent(opened.doc)
    expect(content.tabs[0]!.nodes.find((n) => n.type === 'file')?.attrs).toMatchObject({
      attachment: a,
      name: 'copied.pdf',
    })
    await t.roomFor(copy).close(opened)
    expect((await t.read(copy, a, t.cast.viewer)).status).toBe(200)
    // 元を消しても（行が消えても）、写しは自分の行で読める。公開リンクにも出る。
    await t.db.delete(artifacts).where(eq(artifacts.id, t.cast.doc))
    expect((await t.read(copy, a, t.cast.viewer)).status).toBe(200)
    const link = await seedLinkShare(t.db, { artifactId: copy, createdBy: t.cast.viewer })
    expect((await t.request('GET', `/s/${link.token}/attachments/${a}`)).status).toBe(200)
  })
})

describe('S9: removal and cleanup keep files that the content or a version uses', () => {
  const remove = (t: Awaited<ReturnType<typeof fixture>>, ref: string) =>
    t.request('DELETE', `/api/artifacts/${t.cast.doc}/attachments/${ref}`)
  const cleanup = (t: Awaited<ReturnType<typeof fixture>>) =>
    t.request('POST', `/api/artifacts/${t.cast.doc}/attachments/cleanup`)

  test('in the content: 409 attachment_in_body; in a saved version only: 409 attachment_in_version; cleanup keeps both', async () => {
    const t = await fixture()
    const body = await t.uploaded(t.cast.doc, 'in body')
    const kept = await t.uploaded(t.cast.doc, 'in version')
    const loose = await t.uploaded(t.cast.doc, 'unused')
    await t.write(t.cast.doc, `[body.pdf](attachment:${body})\n\n[kept.pdf](attachment:${kept})`)
    await t.saveVersion(t.cast.doc)
    await t.removeFile(t.cast.doc, kept)
    await t.saveVersion(t.cast.doc)
    const inBody = await remove(t, body)
    expect(inBody.status).toBe(409)
    expect(((await inBody.json()) as { error: string }).error).toBe('attachment_in_body')
    const inVersion = await remove(t, kept)
    expect(inVersion.status).toBe(409)
    expect(((await inVersion.json()) as { error: string }).error).toBe('attachment_in_version')
    // 片づけは、どこからも使われていないものだけを消す。
    const swept = await cleanup(t)
    expect(swept.status).toBe(200)
    expect(((await swept.json()) as { removed: string[] }).removed).toEqual([loose])
    expect(sorted((await t.drafts(t.cast.doc)).map((r) => attachmentIdOf(r.contentHash)))).toEqual(sorted([body, kept]))
    // 一覧は、本文が使っているかを、ファイルにも答える。
    const list = await t.request('GET', `/api/artifacts/${t.cast.doc}/attachments`)
    const items = ((await list.json()) as { images: { id: string; inBody: boolean }[] }).images
    expect(items.find((i) => i.id === body)?.inBody).toBe(true)
    expect(items.find((i) => i.id === kept)?.inBody).toBe(false)
  })
})

describe('S9: trash, purge and account deletion', () => {
  test('in the trash the file does not read; restored from the trash it reads again', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'trashed')
    await t.write(t.cast.doc, `[t.pdf](attachment:${a})`)
    await t.saveVersion(t.cast.doc)
    expect((await t.request('DELETE', `/api/artifacts/${t.cast.doc}`)).status).toBe(200)
    expect((await t.read(t.cast.doc, a)).status).toBe(404)
    expect((await t.request('POST', `/api/artifacts/${t.cast.doc}/restore`, { headers: t.json })).status).toBe(200)
    expect((await t.read(t.cast.doc, a)).status).toBe(200)
    expect(t.fileBlocks(t.cast.doc)).toEqual([a])
  })

  test('purged by the owner: the rows and the R2 content go; a copy keeps the shared content', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'purged')
    const only = await t.uploaded(t.cast.doc, 'only here')
    await t.write(t.cast.doc, `[a.pdf](attachment:${a})\n\n[only.pdf](attachment:${only})`)
    await t.saveVersion(t.cast.doc)
    const dup = await t.request('POST', `/api/artifacts/${t.cast.doc}/duplicate`)
    expect(dup.status).toBe(201)
    const copy = ((await dup.json()) as { id: string }).id
    await t.removeFile(copy, only)
    expect((await t.request('DELETE', `/api/artifacts/${t.cast.doc}`)).status).toBe(200)
    expect((await t.request('DELETE', `/api/trash/${t.cast.doc}`)).status).toBe(202)
    expect(await t.allRows(t.cast.doc)).toEqual([])
    // 写しが指す中身（写しの行がある）は残る。写しにも行がある中身も、写しが片づけるまでは残る。
    expect(await t.r2.get(contentKey(await sha256HexOfBytes(bytesOf('purged'))))).not.toBeNull()
    expect((await t.read(copy, a)).status).toBe(200)
  })

  test('account deletion (the same purgeArtifact path, reason "account"): rows and R2 content of the document go', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'account file')
    await t.write(t.cast.doc, `[a.pdf](attachment:${a})`)
    await t.saveVersion(t.cast.doc)
    expect((await t.allRows(t.cast.doc)).length).toBe(2)
    // 退会の完全削除（lib/account-deletion.ts の purgeAccount）は、対象の文書に PURGE_CLAIMED を入れてから、
    // purgeArtifact(…, 'account') を呼ぶ。同じ順で呼ぶ。
    await t.db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, t.cast.doc))
    const outcome = await purgeArtifact(
      {
        db: t.db,
        bucket: t.r2 as unknown as R2Bucket,
        notifyPurged: async () => ({ delivered: true }),
        now: NOW,
      },
      { id: t.cast.doc, orgId: t.cast.orgId },
      SYSTEM_ACTOR,
      'account',
    )
    expect(outcome).toBe('purged')
    expect(await t.allRows(t.cast.doc)).toEqual([])
    expect(await t.r2.get(contentKey(await sha256HexOfBytes(bytesOf('account file'))))).toBeNull()
  })
})

describe('an old screen that does not know file blocks (rules 3) is kept out by the gate (TE-0)', () => {
  test('a screen on rules 3 is closed before it gets the content, so it cannot delete the file block', async () => {
    const t = await fixture()
    const a = await t.uploaded(t.cast.doc, 'old screen')
    await t.write(t.cast.doc, `[x.pdf](attachment:${a})\n\nafter`)
    expect(t.fileBlocks(t.cast.doc)).toEqual([a])
    // 古い画面（版 3 の束。ファイルを知らず、y-tiptap が描けない節を Yjs から消す。@app/editor の test/files.test.ts
    // 「古い画面」）は、部屋の版（4）より古いので、中身を受け取らずに閉じられる。消しを送れない。
    expect(DOC_EDITOR_RULES).toBe(4)
    const harness = t.roomFor(t.cast.doc)
    const old = await harness.connect(t.cast.editor, { rules: DOC_EDITOR_RULES - 1 })
    expect(old.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: false, canEdit: false })
    expect(old.closeCode).not.toBeNull()
    expect(listTabs(old.doc)).toEqual([])
    expect(t.fileBlocks(t.cast.doc)).toEqual([a])
    expect(attachmentRefsIn(harness.room.document)).toEqual([a])
  })
})
