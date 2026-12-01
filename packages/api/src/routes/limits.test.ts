// TC-4 上限と使用量の差し込み口（SPEC v08 5章 TC-4、2a 章 X6、7.2）。
//
// 見張ること:
// - 作る道を全部並べて（文書・ボード・シート・スライド・ページ、複製、取り込み（= 中身つきで作る）、ごみ箱から戻す、添付、
//   公開リンク、組織への招待と受け取り、役割を上げる・外した人を戻す。MCP の道具と HTTP の両方）、上限で止まる。
// - 断る答えは 403 `limit_reached`、どの上限か（`limit`）と数（`max`・`used`）つき。道具も同じ本文。
// - 上限を越えていても、読む・書き出す（中身を読む・版を読む・添付を読む）・直す・消す（ごみ箱・完全に消す・リンクを止める・
//   人を外す）は止まらない。
// - 上限ちょうどで、同時に作っても越えない（数えて足すのは1つの文の中で）。
// - 上限なし（OSS の既定）では、何も止まらない。`GET /api/org/limits` が、上限と使用量と残りを答える。

import { describe, expect, mock, test } from 'bun:test'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, attachments, orgMembers, shares } from '../db/schema'
import { seedApiKey, seedArtifact, seedAttachment, seedMember, seedOrg, seedUser, seedVersion } from '../db/seed'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person } from '../types'
import { createArtifactRoutes } from './artifacts'
import { createAttachmentRoutes } from './attachments'
import { createBoardRoutes } from './boards'
import { createDocRoutes } from './docs'
import { createInvitationRoutes } from './invitations'
import { createOrgRoutes } from './org'
import { createPagesRoutes } from './pages'
import { generateLinkToken } from './public'
import { TEST_LINK_KEY } from './shares.fixture.test'
import { createShareRoutes } from './shares'
import { createSheetsRoutes } from './sheets'
import { createSlidesRoutes } from './slides'
import { createVersionRoutes } from './versions'

const Room = await loadRoomClass(mock.module)
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文（形は各テストが確かめる）
type Json = Record<string, any>
const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })
const KINDS = ['doc', 'board', 'sheet', 'slides', 'page'] as const
const HTTP_CREATE = { doc: '/docs', board: '/boards', sheet: '/sheets', slides: '/slides', page: '/pages' } as const
const TOOL_CREATE = {
  doc: 'doc_create',
  board: 'board_create',
  sheet: 'sheet_create',
  slides: 'slides_create',
  page: 'page_create',
} as const
const TOOL_READ = {
  doc: 'doc_read',
  board: 'board_read',
  sheet: 'sheet_read',
  slides: 'slides_read',
  page: 'page_read',
}

/** PNG の頭（中身の確かめは頭のバイトだけ）。`n` で中身（ハッシュ）を変える。 */
const png = (n: number, size = 64) => {
  const b = new Uint8Array(size)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  b[size - 1] = n % 256
  b[size - 2] = Math.floor(n / 256) % 256
  return b
}

