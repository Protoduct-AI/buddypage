// T3b: プロジェクトの口（SPEC_projects v08 の 5.1、5.5、5.6、6章、9.1）。成功の条件 7、16、17、19、20、21、24、25 と、
// 「組織の全員」の役割を widen・narrow で判定すること、管理の人を決める口（候補だけ、自分を選べない）を見る。
import { describe, expect, test } from 'bun:test'
import type { ApiKeyScope } from '@app/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { PROJECT_NOTICE_TYPE } from '../db/notifications'
import {
  artifacts,
  auditLog,
  mailOutbox,
  notifications,
  orgMembers,
  orgs,
  projectInvitations,
  projectMembers,
  projectPins,
  projects,
  users,
} from '../db/schema'
import { seedApiKey, seedArtifact, seedCast, seedFolder, seedProject, seedProjectMember } from '../db/seed'
import type { RoomNotice } from '../room/notify'
import type { LimitsSlot } from '../slots'
import { DELIVER, deliverMail } from '../mail/deliver'
import { makeDb } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { createArtifactRoutes } from './artifacts'
import { createInvitationRoutes } from './invitations'
import { notifyProjectRooms } from '../lib/project-rooms'
import { PROJECT_RECHECK_INTERVAL_MS, createProjectRoutes } from './projects'
import { runProjectsSharing } from '../cron/projects-sharing'
import { generateLinkToken } from './public'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'

// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文（形は各テストが確かめる）
type Json = Record<string, any>

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

const plan = (sharedProjects: number | null): LimitsSlot => ({
  forOrg: async () => ({ source: 'plan', plan: sharedProjects === null ? 'Paid' : 'Free', sharedProjects }),
})

async function fixture(o: { mode?: 'on' | 'off'; mail?: 'none' | 'cloudflare' } = {}) {
  const db = makeDb()
  const sent: Array<{ to: unknown }> = []
  const mailBinding = {
    async send(msg: { to: unknown }) {
      sent.push(msg)
      return { messageId: `<m${sent.length}@example.com>` }
    },
  }
  const clock = { now: NOW }
  const cast = await seedCast(db, { now: NOW })
  const notices: Array<{ id: string; notice: RoomNotice }> = []
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    MAIL_PROVIDER: o.mail ?? 'none',
    MAIL_FROM: 'notify@example.com',
    MAIL: mailBinding,
    PROJECTS_MODE: o.mode ?? 'on',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  const limits: { slot: LimitsSlot | null } = { slot: null }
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
  const notifyRoom = async (_env: unknown, id: string, notice: RoomNotice) => {
    notices.push({ id, notice })
    return { delivered: true, status: 200 }
  }
  app.route(
    '/api',
    createArtifactRoutes({
      now: () => clock.now,
      notifyRoom,
      requestSnapshot: async () => ({ ok: true, unchanged: true, rev: 1 }),
    } as unknown as Parameters<typeof createArtifactRoutes>[0]),
  )
  app.route(
    '/api',
    createProjectRoutes({
      now: () => clock.now,
      limits: () => limits.slot,
      notifyRoom: notifyRoom as never,
    }),
  )
  app.route(
    '/api',
    createInvitationRoutes({ now: () => clock.now, newToken: generateLinkToken, notifyRoom: notifyRoom as never }),
  )
  let n = 0
  async function call(method: string, path: string, body?: unknown, as: Person | string = cast.owner) {
    const name = String(++n)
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
      return { status: res.status, body: (text ? JSON.parse(text) : null) as Json }
    } finally {
      people.delete(name)
    }
  }
  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: clock.now }),
  })
  /** いちばん上のフォルダ（整理だけ）。 */
  const folder = (createdBy = cast.owner) => seedFolder(db, { orgId: cast.orgId, createdBy })
  const projectRow = async (id: string) => db.select().from(projects).where(eq(projects.folderId, id)).get()
  const folderOf = async (id: string) =>
    (await db.select({ folderId: artifacts.folderId }).from(artifacts).where(eq(artifacts.id, id)).get())?.folderId
  const metaRevOf = async (id: string) =>
    (await db.select({ metaRev: artifacts.metaRev }).from(artifacts).where(eq(artifacts.id, id)).get())?.metaRev
  /** 共有のプロジェクト。owner が管理、editor が編集、viewer が閲覧、guestEditor（ゲスト）が編集。 */
  async function sharedProject(o: { paused?: boolean; sharedAt?: number; manager?: boolean } = {}) {
    const id = await folder()
    await seedProject(db, {
      folderId: id,
      sharedBy: cast.owner,
      sharedAt: o.sharedAt ?? clock.now - 100,
      pausedAt: o.paused ? clock.now - 10 : null,
      createdAt: clock.now - 100,
      updatedAt: clock.now - 100,
    })
    const members = [
      [cast.editor, 'editor'],
      [cast.viewer, 'viewer'],
      [cast.guestEditor, 'editor'],
    ] as Array<[string, 'manager' | 'editor' | 'viewer']>
    if (o.manager !== false) members.unshift([cast.owner, 'manager'])
    for (const [userId, role] of members) {
      await seedProjectMember(db, { projectId: id, userId, role, addedBy: cast.owner, createdAt: clock.now - 50 })
    }
    return id
  }
  return {
    db,
    clock,
    cast,
    env,
    sent,
    limits,
    notices,
    call,
    apiKey,
    folder,
    projectRow,
    folderOf,
    metaRevOf,
    sharedProject,
  }
}

type T = Awaited<ReturnType<typeof fixture>>

const emailOf = async (t: T, userId: string) =>
  (await t.db.select({ email: users.email }).from(users).where(eq(users.id, userId)).get())?.email as string

describe('switch', () => {
  test('while PROJECTS_MODE is off, every project route is 404', async () => {
    const t = await fixture({ mode: 'off' })
    const id = await t.folder()
    for (const [method, path, body] of [
      ['GET', `/projects/${id}`],
      ['PATCH', `/projects/${id}`, { rev: 1, description: 'x' }],
      ['PUT', `/projects/${id}/sharing`, { rev: 1, shared: true }],
      ['GET', `/projects/${id}/members`],
    ] as const) {
      expect((await t.call(method, path, body)).status).toBe(404)
    }
    expect(await t.projectRow(id)).toBeUndefined()
  })
})

