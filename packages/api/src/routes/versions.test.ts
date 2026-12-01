// 版の経路（routes/versions.ts。T1-7a）のテスト。
// 経路 → `requestSnapshot` → 部屋（偽の実行環境に載せた本物の部屋）→ snapshot.ts → D1（bun:sqlite）と R2（偽物）、
// を通しで動かす。「誰か」は、本体のログインの門を通った後の値として入れる（T1-5a のテストと同じ形）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { ApiKeyScope, OAuthScope } from '@app/shared'
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, shares, users, versions as versionsTable } from '../db/schema'
import { seedApiKey, seedCast, seedLinkShare, seedOAuthGrant, seedVersion } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { type SnapshotBucket, type SnapshotRequest, requestSnapshot, snapshotIo } from '../room/snapshot'
import type { RoomTuning } from '../room/room'
import { countStructs } from '../room/structs'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createVersionRoutes } from './versions'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

async function fixture(o: { tuning?: Partial<RoomTuning> } = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const rooms = new Map<string, RoomHarness>()
  const roomFor = (id: string) => {
    let harness = rooms.get(id)
    if (!harness) {
      harness = makeRoomHarness(Room, { artifactId: id, db, tuning: o.tuning })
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
  /** 部屋に届くか（false なら、届かない）。 */
  const room = { reachable: true }
  const roomCalls: SnapshotRequest[] = []
  /** 部屋が答えた後で、経路を落とす回数（答えを受け取れなかった、のまね）。 */
  const loseAnswer = { times: 0 }
  const rate = { allowed: true, broken: false }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    FILES: r2,
    RL_WRITE: {
      async limit() {
        if (rate.broken) throw new Error('test limiter failed')
        return { success: rate.allowed }
      },
    },
    ROOM: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        async fetch(request: Request) {
          if (!room.reachable) throw new Error('the room is not reachable')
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
  const people = new Map<string, Person>()
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  app.route(
    '/api',
    createVersionRoutes({
      now: () => NOW,
      async requestSnapshot(e, id, request) {
        roomCalls.push(request)
        const result = await requestSnapshot(e, id, request)
        if (loseAnswer.times > 0) {
          loseAnswer.times--
          throw new Error('test: the answer of the room was lost')
        }
        return result
      },
    }),
  )

  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW }),
  })
  const oauth = async (scopes: OAuthScope[], userId = cast.owner): Promise<Person> => ({
    via: 'oauth',
    userId,
    scopes,
    clientId: 'client-1',
    credentialId: await seedOAuthGrant(db, { userId, scopes, orgId: cast.orgId, createdAt: NOW }),
  })

  let sequence = 0
  async function request(
    method: string,
    path: string,
    body?: unknown,
    as: Person | string = cast.owner,
    headers: Record<string, string> = {},
  ) {
    const name = String(++sequence)
    people.set(name, typeof as === 'string' ? session(as) : as)
    try {
      return await app.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'X-Fixture-Person': name, 'Content-Type': 'application/json', ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env,
      )
    } finally {
      people.delete(name)
    }
  }

  /** 文書に字を書く（部屋につないだ人の打鍵）。 */
  async function type(id: string, text: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId)
    client.text.insert(client.text.length, text)
    await harness.settle()
    await harness.close(client)
  }
  const rows = (id: string) =>
    db.select().from(versionsTable).where(eq(versionsTable.artifactId, id)).orderBy(asc(versionsTable.versionNo))

  return { db, cast, r2, env, rate, room, roomCalls, loseAnswer, roomFor, apiKey, oauth, request, type, rows }
}

const write = ['artifacts:read', 'artifacts:write'] as const

