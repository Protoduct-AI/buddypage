// コメントと出来事の経路のテストの土台（T1-7b）。テストのファイルだけが読み込む。
//
// ログイン（T1-2a）はまだ無いので、「誰か」は、テスト用の小さなアプリが、経路の前で入れる
// （`x-test-person` というヘッダーに入れた JSON を `c.set('person', …)` する。本体には、この道は無い）。
// ヘッダーが無い要求は、本体のログインの門と同じ 401 にする。

import { describe, expect, test } from 'bun:test'
import { API_STATUS, apiError } from '@app/shared'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { type Cast, seedApiKey, seedCast, seedOAuthGrant } from '../db/seed'
import { type HarnessDb, makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { COMMENT_PUSH, comments } from './comments'
import { events } from './events'

export const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })

/** 触ったら落ちる束ね。コメントの経路が、部屋や R2 に触らないことを確かめる。 */
const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, prop) {
        throw new Error(`${name} was touched (${String(prop)})`)
      },
    },
  )

export interface Kit {
  db: HarnessDb
  app: Hono<AppEnv>
  /** 頻度の制限に、何回聞いたか（鍵つき）。 */
  limited: string[]
  /** 頻度の制限の答え。false にすると、次の要求から 429。 */
  limiter: { success: boolean; missing: boolean; throws: boolean }
  /** 部屋に送った「コメントが変わった」の合図（文書・ボードの ID。T2a-8）。部屋そのものには触らない。 */
  nudges: string[]
  as(person: Person | null): Caller
}

export interface Caller {
  get(path: string): Promise<Response>
  post(path: string, body?: unknown): Promise<Response>
  patch(path: string, body?: unknown): Promise<Response>
  put(path: string, body?: unknown): Promise<Response>
  del(path: string, body?: unknown): Promise<Response>
  raw(path: string, init: RequestInit): Promise<Response>
}

export function makeKit(db: HarnessDb = makeDb()): Kit {
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', async (c, next) => {
    c.set('db', db)
    const header = c.req.header('x-test-person')
    if (!header) {
      return c.json(
        apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'),
        API_STATUS.unauthorized,
      )
    }
    c.set('person', JSON.parse(header) as Person)
    await next()
  })
  app.route('/api', comments)
  app.route('/api', events)

  const limited: string[] = []
  const limiter = { success: true, missing: false, throws: false }
  const nudges: string[] = []
  COMMENT_PUSH.nudge = async (_env, artifactId) => {
    nudges.push(artifactId)
    return true
  }
  const env = () =>
    ({
      RL_WRITE: limiter.missing
        ? undefined
        : {
            limit: async ({ key }: { key: string }) => {
              limited.push(key)
              if (limiter.throws) throw new Error('limiter down')
              return { success: limiter.success }
            },
          },
      ROOM: untouchable('ROOM'),
      FILES: untouchable('FILES'),
      DB: untouchable('DB'),
    }) as unknown as AppEnv['Bindings']

  const as = (person: Person | null): Caller => {
    const raw = (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers)
      if (person) headers.set('x-test-person', JSON.stringify(person))
      return Promise.resolve(app.request(`https://app.example.com${path}`, { ...init, headers }, env()))
    }
    const send = (method: string) => (path: string, body?: unknown) =>
      raw(path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    return {
      get: (path) => raw(path, {}),
      post: send('POST'),
      patch: send('PATCH'),
      put: send('PUT'),
      del: send('DELETE'),
      raw,
    }
  }
  return { db, app, limited, limiter, nudges, as }
}

/** いつもの顔ぶれ（db/seed.ts の seedCast）と、鍵・許可で来る人たち。 */
export interface World extends Kit {
  cast: Cast
  people: Record<string, Person>
}

export async function makeWorld(): Promise<World> {
  const kit = makeKit()
  const { db } = kit
  const cast = await seedCast(db)
  const now = Date.now()
  const key = async (userId: string, o: Parameters<typeof seedApiKey>[1] extends infer T ? Partial<T> : never = {}) => {
    const scopes = (o as { scopes?: readonly ('artifacts:read' | 'artifacts:write')[] }).scopes ?? [
      'artifacts:read',
      'artifacts:write',
    ]
    const id = await seedApiKey(db, { ...o, userId, scopes })
    return { via: 'api_key', userId, scopes, credentialId: id } satisfies Person
  }
  const grant = async (
    userId: string,
    o: Parameters<typeof seedOAuthGrant>[1] extends infer T ? Partial<T> : never = {},
  ) => {
    const scopes = (o as { scopes?: readonly ('artifacts:read' | 'artifacts:write')[] }).scopes ?? [
      'artifacts:read',
      'artifacts:write',
    ]
    const id = await seedOAuthGrant(db, { ...o, userId, scopes })
    return { via: 'oauth', userId, scopes, credentialId: id, clientId: 'client-1' } satisfies Person
  }
  const people: Record<string, Person> = {
    owner: session(cast.owner),
    editor: session(cast.editor),
    commenter: session(cast.commenter),
    viewer: session(cast.viewer),
    admin: session(cast.admin),
    orgOwner: session(cast.orgOwner),
    member: session(cast.member),
    outsider: session(cast.outsider),
    removed: session(cast.removed),
    inactive: session(cast.inactive),
    guestEditor: session(cast.guestEditor),
    guestCommenter: session(cast.guestCommenter),
    guestViewer: session(cast.guestViewer),
    guestNoShare: session(cast.guestNoShare),
    // API キー（コメントの役割の人、編集の人、閲覧の人、共有の無い人のもの）
    keyCommenter: await key(cast.commenter),
    keyEditor: await key(cast.editor),
    keyViewer: await key(cast.viewer),
    keyMember: await key(cast.member),
    keyReadOnly: await key(cast.commenter, { scopes: ['artifacts:read'] }),
    keyRevoked: await key(cast.commenter, { revokedAt: now - 1 }),
    keyExpired: await key(cast.commenter, { createdAt: now - 10_000, expiresAt: now - 1 }),
    // OAuth（エージェント）
    oauthCommenter: await grant(cast.commenter),
    oauthEditor: await grant(cast.editor),
    oauthViewer: await grant(cast.viewer),
    oauthReadOnly: await grant(cast.commenter, { scopes: ['artifacts:read'] }),
    oauthRevoked: await grant(cast.commenter, { revokedAt: now - 1 }),
  }
  return { ...kit, cast, people }
}

/** 応答の本文（JSON）。 */
// biome-ignore lint/suspicious/noExplicitAny: テストが、形を1つずつ確かめる
export const json = async (res: Response): Promise<any> => res.json()

describe('the test app itself', () => {
  test('a request with no person is refused like the login gate refuses it, before any route runs', async () => {
    const { as, db } = await makeWorld()
    db.resetCounters()
    const res = await as(null).get('/api/artifacts/whatever/threads')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'unauthorized',
      message: 'Sign in to continue.',
      fix: 'Sign in, then try again.',
    })
    expect(db.counters).toMatchObject({ batches: 0, loose: 0 })
  })
})
