// `set_sharing`（T1-8b）を、本物の `/mcp`（本物の OAuth の層と、本物の同意）を通して呼ぶ。
// 決めるのは、承認の経路（routes/approvals.ts）を人（セッション）として呼ぶ。くわしい組み合わせは
// routes/approvals.test.ts。ここは「同意だけでは広がらない」「道具の形」「答えにメールを出さない」を見る。

import { describe, expect, mock, test } from 'bun:test'
import { and, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../../db/client'
import { approvals, shares } from '../../db/schema'
import { seedArtifact, seedShare } from '../../db/seed'
import { createApprovalRoutes } from '../../routes/approvals'
import { createShareRoutes } from '../../routes/shares'
import { LOGIN_PROVIDERS } from '../../login-providers'
import { makeMcpWorld } from '../../test/mcp-kit'
import type { AppEnv } from '../../types'
import { STAGE1_TOOLS } from './index'
import { SET_SHARING_DESCRIPTION, createSetSharingTool } from './set-sharing'

const instanceOrg = (w: Awaited<ReturnType<typeof makeMcpWorld>>) =>
  (w.d1.sqlite.query("SELECT id FROM orgs WHERE kind = 'instance'").get() as { id: string }).id

async function sharingWorld() {
  const notices: string[] = []
  const shareRoutes = createShareRoutes({
    now: () => Date.now(),
    async notifyRoom(_env, id) {
      notices.push(id)
      return { delivered: true, status: 200 }
    },
    requestSnapshot: async () => ({ ok: false, reason: 'unreachable' }),
    newLinkToken: () => 'x'.repeat(43),
  })
  const tool = createSetSharingTool(shareRoutes)
  const w = await makeMcpWorld(mock.module, { tools: [...STAGE1_TOOLS.filter((t) => t.name !== 'set_sharing'), tool] })
  w.setEnv({ RL_WRITE: { limit: async () => ({ success: true }) } })
  await w.person('u-own', { name: 'Owner', email: 'owner@example.com' })
  await w.person('u-mem', { name: 'Mina', email: 'mina@example.com' })
  const doc = await seedArtifact(w.db, { orgId: instanceOrg(w), ownerId: 'u-own', title: 'Plan' })

  // 人（オーナー）が承認の経路を呼ぶための、小さなアプリ。
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', async (c, next) => {
    c.set('db', w.db)
    c.set('person', { via: 'session', userId: c.req.header('X-User') ?? '', loginProvider: 'access' })
    await next()
  })
  app.route('/api', createApprovalRoutes({ now: () => Date.now(), shareRoutes }))
  const human = async (method: string, path: string, body?: unknown, userId = 'u-own') => {
    const res = await app.request(
      `https://app.example.com/api${path}`,
      { method, headers: { 'X-User': userId, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) },
      w.env,
    )
    return {
      status: res.status,
      // biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
      body: (await res.json()) as Record<string, any>,
    }
  }
  const live = () =>
    w.db
      .select()
      .from(shares)
      .where(and(eq(shares.artifactId, doc), isNull(shares.revokedAt)))
  return { w, doc, human, live, notices }
}