describe('who can do what', () => {
  const people = [
    'viewer',
    'commenter',
    'editor',
    'owner',
    'admin',
    'outsider',
    'guestViewer',
    'guestEditor',
    'read-key',
    'write-key',
    'oauth',
  ] as const
  // 閲覧の人は一覧を読めて、写せず、戻せない。組織の管理者でも、共有されていなければ見えない（404）。
  const cases = [
    ['GET', '/versions', [200, 200, 200, 200, 404, 404, 200, 200, 200, 200, 200]],
    ['POST', '/versions', [403, 403, 201, 201, 404, 404, 403, 201, 403, 201, 201]],
    ['POST', '/versions/1/restore', [403, 403, 201, 201, 404, 404, 403, 201, 403, 201, 201]],
  ] as const
  for (const [method, suffix, statuses] of cases) {
    describe(`${method} /artifacts/:id${suffix}`, () => {
      for (const [i, who] of people.entries()) {
        test(who, async () => {
          const t = await fixture()
          await t.type(t.cast.doc, 'hello')
          expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions`)).status).toBe(201)
          const callsBefore = t.roomCalls.length
          const person =
            who === 'read-key'
              ? await t.apiKey(['artifacts:read'])
              : who === 'write-key'
                ? await t.apiKey([...write])
                : who === 'oauth'
                  ? await t.oauth([...write])
                  : t.cast[who]
          const res = await t.request(method, `/artifacts/${t.cast.doc}${suffix}`, undefined, person)
          expect(res.status).toBe(statuses[i])
          if (res.status === 404) expect(await res.json()).toEqual(NOT_FOUND_BODY)
          // 断った要求は、部屋に届かない（版を作らない）。
          if (res.status >= 400) {
            expect(t.roomCalls.length).toBe(callsBefore)
            expect(await t.rows(t.cast.doc)).toHaveLength(1)
          }
        })
      }
    })
  }

  test('a trashed document has no version routes for anyone, its owner included', async () => {
    const t = await fixture()
    for (const [method, suffix] of [
      ['GET', '/versions'],
      ['POST', '/versions'],
      ['POST', '/versions/1/restore'],
    ] as const) {
      const res = await t.request(method, `/artifacts/${t.cast.trashed}${suffix}`)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(NOT_FOUND_BODY)
    }
    expect(t.roomCalls).toHaveLength(0)
  })

  test('a share that was revoked or has expired lets nothing through', async () => {
    const t = await fixture()
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await t.db
      .update(shares)
      .set({ revokedAt: NOW - 1 })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.viewer)))
    await t.db
      .update(shares)
      .set({ expiresAt: NOW })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.editor)))
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.viewer)).status).toBe(404)
    expect(
      (await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, t.cast.editor)).status,
    ).toBe(404)
  })

  test('while a public link is live, a key or an agent needs a person to approve a restore', async () => {
    const t = await fixture()
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    for (const person of [await t.apiKey([...write]), await t.oauth([...write])]) {
      const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, person)
      // T2a-13: オーナーの承認を頼む（202）。まだ何も戻していない（部屋への復元の頼みは無い）。
      expect(res.status).toBe(202)
      expect((await res.json()).status).toBe('approval_required')
      expect(t.roomCalls.filter((r) => r.trigger === 'restore')).toEqual([])
    }
    // 版を写すのは中身を変えないので、承認は要らない。人は、戻せる。
    expect(
      (await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, await t.apiKey([...write]))).status,
    ).toBe(201)
    expect(
      (await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, t.cast.editor)).status,
    ).toBe(201)
  })
})

describe('the version history', () => {
  test('lists newest first with who made each, pages with before, and shows no email or storage key', async () => {
    const t = await fixture()
    await t.db.update(users).set({ name: 'Owner Name' }).where(eq(users.id, t.cast.owner))
    await t.type(t.cast.doc, 'one')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await t.type(t.cast.doc, ' two', t.cast.editor)
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.editor)
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, await t.oauth([...write]))

    const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions?limit=2`, undefined, t.cast.viewer)
    expect(res.status).toBe(200)
    const page = await res.json()
    expect(page).toMatchObject({ artifactId: t.cast.doc, currentVersion: 3, nextBefore: 2 })
    expect(page.items).toEqual([
      {
        versionNo: 3,
        rev: 3, // 部屋が入れた空の段落（1）＋ 'one'（2）＋ ' two'（3）。本体の既定のエディターの形
        trigger: 'manual',
        restoredFrom: null,
        sizeBytes: expect.any(Number),
        title: expect.any(String),
        createdBy: { kind: 'agent', userId: t.cast.owner, name: 'Owner Name', agentName: null },
        createdAt: new Date(NOW).toISOString(),
      },
      {
        versionNo: 2,
        rev: 3, // 部屋が入れた空の段落（1）＋ 'one'（2）＋ ' two'（3）。本体の既定のエディターの形
        trigger: 'manual',
        restoredFrom: null,
        sizeBytes: expect.any(Number),
        title: expect.any(String),
        createdBy: { kind: 'person', userId: t.cast.editor, name: null },
        createdAt: new Date(NOW).toISOString(),
      },
    ])
    const text = JSON.stringify(page)
    expect(text).not.toContain('@example.com')
    expect(text).not.toContain('sha256/')

    const rest = await (
      await t.request('GET', `/artifacts/${t.cast.doc}/versions?limit=2&before=2`, undefined, t.cast.viewer)
    ).json()
    expect(rest.items.map((v: { versionNo: number }) => v.versionNo)).toEqual([1])
    expect(rest.nextBefore).toBeNull()
  })

  test('an agent version shows the agent mark, the person who asked it and the agent name (T2a-11)', async () => {
    const t = await fixture()
    await t.db.update(users).set({ name: 'Editor Name' }).where(eq(users.id, t.cast.editor))
    const keyId = await seedApiKey(t.db, { userId: t.cast.owner, name: 'Claude Desktop' })
    // 「エージェントに送る」（段2a）の形: 鍵は持ち主のもの、頼んだのは編集の人。
    await seedVersion(t.db, {
      artifactId: t.cast.doc,
      actorVia: 'api_key',
      actorUserId: t.cast.owner,
      actorCredentialId: keyId,
      requestedBy: t.cast.editor,
      trigger: 'agent_done',
    })
    const page = await (await t.request('GET', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.viewer)).json()
    expect(page.items[0].createdBy).toEqual({
      kind: 'agent',
      userId: t.cast.editor,
      name: 'Editor Name',
      agentName: 'Claude Desktop',
    })
    expect(JSON.stringify(page)).not.toContain(keyId)
    // 組織の外のゲストには、API キーの名前を出さない（印と頼んだ人は出る）。
    const guest = await (
      await t.request('GET', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.guestViewer)
    ).json()
    expect(guest.items[0].createdBy).toEqual({
      kind: 'agent',
      userId: t.cast.editor,
      name: 'Editor Name',
      agentName: null,
    })
  })

  test('bad paging and version numbers are refused with 422', async () => {
    const t = await fixture()
    for (const path of ['/versions?limit=0', '/versions?limit=101', '/versions?before=0', '/versions?before=x']) {
      expect((await t.request('GET', `/artifacts/${t.cast.doc}${path}`)).status).toBe(422)
    }
    for (const n of ['0', 'x', '01', '1.5']) {
      expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions/${n}/restore`)).status).toBe(422)
    }
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions`, { label: 'x' })).status).toBe(422)
    expect(t.roomCalls).toHaveLength(0)
  })
})

describe('restoring', () => {
  test('adds a new version; the earlier versions stay exactly as they were; the room has the old text', async () => {
    const t = await fixture()
    await t.type(t.cast.doc, 'first')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await t.type(t.cast.doc, ' second')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    const before = await t.rows(t.cast.doc)

    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, t.cast.editor)
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({
      versionNo: 3,
      trigger: 'restore',
      restoredFrom: 1,
      createdBy: { kind: 'person', userId: t.cast.editor },
      // TC-8: 戻す直前の中身の版（変わっていないので版2）。画面の「元に戻す」が使う。
      beforeRestore: 2,
    })
    const after = await t.rows(t.cast.doc)
    expect(after.slice(0, 2)).toEqual(before)
    expect(t.roomFor(t.cast.doc).room.text()).toBe('first')
    const [art] = await t.db.select({ v: artifacts.currentVersion }).from(artifacts).where(eq(artifacts.id, t.cast.doc))
    expect(art.v).toBe(3)
    // 戻した後の一覧にも、前の版は全部ある。
    const list = await (await t.request('GET', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.viewer)).json()
    expect(list.items.map((v: { versionNo: number; trigger: string }) => [v.versionNo, v.trigger])).toEqual([
      [3, 'restore'],
      [2, 'manual'],
      [1, 'manual'],
    ])
  })

  test('TC-8: beforeRestore names the version the room wrote from unsaved edits just before the restore', async () => {
    const t = await fixture()
    await t.type(t.cast.doc, 'first')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await t.type(t.cast.doc, ' unsaved')
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, t.cast.editor)
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ versionNo: 3, restoredFrom: 1, beforeRestore: 2 })
    expect((await t.rows(t.cast.doc)).map((r) => [r.versionNo, r.trigger])).toEqual([
      [1, 'manual'],
      [2, 'auto'],
      [3, 'restore'],
    ])
  })

  test('a version that does not exist is 404 and never reaches the room', async () => {
    const t = await fixture()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/7/restore`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual(NOT_FOUND_BODY)
    expect(t.roomCalls).toHaveLength(0)
  })
})

describe('idempotency, rate limits and failures', () => {
  test('the same Idempotency-Key returns the first answer and adds one version only', async () => {
    const t = await fixture()
    await t.type(t.cast.doc, 'x')
    const headers = { 'Idempotency-Key': 'snap-1' }
    const first = await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.owner, headers)
    const second = await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.owner, headers)
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(second.headers.get(IDEMPOTENCY_REPLAY_HEADER)).toBe('true')
    expect(await second.json()).toEqual(await first.json())
    expect(await t.rows(t.cast.doc)).toHaveLength(1)

    const restoreKey = { 'Idempotency-Key': 'restore-1' }
    for (let i = 0; i < 2; i++) {
      expect(
        (await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, t.cast.owner, restoreKey))
          .status,
      ).toBe(201)
    }
    expect((await t.rows(t.cast.doc)).map((r) => r.trigger)).toEqual(['manual', 'restore'])
    expect(t.roomCalls).toHaveLength(2)
  })

  test('a replayed answer is not shown to someone who lost access', async () => {
    const t = await fixture()
    const headers = { 'Idempotency-Key': 'snap-2' }
    expect(
      (await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.editor, headers)).status,
    ).toBe(201)
    await t.db
      .update(shares)
      .set({ revokedAt: NOW - 1 })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.editor)))
    expect(
      (await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.editor, headers)).status,
    ).toBe(404)
  })

  test('the write rate limit refuses, and a broken limiter lets nothing through', async () => {
    const t = await fixture()
    t.rate.allowed = false
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions`)).status).toBe(429)
    t.rate.allowed = true
    t.rate.broken = true
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`)).status).toBe(503)
    expect(t.roomCalls).toHaveLength(0)
  })

  test('a room that cannot be reached or cannot save gives 503 and adds nothing', async () => {
    const t = await fixture()
    t.room.reachable = false
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe('version_unavailable')
    t.room.reachable = true
    snapshotIo.bucket = () =>
      ({
        put: async () => {
          throw new Error('injected R2 failure')
        },
        head: async () => null,
        get: async () => null,
      }) as unknown as SnapshotBucket
    const failed = await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.owner, {
      'Idempotency-Key': 'retry-me',
    })
    expect(failed.status).toBe(503)
    expect(await t.rows(t.cast.doc)).toHaveLength(0)
    // 失敗した答えは覚えない。同じキーで、やり直せる。
    snapshotIo.bucket = () => t.r2 as unknown as SnapshotBucket
    expect(
      (
        await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.owner, {
          'Idempotency-Key': 'retry-me',
        })
      ).status,
    ).toBe(201)
    expect(await t.rows(t.cast.doc)).toHaveLength(1)
  })

  test('a restore into a room that has editing stopped is 503 and keeps the text', async () => {
    const t = await fixture()
    await t.type(t.cast.doc, 'base')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    await t.type(t.cast.doc, ' more')
    const harness = t.roomFor(t.cast.doc)
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    harness.wake()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`)
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe('room_frozen')
    expect(harness.room.text()).toBe('base more')
    expect(await t.rows(t.cast.doc)).toHaveLength(1)
  })
})

