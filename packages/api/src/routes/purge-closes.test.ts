// fix 58（仕様設計の決め）: 完全に消す最初の回で、その文書は、だれからも開けなくなる。物が多くて途中で止まって
// いる間（削除中の印と続きの位置だけが残っている間）も、中身を読める道が残らない。
// 見る道: 一覧・ごみ箱・1件の読み・戻す・版の一覧・共有の一覧・コメント・出来事・部屋の入場券・公開リンク（本文と添付）。
// T1-11（直しの一覧 65）で足した道: 複製、版の中身を使う道（版から戻す・手で写す）、MCP の道具（list_artifacts・
// get_artifact・list_versions・get_events・set_sharing の list）。段1の API には、版の中身をそのまま返す経路は無い
// （中身が出るのは公開リンクと部屋だけ。どちらも上で見ている）。
// 本物の経路（createArtifactRoutes ほか）を、手元の SQLite（本物の移行）と偽の R2 に載せる。時刻は固定。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, attachments, versions } from '../db/schema'
import { seedArtifact, seedAttachment, seedCast, seedLinkShare, seedShare, seedVersion } from '../db/seed'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import {
  TRASH_RETENTION_MS,
  expediteStatement,
  purgeArtifact,
  purgeDueArtifacts,
  requestPurgeWhere,
} from '../lib/trash'
import { SYSTEM_ACTOR } from '../db/actor'
import { seedApiKey } from '../db/seed'
import { type McpCaller, type ToolContext, runTool } from '../mcp/tool'
import { STAGE1_TOOLS } from '../mcp/tools'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { createArtifactRoutes } from './artifacts'
import { comments } from './comments'
import { events } from './events'
import { createPublicRoutes } from './public'
import { createRoomRoutes } from './room'
import { createShareRoutes } from './shares'
import { createVersionRoutes } from './versions'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const ORIGIN = 'https://app.example.com'

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const doc = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, title: 'Plan' })
  // 版 8 個（どれも中身が R2 にある）と、版 1 の添付、公開リンク（版 1 に固定）、指名と組織あての共有。
  for (let i = 0; i < 8; i++) await seedVersion(db, { artifactId: doc })
  const versionRows = await db.select().from(versions).where(eq(versions.artifactId, doc))
  for (const v of versionRows) await r2.put(v.storageKey, new Uint8Array([1]))
  const bytes = new TextEncoder().encode('picture')
  const hash = await sha256HexOfBytes(bytes)
  await seedAttachment(db, {
    artifactId: doc,
    versionNo: 1,
    contentHash: hash,
    mediaType: 'image/png',
    sizeBytes: bytes.length,
  })
  await r2.put(contentKey(hash), bytes)
  const { token } = await seedLinkShare(db, { artifactId: doc, createdBy: cast.owner, pinnedVersion: 1 })
  await seedShare(db, { artifactId: doc, createdBy: cast.owner, userId: cast.editor, role: 'editor' })
  await seedShare(db, { artifactId: doc, createdBy: cast.owner, orgId: cast.orgId, role: 'viewer' })

  const allow = { limit: async () => ({ success: true }) }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    FILES: r2,
    RL_WRITE: allow,
    RL_PUBLIC: allow,
    RL_ROOM_TICKET: allow,
    // テスト用の値（秘密ではない）。入場券を作れる長さにしてある。
    ROOM_TICKET_SECRET: 'test-room-ticket-value-for-the-purge-test-0123456789abcdef',
  } as unknown as AppEnv['Bindings']

  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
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
  app.route(
    '/api',
    createArtifactRoutes({
      now: () => NOW,
      notifyRoom: async () => ({ delivered: true, status: 200 }),
      // 複製の前の写し（直し L）の、部屋の代わり。版があれば「変わっていない」、無ければ自動の写しを1つ作る。
      requestSnapshot: async (_env, id) => {
        const rows = await db.select().from(versions).where(eq(versions.artifactId, id))
        if (rows.length > 0) return { ok: true, unchanged: true, rev: 1 }
        const versionNo = await seedVersion(db, {
          artifactId: id,
          trigger: 'auto',
          actorVia: 'system',
          actorUserId: null,
        })
        return { ok: true, versionNo, rev: versionNo }
      },
    }),
  )
  app.route(
    '/api',
    createVersionRoutes({
      now: () => NOW,
      requestSnapshot: async () => {
        throw new Error('not used')
      },
    }),
  )
  app.route('/api', createShareRoutes())
  app.route('/api', createRoomRoutes())
  app.route('/api', comments)
  app.route('/api', events)

  let n = 0
  const as = (userId: string) => async (method: string, path: string, body?: unknown) => {
    const name = String(++n)
    people.set(name, { via: 'session', userId, loginProvider: 'access' })
    try {
      return await app.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'X-Fixture-Person': name, Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env,
      )
    } finally {
      people.delete(name)
    }
  }
  const visit = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { Accept: 'application/json' } }, env)
  const listed = async (userId: string, path: string) => {
    const res = await as(userId)('GET', path)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items: { id: string }[] }
    return body.items.map((i) => i.id)
  }
  /** MCP の道具を、その人の API キー（読む・書く・共有）で呼ぶ。答えは、断りなら JSON、成功なら枠つきの文。 */
  const tool = async (userId: string, name: string, args: Record<string, unknown>) => {
    const definition = STAGE1_TOOLS.find((t) => t.name === name)
    if (!definition) throw new Error(`no tool ${name}`)
    const credentialId = await seedApiKey(db, {
      userId,
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
      createdAt: NOW - DAY,
    })
    const caller: McpCaller = {
      via: 'api_key',
      userId,
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
      credentialId,
    }
    const ctx: ToolContext = { caller, db, env, origin: ORIGIN, now: () => NOW, settleMs: 0 }
    const result = await runTool(definition, definition.input.parse(args), ctx)
    const text = result.content[0]?.text ?? ''
    // 断りは JSON。成功は、枠つきの文（mcp/untrusted.ts）なので、文のまま返す。
    return { isError: result.isError === true, body: (result.isError ? JSON.parse(text) : text) as unknown }
  }
  return { db, cast, r2, doc, hash, token, as, visit, listed, versionRows, tool }
}