describe('reading a project', () => {
  test('organize: org members see it; guests and people of other orgs get 404', async () => {
    const t = await fixture()
    const id = await t.folder()
    const res = await t.call('GET', `/projects/${id}`, undefined, t.cast.member)
    expect(res.status).toBe(200)
    expect(res.body.project).toMatchObject({ id, state: 'off', rev: 1, orgRole: null })
    expect(res.body.pins).toEqual([])
    expect((await t.call('GET', `/projects/${id}`, undefined, t.cast.guestEditor)).status).toBe(404)
    expect((await t.call('GET', `/projects/${id}`, undefined, t.cast.outsider)).status).toBe(404)
  })
  test('shared: members see their role; org members who are not members get 404; an inner folder is 404', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const inner = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner, parentId: id })
    const res = await t.call('GET', `/projects/${id}`, undefined, t.cast.viewer)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ role: 'viewer', project: { state: 'on', memberCount: 4, hasGuests: true } })
    expect((await t.call('GET', `/projects/${id}`, undefined, t.cast.member)).status).toBe(404)
    expect((await t.call('GET', `/projects/${inner}`, undefined, t.cast.owner)).status).toBe(404)
  })
  test('shared: an org member who knows the ID gets the same answer as a project that does not exist, on every route (v09)', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id })
    const ghost = `${id.slice(0, -4)}zzzz`
    expect(ghost).not.toBe(id)
    const routes = (p: string) =>
      [
        ['GET', `/projects/${p}`],
        ['PATCH', `/projects/${p}`, { rev: 1, description: 'x' }],
        ['PUT', `/projects/${p}/sharing`, { rev: 1, shared: false }],
        ['POST', `/projects/${p}/sharing/recheck`, {}],
        ['GET', `/projects/${p}/members`],
        ['PUT', `/projects/${p}/members/${t.cast.viewer}`, { role: 'editor' }],
        ['DELETE', `/projects/${p}/members/${t.cast.viewer}`],
        ['POST', `/projects/${p}/invitations`, { email: 'new@example.com', role: 'viewer' }],
        ['GET', `/projects/${p}/invitations`],
        ['DELETE', `/projects/${p}/invitations/nope`],
        ['POST', `/projects/${p}/invitations/nope/link`, {}],
        ['DELETE', `/projects/${p}/items/${item}`],
        ['PUT', `/projects/${p}/pins`, { rev: 1, artifactIds: [] }],
      ] as const
    const real = routes(id)
    const fake = routes(ghost)
    for (let i = 0; i < real.length; i++) {
      const [method, path, body] = real[i] as readonly [string, string, unknown?]
      const [, ghostPath, ghostBody] = fake[i] as readonly [string, string, unknown?]
      const a = await t.call(method, path, body, t.cast.member)
      const b = await t.call(method, ghostPath, ghostBody, t.cast.member)
      expect({ route: `${method} ${i}`, status: a.status, error: a.body?.error }).toEqual({
        route: `${method} ${i}`,
        status: b.status,
        error: b.body?.error,
      })
      expect({ route: `${method} ${i}`, status: a.status }).toEqual({ route: `${method} ${i}`, status: 404 })
    }
  })
})

describe('settings: description and orgRole', () => {
  test('organize: members (also with an API key) change the description; orgRole is 403 project_not_shared', async () => {
    const t = await fixture()
    const id = await t.folder()
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'], t.cast.member)
    const ok = await t.call('PATCH', `/projects/${id}`, { rev: 1, description: 'Plans' }, key)
    expect(ok.status).toBe(200)
    expect(ok.body.project).toMatchObject({ description: 'Plans', rev: 2 })
    // 整理だけでは、広げる・狭めるどちらも先に仕込めない
    for (const orgRole of ['editor', null] as const) {
      const r = await t.call('PATCH', `/projects/${id}`, { rev: 2, orgRole }, t.cast.owner)
      expect(r.status).toBe(403)
      expect(r.body.error).toBe('project_not_shared')
    }
    expect((await t.projectRow(id))?.orgRole).toBeNull()
    // rev が違えば 409
    const stale = await t.call('PATCH', `/projects/${id}`, { rev: 1, description: 'x' }, t.cast.member)
    expect(stale.status).toBe(409)
    expect(stale.body.error).toBe('project_conflict')
  })

  test('shared: only managers, only people; widening while paused is 409; narrowing tells the rooms', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id })
    const editor = await t.call('PATCH', `/projects/${id}`, { rev: 1, description: 'x' }, t.cast.editor)
    expect(editor.status).toBe(403)
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const byKey = await t.call('PATCH', `/projects/${id}`, { rev: 1, description: 'x' }, key)
    expect(byKey.status).toBe(403)
    expect(byKey.body.error).toBe('session_required')
    const widen = await t.call('PATCH', `/projects/${id}`, { rev: 1, orgRole: 'commenter' })
    expect(widen.status).toBe(200)
    expect(t.notices).toEqual([])
    const narrow = await t.call('PATCH', `/projects/${id}`, { rev: 2, orgRole: 'viewer' })
    expect(narrow.status).toBe(200)
    expect(t.notices.map((x) => x.id)).toEqual([item])
    await t.db.update(projects).set({ pausedAt: t.clock.now }).where(eq(projects.folderId, id))
    const paused = await t.call('PATCH', `/projects/${id}`, { rev: 3, orgRole: 'editor' })
    expect(paused.status).toBe(409)
    expect(paused.body.error).toBe('project_paused')
    // 止まっている間も狭めることはできる
    expect((await t.call('PATCH', `/projects/${id}`, { rev: 3, orgRole: null })).status).toBe(200)
  })
})

