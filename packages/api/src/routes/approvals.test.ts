// 承認（routes/approvals.ts。T1-8b）のテスト。SPEC 10.2 の T1-8b の判定、7.4、9.2「承認のすり替え」、6.1。
// 土台は approvals.fixture.test.ts。エージェントの頼みは `set_sharing`（本物の入口の判定）、決めるのは人（セッション）。

import { describe, expect, test } from 'bun:test'
import { and, eq, isNull } from 'drizzle-orm'
import { app as realApp } from '../app'
import { approvals, auditLog, events, oauthGrants, orgMembers, shares } from '../db/schema'
import { seedArtifact, seedShare } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { SESSION_COOKIE } from '@app/shared'
import { APPROVAL_PENDING_MAX, APPROVAL_TTL_MS } from './approvals'
import { type ApprovalFixture, HOUR, ORIGIN, approvalFixture } from './approvals.fixture.test'

const liveShares = (t: ApprovalFixture, artifactId = t.cast.doc) =>
  t.db
    .select()
    .from(shares)
    .where(and(eq(shares.artifactId, artifactId), isNull(shares.revokedAt)))

const shareTo = async (t: ApprovalFixture, userId: string) =>
  (await liveShares(t)).find((row) => row.subjectId === userId)

const approvalRow = async (t: ApprovalFixture, id: string) =>
  (await t.db.select().from(approvals).where(eq(approvals.id, id)))[0]

const auditActions = async (t: ApprovalFixture) =>
  (await t.db.select({ action: auditLog.action }).from(auditLog)).map((r) => r.action)

