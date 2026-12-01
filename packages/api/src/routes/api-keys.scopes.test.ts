// Glance の api-key-control-grant.test.ts の5本を、T1-8a3 の範囲に合わせたもの。
// 文書・組織の経路がそろう前なので、本物のログインの門から authz につなぐテスト用の経路を使う。
import { describe, expect, test } from 'bun:test'
import { API_KEY_SCOPES, type ApiKeyScope } from '@app/shared'
import { authorize } from '../authz'
import { seedArtifact, seedLinkShare, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { checkApiKey } from '../lib/api-key'
import {
  ORIGIN,
  asKey,
  asSession,
  makeD1,
  makeEnv,
  makeExecutionContext,
  makeSessionApp,
  mintKey,
} from '../test/api-key-kit'

async function setup() {
  const d1 = makeD1()
  const { db, sqlite } = d1
  const owner = await seedUser(db)
  const org = await seedOrg(db)
  await seedMember(db, org, owner, 'owner')
  const doc = await seedArtifact(db, { orgId: org, ownerId: owner, title: 'Original' })
  const trashed = await seedArtifact(db, { orgId: org, ownerId: owner, deletedAt: Date.now(), deletedBy: owner })
  const app = makeSessionApp()
  const env = makeEnv(d1)
  const request = async (method: string, path: string, headers: Record<string, string>) => {
    const execution = makeExecutionContext()
    const response = await app.request(`${ORIGIN}/api/probe/${path}`, { method, headers }, env, execution.ctx)
    await execution.settle()
    return response
  }
  const key = async (scopes?: readonly ApiKeyScope[], userId = owner) =>
    asKey((await mintKey(db, { userId, scopes })).secret)
  const title = () => sqlite.query('SELECT title FROM artifacts WHERE id = ?').get(doc)
  return { db, sqlite, owner, org, doc, trashed, request, key, title }
}

describe('Restored scope checks for artifact permissions', () => {
  test('[upstream → rewritten] a read-only key cannot rename an artifact, and the title stays unchanged', async () => {
    const { key, request, doc, title } = await setup()
    const res = await request('PATCH', `artifacts/${doc}`, await key(['artifacts:read']))
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'scope_missing' })
    expect(title()).toEqual({ title: 'Original' })
  })

  test('[upstream → rewritten] a read-only key cannot duplicate, create or manage members', async () => {
    const { key, request, doc, org, sqlite } = await setup()
    const headers = await key(['artifacts:read'])
    for (const path of [`artifacts/${doc}/duplicate`, `orgs/${org}/artifacts`, `orgs/${org}/members`]) {
      expect((await request('POST', path, headers)).status).toBe(403)
    }
    expect(sqlite.query('SELECT count(*) AS n FROM artifacts').get()).toEqual({ n: 2 })
    expect(sqlite.query('SELECT count(*) AS n FROM org_members').get()).toEqual({ n: 1 })
  })

  test('[upstream → rewritten] the same read-only key can read an artifact it has access to', async () => {
    const { key, request, doc } = await setup()
    const headers = await key(['artifacts:read'])
    expect((await request('GET', `artifacts/${doc}`, headers)).status).toBe(200)
  })

  test('[upstream → rewritten] the same rename succeeds with artifacts:write', async () => {
    const { key, request, doc, title } = await setup()
    const headers = await key(['artifacts:write'])
    expect((await request('PATCH', `artifacts/${doc}`, headers)).status).toBe(200)
    expect(title()).toEqual({ title: 'Renamed' })
  })

  test('[upstream → rewritten] a session can rename without scopes if its role allows it', async () => {
    const { db, key, request, doc, org, owner, title } = await setup()
    const viewer = await seedUser(db)
    await seedMember(db, org, viewer)
    await seedShare(db, { artifactId: doc, userId: viewer, role: 'viewer', createdBy: owner })
    expect((await request('PATCH', `artifacts/${doc}`, asSession(owner))).status).toBe(200)
    expect((await request('PATCH', `artifacts/${doc}`, asSession(viewer))).status).toBe(403)
    expect((await request('PATCH', `artifacts/${doc}`, await key(['artifacts:write'], viewer))).status).toBe(403)
    expect(title()).toEqual({ title: 'Renamed' })
  })
})

describe('API key scope boundaries', () => {
  test('default scopes allow read and write, but require scopes for trashing and changing shares', async () => {
    const { key, request, doc } = await setup()
    const headers = await key()
    for (const method of ['GET', 'PATCH']) {
      expect((await request(method, `artifacts/${doc}`, headers)).status).toBe(200)
    }
    for (const [method, path] of [
      ['DELETE', `artifacts/${doc}`],
      ['POST', `artifacts/${doc}/shares`],
    ]) {
      const res = await request(method, path, headers)
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ error: 'scope_missing' })
    }
  })

  test('explicit delete allows trash, but even an all-scopes key cannot purge or widen sharing on its own', async () => {
    const { key, request, doc, trashed } = await setup()
    const headers = await key(API_KEY_SCOPES)
    expect((await request('DELETE', `artifacts/${doc}`, headers)).status).toBe(200)
    expect((await request('POST', `artifacts/${trashed}/purge`, headers)).status).toBe(403)
    expect((await request('DELETE', `artifacts/${doc}/shares`, headers)).status).toBe(200)
    const widen = await request('POST', `artifacts/${doc}/shares`, headers)
    expect(widen.status).toBe(403)
    expect(await widen.json()).toMatchObject({ outcome: 'needs_approval' })
  })

  test('editing a public artifact requires human approval even with write scope', async () => {
    const { db, key, request, doc, owner } = await setup()
    const headers = await key()
    expect((await request('POST', `artifacts/${doc}/content`, headers)).status).toBe(200)
    await seedLinkShare(db, { artifactId: doc, createdBy: owner })
    const res = await request('POST', `artifacts/${doc}/content`, headers)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ outcome: 'needs_approval' })
  })

  test('authorization rereads scopes and revocation after the login gate has passed', async () => {
    const { db, owner, doc, sqlite } = await setup()
    const key = await mintKey(db, { userId: owner })
    const signedIn = await checkApiKey(db, key.secret, { writeFrozen: true })
    if (!signedIn.ok) throw new Error('seeded key did not pass the gate')
    const { person } = signedIn
    expect((await authorize(db, person, doc, 'meta.rename')).ok).toBe(true)
    sqlite.run('UPDATE api_keys SET scopes = ? WHERE id = ?', [JSON.stringify(['artifacts:read']), key.id])
    expect(await authorize(db, person, doc, 'meta.rename')).toMatchObject({
      ok: false,
      reason: 'scope_missing',
      status: 403,
    })
    sqlite.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', [Date.now(), key.id])
    expect(await authorize(db, person, doc, 'artifact.read')).toMatchObject({
      ok: false,
      reason: 'unauthorized',
      detail: 'credential_revoked',
      status: 401,
    })
  })
})