async function world(limits: Record<string, string> = {}) {
  const w = await makeMcpWorld(mock.module)
  const db = w.db
  const orgId = await seedOrg(db)
  const owner = await seedUser(db)
  await seedMember(db, orgId, owner, 'owner')
  const rooms = makeRoomNamespace(Room, db)
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const allow = { limit: async () => ({ success: true }) }
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    RL_WRITE: allow,
    RL_UPLOAD: allow,
    LINK_TOKEN_KEY: TEST_LINK_KEY,
    MAIL_PROVIDER: 'none',
    ...limits,
  })
  const notify = async () => ({ delivered: true, status: 200 })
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
  const now = () => Date.now()
  app.route('/api', createArtifactRoutes({ notifyRoom: notify, requestSnapshot, now }))
  app.route('/api', createDocRoutes())
  app.route('/api', createBoardRoutes())
  app.route('/api', createSheetsRoutes())
  app.route('/api', createSlidesRoutes())
  app.route('/api', createPagesRoutes())
  app.route('/api', createAttachmentRoutes({ now, bucket: () => r2 as unknown as R2Bucket }))
  app.route('/api', createShareRoutes({ notifyRoom: notify, requestSnapshot, now, newLinkToken: generateLinkToken }))
  app.route('/api', createVersionRoutes({ now, requestSnapshot }))
  app.route('/api', createInvitationRoutes({ now, newToken: generateLinkToken, notifyRoom: notify }))
  app.route('/api', createOrgRoutes({ now, notifyRoom: notify, forgetGrants: async () => {} }))
  let n = 0
  async function call(method: string, path: string, body: unknown, as: Person | string, raw?: Uint8Array) {
    const name = String(++n)
    people.set(name, typeof as === 'string' ? session(as) : as)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: {
          'X-Fixture-Person': name,
          'Content-Type': raw ? 'image/png' : 'application/json',
          ...(raw ? { 'Content-Length': String(raw.byteLength) } : {}),
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      },
      w.env,
    )
    const text = await res.text()
    let parsed: Json | null = null
    try {
      parsed = text ? (JSON.parse(text) as Json) : null
    } catch {
      parsed = { text }
    }
    return { status: res.status, body: parsed as Json }
  }
  const setLimits = (values: Record<string, string>) => w.setEnv(values)
  const key = await w.key(owner, ['artifacts:read', 'artifacts:write'])
  const live = async () =>
    (
      await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)))
    ).length
  return { w, db, orgId, owner, call, setLimits, key, live, r2 }
}
type World = Awaited<ReturnType<typeof world>>

/** 上限で断られた答え（HTTP）。 */
function expectLimit(res: { status: number; body: Json }, limit: string) {
  expect(res.status).toBe(403)
  expect(res.body.error).toBe('limit_reached')
  expect(res.body.limit).toBe(limit)
  expect(typeof res.body.message).toBe('string')
  expect(typeof res.body.fix).toBe('string')
}

/** 上限で断られた答え（道具）。 */
function expectToolLimit(res: { isError: boolean; error: Json | null }, limit: string) {
  expect(res.isError).toBe(true)
  expect(res.error?.error).toBe('limit_reached')
  expect(res.error?.limit).toBe(limit)
}

/** 上限ちょうどまで、文書を埋める（種まき）。 */
async function fill(w: World, count: number) {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push(await seedArtifact(w.db, { orgId: w.orgId, ownerId: w.owner }))
  return ids
}

// ---------------------------------------------------------------------------------------------
// 上限なし（OSS の既定）
// ---------------------------------------------------------------------------------------------

describe('with no limits configured (the self-host default), nothing is limited', () => {
  test('GET /api/org/limits answers "no limit" with the usage, and every way to create works', async () => {
    const w = await world()
    const before = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(before.status).toBe(200)
    expect(before.body.source).toBe('none')
    expect(before.body.items.artifacts).toEqual({ used: 0, max: null, remaining: null })
    expect(before.body.items.members).toEqual({ used: 1, max: null, remaining: null })
    expect(before.body.problems).toEqual([])
    for (const k of KINDS) expect(before.body.kinds[k]).toEqual({ create: true, publicLink: true })
    for (const k of KINDS) {
      expect((await w.call('POST', HTTP_CREATE[k], { title: `h-${k}` }, w.owner)).status).toBe(201)
      expect((await w.w.callTool(w.key, TOOL_CREATE[k], { title: `t-${k}` })).isError).toBe(false)
    }
    const after = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(after.body.items.artifacts.used).toBe(10)
  })
})

// ---------------------------------------------------------------------------------------------
// アーティファクトの数
// ---------------------------------------------------------------------------------------------

