// TC-3 管理者の設定（SPEC v08 の TC-3 の行、C10、2b 章の A4）。
//
// 見張ること: 設定を切ると、その場で効く（公開リンクが止まる、道具が断られる、鍵が使えない、一覧から消える、招待が断られる）。
// 入れ直すと戻る。管理者でない人は変えられない。監査の記録に、変えた人と前後の値。設定を読む所は1か所。
//
// 土台: 共有と公開リンクは shares.fixture.test.ts（本物の部屋・版・公開の経路）、MCP は mcp-kit（本物の OAuth の層と /mcp）、
// 組織の設定と招待は、それぞれの本物の経路を、同じ D1 の上に付ける。

import { describe, expect, mock, test } from 'bun:test'
import { NO_ORG_LIMITS } from '../lib/limits'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import { authorize, authorizeLink, visibleArtifacts } from '../authz'
import { onError } from '../db/client'
import { artifacts, auditLog, orgs } from '../db/schema'
import { seedArtifact, seedCast, seedLinkShare, seedMember, seedUser, seedVersion } from '../db/seed'
import { makeMcpWorld } from '../test/mcp-kit'
import { makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { createInvitationRoutes } from './invitations'
import { auditCsv, createOrgRoutes, csvCell } from './org'
import { createPagesRoutes } from './pages'
import { createSheetsRoutes } from './sheets'
import { generateLinkToken } from './public'
import { shareFixture } from './shares.fixture.test'
import { insertArtifactStatement } from './artifacts'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文（形は各テストが確かめる）
type Json = Record<string, any>

const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })

/** 組織の設定の経路と招待の経路を、`db` の上に付けた小さなアプリ。 */
function settingsApp(db: DrizzleD1Database) {
  // 設定を変えるたびに 1 ミリ秒進む時計（監査の記録の並びを決めるため）。
  let tick = NOW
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
  const notices: string[] = []
  app.route(
    '/api',
    createOrgRoutes({
      now: () => ++tick,
      notifyRoom: async (_env, id) => {
        notices.push(id)
        return { delivered: true, status: 200 }
      },
      forgetGrants: async () => {},
    }),
  )
  app.route(
    '/api',
    createInvitationRoutes({
      now: () => NOW,
      newToken: generateLinkToken,
      notifyRoom: async () => ({ delivered: true, status: 200 }),
    }),
  )
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    MAIL_PROVIDER: 'none',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  let n = 0
  async function call(method: string, path: string, body: unknown, as: Person | string) {
    const name = String(++n)
    people.set(name, typeof as === 'string' ? session(as) : as)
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
    let parsed: Json | string | null = null
    try {
      parsed = text ? (JSON.parse(text) as Json) : null
    } catch {
      parsed = text
    }
    return { status: res.status, body: parsed as Json, headers: res.headers }
  }
  const set = (admin: string, settings: Record<string, unknown>, orgId?: string) =>
    call('PATCH', '/org', { ...(orgId ? { orgId } : {}), settings }, admin)
  return { call, set, notices }
}

const settingsAudits = async (db: DrizzleD1Database) =>
  (await db.select().from(auditLog)).filter((r) => r.action === 'org.settings.update')

// ---------------------------------------------------------------------------------------------
// 全部を並べて: 切る → 全部止まる、入れる → 全部戻る
// ---------------------------------------------------------------------------------------------

