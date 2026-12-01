// T2a-11: 一覧の「最後に直した人」と、人かエージェントかの印（SPEC v05 の T2a-11 の行、v04 付録B の A1）。
// エージェントが直した文書は、一覧に、エージェントの印と、頼んだ人の名前が出る。メールは出ない。

import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { actorOf } from '../db/actor'
import { apiKeys, artifacts, oauthGrants, users } from '../db/schema'
import { seedArtifact } from '../db/seed'
import type { ArtifactView } from '../lib/artifact-list'
import { lastEditStatement } from '../lib/last-editor'
import { lastEditSummary } from '../mcp/tools/list-artifacts'
import type { Person } from '../types'
import { NOW, routeFixture } from './artifacts.fixture.test'

const write = ['artifacts:read', 'artifacts:write'] as const

async function listed(t: Awaited<ReturnType<typeof routeFixture>>, as: Person | string, id: string) {
  const res = await t.request('GET', '/artifacts', undefined, as)
  expect(res.status).toBe(200)
  const body = await res.json()
  const item = (body.items as ArtifactView[]).find((i) => i.id === id)
  if (!item) throw new Error('not listed')
  return { item, text: JSON.stringify(body) }
}

describe('一覧の「最後に直した人」（T2a-11）', () => {
  test('人が作った文書は、作った人が「最後に直した人」（人）。名前は表示名だけで、メールは出ない', async () => {
    const t = await routeFixture()
    await t.db.update(users).set({ name: '持ち主さん' }).where(eq(users.id, t.cast.owner))
    const made = await t.request('POST', '/artifacts', { kind: 'doc', orgId: t.cast.orgId })
    expect(made.status).toBe(201)
    const answer = (await made.json()) as ArtifactView
    expect(answer.lastEditedBy).toEqual({ kind: 'person', userId: t.cast.owner, name: null, avatarUrl: null })
    expect(answer.lastEditedAt).toBe(answer.createdAt)
    const { item, text } = await listed(t, t.cast.owner, answer.id)
    expect(item.lastEditedBy).toEqual({ kind: 'person', userId: t.cast.owner, name: '持ち主さん', avatarUrl: null })
    expect(text).not.toContain('@example.com')
  })

  test('エージェントが作った文書は、エージェントの印と、頼んだ人の名前とエージェントの名前。鍵の ID は出ない', async () => {
    const t = await routeFixture()
    await t.db.update(users).set({ name: '持ち主さん' }).where(eq(users.id, t.cast.owner))
    const agent = await t.apiKey([...write])
    const credentialId = (agent as { credentialId: string }).credentialId
    await t.db.update(apiKeys).set({ name: 'Claude Desktop' }).where(eq(apiKeys.id, credentialId))
    const made = await t.request('POST', '/artifacts', { kind: 'doc', orgId: t.cast.orgId }, agent)
    expect(made.status).toBe(201)
    const id = ((await made.json()) as ArtifactView).id
    const { item, text } = await listed(t, t.cast.owner, id)
    expect(item.lastEditedBy).toEqual({
      kind: 'agent',
      userId: t.cast.owner,
      name: '持ち主さん',
      avatarUrl: null,
      agentName: 'Claude Desktop',
    })
    expect(text).not.toContain(credentialId)
    expect(text).not.toContain('@example.com')
  })

  test('エージェントが直した文書（頼んだ人が鍵の持ち主と違う）: 閲覧の人の一覧にも、エージェントの印と頼んだ人の名前が出る', async () => {
    const t = await routeFixture()
    await t.db.update(users).set({ name: '編集さん' }).where(eq(users.id, t.cast.editor))
    const key = await t.apiKey([...write])
    const credentialId = (key as { credentialId: string }).credentialId
    const at = NOW + 5_000
    // 段2a の「エージェントに送る」の形: 鍵は持ち主のもの、頼んだのは編集の人。
    const statement = lastEditStatement(t.db, t.cast.doc, actorOf(key, t.cast.editor), at)
    if (!statement) throw new Error('no statement')
    await statement
    const { item, text } = await listed(t, t.cast.viewer, t.cast.doc)
    expect(item.lastEditedBy).toEqual({
      kind: 'agent',
      userId: t.cast.editor,
      name: '編集さん',
      avatarUrl: null,
      agentName: 'test key',
    })
    expect(item.lastEditedAt).toBe(new Date(at).toISOString())
    // 本文の変更で、更新の時刻も進む（新しく直した順に並ぶ）。
    expect(Date.parse(item.updatedAt)).toBeGreaterThanOrEqual(at)
    expect(text).not.toContain(credentialId)
    expect(text).not.toContain('@example.com')
  })

  test('API キーの名前（持ち主のラベル）は、組織の外のゲストには出さない（印と頼んだ人の名前は出る）', async () => {
    const t = await routeFixture()
    await t.db.update(users).set({ name: '持ち主さん' }).where(eq(users.id, t.cast.owner))
    const key = await t.apiKey([...write])
    const credentialId = (key as { credentialId: string }).credentialId
    await t.db.update(apiKeys).set({ name: '梅野の本番キー' }).where(eq(apiKeys.id, credentialId))
    await lastEditStatement(t.db, t.cast.doc, actorOf(key), NOW + 1)
    const guest = await listed(t, t.cast.guestViewer, t.cast.doc)
    expect(guest.item.lastEditedBy).toEqual({
      kind: 'agent',
      userId: t.cast.owner,
      name: '持ち主さん',
      avatarUrl: null,
      agentName: null,
    })
    expect(guest.text).not.toContain('梅野の本番キー')
    // 組織のメンバー（閲覧の人）には出る。
    expect((await listed(t, t.cast.viewer, t.cast.doc)).item.lastEditedBy?.agentName).toBe('梅野の本番キー')
  })

  test('OAuth のエージェントは、クライアントの名前（ゲストにも）。名前が空白だけなら null', async () => {
    const t = await routeFixture()
    const agent = await t.oauth([...write])
    const grant = (agent as { credentialId: string }).credentialId
    await t.db.update(oauthGrants).set({ clientName: 'ChatGPT' }).where(eq(oauthGrants.id, grant))
    await lastEditStatement(t.db, t.cast.doc, actorOf(agent), NOW + 1)
    expect((await listed(t, t.cast.owner, t.cast.doc)).item.lastEditedBy).toMatchObject({
      kind: 'agent',
      agentName: 'ChatGPT',
    })
    expect((await listed(t, t.cast.guestViewer, t.cast.doc)).item.lastEditedBy).toMatchObject({
      agentName: 'ChatGPT',
    })
    await t.db.update(oauthGrants).set({ clientName: '   ' }).where(eq(oauthGrants.id, grant))
    expect((await listed(t, t.cast.owner, t.cast.doc)).item.lastEditedBy).toMatchObject({
      kind: 'agent',
      agentName: null,
    })
  })

  test('記録の無い文書（移行の前に作った）は null。1件の読みも同じ形', async () => {
    const t = await routeFixture()
    const { item } = await listed(t, t.cast.owner, t.cast.doc)
    expect(item.lastEditedBy === null).toBe(true)
    expect(item.lastEditedAt === null).toBe(true)
    const one = await t.request('GET', `/artifacts/${t.cast.doc}`)
    const body = (await one.json()) as ArtifactView
    expect(body.lastEditedBy === null).toBe(true)
  })

  test('古い記録は新しい記録を上書きしない。更新の時刻は戻らない。サーバー自身は記録できない', async () => {
    const t = await routeFixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, updatedAt: NOW })
    const person = actorOf({ via: 'session', userId: t.cast.editor, loginProvider: 'access' })
    await lastEditStatement(t.db, id, person, NOW + 10_000)
    await lastEditStatement(
      t.db,
      id,
      actorOf({ via: 'session', userId: t.cast.owner, loginProvider: 'access' }),
      NOW + 5_000,
    )
    const [r] = await t.db.select().from(artifacts).where(eq(artifacts.id, id))
    expect(r?.lastEditorUserId).toBe(t.cast.editor)
    expect(r?.lastEditedAt).toBe(NOW + 10_000)
    expect(r?.updatedAt).toBe(NOW + 10_000)
    expect(
      lastEditStatement(
        t.db,
        id,
        { actorVia: 'system', actorUserId: null, actorCredentialId: null, requestedBy: null },
        NOW,
      ) === null,
    ).toBe(true)
  })

  test('複製した文書は、複製した人が「最後に直した人」', async () => {
    const t = await routeFixture()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, undefined, t.cast.editor)
    expect(res.status).toBe(201)
    const copy = (await res.json()) as ArtifactView
    expect(copy.lastEditedBy).toMatchObject({ kind: 'person', userId: t.cast.editor })
  })
})

describe('MCP の答え（list_artifacts・get_artifact）', () => {
  test('人は id と名前、エージェントは頼んだ人とエージェントの名前。アイコンと鍵の ID は出さない', () => {
    const base = { lastEditedAt: '2026-11-26T00:00:00.000Z' } as ArtifactView
    expect(
      lastEditSummary({ ...base, lastEditedBy: { kind: 'person', userId: 'u1', name: 'A', avatarUrl: 'x' } }),
    ).toEqual({ lastEditedBy: { kind: 'person', id: 'u1', name: 'A' }, lastEditedAt: base.lastEditedAt })
    expect(
      lastEditSummary({
        ...base,
        lastEditedBy: { kind: 'agent', userId: 'u2', name: null, avatarUrl: null, agentName: 'Bot' },
      }),
    ).toEqual({
      lastEditedBy: { kind: 'agent', agentName: 'Bot', requestedBy: { id: 'u2', name: null } },
      lastEditedAt: base.lastEditedAt,
    })
    expect(lastEditSummary({ ...base, lastEditedAt: null, lastEditedBy: null })).toEqual({
      lastEditedBy: null,
      lastEditedAt: null,
    })
  })
})