// ---- 段1の残りの直し B ---------------------------------------------------------------------------

describe('fix 1: the room remembers the request mark, so a lost answer adds no second version', () => {
  for (const [label, path] of [
    ['manual', '/versions'],
    ['restore', '/versions/1/restore'],
  ] as const) {
    test(`${label}: the room wrote, the route failed before remembering; the same key returns the same version`, async () => {
      const t = await fixture()
      await t.type(t.cast.doc, 'base')
      expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions`)).status).toBe(201)
      await t.type(t.cast.doc, ' more')
      const before = (await t.rows(t.cast.doc)).length
      // 復元は、戻す前に書きかけ（' more'）を版として写すので、版が2つ増える（仕様設計の決め 2026-11-26）。
      const added = label === 'restore' ? 2 : 1
      const headers = { 'Idempotency-Key': `lost-${label}` }
      t.loseAnswer.times = 1
      const lost = await t.request('POST', `/artifacts/${t.cast.doc}${path}`, undefined, t.cast.owner, headers)
      expect(lost.status).toBe(500)
      expect(await t.rows(t.cast.doc)).toHaveLength(before + added)
      const again = await t.request('POST', `/artifacts/${t.cast.doc}${path}`, undefined, t.cast.owner, headers)
      expect(again.status).toBe(201)
      const body = await again.json()
      expect(body.versionNo).toBe(before + added)
      expect(await t.rows(t.cast.doc)).toHaveLength(before + added)
      // 部屋には同じ印が2回届いた（キーそのものは渡さない）。
      const marks = t.roomCalls.slice(-2).map((r) => r.mark)
      expect(marks[0]).toMatch(/^[0-9a-f]{64}$/)
      expect(marks[1]).toBe(marks[0])
      expect(JSON.stringify(t.roomCalls)).not.toContain(`lost-${label}`)
    })
  }

  test('without a key no mark is sent; another person with the same key gets another mark', async () => {
    const t = await fixture()
    await t.type(t.cast.doc, 'x')
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`)
    expect(t.roomCalls.at(-1)?.mark).toBeUndefined()
    const headers = { 'Idempotency-Key': 'shared-key' }
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.owner, headers)
    await t.request('POST', `/artifacts/${t.cast.doc}/versions`, undefined, t.cast.editor, headers)
    const [a, b] = t.roomCalls.slice(-2).map((r) => r.mark)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(b).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toBe(b)
    expect(await t.rows(t.cast.doc)).toHaveLength(3)
  })
})