describe('an agent cannot widen sharing without a person', () => {
  for (const kind of ['api_key', 'oauth'] as const) {
    test(`${kind}: "add" makes a waiting approval and shares nothing; the owner sees what would widen`, async () => {
      const t = await approvalFixture()
      const agent = kind === 'api_key' ? await t.apiKey() : await t.oauth()
      const before = await liveShares(t)
      const metaRev = await t.metaRev()
      const res = await t.agentCall(agent, {
        id: t.cast.doc,
        metaRev,
        action: 'add',
        subject: { type: 'user', userId: t.cast.outsider },
        role: 'editor',
        expiresAt: new Date(t.clock.now + 48 * HOUR).toISOString(),
      })
      expect(res.ok).toBe(true)
      expect(res.data.status).toBe('approval_required')
      expect(res.data.approvalUrl).toBe(`${ORIGIN}/approvals/${res.data.approvalId}`)
      expect(res.data.expiresAt).toBe(new Date(t.clock.now + APPROVAL_TTL_MS).toISOString())
      // 何も広がっていない。番号も進んでいない。ゲストも足されていない。
      expect(await liveShares(t)).toEqual(before)
      expect(await t.metaRev()).toBe(metaRev)
      expect(await t.db.select().from(orgMembers).where(eq(orgMembers.userId, t.cast.outsider))).toHaveLength(1) // 別の組織の所属だけ
      expect(await auditActions(t)).toEqual(['approval.request'])

      const view = await t.view(res.data.approvalId)
      expect(view.status).toBe(200)
      const a = view.body.approval
      expect(a.state).toBe('pending')
      expect(a.artifact.id).toBe(t.cast.doc)
      expect(a.requester).toEqual({
        via: kind,
        agentName: kind === 'api_key' ? 'Deploy bot' : 'Helper Agent',
        onBehalfOf: null, // 表示名の無い人（画面は「利用者」）。メールは出さない
      })
      // 相手は、表示名に加えて、メールと短い ID も出す（オーナーだけが読む。6.1 の例外。直しの一覧の 40）。
      expect(a.change).toEqual({
        kind: 'add',
        subject: {
          type: 'user',
          name: null,
          email: `${t.cast.outsider}@example.com`,
          shortId: t.cast.outsider.slice(0, 8),
          outsider: true,
        },
        after: { role: 'editor', version: 'latest', expiresAt: new Date(t.clock.now + 48 * HOUR).toISOString() },
      })
      expect(a.baseMetaRev).toBe(metaRev)
      expect(a.changeHash).toMatch(/^[0-9a-f]{64}$/)
      expect(a.notCarriedOut).toBe(false)
      // 頼んだ人（エージェント経由の人）のメールは出さない。
      expect(JSON.stringify(view.body).split('@example').length).toBe(2)
    })
  }

  test('the agent cannot approve its own request (approval.decide is for a person) — nor through the share API', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey(['artifacts:read', 'sharing:write'])
    const id = await t.ask(agent, { subject: { type: 'org' } })
    const before = t.everything()
    const hash = (await t.view(id)).body.approval.changeHash
    const asAgent = await t.approve(id, agent, hash)
    expect(asAgent.status).toBe(403)
    expect(asAgent.body.error).toBe('session_required')
    expect((await t.view(id, agent)).status).toBe(403)
    expect((await t.reject(id, agent)).status).toBe(403)
    const direct = await t.request(
      'POST',
      `/artifacts/${t.cast.doc}/shares`,
      { metaRev: await t.metaRev(), subject: { type: 'org' } },
      agent,
    )
    expect(direct.body.error).toBe('approval_required')
    expect(t.everything()).toBe(before)
  })

  test('OAuth consent alone does not widen: a token with sharing:write still gets an approval, never a share', async () => {
    const t = await approvalFixture()
    const agent = await t.oauth(['artifacts:read', 'artifacts:write', 'sharing:write'])
    for (const subject of [{ type: 'org' }, { type: 'link' }, { type: 'user', userId: t.cast.member }]) {
      const res = await t.agentCall(agent, { id: t.cast.doc, metaRev: await t.metaRev(), action: 'add', subject })
      expect(res.data.status).toBe('approval_required')
    }
    const [viewerShare] = (await liveShares(t)).filter((r) => r.subjectId === t.cast.viewer)
    const raise = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'change',
      shareId: viewerShare.id,
      role: 'editor',
    })
    expect(raise.data.status).toBe('approval_required')
    expect((await shareTo(t, t.cast.viewer))?.role).toBe('viewer')
    expect(t.snapshots).toEqual([]) // 公開リンクのために版を写させてもいない
    expect((await liveShares(t)).some((r) => r.subjectType !== 'user')).toBe(false)
  })

  test('without sharing:write the tool is refused at the door (scope_missing), and nothing is asked', async () => {
    const t = await approvalFixture()
    const agent = await t.oauth(['artifacts:read', 'artifacts:write'])
    const before = t.everything()
    const res = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'add',
      subject: { type: 'org' },
    })
    expect(res.error.error).toBe('scope_missing')
    expect(t.everything()).toBe(before)
  })

  test('an agent of someone who is not the owner cannot even ask (403 for a role, not_found otherwise)', async () => {
    const t = await approvalFixture()
    const before = t.everything()
    const editor = await t.apiKey(['artifacts:read', 'sharing:write'], t.cast.editor)
    const res = await t.agentCall(editor, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'add',
      subject: { type: 'org' },
    })
    expect(res.error.error).toBe('role_insufficient')
    const member = await t.apiKey(['artifacts:read', 'sharing:write'], t.cast.member)
    const hidden = await t.agentCall(member, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'add',
      subject: { type: 'org' },
    })
    expect(hidden.error).toEqual({ ...NOT_FOUND_BODY, status: 404 })
    expect(t.everything()).toBe(before)
  })
})

