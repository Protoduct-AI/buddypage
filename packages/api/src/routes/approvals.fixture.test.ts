// 承認（T1-8b）のテストの土台。テストは無い（approvals.test.ts、mcp/tools/set-sharing.test.ts が読み込む）。
//
// - D1 は `makeD1()`（本物の移行を当てた SQLite。batch を1つの取引として流す。本物の D1 と同じ）。
// - 共有の経路（shares.ts）は本物。部屋への知らせと、版を写す頼みだけを差し替える（部屋は T1-4a・T1-7a のもの）。
// - 経路の前に、本体と同じ順で、書き込み止め → 「誰か」を入れる小さなミドルウェア、を付ける
//   （CSRF の守りとログインの門は app.ts のもの。approvals.test.ts が、本物の app で別に確かめる）。
// - エージェントの頼みは、`set_sharing` の道具を、本物の入口の判定（`runTool`。範囲と書き込み止め）を通して呼ぶ。

import type { ApiKeyScope, OAuthScope } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, versions } from '../db/schema'
import { seedApiKey, seedCast, seedOAuthGrant, seedVersion } from '../db/seed'
import { runTool } from '../mcp/tool'
import { createSetSharingTool } from '../mcp/tools/set-sharing'
import { unframe } from '../mcp/untrusted'
import { writeFreeze } from '../middleware/write-freeze'
import type { RoomNotice } from '../room/notify'
import type { SnapshotRequest, SnapshotResult } from '../room/snapshot'
import { makeD1 } from '../test/api-key-kit'
import type { AppEnv, Bindings, Person, SessionPerson } from '../types'
import { createApprovalRoutes } from './approvals'
import { generateLinkToken } from './public'
import { createShareRoutes } from './shares'

export const NOW = 1_800_000_000_000
export const ORIGIN = 'https://app.example.com'
export const HOUR = 60 * 60 * 1000

export const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
export type Loose = any