describe('fix 35: a restore that would pass the room limit is refused', () => {
  test('a room with a lowered part limit answers 413 version_too_large (too-many-parts) and keeps its text', async () => {
    const tuning: Partial<RoomTuning> = {}
    const t = await fixture({ tuning })
    await t.type(t.cast.doc, 'hello world and more words')
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions`)).status).toBe(201)
    // 消してから、短い字にする（版1に戻すと、消した字を作り直す = 構造が増える）。
    const harness = t.roomFor(t.cast.doc)
    const client = await harness.connect(t.cast.owner)
    client.text.delete(0, client.text.length)
    client.text.insert(0, 'short')
    await harness.settle()
    await harness.close(client)
    const rowsBefore = await t.rows(t.cast.doc)
    tuning.maxStructs = countStructs(harness.room.document)
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`)
    expect(res.status).toBe(413)
    expect((await res.json()).error).toBe('version_too_large')
    expect(harness.room.text()).toBe('short')
    // 断られても、戻す前の写し（書きかけの「short」）は残る。戻した版は増えない。
    const rowsAfter = await t.rows(t.cast.doc)
    expect(rowsAfter.slice(0, rowsBefore.length)).toEqual(rowsBefore)
    expect(rowsAfter.slice(rowsBefore.length).map((r) => r.trigger)).toEqual(['auto'])
    // 上限を戻せば、戻せる。
    tuning.maxStructs = Number.MAX_SAFE_INTEGER
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`)).status).toBe(201)
    expect(harness.room.text()).toBe('hello world and more words')
  })
})