describe('turning a setting off takes effect at once everywhere, and turning it on brings it back', () => {
  test('agents: the MCP tools, the list, and the API key all stop and come back; people are not affected', async () => {
    const w = await makeMcpWorld(mock.module)
    const cast = await seedCast(w.db)
    await seedVersion(w.db, { artifactId: cast.doc })
    // 持ち主は、ほかの組織にも居て、そこにも文書がある（エージェントを切るのは組織ごと）。
    await seedMember(w.db, cast.otherOrgId, cast.owner, 'member')
    const elsewhere = await seedArtifact(w.db, { orgId: cast.otherOrgId, ownerId: cast.owner })
    // 同じ組織の、閲覧の人に共有していない文書（切っていても、あることを漏らさない）。
    const unshared = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.admin })
    const keyOwner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
    const keyViewer = await w.key(cast.viewer, ['artifacts:read'])
    const s = settingsApp(w.db)
    const keyPerson = async (userId: string): Promise<Person> => {
      const [row] = await w.db.all<{ id: string }>(sql`SELECT id FROM api_keys WHERE user_id = ${userId} LIMIT 1`)
      return { via: 'api_key', userId, credentialId: row.id, scopes: ['artifacts:read'] }
    }
    const ids = (data: Record<string, unknown> | null) => ((data?.items ?? []) as { id: string }[]).map((x) => x.id)

    const everything = async () => ({
      list: ids((await w.callTool(keyOwner, 'list_artifacts')).data),
      get: (await w.callTool(keyOwner, 'get_artifact', { id: cast.doc })).error?.error ?? 'ok',
      viewerGet: (await w.callTool(keyViewer, 'get_artifact', { id: cast.doc })).error?.error ?? 'ok',
      // 役割の無い文書は、切っていても 404 のまま（あることを漏らさない）。
      otherGet: (await w.callTool(keyViewer, 'get_artifact', { id: unshared })).error?.error ?? 'ok',
      elsewhereGet: (await w.callTool(keyOwner, 'get_artifact', { id: elsewhere })).error?.error ?? 'ok',
      // 鍵は本物の時計で作ってある（期限は30日後）ので、判定も今の時刻で。
      key: (await authorize(w.db, await keyPerson(cast.owner), cast.doc, 'artifact.read', Date.now())).ok,
      keyList: (
        await w.db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(visibleArtifacts(await keyPerson(cast.owner), Date.now()).where)
      ).map((r) => r.id),
      person: (await authorize(w.db, session(cast.owner), cast.doc, 'artifact.read', NOW)).ok,
      personList: (
        await w.db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(visibleArtifacts(session(cast.owner), NOW).where)
      ).map((r) => r.id),
    })

    const on = await everything()
    const sorted = (a: string[]) => [...a].sort()
    expect({ ...on, list: sorted(on.list), keyList: sorted(on.keyList), personList: sorted(on.personList) }).toEqual({
      list: sorted([cast.doc, elsewhere]),
      get: 'ok',
      viewerGet: 'ok',
      otherGet: 'not_found',
      elsewhereGet: 'ok',
      key: true,
      keyList: sorted([cast.doc, elsewhere]),
      person: true,
      personList: sorted([cast.doc, elsewhere]),
    })

    const off = await s.set(cast.admin, { agents: false })
    expect(off.status).toBe(200)
    expect(off.body.settings.agents).toBe(false)
    const offState = await everything()
    expect({ ...offState, personList: sorted(offState.personList) }).toEqual({
      list: [elsewhere],
      get: 'agents_disabled',
      viewerGet: 'agents_disabled',
      otherGet: 'not_found',
      // ほかの組織の文書には、効かない（組織ごと）。
      elsewhereGet: 'ok',
      key: false,
      keyList: [elsewhere],
      person: true,
      personList: sorted([cast.doc, elsewhere]),
    })

    expect((await s.set(cast.admin, { agents: true })).status).toBe(200)
    const again = await everything()
    expect({
      ...again,
      list: sorted(again.list),
      keyList: sorted(again.keyList),
      personList: sorted(again.personList),
    }).toEqual({
      ...on,
      list: sorted(on.list),
      keyList: sorted(on.keyList),
      personList: sorted(on.personList),
    })

    const rows = await settingsAudits(w.db)
    expect(rows.map((r) => [r.actorUserId, r.detail])).toEqual([
      [cast.admin, { before: { agents: true }, after: { agents: false } }],
      [cast.admin, { before: { agents: false }, after: { agents: true } }],
    ])
  })

  test('agents off reaches the sheet tools (TS-3) and /api/sheets too: read, edit and create are refused, the sheet leaves the list', async () => {
    const w = await makeMcpWorld(mock.module)
    const cast = await seedCast(w.db)
    const sheet = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet', title: 'S' })
    const secret = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
    const [row] = await w.db.all<{ id: string }>(sql`SELECT id FROM api_keys WHERE user_id = ${cast.owner} LIMIT 1`)
    const key: Person = {
      via: 'api_key',
      userId: cast.owner,
      credentialId: row.id,
      scopes: ['artifacts:read', 'artifacts:write'],
    }
    const s = settingsApp(w.db)
    // /api/sheets（本物の経路。「誰か」は門を通った後の鍵の人として入れる）。
    const http = new Hono<AppEnv>()
    http.onError(onError)
    http.use('/api/*', async (c, next) => {
      c.set('db', w.db)
      c.set('person', key)
      return next()
    })
    http.route('/api', createSheetsRoutes())
    const env = {
      ...w.env,
      PUBLIC_ORIGIN: ORIGIN,
      WRITE_FREEZE: '0',
      RL_WRITE: { limit: async () => ({ success: true }) },
    }
    const hit = async (method: string, path: string, body?: unknown) => {
      const res = await http.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env as never,
      )
      return ((await res.json()) as Json).error ?? res.status
    }
    const listed = async () =>
      (((await w.callTool(secret, 'list_artifacts')).data?.items ?? []) as { id: string }[]).map((x) => x.id)

    expect(await listed()).toContain(sheet)
    expect((await authorize(w.db, key, sheet, 'content.edit', Date.now())).ok).toBe(true)

    await s.set(cast.admin, { agents: false })
    const off = {
      read: (await w.callTool(secret, 'sheet_read', { id: sheet })).error?.error,
      edit: (
        await w.callTool(secret, 'sheet_edit', {
          id: sheet,
          base_version: 0,
          ops: [{ op: 'set_cells', range: 'A1', values: [['1']] }],
        })
      ).error?.error,
      create: (await w.callTool(secret, 'sheet_create', { title: 'x', orgId: cast.orgId })).error?.error,
      httpRead: await hit('GET', `/sheets/${sheet}`),
      httpEdit: await hit('POST', `/sheets/${sheet}/edit`, {
        base_version: 0,
        ops: [{ op: 'set_cells', range: 'A1', values: [['1']] }],
      }),
      httpCreate: await hit('POST', '/sheets', { title: 'x', orgId: cast.orgId }),
    }
    expect(off).toEqual({
      read: 'agents_disabled',
      edit: 'agents_disabled',
      create: 'agents_disabled',
      httpRead: 'agents_disabled',
      httpEdit: 'agents_disabled',
      httpCreate: 'agents_disabled',
    })
    expect(await listed()).not.toContain(sheet)
    // 人は、今までどおり。
    expect((await authorize(w.db, session(cast.owner), sheet, 'content.edit', Date.now())).ok).toBe(true)

    await s.set(cast.admin, { agents: true })
    expect(await listed()).toContain(sheet)
    expect((await authorize(w.db, key, sheet, 'content.edit', Date.now())).ok).toBe(true)
    expect((await w.callTool(secret, 'sheet_read', { id: sheet })).error?.error).not.toBe('agents_disabled')
  })

  test('agents off and pages off reach the page tools (TP-3) and /api/pages: agents are refused everywhere; with pages off nobody creates a page', async () => {
    const w = await makeMcpWorld(mock.module)
    const cast = await seedCast(w.db)
    const page = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page', title: 'P' })
    const secret = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
    const [row] = await w.db.all<{ id: string }>(sql`SELECT id FROM api_keys WHERE user_id = ${cast.owner} LIMIT 1`)
    const key: Person = {
      via: 'api_key',
      userId: cast.owner,
      credentialId: row.id,
      scopes: ['artifacts:read', 'artifacts:write'],
    }
    const s = settingsApp(w.db)
    const http = new Hono<AppEnv>()
    http.onError(onError)
    let who: Person = key
    http.use('/api/*', async (c, next) => {
      c.set('db', w.db)
      c.set('person', who)
      return next()
    })
    http.route('/api', createPagesRoutes())
    const env = {
      ...w.env,
      PUBLIC_ORIGIN: ORIGIN,
      WRITE_FREEZE: '0',
      RL_WRITE: { limit: async () => ({ success: true }) },
    }
    const hit = async (method: string, path: string, body?: unknown) => {
      const res = await http.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env as never,
      )
      return ((await res.json()) as Json).error ?? res.status
    }
    const ids = async () =>
      (((await w.callTool(secret, 'list_artifacts')).data?.items ?? []) as { id: string }[]).map((x) => x.id)
    const edit = { base_version: 0, ops: [{ op: 'rewrite', source: '<p>x</p>' }] }

    expect(await ids()).toContain(page)
    await s.set(cast.admin, { agents: false })
    expect({
      read: (await w.callTool(secret, 'page_read', { id: page })).error?.error,
      edit: (await w.callTool(secret, 'page_edit', { id: page, ...edit })).error?.error,
      create: (await w.callTool(secret, 'page_create', { title: 'x', orgId: cast.orgId })).error?.error,
      httpRead: await hit('GET', `/pages/${page}`),
      httpEdit: await hit('POST', `/pages/${page}/edit`, edit),
      httpCreate: await hit('POST', '/pages', { title: 'x', orgId: cast.orgId }),
    }).toEqual({
      read: 'agents_disabled',
      edit: 'agents_disabled',
      create: 'agents_disabled',
      httpRead: 'agents_disabled',
      httpEdit: 'agents_disabled',
      httpCreate: 'agents_disabled',
    })
    expect(await ids()).not.toContain(page)
    await s.set(cast.admin, { agents: true })
    expect(await ids()).toContain(page)
    expect((await authorize(w.db, key, page, 'content.edit', Date.now())).ok).toBe(true)

    // ページを切る: 鍵でも人でも、新しく作れない（理由つき）。今あるページは、役割のある人が読める。
    await s.set(cast.admin, { pages: false })
    expect((await w.callTool(secret, 'page_create', { title: 'x', orgId: cast.orgId })).error?.error).toBe('pages_off')
    expect(await hit('POST', '/pages', { title: 'x', orgId: cast.orgId })).toBe('pages_off')
    who = session(cast.owner)
    expect(await hit('POST', '/pages', { title: 'x', orgId: cast.orgId })).toBe('pages_off')
    expect((await authorize(w.db, session(cast.owner), page, 'artifact.read', Date.now())).ok).toBe(true)
    const pagesBefore = await w.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM artifacts WHERE kind_v2 = 'page'`)
    expect(pagesBefore[0].n).toBe(1)
    await s.set(cast.admin, { pages: true })
    expect(await hit('POST', '/pages', { title: 'x', orgId: cast.orgId })).not.toBe('pages_off')
  })

  test('agents off also refuses creating in the organization (decideOrg) for a key, and leaves the session alone', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const [row] = await db.all<{ id: string }>(sql`SELECT 1 AS id`)
    void row
    const { authorizeOrg } = await import('../authz')
    const keyId = (await import('../db/seed')).seedApiKey
    const credentialId = await keyId(db, { userId: cast.owner, scopes: ['artifacts:write'], createdAt: NOW - 1 })
    const key: Person = { via: 'api_key', userId: cast.owner, credentialId, scopes: ['artifacts:write'] }
    expect((await authorizeOrg(db, key, cast.orgId, 'artifact.create', NOW)).ok).toBe(true)
    await s.set(cast.admin, { agents: false })
    expect(await authorizeOrg(db, key, cast.orgId, 'artifact.create', NOW)).toMatchObject({
      ok: false,
      status: 403,
      reason: 'agents_disabled',
    })
    expect((await authorizeOrg(db, session(cast.owner), cast.orgId, 'artifact.create', NOW)).ok).toBe(true)
    await s.set(cast.admin, { agents: true })
    expect((await authorizeOrg(db, key, cast.orgId, 'artifact.create', NOW)).ok).toBe(true)
  })

  test('public links: existing links stop (content and attachments), new ones are refused; turning on resumes the same link', async () => {
    const t = await shareFixture()
    const s = settingsApp(t.db)
    await t.type(t.cast.doc, 'hello')
    const made = await t.link(t.cast.doc)
    const open = async () =>
      (await t.visit('/s/~/content', { Accept: 'application/json', 'X-Link-Token': made.token })).status
    const hash = (
      await t.db.select({ h: sql<string>`link_token_hash` }).from(sql`shares`).where(sql`id = ${made.shareId}`)
    )[0].h
    expect(await open()).toBe(200)
    expect((await authorizeLink(t.db, hash, t.clock.now)).ok).toBe(true)

    expect((await s.set(t.cast.admin, { publicLinks: false })).status).toBe(200)
    expect(await open()).toBe(404)
    expect(await authorizeLink(t.db, hash, t.clock.now)).toMatchObject({ ok: false, detail: 'public_links_off' })
    // 新しく作れない（理由つき）。指名の共有は、今までどおり作れる。
    const refused = await t.share(t.cast.doc, { subject: { type: 'link' } })
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as Json).error).toBe('public_links_off')
    // 共有の一覧では、止まっている（消えていない）。
    const listed = (await (await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).json()) as Json
    expect(listed.linkBlock).toBe('public_links_off')
    expect(listed.items.find((i: Json) => i.id === made.shareId).state).toBe('paused')

    expect((await s.set(t.cast.admin, { publicLinks: true })).status).toBe(200)
    expect(await open()).toBe(200)
    const back = (await (await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).json()) as Json
    expect(back.linkBlock).toBe(null)
    expect(back.items.find((i: Json) => i.id === made.shareId).state).toBe('active')
  })

  test('pages: a page cannot be created or copied, its public link stops; other kinds are not affected', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const page = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page' })
    await seedVersion(db, { artifactId: page })
    await db.update(artifacts).set({ currentVersion: 1 }).where(eq(artifacts.id, page))
    await seedVersion(db, { artifactId: cast.doc })
    await db.update(artifacts).set({ currentVersion: 1 }).where(eq(artifacts.id, cast.doc))
    const pageLink = await seedLinkShare(db, { artifactId: page, createdBy: cast.owner })
    const docLink = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    const tryCreate = async (kind: 'page' | 'doc') => {
      const id = crypto.randomUUID()
      const rows = await insertArtifactStatement(db, {
        id,
        orgId: cast.orgId,
        ownerId: cast.owner,
        kind,
        title: '',
        folderId: null,
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { actorVia: 'session', actorUserId: cast.owner, actorCredentialId: null, requestedBy: null },
        limits: NO_ORG_LIMITS,
      })
      return rows.length === 1
    }
    const state = async () => ({
      pageLink: (await authorizeLink(db, pageLink.tokenHash, NOW)).ok,
      docLink: (await authorizeLink(db, docLink.tokenHash, NOW)).ok,
      createPage: await tryCreate('page'),
      createDoc: await tryCreate('doc'),
      // 今あるページは、持ち主が今までどおり開ける（消さない・読める）。
      ownerReadsPage: (await authorize(db, session(cast.owner), page, 'artifact.read', NOW)).ok,
    })
    const on = { pageLink: true, docLink: true, createPage: true, createDoc: true, ownerReadsPage: true }
    expect(await state()).toEqual(on)
    await s.set(cast.admin, { pages: false })
    expect(await state()).toEqual({ ...on, pageLink: false, createPage: false })
    await s.set(cast.admin, { pages: true })
    expect(await state()).toEqual(on)
  })

  test('who can invite: "admins" refuses members; "members" lets members invite as member only; flipping back voids their pending invitations', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const invite = (as: string, email: string, role = 'member') =>
      s.call('POST', '/org/invitations', { email, role }, as)
    // 既定は管理者だけ（前からの決まり）。
    expect((await invite(cast.member, 'a@example.org')).body.error).toBe('invite_admins_only')
    expect((await invite(cast.admin, 'b@example.org')).status).toBe(201)

    await s.set(cast.admin, { invitePolicy: 'members' })
    const made = await invite(cast.member, 'c@example.org')
    expect(made.status).toBe(201)
    // メンバーは admin として招けない。
    expect((await invite(cast.member, 'd@example.org', 'admin')).status).toBe(403)
    // メンバーの一覧は、自分が招いたものだけ。管理者は全部。
    const mine = await s.call('GET', '/org/invitations', undefined, cast.member)
    expect(mine.body.items.map((i: Json) => i.email)).toEqual(['c@example.org'])
    expect((await s.call('GET', '/org/invitations', undefined, cast.admin)).body.items.length).toBe(2)
    // ゲストは、どの決まりでも招けない。
    expect((await invite(cast.guestEditor, 'e@example.org')).status).toBe(404)

    // 管理者だけに戻すと、メンバーの、まだ受けていない招待は効かない（受ける時にもう一度見る）。
    await s.set(cast.admin, { invitePolicy: 'admins' })
    expect((await invite(cast.member, 'f@example.org')).body.error).toBe('invite_admins_only')
    const invitee = await seedUser(db, { email: 'c@example.org' })
    const token = (made.body.url as string).split('#')[1]
    const accepted = await s.call('POST', '/invitations/accept', { token }, invitee)
    expect(accepted.status).toBe(410)
    expect(accepted.body.error).toBe('invite_inviter_lost')
    // 戻すと、同じ招待が受けられる。
    await s.set(cast.admin, { invitePolicy: 'members' })
    expect((await s.call('POST', '/invitations/accept', { token }, invitee)).status).toBe(200)
  })

  test('invite domains: invitations and new outside shares only for listed domains; narrowing voids pending invitations; clearing lifts it', async () => {
    const t = await shareFixture()
    const s = settingsApp(t.db)
    const inviteDoc = (email: string) =>
      s.call('POST', `/artifacts/${t.cast.doc}/invitations`, { email, role: 'viewer' }, t.cast.owner)
    const outsiderOk = await seedUser(t.db, { email: 'pat@partner.example' })
    const outsiderNo = await seedUser(t.db, { email: 'sam@elsewhere.example' })

    const early = await inviteDoc('lee@elsewhere.example')
    expect(early.status).toBe(201)

    const set = await s.set(t.cast.admin, { inviteDomains: ['Partner.Example', '@partner.example', 'example.com'] })
    expect(set.body.settings.inviteDomains).toEqual(['partner.example', 'example.com'])

    const refused = await inviteDoc('kim@elsewhere.example')
    expect(refused.status).toBe(422)
    expect(refused.body.error).toBe('invite_domain_not_allowed')
    expect((await inviteDoc('kim@partner.example')).status).toBe(201)
    // 下の階層は数えない。
    expect((await inviteDoc('kim@sub.partner.example')).body.error).toBe('invite_domain_not_allowed')
    // 組織への招待にも効く。
    expect((await s.call('POST', '/org/invitations', { email: 'z@elsewhere.example' }, t.cast.admin)).body.error).toBe(
      'invite_domain_not_allowed',
    )

    // 狭める前の招待は、受ける時に断られる。
    const lee = await seedUser(t.db, { email: 'lee@elsewhere.example' })
    const leeToken = (early.body.url as string).split('#')[1]
    expect((await s.call('POST', '/invitations/accept', { token: leeToken }, lee)).body.error).toBe(
      'invite_domain_not_allowed',
    )

    // 組織の外の人への、新しい指名の共有にも効く（メンバーへの共有は、いつもどおり）。
    const shareTo = async (userId: string) =>
      (await t.share(t.cast.doc, { subject: { type: 'user', userId }, role: 'viewer' })).status
    expect(await shareTo(outsiderNo)).toBe(403)
    expect(await shareTo(outsiderOk)).toBe(201)
    expect(await shareTo(t.cast.member)).toBe(201)

    // 空にすると、制限なし。
    await s.set(t.cast.admin, { inviteDomains: [] })
    expect(await shareTo(outsiderNo)).toBe(201)
    expect((await s.call('POST', '/invitations/accept', { token: leeToken }, lee)).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 変えられる人、監査の記録、CSV
// ---------------------------------------------------------------------------------------------

describe('who can change the settings, and the audit log', () => {
  test('members, guests, outsiders and agents cannot change anything, and nothing is written', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const before = JSON.stringify([await db.select().from(orgs), await db.select().from(auditLog)])
    const key: Person = {
      via: 'api_key',
      userId: cast.admin,
      credentialId: await (await import('../db/seed')).seedApiKey(db, { userId: cast.admin, createdAt: NOW - 1 }),
      scopes: ['artifacts:read', 'artifacts:write'],
    }
    for (const [who, status] of [
      [cast.member, 403],
      [cast.owner, 403],
      // ゲストは組織に対する操作を1つもできない（組織を名指ししたとき 403。T1-10 と同じ）。
      [cast.guestEditor, 403],
      [cast.outsider, 404],
      [key, 403],
    ] as const) {
      const res = await s.call('PATCH', '/org', { orgId: cast.orgId, settings: { agents: false } }, who)
      expect(res.status).toBe(status)
    }
    expect(JSON.stringify([await db.select().from(orgs), await db.select().from(auditLog)])).toBe(before)
  })

  test('bad values are refused with a reason; nothing is written', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const before = JSON.stringify(await db.select().from(orgs))
    for (const settings of [
      { agents: 'no' },
      { invitePolicy: 'everyone' },
      { inviteDomains: ['not a domain'] },
      { inviteDomains: 'example.com' },
      { reportContact: 'javascript:alert(1)' },
      { reportContact: 'http://example.com/report' },
      { nope: true },
    ]) {
      const res = await s.set(cast.admin, settings)
      expect([settings, res.status]).toEqual([settings, 422])
    }
    expect((await s.call('PATCH', '/org', { surprise: 1 }, cast.admin)).status).toBe(422)
    expect(JSON.stringify(await db.select().from(orgs))).toBe(before)
  })

  test('several settings in one change: one audit row with the before and after of each; the same values again write nothing', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const res = await s.set(cast.orgOwner, {
      publicLinks: false,
      invitePolicy: 'members',
      reportContact: 'mailto:abuse@example.com',
      agents: true,
    })
    expect(res.status).toBe(200)
    expect(res.body.settings).toMatchObject({
      publicLinks: false,
      invitePolicy: 'members',
      reportContact: 'abuse@example.com',
      agents: true,
    })
    const rows = await settingsAudits(db)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({ actorUserId: cast.orgOwner, actorVia: 'session', targetId: cast.orgId })
    expect(rows[0].detail).toEqual({
      before: { publicLinks: true, invitePolicy: 'admins', reportContact: null },
      after: { publicLinks: false, invitePolicy: 'members', reportContact: 'abuse@example.com' },
    })
    expect((await s.set(cast.admin, { publicLinks: false, invitePolicy: 'members' })).status).toBe(200)
    expect((await settingsAudits(db)).length).toBe(1)
  })

  test('the audit log: admins read it page by page and as CSV; members, guests and agents cannot', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    for (const v of [false, true, false]) await s.set(cast.admin, { publicLinks: v })
    const page1 = await s.call('GET', '/org/audit?limit=2', undefined, cast.admin)
    expect(page1.status).toBe(200)
    expect(page1.body.items.length).toBe(2)
    expect(page1.body.items[0]).toMatchObject({
      action: 'org.settings.update',
      actor: { via: 'session', userId: cast.admin },
      targetType: 'org',
    })
    const page2 = await s.call(
      'GET',
      `/org/audit?limit=2&before=${encodeURIComponent(page1.body.next)}`,
      undefined,
      cast.admin,
    )
    expect(page2.body.items.length).toBe(1)
    expect(page2.body.next).toBe(null)
    const all = [...page1.body.items, ...page2.body.items].map((i: Json) => i.detail.after.publicLinks)
    expect(all).toEqual([false, true, false])

    const csv = await s.call('GET', '/org/audit.csv', undefined, cast.admin)
    expect(csv.status).toBe(200)
    expect(csv.headers.get('Content-Type')).toContain('text/csv')
    expect(csv.headers.get('Content-Disposition')).toMatch(/^attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"$/)
    const lines = (csv.body as unknown as string).replace(/^﻿/, '').trim().split('\r\n')
    expect(lines.length).toBe(4)
    expect(lines[0]).toContain('"time","action","actor_via"')

    for (const [who, status] of [
      [cast.member, 403],
      [cast.owner, 403],
      [cast.guestEditor, 403],
      [cast.outsider, 404],
    ] as const) {
      const q = `?orgId=${cast.orgId}`
      expect((await s.call('GET', `/org/audit${q}`, undefined, who)).status).toBe(status)
      expect((await s.call('GET', `/org/audit.csv${q}`, undefined, who)).status).toBe(status)
    }
    expect((await s.call('GET', '/org/audit?limit=0', undefined, cast.admin)).status).toBe(422)
    expect((await s.call('GET', '/org/audit?before=x', undefined, cast.admin)).status).toBe(422)
  })

  test('CSV cells cannot start a formula, and quotes and new lines stay inside the cell', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    for (const start of ['+', '-', '@', '\t', '\r']) expect(csvCell(`${start}1`).startsWith(`"'`)).toBe(true)
    for (const sneaky of ['\n=1+1', ' =1+1', '＝1+1', '\t1']) expect(csvCell(sneaky).startsWith(`"'`)).toBe(true)
    expect(csvCell('a\nb')).toBe('"a\nb"')
    expect(csvCell(null)).toBe('""')
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"')
    const out = auditCsv([
      {
        id: 'x',
        at: '2026-01-01T00:00:00.000Z',
        action: 'share.create',
        actor: { via: 'session', userId: 'u', name: '=cmd', credentialId: null, requestedBy: null },
        targetType: 'share',
        targetId: 's',
        artifactId: 'a',
        detail: null,
      },
    ])
    expect(out).toContain(`"'=cmd"`)
  })

  test('members see the settings (read only); GET /api/org answers them for everyone in the org', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const res = await s.call('GET', '/org', undefined, cast.member)
    expect(res.status).toBe(200)
    expect(res.body.canManage).toBe(false)
    expect(res.body.settings).toEqual({
      externalSharing: true,
      publicLinks: true,
      pages: true,
      agents: true,
      invitePolicy: 'admins',
      inviteDomains: [],
      reportContact: null,
      inviteDomainsBroken: false,
    })
  })
})

