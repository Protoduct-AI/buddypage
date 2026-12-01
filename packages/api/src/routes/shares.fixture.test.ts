// 共有と公開リンクのテストの土台（T1-6a）。テストは無い（shares.test.ts、public.test.ts が読み込む）。
//
// 経路 → `requestSnapshot` → 部屋（偽の実行環境に載せた本物の部屋）→ snapshot.ts → D1（bun:sqlite）と R2（偽物）、
// を通しで動かす（routes/versions.test.ts と同じ形）。「誰か」は、本体のログインの門を通った後の値として入れる。
// `/s` の下は、本体と同じ順（安全のヘッダー → 書き込み止め → D1 → 公開リンク → 画面）に付ける。

import { afterEach, mock } from 'bun:test'
import type { ApiKeyScope, OAuthScope } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, orgs } from '../db/schema'
import { seedApiKey, seedCast, seedOAuthGrant } from '../db/seed'
import { securityHeaders } from '../middleware/security-headers'
import { writeFreeze } from '../middleware/write-freeze'
import type { RoomNotice } from '../room/notify'
import { type SnapshotBucket, type SnapshotRequest, requestSnapshot, snapshotIo } from '../room/snapshot'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeD1 } from '../test/api-key-kit'
import { makeDb, makeR2 } from '../test/harness'
import type { LimitsSlot } from '../slots'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createPublicRoutes, generateLinkToken } from './public'
import { createShareRoutes } from './shares'
import { createVersionRoutes } from './versions'

export const Room = await loadRoomClass(mock.module)
export const NOW = 1_800_000_000_000
export const ORIGIN = 'https://app.example.com'
export const SCREEN = '<!doctype html><div id="root">public screen</div>'
export const HOUR = 60 * 60 * 1000
/** 公開リンクの鍵（T2b-8）。テストだけの値（本物の鍵ではない）。 */
export const TEST_LINK_KEY = 'test-link-token-key-for-the-share-fixture-0123456789'

const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

export const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

/**
 * `atomic: true` は、D1 の代わりに `makeD1()`（test/api-key-kit.ts）を使う（生の D1 の形の束ね）。既定の
 * `makeDb()` も、fix 16 から、batch を1つの取引として、間をはさまずに流す（本物の D1 と同じ）。
 */