describe('approving runs the change once, through the same share write', () => {
  test('approve → the share exists, metaRev moves by one, the approval is used; a second approve does nothing', async () => {
    const t = await approvalFixture()
    const agent = await t.oauth()
    const id = await t.ask(agent, { subject: { type: 'user', userId: t.cast.member }, role: 'commenter' })
    const metaRev = await t.metaRev()
    const ok = await t.approve(id)
    expect(ok.status).toBe(200)
    expect(ok.body.approval.state).toBe('approved')
    expect(ok.body.share).toMatchObject({ subject: { type: 'user', userId: t.cast.member }, role: 'commenter' })
    expect(ok.body.metaRev).toBe(metaRev + 1)
    expect((await shareTo(t, t.cast.member))?.role).toBe('commenter')
    const row = await approvalRow(t, id)
    expect(row).toMatchObject({ status: 'approved', decidedBy: t.cast.owner, consumedAt: t.clock.now })
    expect(t.notices).toEqual([{ id: t.cast.doc, notice: { kind: 'access-changed' } }])
    expect(await auditActions(t)).toEqual(['approval.request', 'approval.approve', 'share.create'])

    const before = t.everything()
    const again = await t.approve(id, t.cast.owner, row.changeHash)
    expect(again.status).toBe(409)
    expect(again.body.error).toBe('approval_decided')
    expect(t.everything()).toBe(before)
  })

  // fix 37・39: 承認つきの変更の監査には、頼んだエージェント（経路と認証情報）と承認した人の両方が残り、
  // detail の approvalId で、承認の監査の行とつながる。出来事 share.changed の「だれが」もエージェント。
  for (const kind of ['api_key', 'oauth'] as const) {
    test(`${kind}: the share audit row names the agent and the approver, and links to the approval`, async () => {
      const t = await approvalFixture()
      const agent = kind === 'api_key' ? await t.apiKey() : await t.oauth()
      const id = await t.ask(agent, { subject: { type: 'user', userId: t.cast.member }, role: 'commenter' })
      expect((await t.approve(id)).status).toBe(200)
      const rows = await t.db.select().from(auditLog)
      const share = rows.find((r) => r.action === 'share.create')
      const approved = rows.find((r) => r.action === 'approval.approve')
      expect(share).toMatchObject({
        actorVia: kind,
        actorCredentialId: agent.credentialId,
        actorUserId: t.cast.owner,
        requestedBy: t.cast.owner,
      })
      expect(share?.detail).toMatchObject({ approvalId: id, approvedBy: t.cast.owner })
      expect(approved).toMatchObject({ targetType: 'approval', targetId: id, actorVia: 'session' })
      const [event] = await t.db.select().from(events).where(eq(events.type, 'share.changed'))
      expect(event).toMatchObject({ actorVia: kind, actorCredentialId: agent.credentialId })
      // 共有の行の作った人は、決めた人（ログインした人）のまま。
      expect((await shareTo(t, t.cast.member))?.createdBy).toBe(t.cast.owner)
    })
  }

  test('a share made directly by the owner carries no approval in its audit row', async () => {
    const t = await approvalFixture()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/shares`, {
      metaRev: await t.metaRev(),
      subject: { type: 'org' },
    })
    expect(res.status).toBe(201)
    const [row] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'share.create'))
    expect(row).toMatchObject({ actorVia: 'session', actorCredentialId: null })
    expect(row?.detail).not.toHaveProperty('approvalId')
  })

  test('two approvals at the same moment: exactly one runs', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    const results = await Promise.all([t.approve(id, t.cast.owner, hash), t.approve(id, t.cast.owner, hash)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await liveShares(t)).filter((r) => r.subjectType === 'org')).toHaveLength(1)
    // 負けた側は、実行に進んでいない（使った印は1回だけ。勝った側の「承認」も、上書きされていない）。
    expect((await approvalRow(t, id)).status).toBe('approved')
    expect(await auditActions(t)).toEqual(['approval.request', 'approval.approve', 'share.create'])
  })

  test('a change that lands between reading and using the approval stops it before anything runs', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    // 使った印を付ける文の直前（同じ取引の中）に、オーナーが題を変えた（番号が進んだ）ことにする。
    let slipped = false
    t.d1.failWhen((text) => {
      if (!slipped && /^update "approvals" set "status"/i.test(text)) {
        slipped = true
        t.d1.sqlite.run(`UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = '${t.cast.doc}'`)
      }
      return false
    })
    const res = await t.approve(id, t.cast.owner, hash)
    expect(slipped).toBe(true)
    expect(res.body.error).toBe('approval_invalid')
    // 印は付かず、共有の書き込みにも進んでいない（実行の後で断られた、ではない）。
    expect(await auditActions(t)).toEqual(['approval.request', 'approval.invalidate'])
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('a public link: approving creates it and shows its URL once, to the person who approved', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.oauth(), { subject: { type: 'link' }, version: 'current' })
    expect((await t.view(id)).body.approval.change.subject).toEqual({
      type: 'link',
      name: null,
      email: null,
      shortId: null,
      outsider: true,
    })
    const ok = await t.approve(id)
    expect(ok.status).toBe(200)
    expect(ok.body.url).toStartWith(`${ORIGIN}/s#`) // 新しい形（T2b-8）
    expect(ok.body.share).toMatchObject({ subject: { type: 'link' }, role: 'viewer', version: 2 })
    expect(t.snapshots).toHaveLength(1) // 版を写したのは、承認の後だけ
  })

  test('widening an existing share (a higher role) also waits, and runs after approval', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey()
    const viewerShare = await shareTo(t, t.cast.viewer)
    const res = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'change',
      shareId: viewerShare?.id,
      role: 'editor',
      expiresAt: null,
    })
    expect(res.data.status).toBe('approval_required')
    const v = (await t.view(res.data.approvalId)).body.approval
    expect(v.change).toMatchObject({
      kind: 'update',
      before: { role: 'viewer', version: 'latest', expiresAt: null },
      after: { role: 'editor', expiresAt: null },
    })
    expect((await t.approve(res.data.approvalId)).status).toBe(200)
    expect((await shareTo(t, t.cast.viewer))?.role).toBe('editor')
  })

  test('reject: nothing changes, and it cannot be approved afterwards', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    const rejected = await t.reject(id)
    expect(rejected.status).toBe(200)
    expect(rejected.body.approval.state).toBe('rejected')
    const before = t.everything()
    expect((await t.approve(id, t.cast.owner, hash)).body.error).toBe('approval_decided')
    expect((await t.reject(id)).body.error).toBe('approval_decided')
    expect(t.everything()).toBe(before)
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('the same request twice gives the same approval; too many waiting requests are refused', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey()
    const first = await t.ask(agent, { subject: { type: 'org' } })
    expect(await t.ask(agent, { subject: { type: 'org' } })).toBe(first)
    for (let i = 1; i < APPROVAL_PENDING_MAX; i++) {
      await t.ask(agent, { subject: { type: 'org' }, expiresAt: new Date(t.clock.now + (i + 1) * HOUR).toISOString() })
    }
    const over = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'add',
      subject: { type: 'org' },
      role: 'editor',
    })
    expect(over.error.error).toBe('too_many_pending_approvals')
    expect(over.error.status).toBe(429)
  })
})