describe('turning sharing on (condition 7)', () => {
  test("others' items go to the top level, also from the trash; the person switching keeps theirs", async () => {
    const t = await fixture()
    const id = await t.folder()
    const inner = await seedFolder(t.db, { orgId: t.cast.orgId, createdBy: t.cast.owner, parentId: id })
    const mine = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: inner })
    const myTrash = await seedArtifact(t.db, {
      orgId: t.cast.orgId,
      ownerId: t.cast.owner,
      folderId: id,
      deletedAt: NOW - 5,
      deletedBy: t.cast.owner,
    })
    const theirs = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.member, folderId: inner })
    const theirTrash = await seedArtifact(t.db, {
      orgId: t.cast.orgId,
      ownerId: t.cast.member,
      folderId: id,
      deletedAt: NOW - 5,
      deletedBy: t.cast.member,
    })
    const metaBefore = await t.metaRevOf(theirs)

    // 同意が無ければ 409（ごみ箱の中は数えない）
    const noConsent = await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: true })
    expect(noConsent.status).toBe(409)
    expect(noConsent.body).toMatchObject({ error: 'others_items', count: 1 })
    const wrong = await t.call('PUT', `/projects/${id}/sharing`, {
      rev: 1,
      shared: true,
      othersItems: 'return',
      expect: 2,
    })
    expect(wrong.status).toBe(409)
    expect(wrong.body.error).toBe('others_items_changed')
    // API キーからは入れられない
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const byKey = await t.call(
      'PUT',
      `/projects/${id}/sharing`,
      { rev: 1, shared: true, othersItems: 'return', expect: 1 },
      key,
    )
    expect(byKey.status).toBe(403)
    expect(byKey.body.error).toBe('session_required')
    expect((await t.projectRow(id))?.sharedAt ?? null).toBeNull()

    const on = await t.call('PUT', `/projects/${id}/sharing`, {
      rev: 1,
      shared: true,
      othersItems: 'return',
      expect: 1,
    })
    expect(on.status).toBe(200)
    expect(on.body).toMatchObject({ returned: 1, project: { state: 'on', rev: 2, memberCount: 1 } })
    expect(await t.folderOf(theirs)).toBeNull()
    expect(await t.folderOf(theirTrash)).toBeNull()
    expect(await t.folderOf(mine)).toBe(inner)
    expect(await t.folderOf(myTrash)).toBe(id)
    expect(await t.metaRevOf(theirs)).toBe((metaBefore ?? 0) + 1)
    // 押した人は管理の人。持ち主には知らせが1つ
    const managers = await t.db.select().from(projectMembers).where(eq(projectMembers.projectId, id))
    expect(managers.map((m) => [m.userId, m.role])).toEqual([[t.cast.owner, 'manager']])
    const returned = await t.db
      .select()
      .from(notifications)
      .where(eq(notifications.type, PROJECT_NOTICE_TYPE.itemsReturned))
    expect(returned.map((r) => r.recipientId)).toEqual([t.cast.member])
    expect(
      (await t.db.select().from(auditLog).where(eq(auditLog.action, 'project.share'))).map((a) => a.targetId),
    ).toEqual([id])

    // メンバーを足す。メンバーは押した人の項目を開け、ほかの人の項目は開けない
    expect((await t.call('PUT', `/projects/${id}/members/${t.cast.viewer}`, { role: 'viewer' })).status).toBe(200)
    expect((await t.call('GET', `/artifacts/${mine}`, undefined, t.cast.viewer)).status).toBe(200)
    expect((await t.call('GET', `/artifacts/${theirs}`, undefined, t.cast.viewer)).status).toBe(404)
    // 切り替えの前からごみ箱にあった、ほかの人の項目を、持ち主が後で戻しても、直下に出て、メンバーは開けない
    const restored = await t.call('POST', `/artifacts/${theirTrash}/restore`, undefined, t.cast.member)
    expect(restored.status).toBe(200)
    expect(await t.folderOf(theirTrash)).toBeNull()
    expect((await t.call('GET', `/artifacts/${theirTrash}`, undefined, t.cast.viewer)).status).toBe(404)
    // 押した人の、ごみ箱の中の項目は、戻すとプロジェクトの中に戻る（メンバーに開く）
    expect((await t.call('POST', `/artifacts/${myTrash}/restore`)).status).toBe(200)
    expect(await t.folderOf(myTrash)).toBe(id)
    expect((await t.call('GET', `/artifacts/${myTrash}`, undefined, t.cast.viewer)).status).toBe(200)
  })

  test('already shared: 200 with nothing changed; guests cannot turn it on; the limit 0 is always 403', async () => {
    const t = await fixture()
    const shared = await t.sharedProject()
    const again = await t.call('PUT', `/projects/${shared}/sharing`, { rev: 1, shared: true })
    expect(again.status).toBe(200)
    expect(again.body.project.rev).toBe(1)
    const id = await t.folder()
    expect((await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: true }, t.cast.guestEditor)).status).toBe(
      404,
    )
    t.limits.slot = plan(0)
    const zero = await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: true })
    expect(zero.status).toBe(403)
    expect(zero.body).toMatchObject({ error: 'limit_reached', limit: 'sharedProjects' })
    expect((await t.projectRow(id))?.sharedAt ?? null).toBeNull()
  })
})

describe('turning sharing off', () => {
  test('managers turn it off (also while paused): members, pins and invitations go; rooms hear', async () => {
    const t = await fixture()
    const id = await t.sharedProject({ paused: true })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id })
    await t.db
      .insert(projectPins)
      .values({ projectId: id, artifactId: item, position: 0, pinnedBy: t.cast.owner, createdAt: NOW })
    await t.db.update(projects).set({ pausedAt: null }).where(eq(projects.folderId, id))
    const inv = await t.call('POST', `/projects/${id}/invitations`, { email: 'friend@example.org', role: 'viewer' })
    expect(inv.status).toBe(201)
    await t.db
      .update(projects)
      .set({ pausedAt: NOW - 1 })
      .where(eq(projects.folderId, id))
    expect((await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: false }, t.cast.editor)).status).toBe(403)
    const off = await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: false })
    expect(off.status).toBe(200)
    expect(off.body.project).toMatchObject({ state: 'off', rev: 2 })
    const row = await t.projectRow(id)
    expect(row).toMatchObject({ sharedAt: null, pausedAt: null, orgRole: null })
    expect(
      await t.db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, id), isNull(projectMembers.removedAt))),
    ).toEqual([])
    expect(await t.db.select().from(projectPins).where(eq(projectPins.projectId, id))).toEqual([])
    const invs = await t.db.select().from(projectInvitations).where(eq(projectInvitations.projectId, id))
    expect(invs.every((i) => i.revokedAt !== null)).toBe(true)
    expect(t.notices.map((x) => x.id)).toContain(item)
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.viewer)).status).toBe(404)
  })
})