describe('a purge closes the item to everyone from its first run, even while it is stopped part-way (fix 58)', () => {
  for (const reason of ['retention', 'owner'] as const) {
    test(`${reason}: nobody can list, open, restore, read versions, comments, events, shares, enter the room or use the link`, async () => {
      const t = await setup()
      const { doc } = t
      const readers = [t.cast.owner, t.cast.editor, t.cast.member]

      // 前: 開ける（道が生きていることを先に確かめる。空振りのテストにしない）。
      for (const who of readers) {
        expect((await t.as(who)('GET', `/artifacts/${doc}`)).status).toBe(200)
        expect(await t.listed(who, '/artifacts?limit=100')).toContain(doc)
      }
      expect((await t.as(t.cast.editor)('GET', `/artifacts/${doc}/versions`)).status).toBe(200)
      expect((await t.as(t.cast.editor)('POST', `/artifacts/${doc}/room-ticket`, {})).status).toBe(200)
      expect((await t.visit(`/s/${t.token}/attachments/${t.hash}`)).status).toBe(200)
      // MCP の道具も、前は読める（空振りのテストにしない）。
      expect((await t.tool(t.cast.editor, 'get_artifact', { id: doc })).isError).toBe(false)
      expect((await t.tool(t.cast.editor, 'list_versions', { id: doc })).isError).toBe(false)
      expect(JSON.stringify((await t.tool(t.cast.editor, 'list_artifacts', {})).body)).toContain(doc)

      const deps = {
        db: t.db,
        bucket: t.r2 as unknown as R2Bucket,
        notifyPurged: async () => ({ delivered: true }),
        now: NOW,
      }
      if (reason === 'retention') {
        // ごみ箱に入れて31日たった。最初の定期実行が、予算が小さく途中で止まる。
        await t.db
          .update(artifacts)
          .set({ deletedAt: NOW - TRASH_RETENTION_MS - DAY, deletedBy: t.cast.owner })
          .where(eq(artifacts.id, doc))
        const report = await purgeDueArtifacts(deps, SYSTEM_ACTOR, { budget: 12, pageSize: 2 })
        expect(report.partial).toEqual([doc])
      } else {
        // ごみ箱に入れて1日。持ち主には、ごみ箱の一覧に見え、戻せる（空振りのテストにしない）。
        await t.db
          .update(artifacts)
          .set({ deletedAt: NOW - DAY, deletedBy: t.cast.owner })
          .where(eq(artifacts.id, doc))
        expect(await t.listed(t.cast.owner, '/trash')).toContain(doc)
        // 持ち主の「完全に削除」（経路と同じ印付け）→ 最初の回が、予算が小さく途中で止まる。
        await expediteStatement(t.db, requestPurgeWhere(doc, t.cast.owner))
        const owner = {
          actorVia: 'session',
          actorUserId: t.cast.owner,
          actorCredentialId: null,
          requestedBy: null,
        } as const
        expect(
          await purgeArtifact(deps, { id: doc, orgId: t.cast.orgId }, owner, 'owner', { maxCalls: 6, pageSize: 2 }),
        ).toBe('partial')
      }
      // 途中: 行も、R2 の中身の一部も、まだ残っている。
      const [row] = await t.db.select().from(artifacts).where(eq(artifacts.id, doc))
      expect(row?.purgeProgress).not.toBeNull()
      const left = await Promise.all(t.versionRows.map(async (v) => (await t.r2.head(v.storageKey)) !== null))
      expect(left.some(Boolean)).toBe(true)

      // それでも、だれも開けない。
      const everyone = [...readers, t.cast.admin, t.cast.orgOwner, t.cast.commenter, t.cast.viewer]
      for (const who of everyone) {
        const call = t.as(who)
        expect(await t.listed(who, '/artifacts?limit=100')).not.toContain(doc)
        expect(await t.listed(who, '/trash')).not.toContain(doc)
        for (const [method, path, body] of [
          ['GET', `/artifacts/${doc}`],
          ['POST', `/artifacts/${doc}/restore`, {}],
          ['GET', `/artifacts/${doc}/versions`],
          ['GET', `/artifacts/${doc}/shares`],
          ['GET', `/artifacts/${doc}/threads`],
          ['GET', `/artifacts/${doc}/events`],
          ['POST', `/artifacts/${doc}/room-ticket`, {}],
          // T1-11（直しの一覧 65）
          ['POST', `/artifacts/${doc}/duplicate`, {}],
          ['POST', `/artifacts/${doc}/versions/1/restore`, {}],
          ['POST', `/artifacts/${doc}/versions`, {}],
        ] as const) {
          const res = await call(method, path, body)
          expect({ who, method, path, status: res.status }).toEqual({ who, method, path, status: 404 })
        }
        // MCP の道具: 1件の読み・版の一覧・出来事・共有の一覧は not_found。一覧と「全部の出来事」に出てこない。
        for (const [name, args] of [
          ['get_artifact', { id: doc }],
          ['list_versions', { id: doc }],
          ['get_events', { artifactId: doc }],
          ['set_sharing', { id: doc, action: 'list' }],
        ] as const) {
          const { isError, body } = await t.tool(who, name, args)
          expect({ who, name, isError, error: (body as { error?: string } | null)?.error }).toEqual({
            who,
            name,
            isError: true,
            error: 'not_found',
          })
        }
        for (const [name, args] of [
          ['list_artifacts', {}],
          ['get_events', {}],
        ] as const) {
          const { isError, body } = await t.tool(who, name, args)
          expect(isError).toBe(false)
          expect(JSON.stringify(body)).not.toContain(doc)
        }
      }
      // 公開リンク: 本文も添付も「使えません」。
      expect((await t.visit(`/s/${t.token}`)).status).toBe(404)
      expect((await t.visit(`/s/${t.token}/attachments/${t.hash}`)).status).toBe(404)
    })
  }
})

