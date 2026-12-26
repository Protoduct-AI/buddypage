// TU-3（SPEC_open_abuse_v01 の 9.3、2章の 6）: 招待メールの全体の上限と、登録したての人の少ない枠（`MAIL_CAPS`）。
//
// 判定:
// - 設定が無い・空なら、今と同じ（全体の上限なし、新しい人の枠なし）。
// - 読めない・形が違う設定は、使えない設定（`/api/health` が 503 と `MAIL_CAPS`、入れる口は「使えない」）。
// - 全体の上限ちょうどで断る（`limit_global`）。同時に入れても越えない。
// - 登録から 7 日の人は、文書への招待が 5 通まで。組織への招待は 20 通まで。8 日目は 20 通。
import { describe, expect, test } from 'bun:test'
import { app as realApp } from '../app'
import { seedArtifact, seedMember, seedOrg, seedUser } from '../db/seed'
import { makeDb } from '../test/harness'
import { readMailCaps, readMailConfig } from './config'
import { DAY_MS, type EnqueueMail, MAIL_LIMITS, enqueueMail } from './outbox'

const NOW = 1_800_000_000_000
const binding = { send: async () => ({ messageId: 'm' }) } as unknown as SendEmail
const CAPS = { invitesPerDay: 6, newAccountDays: 7, newAccountInvitesPerDay: 2 }

async function world(caps: unknown = CAPS) {
  const db = makeDb()
  const env = { MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'notify@example.com', MAIL: binding, MAIL_CAPS: caps }
  const org = await seedOrg(db, { kind: 'team' })
  const person = async (ageDays: number) => {
    const id = await seedUser(db, { createdAt: NOW - ageDays * DAY_MS, updatedAt: NOW })
    await seedMember(db, org, id, 'owner')
    return id
  }
  const doc = await seedArtifact(db, { orgId: org, ownerId: await person(100) })
  let n = 0
  const invite = (actor: string, over: Partial<EnqueueMail> = {}) =>
    enqueueMail(db, env, {
      orgId: org,
      template: 'invite.artifact',
      locale: 'en',
      to: { email: `p${++n}@example.org` },
      actorUserId: actor,
      artifactId: doc,
      check: { userId: actor, artifactAction: 'artifact.read' },
      linkPath: `/invite/${crypto.randomUUID()}`,
      dedupeKey: `invite-test:${crypto.randomUUID()}`,
      now: NOW,
      ...over,
    })
  const orgInvite = (actor: string, over: Partial<EnqueueMail> = {}) =>
    invite(actor, {
      template: 'invite.org',
      artifactId: null,
      check: { userId: actor, orgAction: 'org.members.manage' },
      ...over,
    })
  return { db, env, person, invite, orgInvite }
}

const statuses = (rs: { status: string; reason?: string }[]) =>
  rs.map((r) => (r.status === 'refused' ? `refused:${r.reason}` : r.status))

describe('MAIL_CAPS is read strictly (TU-3)', () => {
  test('missing or empty means no caps; good values are read from a string or an object', () => {
    for (const none of [undefined, null, '', '  ', '{}', {}])
      expect(readMailCaps(none)).toEqual({ ok: true, caps: null })
    const good = { ok: true, caps: { invitesPerDay: 300, newAccount: { days: 7, invitesPerDay: 5 } } }
    expect(readMailCaps('{"invitesPerDay": 300, "newAccountDays": 7, "newAccountInvitesPerDay": 5}')).toEqual(good)
    expect(readMailCaps({ invitesPerDay: 300, newAccountDays: 7, newAccountInvitesPerDay: 5 })).toEqual(good)
    expect(readMailCaps('{"invitesPerDay": 10}')).toEqual({ ok: true, caps: { invitesPerDay: 10, newAccount: null } })
  })

  test('unreadable or wrong shapes are unusable, and make the mail settings unusable with the setting named', async () => {
    for (const bad of [
      'not json',
      '[]',
      '300',
      '{"invitesPerDay": 0}',
      '{"invitesPerDay": 1.5}',
      '{"invitesPerDay": "300"}',
      '{"invitesPerDay": 300, "extra": 1}',
      '{"newAccountDays": 7}',
      '{"newAccountInvitesPerDay": 5}',
      '{"newAccountDays": 0, "newAccountInvitesPerDay": 5}',
      '{"newAccountDays": 7, "newAccountInvitesPerDay": -1}',
    ]) {
      expect(readMailCaps(bad)).toEqual({ ok: false })
      expect(
        readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'n@example.com', MAIL: binding, MAIL_CAPS: bad }),
      ).toEqual({
        ok: false,
        problem: { setting: 'MAIL_CAPS', reason: 'invalid' },
      })
    }
    const w = await world('not json')
    const actor = await w.person(100)
    expect(await w.invite(actor)).toEqual({ status: 'off', mode: 'unavailable' })
    const health = await realApp.request('https://app.example.test/api/health', {}, {
      MAIL_PROVIDER: 'cloudflare',
      MAIL_FROM: 'n@example.com',
      MAIL: binding,
      MAIL_CAPS: '{"invitesPerDay": "lots"}',
    } as never)
    expect(health.status).toBe(503)
    expect(await health.json()).toEqual({ status: 'misconfigured', setting: 'MAIL_CAPS', reason: 'invalid' })
  })
})