describe('members', () => {
  test('managers add and change; guests cannot be managers; the last manager cannot leave', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    expect((await t.call('PUT', `/projects/${id}/members/${t.cast.member}`, { role: 'commenter' })).status).toBe(200)
    const guest = await t.call('PUT', `/projects/${id}/members/${t.cast.guestEditor}`, { role: 'manager' })
    expect(guest.status).toBe(422)
    expect((await t.call('PUT', `/projects/${id}/members/${t.cast.outsider}`, { role: 'viewer' })).status).toBe(422)
    expect(
      (await t.call('PUT', `/projects/${id}/members/${t.cast.member}`, { role: 'viewer' }, t.cast.editor)).status,
    ).toBe(403)
    const demote = await t.call('PUT', `/projects/${id}/members/${t.cast.owner}`, { role: 'editor' })
    expect(demote.status).toBe(409)
    expect(demote.body.error).toBe('last_manager')
    const leave = await t.call('DELETE', `/projects/${id}/members/${t.cast.owner}`)
    expect(leave.status).toBe(409)
    expect(leave.body.error).toBe('last_manager')
    // ほかの人も外せる（管理）。自分は抜けられる
    expect((await t.call('DELETE', `/projects/${id}/members/${t.cast.viewer}`, undefined, t.cast.viewer)).status).toBe(
      200,
    )
    expect((await t.call('DELETE', `/projects/${id}/members/${t.cast.member}`)).status).toBe(200)
    const list = await t.call('GET', `/projects/${id}/members`)
    expect(list.body.items.map((m: Json) => m.userId).sort()).toEqual(
      [t.cast.editor, t.cast.guestEditor, t.cast.owner].sort(),
    )
    expect(list.body.items.find((m: Json) => m.userId === t.cast.guestEditor)).toMatchObject({ guest: true })
    // メールは管理の人にだけ
    expect(list.body.items[0].email).toBeDefined()
    const asEditor = await t.call('GET', `/projects/${id}/members`, undefined, t.cast.editor)
    expect(asEditor.body.items[0].email).toBeUndefined()
    // ゲストとメンバーでない人は 404
    expect((await t.call('GET', `/projects/${id}/members`, undefined, t.cast.guestEditor)).status).toBe(404)
    expect((await t.call('GET', `/projects/${id}/members`, undefined, t.cast.member)).status).toBe(404)
  })

  test('the members limit: adding the 201st is 403 limit_reached', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    // 4人 + 196人 = 200 人
    const { seedUser, seedMember } = await import('../db/seed')
    for (let i = 0; i < 196; i++) {
      const u = await seedUser(t.db)
      await seedMember(t.db, t.cast.orgId, u, 'member')
      await seedProjectMember(t.db, { projectId: id, userId: u, role: 'viewer', addedBy: t.cast.owner })
    }
    const full = await t.call('PUT', `/projects/${id}/members/${t.cast.member}`, { role: 'viewer' })
    expect(full.status).toBe(403)
    expect(full.body).toMatchObject({ error: 'limit_reached', limit: 'projectMembers' })
    // 役割を変えるのは数を増やさない
    expect((await t.call('PUT', `/projects/${id}/members/${t.cast.viewer}`, { role: 'editor' })).status).toBe(200)
  })

  test('no manager (condition 25): org admins see only candidates and choose one; not themselves; nobody opens items', async () => {
    const t = await fixture()
    const id = await t.sharedProject({ paused: true, manager: false })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.member, folderId: id })
    const candidates = await t.call('GET', `/projects/${id}/members`, undefined, t.cast.admin)
    expect(candidates.status).toBe(200)
    expect(candidates.body.candidatesOnly).toBe(true)
    // 候補は、プロジェクトのメンバーである組織のメンバーだけ（ゲストは出ない）
    expect(candidates.body.items.map((m: Json) => m.userId).sort()).toEqual([t.cast.editor, t.cast.viewer].sort())
    // 人の画面からだけ
    const key = await t.apiKey(['artifacts:read'], t.cast.admin)
    expect((await t.call('GET', `/projects/${id}/members`, undefined, key)).status).not.toBe(200)
    // 自分は選べない（メンバーでない管理者）。ゲストも選べない。manager のほかは決められない
    expect(
      (await t.call('PUT', `/projects/${id}/members/${t.cast.admin}`, { role: 'manager' }, t.cast.admin)).status,
    ).toBe(422)
    expect(
      (await t.call('PUT', `/projects/${id}/members/${t.cast.guestEditor}`, { role: 'manager' }, t.cast.admin)).status,
    ).toBe(422)
    expect(
      (await t.call('PUT', `/projects/${id}/members/${t.cast.viewer}`, { role: 'editor' }, t.cast.admin)).status,
    ).toBe(403)
    // ふつうの組織のメンバーは決められない（見えない）
    expect(
      (await t.call('PUT', `/projects/${id}/members/${t.cast.viewer}`, { role: 'manager' }, t.cast.member)).status,
    ).toBe(404)
    const chosen = await t.call('PUT', `/projects/${id}/members/${t.cast.viewer}`, { role: 'manager' }, t.cast.admin)
    expect(chosen.status).toBe(200)
    // 決めた後は、管理者はもう決められない（候補も見えない）
    expect((await t.call('GET', `/projects/${id}/members`, undefined, t.cast.admin)).status).toBe(404)
    // 止まっているので、だれもプロジェクトの役割では開けない
    for (const who of [t.cast.viewer, t.cast.editor, t.cast.admin]) {
      expect((await t.call('GET', `/artifacts/${item}`, undefined, who)).status).toBe(404)
    }
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.member)).status).toBe(200)
  })

  test('no manager and no candidate: the org admin can only turn sharing off', async () => {
    const t = await fixture()
    const id = await t.folder()
    await seedProject(t.db, { folderId: id, sharedBy: t.cast.owner, sharedAt: NOW - 10 })
    await seedProjectMember(t.db, { projectId: id, userId: t.cast.guestEditor, role: 'editor', addedBy: t.cast.owner })
    const list = await t.call('GET', `/projects/${id}/members`, undefined, t.cast.admin)
    expect(list.body).toMatchObject({ candidatesOnly: true, items: [] })
    expect((await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: false }, t.cast.member)).status).toBe(404)
    expect((await t.call('PUT', `/projects/${id}/sharing`, { rev: 1, shared: false }, t.cast.admin)).status).toBe(200)
  })
})

