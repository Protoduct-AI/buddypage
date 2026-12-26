// 今の組織を通す（TK-1b。SPEC v08 7.6 の TK-1 の行と、2f 章 F6「TK-1 の決め」の 1・3・6）。
//
// 1. 既定の組織を決める関数は1つ（`db/my-orgs.ts` の `defaultOrgFor`）。作る経路の `defaultOrgIdIn` と、組織の経路の
//    `pickOrgId` が、同じ答えを出す。
// 2. `GET /api/me` の `orgs`・`currentOrgId`・`teams`、`PUT /api/me/current-org`。
// 3. **経路を並べた見張り**: アプリの GET の一覧の経路（道に `:` の無いもの）を全部なめて、下の表に無いものがあれば落ちる。
//    表の「組織の一覧」は、`orgId` を送ると、その組織のものしか出ないことを、2つの組織の人で確かめる。
//    新しい一覧の経路を足したら、この表に載せて、どちらの扱いかを決める（載せないと落ちる）。

import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { app as realApp } from '../app'
import { onError } from '../db/client'
import { chooseDefaultOrg, defaultOrgFor } from '../db/my-orgs'
import { artifacts as artifactTable, orgs, users } from '../db/schema'
import { seedArtifact, seedFolder, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { LOGIN_PROVIDERS } from '../login-providers'
import { writeFreeze } from '../middleware/write-freeze'
import { makeD1 } from '../test/api-key-kit'
import type { AppEnv, LoginProvider, Person } from '../types'
import { artifacts as artifactRoutes, defaultOrgIdIn } from './artifacts'
import { auth, currentOrgOf } from './auth'
import { folders as folderRoutes } from './folders'
import { org as orgRoutes, pickOrgId } from './org'

const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

/** 差し込み口で入る、クラウド版のログインの値（本体のコードに、その名前を書かない。scripts/oss-boundary.ts）。 */
const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as Exclude<LoginProvider, 'access'>

function fixture(provider: LoginProvider = CLOUD) {
  const d1 = makeD1()
  const db = d1.db
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: provider,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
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
  app.route('/api', auth)
  app.route('/api', artifactRoutes)
  app.route('/api', folderRoutes)
  app.route('/api', orgRoutes)
  let n = 0
  const request = async (method: string, path: string, person: Person, body?: unknown) => {
    const key = `p${++n}`
    people.set(key, person)
    const res = await app.request(
      `${ORIGIN}${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': key, 'content-type': 'application/json', Origin: ORIGIN },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as Loose }
  }
  const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: provider })
  return { db, request, session }
}

/**
 * 1人が、自分の組織（P）・チームの組織（T。メンバー）・別の人の組織（G。ゲストで、共有されたものが1つ）に居る形。
 * 各組織に、自分のもの・ほかの人のもの・フォルダ・ごみ箱の中の自分のものを置く。
 */
async function world(t: ReturnType<typeof fixture>) {
  const { db } = t
  const me = await seedUser(db, { loginProvider: CLOUD, name: 'Me' })
  const mate = await seedUser(db, { loginProvider: CLOUD, name: 'Mate' })
  const stranger = await seedUser(db, { loginProvider: CLOUD, name: 'Stranger' })
  const P = await seedOrg(db, { kind: 'personal', personalOwnerId: me, name: 'Me', createdAt: 1 })
  await seedMember(db, P, me, 'owner')
  const T = await seedOrg(db, { kind: 'team', name: 'Team T', createdAt: 2 })
  await seedMember(db, T, me, 'member')
  await seedMember(db, T, mate, 'owner')
  const G = await seedOrg(db, { kind: 'team', name: 'Guest G', createdAt: 3 })
  await seedMember(db, G, stranger, 'owner')
  await seedMember(db, G, me, 'guest')
  const X = await seedOrg(db, { kind: 'team', name: 'Not mine', createdAt: 4 })
  await seedMember(db, X, stranger, 'owner')

  const at = (orgId: string, ownerId: string, title: string, extra: Record<string, unknown> = {}) =>
    seedArtifact(db, { orgId, ownerId, title, updatedAt: 10, ...extra })
  const items = {
    pMine: await at(P, me, 'p-mine'),
    tMine: await at(T, me, 't-mine'),
    tMate: await at(T, mate, 't-mate'),
    gShared: await at(G, stranger, 'g-shared'),
    gHidden: await at(G, stranger, 'g-hidden'),
    xHidden: await at(X, stranger, 'x-hidden'),
    pTrash: await at(P, me, 'p-trash', { deletedAt: Date.now() - 1000 }),
    tTrash: await at(T, me, 't-trash', { deletedAt: Date.now() - 1000 }),
  }
  await seedShare(db, { artifactId: items.gShared, userId: me, createdBy: stranger })
  // 「組織の全員」の共有（T の中だけに効く）。
  await seedShare(db, { artifactId: items.tMate, orgId: T, createdBy: mate })
  const folders = {
    p: await seedFolder(db, { orgId: P, createdBy: me, name: 'p-folder' }),
    t: await seedFolder(db, { orgId: T, createdBy: me, name: 't-folder' }),
  }
  return { me, mate, stranger, P, T, G, X, items, folders }
}

const titles = (body: Loose): string[] => (body.items as { title: string }[]).map((i) => i.title).sort()

// ---------------------------------------------------------------------------------------------
// 1. 既定の組織は1つの関数
// ---------------------------------------------------------------------------------------------

describe('the default organization is decided in one place (F6 6)', () => {
  test('chooseDefaultOrg: self-host org, then own personal org, then the only org, else none', () => {
    const me = 'me'
    expect(chooseDefaultOrg([{ id: 'i', kind: 'instance', personalOwnerId: null }], me)).toBe('i')
    expect(
      chooseDefaultOrg(
        [
          { id: 'p', kind: 'personal', personalOwnerId: me },
          { id: 't', kind: 'team', personalOwnerId: null },
        ],
        me,
      ),
    ).toBe('p')
    expect(chooseDefaultOrg([{ id: 't', kind: 'team', personalOwnerId: null }], me)).toBe('t')
    expect(
      chooseDefaultOrg(
        [
          { id: 't1', kind: 'team', personalOwnerId: null },
          { id: 't2', kind: 'team', personalOwnerId: null },
        ],
        me,
      ),
    ).toBeNull()
    expect(chooseDefaultOrg([], me)).toBeNull()
  })

  test('the create path and the org path give the same answer, and neither picks a guest, removed or deleted org', async () => {
    const t = fixture()
    const { db } = t
    const w = await world(t)
    const person = t.session(w.me)
    expect(await defaultOrgFor(db, w.me)).toBe(w.P)
    expect(await defaultOrgIdIn(db, person)).toBe(w.P)
    expect(await pickOrgId(db, person, undefined)).toBe(w.P)

    // 本人の組織が無く、チームが2つ: どちらも決めない（作る経路は 422、組織の経路は null）。
    const two = await seedUser(db, { loginProvider: CLOUD })
    await seedMember(db, w.T, two, 'member')
    const T2 = await seedOrg(db, { kind: 'team', name: 'T2' })
    await seedMember(db, T2, two, 'admin')
    expect(await pickOrgId(db, t.session(two), undefined)).toBeNull()
    await expect(defaultOrgIdIn(db, t.session(two))).rejects.toMatchObject({ body: { error: 'org_required' } })

    // チームが1つだけ（ゲストの組織・外された組織・消した組織は数えない）: そこ。
    const one = await seedUser(db, { loginProvider: CLOUD })
    await seedMember(db, w.T, one, 'member')
    await seedMember(db, w.G, one, 'guest')
    await seedMember(db, T2, one, 'member', { removedAt: 5 })
    const gone = await seedOrg(db, { kind: 'team', name: 'gone', deletedAt: 5 })
    await seedMember(db, gone, one, 'owner')
    expect(await pickOrgId(db, t.session(one), undefined)).toBe(w.T)
    expect(await defaultOrgIdIn(db, t.session(one))).toBe(w.T)

    // ゲストとしてだけ居る人: 決めない。
    const guest = await seedUser(db, { loginProvider: CLOUD })
    await seedMember(db, w.G, guest, 'guest')
    expect(await pickOrgId(db, t.session(guest), undefined)).toBeNull()
  })

  test('the default never follows the remembered organization (agents do not depend on the screen)', async () => {
    const t = fixture()
    const w = await world(t)
    expect((await t.request('PUT', '/api/me/current-org', t.session(w.me), { orgId: w.T })).status).toBe(200)
    expect(await defaultOrgIdIn(t.db, t.session(w.me))).toBe(w.P)
    expect(await pickOrgId(t.db, t.session(w.me), undefined)).toBe(w.P)
  })
})

// ---------------------------------------------------------------------------------------------
// 2. GET /api/me と PUT /api/me/current-org
// ---------------------------------------------------------------------------------------------

describe('the current organization on /api/me (F6 3)', () => {
  test('orgs lists owner, admin and member orgs only; currentOrgId starts at the default; teams is open on the cloud', async () => {
    const t = fixture()
    const w = await world(t)
    const me = await t.request('GET', '/api/me', t.session(w.me))
    expect(me.status).toBe(200)
    expect(me.body.orgs).toEqual([
      { id: w.P, name: 'Me', kind: 'personal', role: 'owner' },
      { id: w.T, name: 'Team T', kind: 'team', role: 'member' },
    ])
    expect(me.body.currentOrgId).toBe(w.P)
    expect(me.body.teams).toBe(true)
  })

  test('switching remembers the org for that person; a removed or deleted org falls back to the default', async () => {
    const t = fixture()
    const w = await world(t)
    const put = await t.request('PUT', '/api/me/current-org', t.session(w.me), { orgId: w.T })
    expect(put).toEqual({ status: 200, body: { currentOrgId: w.T } })
    expect((await t.request('GET', '/api/me', t.session(w.me))).body.currentOrgId).toBe(w.T)
    // ほかの人には効かない。
    expect((await t.request('GET', '/api/me', t.session(w.mate))).body.currentOrgId).toBe(w.T)
    // 画面の設定（toolbarLabels）は残る。
    expect((await t.request('GET', '/api/me', t.session(w.me))).body.preferences).toEqual({
      toolbarLabels: false,
      listPreviews: true,
    })

    // 組織を消した（所属は外す）→ 既定に戻る。
    await t.db.update(orgs).set({ deletedAt: 9 }).where(eq(orgs.id, w.T))
    expect((await t.request('GET', '/api/me', t.session(w.me))).body.currentOrgId).toBe(w.P)
  })

  test('only your own owner/admin/member orgs can be chosen; guest, removed, unknown and agents are refused', async () => {
    const t = fixture()
    const w = await world(t)
    const before = (await t.db.select({ p: users.preferences }).from(users).where(eq(users.id, w.me)))[0]?.p ?? null
    for (const orgId of [w.G, w.X, 'nope', '']) {
      const res = await t.request('PUT', '/api/me/current-org', t.session(w.me), { orgId })
      expect(res.status).toBe(422)
      expect(res.body.error).toBe('invalid_org')
    }
    expect((await t.request('PUT', '/api/me/current-org', t.session(w.me), { orgId: w.T, x: 1 })).status).toBe(422)
    const agent: Person = { via: 'api_key', userId: w.me, scopes: ['artifacts:read'], credentialId: 'k' }
    expect((await t.request('PUT', '/api/me/current-org', agent, { orgId: w.T })).status).toBe(403)
    const after = (await t.db.select({ p: users.preferences }).from(users).where(eq(users.id, w.me)))[0]?.p ?? null
    expect(after).toEqual(before)
  })

  test('currentOrgOf ignores a remembered id that is not in the list', () => {
    const rows = [{ id: 'p', kind: 'personal', personalOwnerId: 'me' }]
    expect(currentOrgOf(rows, 'me', 'gone')).toBe('p')
    expect(currentOrgOf(rows, 'me', 'p')).toBe('p')
    expect(currentOrgOf([], 'me', null)).toBeNull()
  })

  test('self-host: one org, teams is false, and the org is the current one', async () => {
    const t = fixture('access')
    const u = await seedUser(t.db)
    const I = await seedOrg(t.db, { kind: 'instance', name: 'Workspace' })
    await seedMember(t.db, I, u, 'member')
    const me = await t.request('GET', '/api/me', t.session(u))
    expect(me.body.orgs).toEqual([{ id: I, name: 'Workspace', kind: 'instance', role: 'member' }])
    expect(me.body.currentOrgId).toBe(I)
    expect(me.body.teams).toBe(false)
  })
})

// ---------------------------------------------------------------------------------------------
// 3. 経路を並べた見張り（TK-0 の危ない所1。F6 の 1）
// ---------------------------------------------------------------------------------------------

/**
 * アプリの GET の一覧の経路（`/api/` の下で、道に `:` の無いもの）の扱い。
 * - `org-list`: 一覧・検索・フォルダ。`orgId` を送ると、その組織のもの（と、決めた例外）しか出ない。下の振る舞いのテストで見る。
 * - `one-org`: 1つの組織のこと（設定・メンバー・監査など）。`orgId` で、どの組織かを言う（言わなければ既定の組織）。
 * - `person`: 組織をまたぐ、その人のもの（理由を書く）。
 * - `open`: ログインの前に開いている道。
 */
const LIST_ROUTES: Record<string, { kind: 'org-list' | 'one-org' | 'person' | 'open'; why: string }> = {
  '/api/health': { kind: 'open', why: 'health check' },
  '/api/config': { kind: 'open', why: 'login configuration' },
  '/api/me': { kind: 'person', why: 'who I am and my organizations (the switcher reads it)' },
  '/api/me/agent-folder': {
    kind: 'one-org',
    why: 'where my agents put new items in one organization (orgId is required, T6)',
  },
  '/api/artifacts': { kind: 'org-list', why: 'the list and the search' },
  '/api/artifact-previews': {
    kind: 'person',
    why: 'list-card previews of the IDs asked for; same visibility rule as the list, any organization the person can read (TH-4)',
  },
  '/api/trash': { kind: 'org-list', why: 'my trash' },
  '/api/folders': { kind: 'org-list', why: 'the folders' },
  '/api/org/invitations': { kind: 'one-org', why: "an organization's open invitations" },
  '/api/invitations/mine': { kind: 'person', why: 'invitations sent to me, from any organization' },
  '/api/events': { kind: 'person', why: 'the agent change feed crosses organizations like the tools (F6 1)' },
  '/api/api-keys': { kind: 'person', why: 'keys belong to the person (v03)' },
  '/api/oauth-grants': { kind: 'person', why: 'connected agents belong to the person (v03)' },
  '/api/org': { kind: 'one-org', why: 'organization settings' },
  '/api/org/limits': { kind: 'one-org', why: 'organization usage' },
  '/api/org/billing': { kind: 'one-org', why: 'organization subscription summary (TK-3)' },
  '/api/org/audit': { kind: 'one-org', why: 'organization audit log' },
  '/api/org/audit.csv': { kind: 'one-org', why: 'organization audit log' },
  '/api/org/members': { kind: 'one-org', why: 'organization members' },
  '/api/orgs': { kind: 'person', why: 'my organizations' },
  '/api/account/deletion': { kind: 'person', why: 'deleting my account crosses my organizations (TK-5)' },
  '/api/terms': { kind: 'person', why: 'the terms documents I have not agreed to yet (TK-6)' },
  '/api/notifications': { kind: 'person', why: 'mentions and replies reach me from every organization' },
  '/api/notifications/count': { kind: 'person', why: 'same as /api/notifications' },
  '/api/notifications/mail': { kind: 'person', why: 'my mail settings' },
  '/api/mail/status': { kind: 'one-org', why: 'mail status for an organization (orgId is required)' },
}

describe('every list route is on the table (TK-0 risk 1)', () => {
  test('the real app has no GET list route that is missing from the table, and the table has no stale entry', () => {
    const found = new Set<string>()
    for (const route of realApp.routes) {
      if (route.method !== 'GET' || !route.path.startsWith('/api/')) continue
      if (route.path.includes(':') || route.path.includes('*')) continue
      found.add(route.path)
    }
    const missing = [...found].filter((path) => !(path in LIST_ROUTES))
    const stale = Object.keys(LIST_ROUTES).filter((path) => !found.has(path))
    expect({ missing, stale }).toEqual({ missing: [], stale: [] })
  })

  test('each org-list route answers only for the org that was asked', async () => {
    const t = fixture()
    const w = await world(t)
    const me = t.session(w.me)
    const checks: Record<string, () => Promise<void>> = {
      '/api/artifacts': async () => {
        // 全部: T のものだけ（ゲストの組織のものは「共有されたもの」に）。
        const all = await t.request('GET', `/api/artifacts?orgId=${w.T}`, me)
        expect(titles(all.body)).toEqual(['t-mate', 't-mine'])
        const inP = await t.request('GET', `/api/artifacts?orgId=${w.P}`, me)
        expect(titles(inP.body)).toEqual(['p-mine'])
        // 探す（題）も、その組織の中だけ。
        const search = await t.request('GET', `/api/artifacts?orgId=${w.P}&q=mine`, me)
        expect(titles(search.body)).toEqual(['p-mine'])
        const mine = await t.request('GET', `/api/artifacts?orgId=${w.T}&filter=mine`, me)
        expect(titles(mine.body)).toEqual(['t-mine'])
        // 共有されたもの: その組織のほかの人のもの。ゲストの組織のものは、言ったときだけ足す（今の組織を替えても同じ）。
        const shared = await t.request('GET', `/api/artifacts?orgId=${w.T}&filter=shared`, me)
        expect(titles(shared.body)).toEqual(['t-mate'])
        const withGuest = await t.request('GET', `/api/artifacts?orgId=${w.T}&filter=shared&guestOrgs=1`, me)
        expect(titles(withGuest.body)).toEqual(['g-shared', 't-mate'])
        // 人ごとの組織の名前は出さない（空）。
        const mineInP = await t.request('GET', `/api/artifacts?orgId=${w.P}`, me)
        expect(mineInP.body.orgs).toEqual([{ id: w.P, name: '', kind: 'personal' }])
        const fromP = await t.request('GET', `/api/artifacts?orgId=${w.P}&filter=shared&guestOrgs=1`, me)
        expect(titles(fromP.body)).toEqual(['g-shared'])
        // 行に組織の名前が付く（画面が、ほかの組織のものに添える）。
        expect(withGuest.body.orgs).toEqual(
          expect.arrayContaining([
            { id: w.G, name: 'Guest G', kind: 'team' },
            { id: w.T, name: 'Team T', kind: 'team' },
          ]),
        )
        expect(withGuest.body.orgs).toHaveLength(2)
        // フォルダの中: その組織のフォルダだけ。ほかの組織のフォルダを言っても、出ない。
        await t.db.update(artifactTable).set({ folderId: w.folders.t }).where(eq(artifactTable.id, w.items.tMine))
        const inFolder = await t.request('GET', `/api/artifacts?orgId=${w.T}&folderId=${w.folders.t}`, me)
        expect(titles(inFolder.body)).toEqual(['t-mine'])
        const wrongOrg = await t.request('GET', `/api/artifacts?orgId=${w.P}&folderId=${w.folders.t}`, me)
        expect(titles(wrongOrg.body)).toEqual([])
        // 見えないもの（ゲストの組織の共有されていないもの、組織の外）は、どう言っても出ない。
        for (const orgId of [w.G, w.X]) {
          const res = await t.request('GET', `/api/artifacts?orgId=${orgId}`, me)
          expect(titles(res.body)).toEqual(orgId === w.G ? ['g-shared'] : [])
        }
        // 言わなければ、前と同じ全部（エージェント・古い使い手のため。画面は、いつも言う）。
        const none = await t.request('GET', '/api/artifacts', me)
        expect(titles(none.body)).toEqual(['g-shared', 'p-mine', 't-mate', 't-mine'])
      },
      '/api/trash': async () => {
        expect(titles((await t.request('GET', `/api/trash?orgId=${w.T}`, me)).body)).toEqual(['t-trash'])
        expect(titles((await t.request('GET', `/api/trash?orgId=${w.P}`, me)).body)).toEqual(['p-trash'])
        expect(titles((await t.request('GET', '/api/trash', me)).body)).toEqual(['p-trash', 't-trash'])
      },
      '/api/folders': async () => {
        const inT = await t.request('GET', `/api/folders?orgId=${w.T}`, me)
        expect(inT.body.orgId).toBe(w.T)
        expect((inT.body.items as Loose[]).map((f) => f.name)).toEqual(['t-folder'])
        const inP = await t.request('GET', `/api/folders?orgId=${w.P}`, me)
        expect((inP.body.items as Loose[]).map((f) => f.name)).toEqual(['p-folder'])
        // ゲストの組織・組織の外のフォルダは読めない。
        expect((await t.request('GET', `/api/folders?orgId=${w.G}`, me)).status).toBeGreaterThanOrEqual(403)
        expect((await t.request('GET', `/api/folders?orgId=${w.X}`, me)).status).toBeGreaterThanOrEqual(403)
      },
    }
    const orgLists = Object.entries(LIST_ROUTES)
      .filter(([, v]) => v.kind === 'org-list')
      .map(([path]) => path)
    // 表で「組織の一覧」にしたものには、必ず振る舞いのテストがある。
    expect(orgLists.filter((path) => !(path in checks))).toEqual([])
    for (const path of orgLists) await checks[path]?.()
  })

  test('creating with orgId puts the item there; without it, the single default (own org), never the remembered one', async () => {
    const t = fixture()
    const w = await world(t)
    const me = t.session(w.me)
    await t.request('PUT', '/api/me/current-org', me, { orgId: w.T })
    const inT = await t.request('POST', '/api/artifacts', me, { kind: 'doc', title: 'made-in-t', orgId: w.T })
    expect(inT.status).toBe(201)
    expect(inT.body.orgId).toBe(w.T)
    const bare = await t.request('POST', '/api/artifacts', me, { kind: 'doc', title: 'made-bare' })
    expect(bare.status).toBe(201)
    expect(bare.body.orgId).toBe(w.P)
    // ゲストの組織には作れない。
    expect((await t.request('POST', '/api/artifacts', me, { kind: 'doc', orgId: w.G })).status).toBe(403)
    const folder = await t.request('POST', '/api/folders', me, { name: 'f-in-t', orgId: w.T })
    expect(folder.status).toBe(201)
    expect(folder.body.orgId).toBe(w.T)
  })

  test('the settings route reads the org that was asked', async () => {
    const t = fixture()
    const w = await world(t)
    const me = t.session(w.me)
    expect((await t.request('GET', `/api/org?orgId=${w.T}`, me)).body.org.id).toBe(w.T)
    expect((await t.request('GET', '/api/org', me)).body.org.id).toBe(w.P)
  })
})