export async function approvalFixture() {
  const d1 = makeD1()
  const db = d1.db
  const clock = { now: NOW }
  const cast = await seedCast(db, { now: NOW })
  await seedVersion(db, { artifactId: cast.doc })
  const notices: Array<{ id: string; notice: RoomNotice }> = []
  const snapshots: SnapshotRequest[] = []
  /** 版を写す頼みの答え（null は「写せた」。テストが、失敗を入れられる）。 */
  const snapshot: { fail: SnapshotResult | null } = { fail: null }
  const rate = { allowed: true }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    // 公開リンクの鍵（T2b-8）。テストだけの値。
    LINK_TOKEN_KEY: 'test-link-token-key-for-api-tests-0123456789abcdef',
    WRITE_FREEZE: '0',
    RL_WRITE: {
      async limit() {
        return { success: rate.allowed }
      },
    },
  } as unknown as Bindings & { WRITE_FREEZE: string }

  const shareRoutes = createShareRoutes({
    now: () => clock.now,
    async notifyRoom(_env, id, notice) {
      if (notice) notices.push({ id, notice })
      return { delivered: true, status: 200 }
    },
    async requestSnapshot(_env, id, request) {
      snapshots.push(request)
      if (snapshot.fail) return snapshot.fail
      // 部屋の代わりに、版を1つ足す（版の表は書き換えない表なので、足すだけ）。
      const versionNo = await seedVersion(db, { artifactId: id, trigger: 'share' })
      return { ok: true, versionNo, rev: versionNo }
    },
    newLinkToken: generateLinkToken,
  })
  const approvalRoutes = createApprovalRoutes({ now: () => clock.now, shareRoutes })
  const tool = createSetSharingTool(shareRoutes)

  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', writeFreeze)
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  app.route('/api', approvalRoutes)
  app.route('/api', shareRoutes)

  let sequence = 0
  async function request(method: string, path: string, body?: unknown, as: Person | string = cast.owner) {
    const name = String(++sequence)
    people.set(name, typeof as === 'string' ? session(as) : as)
    try {
      const res = await app.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'X-Fixture-Person': name, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env,
      )
      const text = await res.text()
      let json: Loose = null
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
      return { status: res.status, body: json }
    } finally {
      people.delete(name)
    }
  }

  const apiKey = async (scopes: ApiKeyScope[] = ['artifacts:read', 'sharing:write'], userId = cast.owner) =>
    ({
      via: 'api_key',
      userId,
      scopes,
      credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW, name: 'Deploy bot' }),
    }) as const
  const oauth = async (scopes: OAuthScope[] = ['artifacts:read', 'sharing:write'], userId = cast.owner) =>
    ({
      via: 'oauth',
      userId,
      scopes,
      clientId: 'client-1',
      credentialId: await seedOAuthGrant(db, { userId, scopes, createdAt: NOW, clientName: 'Helper Agent' }),
    }) as const

  /** エージェントとして `set_sharing` を呼ぶ（本物の入口の判定を通す）。 */
  async function agentCall(agent: Extract<Person, { via: 'api_key' | 'oauth' }>, args: Record<string, unknown>) {
    const result = await runTool(tool, args as never, {
      caller: agent,
      db,
      env,
      origin: ORIGIN,
      now: () => clock.now,
      settleMs: 0,
    })
    const text = result.content[0]?.text ?? ''
    if (result.isError) return { ok: false as const, error: JSON.parse(text) as Loose, data: null as Loose }
    return { ok: true as const, error: null as Loose, data: unframe(text) as Loose }
  }

  const metaRev = async (id: string = cast.doc) =>
    (await db.select({ metaRev: artifacts.metaRev }).from(artifacts).where(eq(artifacts.id, id)))[0].metaRev

  /** エージェントに共有を広げる頼みを出させ、承認の ID を返す。 */
  async function ask(agent: Extract<Person, { via: 'api_key' | 'oauth' }>, args: Record<string, unknown>) {
    const res = await agentCall(agent, { id: cast.doc, metaRev: await metaRev(), action: 'add', ...args })
    if (!res.ok || res.data?.status !== 'approval_required') {
      throw new Error(`ask: ${JSON.stringify(res.error ?? res.data)}`)
    }
    return res.data.approvalId as string
  }

  const view = async (id: string, as: Person | string = cast.owner) => request('GET', `/approvals/${id}`, undefined, as)
  async function approve(id: string, as: Person | string = cast.owner, hash?: string) {
    const changeHash = hash ?? (await view(id)).body?.approval?.changeHash
    return request('POST', `/approvals/${id}/approve`, { changeHash }, as)
  }
  const reject = (id: string, as: Person | string = cast.owner) => request('POST', `/approvals/${id}/reject`, {}, as)

  /** 共有・所属・監査・承認・番号・版の全部（断った要求が何も書いていないことを見る）。 */
  const rowsOf = (table: string) => d1.sqlite.query(`SELECT * FROM "${table}" ORDER BY rowid`).all()
  const everything = () =>
    JSON.stringify(
      ['shares', 'org_members', 'audit_log', 'approvals', 'versions']
        .map(rowsOf)
        .concat([d1.sqlite.query('SELECT id, meta_rev FROM artifacts ORDER BY id').all()]),
    )
  const versionCount = async (id: string = cast.doc) =>
    (await db.select({ n: versions.versionNo }).from(versions).where(eq(versions.artifactId, id))).length

  return {
    d1,
    db,
    cast,
    clock,
    env,
    rate,
    notices,
    snapshots,
    snapshot,
    app,
    request,
    apiKey,
    oauth,
    agentCall,
    ask,
    view,
    approve,
    reject,
    metaRev,
    rowsOf,
    everything,
    versionCount,
  }
}

export type ApprovalFixture = Awaited<ReturnType<typeof approvalFixture>>