describe('the global cap and the new-account allowance (TU-3)', () => {
  test('without caps it is as before: 20 per person, also for a brand new account', async () => {
    const w = await world('')
    const fresh = await w.person(0)
    const rs = []
    for (let i = 0; i <= MAIL_LIMITS.invitesPerActorPerDay; i++) rs.push(await w.invite(fresh))
    expect(rs.filter((r) => r.status === 'queued')).toHaveLength(MAIL_LIMITS.invitesPerActorPerDay)
    expect(rs.at(-1)).toEqual({ status: 'refused', reason: 'limit_actor' })
  })

  test('the whole deployment stops exactly at the cap, also when many come at once; a day later it opens again', async () => {
    const w = await world({ invitesPerDay: 6 })
    const people = await Promise.all([1, 2, 3].map(() => w.person(100)))
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => w.invite(people[i % 3] as string)))
    expect(rs.filter((r) => r.status === 'queued')).toHaveLength(6)
    expect(
      rs.filter((r) => r.status === 'refused').every((r) => r.status === 'refused' && r.reason === 'limit_global'),
    ).toBe(true)
    // 組織への招待も、全体の数に入る。
    expect(await w.orgInvite(people[0] as string)).toEqual({ status: 'refused', reason: 'limit_global' })
    expect((await w.invite(people[0] as string, { now: NOW + DAY_MS + 1 })).status).toBe('queued')
  })

  test('a person registered in the last 7 days gets 2 document invites (here), org invites stay at 20; day 8 gets 20', async () => {
    const w = await world({ newAccountDays: 7, newAccountInvitesPerDay: 2 })
    const fresh = await w.person(6.9)
    expect(statuses([await w.invite(fresh), await w.invite(fresh), await w.invite(fresh)])).toEqual([
      'queued',
      'queued',
      'refused:limit_actor',
    ])
    // 組織への招待は、今の 20 のまま（文書への招待の2通と合わせて 20 まで）。
    const org = []
    for (let i = 0; i < MAIL_LIMITS.invitesPerActorPerDay; i++) org.push(await w.orgInvite(fresh))
    expect(org.filter((r) => r.status === 'queued')).toHaveLength(MAIL_LIMITS.invitesPerActorPerDay - 2)
    // 登録から 7 日を過ぎた人（8 日目）は、文書への招待も 20 通。
    const older = await w.person(7.01)
    const rs = []
    for (let i = 0; i <= MAIL_LIMITS.invitesPerActorPerDay; i++) rs.push(await w.invite(older))
    expect(rs.filter((r) => r.status === 'queued')).toHaveLength(MAIL_LIMITS.invitesPerActorPerDay)
    // 新しい人の枠も、24 時間で戻る（翌日もまだ登録から 7 日の内の人）。
    const today = await w.person(0)
    expect(statuses([await w.invite(today), await w.invite(today), await w.invite(today)])).toEqual([
      'queued',
      'queued',
      'refused:limit_actor',
    ])
    expect(statuses([await w.invite(today, { now: NOW + DAY_MS + 1 })])).toEqual(['queued'])
    expect(statuses([await w.invite(today, { now: NOW + DAY_MS + 2 })])).toEqual(['queued'])
    expect(statuses([await w.invite(today, { now: NOW + DAY_MS + 3 })])).toEqual(['refused:limit_actor'])
  })
})
