// 承認の直し（段1の残りの直し B の 38・40）。土台は approvals.fixture.test.ts。
//   38: 印を付けた後に落ちた承認は「承認済み」に見えて何も起きていない。「承認済みで meta_rev が元のまま」なら、
//       承認の画面（`notCarriedOut`）とエージェントへの答え（set_sharing の list）で、もう1度頼むよう伝える。
//   40: 承認の画面で、相手を表示名だけでなく、メールか短い ID も出す（似せた表示名への対策）。

import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { approvals, users } from '../db/schema'
import { APPROVAL_EXECUTION_GRACE_MS } from './approvals'
import { type ApprovalFixture, HOUR, approvalFixture } from './approvals.fixture.test'
import { NOT_CARRIED_OUT_MESSAGE } from '../mcp/tools/set-sharing'

/** 印を付けた直後に落ちた（共有の書き込みまで届かなかった）承認を作る。 */
async function crashAfterClaim(t: ApprovalFixture, id: string) {
  await t.db
    .update(approvals)
    .set({ status: 'approved', decidedBy: t.cast.owner, decidedAt: t.clock.now, consumedAt: t.clock.now })
    .where(eq(approvals.id, id))
}

const list = (t: ApprovalFixture, agent: Parameters<ApprovalFixture['agentCall']>[0]) =>
  t.agentCall(agent, { id: t.cast.doc, action: 'list' })

describe('fix 38: an approval that was claimed but never carried out says so', () => {
  test('after the grace the screen shows notCarriedOut, the agent hears it in list, and asking again works', async () => {
    const t = await approvalFixture()
    const agent = await t.oauth()
    const subject = { type: 'user', userId: t.cast.member }
    const id = await t.ask(agent, { subject, role: 'commenter' })
    const metaRev = await t.metaRev()
    await crashAfterClaim(t, id)
    const claimedAt = t.clock.now

    // 実行の最中と見分けがつかない間は、まだ言わない。
    t.clock.now = claimedAt + APPROVAL_EXECUTION_GRACE_MS - 1
    expect((await t.view(id)).body.approval).toMatchObject({ state: 'approved', notCarriedOut: false })
    expect((await list(t, agent)).data).not.toHaveProperty('notCarriedOut')

    t.clock.now = claimedAt + APPROVAL_EXECUTION_GRACE_MS
    expect((await t.view(id)).body.approval).toMatchObject({ state: 'approved', notCarriedOut: true })
    const listed = (await list(t, agent)).data
    expect(listed.notCarriedOut).toEqual([{ approvalId: id, approvedAt: new Date(claimedAt).toISOString() }])
    expect(listed.notCarriedOutMessage).toBe(NOT_CARRIED_OUT_MESSAGE)
    expect(await t.metaRev()).toBe(metaRev)

    // もう1度頼むと、新しい承認ができ、承認すれば実行される。古いものは、もう「実行されなかった」と言わない。
    const again = await t.ask(agent, { subject, role: 'commenter' })
    expect(again).not.toBe(id)
    expect((await t.approve(again)).status).toBe(200)
    expect(await t.metaRev()).toBe(metaRev + 1)
    expect((await t.view(id)).body.approval.notCarriedOut).toBe(false)
    expect((await list(t, agent)).data).not.toHaveProperty('notCarriedOut')
  })

  test('an approval that ran is never reported, however long ago; another agent does not see someone else’s', async () => {
    const t = await approvalFixture()
    const agent = await t.apiKey()
    const ran = await t.ask(agent, { subject: { type: 'org' } })
    expect((await t.approve(ran)).status).toBe(200)
    t.clock.now += HOUR
    expect((await t.view(ran)).body.approval).toMatchObject({ state: 'approved', notCarriedOut: false })

    const lost = await t.ask(agent, { subject: { type: 'user', userId: t.cast.member } })
    await crashAfterClaim(t, lost)
    t.clock.now += APPROVAL_EXECUTION_GRACE_MS
    // 同じ道（API キー）の、別の鍵。
    const other = await t.apiKey()
    expect((await list(t, other)).data).not.toHaveProperty('notCarriedOut')
    expect((await list(t, agent)).data.notCarriedOut.map((r: { approvalId: string }) => r.approvalId)).toEqual([lost])
    // 承認の期限（24時間）を過ぎたら、もう言わない。
    t.clock.now += 24 * HOUR
    expect((await list(t, agent)).data).not.toHaveProperty('notCarriedOut')
  })
})

describe('fix 40: the approval screen names the person with an email or a short id, not only the display name', () => {
  test('two people with the same display name are told apart by email and short id', async () => {
    const t = await approvalFixture()
    await t.db.update(users).set({ name: 'Mina' }).where(eq(users.id, t.cast.member))
    await t.db.update(users).set({ name: 'Mina' }).where(eq(users.id, t.cast.editor))
    const agent = await t.apiKey()
    const a = (await t.view(await t.ask(agent, { subject: { type: 'user', userId: t.cast.member } }))).body.approval
      .change.subject
    const b = (await t.view(await t.ask(agent, { subject: { type: 'user', userId: t.cast.editor }, role: 'editor' })))
      .body.approval.change.subject
    expect(a).toMatchObject({ name: 'Mina', email: `${t.cast.member}@example.com`, shortId: t.cast.member.slice(0, 8) })
    expect(b).toMatchObject({ name: 'Mina', email: `${t.cast.editor}@example.com`, shortId: t.cast.editor.slice(0, 8) })
    expect(a.shortId).not.toBe(b.shortId)
  })

  test('a person without an email (the cloud version) still gets a short id; org and link have neither', async () => {
    const t = await approvalFixture()
    await t.db.update(users).set({ email: null }).where(eq(users.id, t.cast.member))
    const agent = await t.apiKey()
    const person = (await t.view(await t.ask(agent, { subject: { type: 'user', userId: t.cast.member } }))).body
      .approval.change.subject
    expect(person).toMatchObject({ email: null, shortId: t.cast.member.slice(0, 8) })
    const org = (await t.view(await t.ask(agent, { subject: { type: 'org' } }))).body.approval.change.subject
    expect(org).toEqual({ type: 'org', name: null, email: null, shortId: null, outsider: false })
  })
})