// ---------------------------------------------------------------------------------------------
// 読めない値は、閉じる側に倒す
// ---------------------------------------------------------------------------------------------

describe('values that cannot be read fail closed', () => {
  test('an agents flag that is not 1, and a broken domain list, close; the settings page says the list is broken', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const s = settingsApp(db)
    const credentialId = await (await import('../db/seed')).seedApiKey(db, { userId: cast.owner, createdAt: NOW - 1 })
    const key: Person = { via: 'api_key', userId: cast.owner, credentialId, scopes: ['artifacts:read'] }
    await db.run(sql`UPDATE orgs SET agents_enabled = 7, invite_domains = 'not json' WHERE id = ${cast.orgId}`)
    expect((await authorize(db, key, cast.doc, 'artifact.read', NOW)).ok).toBe(false)
    const listed = await db.select({ id: artifacts.id }).from(artifacts).where(visibleArtifacts(key, NOW).where)
    expect(listed).toEqual([])
    const view = await s.call('GET', '/org', undefined, cast.admin)
    expect(view.body.settings).toMatchObject({ agents: false, inviteDomains: [], inviteDomainsBroken: true })
    const invited = await s.call('POST', `/artifacts/${cast.doc}/invitations`, { email: 'a@example.org' }, cast.owner)
    expect(invited.body.error).toBe('invite_domain_not_allowed')
    // 管理者が書き直すと、直る。
    await s.set(cast.admin, { inviteDomains: [], agents: true })
    expect((await authorize(db, key, cast.doc, 'artifact.read', NOW)).ok).toBe(true)
    expect(
      (await s.call('POST', `/artifacts/${cast.doc}/invitations`, { email: 'a@example.org' }, cast.owner)).status,
    ).toBe(201)
  })
})