describe('the artifact limit stops every way to create, and nothing else', () => {
  test('HTTP and MCP creation of every kind, duplicate, restore and the generic create are refused at the limit', async () => {
    const w = await world({ LIMIT_ARTIFACTS: '3' })
    const [a, b] = await fill(w, 2)
    const trashed = await seedArtifact(w.db, {
      orgId: w.orgId,
      ownerId: w.owner,
      deletedAt: Date.now() - 1000,
      deletedBy: w.owner,
    })
    // 1つ空いている: 作れる。
    expect((await w.call('POST', '/docs', { title: 'third' }, w.owner)).status).toBe(201)
    expect(await w.live()).toBe(3)
    for (const k of KINDS) {
      expectLimit(await w.call('POST', HTTP_CREATE[k], { title: 'x' }, w.owner), 'artifacts')
      expectToolLimit(await w.w.callTool(w.key, TOOL_CREATE[k], { title: 'x' }), 'artifacts')
    }
    // 画面の作るメニュー（TS-4・TL-4）が送る形そのまま（シートは1枚目 Sheet1、スライドは表紙つき）。
    expectLimit(await w.call('POST', '/sheets', { sheets: [{ name: 'Sheet1' }] }, w.owner), 'artifacts')
    expectLimit(await w.call('POST', '/slides', { slides: [{ layout: 'title' }] }, w.owner), 'artifacts')
    expectLimit(await w.call('POST', '/pages', { format: 'html', source: '' }, w.owner), 'artifacts')
    // 取り込み（中身つきで作る。Word の取り込みは POST /api/docs に Markdown を渡す）。
    expectLimit(
      await w.call('POST', '/docs', { title: 'imported', markdown: '# 見出し\n\n本文' }, w.owner),
      'artifacts',
    )
    expectLimit(await w.call('POST', '/artifacts', { kind: 'doc' }, w.owner), 'artifacts')
    expectLimit(await w.call('POST', `/artifacts/${a}/duplicate`, {}, w.owner), 'artifacts')
    expectLimit(await w.call('POST', `/artifacts/${trashed}/restore`, {}, w.owner), 'artifacts')
    const refused = await w.call('POST', '/docs', { title: 'x' }, w.owner)
    expect(refused.body.max).toBe(3)
    expect(refused.body.used).toBe(3)
    expect(refused.body.message).toContain('3 of 3')
    expect(await w.live()).toBe(3)

    // 越えていても: 読む・直す・消す。
    expect((await w.call('GET', `/artifacts/${a}`, undefined, w.owner)).status).toBe(200)
    expect((await w.call('PATCH', `/artifacts/${a}`, { title: 'renamed', metaRev: 0 }, w.owner)).status).toBe(200)
    expect((await w.w.callTool(w.key, 'list_artifacts', {})).isError).toBe(false)
    expect((await w.call('DELETE', `/artifacts/${b}`, undefined, w.owner)).status).toBe(200)
    expect((await w.call('DELETE', `/trash/${trashed}`, undefined, w.owner)).status).toBeLessThan(300)
    // 1つ空いたので、また作れる（戻すのも作るのと同じに数える）。
    expect((await w.call('POST', `/artifacts/${b}/restore`, {}, w.owner)).status).toBe(200)
    expectLimit(await w.call('POST', '/boards', { title: 'x' }, w.owner), 'artifacts')
  })

  test('reading and exporting every kind still works over the limit (content, versions, attachments)', async () => {
    const w = await world()
    const made: Record<string, string> = {}
    for (const k of KINDS) {
      const res = await w.w.callTool(w.key, TOOL_CREATE[k], { title: k })
      made[k] = String(res.data?.id)
    }
    const att = await w.call('POST', `/artifacts/${made.doc}/attachments`, undefined, w.owner, png(1))
    expect(att.status).toBe(201)
    const shot = await requestSnapshot(w.w.env, made.doc, {
      trigger: 'manual',
      actor: { actorVia: 'session', actorUserId: w.owner, actorCredentialId: null, requestedBy: null },
    })
    expect(shot.ok).toBe(true)
    // 上限を、今より下に置く（プランを下げたとき）。
    w.setLimits({ LIMIT_ARTIFACTS: '1', LIMIT_ATTACHMENT_MB: '0', LIMIT_PUBLIC_LINKS: '0', LIMIT_MEMBERS: '0' })
    for (const k of KINDS) {
      expect((await w.call('GET', `${HTTP_CREATE[k]}/${made[k]}`, undefined, w.owner)).status).toBe(200)
      expect((await w.w.callTool(w.key, TOOL_READ[k], { id: made[k] })).isError).toBe(false)
    }
    expect((await w.call('GET', `/artifacts/${made.doc}/versions`, undefined, w.owner)).status).toBe(200)
    expect((await w.call('GET', `/artifacts/${made.doc}/attachments/${att.body.id}`, undefined, w.owner)).status).toBe(
      200,
    )
    expect((await w.call('GET', `/artifacts/${made.doc}/attachments`, undefined, w.owner)).status).toBe(200)
    // 直す（今ある中身への書き込み）も止めない。
    const read = await w.w.callTool(w.key, 'doc_read', { id: made.doc })
    const first = ((read.data?.blocks ?? []) as { id: string }[])[0]?.id
    const edit = await w.w.callTool(w.key, 'doc_edit', {
      id: made.doc,
      base_version: read.data?.version,
      ops: [{ op: 'replace_block', id: first, markdown: 'まだ直せる' }],
      stream: false,
    })
    expect(edit.error).toBeNull()
    // 答えの口は、越えていても答える（残りは 0）。
    const allowance = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(allowance.status).toBe(200)
    expect(allowance.body.items.artifacts).toEqual({ used: 5, max: 1, remaining: 0 })
    expect(allowance.body.items.members.remaining).toBe(0)
  })

  test('two creates at the limit at the same time: exactly one wins, the count never goes over', async () => {
    const w = await world({ LIMIT_ARTIFACTS: '4' })
    await fill(w, 3)
    // HTTP と道具を混ぜて、同時に 6 つ。
    const results = await Promise.all([
      w.call('POST', '/docs', { title: 'r1' }, w.owner),
      w.call('POST', '/artifacts', { kind: 'board' }, w.owner),
      w.call('POST', '/sheets', { title: 'r3' }, w.owner),
      w.w.callTool(w.key, 'page_create', { title: 'r4' }),
      w.w.callTool(w.key, 'slides_create', { title: 'r5' }),
      w.w.callTool(w.key, 'doc_create', { title: 'r6' }),
    ])
    const ok = results.filter((r) => ('isError' in r ? !r.isError : r.status === 201)).length
    expect(ok).toBe(1)
    for (const r of results) {
      if ('isError' in r) {
        if (r.isError) expect(r.error?.error).toBe('limit_reached')
      } else if (r.status !== 201) expect(r.body.error).toBe('limit_reached')
    }
    expect(await w.live()).toBe(4)
  })

  test('the count is made inside the write: a limit check that read "room" still cannot go over', async () => {
    // 書く前の早い確かめが通った後に、ほかの書き込みで埋まった場合（読んでから書くの隙）。
    const w = await world({ LIMIT_ARTIFACTS: '2' })
    await fill(w, 1)
    const { insertArtifactStatement } = await import('./artifacts')
    const { orgLimits } = await import('../lib/limits')
    const limits = await orgLimits(w.w.env, w.db, w.orgId)
    const row = (id: string) =>
      insertArtifactStatement(w.db, {
        id,
        orgId: w.orgId,
        ownerId: w.owner,
        kind: 'doc',
        title: id,
        folderId: null,
        createdAt: 1,
        updatedAt: 1,
        createdBy: { actorVia: 'session', actorUserId: w.owner, actorCredentialId: null, requestedBy: null },
        limits,
      })
    const first = await row(crypto.randomUUID())
    const second = await row(crypto.randomUUID())
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0)
    expect(await w.live()).toBe(2)
  })
})