describe('fix 64 (b): no attachment is added to the item, or from it, while it is being purged', () => {
  // 段1で添付の行を足すのは複製だけ（lib/trash.fix64.test.ts がソースで見張る）。複製が削除中の文書を元に
  // できれば、写しの添付が、消し終えた R2 の中身を指しうる。消している間の複製は断られ、行は増えない。
  test('duplicating an item in the middle of a purge is refused and adds no attachment row; the purge then removes its bytes', async () => {
    const t = await setup()
    const { doc } = t
    const deps = {
      db: t.db,
      bucket: t.r2 as unknown as R2Bucket,
      notifyPurged: async () => ({ delivered: true }),
      now: NOW,
    }
    // 今の版（複製が写す版）に添付を1つ付ける。
    const [{ current }] = await t.db
      .select({ current: artifacts.currentVersion })
      .from(artifacts)
      .where(eq(artifacts.id, doc))
    const bytes = new TextEncoder().encode('picture of the current version')
    const hash = await sha256HexOfBytes(bytes)
    await seedAttachment(t.db, {
      artifactId: doc,
      versionNo: current,
      contentHash: hash,
      mediaType: 'image/png',
      sizeBytes: bytes.length,
    })
    await t.r2.put(contentKey(hash), bytes)
    // 前: 複製できる（空振りのテストにしない）。写しの添付は、同じ中身を指す。
    const before = await t.as(t.cast.owner)('POST', `/artifacts/${doc}/duplicate`, {})
    expect(before.status).toBe(201)
    const copy = ((await before.json()) as { id: string }).id
    const rowsOf = async () =>
      (await t.db.select().from(attachments).where(eq(attachments.contentHash, hash))).map((a) => a.artifactId)
    // 写しは、版1の行と下書きの行（T2a-7）の2つ。
    expect((await rowsOf()).sort()).toEqual([copy, copy, doc].sort())
    // 写しを消して、元だけが指す中身にする（写しが指していると、元を消しても中身は残る）。
    await t.db.delete(artifacts).where(eq(artifacts.id, copy))
    expect(await rowsOf()).toEqual([doc])

    // 持ち主の「完全に削除」→ 最初の回が、予算が小さく途中で止まる。
    await t.db
      .update(artifacts)
      .set({ deletedAt: NOW - DAY, deletedBy: t.cast.owner })
      .where(eq(artifacts.id, doc))
    await expediteStatement(t.db, requestPurgeWhere(doc, t.cast.owner))
    const owner = {
      actorVia: 'session',
      actorUserId: t.cast.owner,
      actorCredentialId: null,
      requestedBy: null,
    } as const
    expect(
      await purgeArtifact(deps, { id: doc, orgId: t.cast.orgId }, owner, 'owner', { maxCalls: 6, pageSize: 2 }),
    ).toBe('partial')

    // 消している間: だれの複製も断られ、添付の行は増えない。
    for (const who of [t.cast.owner, t.cast.editor, t.cast.admin, t.cast.orgOwner]) {
      const res = await t.as(who)('POST', `/artifacts/${doc}/duplicate`, {})
      expect({ who, status: res.status }).toEqual({ who, status: 404 })
    }
    expect(await rowsOf()).toEqual([doc])

    // 続きの回が消し終える。中身は R2 から消え、指す行も残らない。
    expect(await purgeArtifact(deps, { id: doc, orgId: t.cast.orgId }, owner, 'owner')).toBe('purged')
    expect(await rowsOf()).toEqual([])
    expect(await t.r2.head(contentKey(hash))).toBeNull()
  })
})