describe('limits recheck (conditions 16, 17, 19, 20)', () => {
  async function twoShared() {
    const t = await fixture()
    const first = await t.sharedProject({ sharedAt: NOW - 200 })
    const second = await t.sharedProject({ sharedAt: NOW - 100 })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: second })
    await t.db
      .insert(projectPins)
      .values({ projectId: second, artifactId: item, position: 0, pinnedBy: t.cast.owner, createdAt: NOW })
    return { t, first, second, item }
  }

  test('down to 1: the newer one pauses; members get 404, the owner opens; nothing is deleted; one notice each', async () => {
    const { t, first, second, item } = await twoShared()
    t.limits.slot = plan(1)
    const res = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(res.status).toBe(200)
    expect(res.body.state).toBe('paused')
    expect((await t.projectRow(first))?.pausedAt).toBeNull()
    expect((await t.projectRow(second))?.pausedAt).toBe(NOW)
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.viewer)).status).toBe(404)
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.guestEditor)).status).toBe(404)
    expect((await t.call('GET', `/artifacts/${item}`)).status).toBe(200)
    expect((await t.db.select().from(projectMembers).where(eq(projectMembers.projectId, second))).length).toBe(4)
    expect((await t.db.select().from(projectPins).where(eq(projectPins.projectId, second))).length).toBe(1)
    expect(t.notices.map((x) => x.id)).toContain(item)
    const paused = await t.db.select().from(notifications).where(eq(notifications.type, PROJECT_NOTICE_TYPE.paused))
    const recipients = paused.map((p) => p.recipientId).sort()
    expect(recipients).toEqual([...new Set(recipients)])
    expect(recipients).toEqual([t.cast.owner, t.cast.editor, t.cast.viewer, t.cast.guestEditor, t.cast.orgOwner].sort())
    // 1分に1回
    const again = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(again.status).toBe(429)

    // 戻す（条件 17）: 止まっている間に外した人は戻らない
    expect((await t.call('DELETE', `/projects/${second}/members/${t.cast.viewer}`)).status).toBe(200)
    t.limits.slot = plan(null)
    t.clock.now += PROJECT_RECHECK_INTERVAL_MS + 1
    const back = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(back.status).toBe(200)
    expect(back.body.state).toBe('on')
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.editor)).status).toBe(200)
    expect((await t.call('GET', `/artifacts/${item}`, undefined, t.cast.viewer)).status).toBe(404)
    const pins = await t.call('GET', `/projects/${second}`, undefined, t.cast.editor)
    expect(pins.body.pins.map((p: Json) => p.id)).toEqual([item])
    const resumed = await t.db.select().from(notifications).where(eq(notifications.type, PROJECT_NOTICE_TYPE.resumed))
    expect(resumed.length).toBeGreaterThan(0)
  })

  test('limits unavailable: 503 and no mark changes; with no plugin (OSS) sharing never pauses', async () => {
    const { t, second } = await twoShared()
    t.limits.slot = {
      forOrg: async () => {
        throw new Error('down')
      },
    }
    const res = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(res.status).toBe(503)
    expect((await t.projectRow(second))?.pausedAt).toBeNull()
    t.limits.slot = null
    t.clock.now += PROJECT_RECHECK_INTERVAL_MS + 1
    const oss = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(oss.status).toBe(200)
    expect(oss.body.state).toBe('on')
    // 止まっている物を戻さない
    await t.db.update(projects).set({ pausedAt: NOW }).where(eq(projects.folderId, second))
    t.limits.slot = {
      forOrg: async () => {
        throw new Error('down')
      },
    }
    t.clock.now += PROJECT_RECHECK_INTERVAL_MS + 1
    expect((await t.call('POST', `/projects/${second}/sharing/recheck`)).status).toBe(503)
    expect((await t.projectRow(second))?.pausedAt).toBe(NOW)
  })

  test('503 is not counted: the limit is written only after a finished recheck, so the button works again at once', async () => {
    const { t, second } = await twoShared()
    const recheckRows = () =>
      t.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.cast.orgId), eq(auditLog.action, 'project.recheck')))
    t.limits.slot = {
      forOrg: async () => {
        throw new Error('down')
      },
    }
    expect((await t.call('POST', `/projects/${second}/sharing/recheck`)).status).toBe(503)
    expect(await recheckRows()).toHaveLength(0)
    // 時計を進めずに押し直せる（503 は数えない）。上限が読めれば確かめ直し、記録が1つ付く。
    t.limits.slot = plan(1)
    const again = await t.call('POST', `/projects/${second}/sharing/recheck`)
    expect(again.status).toBe(200)
    expect(again.body.state).toBe('paused')
    expect(await recheckRows()).toHaveLength(1)
    // 済んだ後は1分に1回（429 は記録を足さない）。
    expect((await t.call('POST', `/projects/${second}/sharing/recheck`)).status).toBe(429)
    expect(await recheckRows()).toHaveLength(1)
  })

  test('only managers, only people', async () => {
    const { t, second } = await twoShared()
    expect((await t.call('POST', `/projects/${second}/sharing/recheck`, undefined, t.cast.editor)).status).toBe(403)
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const r = await t.call('POST', `/projects/${second}/sharing/recheck`, undefined, key)
    expect(r.status).toBe(403)
    expect(r.body.error).toBe('session_required')
  })
})