describe('an approval is bound to the target, the change and metaRev', () => {
  test('metaRev moved after the request (another sharing change) → invalid; approving does nothing', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'user', userId: t.cast.member } })
    const hash = (await t.view(id)).body.approval.changeHash
    // オーナーが画面で別の共有を変えた（番号が進む）。
    const viewerShare = await shareTo(t, t.cast.viewer)
    expect((await t.request('DELETE', `/shares/${viewerShare?.id}`)).status).toBe(200)
    const shown = (await t.view(id)).body.approval
    expect(shown.state).toBe('invalid')
    expect(shown.invalidReason).toBe('meta_rev_changed')
    const res = await t.approve(id, t.cast.owner, hash)
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('approval_invalid')
    expect(await shareTo(t, t.cast.member)).toBeUndefined()
    expect((await approvalRow(t, id)).status).toBe('invalid')
  })

  test('a title change also moves metaRev and invalidates the approval', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    t.d1.sqlite.run(`UPDATE artifacts SET meta_rev = meta_rev + 1, title = 'renamed' WHERE id = '${t.cast.doc}'`)
    expect((await t.approve(id)).body.error).toBe('approval_invalid')
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('the stored change was altered after the request (viewer → editor) → invalid; nothing runs', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'user', userId: t.cast.member }, role: 'viewer' })
    const hash = (await t.view(id)).body.approval.changeHash
    t.d1.sqlite.run(`UPDATE approvals SET change = json_set(change, '$.role', 'editor') WHERE id = '${id}'`)
    const shown = (await t.view(id)).body.approval
    expect(shown.state).toBe('invalid')
    expect(shown.invalidReason).toBe('changed')
    expect((await t.approve(id, t.cast.owner, hash)).body.error).toBe('approval_invalid')
    expect(await shareTo(t, t.cast.member)).toBeUndefined()
  })

  test('the target was swapped to another item after the request → invalid', async () => {
    const t = await approvalFixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    t.d1.sqlite.run(`UPDATE approvals SET artifact_id = '${other}' WHERE id = '${id}'`)
    expect((await t.approve(id)).body.error).toBe('approval_invalid')
    expect((await liveShares(t, other)).length).toBe(0)
  })

  test('the screen must send back the hash it showed; another hash changes nothing (still waiting)', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const before = t.everything()
    const res = await t.approve(id, t.cast.owner, 'f'.repeat(64))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('approval_mismatch')
    expect(t.everything()).toBe(before)
    expect((await t.request('POST', `/approvals/${id}/approve`, {})).status).toBe(422)
  })

  test('after 24 hours the approval has expired (the clock is replaced, nothing waits)', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    t.clock.now += APPROVAL_TTL_MS - 1
    expect((await t.view(id)).body.approval.state).toBe('pending')
    t.clock.now += 1
    expect((await t.view(id)).body.approval.state).toBe('expired')
    const res = await t.approve(id, t.cast.owner, hash)
    expect(res.body.error).toBe('approval_expired')
    expect((await approvalRow(t, id)).status).toBe('expired')
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('reading an approval writes nothing (also while frozen); approving while frozen is 503 and writes nothing', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    t.clock.now += APPROVAL_TTL_MS // 期限切れ（読むときは計算だけ）
    const before = t.everything()
    expect((await t.view(id)).body.approval.state).toBe('expired')
    expect(t.everything()).toBe(before)
    t.clock.now -= APPROVAL_TTL_MS
    t.env.WRITE_FREEZE = '1'
    expect((await t.view(id)).status).toBe(200)
    expect((await t.approve(id, t.cast.owner, hash)).status).toBe(503)
    expect((await t.reject(id)).status).toBe(503)
    const frozenAsk = await t.agentCall(await t.apiKey(), {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'add',
      subject: { type: 'org' },
    })
    expect(frozenAsk.error.error).toBe('maintenance')
    t.env.WRITE_FREEZE = '0'
  })
})

