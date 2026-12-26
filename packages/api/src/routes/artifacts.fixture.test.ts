import type { ApiKeyScope, OAuthScope } from '@app/shared'
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { versions } from '../db/schema'
import { onError } from '../db/client'
import { SYSTEM_ACTOR } from '../db/actor'
import { seedApiKey, seedCast, seedFolder, seedOAuthGrant, seedVersion } from '../db/seed'
import type { SnapshotRequest, SnapshotResult } from '../room/snapshot'
import type { RoomNotice } from '../room/notify'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createArtifactRoutes } from './artifacts'
import { type LimitsSlot, limitsSlot } from '../slots'
import { createFolderRoutes } from './folders'

export const ORIGIN = 'https://app.example.com'
export const NOW = Date.now()
export const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

export async function routeFixture(db = makeDb()) {
  const clock = { now: NOW }
  const cast = await seedCast(db, { now: clock.now })
  const folder = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner })
  const otherFolder = await seedFolder(db, { orgId: cast.otherOrgId, createdBy: cast.outsider })
  const bucket = makeR2()
  const notices: Array<{ id: string; notice: RoomNotice }> = []
  /** 部屋が知らせを受け取れるか（false なら、届かなかったと答える）。 */
  const room = { delivers: true }
  /**
   * 複製の前の写し（直し L）の、部屋の代わり。`changed` は「まだ版になっていない変更があるか」。
   * 変更が無く版があれば「変わっていない」、それ以外は自動の写しを前倒しで作る（きっかけ auto、作った人なし）。
   */
  const snapshot: {
    changed: Set<string>
    raced: Set<string>
    fail: Extract<SnapshotResult, { ok: false }> | null
    requests: Array<{ id: string; request: SnapshotRequest }>
  } = {
    changed: new Set(),
    /** 部屋に頼む前後で、自動の写しが版を足していた（読み直しの確かめ用）。 */
    raced: new Set(),
    fail: null,
    requests: [],
  }
  const rate = { allowed: true, broken: false }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    FILES: bucket,
    RL_WRITE: {
      async limit() {
        if (rate.broken) throw new Error('test limiter failed')
        return { success: rate.allowed }
      },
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
    createArtifactRoutes({
      now: () => clock.now,
      async notifyRoom(_env, id, notice) {
        notices.push({ id, notice })
        return { delivered: room.delivers }
      },
      async requestSnapshot(_env: unknown, id: string, request: SnapshotRequest): Promise<SnapshotResult> {
        snapshot.requests.push({ id, request })
        if (snapshot.fail) return snapshot.fail
        const [current] = await db
          .select({ n: sql<number>`COUNT(*)`.as('n') })
          .from(versions)
          .where(eq(versions.artifactId, id))
        if (request.onlyIfChanged && !snapshot.changed.has(id) && Number(current?.n ?? 0) > 0) {
          if (snapshot.raced.has(id)) await seedVersion(db, { artifactId: id, trigger: 'auto', ...SYSTEM_ACTOR })
          return { ok: true, unchanged: true, rev: 1 }
        }
        snapshot.changed.delete(id)
        const versionNo = await seedVersion(db, { artifactId: id, trigger: 'auto', ...SYSTEM_ACTOR })
        return { ok: true, versionNo, rev: versionNo }
      },
    } as Parameters<typeof createArtifactRoutes>[0]),
  )
  /** 上限の差し込み口（クラウド版の代わり。null なら、起動のときに差し込んだもの = テストでは無し）。 */
  const limits: { slot: LimitsSlot | null } = { slot: null }
  app.route('/api', createFolderRoutes({ limits: () => limits.slot ?? limitsSlot() }))

  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: clock.now }),
  })
  const oauth = async (scopes: OAuthScope[], userId = cast.owner, orgId = cast.orgId): Promise<Person> => ({
    via: 'oauth',
    userId,
    scopes,
    clientId: 'client-1',
    credentialId: await seedOAuthGrant(db, { userId, scopes, orgId, createdAt: clock.now }),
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
  return {
    db,
    cast,
    folder,
    otherFolder,
    bucket,
    clock,
    notices,
    room,
    rate,
    snapshot,
    env,
    limits,
    apiKey,
    oauth,
    request,
  }
}