describe('invitations (condition 21)', () => {
  test('a manager invites; the email person accepts and becomes a member (as a guest from outside)', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    await t.db
      .update((await import('../db/schema')).orgs)
      .set({ externalSharingEnabled: true })
      .where(sql`1`)
    const res = await t.call('POST', `/projects/${id}/invitations`, {
      email: await emailOf(t, t.cast.outsider),
      role: 'commenter',
    })
    expect(res.status).toBe(201)
    expect(res.body.invitation).toMatchObject({ kind: 'project', role: 'commenter', state: 'pending' })
    const token = (res.body.url as string).split('#')[1]
    const list = await t.call('GET', `/projects/${id}/invitations`)
    expect(list.body.items.length).toBe(1)
    expect((await t.call('GET', `/projects/${id}/invitations`, undefined, t.cast.editor)).status).toBe(403)
    // 宛先でない人は受けられない
    expect((await t.call('POST', '/invitations/accept', { token }, t.cast.member)).status).not.toBe(200)
    const accepted = await t.call('POST', '/invitations/accept', { token }, t.cast.outsider)
    expect(accepted.status).toBe(200)
    const row = await t.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, t.cast.outsider)))
      .get()
    expect(row?.role).toBe('commenter')
  })

  test('paused: inviting and relinking are 409 project_paused; accepting is 409 project_paused; revoking works', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const email = await emailOf(t, t.cast.member)
    const res = await t.call('POST', `/projects/${id}/invitations`, { email, role: 'viewer' })
    expect(res.status).toBe(201)
    const token = (res.body.url as string).split('#')[1]
    const invitationId = res.body.invitation.id
    await t.db.update(projects).set({ pausedAt: NOW }).where(eq(projects.folderId, id))
    const again = await t.call('POST', `/projects/${id}/invitations`, { email: 'x@example.org', role: 'viewer' })
    expect(again.status).toBe(409)
    expect(again.body.error).toBe('project_paused')
    const relink = await t.call('POST', `/projects/${id}/invitations/${invitationId}/link`)
    expect(relink.status).toBe(409)
    const accept = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(accept.status).toBe(409)
    expect(accept.body.error).toBe('project_paused')
    const revoke = await t.call('DELETE', `/projects/${id}/invitations/${invitationId}`)
    expect(revoke.status).toBe(200)
    expect((await t.call('DELETE', `/projects/${id}/invitations/${invitationId}`)).status).toBe(404)
  })

  test('organize projects and API keys cannot invite', async () => {
    const t = await fixture()
    const id = await t.folder()
    const r = await t.call('POST', `/projects/${id}/invitations`, { email: 'x@example.org', role: 'viewer' })
    expect(r.status).toBe(403)
    expect(r.body.error).toBe('project_not_shared')
    const shared = await t.sharedProject()
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const byKey = await t.call(
      'POST',
      `/projects/${shared}/invitations`,
      { email: 'x@example.org', role: 'viewer' },
      key,
    )
    expect(byKey.status).toBe(403)
    expect(byKey.body.error).toBe('session_required')
  })
})

describe('invitations while PROJECTS_MODE is off (SPEC_projects v10, 10章)', () => {
  const setMode = (t: T, mode: 'on' | 'off') => {
    ;(t.env as unknown as { PROJECTS_MODE: string }).PROJECTS_MODE = mode
  }
  /** 共有のプロジェクトへ member を招き、印と ID を返す（切り替えは on の間に）。 */
  async function invited() {
    const t = await fixture()
    const id = await t.sharedProject()
    const res = await t.call('POST', `/projects/${id}/invitations`, {
      email: await emailOf(t, t.cast.member),
      role: 'viewer',
    })
    expect(res.status).toBe(201)
    return { t, id, token: (res.body.url as string).split('#')[1] as string, invitationId: res.body.invitation.id }
  }
  const rowOf = (t: T, invitationId: string) =>
    t.db.select().from(projectInvitations).where(eq(projectInvitations.id, invitationId)).get()

  test('off: open, accept (token and id) and the own list hide a project invitation, like an unknown one', async () => {
    const { t, id, token, invitationId } = await invited()
    const before = await rowOf(t, invitationId)
    const listedOn = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(listedOn.body.items.map((i: Json) => i.id)).toContain(invitationId)
    setMode(t, 'off')
    const unknownToken = generateLinkToken()
    const unknownId = crypto.randomUUID()
    const unknownOpen = await t.call('POST', '/invitations/open', { token: unknownToken }, t.cast.member)
    const unknownAccept = await t.call('POST', '/invitations/accept', { token: unknownToken }, t.cast.member)
    const unknownAcceptId = await t.call('POST', '/invitations/accept', { id: unknownId }, t.cast.member)
    expect(unknownOpen.status).toBe(404)
    const open = await t.call('POST', '/invitations/open', { token }, t.cast.member)
    expect(open).toEqual(unknownOpen)
    const accept = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(accept).toEqual(unknownAccept)
    const acceptById = await t.call('POST', '/invitations/accept', { id: invitationId }, t.cast.member)
    expect(acceptById).toEqual(unknownAcceptId)
    // ほかの人（宛先でない人）にも、無い招待と同じ答え。
    expect(await t.call('POST', '/invitations/open', { token }, t.cast.editor)).toEqual(
      await t.call('POST', '/invitations/open', { token: unknownToken }, t.cast.editor),
    )
    const list = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(list.status).toBe(200)
    expect(list.body.items.map((i: Json) => i.id)).not.toContain(invitationId)
    // 行は残り、期限も変わらない。メンバーにもなっていない。
    expect(await rowOf(t, invitationId)).toEqual(before)
    const member = await t.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, t.cast.member)))
      .get()
    expect(member).toBeUndefined()
  })

  test('off: invitations to an item are unchanged (listed, opened, accepted)', async () => {
    const { t } = await invited()
    const res = await t.call('POST', `/artifacts/${t.cast.doc}/invitations`, {
      email: await emailOf(t, t.cast.member),
      role: 'viewer',
    })
    expect(res.status).toBe(201)
    const token = (res.body.url as string).split('#')[1]
    setMode(t, 'off')
    const list = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(list.body.items.map((i: Json) => i.id)).toEqual([res.body.invitation.id])
    const open = await t.call('POST', '/invitations/open', { token }, t.cast.member)
    expect(open.status).toBe(200)
    expect(open.body.target.type).toBe('artifact')
    const accept = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(accept.status).toBe(200)
    expect(accept.body.accepted).toBe(true)
  })

  test('back on: within expiry it can be accepted; the expiry was not extended', async () => {
    const { t, id, token, invitationId } = await invited()
    const before = await rowOf(t, invitationId)
    setMode(t, 'off')
    expect((await t.call('POST', '/invitations/accept', { token }, t.cast.member)).status).toBe(404)
    setMode(t, 'on')
    expect((await rowOf(t, invitationId))?.expiresAt).toBe(before?.expiresAt as number)
    const list = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(list.body.items.map((i: Json) => i.id)).toContain(invitationId)
    const open = await t.call('POST', '/invitations/open', { token }, t.cast.member)
    expect(open.status).toBe(200)
    expect(open.body.target).toMatchObject({ type: 'project', projectId: id })
    const accept = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(accept.status).toBe(200)
    const member = await t.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, t.cast.member)))
      .get()
    expect(member?.role).toBe('viewer')
  })

  test('accepted, then off: reopening (token) and accepting by id answer like an unknown invitation; back on: accepted again', async () => {
    const { t, id, token, invitationId } = await invited()
    const first = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ accepted: true, again: false })
    const accepted = await rowOf(t, invitationId)
    expect(accepted?.acceptedBy).toBe(t.cast.member)
    setMode(t, 'off')
    const unknownToken = generateLinkToken()
    const unknownOpen = await t.call('POST', '/invitations/open', { token: unknownToken }, t.cast.member)
    const unknownAcceptId = await t.call('POST', '/invitations/accept', { id: crypto.randomUUID() }, t.cast.member)
    expect(unknownOpen.status).toBe(404)
    expect(unknownAcceptId.status).toBe(404)
    expect(await t.call('POST', '/invitations/open', { token }, t.cast.member)).toEqual(unknownOpen)
    expect(await t.call('POST', '/invitations/accept', { id: invitationId }, t.cast.member)).toEqual(unknownAcceptId)
    expect(await rowOf(t, invitationId)).toEqual(accepted)
    setMode(t, 'on')
    const again = await t.call('POST', '/invitations/accept', { id: invitationId }, t.cast.member)
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ accepted: true, again: true })
    const reopened = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(reopened.status).toBe(200)
    expect(reopened.body).toMatchObject({ accepted: true, again: true, target: { type: 'project', projectId: id } })
  })

  test('back on after the expiry: still expired (off did not extend it)', async () => {
    const { t, token, invitationId } = await invited()
    const before = await rowOf(t, invitationId)
    setMode(t, 'off')
    t.clock.now = (before?.expiresAt as number) + 1
    expect((await t.call('POST', '/invitations/accept', { token }, t.cast.member)).status).toBe(404)
    setMode(t, 'on')
    expect((await rowOf(t, invitationId))?.expiresAt).toBe(before?.expiresAt as number)
    const accept = await t.call('POST', '/invitations/accept', { token }, t.cast.member)
    expect(accept.status).toBe(410)
    expect(accept.body.error).toBe('invite_expired')
    const list = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(list.body.items.map((i: Json) => i.id)).not.toContain(invitationId)
  })
})