// ---------------------------------------------------------------------------------------------
// 公開の画面の通報の宛先（A4）
// ---------------------------------------------------------------------------------------------

describe('report contact on public pages (A4)', () => {
  test('shown on the public answer only when set; removed when cleared', async () => {
    const t = await shareFixture()
    const s = settingsApp(t.db)
    await t.type(t.cast.doc, 'hello')
    const made = await t.link(t.cast.doc)
    const read = async () =>
      (await (await t.visit('/s/~/content', { Accept: 'application/json', 'X-Link-Token': made.token })).json()) as Json
    expect('report' in (await read())).toBe(false)
    await s.set(t.cast.admin, { reportContact: 'https://example.com/report?x=1' })
    expect((await read()).report).toBe('https://example.com/report?x=1')
    await s.set(t.cast.admin, { reportContact: 'abuse@example.com' })
    expect((await read()).report).toBe('mailto:abuse@example.com')
    await s.set(t.cast.admin, { reportContact: null })
    expect('report' in (await read())).toBe(false)
  })
})

// ---------------------------------------------------------------------------------------------
// 設定を読む所は1か所
// ---------------------------------------------------------------------------------------------

describe('the settings are read in one place', () => {
  test('no source file outside authz/org-settings.ts names the new setting columns', () => {
    const root = join(import.meta.dir, '..')
    const allowed = new Set([join(root, 'authz', 'org-settings.ts'), join(root, 'db', 'schema.ts')])
    const words = [
      'public_links_enabled',
      'pages_enabled',
      'agents_enabled',
      'invite_policy',
      'invite_domains',
      'report_contact',
    ]
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !allowed.has(path)) {
          const text = readFileSync(path, 'utf8')
          for (const w of words) if (text.includes(w)) offenders.push(`${path.slice(root.length)}: ${w}`)
        }
      }
    }
    walk(root)
    expect(offenders).toEqual([])
  })
})