describe('permissions are checked again when the change runs', () => {
  test('only the owner decides: everyone else is refused (403 with a role, the same 404 without)', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    const before = t.everything()
    const expected = {
      editor: 403,
      commenter: 403,
      viewer: 403,
      guestEditor: 403,
      admin: 404,
      orgOwner: 404,
      member: 404,
      outsider: 404,
      removed: 404,
      inactive: 403,
    } as const
    for (const [who, status] of Object.entries(expected)) {
      const userId = t.cast[who as keyof typeof expected]
      const seen = await t.view(id, userId)
      const approved = await t.approve(id, userId, hash)
      const rejected = await t.reject(id, userId)
      for (const res of [seen, approved, rejected]) {
        expect(`${who}:${res.status}`).toBe(`${who}:${status}`)
        if (status === 404) expect(res.body).toEqual(NOT_FOUND_BODY)
      }
    }
    expect((await t.view('no-such-approval')).body).toEqual(NOT_FOUND_BODY)
    expect((await t.view('bad id!')).status).toBe(404)
    expect(t.everything()).toBe(before)
  })

  test('the agent’s access was revoked after the request → invalid, nothing runs', async () => {
    const t = await approvalFixture()
    const agent = await t.oauth()
    const id = await t.ask(agent, { subject: { type: 'org' } })
    await t.db.update(oauthGrants).set({ revokedAt: t.clock.now }).where(eq(oauthGrants.id, agent.credentialId))
    const shown = (await t.view(id)).body.approval
    expect(shown.state).toBe('invalid')
    expect(shown.invalidReason).toBe('agent_access_changed')
    expect((await t.approve(id)).body.error).toBe('approval_invalid')
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('the owner left the organization after the request → they cannot decide any more (404)', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'org' } })
    const hash = (await t.view(id)).body.approval.changeHash
    t.d1.sqlite.run(
      `UPDATE org_members SET removed_at = ${t.clock.now} WHERE org_id = '${t.cast.orgId}' AND user_id = '${t.cast.owner}'`,
    )
    expect((await t.approve(id, t.cast.owner, hash)).status).toBe(404)
    expect((await liveShares(t)).some((r) => r.subjectType === 'org')).toBe(false)
  })

  test('the share write refuses at run time (the person was removed meanwhile) → the approval becomes invalid', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'user', userId: t.cast.member } })
    t.d1.sqlite.run(
      `UPDATE org_members SET removed_at = ${t.clock.now} WHERE org_id = '${t.cast.orgId}' AND user_id = '${t.cast.member}'`,
    )
    const res = await t.approve(id)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'approval_invalid', cause: 'user_removed' })
    const row = await approvalRow(t, id)
    expect(row).toMatchObject({ status: 'invalid', consumedAt: null, decidedBy: null })
    expect(await shareTo(t, t.cast.member)).toBeUndefined()
  })

  test('the change could not be checked at run time (503) → back to waiting, and it can be approved later', async () => {
    const t = await approvalFixture()
    const id = await t.ask(await t.apiKey(), { subject: { type: 'link' } })
    t.snapshot.fail = { ok: false, reason: 'unreachable' }
    const failed = await t.approve(id)
    expect(failed.status).toBe(503)
    expect((await approvalRow(t, id)).status).toBe('pending')
    t.snapshot.fail = null
    expect((await t.approve(id)).status).toBe(200)
    expect((await liveShares(t)).filter((r) => r.subjectType === 'link')).toHaveLength(1)
  })
})