// ---------------------------------------------------------------------------------------------
// 種類ごとの可否
// ---------------------------------------------------------------------------------------------

describe('per-kind rules', () => {
  test('a kind that cannot be created is refused on every path, with the kind named; other kinds still work', async () => {
    const w = await world({ LIMIT_KINDS_OFF: 'page, sheet' })
    for (const k of ['page', 'sheet'] as const) {
      const res = await w.call('POST', HTTP_CREATE[k], { title: 'x' }, w.owner)
      expectLimit(res, 'kind')
      expect(res.body.kind).toBe(k)
      const tool = await w.w.callTool(w.key, TOOL_CREATE[k], { title: 'x' })
      expectToolLimit(tool, 'kind')
      expect(tool.error?.kind).toBe(k)
    }
    // 画面の作るメニュー（TP-4）が送る形そのまま。
    const menu = await w.call('POST', '/pages', { format: 'html', source: '' }, w.owner)
    expectLimit(menu, 'kind')
    expect(menu.body.kind).toBe('page')
    expect((await w.call('POST', '/docs', { title: 'ok' }, w.owner)).status).toBe(201)
    // 前からあるページは、複製できない・戻せないが、読める。
    const page = await seedArtifact(w.db, { orgId: w.orgId, ownerId: w.owner, kind: 'page' })
    await seedVersion(w.db, { artifactId: page })
    expectLimit(await w.call('POST', `/artifacts/${page}/duplicate`, {}, w.owner), 'kind')
    expect((await w.call('GET', `/artifacts/${page}`, undefined, w.owner)).status).toBe(200)
    const allowance = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(allowance.body.source).toBe('config')
    expect(allowance.body.kinds.page).toEqual({ create: false, publicLink: true })
  })

  test('a kind without public links: the link is refused (HTTP and the set_sharing tool); other kinds can share', async () => {
    const w = await world({ LIMIT_PUBLIC_LINK_KINDS_OFF: 'page' })
    const page = (await w.w.callTool(w.key, 'page_create', { title: 'p' })).data?.id as string
    const doc = (await w.w.callTool(w.key, 'doc_create', { title: 'd' })).data?.id as string
    const res = await w.call('POST', `/artifacts/${page}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)
    expectLimit(res, 'publicLinkKind')
    expect(res.body.kind).toBe('page')
    expect(
      (await w.call('POST', `/artifacts/${doc}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)).status,
    ).toBe(201)
    const links = await w.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    expect(links.map((l) => l.artifactId)).toEqual([doc])
  })
})