describe('set_sharing through the real /mcp and OAuth layer', () => {
  test('the tool is listed as a write tool with the exact description and the inputs it needs', async () => {
    const { w } = await sharingWorld()
    const agent = await w.connect({ userId: 'u-own', scope: 'artifacts:read sharing:write' })
    const listed = await w.listTools(agent.access_token)
    const tool = listed.tools.find((t) => t.name === 'set_sharing')
    expect(tool?.description).toBe(SET_SHARING_DESCRIPTION)
    // 承認の結果は、今の共有（list の答え）で確かめる（SPEC v03 7.4。実行されなかった承認と見分けるため）。
    expect(SET_SHARING_DESCRIPTION).toContain('the current shares (the list answer) show the change')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    const props = Object.keys((tool?.inputSchema.properties ?? {}) as object)
    expect(props).toEqual(['id', 'metaRev', 'action', 'shareId', 'subject', 'role', 'version', 'expiresAt'])
    expect((tool?.inputSchema.required ?? []) as string[]).toEqual(['id', 'action'])
    // 本体の一覧にも入っている（tools/index.ts）。
    expect(STAGE1_TOOLS.map((t) => t.name)).toContain('set_sharing')
  })

  test('consent to sharing:write alone does not widen: the agent gets an approval URL; the owner approves; then it is shared', async () => {
    const { w, doc, human, live } = await sharingWorld()
    const agent = await w.connect({ userId: 'u-own', scope: 'artifacts:read sharing:write' })
    const info = await w.callTool(agent.access_token, 'get_artifact', { id: doc })
    const asked = await w.callTool(agent.access_token, 'set_sharing', {
      id: doc,
      metaRev: info.data?.metaRev,
      action: 'add',
      subject: { type: 'user', email: 'MINA@example.com' },
      role: 'editor',
    })
    expect(asked.isError).toBe(false)
    expect(asked.data).toMatchObject({ status: 'approval_required' })
    expect(asked.text).not.toContain('mina@example.com')
    expect(await live()).toEqual([])

    const approvalId = asked.data?.approvalId as string
    const seen = await human('GET', `/approvals/${approvalId}`)
    expect(seen.body.approval.requester.via).toBe('oauth')
    expect(seen.body.approval.change.subject).toMatchObject({ type: 'user', name: 'Mina', outsider: false })
    // メールで指したときは、その文字をオーナーにだけ見せる（指した本人の文字）。
    expect(seen.body.approval.change.subject.email).toBe('mina@example.com')
    // オーナー以外には見えない。
    expect((await human('GET', `/approvals/${approvalId}`, undefined, 'u-mem')).status).toBe(404)

    const approved = await human('POST', `/approvals/${approvalId}/approve`, {
      changeHash: seen.body.approval.changeHash,
    })
    expect(approved.status).toBe(200)
    expect((await live()).map((s) => [s.subjectId, s.role])).toEqual([['u-mem', 'editor']])
    const after = await w.callTool(agent.access_token, 'get_artifact', { id: doc })
    expect(after.data?.metaRev).toBe((info.data?.metaRev as number) + 1)
    // 使った承認は、もう使えない。
    const again = await human('POST', `/approvals/${approvalId}/approve`, {
      changeHash: seen.body.approval.changeHash,
    })
    expect(again.body.error).toBe('approval_decided')
  })

  test('without sharing:write in the consent, the tool is refused (scope_missing) and nothing is asked', async () => {
    const { w, doc } = await sharingWorld()
    const agent = await w.connect({ userId: 'u-own', scope: 'artifacts:read artifacts:write' })
    const res = await w.callTool(agent.access_token, 'set_sharing', {
      id: doc,
      metaRev: 0,
      action: 'add',
      subject: { type: 'org' },
    })
    expect(res.error?.error).toBe('scope_missing')
    expect(w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })

  test('an API key with sharing:write narrows at once (revoke), with no approval', async () => {
    const { w, doc, live, notices } = await sharingWorld()
    const share = await seedShare(w.db, { artifactId: doc, userId: 'u-mem', role: 'editor', createdBy: 'u-own' })
    const key = await w.key('u-own', ['artifacts:read', 'sharing:write'])
    const res = await w.callTool(key, 'set_sharing', { id: doc, metaRev: 0, action: 'revoke', shareId: share })
    expect(res.data).toMatchObject({ status: 'changed', metaRev: 1, share: { state: 'revoked' } })
    expect(await live()).toEqual([])
    expect(notices).toEqual([doc])
    expect(await w.db.select().from(approvals)).toEqual([])
  })

  test('"list" gives each share with its shareId (owner only, no emails); every answer carries the current shares', async () => {
    const { w, doc } = await sharingWorld()
    const share = await seedShare(w.db, { artifactId: doc, userId: 'u-mem', role: 'editor', createdBy: 'u-own' })
    const key = await w.key('u-own', ['artifacts:read', 'sharing:write'])
    const listed = await w.callTool(key, 'set_sharing', { id: doc, action: 'list' })
    expect(listed.data).toMatchObject({ status: 'listed', metaRev: 0, externalSharingEnabled: true })
    expect(listed.data?.shares).toEqual([
      expect.objectContaining({
        id: share,
        role: 'editor',
        subject: expect.objectContaining({ userId: 'u-mem', name: 'Mina' }),
      }),
    ])
    expect(listed.text).not.toContain('@example.com')
    // 持ち主でない人のエージェントには、一覧も見せない。
    const other = await w.key('u-mem', ['artifacts:read', 'sharing:write'])
    expect((await w.callTool(other, 'set_sharing', { id: doc, action: 'list' })).error?.error).toBe('role_insufficient')
    // 狭めた答えにも、広げる頼みの答えにも、今の共有が付く（頼みの間は、何も変わっていない）。
    const lowered = await w.callTool(key, 'set_sharing', {
      id: doc,
      metaRev: 0,
      action: 'change',
      shareId: share,
      role: 'viewer',
    })
    expect(lowered.data?.shares).toEqual([expect.objectContaining({ id: share, role: 'viewer' })])
    const asked = await w.callTool(key, 'set_sharing', { id: doc, metaRev: 1, action: 'add', subject: { type: 'org' } })
    expect(asked.data).toMatchObject({ status: 'approval_required' })
    expect(asked.data?.shares).toEqual([expect.objectContaining({ id: share, role: 'viewer' })])
    // 変える操作には metaRev が要る。
    expect((await w.callTool(key, 'set_sharing', { id: doc, action: 'revoke', shareId: share })).error?.error).toBe(
      'meta_rev_required',
    )
  })

  test('while writes are frozen the tool answers 503 maintenance and writes nothing', async () => {
    const { w, doc } = await sharingWorld()
    const key = await w.key('u-own', ['artifacts:read', 'sharing:write'])
    w.setEnv({ WRITE_FREEZE: '1' })
    const res = await w.callTool(key, 'set_sharing', { id: doc, metaRev: 0, action: 'add', subject: { type: 'org' } })
    expect(res.error).toMatchObject({ error: 'maintenance', status: 503 })
    expect(w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })

  test('bad input is refused before anything is asked (link roles, ids, missing fields)', async () => {
    const { w, doc } = await sharingWorld()
    const key = await w.key('u-own', ['artifacts:read', 'sharing:write'])
    const call = (args: Record<string, unknown>) => w.callTool(key, 'set_sharing', { id: doc, metaRev: 0, ...args })
    expect((await call({ action: 'add', subject: { type: 'link' }, role: 'editor' })).error?.error).toBe(
      'link_role_viewer_only',
    )
    expect((await call({ action: 'add' })).error?.error).toBe('subject_required')
    expect((await call({ action: 'change', shareId: 'nope', role: 'viewer' })).error?.error).toBe('not_found')
    expect((await call({ action: 'revoke' })).error?.error).toBe('share_id_required')
    expect((await call({ action: 'add', subject: { type: 'user', email: 'nobody@example.com' } })).error?.error).toBe(
      'user_not_found',
    )
    expect((await call({ action: 'add', subject: { type: 'user', userId: 'u-own' } })).error?.error).toBe(
      'cannot_share_with_owner',
    )
    expect(w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
  })
})

describe('set_sharing in the cloud deployment (TM-4)', () => {
  test('naming a person by email gives one fixed answer, asks no approval and looks nobody up', async () => {
    const { w, doc, live } = await sharingWorld()
    const key = await w.key('u-own', ['artifacts:read', 'sharing:write'])
    w.setEnv({ LOGIN_PROVIDER: LOGIN_PROVIDERS.find((p) => p !== 'access') })
    const answers = new Set<string>()
    for (const email of ['mina@example.com', 'owner@example.com', 'nobody@example.com', 'MINA@example.com']) {
      const res = await w.callTool(key, 'set_sharing', {
        id: doc,
        metaRev: 0,
        action: 'add',
        subject: { type: 'user', email },
        role: 'editor',
      })
      expect(res.isError).toBe(true)
      expect(res.text).not.toContain('@example.com')
      answers.add(JSON.stringify(res.error))
    }
    expect(answers.size).toBe(1)
    expect(JSON.parse([...answers][0])).toMatchObject({ error: 'invite_by_email' })
    expect(w.d1.sqlite.query('SELECT count(*) AS n FROM approvals').get()).toEqual({ n: 0 })
    expect(await live()).toEqual([])
  })
})