export async function shareFixture(
  options: {
    atomic?: boolean
    /** 本体の移行の後に流す DDL（クラウド版のテストが、クラウド版だけの表を足す。TK-4）。 */
    setupSql?: readonly string[]
    /** 環境に足す設定（クラウド版の秘密など。TK-4）。 */
    env?: Record<string, unknown>
    /** 上限の差し込み口（TK-2。プランで止まる公開リンク）。 */
    limits?: () => LimitsSlot | null
  } = {},
) {
  const db = options.atomic ? makeD1().db : makeDb(undefined, { setupSql: options.setupSql })
  const clock = { now: NOW }
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const rooms = new Map<string, RoomHarness>()
  const roomFor = (id: string) => {
    let harness = rooms.get(id)
    if (!harness) {
      harness = makeRoomHarness(Room, { artifactId: id, db })
      harness.control.now = clock.now
      rooms.set(id, harness)
      const made = harness
      cleanups.push(() => {
        for (const client of made.clients) {
          client.awareness.destroy()
          client.doc.destroy()
        }
      })
    }
    harness.control.now = clock.now
    return harness
  }
  const notices: Array<{ id: string; notice: RoomNotice }> = []
  /** 部屋への知らせが失敗するか（true なら、知らせの呼び出しが例外になる）。 */
  const notify = { fails: false }
  const snapshots: SnapshotRequest[] = []
  /** 部屋が版を写している間に、ほかの変更を起こす（読んでから書くまでの間の、割り込み）。 */
  const hooks: { duringSnapshot: (() => Promise<void>) | null } = { duringSnapshot: null }
  const rate = { allowed: true, broken: false, missing: false }
  const publicRate = { allowed: true, broken: false, missing: false, keys: [] as string[] }
  const tokens: string[] = []
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    // 公開リンクの鍵（T2b-8）。テストだけの値。
    LINK_TOKEN_KEY: TEST_LINK_KEY,
    ...options.env,
    FILES: r2,
    get RL_WRITE() {
      if (rate.missing) return undefined
      return {
        async limit() {
          if (rate.broken) throw new Error('test limiter failed')
          return { success: rate.allowed }
        },
      }
    },
    get RL_PUBLIC() {
      if (publicRate.missing) return undefined
      return {
        async limit({ key }: { key: string }) {
          publicRate.keys.push(key)
          if (publicRate.broken) throw new Error('test limiter failed')
          return { success: publicRate.allowed }
        },
      }
    },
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
  } as unknown as AppEnv['Bindings'] & { WRITE_FREEZE: string }

  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', securityHeaders)
  const people = new Map<string, Person>()
  app.use('/api/*', writeFreeze)
  app.use('/s/*', writeFreeze)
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
  app.route(
    '/s',
    createPublicRoutes({
      now: () => clock.now,
      bucket: () => r2 as unknown as R2Bucket,
      ...(options.limits ? { limits: options.limits } : {}),
    }),
  )
  app.route(
    '/api',
    createShareRoutes({
      ...(options.limits ? { limits: options.limits } : {}),
      now: () => clock.now,
      async notifyRoom(_env, id, notice) {
        if (notify.fails) throw new Error('the room cannot be told')
        if (notice) notices.push({ id, notice })
        return { delivered: true, status: 200 }
      },
      async requestSnapshot(e, id, request) {
        snapshots.push(request)
        const result = await requestSnapshot(e, id, request)
        if (hooks.duringSnapshot) await hooks.duringSnapshot()
        return result
      },
      newLinkToken() {
        // 本物の作り方で作り、テストが後で使えるように覚える。
        const token = generateLinkToken()
        tokens.push(token)
        return token
      },
    }),
  )
  app.route('/api', createVersionRoutes({ now: () => clock.now, requestSnapshot }))
  // 本体の最後（app.ts の 10）と同じ: どこも答えなかった `/s/…` は、画面に渡す。
  app.notFound((c) => c.html(SCREEN))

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
    credentialId: await seedOAuthGrant(db, { userId, scopes, createdAt: NOW }),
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

  /** 公開リンクの道を、ログインなしで読む（既定は、画面が中身を読むときの `Accept`）。 */
  function visit(path: string, headers: Record<string, string> = { Accept: 'application/json' }) {
    return app.request(`${ORIGIN}${path}`, { headers }, env)
  }

  /** 公開の道へ、ログインなしで送る（通報の POST など。TK-4）。 */
  function publicRequest(path: string, init: RequestInit) {
    return app.request(`${ORIGIN}${path}`, init, env)
  }

  const metaRev = async (id: string) =>
    (await db.select({ metaRev: artifacts.metaRev }).from(artifacts).where(eq(artifacts.id, id)))[0].metaRev

  /** 共有を足す（`metaRev` は今の値を入れる）。 */
  async function share(id: string, body: Record<string, unknown>, as: Person | string = cast.owner) {
    return request('POST', `/artifacts/${id}/shares`, { metaRev: await metaRev(id), ...body }, as)
  }

  /** 公開リンクを作り、その印を返す。 */
  async function link(id: string, body: Record<string, unknown> = {}) {
    const res = await share(id, { subject: { type: 'link' }, ...body })
    if (res.status !== 201) throw new Error(`link: ${res.status} ${await res.text()}`)
    const json = (await res.json()) as { url: string; share: { id: string } }
    // 新しい形は `/s#<印>`（T2b-8）。
    return { url: json.url, token: json.url.split('/s#')[1], shareId: json.share.id }
  }

  /** 文書に字を書く（部屋につないだ人の打鍵）。 */
  async function type(id: string, text: string, userId = cast.owner) {
    const harness = roomFor(id)
    const client = await harness.connect(userId)
    client.text.insert(client.text.length, text)
    await harness.settle()
    await harness.close(client)
  }

  /** 手動で版を写す（版の経路を通す）。 */
  async function saveVersion(id: string, as: Person | string = cast.owner): Promise<number> {
    const res = await request('POST', `/artifacts/${id}/versions`, undefined, as)
    if (res.status !== 201) throw new Error(`saveVersion: ${res.status} ${await res.text()}`)
    return ((await res.json()) as { versionNo: number }).versionNo
  }

  /** 組織の外部共有のオンオフ（切り替えの API は T1-10 なので、データに直に入れる）。 */
  async function setExternalSharing(enabled: boolean, orgId = cast.orgId) {
    await db.update(orgs).set({ externalSharingEnabled: enabled }).where(eq(orgs.id, orgId))
  }

  return {
    db,
    cast,
    clock,
    r2,
    env,
    rate,
    publicRate,
    notices,
    notify,
    snapshots,
    hooks,
    tokens,
    roomFor,
    apiKey,
    oauth,
    request,
    visit,
    publicRequest,
    metaRev,
    share,
    link,
    type,
    saveVersion,
    setExternalSharing,
  }
}

export type ShareFixture = Awaited<ReturnType<typeof shareFixture>>