describe('narrowing needs no approval', () => {
  test('revoke, a lower role and an earlier end go through at once (and only within the named item)', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey()
    const editorShare = await shareTo(t, t.cast.editor)
    const lower = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'change',
      shareId: editorShare?.id,
      role: 'viewer',
    })
    expect(lower.data).toMatchObject({ status: 'changed', share: { role: 'viewer' } })
    const commenterShare = await shareTo(t, t.cast.commenter)
    const revoke = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'revoke',
      shareId: commenterShare?.id,
    })
    expect(revoke.data).toMatchObject({ status: 'changed', share: { state: 'revoked' } })
    // 期限を縮める（期限なし → 期限あり）。
    const viewerShare = await shareTo(t, t.cast.viewer)
    const shorter = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: await t.metaRev(),
      action: 'change',
      shareId: viewerShare?.id,
      expiresAt: new Date(t.clock.now + HOUR).toISOString(),
    })
    expect(shorter.data.status).toBe('changed')
    expect(t.rowsOf('approvals')).toEqual([])

    // ほかの文書の共有を、この文書の名で変えられない（同じオーナーの、生きている別の文書でも）。
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const otherShare = await seedShare(t.db, {
      artifactId: other,
      userId: t.cast.member,
      role: 'viewer',
      createdBy: t.cast.owner,
    })
    for (const action of ['revoke', 'change'] as const) {
      const elsewhere = await t.agentCall(agent, {
        id: t.cast.doc,
        metaRev: await t.metaRev(other),
        action,
        shareId: otherShare,
        ...(action === 'change' ? { role: 'viewer' } : {}),
      })
      expect(elsewhere.error).toEqual({ ...NOT_FOUND_BODY, status: 404 })
    }
    expect((await liveShares(t, other)).map((r) => r.id)).toEqual([otherShare])
    // 古い番号は、狭める変更でも断る。
    const stale = await t.agentCall(agent, {
      id: t.cast.doc,
      metaRev: 0,
      action: 'change',
      shareId: viewerShare?.id,
      role: 'viewer',
    })
    expect(stale.error.error).toBe('meta_rev_conflict')
  })
})

describe('the approval screen cannot be driven by another site', () => {
  const cookie = `${SESSION_COOKIE}=signed`
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    // 公開リンクの鍵（T2b-8）。テストだけの値。
    LINK_TOKEN_KEY: 'test-link-token-key-for-api-tests-0123456789abcdef',
    DB: {
      withSession: () => ({
        prepare: () => {
          throw new Error('no query expected')
        },
        batch: () => {
          throw new Error('no query expected')
        },
        getBookmark: () => null,
      }),
    },
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }) },
  }

  test('approve and reject from a foreign origin (or no origin) are refused with 403 before anything is read', async () => {
    for (const action of ['approve', 'reject']) {
      for (const headers of [{ cookie, Origin: 'https://evil.example' }, { cookie }]) {
        const res = await realApp.request(`${ORIGIN}/api/approvals/a1/${action}`, { method: 'POST', headers }, env)
        expect(res.status).toBe(403)
        expect(((await res.json()) as { error: string }).error).toBe('csrf')
      }
    }
  })

  test('the API and the screen are never framed (X-Frame-Options DENY, frame-ancestors none)', async () => {
    for (const path of ['/api/approvals/a1', '/approvals/a1']) {
      const res = await realApp.request(`${ORIGIN}${path}`, {}, env)
      expect(res.headers.get('X-Frame-Options')).toBe('DENY')
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    }
  })
})