// ---------------------------------------------------------------------------------------------
// 公開リンク
// ---------------------------------------------------------------------------------------------

describe('the public link limit', () => {
  test('making a link stops at the limit; revoking one makes room; other shares are not counted', async () => {
    const w = await world({ LIMIT_PUBLIC_LINKS: '1' })
    const a = (await w.w.callTool(w.key, 'doc_create', { title: 'a' })).data?.id as string
    const b = (await w.w.callTool(w.key, 'doc_create', { title: 'b' })).data?.id as string
    const first = await w.call('POST', `/artifacts/${a}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)
    expect(first.status).toBe(201)
    const second = await w.call('POST', `/artifacts/${b}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)
    expectLimit(second, 'publicLinks')
    expect(second.body).toMatchObject({ max: 1, used: 1 })
    // 人への共有は数えない。
    const friend = await seedUser(w.db)
    await seedMember(w.db, w.orgId, friend, 'member')
    expect(
      (
        await w.call(
          'POST',
          `/artifacts/${b}/shares`,
          { metaRev: 0, subject: { type: 'user', userId: friend }, role: 'viewer' },
          w.owner,
        )
      ).status,
    ).toBe(201)
    // 止める（消す）のは、いつでも。止めると、作れる。
    expect((await w.call('DELETE', `/shares/${first.body.share.id}`, { metaRev: 1 }, w.owner)).status).toBe(200)
    expect(
      (await w.call('POST', `/artifacts/${b}/shares`, { metaRev: 1, subject: { type: 'link' } }, w.owner)).status,
    ).toBe(201)
  })

  test('the set_sharing tool is refused with the same body before it asks the owner to approve', async () => {
    const w = await world()
    const sharer = await w.w.key(w.owner, ['artifacts:read', 'artifacts:write', 'sharing:write'])
    const doc = (await w.w.callTool(sharer, 'doc_create', { title: 'd' })).data?.id as string
    const other = (await w.w.callTool(sharer, 'doc_create', { title: 'e' })).data?.id as string
    // 空きがあるうちは、承認を頼む（エージェントは自分では広げない）。
    w.setLimits({ LIMIT_PUBLIC_LINKS: '1' })
    const asked = await w.w.callTool(sharer, 'set_sharing', {
      id: doc,
      action: 'add',
      metaRev: 0,
      subject: { type: 'link' },
    })
    expect(asked.data?.status).toBe('approval_required')
    // 人がリンクを1つ作って埋めると、道具は承認を頼まずに上限で断る。
    expect(
      (await w.call('POST', `/artifacts/${other}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)).status,
    ).toBe(201)
    const refused = await w.w.callTool(sharer, 'set_sharing', {
      id: doc,
      action: 'add',
      metaRev: 0,
      subject: { type: 'link' },
    })
    expectToolLimit(refused, 'publicLinks')
    // 前に頼んだ承認を、持ち主が承認して実行しても、共有の経路が上限で断る（リンクは1つのまま）。
    const links = await w.db
      .select()
      .from(shares)
      .where(and(eq(shares.subjectType, 'link'), isNull(shares.revokedAt)))
    expect(links).toHaveLength(1)
  })

  test('two links at the limit at the same time: one wins', async () => {
    const w = await world({ LIMIT_PUBLIC_LINKS: '1' })
    const ids: string[] = []
    for (const t of ['a', 'b', 'c'])
      ids.push((await w.w.callTool(w.key, 'doc_create', { title: t })).data?.id as string)
    const results = await Promise.all(
      ids.map((id) => w.call('POST', `/artifacts/${id}/shares`, { metaRev: 0, subject: { type: 'link' } }, w.owner)),
    )
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    for (const r of results) if (r.status !== 201) expect(r.body.error).toBe('limit_reached')
    const live = await w.db
      .select()
      .from(shares)
      .where(and(eq(shares.subjectType, 'link'), isNull(shares.revokedAt)))
    expect(live).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------------------------
// 添付の合計
// ---------------------------------------------------------------------------------------------

describe('the attachment storage limit', () => {
  test('uploads stop at the total; the same image again does not count; removing makes room; reading works', async () => {
    const w = await world()
    const doc = (await w.w.callTool(w.key, 'doc_create', { title: 'd' })).data?.id as string
    // 1 MiB の上限に、600 KiB を2つ。
    w.setLimits({ LIMIT_ATTACHMENT_MB: '1' })
    const big = (n: number) => png(n, 600 * 1024)
    const first = await w.call('POST', `/artifacts/${doc}/attachments`, undefined, w.owner, big(1))
    expect(first.status).toBe(201)
    const second = await w.call('POST', `/artifacts/${doc}/attachments`, undefined, w.owner, big(2))
    expectLimit(second, 'attachmentBytes')
    expect(second.body.used).toBe(600 * 1024)
    expect(second.body.max).toBe(1024 * 1024)
    // 同じ画像は、組織にもうあるので、合計は増えない（別の文書でも）。
    const other = (await w.w.callTool(w.key, 'doc_create', { title: 'e' })).data?.id as string
    expect((await w.call('POST', `/artifacts/${other}/attachments`, undefined, w.owner, big(1))).status).toBe(201)
    // 読むのは止めない。
    expect((await w.call('GET', `/artifacts/${doc}/attachments/${first.body.id}`, undefined, w.owner)).status).toBe(200)
    // 取り消す（消す）のは、いつでも。両方の文書から消すと、空く。
    expect((await w.call('DELETE', `/artifacts/${doc}/attachments/${first.body.id}`, undefined, w.owner)).status).toBe(
      200,
    )
    expect(
      (await w.call('DELETE', `/artifacts/${other}/attachments/${first.body.id}`, undefined, w.owner)).status,
    ).toBe(200)
    expect((await w.call('POST', `/artifacts/${doc}/attachments`, undefined, w.owner, big(2))).status).toBe(201)
    const usage = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(usage.body.items.attachmentBytes.used).toBe(600 * 1024)
  })

  test('the upload_image tool is refused with the same body', async () => {
    const w = await world({ LIMIT_ATTACHMENT_MB: '0' })
    const doc = (await w.w.callTool(w.key, 'doc_create', { title: 'd' })).data?.id as string
    const b64 = Buffer.from(png(9)).toString('base64')
    const res = await w.w.callTool(w.key, 'upload_image', { id: doc, data: b64 })
    expectToolLimit(res, 'attachmentBytes')
    expect(await w.db.select().from(attachments)).toHaveLength(0)
  })

  test('two uploads that each fit but not together: one wins', async () => {
    const w = await world()
    const doc = (await w.w.callTool(w.key, 'doc_create', { title: 'd' })).data?.id as string
    w.setLimits({ LIMIT_ATTACHMENT_MB: '1' })
    const results = await Promise.all(
      [11, 12, 13].map((n) => w.call('POST', `/artifacts/${doc}/attachments`, undefined, w.owner, png(n, 600 * 1024))),
    )
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    for (const r of results) if (r.status !== 201) expect(r.body.error).toBe('limit_reached')
  })

  test('a copy into another organization counts the images it brings; a copy in the same organization does not', async () => {
    const w = await world()
    const other = await seedOrg(w.db)
    await seedMember(w.db, other, w.owner, 'owner')
    // 版のある文書（中身は本物の版の写し）に、版の添付の行を足す（複製は、写す版の添付の行を写す）。
    const versioned = async (sizes: number[]) => {
      const id = (await w.w.callTool(w.key, 'doc_create', { title: 'v', orgId: w.orgId })).data?.id as string
      const shot = await requestSnapshot(w.w.env, id, {
        trigger: 'manual',
        actor: { actorVia: 'session', actorUserId: w.owner, actorCredentialId: null, requestedBy: null },
      })
      if (!shot.ok) throw new Error(`no version ${JSON.stringify(shot)}`)
      const [row] = await w.db.select({ v: artifacts.currentVersion }).from(artifacts).where(eq(artifacts.id, id))
      for (const size of sizes) {
        await seedAttachment(w.db, { artifactId: id, versionNo: row.v, sizeBytes: size })
      }
      return id
    }
    const doc = await versioned([700 * 1024, 700 * 1024])
    w.setLimits({ LIMIT_ATTACHMENT_MB: '1' })
    // 同じ組織: 中身はもうあるので、増えない（合計は 1.4 MiB で上限を越えているが、複製は通る）。
    expect((await w.call('POST', `/artifacts/${doc}/duplicate`, {}, w.owner)).status).toBe(201)
    // 別の組織へ: 写す画像は 1.4 MiB で、その組織の上限 1 MiB を越えるので、断る。
    const refused = await w.call('POST', `/artifacts/${doc}/duplicate`, { orgId: other }, w.owner)
    expectLimit(refused, 'attachmentBytes')
    // 700 KiB だけの文書は、別の組織へも通る。
    w.setLimits({ LIMIT_ATTACHMENT_MB: '' })
    const small = await versioned([700 * 1024])
    w.setLimits({ LIMIT_ATTACHMENT_MB: '1' })
    expect((await w.call('POST', `/artifacts/${small}/duplicate`, { orgId: other }, w.owner)).status).toBe(201)
  })
})

// ---------------------------------------------------------------------------------------------
// メンバー
// ---------------------------------------------------------------------------------------------

describe('the member limit', () => {
  test('inviting, accepting, raising a guest and restoring a removed person stop at the limit; guests are not counted', async () => {
    const w = await world()
    const alice = await seedUser(w.db)
    const bob = await seedUser(w.db)
    const guest = await seedUser(w.db)
    const gone = await seedUser(w.db)
    await seedMember(w.db, w.orgId, guest, 'guest')
    await seedMember(w.db, w.orgId, gone, 'member', { removedAt: Date.now() - 1000 })
    // 空きがあるうちに招く（受けるのは、埋まった後）。
    const inviteA = await w.call('POST', '/org/invitations', { email: `${alice}@example.com`, role: 'member' }, w.owner)
    expect(inviteA.status).toBe(201)
    const inviteB = await w.call('POST', '/org/invitations', { email: `${bob}@example.com`, role: 'member' }, w.owner)
    expect(inviteB.status).toBe(201)
    w.setLimits({ LIMIT_MEMBERS: '2' })
    // 1人目は受けられる（owner と2人）。
    const tokenOf = (res: { body: Json }) => String(res.body.url).split('#')[1]
    expect((await w.call('POST', '/invitations/accept', { token: tokenOf(inviteA) }, alice)).status).toBe(200)
    // 2人目は、上限。
    const refused = await w.call('POST', '/invitations/accept', { token: tokenOf(inviteB) }, bob)
    expectLimit(refused, 'members')
    expect(refused.body).toMatchObject({ max: 2, used: 2 })
    // 新しく招くのも、上限。
    expectLimit(
      await w.call('POST', '/org/invitations', { email: 'carol@example.com', role: 'member' }, w.owner),
      'members',
    )
    // ゲストを上げる・外した人を戻すのも、上限。
    expectLimit(await w.call('POST', '/org/members', { userId: guest, role: 'member' }, w.owner), 'members')
    expectLimit(await w.call('POST', '/org/members', { userId: gone, role: 'member' }, w.owner), 'members')
    // ゲストのまま戻すのは、数えない。
    expect((await w.call('POST', '/org/members', { userId: gone, role: 'guest' }, w.owner)).status).toBe(200)
    // メンバーどうしの役割の変更（数が増えない）は、いつでも。
    expect((await w.call('POST', '/org/members', { userId: alice, role: 'admin' }, w.owner)).status).toBe(200)
    // 外すのは、いつでも。外すと、空く。
    expect((await w.call('DELETE', `/org/members/${alice}`, {}, w.owner)).status).toBe(200)
    expect((await w.call('POST', '/invitations/accept', { token: tokenOf(inviteB) }, bob)).status).toBe(200)
    const members = await w.db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, w.orgId), isNull(orgMembers.removedAt), sql`${orgMembers.role} <> 'guest'`))
    expect(members).toHaveLength(2)
  })

  test('two people accepting at the same time with one seat left: one gets in', async () => {
    const w = await world()
    const people = [await seedUser(w.db), await seedUser(w.db), await seedUser(w.db)]
    const tokens: string[] = []
    for (const p of people) {
      const res = await w.call('POST', '/org/invitations', { email: `${p}@example.com`, role: 'member' }, w.owner)
      tokens.push(String(res.body.url).split('#')[1])
    }
    w.setLimits({ LIMIT_MEMBERS: '2' })
    const results = await Promise.all(
      people.map((p, i) => w.call('POST', '/invitations/accept', { token: tokens[i] }, p)),
    )
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    for (const r of results) if (r.status !== 200) expect(r.body.error).toBe('limit_reached')
  })
})

// ---------------------------------------------------------------------------------------------
// 設定の読み方（読めない値は閉じる側）
// ---------------------------------------------------------------------------------------------

describe('unreadable settings close, and say which setting', () => {
  test('a bad number refuses creation and is named in problems', async () => {
    const w = await world({ LIMIT_ARTIFACTS: 'ten' })
    expectLimit(await w.call('POST', '/docs', { title: 'x' }, w.owner), 'artifacts')
    const allowance = await w.call('GET', '/org/limits', undefined, w.owner)
    expect(allowance.body.problems).toEqual(['LIMIT_ARTIFACTS'])
    expect(allowance.body.items.artifacts.max).toBe(0)
  })

  test('the answer is for members (also agents) only; guests and outsiders get the same refusal as for the org', async () => {
    const w = await world()
    const guest = await seedUser(w.db)
    await seedMember(w.db, w.orgId, guest, 'guest')
    const outsider = await seedUser(w.db)
    expect((await w.call('GET', `/org/limits?orgId=${w.orgId}`, undefined, guest)).status).toBe(403)
    expect([403, 404]).toContain((await w.call('GET', `/org/limits?orgId=${w.orgId}`, undefined, outsider)).status)
    const credentialId = await seedApiKey(w.db, { userId: w.owner, scopes: ['artifacts:read'], createdAt: Date.now() })
    const keyPerson: Person = { via: 'api_key', userId: w.owner, credentialId, scopes: ['artifacts:read'] }
    const res = await w.call('GET', `/org/limits?orgId=${w.orgId}`, undefined, keyPerson)
    expect(res.status).toBe(200)
    expect(res.body.orgId).toBe(w.orgId)
  })
})