describe('project invitation mail (pinvite): sent only while the invitation can still be accepted', () => {
  /** 共有のプロジェクトへ外のメールを招き、送る前に `change` をしてから、送る仕組みを1回まわす。 */
  async function inviteThenDeliver(change: (t: T, id: string, invitationId: string) => Promise<unknown>) {
    const t = await fixture({ mail: 'cloudflare' })
    await t.db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, t.cast.orgId))
    const id = await t.sharedProject()
    const res = await t.call('POST', `/projects/${id}/invitations`, {
      email: 'guest@elsewhere.example',
      role: 'viewer',
    })
    expect(res.status).toBe(201)
    expect(res.body.mail).toBe('queued')
    const invitationId = res.body.invitation.id as string
    await change(t, id, invitationId)
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    const [row] = await t.db
      .select()
      .from(mailOutbox)
      .where(eq(mailOutbox.dedupeKey, `pinvite:${invitationId}`))
    return { t, row }
  }
  const closed = async (r: Awaited<ReturnType<typeof inviteThenDeliver>>) => {
    expect(r.t.sent).toHaveLength(0)
    expect(r.row).toMatchObject({ status: 'skipped', lastError: 'invite_closed' })
  }

  test('nothing changed: it is sent (the check itself lets a live invitation through)', async () => {
    const r = await inviteThenDeliver(async () => {})
    expect(r.t.sent.map((m) => String(m.to))).toEqual(['guest@elsewhere.example'])
    expect(r.row?.status).toBe('sent')
  })

  test('PROJECTS_MODE off: not sent and not skipped (pending, attempts unchanged); back on and still open: sent', async () => {
    const r = await inviteThenDeliver(async (t) => {
      ;(t.env as unknown as { PROJECTS_MODE: string }).PROJECTS_MODE = 'off'
    })
    expect(r.t.sent).toHaveLength(0)
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0, lastError: 'projects_off', claimId: null })
    expect(r.row?.linkPath).not.toBe('/invite')
    // 待ちは通常のやり直し（5分）ではなく、off 用の長さ。
    expect(r.row?.nextAttemptAt).toBe(NOW + 60_000 + DELIVER.projectsOffWaitMs)
    expect(DELIVER.projectsOffWaitMs).toBe(30 * 60_000)
    // off の間は、何回まわしても送らず、数も増やさない。
    const later = NOW + 60_000 + 31 * 60_000
    await deliverMail(r.t.env as never, later, { db: r.t.db })
    const key = r.row?.dedupeKey as string
    const rowNow = () => r.t.db.select().from(mailOutbox).where(eq(mailOutbox.dedupeKey, key)).get()
    expect(r.t.sent).toHaveLength(0)
    expect(await rowNow()).toMatchObject({ status: 'pending', attempts: 0, lastError: 'projects_off' })
    ;(r.t.env as unknown as { PROJECTS_MODE: string }).PROJECTS_MODE = 'on'
    await deliverMail(r.t.env as never, later + 31 * 60_000, { db: r.t.db })
    expect(r.t.sent.map((m) => String(m.to))).toEqual(['guest@elsewhere.example'])
    expect(await rowNow()).toMatchObject({ status: 'sent', attempts: 0 })
  })

  test('PROJECTS_MODE off and the invitation closed (revoked or expired): skipped as when on, link cleared', async () => {
    const expired = await inviteThenDeliver(async (t, _id, invitationId) => {
      ;(t.env as unknown as { PROJECTS_MODE: string }).PROJECTS_MODE = 'off'
      await t.db
        .update(projectInvitations)
        .set({ expiresAt: NOW + 1 })
        .where(eq(projectInvitations.id, invitationId))
    })
    await closed(expired)
    expect(expired.row?.linkPath).toBe('/invite')
    await closed(
      await inviteThenDeliver(async (t, _id, invitationId) => {
        ;(t.env as unknown as { PROJECTS_MODE: string }).PROJECTS_MODE = 'off'
        await t.db
          .update(projectInvitations)
          .set({ revokedAt: NOW + 1, revokedBy: t.cast.owner })
          .where(eq(projectInvitations.id, invitationId))
      }),
    )
  })

  test('revoked (the row only, not through the route): not sent', async () => {
    await closed(
      await inviteThenDeliver((t, _id, invitationId) =>
        t.db
          .update(projectInvitations)
          .set({ revokedAt: NOW + 1, revokedBy: t.cast.owner })
          .where(eq(projectInvitations.id, invitationId)),
      ),
    )
  })

  test('stopped: sharing turned off, or the inviter deactivated, is not sent; paused is still sent (accepting says 409)', async () => {
    await closed(
      await inviteThenDeliver((t, id) =>
        t.db.update(projects).set({ sharedAt: null }).where(eq(projects.folderId, id)),
      ),
    )
    await closed(
      await inviteThenDeliver((t) => t.db.update(users).set({ isActive: false }).where(eq(users.id, t.cast.owner))),
    )
    const paused = await inviteThenDeliver((t, id) =>
      t.db.update(projects).set({ pausedAt: NOW }).where(eq(projects.folderId, id)),
    )
    expect(paused.t.sent).toHaveLength(1)
  })

  test('the inviter left: removed from the project, no longer a manager, or removed from the org: not sent', async () => {
    const inviter = (t: T, id: string) => and(eq(projectMembers.projectId, id), eq(projectMembers.userId, t.cast.owner))
    await closed(
      await inviteThenDeliver((t, id) =>
        t.db
          .update(projectMembers)
          .set({ removedAt: NOW + 1 })
          .where(inviter(t, id)),
      ),
    )
    await closed(
      await inviteThenDeliver((t, id) => t.db.update(projectMembers).set({ role: 'editor' }).where(inviter(t, id))),
    )
    await closed(
      await inviteThenDeliver((t) =>
        t.db
          .update(orgMembers)
          .set({ removedAt: NOW + 1 })
          .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.owner))),
      ),
    )
  })

  test('outside the invite domains (narrowed before sending): not sent', async () => {
    await closed(
      await inviteThenDeliver((t) =>
        t.db.run(sql`UPDATE orgs SET invite_domains = '["example.org"]' WHERE id = ${t.cast.orgId}`),
      ),
    )
  })
})

describe('items and pins', () => {
  test('managers return an item to the top level', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.editor, folderId: id })
    expect((await t.call('DELETE', `/projects/${id}/items/${item}`, undefined, t.cast.editor)).status).toBe(403)
    expect((await t.call('DELETE', `/projects/${id}/items/${item}`)).status).toBe(200)
    expect(await t.folderOf(item)).toBeNull()
    expect((await t.call('DELETE', `/projects/${id}/items/${item}`)).status).toBe(404)
  })

  test('pins: editors set up to 6; viewers cannot; organize is 403; paused is 409', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const items = []
    for (let i = 0; i < 7; i++)
      items.push(await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id }))
    const outside = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    expect((await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: items }, t.cast.editor)).status).toBe(
      400,
    )
    expect(
      (await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: [outside] }, t.cast.editor)).status,
    ).toBe(400)
    expect(
      (await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: [items[0], items[0]] }, t.cast.editor))
        .status,
    ).toBe(400)
    expect(
      (await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: [items[0]] }, t.cast.viewer)).status,
    ).toBe(403)
    const ok = await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: [items[2], items[0]] }, t.cast.editor)
    expect(ok.status).toBe(200)
    expect(ok.body.rev).toBe(2)
    const read = await t.call('GET', `/projects/${id}`, undefined, t.cast.viewer)
    expect(read.body.pins.map((p: Json) => p.id)).toEqual([items[2], items[0]])
    expect((await t.call('PUT', `/projects/${id}/pins`, { rev: 1, artifactIds: [] }, t.cast.editor)).status).toBe(409)
    await t.db.update(projects).set({ pausedAt: NOW }).where(eq(projects.folderId, id))
    const paused = await t.call('PUT', `/projects/${id}/pins`, { rev: 2, artifactIds: [] }, t.cast.editor)
    expect(paused.status).toBe(409)
    expect(paused.body.error).toBe('project_paused')
    const organize = await t.folder()
    const r = await t.call('PUT', `/projects/${organize}/pins`, { rev: 1, artifactIds: [] })
    expect(r.status).toBe(403)
    expect(r.body.error).toBe('project_not_shared')
  })
})

describe('room notices', () => {
  test('more than 50 items: nothing is sent', async () => {
    const t = await fixture()
    const id = await t.sharedProject()
    const sent: string[] = []
    const notify = (async (_e: unknown, a: string) => {
      sent.push(a)
      return { delivered: true }
    }) as never
    for (let i = 0; i < 3; i++) await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id })
    expect(await notifyProjectRooms(t.env, t.db, [id], notify)).toEqual({ sent: 3, skipped: false })
    for (let i = 0; i < 50; i++) await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: id })
    sent.length = 0
    expect(await notifyProjectRooms(t.env, t.db, [id], notify)).toEqual({ sent: 0, skipped: true })
    expect(sent).toEqual([])
  })
})

describe('hourly cron: runProjectsSharing', () => {
  test('no plugin: nothing happens; down to 1: the newer one pauses and its rooms hear access-changed', async () => {
    const t = await fixture()
    await t.sharedProject({ sharedAt: NOW - 200 })
    const second = await t.sharedProject({ sharedAt: NOW - 100 })
    const item = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, folderId: second })
    const heard: string[] = []
    const notify = (async (_env: unknown, id: string) => {
      heard.push(id)
      return { delivered: true, status: 200 }
    }) as never
    const env = t.env as never
    expect(await runProjectsSharing(env, t.db as never, () => NOW, null, notify)).toEqual({
      orgs: 0,
      paused: 0,
      resumed: 0,
    })
    expect((await t.projectRow(second))?.pausedAt).toBeNull()
    const done = await runProjectsSharing(env, t.db as never, () => NOW, plan(1), notify)
    expect(done).toEqual({ orgs: 1, paused: 1, resumed: 0 })
    expect((await t.projectRow(second))?.pausedAt).toBe(NOW)
    expect(heard).toContain(item)
    // 上限が戻ると、次の回に戻る
    const back = await runProjectsSharing(env, t.db as never, () => NOW + 3_600_000, plan(null), notify)
    expect(back).toEqual({ orgs: 1, paused: 0, resumed: 1 })
    expect((await t.projectRow(second))?.pausedAt).toBeNull()
  })
})
